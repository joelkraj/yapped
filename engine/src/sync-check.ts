import type { SyncResult } from '@yapped/shared';
import { run } from './ffmpeg.js';

const RATE = 8000;

async function decodeMono(file: string, startSec: number, durSec: number): Promise<Float32Array> {
  const { stdout } = await run('ffmpeg', [
    '-v', 'error', '-ss', String(startSec), '-t', String(durSec), '-i', file,
    '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-',
  ]);
  const samples = new Int16Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 2));
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i]! / 32768;
  return out;
}

interface Lag {
  lagSec: number;
  confidence: number;
}

/**
 * Find how far `b` trails `a` by sliding one over the other.
 * Positive lag: the same sound appears later in `b` than in `a`.
 */
async function measureLag(
  a: string,
  b: string,
  startSec: number,
  durSec: number,
  maxLagSec: number,
): Promise<Lag | null> {
  const [x, y] = await Promise.all([decodeMono(a, startSec, durSec), decodeMono(b, startSec, durSec)]);
  const n = Math.min(x.length, y.length);
  const maxLag = Math.round(maxLagSec * RATE);
  if (n < maxLag * 4) return null;

  const from = maxLag;
  const to = n - maxLag;
  let energyX = 0;
  let energyY = 0;
  for (let i = from; i < to; i++) {
    energyX += x[i]! * x[i]!;
    energyY += y[i]! * y[i]!;
  }
  if (energyX < 1e-6 || energyY < 1e-6) return null;

  let best = -Infinity;
  let bestLag = 0;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = from; i < to; i++) sum += x[i]! * y[i + lag]!;
    if (sum > best) {
      best = sum;
      bestLag = lag;
    }
  }
  return { lagSec: bestLag / RATE, confidence: Math.max(0, best / Math.sqrt(energyX * energyY)) };
}

/**
 * Compare the camera file's own audio with the separately recorded mic file,
 * once near the start and once near the end. The difference between the two
 * measurements is drift.
 */
export async function syncCheck(camFile: string, micFile: string, durationSec: number): Promise<SyncResult | null> {
  const window = Math.min(10, durationSec / 2 - 1);
  if (window < 2) return null;
  const maxLag = 0.4;
  const start = await measureLag(camFile, micFile, 0.5, window, maxLag);
  const end = await measureLag(camFile, micFile, durationSec - window - 0.5, window, maxLag);
  if (!start || !end) return null;
  return {
    startLagSec: start.lagSec,
    endLagSec: end.lagSec,
    driftSec: end.lagSec - start.lagSec,
    confidence: Math.min(start.confidence, end.confidence),
  };
}
