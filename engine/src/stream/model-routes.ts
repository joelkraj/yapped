import type http from 'node:http';
import { budgetBlock } from '../budget/budget.js';
import { projectsDir } from '../config.js';
import type { Guard } from '../guard.js';
import { geminiKey } from '../live/gemini-live.js';
import { sendJson, UserError } from '../http-util.js';
import { isDay, localDay } from './candidates.js';
import { modelWriter, sharpen, spentWords, STREAM_MODEL_SWITCH, streamModelOn, type Writer } from './model.js';
import { forecastOf, type StreamPlan } from './plan.js';
import { inTurn, loadPlan, PlanError, savePlan } from './store.js';
import { applyRead, reactItems, readable, readItems, READS_A_PLAN, readVideo, VIDEO_READ_SWITCH, videoReadOn, type ReadFetch, type ReadItem, type ReadProblem, type VideoRead } from './video-read.js';

/**
 * The stream plan's paid presses (P16), shaped like handleShow and mounted before handleStream:
 *
 * - POST /api/stream/plan/sharpen { day?, confirm? }: one language-model call sharpens the plan's angles,
 *   Gremlin's positions and untimed beats (model.ts). Only with YAPPED_STREAM_MODEL=on, or confirm: true
 *   from a press that showed its price.
 * - POST /api/stream/plan/read-video { day?, itemId, confirm? } or { day?, part: 'react', confirm? }: a
 *   Gemini read of one video, or of the react clip and its backups (video-read.ts). Reads are on unless
 *   YAPPED_VIDEO_READ=off; confirm: true from a priced press reads with it off. At most three a plan.
 *
 * Both answer 409 with the budget's own sentence when the models budget is spent, and 400 "Turn it on
 * first" when their switch is off and the press did not confirm; both are rate-limited. The answer carries
 * the plan and what was spent, an unknown cost as a count of calls, never $0. Every failure leaves the plan
 * exactly as it was and says why in one line. Nothing here runs on opening a screen: both are POSTs.
 */

export interface StreamModelOptions {
  projects?: string;
  clock?: () => number;
  /** The writer that sharpens (getLlm's by default; null: none set up). */
  writer?: () => Promise<Writer | null>;
  /** How Gemini is reached for a read (a test's stand-in). */
  fetch?: ReadFetch;
  /** The Gemini key. Left out: geminiKey(). Null: none. */
  key?: string | null;
  /** Why the models budget allows no call now, or null (budget.ts by default). */
  budget?: () => string | null;
  /** The switches as set (process.env by default). */
  env?: NodeJS.ProcessEnv;
}

export interface Spent {
  usd: number;
  unknownCalls: number;
}

const spendOf = (spent: Spent) => ({ ...spent, said: spentWords(spent) });

