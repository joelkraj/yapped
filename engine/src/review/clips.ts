import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Span } from '../editing/evidence.js';
import type { StageOutput } from '../editing/stages.js';

/**
 * A clip's revisions in the long-show review: Joel's changes to where a suggested Short or segment starts
 * and ends, each kept as a revision of its own, never written over anything.
 *
 * Revision 1 is the clip as the producer made it (the edit, or the segment video, the queue names). Every
 * change of boundaries is a new revision with an edit id of its own, `<clip>-r<k>`, chosen by the same rule
 * the edit uses for a fork (editing/stages.ts, produce.ts): the first k from 2 that nothing on disk has and
 * no publishing record names. The id is claimed by making its folder before anything else, so the producer
 * cutting the same session again cannot land on it. Which revision is the clip now is a pointer; going back
 * to an earlier one moves the pointer and writes a line in the clip's history. Nothing is deleted: a
 * revision that failed stays in the list with its reason.
 *
 * The record is one file per clip, `production/review/clips/<clip>.json` in the project, written whole and
 * renamed into place. It is kept out of `edits/`, where everything ending in .json is read as an edit.
 */

export const REVIEW_DIR = path.join('production', 'review');
export const CLIPS_DIR = path.join(REVIEW_DIR, 'clips');

/** A clip id as the queue writes it: a slug and a short hash, or `segment-<id>`. Anything else is refused. */
export const CLIP_ID = /^[a-z0-9][a-z0-9-]{0,95}$/;

export type RevisionState = 'ready' | 'unrendered' | 'queued' | 'building' | 'rendering' | 'failed';

export interface ClipRevision {
  /** 1 is the producer's. */
  n: number;
  /** Moment: the edit id (`edits/<id>.json`, `edits/<id>/`). Segment: the folder the video is in, inside the project. */
  editId: string;
  /** What was asked for, on the session clock. */
  spans: Span[];
  startSec: number;
  endSec: number;
  by: 'producer' | 'creator';
  at: string;
  /** The revision it was made from. */
  parent?: number;
  note?: string;
  state: RevisionState;
  error?: string;
  /** The rendered video, inside the project, with forward slashes. */
  video?: string;
  /** What the edit actually kept once it was built (silences taken out), on the session clock. */
  kept?: Span[];
  title?: string;
  /** The title the clip had, when it claimed what the new boundaries no longer show and was replaced. */
  titleWas?: string;
  /** What the work was made from and wrote, the way a stage records it (editing/stages.ts). */
  stage?: { key: string; inputs: Record<string, string>; config: Record<string, string | number | boolean>; outputs: StageOutput[]; finishedAt?: string };
}

export interface ClipEvent {
  at: string;
  action: 'adjust' | 'revert' | 'rendered' | 'failed' | 'requeued';
  n: number;
  detail: string;
}

export interface ClipRecord {
  v: 1;
  sessionId: string;
  clipId: string;
  kind: 'moment' | 'segment';
  /** The revision that is the clip now: the one played, and the one approving sends. */
  current: number;
  revisions: ClipRevision[];
  history: ClipEvent[];
}

const r2 = (sec: number) => Math.round(sec * 100) / 100;

export const clipFile = (projectDir: string, clipId: string) => path.join(projectDir, CLIPS_DIR, `${clipId}.json`);

