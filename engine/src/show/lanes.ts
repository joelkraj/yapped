import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Timeline } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { writePreview, type SavedRecording } from '../live/recording.js';
import { SHOW_ID } from './shows.js';

/**
 * A show's part of the recording: one capture, many live connections.
 *
 * An ordinary session has one connection, and when it ends it writes the cohost's voice and the event log
 * into the project and waits for the camera's timeline to add them to. A show changes connection at every
 * segment (and when one drops) while the camera keeps recording, so that would not do: each connection's
 * save would overwrite the one before, and wait up to 45 s for a timeline the camera only writes at the very
 * end, with the show silent meanwhile.
 *
 * So a show's connection writes a lane of its own (`lanes/<when>-<segment>-<tag>/`), timed on the same
 * session clock, without waiting for anything. When the capture has finished, the lanes are put together
 * into the project's one `tracks/cohost-voice.wav` and one sorted `events/session.jsonl`, and added to the
 * timeline. Putting them together again gives the same files: nothing is ever folded back into a lane.
 */

const BYTES_PER_SECOND = LIVE_SAMPLE_RATE * 2;
const WAV_HEADER_BYTES = 44;
const SEGMENT_ID = /^[a-z0-9-]{1,64}$/;
/** An ordinary session's check on the camera's start time: it comes from this machine a moment ago. */
const START_SKEW_MS = 10 * 60_000;

/** Whether a live session is one of a show's connections (opened with a show and a segment). */
export const showConnection = (params: URLSearchParams) => SHOW_ID.test(params.get('show') ?? '') && SEGMENT_ID.test(params.get('segment') ?? '');

/**
 * Where a live session's recording goes, or null when the camera's start time makes no sense.
 *
 * An ordinary session is recorded into the project as before, and only within ten minutes of the camera
 * starting. A show's connection may open an hour into the capture, so its start time is checked against
 * when the capture session was made instead, and it goes into a lane of its own.
 */
export function recordingTarget(params: URLSearchParams, project: { dir: string; createdAt: string }, startedAtEpochMs: number, now = Date.now()): { dir: string; waitForTimelineMs?: number } | null {
  if (!Number.isFinite(startedAtEpochMs)) return null;
  if (!showConnection(params)) return Math.abs(now - startedAtEpochMs) < START_SKEW_MS ? { dir: project.dir } : null;
  const created = Date.parse(project.createdAt);
  if (!Number.isFinite(created) || Math.abs(startedAtEpochMs - created) >= START_SKEW_MS) return null;
  const name = `${now}-${params.get('segment')}-${randomBytes(2).toString('hex')}`;
  return { dir: path.join(project.dir, 'lanes', name), waitForTimelineMs: 0 };
}