/** A request's JSON body, an object. */
async function body(req: http.IncomingMessage, max = 100_000): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).byteLength;
    if (size > max) throw new UserError('That request is too big.', 413);
    chunks.push(chunk as Buffer);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  } catch {
    throw new UserError('That request could not be read.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new UserError('That request could not be read.');
  return parsed as Record<string, unknown>;
}

function dayAsked(value: unknown, now: number): string {
  if (value === undefined || value === null || value === '') return localDay(now);
  if (!isDay(value)) throw new UserError('A day is written like 2026-12-09.');
  return value;
}

// ---------- Sharpening a day's plan ----------

export interface SharpenDayOptions extends Omit<StreamModelOptions, 'fetch' | 'key'> {
  /** A press that showed the price: sharpen even with YAPPED_STREAM_MODEL off. */
  confirm?: boolean;
}

export interface SharpenDayResult {
  day: string;
  plan: StreamPlan | null;
  changed: number;
  said: string;
  problem?: string;
  spent: Spent;
}

/**
 * Sharpen a day's kept plan and keep the result. The plan is read and written in its turn (store.ts
 * inTurn), so an edit Joel makes meanwhile waits rather than being lost. Off unless the switch is on or
 * the press confirmed; a spent budget makes no call.
 */
export async function sharpenForDay(day: string, opts: SharpenDayOptions = {}): Promise<SharpenDayResult> {
  const projects = opts.projects ?? projectsDir;
  const now = (opts.clock ?? Date.now)();
  const none: Spent = { usd: 0, unknownCalls: 0 };
  if (!isDay(day)) throw new PlanError('A day is written like 2026-12-09.');
  if (!streamModelOn(opts.env) && opts.confirm !== true) return { day, plan: await loadPlan(day, projects), changed: 0, said: `Not sharpened: ${STREAM_MODEL_SWITCH} is off.`, problem: 'off', spent: none };
  const budget = opts.budget ?? (() => budgetBlock('models'));
  return inTurn(day, projects, async () => {
    const plan = await loadPlan(day, projects);
    if (!plan) throw new PlanError(`There is no plan for ${day} yet. Make one first.`, 404);
    const blocked = budget();
    if (blocked) return { day, plan, changed: 0, said: `Not sharpened: ${blocked}`, problem: blocked, spent: none };
    const writer = await (opts.writer ?? modelWriter)();
    const done = await sharpen(plan, writer, { budget });
    if (done.changed) {
      done.plan.forecast = forecastOf(done.plan, {}, now);
      await savePlan(done.plan, projects);
    }
    return { day, plan: done.changed ? done.plan : plan, changed: done.changed, said: done.said, ...(done.problem ? { problem: done.problem } : {}), spent: done.spent };
  });
}

/** For prepareDay (P18): sharpen the day's plan when the switch is on or the press confirmed. */
export const sharpenDep = (day: string, opts: SharpenDayOptions = {}) => sharpenForDay(day, opts);

// ---------- Reading videos for a day's plan ----------

export interface ReadDayOptions extends StreamModelOptions {
  /** A press that showed the price: read even with YAPPED_VIDEO_READ off. */
  confirm?: boolean;
}

export interface ReadDayResult {
  day: string;
  plan: StreamPlan | null;
  reads: { itemId: string; ok: boolean; said: string }[];
  said: string;
  spent: Spent;
}

/** Which items a read is asked for: one by id, or the react clip and its backups. */
function targetsOf(plan: StreamPlan, target: { itemId?: unknown; part?: unknown }): ReadItem[] {
  if (target.itemId !== undefined) {
    const item = plan.segments.flatMap((s) => s.plan.items as ReadItem[]).find((one) => one.id === target.itemId);
    if (!item) throw new PlanError('That item is not in the plan.', 404);
    if (!readable(item)) throw new PlanError('Only a YouTube video can be read.');
    return [item];
  }
  if (target.part === 'react') return reactItems(plan);
  throw new PlanError("Say which video: itemId, or part: 'react' for the react clip and its backups.");
}

/**
 * Read the asked-for videos of a day's plan and keep what was read. The reads are made outside the plan's
 * turn (each can take two minutes); what they found is put on the plan as it is then, item by id. At most
 * three items a plan are read; one read already is not read again.
 */
export async function readForDay(day: string, target: { itemId?: unknown; part?: unknown }, opts: ReadDayOptions = {}): Promise<ReadDayResult> {
  const projects = opts.projects ?? projectsDir;
  const clock = opts.clock ?? Date.now;
  const none: Spent = { usd: 0, unknownCalls: 0 };
  if (!isDay(day)) throw new PlanError('A day is written like 2026-12-09.');
  const plan = await loadPlan(day, projects);
  if (!plan) throw new PlanError(`There is no plan for ${day} yet. Make one first.`, 404);
  const answer = (said: string, reads: ReadDayResult['reads'] = [], spent = none, kept: StreamPlan | null = plan): ReadDayResult => ({ day, plan: kept, reads, said, spent });
  if (!videoReadOn(opts.env) && opts.confirm !== true) return answer(`Not read: ${VIDEO_READ_SWITCH} is off.`);
  const blocked = (opts.budget ?? (() => budgetBlock('models')))();
  if (blocked) return answer(`Not read: ${blocked}`);
  const targets = targetsOf(plan, target);
  if (!targets.length) return answer('Nothing to read: the react part has no YouTube video.');
  const key = opts.key === undefined ? geminiKey() : opts.key;
  if (!key) return answer('Not read: no Gemini key is set (GEMINI_API_KEY or GOOGLE_API_KEY). The items keep their feed summaries.');
  const tried = new Set(readItems(plan).map((item) => item.id));
  const reads: ReadDayResult['reads'] = [];
  const results = new Map<string, VideoRead | ReadProblem>();
  const spent: Spent = { usd: 0, unknownCalls: 0 };
  for (const item of targets) {
    if (item.videoRead?.ok) {
      reads.push({ itemId: item.id, ok: true, said: `"${item.title}" was read already.` });
      continue;
    }
    if (!tried.has(item.id) && tried.size >= READS_A_PLAN) {
      reads.push({ itemId: item.id, ok: false, said: `Not read: at most ${READS_A_PLAN} videos are read for one plan.` });
      continue;
    }
    // (Asked again inside the loop: a read before this one may have spent the last of the budget.)
    const read = await readVideo({ videoId: item.embed!.videoId, title: item.title }, { key, ...(opts.fetch ? { fetch: opts.fetch } : {}), now: clock() });
    results.set(item.id, read);
    if (!('problem' in read) || read.billed) {
      tried.add(item.id);
      const usd = 'problem' in read ? null : read.usd;
      if (usd === null) spent.unknownCalls += 1;
      else spent.usd += usd;
    }
  }
  if (!results.size) return answer([...new Set(reads.map((one) => one.said))].join(' ') || 'Nothing was read.', reads);

  const kept = await inTurn(day, projects, async () => {
    const now = await loadPlan(day, projects);
    if (!now) return null;
    let changed = false;
    for (const [itemId, read] of results) {
      const item = now.segments.flatMap((s) => s.plan.items as ReadItem[]).find((one) => one.id === itemId);
      if (!item) {
        reads.push({ itemId, ok: false, said: 'Read, but the item had left the plan meanwhile, so nothing was put on it.' });
        continue;
      }
      const said = applyRead(item, read, clock());
      reads.push({ itemId, ok: !('problem' in read), said });
      changed ||= !('problem' in read) || read.billed;
    }
    if (!changed) return now;
    if (reads.some((one) => one.ok && results.has(one.itemId))) now.rev += 1;
    return savePlan(now, projects);
  });
  const good = reads.filter((one) => one.ok && results.has(one.itemId)).length;
  const said = `${good} of ${results.size} ${results.size === 1 ? 'video' : 'videos'} read. ${[...new Set(reads.map((one) => one.said))].join(' ')}`.trim();
  return answer(said, reads, spent, kept);
}

/** For prepareDay (P18): read the react clip and its backups when reads are on or the press confirmed. */
export const readVideoDep = (day: string, opts: ReadDayOptions = {}) => readForDay(day, { part: 'react' }, opts);

// ---------- The routes ----------

export async function handleStreamModel(req: http.IncomingMessage, res: http.ServerResponse, url: URL, guard: Pick<Guard, 'tooMany'>, opts: StreamModelOptions = {}): Promise<boolean> {
  const { pathname } = url;
  const sharpening = pathname === '/api/stream/plan/sharpen';
  const reading = pathname === '/api/stream/plan/read-video';
  if (!sharpening && !reading) return false;
  if (req.method !== 'POST') return false;
  const asked = await body(req);
  // Each is one or a few paid calls: a few presses a minute is plenty.
  if (typeof guard?.tooMany === 'function' && guard.tooMany(sharpening ? 'stream-sharpen' : 'stream-read-video', sharpening ? 3 : 4)) {
    sendJson(res, 429, { error: sharpening ? 'The plan was sharpened a moment ago. Wait a minute.' : 'A video was read a moment ago. Wait a minute.' });
    return true;
  }
  const day = dayAsked(asked.day, (opts.clock ?? Date.now)());
  const confirm = asked.confirm === true;
  const on = sharpening ? streamModelOn(opts.env) : videoReadOn(opts.env);
  if (!on && !confirm) {
    const which = sharpening ? STREAM_MODEL_SWITCH : VIDEO_READ_SWITCH;
    sendJson(res, 400, { error: `Turn it on first: set ${which}=on in .env, or press the priced button (it sends confirm: true).`, switch: which });
    return true;
  }
  const blocked = (opts.budget ?? (() => budgetBlock('models')))();
  if (blocked) {
    sendJson(res, 409, { error: blocked, spent: spendOf({ usd: 0, unknownCalls: 0 }) });
    return true;
  }
  if (sharpening) {
    const done = await sharpenForDay(day, { ...opts, confirm: true });
    sendJson(res, 200, { day, ok: !done.problem, said: done.said, changed: done.changed, plan: done.plan, spent: spendOf(done.spent) });
    return true;
  }
  if (asked.itemId === undefined && asked.part === undefined) throw new UserError("Say which video: itemId, or part: 'react' for the react clip and its backups.");
  if (asked.part !== undefined && asked.part !== 'react') throw new UserError("Only the react part's videos are read together: part is 'react'.");
  const done = await readForDay(day, { itemId: asked.itemId, part: asked.part }, { ...opts, confirm: true });
  sendJson(res, 200, { day, ok: done.reads.some((one) => one.ok), said: done.said, reads: done.reads, plan: done.plan, spent: spendOf(done.spent) });
  return true;
}
