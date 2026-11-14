import type { CaptureReport, ClockSample, FinishRequest } from '@yapped/shared';
import { engineFetch, engineSocketUrl } from './engine';

const CAM_FORMATS: { mime: string; ext: 'mp4' | 'webm' }[] = [
  { mime: 'video/mp4;codecs=avc1.640028,mp4a.40.2', ext: 'mp4' },
  { mime: 'video/mp4', ext: 'mp4' },
  { mime: 'video/webm;codecs=vp9,opus', ext: 'webm' },
  { mime: 'video/webm', ext: 'webm' },
];

// Chrome's reader for raw frames from a media track. Not in the standard DOM types yet.
interface AudioFrame {
  readonly sampleRate: number;
  readonly numberOfFrames: number;
  /** Capture time in microseconds. */
  readonly timestamp: number;
  copyTo(dest: Float32Array, options: { planeIndex: number; format: 'f32-planar' }): void;
  close(): void;
}
declare const MediaStreamTrackProcessor:
  | (new (init: { track: MediaStreamTrack }) => { readable: ReadableStream<AudioFrame> })
  | undefined;

const BLOCK_SAMPLES = 4800;
/** A jump in capture timestamps bigger than this is treated as lost audio. */
const GAP_THRESHOLD_SEC = 0.02;

async function openSocket(query: Record<string, string>): Promise<WebSocket> {
  const ws = new WebSocket(await engineSocketUrl('/ws/track', query));
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error(`Could not open the ${query.track} connection to the engine`));
  });
}

/** Wait for everything queued on the socket to leave, then close it. */
async function drainAndClose(ws: WebSocket): Promise<void> {
  while (ws.bufferedAmount > 0) await new Promise((r) => setTimeout(r, 50));
  await new Promise<void>((resolve) => {
    ws.onclose = () => resolve();
    ws.close();
  });
}

export interface CaptureHandle {
  sessionId: string;
  camFormat: string;
  /** The instant the session clock started (when the camera began recording), as epoch ms. */
  startedAtEpochMs: number;
  stop(): Promise<CaptureReport>;
}

/**
 * Record the camera (with its own audio, used later to check sync) and the
 * mic as a separate uncompressed track. Both stream to the engine as they
 * are recorded, so nothing large is held in the browser.
 *
 * The mic is read frame by frame from the capture device itself. An earlier
 * version pulled it through an AudioContext, whose clock Chrome slows down
 * after 30 s of silent output; that silently lost audio.
 */
export async function startCapture(stream: MediaStream): Promise<CaptureHandle> {
  const audioTrack = stream.getAudioTracks()[0];
  if (!audioTrack || stream.getVideoTracks().length === 0) {
    throw new Error('Capture needs both a camera and a microphone');
  }
  if (typeof MediaStreamTrackProcessor === 'undefined') {
    throw new Error('This browser cannot read raw microphone audio. Use Chrome on desktop.');
  }
  const format = CAM_FORMATS.find((f) => MediaRecorder.isTypeSupported(f.mime));
  if (!format) throw new Error('This browser cannot record video in a supported format');

  const created = await engineFetch('/api/sessions', { method: 'POST' });
  if (!created.ok) throw new Error('The engine did not start a session');
  const { sessionId } = (await created.json()) as { sessionId: string };

  // Read on a clone so stopping the reader never ends the track the camera recorder uses.
  const micTrack = audioTrack.clone();
  const reader = new MediaStreamTrackProcessor({ track: micTrack }).readable.getReader();
  const first = await reader.read();
  if (first.done) throw new Error('The microphone produced no audio');
  const sampleRate = first.value.sampleRate;

  const [camSocket, micSocket] = await Promise.all([
    openSocket({ session: sessionId, track: 'creator-cam', format: 'media', ext: format.ext }),
    openSocket({ session: sessionId, track: 'creator-mic', format: 'pcm', rate: String(sampleRate) }),
  ]);

  const block = new Int16Array(BLOCK_SAMPLES);
  let filled = 0;
  let samplesSent = 0;
  let silenceFilled = 0;
  const flush = () => {
    if (filled === 0) return;
    micSocket.send(block.slice(0, filled));
    samplesSent += filled;
    filled = 0;
  };
  const push = (sample: number) => {
    block[filled++] = sample;
    if (filled === BLOCK_SAMPLES) flush();
  };

  const firstTimestamp = first.value.timestamp;
  let expectedTimestamp = firstTimestamp;
  let scratch = new Float32Array(0);
  const writeFrame = (frame: AudioFrame) => {
    // If the device skipped ahead, fill the hole with silence so later audio stays aligned.
    const gapSec = (frame.timestamp - expectedTimestamp) / 1e6;
    if (gapSec > GAP_THRESHOLD_SEC) {
      const missing = Math.round(gapSec * sampleRate);
      for (let i = 0; i < missing; i++) push(0);
      silenceFilled += missing;
    }
    if (scratch.length < frame.numberOfFrames) scratch = new Float32Array(frame.numberOfFrames);
    frame.copyTo(scratch, { planeIndex: 0, format: 'f32-planar' });
    for (let i = 0; i < frame.numberOfFrames; i++) {
      const s = Math.max(-1, Math.min(1, scratch[i]!));
      push(s < 0 ? s * 0x8000 : s * 0x7fff);
    }
    expectedTimestamp = frame.timestamp + (frame.numberOfFrames / sampleRate) * 1e6;
    frame.close();
  };

  // Camera: the browser's recorder, sliced into one-second pieces.
  const recorder = new MediaRecorder(stream, {
    mimeType: format.mime,
    videoBitsPerSecond: 8_000_000,
    audioBitsPerSecond: 128_000,
  });
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) camSocket.send(event.data);
  };

  const startedAt = performance.now();
  const startedAtEpochMs = Date.now();
  recorder.start(1000);
  writeFrame(first.value);
  const pump = (async () => {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      writeFrame(next.value);
    }
  })();

  // Every few seconds, note how far the mic's own clock and the sample count
  // have got. If either falls behind the session clock, the mic track has gaps.
  const micClock: ClockSample[] = [];
  const readClock = () =>
    micClock.push({
      wallSec: (performance.now() - startedAt) / 1000,
      audioClockSec: (expectedTimestamp - firstTimestamp) / 1e6,
      samplesSent: samplesSent + filled,
      silenceFilled,
    });
  const clockTimer = setInterval(readClock, 5000);

  return {
    sessionId,
    camFormat: format.mime,
    startedAtEpochMs,
    async stop() {
      const recorderStopped = new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
      });
      recorder.stop();
      await reader.cancel();
      await Promise.all([recorderStopped, pump]);
      const stoppedAt = performance.now();
      micTrack.stop();
      flush();
      clearInterval(clockTimer);
      readClock();

      await Promise.all([drainAndClose(camSocket), drainAndClose(micSocket)]);

      const sessionMs = stoppedAt - startedAt;
      const body: FinishRequest = {
        wallDurationMs: sessionMs,
        micClock,
        tracks: [
          { id: 'creator-cam', startedAtMs: 0, stoppedAtMs: sessionMs, mimeType: recorder.mimeType },
          { id: 'creator-mic', startedAtMs: 0, stoppedAtMs: sessionMs },
        ],
      };
      const res = await engineFetch(`/api/sessions/${sessionId}/finish`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const detail = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(detail.error ?? 'The engine could not finish the session');
      }
      return (await res.json()) as CaptureReport;
    },
  };
}
