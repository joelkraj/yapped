// Finishes a recorded session whose save stopped partway: the camera file is still the raw one the
// studio streamed in, and there is no timeline.json, so no preview and no Short can be made from it.
// It runs the same finishing step the engine runs at the end of a session, then puts the cohost's
// voice and the events on the timeline: from the session's lanes when it has them (sealing any lane a
// crash left open, and saying what it lost), or, for a session recorded before the lanes, the events
// from its live log (its cohost voice was held in memory then, and is gone). What it did and what it
// could not get back is written to events/recovered.json as well as printed.
// It refuses a session the engine is still recording or finishing (see stillRecording): --force
// overrides that, for a deliberate recovery.
// Usage: pnpm --filter @yapped/engine recover-session <sessionId> [--rate <Hz>] [--log <live log>] [--force]
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { projectsDir } from '../src/config.js';
import { finishSession, getSession, type Session } from '../src/project.js';
import { compose, writePreview } from '../src/live/compose.js';
import { eventsFromLiveLog, findLiveLogs, readMic, stillRecording, type LogEvents, type RateEvidence } from '../src/live/recover.js';

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args.splice(at, 2)[1] : undefined;
};
const givenRate = Number(option('--rate')) || undefined;
const givenLog = option('--log');
const forced = args.includes('--force');
if (forced) args.splice(args.indexOf('--force'), 1);
const id = args[0] ?? '';
const dir = path.join(projectsDir, id);
const tracks = path.join(dir, 'tracks');
const timelineFile = path.join(dir, 'timeline.json');
const raw = ['mp4', 'webm'].map((ext) => path.join(tracks, `creator-cam.raw.${ext}`)).find((file) => fs.existsSync(file));
const finished = fs.existsSync(timelineFile);
if (!id || !fs.existsSync(path.join(tracks, 'creator-mic.wav')) || (!raw && !finished)) {
  throw new Error(`Nothing to recover in ${dir}: it needs tracks/creator-mic.wav, and tracks/creator-cam.raw.mp4 (or .webm) unless it has a timeline already.`);
}
const busy = await stillRecording(projectsDir, id);
if (busy && !forced) throw new Error(`Not recovering ${id}: ${busy}. Recovery would remove the raw camera file and seal open lanes under it. End the session in the studio, or wait, or pass --force if you are sure it has stopped.`);
if (busy) console.log(`forced, although ${busy}`);
const report: Record<string, unknown> = { sessionId: id, at: new Date().toISOString() };
const lost: string[] = [];

// The live logs of the connections that recorded into it: they say when it began and how long it ran.
const logs = givenLog ? [path.resolve(givenLog)] : await findLiveLogs(projectsDir, id);
const fromLogs: { file: string; events: LogEvents }[] = [];
for (const file of logs) {
  try {
    fromLogs.push({ file, events: eventsFromLiveLog(await fsp.readFile(file, 'utf8'), file, id) });
  } catch (err) {
    console.log(`${path.basename(file)} left out: ${err instanceof Error ? err.message : err}`);
  }
}
report.liveLogs = fromLogs.map(({ file }) => path.basename(file));

// How long the session ran by other accounts than the mic's own length: the mic's rate is checked against them.
const micMtime = fs.statSync(path.join(tracks, 'creator-mic.wav')).mtimeMs;
const evidence: RateEvidence[] = [
  ...fromLogs.map(({ file, events }) => ({ seconds: events.lastSec, from: `the live log ${path.basename(file)} (its last line)` })),
  ...fromLogs.map(({ events }) => ({ seconds: (micMtime - events.startEpochMs) / 1000, from: 'when the mic file was last written' })),
];
const mic = await readMic(tracks, evidence, givenRate);
console.log(`mic rate: ${mic.note}`);
report.mic = { rate: mic.rate, from: mic.from, seconds: Math.round(mic.seconds * 100) / 100, note: mic.note };

if (raw) {
  // The engine keeps each capture session in capture.json; older sessions are rebuilt from their files.
  const stub = (file: string, extra: object) => ({ file, bytes: fs.statSync(file).size, closed: Promise.resolve(), stream: null, ended: true, checkpointAt: 0, checkpointing: null, ...extra });
  const session =
    getSession(id) ??
    ({
      id,
      dir,
      // (When the camera began, by the live log, else now: the session's own record of it was never written.)
      createdAt: new Date(fromLogs[0]?.events.startEpochMs ?? Date.now()).toISOString(),
      tracks: new Map([
        ['creator-cam', { id: 'creator-cam', format: 'media', ext: path.extname(raw).slice(1), sampleRate: 0, channels: 1, ...stub(raw, {}) }],
        ['creator-mic', { id: 'creator-mic', format: 'pcm', ext: 'wav', sampleRate: mic.rate, channels: mic.channels, ...stub(mic.file, { bytes: mic.dataBytes }) }],
      ]),
    } as unknown as Session);
  // A session found through capture.json with a rate of 0 (never opened properly) takes the one worked out here.
  const micTrack = session.tracks.get('creator-mic');
  if (micTrack && !micTrack.sampleRate) micTrack.sampleRate = mic.rate;
  // The session ran as long as the mic recorded: the mic is written sample by sample from the start.
  const capture = await finishSession(session, { wallDurationMs: mic.seconds * 1000 } as never);
  for (const check of capture.checks) console.log(`${check.pass ? 'ok  ' : 'FAIL'} ${check.name}: ${check.detail}`);
  report.checks = capture.checks;
  const camShort = mic.seconds - capture.cam.durationSec;
  if (camShort > 1) lost.push(`The camera file ends ${camShort.toFixed(1)} s before the mic: what the studio had not yet sent of the picture when the engine stopped.`);
}

