import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { PreparedBatch } from '@yapped/shared';
import type { PairFacts } from '../cohost/pair.js';
import { projectsDir, repoRoot } from '../config.js';
import { env } from '../env.js';
import { UserError } from '../http-util.js';
import { isDay, readTopics, type Candidate } from './candidates.js';
import { asCandidate, listInbox, markUsed, type Find } from './inbox.js';
import { DEFAULT_OFF_LIMITS, loadOffLimits, type OffLimits } from './offlimits.js';
import { candidateItem, forecastOf, ITEMS_A_PART, itemsOf, partFor, planStream, refreshPlan, segmentOf, type PlanItem, type PlanSegment, type StreamPlan } from './plan.js';
import { isPartKey, minutesOf, scaleTo, type PartKey } from './template.js';

/**
 * Where a day's stream plan is kept, and the changes Joel makes to it.
 *
 * One file a day, projects/_stream/plans/<day>.json, written whole through a temporary file so a crash
 * leaves the last good one, and one change at a time. Every edit marks what it changed as Joel's
 * (`touched`), so a refresh keeps it, and bumps the plan's rev, so a show made before the edit and not
 * yet begun is made again from the plan as it now is.
 *
 * `planForDay` and `refreshForDay` read what a plan is made from (the day's topics, the inbox, the
 * day's batch of games, the pair's record, the off-limits list) and keep the result. They are free:
 * files only, no model, no request.
 */

export class PlanError extends UserError {}

export const plansDir = (projects = projectsDir) => path.join(projects, '_stream', 'plans');
export const planFile = (day: string, projects = projectsDir) => path.join(plansDir(projects), `${day}.json`);

/** A day's plan, or null when there is none, it cannot be read, or the day is not a day. */
export async function loadPlan(day: string, projects = projectsDir): Promise<StreamPlan | null> {
  if (!isDay(day)) return null;
  try {
    const plan = JSON.parse(await fsp.readFile(planFile(day, projects), 'utf8')) as StreamPlan;
    if (plan?.v !== 1 || plan.day !== day || !Array.isArray(plan.segments)) return null;
    plan.leftOut ??= [];
    plan.dropped ??= [];
    plan.seen ??= [];
    plan.shows ??= {};
    return plan;
  } catch {
    return null;
  }
}

/** Keep a plan, whole. */
export async function savePlan(plan: StreamPlan, projects = projectsDir): Promise<StreamPlan> {
  const file = planFile(plan.day, projects);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const part = `${file}.${randomBytes(3).toString('hex')}.part`;
  await fsp.writeFile(part, JSON.stringify(plan, null, 2));
  await fsp.rename(part, file);
  return plan;
}

const turns = new Map<string, Promise<unknown>>();
/** One change to a day's plan at a time, in the order asked. */
export function inTurn<T>(day: string, projects: string, work: () => Promise<T>): Promise<T> {
  const key = planFile(day, projects);
  const run = (turns.get(key) ?? Promise.resolve()).then(work, work);
  const done = run.catch(() => undefined);
  turns.set(key, done);
  void done.then(() => {
    if (turns.get(key) === done) turns.delete(key);
  });
  return run;
}

// ---------- Joel's edits ----------

function find(plan: StreamPlan, itemId: unknown): { segment: PlanSegment; item: PlanItem; at: number } {
  if (typeof itemId !== 'string' || !itemId) throw new PlanError('Say which item (itemId).');
  for (const segment of plan.segments) {
    const at = segment.plan.items.findIndex((item) => item.id === itemId);
    if (at >= 0) return { segment, item: segment.plan.items[at]!, at };
  }
  throw new PlanError('That item is not in the plan.', 404);
}

const partOf = (plan: StreamPlan, part: unknown): PlanSegment => {
  if (!isPartKey(part)) throw new PlanError('Say which part: open, news, story, drama, react, posts, reset, bit, chat or close.');
  const segment = segmentOf(plan, part);
  if (!segment) throw new PlanError('That part is not in the plan.', 404);
  return segment;
};

const carriesItems = (segment: PlanSegment) => segment.kind !== 'challenge' && segment.kind !== 'break';

const changed = (plan: StreamPlan) => {
  plan.rev += 1;
  return plan;
};

