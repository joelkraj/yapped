import fsp from 'node:fs/promises';
import type { HealthState } from '@yapped/shared';
import { projectsDir } from '../config.js';
import { env } from '../env.js';

/**
 * How much recording the disk has room for.
 *
 * A show that runs for hours fills the disk as it goes, and the cut that follows it fills more. Nothing
 * watched the free space: a full disk would have stopped the camera file mid-show. Here the free space
 * is read (fs.statfs) and turned into minutes of recording at the rate real sessions are measured to
 * use, so the warning can say "about 90 minutes left" instead of a number of bytes.
 *
 * Below WARN_MINUTES the creator is warned (a health event for the disk). Below HARD_MINUTES the
 * optional work stops: renders and transcription wait (see studioFree in open.ts) until space is
 * freed, so what room there is goes to the recording. Nothing here ever deletes anything: originals
 * are never removed to make room, and cleaning up is the creator's call.
 */

/**
 * Megabytes a minute a whole session folder takes: camera, mic, the cohost's lanes and track, events,
 * the preview and the cut's edits and Shorts. Measured on four sessions of November 2026 (6b90ef 105,
 * f9340e 113, 0130bf 116, 424877 122 MB a minute; the tracks alone were 42 to 46). The whole folder is
 * the honest figure: the cut that follows a recording is written to the same disk.
 */
export const MB_PER_MINUTE = 115;
/** Below this much recording left, the creator is warned. */
export const WARN_MINUTES = 120;
/** Below this much, renders and transcription stop and wait, and the warning says so. */
export const HARD_MINUTES = 15;

export interface DiskReading {
  freeBytes: number;
  totalBytes: number;
  /** Recording minutes the free space holds at the measured rate. */
  minutesLeft: number;
  level: 'ok' | 'low' | 'critical' | 'unknown';
  /** In plain words, for the creator. */
  detail: string;
  at: number;
}

export type FreeSpace = (dir: string) => Promise<{ free: number; total: number }>;

const statfsFreeSpace: FreeSpace = async (dir) => {
  const stats = await fsp.statfs(dir);
  // bavail, not bfree: what this user can actually write.
  return { free: stats.bavail * stats.bsize, total: stats.blocks * stats.bsize };
};
let freeSpace: FreeSpace = statfsFreeSpace;

/** Read free space some other way (a test's stand-in). Returns a function that puts the real one back. */
export function useFreeSpace(probe: FreeSpace): () => void {
  freeSpace = probe;
  return () => void (freeSpace = statfsFreeSpace);
}

function limits() {
  const number = (key: string, fallback: number) => {
    const value = Number(env(key));
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  return { mbPerMinute: number('YAPPED_DISK_MB_PER_MINUTE', MB_PER_MINUTE), warn: number('YAPPED_DISK_WARN_MINUTES', WARN_MINUTES), hard: number('YAPPED_DISK_HARD_MINUTES', HARD_MINUTES) };
}

const asTime = (minutes: number) => (minutes >= 90 ? `${(minutes / 60).toFixed(1)} hours` : `${Math.max(0, Math.floor(minutes))} minutes`);

/** How much recording the disk under `dir` has room for now. */
export async function readDisk(dir = projectsDir, now = Date.now()): Promise<DiskReading> {
  const { mbPerMinute, warn, hard } = limits();
  let space: { free: number; total: number };
  try {
    space = await freeSpace(dir);
  } catch (err) {
    return { freeBytes: 0, totalBytes: 0, minutesLeft: 0, level: 'unknown', detail: `The free disk space could not be read: ${err instanceof Error ? err.message : err}`, at: now };
  }
  const minutesLeft = space.free / (mbPerMinute * 1e6);
  const gb = (space.free / 1e9).toFixed(1);
  const level = minutesLeft < hard ? 'critical' : minutesLeft < warn ? 'low' : 'ok';
  const detail =
    level === 'critical'
      ? `The disk has ${gb} GB free, about ${asTime(minutesLeft)} of recording. Renders and transcription are paused so the recording keeps the room; nothing has been deleted. Free some space to carry on.`
      : level === 'low'
        ? `The disk has ${gb} GB free, about ${asTime(minutesLeft)} of recording at ${mbPerMinute} MB a minute.`
        : `${gb} GB free, about ${asTime(minutesLeft)} of recording.`;
  return { freeBytes: space.free, totalBytes: space.total, minutesLeft, level, detail, at: now };
}

/** The disk's reading as a health state: low is degraded, critical is down. */
export function diskHealth(reading: DiskReading): HealthState {
  const state = reading.level === 'ok' ? 'ok' : reading.level === 'low' ? 'degraded' : reading.level === 'critical' ? 'down' : 'unknown';
  return { component: 'disk', state, detail: reading.detail, at: reading.at };
}

export interface DiskWatch {
  /** The latest reading, or null before the first. */
  last(): DiskReading | null;
  /** Read now (the watch also reads on its own every `everyMs`). */
  check(): Promise<DiskReading>;
  stop(): void;
}

/**
 * Read the disk now and every `everyMs`, and tell `onChange` whenever its level changes (and the first
 * time, if it is not fine). While it is low it is told again every `remindMs`, so a long show does
 * not forget a warning given hours ago.
 */
export function watchDisk(dir: string, onChange: (health: HealthState, reading: DiskReading) => void, options: { everyMs?: number; remindMs?: number; now?: () => number } = {}): DiskWatch {
  const now = options.now ?? Date.now;
  const remindMs = options.remindMs ?? 10 * 60_000;
  let last: DiskReading | null = null;
  let toldAt = 0;
  let stopped = false;
  const check = async () => {
    const reading = await readDisk(dir, now());
    if (stopped) return reading;
    const changed = last ? last.level !== reading.level : reading.level !== 'ok';
    const remind = reading.level !== 'ok' && reading.level !== 'unknown' && reading.at - toldAt >= remindMs;
    last = reading;
    if (changed || remind) {
      toldAt = reading.at;
      onChange(diskHealth(reading), reading);
    }
    return reading;
  };
  void check().catch(() => undefined);
  const timer = setInterval(() => void check().catch(() => undefined), options.everyMs ?? 30_000);
  timer.unref();
  return {
    last: () => last,
    check,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
