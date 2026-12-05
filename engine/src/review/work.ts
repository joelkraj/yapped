import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { PoseChange, Timeline } from '@yapped/shared';
import { getChannel, sessionInfo } from '../channels.js';
import { painter } from '../cohost/paint.js';
import { projectsDir as realProjectsDir, repoRoot } from '../config.js';
import { checkPackaging, leftOut, readEditorial, subtract } from '../editing/evidence.js';
import { LONG_DIR, queueOf, type QueueEntry } from '../editing/long.js';
import { onVideoClock, renderSegment as realRenderSegment, youtubeChapters, type SegmentCandidate } from '../editing/long-segments.js';
import { referencedEdits } from '../editing/references.js';
import { mediaIdentity, outputOf, sha256, stageKey } from '../editing/stages.js';
import { UserError } from '../http-util.js';
import { studioFree } from '../live/open.js';
import { buildEdit as realBuild, editStyle, type BuiltEdit, type SessionEvent } from '../render/autoedit.js';
import { buildSteps } from '../render/builds.js';
import { renderShort as realRender } from '../render/layout.js';
import { renderOf, SESSION } from '../shorts.js';
import { boundsProblem, claimRevisionId, CLIP_ID, currentOf, readClip, readClips, REVIEW_DIR, serial, withBounds, writeClip, type ClipRecord, type ClipRevision } from './clips.js';

/**
 * Making a reviewed clip's new revision: its edit decision built from the new boundaries, then its video
 * rendered, the same build and render the producer uses. It is heavy work, so it waits its turn behind the
 * studio's lease exactly as the producer's cutting does (live/open.ts `studioFree`): nothing renders while
 * Joel records. One job runs at a time; what is queued is on disk in the clip's record, so a restart picks
 * it up again.
 *
 * Nothing here posts, and by default nothing calls a paid service: the title is checked against the new
 * cut by rules (editing/evidence.ts `checkPackaging`), and a title that now claims what the cut no longer
 * shows is replaced by the plain one, with the old one kept. The producer's build (render/autoedit.ts
 * `buildEdit`) would ask a model for the cohost's faces and may paint a build-off's pictures; a trim does
 * neither unless switched on:
 *   YAPPED_REVIEW_FACES=model  ask the model for the faces again (one small text-model call per ten turns
 *                              of the cut, Gemini flash-lite or the Haiku fallback: well under a cent a trim).
 *                              Off: the faces the revision it came from had are carried over by time.
 *   YAPPED_REVIEW_PAINT=on     let the build paint a build-off's pictures that were never painted (one
 *                              image-model call per picture, cohost/paint.ts). Off: such a trim is refused
 *                              with the reason, before anything is built.
 */

/** The version of this work: a change that should make finished revisions be made again bumps it. */
export const REVIEW_VERSION = '1';

export interface ReviewDeps {
  projectsDir: () => string;
  /** Resolves when heavy work may start (the studio lease). */
  free: (onWait: () => void) => Promise<void>;
  /** Edit ids of a session that a publishing record names. Throws when the records cannot be read. */
  references: (sessionId: string) => Promise<Set<string>>;
  build: typeof realBuild;
  render: typeof realRender;
  renderSegment: typeof realRenderSegment;
  now: () => Date;
  log: (line: string) => void;
  /** Whether building this session's edit would paint pictures (render/builds.ts `ensureBuilds`'s own test). */
  wouldPaint: (projectDir: string, events: SessionEvent[]) => boolean;
}

const defaults: ReviewDeps = {
  projectsDir: () => realProjectsDir,
  // The same quiet the producer waits for after a recording ends (produce.ts drain).
  free: (onWait) => studioFree(45_000, onWait),
  references: async (sessionId) => (await referencedEdits(realProjectsDir, sessionId)).edits,
  build: realBuild,
  render: realRender,
  renderSegment: realRenderSegment,
  now: () => new Date(),
  log: (line) => console.log(`[review] ${line}`),
  wouldPaint: (projectDir, events) => process.env.YAPPED_BUILDS !== 'off' && !!painter() && !!buildSteps(events) && !fs.existsSync(path.join(projectDir, 'builds', 'manifest.json')),
};

/**
 * The faces of a new cut taken from the revision it came from, so a trim asks no model: a turn the old cut
 * also had keeps its face, a turn that is new takes the face in effect at its time, and one before them all
 * keeps the build's plain face.
 */
