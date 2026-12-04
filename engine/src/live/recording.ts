import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { ffmpeg } from '../ffmpeg.js';

const BYTES_PER_SECOND = LIVE_SAMPLE_RATE * 2;

interface Reply {
  chunks: Buffer[];
  bytes: number;
  text: string;
  /** When the studio began playing it (epoch ms). Unset if it was never played. */
  playedAt?: number;
  /** How much of it was heard before the creator cut it off (ms). Unset if it played to the end. */
  cutMs?: number;
}

export interface SavedRecording {
  projectDir: string;
  cohostVoiceSec: number;
  eventCount: number;
  /** False when the camera recording never finished, so there was no timeline to add to. */
  onTimeline: boolean;
  /** A single watchable file of the whole session (camera, with both voices mixed), or null if it could not be made. */
  preview: string | null;
}

/**
 * Mix the session down to one file to watch: the camera picture with the
 * creator's mic and the cohost's voice, each placed by its timeline offset.
 * It is a quick check that everything lines up, not an edit.
 */
export async function writePreview(dir: string, timeline: Timeline): Promise<string | null> {
  const cam = timeline.tracks.find((track) => track.id === 'creator-cam');
  const voices = timeline.tracks.filter((track) => track.kind === 'audio');
  if (!cam || voices.length === 0) return null;
  const out = path.join(dir, 'preview.mp4');
  const inputs = ['-i', path.join(dir, cam.file)];
  const filters: string[] = [];
  voices.forEach((track, i) => {
    inputs.push('-i', path.join(dir, track.file));
    // A positive offset means the track starts later on the session clock; a negative one means its start is trimmed.
    const place = track.offsetSec >= 0 ? `adelay=${Math.round(track.offsetSec * 1000)}:all=1` : `atrim=start=${(-track.offsetSec).toFixed(3)},asetpts=PTS-STARTPTS`;
    filters.push(`[${i + 1}:a]aresample=48000,${place}[a${i}]`);
  });
  filters.push(`${voices.map((_, i) => `[a${i}]`).join('')}amix=inputs=${voices.length}:duration=longest:normalize=0[mix]`);
  try {
    await ffmpeg(['-y', ...inputs, '-filter_complex', filters.join(';'), '-map', '0:v', '-map', '[mix]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', timeline.durationSec.toFixed(3), '-movflags', '+faststart', out]);
    return out;
  } catch {
    return null;
  }
}

/**
 * What a live session adds to a recorded project: the cohost's voice as it
 * was actually heard, and everything that happened, both on the session clock.
 *
 * The session clock starts when the camera starts recording (the studio
 * tells us that instant). The cohost's audio cannot simply be written out as
 * it arrives, because the voice service sends a whole reply in a burst,
 * faster than it plays, and the creator may cut it off. So each reply is
 * kept whole, and the studio reports when it began to play and how much was
 * heard. The track is assembled from that at the end: silence, with each
 * reply laid in at the moment it was heard and trimmed where it was cut.
 */
export class LiveRecording {
  private events: { at: number; entry: Record<string, unknown> }[] = [];
  private replies = new Map<number, Reply>();
  private project: { dir: string; startEpoch: number; waitForTimelineMs: number } | null = null;
  private saving: Promise<SavedRecording | null> | null = null;

  get attached(): boolean {
    return this.project !== null;
  }

  /** The project folder this session is recorded into, or null. */
  get dir(): string | null {
    return this.project?.dir ?? null;
  }

  /**
   * Tie this live session to a project folder whose camera began recording at `startEpoch`. A show's
   * connection writes a lane of its own and does not wait for the camera's timeline (`waitForTimelineMs`
   * 0): the capture runs on past it, and the lanes are put on the timeline together (show/lanes.ts).
   */
  attach(dir: string, startEpoch: number, waitForTimelineMs = 45_000): void {
    this.project ??= { dir, startEpoch, waitForTimelineMs };
  }

  /** Something happened, now. */
  note(entry: Record<string, unknown>): void {
    this.events.push({ at: Date.now(), entry });
  }