/** The lanes in a project, in the order their connections opened. */
export function lanesOf(projectDir: string): string[] {
  try {
    return fs
      .readdirSync(path.join(projectDir, 'lanes'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => Number(a.split('-')[0]) - Number(b.split('-')[0]) || a.localeCompare(b));
  } catch {
    return [];
  }
}

/** The segment a lane was recorded for (from its name). */
const segmentOf = (lane: string) => lane.split('-').slice(1, -1).join('-');

/**
 * Put a project's lanes together and onto its timeline. Waits (up to `waitMs`) for the camera's timeline,
 * which is written when the capture finishes. Null when the project has no lanes.
 */
export async function composeLanes(projectDir: string, options: { waitMs?: number } = {}): Promise<SavedRecording | null> {
  const lanes = lanesOf(projectDir);
  if (!lanes.length) return null;

  // The voice: every lane's track, added (not copied) onto the one session clock, as one connection's replies are.
  const voices: Buffer[] = [];
  for (const lane of lanes) {
    const wav = await fsp.readFile(path.join(projectDir, 'lanes', lane, 'tracks', 'cohost-voice.wav')).catch(() => null);
    if (wav && wav.length > WAV_HEADER_BYTES) voices.push(wav.subarray(WAV_HEADER_BYTES));
  }
  const dataBytes = voices.reduce((most, pcm) => Math.max(most, pcm.length - (pcm.length % 2)), 0);
  const out = Buffer.alloc(WAV_HEADER_BYTES + dataBytes);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + dataBytes, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // mono
  out.writeUInt32LE(LIVE_SAMPLE_RATE, 24);
  out.writeUInt32LE(BYTES_PER_SECOND, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(dataBytes, 40);
  for (const pcm of voices) {
    for (let i = 0; i + 1 < pcm.length; i += 2) {
      const sample = pcm.readInt16LE(i);
      if (sample === 0) continue;
      // Lanes hardly ever overlap (one connection closes before the next opens), but where they do both are kept.
      const at = WAV_HEADER_BYTES + i;
      out.writeInt16LE(Math.max(-32768, Math.min(32767, out.readInt16LE(at) + sample)), at);
    }
  }
  await fsp.mkdir(path.join(projectDir, 'tracks'), { recursive: true });
  await fsp.writeFile(path.join(projectDir, 'tracks', 'cohost-voice.wav'), out);

  // The events: every lane's, sorted on the session clock, each saying which segment's connection it came
  // from. Reply numbers start again in every connection, so a reply is known by its lane and its number.
  const lines: { t: number; [key: string]: unknown }[] = [];
  for (const lane of lanes) {
    const raw = await fsp.readFile(path.join(projectDir, 'lanes', lane, 'events', 'session.jsonl'), 'utf8').catch(() => '');
    for (const text of raw.split('\n')) {
      if (!text.trim()) continue;
      try {
        const line = JSON.parse(text) as { t: number };
        if (typeof line.t === 'number') lines.push({ ...line, lane, segment: segmentOf(lane) });
      } catch {
        // A torn last line (the engine stopped mid-write) is left out, not the whole lane.
      }
    }
  }
  lines.sort((a, b) => a.t - b.t);
  await fsp.mkdir(path.join(projectDir, 'events'), { recursive: true });
  await fsp.writeFile(path.join(projectDir, 'events', 'session.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n') + (lines.length ? '\n' : ''));

  // The note that says whose memory the session's words belong to (render/words.ts): the first connection's.
  const memoryNote = path.join(projectDir, 'events', 'memory.json');
  if (!fs.existsSync(memoryNote)) {
    for (const lane of lanes) {
      const note = path.join(projectDir, 'lanes', lane, 'events', 'memory.json');
      if (fs.existsSync(note)) {
        await fsp.copyFile(note, memoryNote).catch(() => undefined);
        break;
      }
    }
  }

  // Onto the timeline, once the camera has written it.
  const timelineFile = path.join(projectDir, 'timeline.json');
  const cohostVoiceSec = dataBytes / BYTES_PER_SECOND;
  const waitMs = options.waitMs ?? 45_000;
  let onTimeline = false;
  let preview: string | null = null;
  for (let waited = 0; ; waited += 500) {
    const raw = await fsp.readFile(timelineFile, 'utf8').catch(() => null);
    if (raw) {
      const timeline = JSON.parse(raw) as Timeline;
      timeline.tracks = [
        ...timeline.tracks.filter((track) => track.id !== 'cohost-voice'),
        { id: 'cohost-voice', kind: 'audio', file: 'tracks/cohost-voice.wav', offsetSec: 0, durationSec: cohostVoiceSec, sampleRate: LIVE_SAMPLE_RATE },
      ];
      timeline.events = 'events/session.jsonl';
      await fsp.writeFile(timelineFile, JSON.stringify(timeline, null, 2));
      onTimeline = true;
      preview = await writePreview(projectDir, timeline);
      break;
    }
    if (waited >= waitMs) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return { projectDir, cohostVoiceSec, eventCount: lines.length, onTimeline, preview };
}