export function carryFaces(poses: PoseChange[] | undefined, from: PoseChange[] | undefined): PoseChange[] | undefined {
  if (!poses || !from?.length) return poses;
  const old = [...from].sort((a, b) => a.atSec - b.atSec);
  return poses.map((p) => {
    const same = old.find((f) => Math.abs(f.atSec - p.atSec) < 0.05);
    const before = same ?? old.filter((f) => f.atSec <= p.atSec).at(-1);
    return before ? { ...p, pose: before.pose } : p;
  });
}

/** The session time a point on a cut's own clock is at (the inverse of long-segments.ts `onVideoClock`). */
export function onSessionClock(t: number, pieces: { startSec: number; endSec: number }[]): number | null {
  let before = 0;
  for (const [i, piece] of pieces.entries()) {
    const length = piece.endSec - piece.startSec;
    // A point exactly at a join is the start of the next piece.
    if (t < before + length || (i === pieces.length - 1 && t <= before + length)) return t < before ? null : piece.startSec + (t - before);
    before += length;
  }
  return null;
}

/**
 * A segment's chapters on a trimmed cut's clock: each is taken back to where it is in the recording (on the
 * old pieces' clock, which skips what was left out), then put on the new pieces' clock. A chapter the new
 * start cut past opens the video at 0:00; one past the new end is gone.
 */
export function movedChapters(chapters: { atSec: number; title: string }[], oldPieces: { startSec: number; endSec: number }[], newPieces: { startSec: number; endSec: number }[]) {
  const start = newPieces[0]?.startSec ?? 0;
  const out: { atSec: number; title: string }[] = [];
  for (const c of chapters) {
    const at = onSessionClock(c.atSec, oldPieces);
    if (at === null) continue;
    const moved = at < start ? 0 : onVideoClock(at, newPieces);
    if (moved !== null) out.push({ atSec: Math.round(moved * 100) / 100, title: c.title });
  }
  return out;
}

let deps: ReviewDeps = defaults;
/** For tests: replace what does the work. */
export function setReviewDeps(patch: Partial<ReviewDeps>): void {
  deps = { ...deps, ...patch };
}
export const reviewDeps = () => deps;

const rel = (projectDir: string, file: string) => path.relative(projectDir, file).split(path.sep).join('/');
const errorOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function projectOf(sessionId: string): string {
  if (!SESSION.test(sessionId) || sessionId.startsWith('_')) throw new UserError('That is not a session.');
  return path.join(deps.projectsDir(), sessionId);
}

async function readTimeline(projectDir: string): Promise<Timeline> {
  try {
    return JSON.parse(await fsp.readFile(path.join(projectDir, 'timeline.json'), 'utf8')) as Timeline;
  } catch {
    throw new UserError('That session has no recording.', 404);
  }
}

/** The queue entry a clip is, or a refusal. */
export async function entryOf(projectDir: string, clipId: string): Promise<QueueEntry> {
  if (!CLIP_ID.test(clipId)) throw new UserError('That is not a clip of the queue.');
  const queue = await queueOf(projectDir);
  if (!queue) throw new UserError('That session has no review queue.', 404);
  const entry = queue.entries.find((e) => e.id === clipId);
  if (!entry) throw new UserError('That clip is not in the review queue.', 404);
  return entry;
}

/** A segment entry's id is `segment-<segment id>`. */
const segmentIdOf = (entry: QueueEntry) => entry.source.segmentId;

/** Revision 1, as the producer made the clip: what the queue says, read from disk. */
export async function producerRevision(projectDir: string, entry: QueueEntry): Promise<ClipRevision> {
  const spans = entry.source.spans.map((s) => ({ startSec: s.startSec, endSec: s.endSec }));
  const base = { n: 1, spans, startSec: spans[0]?.startSec ?? 0, endSec: spans.at(-1)?.endSec ?? 0, by: 'producer' as const, at: '', title: entry.title };
  if (entry.kind === 'segment') {
    const folder = path.posix.join(LONG_DIR.split(path.sep).join('/'), 'segments', segmentIdOf(entry));
    const video = fs.existsSync(path.join(projectDir, folder, 'segment.mp4')) ? `${folder}/segment.mp4` : undefined;
    return { ...base, editId: folder, state: video ? 'ready' : 'unrendered', ...(video ? { video } : {}) };
  }
  const editId = entry.lineage.editId ?? entry.id;
  const render = await renderOf(projectDir, editId);
  return { ...base, editId, state: render ? 'ready' : 'unrendered', ...(render ? { video: rel(projectDir, render.file) } : {}) };
}

