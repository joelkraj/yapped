import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { CaptureCheck, CaptureReport, FinishRequest, Timeline } from '@yapped/shared';
import { projectsDir } from './config.js';
import { ffmpeg, parseRate, probe } from './ffmpeg.js';
import { syncCheck } from './sync-check.js';

const WAV_HEADER_BYTES = 44;
const MEDIA_EXTS = new Set(['mp4', 'webm']);
const TRACK_ID = /^[a-z0-9-]{1,40}$/;
const SESSION_ID = /^[a-zA-Z0-9_-]{1,80}$/;

interface OpenTrack {
  id: string;
  file: string;
  format: 'media' | 'pcm';
  ext: string;
  sampleRate: number;
  bytes: number;
  stream: fs.WriteStream;
  closed: Promise<void>;
}

export interface Session {
  id: string;
  dir: string;
  createdAt: string;
  tracks: Map<string, OpenTrack>;
}

const sessions = new Map<string, Session>();

export async function createSession(): Promise<Session> {
  const createdAt = new Date().toISOString();
  const id = `${createdAt.slice(0, 19).replace(/[:T]/g, '-')}-${randomBytes(3).toString('hex')}`;
  const dir = path.join(projectsDir, id);
  for (const sub of ['tracks', 'events', 'deck', 'edits']) {
    await fsp.mkdir(path.join(dir, sub), { recursive: true });
  }
  const session: Session = { id, dir, createdAt, tracks: new Map() };
  sessions.set(id, session);
  return session;
}

export function getSession(id: string): Session | undefined {
  return SESSION_ID.test(id) ? sessions.get(id) : undefined;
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
  if (params.format === 'pcm') stream.write(Buffer.alloc(WAV_HEADER_BYTES));

  const track: OpenTrack = {
    id: params.trackId,
    file,
    format: params.format,
    ext,
    sampleRate: params.sampleRate ?? 0,
    bytes: 0,
    stream,
    closed: new Promise<void>((resolve, reject) => {
      stream.on('close', () => resolve());
      stream.on('error', reject);
    }),
  };
  session.tracks.set(track.id, track);

  return {
    append(chunk: Buffer) {
      track.bytes += chunk.byteLength;
      stream.write(chunk);
    },
    close() {
      stream.end();
    },
  };
}

async function writeWavHeader(file: string, dataBytes: number, sampleRate: number, channels = 1) {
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

  await writeWavHeader(mic.file, mic.bytes, mic.sampleRate);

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
  return report;
}