/** Put an item at a place in its part, or in another part. */
export function moveItem(plan: StreamPlan, itemId: unknown, to: { part?: unknown; index?: unknown }): StreamPlan {
  const from = find(plan, itemId);
  const target = to.part === undefined ? from.segment : partOf(plan, to.part);
  if (!carriesItems(target)) throw new PlanError(`${target.title} carries no items.`);
  if (target !== from.segment && target.plan.items.length >= ITEMS_A_PART) throw new PlanError(`${target.title} has ${ITEMS_A_PART} items already.`);
  const index = Number(to.index ?? 0);
  if (!Number.isInteger(index) || index < 0) throw new PlanError('Say where: index 0 is the first place.');
  from.segment.plan.items.splice(from.at, 1);
  from.item.touched = true;
  target.plan.items.splice(Math.min(index, target.plan.items.length), 0, from.item);
  return changed(plan);
}

/** Take an item out. A refresh never brings it back. */
export function dropItem(plan: StreamPlan, itemId: unknown): StreamPlan {
  const { segment, at, item } = find(plan, itemId);
  segment.plan.items.splice(at, 1);
  if (!plan.dropped.includes(item.id)) plan.dropped.push(item.id);
  return changed(plan);
}

/** Add something (a candidate, or one of Joel's finds) to a part, after what is there and before the backups. */
export function addItem(plan: StreamPlan, part: unknown, thing: Candidate, now = Date.now()): StreamPlan {
  const segment = part === undefined ? partOf(plan, partFor(thing) ?? 'news') : partOf(plan, part);
  if (!carriesItems(segment)) throw new PlanError(`${segment.title} carries no items.`);
  if (itemsOf(plan).some((item) => item.id === thing.id)) throw new PlanError('That is already in the plan.', 409);
  if (segment.plan.items.length >= ITEMS_A_PART) throw new PlanError(`${segment.title} has ${ITEMS_A_PART} items already.`);
  const item = candidateItem(thing, { now, touched: true });
  const firstBackup = segment.plan.items.findIndex((one) => one.backup);
  segment.plan.items.splice(firstBackup >= 0 ? firstBackup : segment.plan.items.length, 0, item);
  plan.dropped = plan.dropped.filter((id) => id !== item.id);
  delete segment.problem;
  return changed(plan);
}

/** A backup becomes an item to play. */
export function promoteBackup(plan: StreamPlan, itemId: unknown): StreamPlan {
  const { item } = find(plan, itemId);
  if (!item.backup) throw new PlanError('That item is not a backup.');
  delete item.backup;
  item.touched = true;
  return changed(plan);
}

/** Pin an item (or let it go): a pinned item is Joel's, and a refresh never marks it stale. */
export function pinItem(plan: StreamPlan, itemId: unknown, on = true): StreamPlan {
  const { item } = find(plan, itemId);
  if (on) item.pinned = true;
  else delete item.pinned;
  item.touched = true;
  return changed(plan);
}

const EDITABLE = { title: 120, why: 200, angle: 300, cohost: 700 } as const;

/** Joel's own words for an item: its title, why it is in, his angle, or Gremlin's position. */
export function editItem(plan: StreamPlan, itemId: unknown, fields: Record<string, unknown>): StreamPlan {
  const { item } = find(plan, itemId);
  let any = false;
  for (const [key, max] of Object.entries(EDITABLE) as [keyof typeof EDITABLE, number][]) {
    if (fields[key] === undefined) continue;
    if (typeof fields[key] !== 'string') throw new PlanError(`${key} is a few words.`);
    const words = (fields[key] as string).replace(/\s+/g, ' ').trim().slice(0, max);
    if (key === 'title' && !words) throw new PlanError('An item needs a title.');
    if (words) item[key] = words;
    else delete item[key];
    any = true;
  }
  if (!any) throw new PlanError('Say what to change: title, why, angle or cohost.');
  item.touched = true;
  delete item.stale;
  return changed(plan);
}

