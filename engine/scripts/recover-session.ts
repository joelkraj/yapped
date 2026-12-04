// Finishes a recorded session whose save stopped partway: the camera file is still the raw one the
// studio streamed in, and there is no timeline.json, so no preview and no Short can be made from it.
// It runs the same finishing step the engine runs at the end of a session, then puts the cohost's
// voice and the events on the timeline: from the session's lanes when it has them (sealing any lane a
// crash left open, and saying what it lost), or from an older session's cohost-voice.wav.
// Usage: pnpm --filter @yapped/engine recover-session <sessionId>
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { projectsDir } from '../src/config.js';
import { finishSession, getSession, type Session } from '../src/project.js';
import { compose, writePreview } from '../src/live/compose.js';

const id = process.argv[2] ?? '';
const dir = path.join(projectsDir, id);
const tracks = path.join(dir, 'tracks');
const raw = ['mp4', 'webm'].map((ext) => path.join(tracks, `creator-cam.raw.${ext}`)).find((file) => fs.existsSync(file));
const micFile = path.join(tracks, 'creator-mic.wav');
if (!id || !raw || !fs.existsSync(micFile)) throw new Error(`Nothing to recover in ${dir}: it needs tracks/creator-cam.raw.mp4 (or .webm) and tracks/creator-mic.wav.`);

// The mic's rate: from its sidecar, else its header. Sessions recorded before either existed have an
// all-zero header and no sidecar; their rate is the studio's usual one, and the script says so.
const sidecar = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(tracks, 'creator-mic.json'), 'utf8')) as { sampleRate?: number; channels?: number };
  } catch {
    return null;
  }
})();
const headerRate = fs.readFileSync(micFile).subarray(0, 44).readUInt32LE(24);
let micRate = sidecar?.sampleRate || headerRate;
if (!micRate) {
  micRate = 48000;
  console.log('The mic file has no rate in its header and no sidecar; taking 48000 Hz, the rate the studio records at.');
}
const micBytes = fs.statSync(micFile).size - 44;
// The session ran as long as the mic recorded: the mic is written sample by sample from the start.
const wallDurationMs = (micBytes / 2 / micRate) * 1000;

// The engine keeps each capture session in capture.json; older sessions are rebuilt from their files.
const stub = (file: string, extra: object) => ({ file, bytes: fs.statSync(file).size, closed: Promise.resolve(), stream: null, ...extra });
const session =
  getSession(id) ??
  ({
    id,
    dir,
    createdAt: new Date().toISOString(),
    tracks: new Map([
      ['creator-cam', { id: 'creator-cam', format: 'media', ext: path.extname(raw).slice(1), sampleRate: 0, ...stub(raw, {}) }],
      ['creator-mic', { id: 'creator-mic', format: 'pcm', ext: 'wav', sampleRate: micRate, channels: 1, ...stub(micFile, { bytes: micBytes - (micBytes % 2) }) }],
    ]),
  } as unknown as Session);

const report = await finishSession(session, { wallDurationMs } as never);
for (const check of report.checks) console.log(`${check.pass ? 'ok  ' : 'FAIL'} ${check.name}: ${check.detail}`);

if (fs.existsSync(path.join(dir, 'lanes'))) {
  const composed = await compose(dir, { staleAfterMs: 0 });
  for (const lane of composed.lanes) {
    console.log(`lane ${lane.id} (epoch ${lane.epoch}): ${lane.placed} voice lines, ${lane.events} events${lane.recovered ? `. ${lane.recovered.note}` : ''}`);
  }
  for (const skipped of composed.skipped) console.log(`lane ${skipped.id} left out: ${skipped.why}`);
  console.log(`cohost track ${composed.cohostVoiceSec.toFixed(1)} s, ${composed.eventCount} events; preview: ${composed.preview ?? 'could not be written'}`);
} else {
  const timelineFile = path.join(dir, 'timeline.json');
  const timeline = JSON.parse(await fsp.readFile(timelineFile, 'utf8')) as Timeline;
  const voice = path.join(tracks, 'cohost-voice.wav');
  if (fs.existsSync(voice)) {
    const seconds = (fs.statSync(voice).size - 44) / (LIVE_SAMPLE_RATE * 2);
    timeline.tracks = [...timeline.tracks.filter((t) => t.id !== 'cohost-voice'), { id: 'cohost-voice', kind: 'audio', file: 'tracks/cohost-voice.wav', offsetSec: 0, durationSec: seconds, sampleRate: LIVE_SAMPLE_RATE }];
  }
  if (fs.existsSync(path.join(dir, 'events', 'session.jsonl'))) timeline.events = 'events/session.jsonl';
  await fsp.writeFile(timelineFile, JSON.stringify(timeline, null, 2));
  console.log(`preview: ${(await writePreview(dir, timeline)) ?? 'could not be written'}`);
}