/** A clip's record, or a new one holding only the producer's revision (not written until something changes). */
export async function recordOf(projectDir: string, entry: QueueEntry): Promise<ClipRecord> {
  const was = await readClip(projectDir, entry.id);
  if (was) return was;
  return { v: 1, sessionId: path.basename(projectDir), clipId: entry.id, kind: entry.kind, current: 1, revisions: [await producerRevision(projectDir, entry)], history: [] };
}

// ---------- The two changes Joel can make ----------

/**
 * New boundaries for a clip, as a new revision made from `from` (the current one when not said). It is
 * queued to be built and rendered; the clip points at it straight away, and going back is one step.
 */
export async function adjustClip(req: { sessionId: string; clipId: string; startSec: number; endSec: number; from?: number; note?: string }): Promise<ClipRecord> {
  const projectDir = projectOf(req.sessionId);
  const timeline = await readTimeline(projectDir);
  const entry = await entryOf(projectDir, req.clipId);
  const record = await serial(async () => {
    const record = await recordOf(projectDir, entry);
    const base = req.from !== undefined ? record.revisions.find((r) => r.n === req.from) : currentOf(record);
    if (!base) throw new UserError(`There is no revision ${req.from} of that clip.`);
    const startSec = Number(req.startSec);
    const endSec = Number(req.endSec);
    const spans = withBounds(base.spans, startSec, endSec);
    const problem = boundsProblem(entry.kind, startSec, endSec, timeline.durationSec, spans);
    if (problem) throw new UserError(problem);
    if (JSON.stringify(spans) === JSON.stringify(base.spans.map((s) => ({ startSec: Math.round(s.startSec * 100) / 100, endSec: Math.round(s.endSec * 100) / 100 })))) throw new UserError('Those are the boundaries it already has.');
    let named: Set<string> | null;
    try {
      named = await deps.references(req.sessionId);
    } catch {
      // Not knowing what is posted: no id a record might name is taken, and new ids are never named.
      named = null;
    }
    const n = Math.max(...record.revisions.map((r) => r.n)) + 1;
    const used = new Set(record.revisions.map((r) => r.editId.split('/').at(-1)!));
    const claimed =
      entry.kind === 'moment'
        ? await claimRevisionId({ clipId: entry.id, from: n, folderOf: (id) => path.join(projectDir, 'edits', id), decisionOf: (id) => path.join(projectDir, 'edits', `${id}.json`), named, used })
        : await claimRevisionId({ clipId: entry.id, from: n, folderOf: (id) => path.join(projectDir, REVIEW_DIR, 'segments', id), named, used });
    const editId = entry.kind === 'moment' ? claimed.id : `${REVIEW_DIR.split(path.sep).join('/')}/segments/${claimed.id}`;
    const at = deps.now().toISOString();
    const revision: ClipRevision = { n, editId, spans, startSec: spans[0]!.startSec, endSec: spans.at(-1)!.endSec, by: 'creator', at, parent: base.n, ...(req.note ? { note: String(req.note).slice(0, 200) } : {}), state: 'queued', title: base.title ?? entry.title };
    record.revisions.push(revision);
    record.current = n;
    record.history.push({ at, action: 'adjust', n, detail: `from revision ${base.n}: ${spans[0]!.startSec.toFixed(2)}–${spans.at(-1)!.endSec.toFixed(2)} s (was ${base.startSec.toFixed(2)}–${base.endSec.toFixed(2)} s)` });
    await writeClip(projectDir, record);
    return record;
  });
  enqueue(req.sessionId, req.clipId, record.current);
  return record;
}

/** Make an earlier revision the clip again. Nothing is deleted: the later ones stay in the list. */
export async function revertClip(req: { sessionId: string; clipId: string; n: number }): Promise<ClipRecord> {
  const projectDir = projectOf(req.sessionId);
  const entry = await entryOf(projectDir, req.clipId);
  return serial(async () => {
    const record = await recordOf(projectDir, entry);
    const to = record.revisions.find((r) => r.n === Number(req.n));
    if (!to) throw new UserError(`There is no revision ${req.n} of that clip.`);
    if (to.state === 'failed') throw new UserError(`Revision ${to.n} could not be made (${to.error ?? 'no reason kept'}), so there is nothing to go back to. Try it again first.`);
    if (record.current === to.n) throw new UserError(`Revision ${to.n} is already the one in use.`);
    const was = record.current;
    record.current = to.n;
    record.history.push({ at: deps.now().toISOString(), action: 'revert', n: to.n, detail: `back to revision ${to.n} from revision ${was}` });
    await writeClip(projectDir, record);
    return record;
  });
}