if (fs.existsSync(path.join(dir, 'lanes'))) {
  const composed = await compose(dir, { staleAfterMs: 0 });
  for (const lane of composed.lanes) {
    console.log(`lane ${lane.id} (epoch ${lane.epoch}): ${lane.placed} voice lines, ${lane.events} events${lane.recovered ? `. ${lane.recovered.note}` : ''}`);
    if (lane.recovered) lost.push(`lane ${lane.id}: ${lane.recovered.note}`);
  }
  for (const skipped of composed.skipped) console.log(`lane ${skipped.id} left out: ${skipped.why}`);
  console.log(`cohost track ${composed.cohostVoiceSec.toFixed(1)} s, ${composed.eventCount} events; preview: ${composed.preview ?? 'could not be written'}`);
  report.composed = { lanes: composed.lanes.length, cohostVoiceSec: composed.cohostVoiceSec, events: composed.eventCount, preview: composed.preview };
} else {
  const timeline = JSON.parse(await fsp.readFile(timelineFile, 'utf8')) as Timeline;
  const voice = path.join(tracks, 'cohost-voice.wav');
  if (fs.existsSync(voice)) {
    const seconds = (fs.statSync(voice).size - 44) / (LIVE_SAMPLE_RATE * 2);
    timeline.tracks = [...timeline.tracks.filter((t) => t.id !== 'cohost-voice'), { id: 'cohost-voice', kind: 'audio', file: 'tracks/cohost-voice.wav', offsetSec: 0, durationSec: seconds, sampleRate: LIVE_SAMPLE_RATE }];
  }
  // The events: the session's own file if it wrote one, else what its live logs say happened. (An
  // events file already there is never replaced.)
  const eventsFile = path.join(dir, 'events', 'session.jsonl');
  const had = fs.existsSync(eventsFile) && fs.statSync(eventsFile).size > 0;
  if (!had && fromLogs.length) {
    const lines = fromLogs.flatMap(({ events }) => events.lines).sort((a, b) => (a.t as number) - (b.t as number));
    await fsp.mkdir(path.dirname(eventsFile), { recursive: true });
    await fsp.writeFile(eventsFile, lines.map((line) => JSON.stringify(line)).join('\n') + (lines.length ? '\n' : ''));
    console.log(`events: ${lines.length} rebuilt from the live log${fromLogs.length === 1 ? '' : 's'}`);
    report.events = { from: 'live-log', lines: lines.length };
  } else report.events = { from: had ? 'session' : 'none' };
  if (fs.existsSync(eventsFile)) timeline.events = 'events/session.jsonl';
  for (const { file, events } of fromLogs) {
    if (events.tornBytes) lost.push(`${path.basename(file)}: ${events.tornBytes} bytes of unreadable log lines were left out.`);
    if (!fs.existsSync(voice) && events.played) {
      lost.push(
        `The cohost's voice: ${events.played} replies were played${events.playedFromSec !== null ? ` between ${events.playedFromSec.toFixed(1)} s and ${events.playedToSec!.toFixed(1)} s` : ''} (${events.interrupted} talked over), but this session was recorded before its voice was written to disk as it went, and it was held only in memory. It cannot be recovered; its words are kept as cohost-said events.`,
      );
    }
    lost.push(`Nothing after ${events.lastSec.toFixed(1)} s on the session clock is in ${path.basename(file)}: anything later was not logged.`);
  }
  await fsp.writeFile(timelineFile, JSON.stringify(timeline, null, 2));
  const preview = await writePreview(dir, timeline);
  console.log(`preview: ${preview ?? 'could not be written'}`);
  report.preview = preview;
}

report.lost = lost;
for (const line of lost) console.log(`not recovered: ${line}`);
await fsp.mkdir(path.join(dir, 'events'), { recursive: true });
await fsp.writeFile(path.join(dir, 'events', 'recovered.json'), JSON.stringify(report, null, 2));
