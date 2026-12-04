import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { CaptureCheck, CaptureReport, FinishRequest, Timeline } from '@yapped/shared';
import { projectsDir } from './config.js';
import { ffmpeg, parseRate, probe } from './ffmpeg.js';
import { syncCheck } from './sync-check.js';
import { compose, composeIfBehind } from './live/compose.js';
import { writeJsonAtomic } from './live/lane.js';
import { holdStudio } from './live/open.js';

const WAV_HEADER_BYTES = 44;
const MEDIA_EXTS = new Set(['mp4', 'webm']);
const TRACK_ID = /^[a-z0-9-]{1,40}$/;
const SESSION_ID = /^[a-zA-Z0-9_-]{1,80}$/;
/** How often a recorded PCM track's header and sidecar are brought up to date while it is written. */
const TRACK_CHECKPOINT_MS = 5000;
/** The capture session, kept in the project so an engine restart can still finish it. */
const CAPTURE_FILE = 'capture.json';

interface OpenTrack {
  id: string;
  file: string;
  format: 'media' | 'pcm';
  ext: string;
  sampleRate: number;
  channels: number;
  bytes: number;
  /** Null for a track found on disk after a restart: it can be finished, not written to. */
  stream: fs.WriteStream | null;
  closed: Promise<void>;
  ended: boolean;
  checkpointAt: number;
  checkpointing: Promise<void> | null;
}

export interface Session {
  id: string;
  dir: string;
  createdAt: string;
  tracks: Map<string, OpenTrack>;
  /** Found in the project after an engine restart rather than opened by this process. */
  fromDisk?: boolean;
}

/** What capture.json holds. */
interface CaptureRecord {
  version: 1;
  id: string;
  createdAt: string;
  /** Set once finishSession has written the timeline: from then on there is nothing to finish. */
  finishedAt: string | null;
  tracks: { id: string; file: string; format: 'media' | 'pcm'; ext: string; sampleRate: number; channels: number }[];
}

const sessions = new Map<string, Session>();
const captureWrites = new Map<string, Promise<void>>();

/** Write the session's capture.json (one write at a time per session, each replacing the file whole). */
function saveCapture(session: Session, finishedAt: string | null = null): Promise<void> {
  const record: CaptureRecord = {
    version: 1,
    id: session.id,
    createdAt: session.createdAt,
    finishedAt,
    tracks: [...session.tracks.values()].map((track) => ({ id: track.id, file: path.basename(track.file), format: track.format, ext: track.ext, sampleRate: track.sampleRate, channels: track.channels })),
  };
  const next = (captureWrites.get(session.id) ?? Promise.resolve())
    .then(() => writeJsonAtomic(path.join(session.dir, CAPTURE_FILE), record))
    .catch((err) => console.error(`[engine] could not write ${CAPTURE_FILE} for ${session.id}: ${err instanceof Error ? err.message : err}`));
  captureWrites.set(session.id, next);
  return next;
}

export async function createSession(): Promise<Session> {
  const createdAt = new Date().toISOString();
  const id = `${createdAt.slice(0, 19).replace(/[:T]/g, '-')}-${randomBytes(3).toString('hex')}`;
  const dir = path.join(projectsDir, id);
  for (const sub of ['tracks', 'events', 'deck', 'edits']) {
    await fsp.mkdir(path.join(dir, sub), { recursive: true });
  }
  const session: Session = { id, dir, createdAt, tracks: new Map() };
  sessions.set(id, session);
  await saveCapture(session);
  return session;
}

export function getSession(id: string): Session | undefined {
  return SESSION_ID.test(id) ? (sessions.get(id) ?? loadSession(id)) : undefined;
}

/**
 * A session this engine did not open: one an earlier run of it was recording when it stopped. Its
 * capture.json says which tracks it had; their files are as the studio left them. It can be finished
 * (finishSession) like any other.
 */