/** Queue a failed revision again (the reason stays in the history). */
export async function retryRevision(req: { sessionId: string; clipId: string; n: number }): Promise<ClipRecord> {
  const projectDir = projectOf(req.sessionId);
  const record = await serial(async () => {
    const record = await readClip(projectDir, req.clipId);
    const revision = record?.revisions.find((r) => r.n === Number(req.n));
    if (!record || !revision) throw new UserError('There is no such revision.', 404);
    if (revision.state !== 'failed') throw new UserError(`Revision ${revision.n} has not failed.`);
    record.history.push({ at: deps.now().toISOString(), action: 'requeued', n: revision.n, detail: `tried again after: ${revision.error ?? 'no reason kept'}` });
    revision.state = 'queued';
    delete revision.error;
    await writeClip(projectDir, record);
    return record;
  });
  enqueue(req.sessionId, req.clipId, Number(req.n));
  return record;
}

// ---------- The heavy work, one at a time, behind the lease ----------

interface Job {
  sessionId: string;
  clipId: string;
  n: number;
}
const pending: Job[] = [];
let running: Promise<void> | null = null;
let waitingForStudio = false;
/** Bumped by a reset (tests), so a drain left waiting from before does nothing when it wakes. */
let generation = 0;

/** What the queue is doing, for the studio. */
export const workState = () => ({ pending: pending.map((j) => `${j.sessionId}/${j.clipId}#${j.n}`), running: !!running, waitingForStudio });

function enqueue(sessionId: string, clipId: string, n: number) {
  if (pending.some((j) => j.sessionId === sessionId && j.clipId === clipId && j.n === n)) return;
  pending.push({ sessionId, clipId, n });
  if (!running) {
    const mine = drain(generation).finally(() => {
      if (running === mine) running = null;
    });
    running = mine;
  }
}

/** For tests: resolves when everything queued has been done. */
export async function settled(): Promise<void> {
  while (running) await running;
}

async function drain(gen: number) {
  for (let job = pending.shift(); job; job = pending.shift()) {
    waitingForStudio = true;
    await deps.free(() => deps.log(`${job.clipId} r${job.n} waits for the studio to be free`));
    waitingForStudio = false;
    if (gen !== generation) return;
    await make(job).catch((err: unknown) => deps.log(`${job.clipId} r${job.n}: ${errorOf(err)}`));
  }
}

async function setState(projectDir: string, job: Job, patch: Partial<ClipRevision>, event?: { action: 'rendered' | 'failed'; detail: string }): Promise<ClipRevision | null> {
  return serial(async () => {
    const record = await readClip(projectDir, job.clipId);
    const revision = record?.revisions.find((r) => r.n === job.n);
    if (!record || !revision) return null;
    Object.assign(revision, patch);
    if (patch.state && patch.state !== 'failed') delete revision.error;
    if (event) record.history.push({ at: deps.now().toISOString(), action: event.action, n: job.n, detail: event.detail });
    await writeClip(projectDir, record);
    return revision;
  });
}

async function readEvents(projectDir: string, timeline: Timeline): Promise<SessionEvent[]> {
  const text = await fsp.readFile(path.join(projectDir, timeline.events ?? 'events/session.jsonl'), 'utf8').catch(() => '');
  const out: SessionEvent[] = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as SessionEvent);
    } catch {
      // A line cut off by a crash.
    }
  }
  return out;
}

/** Write a file that must not exist yet, whole or not at all. */
async function writeNew(file: string, text: string) {
  if (fs.existsSync(file)) throw new Error(`${path.basename(file)} is already there, and is never written over`);
  const temp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(temp, text, { flag: 'wx' });
  if (fs.existsSync(file)) {
    await fsp.rename(temp, `${file}.unused-${Date.now()}`);
    throw new Error(`${path.basename(file)} appeared while it was being written, and is never written over`);
  }
  await fsp.rename(temp, file);
}