/** Joel's own notes for a part. */
export function editNotes(plan: StreamPlan, part: unknown, notes: unknown): StreamPlan {
  const segment = partOf(plan, part);
  if (typeof notes !== 'string') throw new PlanError('Notes are a few words.');
  const words = notes.replace(/\s+/g, ' ').trim().slice(0, 600);
  if (words) segment.plan.notes = words;
  else delete segment.plan.notes;
  segment.notesTouched = true;
  return changed(plan);
}

/** Put something that was left out back in, in its own part or the one asked for. */
export function restoreLeftOut(plan: StreamPlan, candidateId: unknown, part?: unknown, now = Date.now()): StreamPlan {
  const at = plan.leftOut.findIndex((one) => one.candidate.id === candidateId);
  if (at < 0) throw new PlanError('That is not on the left-out list.', 404);
  const { candidate } = plan.leftOut[at]!;
  // (A stranger's post or a music video is restored because Joel read it: it may be planned now.)
  const target = part ?? partFor({ ...candidate, vetted: true, music: false }, { ...DEFAULT_OFF_LIMITS, musicPatterns: [] }) ?? 'news';
  addItem(plan, target, candidate, now);
  plan.rev -= 1; // (addItem counted it already; one change is one rev)
  plan.leftOut.splice(at, 1);
  return changed(plan);
}

/** A new length for the stream: every part rescaled, every item kept. */
export function setMinutes(plan: StreamPlan, minutes: unknown, now = Date.now()): StreamPlan {
  if (typeof minutes !== 'number' && typeof minutes !== 'string') throw new PlanError('Say how many minutes, 60 to 300.');
  const total = minutesOf(minutes, NaN);
  if (!Number.isFinite(total)) throw new PlanError('Say how many minutes, 60 to 300.');
  const shapes = scaleTo(total);
  for (const segment of plan.segments) {
    const shape = shapes.find((one) => one.key === segment.part);
    if (!shape) continue;
    segment.minutes = shape.minutes;
    segment.budgetSec = shape.minutes * 60;
  }
  plan.minutes = total;
  plan.forecast = forecastOf(plan, {}, now);
  return changed(plan);
}

/**
 * One edit from the studio: { op, ... }. op is move { itemId, part?, index }, drop { itemId }, add
 * { part?, findId } (one of the inbox's finds), promote { itemId }, pin / unpin { itemId }, edit { itemId,
 * title?, why?, angle?, cohost? }, notes { part, notes }, restore { candidateId, part? }, minutes { minutes }.
 */
export async function applyEdit(plan: StreamPlan, body: Record<string, unknown>, deps: { projects?: string; now?: number } = {}): Promise<StreamPlan> {
  const now = deps.now ?? Date.now();
  switch (body.op) {
    case 'move':
      return moveItem(plan, body.itemId, { part: body.part, index: body.index });
    case 'drop':
      return dropItem(plan, body.itemId);
    case 'add': {
      const found = (await listInbox({ projects: deps.projects })).find((one) => one.id === body.findId);
      if (!found) throw new PlanError('That find is not in the inbox.', 404);
      addItem(plan, body.part, { ...asCandidate(found, now), id: found.id }, now);
      await markUsed(found.id, plan.day, { projects: deps.projects });
      return plan;
    }
    case 'promote':
      return promoteBackup(plan, body.itemId);
    case 'pin':
      return pinItem(plan, body.itemId, true);
    case 'unpin':
      return pinItem(plan, body.itemId, false);
    case 'edit':
      return editItem(plan, body.itemId, body);
    case 'notes':
      return editNotes(plan, body.part, body.notes);
    case 'restore':
      return restoreLeftOut(plan, body.candidateId, body.part, now);
    case 'minutes':
      return setMinutes(plan, body.minutes, now);
    default:
      throw new PlanError('Say what to do: op is move, drop, add, promote, pin, unpin, edit, notes, restore or minutes.');
  }
}

// ---------- Making and refreshing a day's plan ----------

export interface DayDeps {
  projects?: string;
  repo?: string;
  now?: number;
  /** The day's batch of games. By default the newest kept batch for the day (never a new one: that is the day's prep). */
  batch?: (day: string) => Promise<PreparedBatch | null>;
  /** The pair's record. By default the store's, read from files; none when YAPPED_PAIR=off. */
  pair?: () => Promise<PairFacts | null>;
  offLimits?: OffLimits;
}

