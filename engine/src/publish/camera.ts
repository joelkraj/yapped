import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Cut, Timeline } from '@yapped/shared';
import { ffmpeg } from '../ffmpeg.js';
import { readJsonCached } from '../json-cache.js';
import { sha256 } from './outbox.js';
import type { JsonStore } from './store.js';

/**
 * Whether a cut shows the "camera off" picture for most of it, read from what the edit already wrote down.
 *
 * Making the full episode looks at the camera (episode.ts cameraWasOff) and, when it saw nothing but the
 * still card for the whole session, writes a warning into episode/episode.json and into produce.json's
 * episode. That is a fact about the whole recording, so it holds for every Short cut from it too.
 *
 * Such a cut is never approved or sent by a rule (autopilot), and the review says why. A person can still
 * look at it and decide. A session whose episode was never made has no such record, and is not guessed at.
 */

const OFF = /camera was off/i;

const warningsOf = (value: unknown): string[] => {
  const w = (value as { warnings?: unknown } | null)?.warnings;
  return Array.isArray(w) ? w.filter((x): x is string => typeof x === 'string') : [];
};

/** The reason a session's camera counts as off, or undefined when nothing says so. */
export async function cameraOffReason(projectDir: string): Promise<string | undefined> {
  const episode = await readJsonCached(path.join(projectDir, 'episode', 'episode.json'), 'episode-warnings', warningsOf);
  const fromEpisode = episode.state === 'ok' ? episode.value.find((w) => OFF.test(w)) : undefined;
  if (fromEpisode) return fromEpisode;
  const made = await readJsonCached(path.join(projectDir, 'produce.json'), 'produce-episode-warnings', (v) => warningsOf((v as { episode?: unknown } | null)?.episode));
  return made.state === 'ok' ? made.value.find((w) => OFF.test(w)) : undefined;
}

/** The plain words a card and a hold show for it. */
export function cameraOffNote(reason: string): string {
  return `Camera off: ${reason.trim().replace(/\.?$/, '.')} A rule never approves or sends it; watch it before deciding.`;
}

/**
 * A cut can show the "camera off" card even when the session's episode said nothing: the camera was off for
 * only part of the session, or the episode step stopped before it looked (a stretch left out in the middle).
 * So each Short's own stretch of the camera is looked at too, once, and the answer kept.
 *
 * One look a second (fewer for a long cut). A still card changes by nothing from one look to the next and
 * its brightness does not move (7506d8's card: a change of at most 0.11 and a brightness of 50.80 ± 0.01).
 * A real room changes in almost every look: of 30 looks into real cuts, 1, 2 and 6 were unchanged (731f3d,
 * f77276, 37c146), and never five in a row. A cut counts as camera off when at least half of its looks are
 * in still runs of five or more.
 */
export interface StillLook {
  /** Seconds into the camera file. */
  t: number;
  /** How much the picture changed since the look before (YDIF). */
  dif: number;
  /** Mean brightness (YAVG). */
  avg?: number;
}

const STILL_RUN = 5;

/** Whether most of a cut's looks are a still picture: runs of STILL_RUN or more unchanged looks at one brightness. */
export function mostlyStill(looks: StillLook[], share = 0.5): boolean {
  if (looks.length < STILL_RUN + 1) return false;
  let still = 0;
  let run: StillLook[] = [];
  const close = () => {
    if (run.length >= STILL_RUN) still += run.length;
    run = [];
  };
  for (const look of looks.slice(1)) {
    const sameShade = !run.length || look.avg === undefined || run[0]!.avg === undefined || Math.abs(look.avg - run[0]!.avg) < 1;
    if (look.dif < 1 && sameShade) run.push(look);
    else {
      close();
      if (look.dif < 1) run.push(look);
    }
  }
  close();
  return still / (looks.length - 1) >= share;
}

/** Looks at a stretch of the camera file, about one a second (at most 240). Nothing when it cannot be read. */
async function looksAt(file: string, fromSec: number, forSec: number): Promise<StillLook[]> {
  const fps = Math.min(1, 240 / Math.max(1, forSec));
  try {
    const { stdout } = await ffmpeg(['-ss', Math.max(0, fromSec).toFixed(3), '-t', forSec.toFixed(3), '-i', file, '-an', '-vf', `fps=${fps.toFixed(4)},scale=160:-2,signalstats,metadata=print:file=-`, '-f', 'null', '-']);
    const looks: StillLook[] = [];
    for (const block of stdout.toString().split(/(?=frame:)/)) {
      const t = Number(/pts_time:([\d.]+)/.exec(block)?.[1]);
      const dif = Number(/YDIF=([\d.]+)/.exec(block)?.[1]);
      const avg = Number(/YAVG=([\d.]+)/.exec(block)?.[1]);
      if (Number.isFinite(t) && Number.isFinite(dif)) looks.push({ t, dif, ...(Number.isFinite(avg) ? { avg } : {}) });
    }
    return looks;
  } catch {
    return [];
  }
}

interface CutLook {
  v: 1;
  key: string;
  /** The camera file and the stretch looked at, so a changed edit or a new camera file is looked at again. */
  cam: { path: string; bytes: number; mtime: string };
  span: [number, number];
  looks: number;
  off: boolean;
}

const lookFile = (key: string) => `camera/cl-${sha256(key).slice(0, 24)}.json`;