async function make(job: Job) {
  const projectDir = projectOf(job.sessionId);
  const record = await readClip(projectDir, job.clipId);
  const revision = record?.revisions.find((r) => r.n === job.n);
  if (!record || !revision || revision.state === 'ready') return;
  const timeline = await readTimeline(projectDir);
  const source = sha256((await Promise.all(timeline.tracks.map(async (t) => `${t.id}:${await mediaIdentity(path.join(projectDir, t.file))}`))).join('|'));
  try {
    if (record.kind === 'segment') await makeSegment(projectDir, timeline, record, revision, job, source);
    else await makeMoment(projectDir, timeline, record, revision, job, source);
  } catch (err) {
    await setState(projectDir, job, { state: 'failed', error: errorOf(err).slice(0, 500) }, { action: 'failed', detail: errorOf(err).slice(0, 200) });
    deps.log(`${job.clipId} revision ${job.n} could not be made: ${errorOf(err)}`);
  }
}

/** The edit of the nearest revision up this one's line whose decision is on disk, else the producer's. */
async function builtAncestor(projectDir: string, record: ClipRecord, revision: ClipRevision): Promise<BuiltEdit | null> {
  const seen = new Set<number>([revision.n]);
  const line: ClipRevision[] = [];
  for (let r = record.revisions.find((x) => x.n === revision.parent); r && !seen.has(r.n); r = record.revisions.find((x) => x.n === r!.parent)) {
    seen.add(r.n);
    line.push(r);
  }
  if (!seen.has(1)) line.push(record.revisions[0]!);
  for (const r of line) {
    const edit = await fsp
      .readFile(path.join(projectDir, 'edits', `${r.editId}.json`), 'utf8')
      .then((t) => JSON.parse(t) as BuiltEdit)
      .catch(() => null);
    if (edit) return edit;
  }
  return null;
}

async function makeMoment(projectDir: string, timeline: Timeline, record: ClipRecord, revision: ClipRevision, job: Job, source: string) {
  const decision = path.join(projectDir, 'edits', `${revision.editId}.json`);
  // What it is made like: the revision it came from, else the producer's edit (its title, opening words and names).
  const parent = record.revisions.find((r) => r.n === revision.parent) ?? record.revisions[0]!;
  // Its hook, names and faces: from the nearest revision up its line that was built (one made from a
  // revision still waiting or failed takes them from that one's own parent, back to the producer's).
  const parentEdit = await builtAncestor(projectDir, record, revision);
  const info = await sessionInfo(projectDir);
  const channel = await getChannel(info.channel);
  const persona = info.persona ?? channel.persona;
  const names = parentEdit?.names ?? { creator: info.creator ?? channel.creator, cohost: persona[0]!.toUpperCase() + persona.slice(1) };
  const hook = parentEdit?.hook;
  const asked = parent.title ?? parentEdit?.title ?? record.clipId;

  let edit: BuiltEdit;
  if (fs.existsSync(decision)) {
    // Built before a restart cut the render off: the decision is kept as it is.
    edit = JSON.parse(await fsp.readFile(decision, 'utf8')) as BuiltEdit;
  } else {
    await setState(projectDir, job, { state: 'building' });
    // The title may only claim what the new cut shows, checked the way the producer checks it.
    const events = await readEvents(projectDir, timeline);
    if (process.env.YAPPED_REVIEW_PAINT !== 'on' && deps.wouldPaint(projectDir, events))
      throw new Error("this session's build pictures were never painted, and building the cut would paint them now, a paid image-model call per picture; set YAPPED_REVIEW_PAINT=on to allow it");
    const askFaces = process.env.YAPPED_REVIEW_FACES === 'model';
    const editorial = await readEditorial(projectDir, events as never, timeline.durationSec);
    const out = leftOut(editorial);
    const packaged = checkPackaging({ title: asked, ...(hook?.sub ? { stake: hook.sub } : {}) }, `${hook?.text || 'The game'}: ${names.creator} vs ${names.cohost}`, { ledger: editorial.ledger, production: editorial.production, names, events: events as never, within: subtract(revision.spans, out), out });
    const built = await deps.build({ projectDir, timeline, id: revision.editId, title: packaged.title, beats: revision.spans, ...(hook ? { hook: { ...hook, ...(packaged.stake ? { sub: packaged.stake } : {}) } } : {}), names, avatarDir: askFaces ? path.join(repoRoot, 'personas', `${persona}-avatar`) : path.join(projectDir, REVIEW_DIR, 'no-faces'), style: editStyle() });
    const poses = askFaces ? built.poses : carryFaces(built.poses, parentEdit?.poses);
    edit = { ...built, ...(poses ? { poses } : {}), id: revision.editId, kind: parentEdit?.kind ?? 'moment', ...(packaged.checks.length ? { packaging: packaged.checks } : {}) };
    await writeNew(decision, JSON.stringify(edit, null, 2));
    await setState(projectDir, job, { title: packaged.title, ...(packaged.title !== asked ? { titleWas: asked } : {}), kept: edit.cuts.map((c) => ({ startSec: c.startSec, endSec: c.endSec })) });
  }
  await setState(projectDir, job, { state: 'rendering' });
  const made = await deps.render({ projectDir, timeline, edit, persona, soundDir: path.join(deps.projectsDir(), '_sounds'), say: deps.log });
  const outputs = [await outputOf(projectDir, decision), await outputOf(projectDir, made.file)];
  const inputs = { decision: outputs[0]!.sha256 ?? 'none', source };
  const config = { version: REVIEW_VERSION, persona, layout: process.env.YAPPED_LAYOUT ?? '' };
  await setState(
    projectDir,
    job,
    { state: 'ready', video: rel(projectDir, made.file), stage: { key: stageKey(inputs, config), inputs, config, outputs, finishedAt: deps.now().toISOString() } },
    { action: 'rendered', detail: `rendered ${made.layout}${made.fellBack ? ` (${made.fellBack})` : ''}` },
  );
}