function loadSession(id: string): Session | undefined {
  const dir = path.join(projectsDir, id);
  let record: CaptureRecord;
  try {
    record = JSON.parse(fs.readFileSync(path.join(dir, CAPTURE_FILE), 'utf8')) as CaptureRecord;
  } catch {
    return undefined;
  }
  if (record.version !== 1 || record.id !== id || record.finishedAt) return undefined;
  const session: Session = { id, dir, createdAt: record.createdAt, tracks: new Map(), fromDisk: true };
  for (const kept of record.tracks) {
    if (!TRACK_ID.test(kept.id) || path.basename(kept.file) !== kept.file) continue;
    const file = path.join(dir, 'tracks', kept.file);
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      continue;
    }
    const channels = kept.channels || 1;
    const data = Math.max(0, size - WAV_HEADER_BYTES);
    session.tracks.set(kept.id, {
      id: kept.id,
      file,
      format: kept.format,
      ext: kept.ext,
      sampleRate: kept.sampleRate,
      channels,
      // Whole frames only: a crash can stop a write halfway through a sample.
      bytes: kept.format === 'pcm' ? data - (data % (2 * channels)) : size,
      stream: null,
      closed: Promise.resolve(),
      ended: true,
      checkpointAt: 0,
      checkpointing: null,
    });
  }
  sessions.set(id, session);
  return session;
}

export interface TrackParams {
  trackId: string;
  format: 'media' | 'pcm';
  ext?: string;
  sampleRate?: number;
}

/** Open a file for one incoming track. Returns functions to append and close. */
export function openTrack(session: Session, params: TrackParams) {
  if (!TRACK_ID.test(params.trackId)) throw new Error('bad track id');
  // A session an earlier run of the engine was recording can be finished, not recorded into again: its
  // tracks' clock stopped with that run, and opening one of its files would start it from empty.
  if (session.fromDisk) throw new Error('this session was recorded before the engine restarted; it can only be finished');
  if (session.tracks.has(params.trackId)) throw new Error('track already open');

  let ext: string;
  if (params.format === 'pcm') {
    ext = 'wav';
    if (!params.sampleRate || params.sampleRate < 8000 || params.sampleRate > 192000) {
      throw new Error('bad sample rate');
    }
  } else {
    ext = params.ext ?? '';
    if (!MEDIA_EXTS.has(ext)) throw new Error('bad media extension');
  }

  // Media arrives as a stream with no final index, so it lands in a raw file
  // and is rewritten into a clean one when the session finishes.
  const name = params.format === 'pcm' ? `${params.trackId}.wav` : `${params.trackId}.raw.${ext}`;
  const file = path.join(session.dir, 'tracks', name);
  const stream = fs.createWriteStream(file);
  // A real header from the first byte, with the rate it was opened at. Its lengths start at zero, which
  // readers such as ffmpeg take as "read to the end", and are brought up to date every few seconds
  // (checkpointTrack), so a file cut short by a crash still says what it is.
  if (params.format === 'pcm') stream.write(wavHeader(0, params.sampleRate!, 1));

  const track: OpenTrack = {
    id: params.trackId,
    file,
    format: params.format,
    ext,
    sampleRate: params.sampleRate ?? 0,
    channels: 1,
    bytes: 0,
    stream,
    closed: new Promise<void>((resolve, reject) => {
      stream.on('close', () => resolve());
      stream.on('error', reject);
    }),
    ended: false,
    checkpointAt: Date.now(),
    checkpointing: null,
  };
  session.tracks.set(track.id, track);
  void saveCapture(session);
  if (track.format === 'pcm') void writeSidecar(session, track, 0);
  // While a track is being written the studio is recording: renders and transcription wait (see open.ts)
  // until its file is closed, which follows the studio closing the track or its socket dropping.
  const letGo = holdStudio(session.id, 'capture');
  stream.on('close', letGo);
  stream.on('error', letGo);

  return {
    append(chunk: Buffer) {
      track.bytes += chunk.byteLength;
      stream.write(chunk);
      if (track.format === 'pcm' && Date.now() - track.checkpointAt >= TRACK_CHECKPOINT_MS) void checkpointTrack(session, track);
    },
    close() {
      if (track.ended) return;
      track.ended = true;
      stream.end();
    },
    /**
     * The socket this track was opened for never connected (its handshake failed, or the device went
     * away first). Close the file, so the studio is let go, and forget the track if nothing reached it,
     * so the device can open it again when it reconnects.
     */
    abandon() {
      this.close();
      if (track.bytes > 0 || session.tracks.get(track.id) !== track) return;
      session.tracks.delete(track.id);
      void saveCapture(session);
    },
  };
}