  private reply(id: number): Reply {
    let reply = this.replies.get(id);
    if (!reply) this.replies.set(id, (reply = { chunks: [], bytes: 0, text: '' }));
    return reply;
  }
  replyAudio(id: number, pcm: Buffer): void {
    const reply = this.reply(id);
    reply.chunks.push(pcm);
    reply.bytes += pcm.length;
  }
  replyText(id: number, delta: string): void {
    this.reply(id).text += delta;
  }
  /** `again`: it was stopped under the creator's voice as it began and has started again; where it starts again is where it is heard. */
  played(id: number, atEpochMs: number, again = false): void {
    if (again) this.reply(id).playedAt = atEpochMs;
    else this.reply(id).playedAt ??= atEpochMs;
  }
  cut(id: number, heardMs: number): void {
    const reply = this.replies.get(id);
    if (reply && reply.cutMs === undefined) reply.cutMs = heardMs;
  }

  /** Write the cohost track and the event log into the project and add them to its timeline. Safe to call twice. */
  save(): Promise<SavedRecording | null> {
    return (this.saving ??= this.write());
  }

  private async write(): Promise<SavedRecording | null> {
    if (!this.project) return null;
    const { dir, startEpoch, waitForTimelineMs } = this.project;

    // Lay each reply that was actually played onto the session clock.
    const placed: { id: number; startByte: number; audio: Buffer; text: string; cut: boolean }[] = [];
    for (const [id, reply] of this.replies) {
      if (reply.playedAt === undefined || reply.bytes === 0) continue;
      const startSec = (reply.playedAt - startEpoch) / 1000;
      if (startSec < 0) continue;
      const whole = Buffer.concat(reply.chunks, reply.bytes);
      const cut = reply.cutMs !== undefined && reply.cutMs < (reply.bytes / BYTES_PER_SECOND) * 1000 - 50;
      const heardBytes = cut ? Math.max(0, Math.round((reply.cutMs! / 1000) * LIVE_SAMPLE_RATE)) * 2 : reply.bytes;
      const audio = whole.subarray(0, Math.min(reply.bytes, heardBytes));
      // If it was cut, keep roughly the words that were heard.
      const share = audio.length / reply.bytes;
      const text = cut ? reply.text.slice(0, reply.text.lastIndexOf(' ', Math.floor(reply.text.length * share)) + 1).trim() : reply.text.trim();
      placed.push({ id, startByte: Math.round(startSec * LIVE_SAMPLE_RATE) * 2, audio, text, cut });
    }
    const dataBytes = placed.reduce((end, p) => Math.max(end, p.startByte + p.audio.length), 0);
    const wav = Buffer.alloc(44 + dataBytes);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + dataBytes, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); // PCM
    wav.writeUInt16LE(1, 22); // mono
    wav.writeUInt32LE(LIVE_SAMPLE_RATE, 24);
    wav.writeUInt32LE(BYTES_PER_SECOND, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(dataBytes, 40);
    // Added, not copied: where the reader and the cohost overlap, both are in the track. Copied, the
    // later one erased the earlier (an episode once never announced its first item).
    for (const p of placed) {
      for (let i = 0; i + 1 < p.audio.length; i += 2) {
        const at = 44 + p.startByte + i;
        wav.writeInt16LE(Math.max(-32768, Math.min(32767, wav.readInt16LE(at) + p.audio.readInt16LE(i))), at);
      }
    }
    await fsp.mkdir(path.join(dir, 'tracks'), { recursive: true });
    await fsp.writeFile(path.join(dir, 'tracks', 'cohost-voice.wav'), wav);

    // One line per thing that happened, in order, timed on the session clock.
    const round = (sec: number) => Math.round(sec * 1000) / 1000;
    const lines = [
      ...this.events.map(({ at, entry }) => ({ t: round((at - startEpoch) / 1000), ...entry })),
      ...placed.map((p) => ({
        t: round(p.startByte / BYTES_PER_SECOND),
        type: p.id < 0 ? 'reader-line' : 'cohost-reply',
        reply: p.id,
        durationSec: round(p.audio.length / BYTES_PER_SECOND),
        cut: p.cut,
        text: p.text,
      })),
    ]
      .filter((line) => line.t >= 0)
      .sort((a, b) => a.t - b.t);
    await fsp.mkdir(path.join(dir, 'events'), { recursive: true });
    await fsp.writeFile(path.join(dir, 'events', 'session.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n') + '\n');

    // The camera side writes timeline.json when it finishes; that can take a few seconds after we get here.
    const timelineFile = path.join(dir, 'timeline.json');
    const cohostVoiceSec = dataBytes / BYTES_PER_SECOND;
    let onTimeline = false;
    let preview: string | null = null;
    for (let waited = 0; waited < waitForTimelineMs; waited += 500) {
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
        preview = await writePreview(dir, timeline);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return { projectDir: dir, cohostVoiceSec, eventCount: lines.length, onTimeline, preview };
  }
}