/** Where a cut's camera is: the camera file and the stretch of it the cut uses. Undefined when there is none to look at. */
async function cutCamera(projectDir: string, editId: string): Promise<{ file: string; cam: CutLook['cam']; span: [number, number] } | undefined> {
  const read = async <T>(file: string) => JSON.parse(await fsp.readFile(file, 'utf8')) as T;
  try {
    const [timeline, edit] = await Promise.all([read<Timeline>(path.join(projectDir, 'timeline.json')), read<{ cuts?: Cut[] }>(path.join(projectDir, 'edits', `${editId}.json`))]);
    const track = timeline.tracks.find((t) => t.id === 'creator-cam');
    const cuts = (edit.cuts ?? []).filter((c) => Number.isFinite(c.startSec) && Number.isFinite(c.endSec) && c.endSec > c.startSec);
    if (!track || !cuts.length) return undefined;
    const file = path.join(projectDir, track.file);
    const s = await fsp.stat(file);
    const offset = track.offsetSec ?? 0;
    const span: [number, number] = [Math.min(...cuts.map((c) => c.startSec)) - offset, Math.max(...cuts.map((c) => c.endSec)) - offset];
    return { file, cam: { path: track.file, bytes: s.size, mtime: s.mtime.toISOString() }, span };
  } catch {
    return undefined;
  }
}

const sameLook = (a: CutLook, cam: CutLook['cam'], span: [number, number]) =>
  a.v === 1 && a.cam.path === cam.path && a.cam.bytes === cam.bytes && a.cam.mtime === cam.mtime && Math.abs(a.span[0] - span[0]) < 0.01 && Math.abs(a.span[1] - span[1]) < 0.01;

const CUT_OFF = 'The camera shows a still picture (the "camera off" card) for most of this cut';

/**
 * Whether one cut shows the "camera off" picture: the session's episode said so, or the cut's own stretch of
 * the camera is mostly a still picture. `look: false` only reads what was looked at before (for a list of
 * many cuts); `look: true` looks now when it has not been (for a rule about to send it). A camera that is
 * there but cannot be read is `unreadable`, is not kept, and is not taken as "camera on" by a rule.
 */
export async function cutCameraOff(projectDir: string, editId: string, store: JsonStore, opts: { look: boolean }): Promise<{ reason?: string; looked: boolean; unreadable?: boolean }> {
  const whole = await cameraOffReason(projectDir);
  if (whole) return { reason: whole, looked: true };
  const where = await cutCamera(projectDir, editId);
  if (!where) return { looked: false };
  const key = `${path.basename(projectDir)}/${editId}`;
  const kept = await store.read<CutLook>(lookFile(key)).catch(() => undefined);
  if (kept && sameLook(kept, where.cam, where.span)) return { ...(kept.off ? { reason: CUT_OFF } : {}), looked: true };
  if (!opts.look) return { looked: false };
  const [from, to] = where.span;
  const looks = await looksAt(where.file, from, to - from);
  if (!looks.length) return { looked: false, unreadable: true };
  const off = mostlyStill(looks);
  await store.write(lookFile(key), { v: 1, key, cam: where.cam, span: where.span, looks: looks.length, off } satisfies CutLook).catch(() => undefined);
  return { ...(off ? { reason: CUT_OFF } : {}), looked: true };
}

/** Cuts whose camera has not been looked at yet, looked at one at a time in the background, so the next list shows them. */
const waiting = new Map<string, () => Promise<unknown>>();
let busy: Promise<void> | undefined;
export function lookLater(projectDir: string, editId: string, store: JsonStore): void {
  const key = `${projectDir}|${editId}`;
  if (waiting.has(key)) return;
  waiting.set(key, () => cutCameraOff(projectDir, editId, store, { look: true }));
  busy ??= (async () => {
    for (const [k, work] of waiting) {
      await work().catch(() => undefined);
      waiting.delete(k);
    }
    busy = undefined;
  })();
}

/** Wait for the background looks (for tests and scripts). */
export const looksDone = async () => {
  while (busy) await busy;
};

/**
 * Whether a long video, the full episode or a segment video, shows no picture anywhere in it: the stretches
 * its edit wrote down (episode/episode.json `cameraOff`, a segment's `segment.edit.json` beside its video),
 * each looked at a second at a time when it was made. One stretch is enough for a rule never to approve or
 * send it. A partial stretch is not a fact about the session, so it holds only this video, not the Shorts.
 * Undefined when nothing says so, or the video was made before these were written (not guessed at).
 */
export async function longCameraOff(projectDir: string, editId: string): Promise<string | undefined> {
  type Off = { atSec: number; untilSec: number }[];
  const offOf = (value: unknown, field: 'episode' | 'segment'): Off => {
    const off = field === 'episode' ? (value as { cameraOff?: unknown } | null)?.cameraOff : (value as { cameraOff?: { video?: unknown } } | null)?.cameraOff?.video;
    return Array.isArray(off) ? off.filter((o): o is Off[number] => Number.isFinite(o?.atSec) && Number.isFinite(o?.untilSec)) : [];
  };
  let off: Off = [];
  if (editId === 'episode') {
    const read = await readJsonCached(path.join(projectDir, 'episode', 'episode.json'), 'episode-camera-off', (v) => offOf(v, 'episode'));
    off = read.state === 'ok' ? read.value : [];
  } else if (editId.startsWith('segment-')) {
    const { segmentVideo } = await import('../review/segments.js');
    const video = await segmentVideo(projectDir, editId).catch(() => null);
    if (!video) return undefined;
    const read = await readJsonCached(path.join(path.dirname(video.file), 'segment.edit.json'), 'segment-camera-off', (v) => offOf(v, 'segment'));
    off = read.state === 'ok' ? read.value : [];
  }
  if (!off.length) return undefined;
  const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
  const secs = Math.round(off.reduce((sum, o) => sum + o.untilSec - o.atSec, 0));
  return `The camera shows no picture (black, the "camera off" card or a frozen frame) for ${secs} s of this video: ${off.map((o) => `${clock(o.atSec)}-${clock(o.untilSec)}`).join(', ')}`;
}