/** A PCM track's sidecar, `tracks/<id>.json`: how to read the file even if its header is lost. */
function writeSidecar(session: Session, track: OpenTrack, dataBytes: number, finished = false): Promise<void> {
  return writeJsonAtomic(path.join(session.dir, 'tracks', `${track.id}.json`), {
    track: track.id,
    file: path.basename(track.file),
    format: 'pcm_s16le',
    sampleRate: track.sampleRate,
    channels: track.channels,
    headerBytes: WAV_HEADER_BYTES,
    dataBytes,
    checkpointAt: new Date().toISOString(),
    finished,
  }).catch((err) => console.error(`[engine] could not write the ${track.id} sidecar: ${err instanceof Error ? err.message : err}`));
}

/**
 * Bring a PCM track's header and sidecar up to the audio that has reached the disk so far. Runs every
 * few seconds while the track is written; the final lengths are written by finishSession.
 */
export function checkpointTrack(session: Session, track: OpenTrack): Promise<void> {
  if (track.format !== 'pcm' || !track.stream) return Promise.resolve();
  if (track.checkpointing) return track.checkpointing;
  track.checkpointAt = Date.now();
  const onDisk = Math.max(0, track.stream.bytesWritten - WAV_HEADER_BYTES);
  const dataBytes = onDisk - (onDisk % (2 * track.channels));
  track.checkpointing = (async () => {
    if (!track.ended) await writeWavHeader(track.file, dataBytes, track.sampleRate, track.channels);
    await writeSidecar(session, track, dataBytes);
  })()
    .catch((err) => console.error(`[engine] could not checkpoint ${track.id}: ${err instanceof Error ? err.message : err}`))
    .finally(() => {
      track.checkpointing = null;
    });
  return track.checkpointing;
}

/** Checkpoint every PCM track of a session now. */
export async function checkpointSession(session: Session): Promise<void> {
  await Promise.all([...session.tracks.values()].map((track) => checkpointTrack(session, track)));
}

function wavHeader(dataBytes: number, sampleRate: number, channels: number): Buffer {
  const header = Buffer.alloc(WAV_HEADER_BYTES);
  const blockAlign = channels * 2;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

async function writeWavHeader(file: string, dataBytes: number, sampleRate: number, channels = 1) {
  const header = wavHeader(dataBytes, sampleRate, channels);
  const handle = await fsp.open(file, 'r+');
  try {
    await handle.write(header, 0, WAV_HEADER_BYTES, 0);
  } finally {
    await handle.close();
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms)),
  ]);
}

/** Whether a capture this engine is recording into `dir` still has a track being written (a show going on). */
export function captureStillRecording(dir: string): boolean {
  const key = path.resolve(dir);
  return [...sessions.values()].some((session) => path.resolve(session.dir) === key && [...session.tracks.values()].some((track) => !track.ended));
}

/**
 * Close out a capture session: finalise the files, measure sync between the
 * camera file and the mic file, write timeline.json and return a report.
 */