async function makeSegment(projectDir: string, timeline: Timeline, record: ClipRecord, revision: ClipRevision, job: Job, source: string) {
  let segments: SegmentCandidate[];
  try {
    segments = JSON.parse(await fsp.readFile(path.join(projectDir, LONG_DIR, 'segments.json'), 'utf8')) as SegmentCandidate[];
  } catch {
    throw new Error('the show has no segments.json to make a segment video from');
  }
  const segment = segments.find((s) => s.id === record.clipId);
  if (!segment) throw new Error('that segment is no longer in segments.json');
  await setState(projectDir, job, { state: 'rendering' });
  // The chapters stay where they were in the recording, on the new video's clock.
  const durationSec = Math.round(revision.spans.reduce((sum, s) => sum + s.endSec - s.startSec, 0) * 100) / 100;
  const chapters = youtubeChapters(movedChapters(segment.chapters, segment.pieces, revision.spans).filter((c) => c.atSec < durationSec));
  const outDir = path.join(projectDir, ...revision.editId.split('/'));
  if (fs.existsSync(path.join(outDir, 'segment.mp4'))) throw new Error('a segment video is already in this revision\'s folder, and is never written over');
  const made = await deps.renderSegment({ projectDir, timeline, candidate: { ...segment, pieces: revision.spans, durationSec, chapters: chapters.chapters, youtubeChapters: chapters.ok }, outDir, log: deps.log });
  const outputs = [await outputOf(projectDir, made.file)];
  const inputs = { cut: sha256(JSON.stringify({ pieces: revision.spans, chapters: chapters.chapters, title: segment.title })), source };
  const config = { version: REVIEW_VERSION, kind: 'segment' };
  await setState(
    projectDir,
    job,
    { state: 'ready', video: rel(projectDir, made.file), kept: revision.spans, stage: { key: stageKey(inputs, config), inputs, config, outputs, finishedAt: deps.now().toISOString() } },
    { action: 'rendered', detail: `segment video ${Math.round(made.durationSec)} s` },
  );
}

/** After a restart: queue again every revision that was waiting or cut off part way. Once per process. */
let resumed = false;
export async function resumeReview(): Promise<number> {
  if (resumed) return 0;
  resumed = true;
  let n = 0;
  const sessions = (await fsp.readdir(deps.projectsDir()).catch(() => [] as string[])).filter((name) => SESSION.test(name) && !name.startsWith('_'));
  for (const sessionId of sessions) {
    const projectDir = path.join(deps.projectsDir(), sessionId);
    if (!fs.existsSync(path.join(projectDir, REVIEW_DIR))) continue;
    const { clips } = await readClips(projectDir);
    for (const record of clips.values()) {
      for (const revision of record.revisions) {
        if (revision.state === 'queued' || revision.state === 'building' || revision.state === 'rendering') {
          enqueue(sessionId, record.clipId, revision.n);
          n++;
        }
      }
    }
  }
  return n;
}

/** For tests: forget the queue and the resume. */
export function resetReviewWork(): void {
  pending.length = 0;
  generation++;
  running = null;
  waitingForStudio = false;
  resumed = false;
  deps = defaults;
}