export async function readClip(projectDir: string, clipId: string): Promise<ClipRecord | null> {
  if (!CLIP_ID.test(clipId)) return null;
  let text: string;
  try {
    text = await fsp.readFile(clipFile(projectDir, clipId), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const record = JSON.parse(text) as ClipRecord;
  if (record?.v !== 1 || !Array.isArray(record.revisions)) throw new Error(`the review record of ${clipId} cannot be read`);
  return record;
}

export async function writeClip(projectDir: string, record: ClipRecord): Promise<void> {
  const file = clipFile(projectDir, record.clipId);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(record, null, 2));
  await fsp.rename(temp, file);
}

/** Every clip record of a session. One that cannot be read is said, not skipped silently. */
export async function readClips(projectDir: string): Promise<{ clips: Map<string, ClipRecord>; unreadable: string[] }> {
  const clips = new Map<string, ClipRecord>();
  const unreadable: string[] = [];
  const dir = path.join(projectDir, CLIPS_DIR);
  const names = fs.existsSync(dir) ? (await fsp.readdir(dir)).filter((n) => n.endsWith('.json')) : [];
  for (const name of names) {
    const id = name.slice(0, -5);
    try {
      const record = await readClip(projectDir, id);
      if (record) clips.set(id, record);
    } catch {
      unreadable.push(id);
    }
  }
  return { clips, unreadable };
}

/** The current revision of a clip. */
export const currentOf = (record: ClipRecord): ClipRevision => record.revisions.find((r) => r.n === record.current) ?? record.revisions[0]!;

/** How long the stretches are, together. */
export const lengthOf = (spans: Span[]) => spans.reduce((sum, s) => sum + Math.max(0, s.endSec - s.startSec), 0);

/** The shortest and longest a reviewed Short may be, and a segment. */
export const LIMITS = { moment: { min: 3, max: 180 }, segment: { min: 30, max: 3 * 3600 } } as const;

/**
 * The stretches with new outer boundaries. What lies between them is kept as it was (the producer's inner
 * cuts stay cut); a stretch wholly outside the new boundaries goes, the first one is moved to start at
 * `startSec` and the last to end at `endSec`.
 */
export function withBounds(spans: Span[], startSec: number, endSec: number): Span[] {
  if (!spans.length) return [{ startSec: r2(startSec), endSec: r2(endSec) }];
  const inside = spans.filter((s) => s.endSec > startSec && s.startSec < endSec).map((s) => ({ ...s }));
  if (!inside.length) return [{ startSec: r2(startSec), endSec: r2(endSec) }];
  inside[0]!.startSec = startSec;
  inside[inside.length - 1]!.endSec = endSec;
  return inside.map((s) => ({ startSec: r2(s.startSec), endSec: r2(s.endSec) })).filter((s) => s.endSec - s.startSec > 0.05);
}

/** Whether new boundaries are ones a clip of this kind can have, in plain words when not. */
export function boundsProblem(kind: 'moment' | 'segment', startSec: number, endSec: number, durationSec: number, spans: Span[]): string | null {
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) return 'The start and the end must be numbers of seconds.';
  if (startSec < 0) return 'The start cannot be before the recording begins.';
  if (endSec > durationSec + 0.01) return `The end cannot be after the recording ends (${r2(durationSec)} s).`;
  if (endSec <= startSec) return 'The end must come after the start.';
  const length = lengthOf(spans);
  const { min, max } = LIMITS[kind];
  if (length < min) return `That leaves ${r2(length)} s; a ${kind === 'moment' ? 'Short' : 'segment'} needs at least ${min} s.`;
  if (length > max) return `That makes ${Math.round(length)} s; a ${kind === 'moment' ? 'Short' : 'segment video'} here is at most ${max} s.`;
  return null;
}

/**
 * Claim the id of a new revision: the first `<clip>-r<k>` from `from` whose folder can be made where
 * `dir` says, that no publishing record names and the clip has not used. Making the folder is the claim:
 * it fails if anything (the producer's own fork, another request) got there first, and the next k is tried.
 */
export async function claimRevisionId(opts: { clipId: string; from: number; folderOf: (id: string) => string; decisionOf?: (id: string) => string; named: Set<string> | null; used: Set<string> }): Promise<{ id: string; k: number }> {
  for (let k = Math.max(2, opts.from); k < 10_000; k++) {
    const id = `${opts.clipId}-r${k}`;
    if (opts.used.has(id) || (opts.named !== null && opts.named.has(id))) continue;
    if (opts.decisionOf && fs.existsSync(opts.decisionOf(id))) continue;
    try {
      await fsp.mkdir(path.dirname(opts.folderOf(id)), { recursive: true });
      await fsp.mkdir(opts.folderOf(id));
      return { id, k };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
  }
  throw new Error('no free revision id');
}

/** One mutation of review records at a time in this process, so two quick presses cannot claim one id or lose a line. */
let chain: Promise<unknown> = Promise.resolve();
export function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = chain.then(work, work);
  chain = next.catch(() => undefined);
  return next;
}