export async function finishSession(session: Session, req: FinishRequest): Promise<CaptureReport> {
  const cam = session.tracks.get('creator-cam');
  const mic = session.tracks.get('creator-mic');
  if (!cam || !mic) throw new Error('session needs both creator-cam and creator-mic tracks');

  await withTimeout(Promise.all([cam.closed, mic.closed]), 10_000, 'track files to close');
  sessions.delete(session.id);

  // (After any checkpoint still writing its header, so the final one is last.)
  await mic.checkpointing;
  await writeWavHeader(mic.file, mic.bytes, mic.sampleRate, mic.channels);
  await writeSidecar(session, mic, mic.bytes, true);

  const camFinal = path.join(session.dir, 'tracks', `creator-cam.${cam.ext}`);
  // Safari's recorder now and then writes one frame with an absurd length (82 days, in one phone session).
  // Left alone, ffmpeg drops everything after that frame and then fails, so the session never got a
  // timeline. The threshold keeps the later frames, and the filter zeroes any length over ten seconds.
  const remuxArgs = ['-dts_error_threshold', '1000000000', '-i', cam.file, '-c', 'copy', '-bsf:v', "setts=duration='if(gt(DURATION*TB,10),0,DURATION)'"];
  if (cam.ext === 'mp4') remuxArgs.push('-movflags', '+faststart');
  await ffmpeg([...remuxArgs, camFinal]);
  await fsp.rm(cam.file);

  const [camProbe, micProbe] = await Promise.all([probe(camFinal), probe(mic.file)]);
  const video = camProbe.streams.find((s) => s.codec_type === 'video');
  const camHasAudio = camProbe.streams.some((s) => s.codec_type === 'audio');
  const wallSec = req.wallDurationMs / 1000;
  const shortest = Math.min(camProbe.durationSec, micProbe.durationSec);

  const sync = camHasAudio ? await syncCheck(camFinal, mic.file, shortest) : null;

  const timeline: Timeline = {
    version: 1,
    sessionId: session.id,
    createdAt: session.createdAt,
    durationSec: shortest,
    tracks: [
      { id: 'creator-cam', kind: 'video', file: `tracks/creator-cam.${cam.ext}`, offsetSec: 0, durationSec: camProbe.durationSec },
      {
        id: 'creator-mic',
        kind: 'audio',
        file: 'tracks/creator-mic.wav',
        // A sound at camera time t sits at t + lag in the mic file.
        offsetSec: sync ? -sync.startLagSec : 0,
        durationSec: micProbe.durationSec,
        sampleRate: mic.sampleRate,
      },
    ],
  };
  await fsp.writeFile(path.join(session.dir, 'timeline.json'), JSON.stringify(timeline, null, 2));

  const ms = (s: number) => `${(s * 1000).toFixed(1)} ms`;
  const checks: CaptureCheck[] = [
    { name: 'Camera file written', pass: cam.bytes > 0 && !!video, detail: `${(cam.bytes / 1e6).toFixed(1)} MB` },
    { name: 'Mic file written', pass: mic.bytes > 0, detail: `${(mic.bytes / 1e6).toFixed(1)} MB` },
    {
      name: 'Camera length matches session',
      pass: Math.abs(camProbe.durationSec - wallSec) < 1,
      detail: `${camProbe.durationSec.toFixed(2)} s recorded, ${wallSec.toFixed(2)} s session`,
    },
    {
      name: 'Mic length matches session',
      pass: Math.abs(micProbe.durationSec - wallSec) < 1,
      detail: `${micProbe.durationSec.toFixed(2)} s recorded, ${wallSec.toFixed(2)} s session`,
    },
    sync
      ? {
          name: 'Camera and mic stay in sync',
          pass: Math.abs(sync.driftSec) < 0.04 && sync.confidence > 0.3,
          detail: `drift ${ms(sync.driftSec)} (start ${ms(sync.startLagSec)}, end ${ms(sync.endLagSec)}, match ${sync.confidence.toFixed(2)})`,
        }
      : { name: 'Camera and mic stay in sync', pass: false, detail: 'could not measure (recording too short or silent)' },
  ];
  const silence = req.micClock?.at(-1)?.silenceFilled ?? 0;
  checks.push({
    name: 'No mic audio lost',
    pass: silence / mic.sampleRate < 0.1,
    detail: silence === 0 ? 'no gaps' : `${ms(silence / mic.sampleRate)} of gaps filled with silence`,
  });

  const report: CaptureReport = {
    sessionId: session.id,
    projectDir: session.dir,
    wallDurationSec: wallSec,
    cam: {
      file: camFinal,
      bytes: cam.bytes,
      durationSec: camProbe.durationSec,
      width: video?.width ?? 0,
      height: video?.height ?? 0,
      fps: parseRate(video?.avg_frame_rate),
      codec: video?.codec_name ?? 'unknown',
    },
    mic: { file: mic.file, bytes: mic.bytes, durationSec: micProbe.durationSec, sampleRate: mic.sampleRate },
    sync,
    micClock: req.micClock ?? [],
    checks,
    pass: checks.every((c) => c.pass),
  };
  await fsp.writeFile(path.join(session.dir, 'capture-report.json'), JSON.stringify(report, null, 2));
  await saveCapture(session, new Date().toISOString());
  // Finished after an engine restart: the live connection that was recording into it died with the
  // engine and never sealed its lane, so nothing else will put the cohost and the events on the timeline.
  if (session.fromDisk) {
    await compose(session.dir, { staleAfterMs: 0, preview: false }).catch((err) => console.error(`[engine] could not compose ${session.id} after a restart: ${err instanceof Error ? err.message : err}`));
  } else {
    // (Usually the live connection is waiting for this timeline and does it; see composeIfBehind.)
    await composeIfBehind(session.dir).catch((err) => console.error(`[engine] could not put the cohost on ${session.id}'s timeline: ${err instanceof Error ? err.message : err}`));
  }
  return report;
}