async function dayBatch(day: string): Promise<PreparedBatch | null> {
  const { listBatches } = await import('../production/showrunner.js');
  return (await listBatches()).find((batch) => batch.day === day) ?? null;
}

async function pairNow(projects: string, repo: string): Promise<PairFacts | null> {
  if (/^off$/i.test(env('YAPPED_PAIR') ?? '')) return null;
  const { pairFacts } = await import('../cohost/pair-store.js');
  return pairFacts(undefined, { projects, repo }).catch(() => null);
}

async function inputs(day: string, deps: DayDeps) {
  const projects = deps.projects ?? projectsDir;
  const repo = deps.repo ?? repoRoot;
  const [topicsFile, inbox, batch, pair, offLimits] = await Promise.all([
    readTopics(day, projects),
    listInbox({ projects }),
    (deps.batch ?? dayBatch)(day).catch(() => null),
    (deps.pair ?? (() => pairNow(projects, repo)))().catch(() => null),
    deps.offLimits ? Promise.resolve(deps.offLimits) : loadOffLimits(repo),
  ]);
  return { projects, topicsFile, inbox, batch, pair, offLimits };
}

/** The finds a plan holds, noted as used for its day so they are not offered as new again. */
async function noteUsed(plan: StreamPlan, inbox: Find[], projects: string): Promise<void> {
  const held = new Set(itemsOf(plan).filter((item) => item.origin.from === 'inbox').map((item) => item.id));
  for (const find of inbox) if (held.has(find.id) && find.used !== plan.day) await markUsed(find.id, plan.day, { projects });
}

/** Plan a day's stream from what is on file, and keep it. Free. */
export async function planForDay(day: string, opts: DayDeps & { minutes?: number } = {}): Promise<StreamPlan> {
  if (!isDay(day)) throw new PlanError('A day is written like 2026-12-09.');
  const { projects, topicsFile, inbox, batch, pair, offLimits } = await inputs(day, opts);
  return inTurn(day, projects, async () => {
    const plan = planStream({ day, minutes: opts.minutes ?? minutesOf(env('YAPPED_STREAM_MINUTES')), topicsFile, inbox, batch, pair, now: opts.now ?? Date.now(), offLimits });
    // A plan made again for the same day keeps the shows already made from the last one, so they are found (and remade if not begun).
    const had = await loadPlan(day, projects);
    if (had) {
      plan.shows = had.shows ?? {};
      if (had.showRevs) plan.showRevs = had.showRevs;
      plan.rev = had.rev + 1;
    }
    await savePlan(plan, projects);
    await noteUsed(plan, inbox, projects);
    return plan;
  });
}

/** Bring a day's plan up to date, keeping Joel's edits; plan it when there is none yet. Free. */
export async function refreshForDay(day: string, opts: DayDeps = {}): Promise<StreamPlan> {
  if (!isDay(day)) throw new PlanError('A day is written like 2026-12-09.');
  const projects = opts.projects ?? projectsDir;
  if (!(await loadPlan(day, projects))) return planForDay(day, opts);
  const { topicsFile, inbox, batch, pair, offLimits } = await inputs(day, opts);
  return inTurn(day, projects, async () => {
    const plan = await loadPlan(day, projects);
    if (!plan) throw new PlanError('The plan went away while it was being refreshed. Make it again.', 409);
    const next = refreshPlan(plan, topicsFile, inbox, opts.now ?? Date.now(), { offLimits, batch, pair });
    await savePlan(next, projects);
    await noteUsed(next, inbox, projects);
    return next;
  });
}

/** Make one change to a day's plan and keep it. */
export async function editPlan(day: string, body: Record<string, unknown>, opts: { projects?: string; now?: number } = {}): Promise<StreamPlan> {
  const projects = opts.projects ?? projectsDir;
  return inTurn(day, projects, async () => {
    const plan = await loadPlan(day, projects);
    if (!plan) throw new PlanError(`There is no plan for ${day} yet. Make one first.`, 404);
    const next = await applyEdit(plan, body, { projects, now: opts.now });
    next.forecast = forecastOf(next, {}, opts.now ?? Date.now());
    return savePlan(next, projects);
  });
}

export type { PartKey };
