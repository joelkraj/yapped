// Finishes a recorded session whose save stopped partway: the camera file is still the raw one the
// studio streamed in, and there is no timeline.json, so no preview and no Short can be made from it.
// It runs the same finishing step the engine runs at the end of a session, then puts the cohost's
// voice on the timeline and writes the preview.
// Usage: pnpm --filter @yapped/engine recover-session <sessionId>
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { projectsDir } from '../src/config.js';
import { finishSession, type Session } from '../src/project.js';
import { writePreview } from '../src/live/recording.js';

const id = process.argv[2] ?? '';
const dir = path.join(projectsDir, id);
const tracks = path.join(dir, 'tracks');
const raw = ['mp4', 'webm'].map((ext) => path.join(tracks, `creator-cam.raw.${ext}`)).find((file) => fs.existsSync(file));
const micFile = path.join(tracks, 'creator-mic.wav');
if (!id || !raw || !fs.existsSync(micFile)) throw new Error(`Nothing to recover in ${dir}: it needs tracks/creator-cam.raw.mp4 (or .webm) and tracks/creator-mic.wav.`);

const micBytes = fs.statSync(micFile).size - 44;
const micRate = fs.readFileSync(micFile).readUInt32LE(24);
// The session ran as long as the mic recorded: the mic is written sample by sample from the start.
const wallDurationMs = (micBytes / 2 / micRate) * 1000;
const stub = (file: string, extra: object) => ({ file, bytes: fs.statSync(file).size, closed: Promise.resolve(), stream: null as never, ...extra });
const session = {
  id,
  dir,
  createdAt: new Date().toISOString(),
  tracks: new Map([
    ['creator-cam', { id: 'creator-cam', format: 'media', ext: path.extname(raw).slice(1), sampleRate: 0, ...stub(raw, {}) }],
    ['creator-mic', { id: 'creator-mic', format: 'pcm', ext: 'wav', sampleRate: micRate, ...stub(micFile, { bytes: micBytes }) }],
  ]),
} as unknown as Session;

const report = await finishSession(session, { wallDurationMs } as never);
for (const check of report.checks) console.log(`${check.pass ? 'ok  ' : 'FAIL'} ${check.name}: ${check.detail}`);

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
