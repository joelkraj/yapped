import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { PreparedBatch } from '@yapped/shared';
import { amount, budgetBlock, spendStatus, spentOf, spentSentence } from './budget/budget.js';
import type { PairFacts } from './cohost/pair.js';
import { recordLine } from './cohost/pair.js';
import { projectsDir, repoRoot } from './config.js';
import { env } from './env.js';
import { getLlm } from './llm/llm.js';
import type { BriefWriter } from './production/brief.js';
import type { Research } from './production/research.js';
import type { BatchOptions, Readiness, Stock } from './production/showrunner.js';
import type { Fetcher, SourceReport, TopicsFile } from './stream/candidates.js';
import type { Forecast } from './stream/forecast.js';
import type { StreamPlan } from './stream/plan.js';

/**
 * The day, prepared: four games and tonight's stream plan, in one fixed order, written down with what it
 * did and what it cost, so Today can say "Prepared 06:00" or why not.
 *
 * prepareDay runs these steps, each on its own: one that fails is one line saying why, and the rest still run.
 *   1. pair: the record between Joel and Gremlin made again from the session folders (cohost/pair-store.ts).
 *   2. topics: the day's free raw material from the public feeds (stream/candidates.ts gather).
 *      paid topics: with the model, this week's topics looked up again when the kept ones are older than
 *      a day and a half (trends.ts currentTrends: it does not search while they are fresh).
 *   3. games: the day's batch (production/showrunner.ts makeBatch) on this week's topics; the producer's
 *      model writes the briefs and new decks when the model is on and its budget allows, else the plain
 *      rules. A batch already made for the day is kept unless the model is asked for by hand.
 *   4. stream: the day's plan made, or refreshed keeping Joel's edits (stream/store.ts). With the model,
 *      the plan sharpened and the react part's videos read, when those are handed in (P16).
 * Every paid call goes through the models budget and is noted in the ledger by the code that makes it. A
 * spent budget makes the step fall back to the plain rules and say so. What was spent is read from the
 * ledger before and after: dollars, and calls of unknown cost counted, never shown as nothing.
 *
 * The result is kept at projects/_stream/prep/<day>.json, written whole through a temporary file.
 *
 * The morning timer (startPrepTimer, and startDayPrep for the engine) runs it by itself once a day at
 * YAPPED_PREP_AT (06:00 by default, `off` turns it off), or shortly after the engine starts when that time
 * has passed and the day was not prepared. It never runs under the test runner unless a test hands it a
 * clock, and prints nothing on stdout.
 */

// ---------- Shapes ----------

export type PrepBy = 'button' | 'command' | 'timer' | 'start';
export type StepName = 'pair' | 'topics' | 'paid topics' | 'pitches' | 'games' | 'stream' | 'sharpen' | 'video reads';

export interface PrepStep {
  name: StepName;
  state: 'done' | 'failed' | 'skipped';
  detail: string;
  at: string;
}

export interface PrepPart {
  part: string;
  title: string;
  minutes: number;
  items: number;
  /** Said when the part could not be filled ("nothing found"). */
  problem?: string;
}

export interface PrepResult {
  v: 1;
  day: string;
  /** When it finished. */
  at: string;
  startedAt: string;
  by: PrepBy;
  /** Whether the paid steps were asked for. */
  model: boolean;
  steps: PrepStep[];
  games: { batchId: string; made: boolean; challenges: number; readiness: Readiness | null; stock: Stock | null; line: string } | null;
  stream: { parts: PrepPart[]; items: number; problems: string[]; leftOut: number; forecast: Forecast | null; madeBy: StreamPlan['madeBy']; line: string } | null;
  pair: { line: string; games: number; creator: number; cohost: number; draws: number; disputed: number } | null;
  /** Where the day's raw material came from: each source and what it gave. */
  sources: Pick<SourceReport, 'name' | 'state' | 'detail'>[];
  /** Spent on the models budget while it ran. A call whose cost is not known is counted, never taken as nothing. */
  spent: { usd: number; unknownCalls: number; line: string };
}

/**
 * What P16's sharpen or video read gives back (engine/src/stream/model-routes.ts SharpenDayResult and
 * ReadDayResult): the plan as it now is (kept by P16 itself, in the plan's turn), what was done in words,
 * a problem when nothing was, and for reads one line per video.
 */
export interface ModelStepResult {
  plan?: StreamPlan | null;
  said?: string;
  problem?: string;
  reads?: { itemId: string; ok: boolean; said: string }[];
}
/** What prepareDay hands P16: the projects folder, the models budget, and that the prep confirmed the paid step. */
export interface ModelStepOptions {
  projects: string;
  budget: () => string | null;
  confirm: true;
}
/** P16's sharpenDep: sharpen the day's kept plan and keep it. */
export type SharpenDep = (day: string, opts: ModelStepOptions) => Promise<ModelStepResult | null | void>;
/** P16's readVideoDep: read the react part's videos (at most three a plan) and keep what was read. */
export type ReadVideoDep = (day: string, opts: ModelStepOptions) => Promise<ModelStepResult | null | void>;

export interface PrepareInput {
  /** The day (YYYY-MM-DD): today in Joel's time zone by default. */
  day?: string;
  /** Run the paid steps (each through the models budget). */
  model?: boolean;
  /** The stream's length for a new plan, in minutes. */
  minutes?: number;
  /** Read the react part's videos (P16), with the model. */
  readVideos?: boolean;
  by: PrepBy;
  now?: number;
}

/** Everything prepareDay reaches, each replaceable (a test's fakes). Left out, the engine's own. */
export interface PrepareDeps {
  projects?: string;
  repo?: string;
  timeZone?: string;
  /** For the public feeds (a test's fake; the real fetch by default). */
  fetch?: Fetcher;
  rebuildPair?: () => Promise<PairFacts>;
  gatherTopics?: (day: string, now: number) => Promise<TopicsFile>;
  /** This week's topics, looked up again when stale (the paid search). Only ever called with the model. */
  paidTopics?: (now: number) => Promise<{ at: string; trends: unknown[] }>;
  /** The newest batch already made for the day, or null. */
  findBatch?: (day: string) => Promise<PreparedBatch | null>;
  makeBatch?: (opts: BatchOptions) => Promise<PreparedBatch>;
  /** The producer's model that writes briefs and decks. Only ever asked for with the model. */
  writer?: () => Promise<{ write: BriefWriter; name: string } | null>;
  cohost?: () => Promise<string>;
  /** Why the models budget allows no call now, or null. */
  modelBudget?: () => string | null;
  loadPlan?: (day: string) => Promise<StreamPlan | null>;
  planForDay?: (day: string, opts: { minutes?: number; now: number; batch: () => Promise<PreparedBatch | null> }) => Promise<StreamPlan>;
  refreshForDay?: (day: string, opts: { now: number; batch: () => Promise<PreparedBatch | null> }) => Promise<StreamPlan>;
  /** Decks and past games, read from this computer, for the stock and readiness. */
  research?: (now: number) => Promise<Research>;
  /** What the models budget has spent today so far: dollars, and calls of unknown cost. */
  spent?: () => { usd: number; unknown: number };
  sharpen?: SharpenDep;
  readVideo?: ReadVideoDep;
  /** The morning pitch: about twenty games for Joel to pick from (only ever asked for with the model). */
  pitch?: (day: string, now: number) => Promise<{ pitches: { state: string }[] }>;
}

// ---------- Settings ----------

const OFF = /^(off|0|false|no)$/i;
const ON = /^(on|1|true|yes)$/i;

/** The morning prep's time, 'HH:MM', from YAPPED_PREP_AT (06:00 by default), or null when it is off. */
export function prepAt(e: NodeJS.ProcessEnv = process.env): string | null {
  const raw = e.YAPPED_PREP_AT?.trim() ?? '';
  if (!raw) return '06:00';
  if (OFF.test(raw)) return null;
  const m = raw.match(/^(\d{1,2}):(\d\d)$/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return '06:00';
  return `${m[1]!.padStart(2, '0')}:${m[2]}`;
}

/**
 * Whether the prep runs the paid steps by default: the producer's model is on whenever a language-model
 * key is set (production/batch-routes.ts showrunnerModelOn, Joel's green light), off with
 * YAPPED_SHOWRUNNER_MODEL=off. Under the test runner a blank switch is off.
 */
export async function modelByDefault(): Promise<boolean> {
  const { showrunnerModelOn } = await import('./production/batch-routes.js');
  return showrunnerModelOn();
}

/** Whether video reads run in the prep with the model (YAPPED_VIDEO_READ: on by default, `off` turns them off). Off under the test runner unless set. */
export function videoReadsOn(e: NodeJS.ProcessEnv = process.env): boolean {
  const raw = e.YAPPED_VIDEO_READ?.trim() ?? '';
  if (OFF.test(raw)) return false;
  if (ON.test(raw)) return true;
  return !e.NODE_TEST_CONTEXT;
}

/** Whether the prep sharpens the plan with the model (YAPPED_STREAM_MODEL: on with the model unless `off`). */
export function sharpenOn(e: NodeJS.ProcessEnv = process.env): boolean {
  return !OFF.test(e.YAPPED_STREAM_MODEL?.trim() ?? '');
}

// ---------- Where it is kept ----------

export const prepDir = (projects = projectsDir) => path.join(projects, '_stream', 'prep');
export const prepFile = (day: string, projects = projectsDir) => path.join(prepDir(projects), `${day}.json`);

const isDayText = (day: unknown): day is string => {
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day)) return false;
  const at = Date.parse(`${day}T12:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === day;
};

/** Joel's day (YYYY-MM-DD) at a time, in his time zone (this computer's unless one is given): the producer's dayOf. */
export function localDay(now: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** The time of day (HH:MM, 24 hours) in Joel's time zone. */
export function localTime(now: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('hour')}:${get('minute')}`;
}

const dayBefore = (day: string) => new Date(Date.parse(`${day}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

async function writeWhole(file: string, value: unknown): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const part = `${file}.${randomBytes(3).toString('hex')}.part`;
  await fsp.writeFile(part, JSON.stringify(value, null, 2));
  await fsp.rename(part, file);
}

/** A day's prep as kept, or null when there is none or it cannot be read. */
export async function loadPrep(day: string, projects = projectsDir): Promise<PrepResult | null> {
  if (!isDayText(day)) return null;
  try {
    const raw = JSON.parse(await fsp.readFile(prepFile(day, projects), 'utf8')) as PrepResult;
    return raw?.v === 1 && raw.day === day && Array.isArray(raw.steps) ? raw : null;
  } catch {
    return null;
  }
}

// ---------- The engine's own steps ----------

async function cohostOf(): Promise<string> {
  const { listChannels } = await import('./channels.js');
  return (await listChannels())[0]?.persona ?? 'gremlin';
}

function engineDeps(deps: PrepareDeps, projects: string, repo: string, timeZone: string | undefined): Required<Omit<PrepareDeps, 'sharpen' | 'readVideo' | 'fetch' | 'timeZone'>> {
  return {
    projects,
    repo,
    rebuildPair:
      deps.rebuildPair ??
      (async () => {
        const { rebuild } = await import('./cohost/pair-store.js');
        return rebuild(undefined, { projects, repo, ...(timeZone ? { timeZone } : {}) });
      }),
    gatherTopics:
      deps.gatherTopics ??
      (async (day, now) => {
        const { gather, loadSources } = await import('./stream/candidates.js');
        return gather(await loadSources(repo), { projects, day, now, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
      }),
    paidTopics:
      deps.paidTopics ??
      (async (now) => {
        const { currentTrends } = await import('./trends.js');
        return currentTrends(now);
      }),
    findBatch:
      deps.findBatch ??
      (async (day) => {
        const { listBatches } = await import('./production/showrunner.js');
        return (await listBatches()).find((batch) => batch.day === day) ?? null;
      }),
    makeBatch:
      deps.makeBatch ??
      (async (opts) => {
        const { makeBatch } = await import('./production/showrunner.js');
        return makeBatch(opts);
      }),
    writer:
      deps.writer ??
      (async () => {
        const { modelBriefWriter } = await import('./production/brief.js');
        return modelBriefWriter();
      }),
    pitch:
      deps.pitch ??
      (async (day, now) => {
        const { pitchDay } = await import('./production/pitches.js');
        return pitchDay(day, { now, projects });
      }),
    cohost: deps.cohost ?? cohostOf,
    modelBudget: deps.modelBudget ?? (() => budgetBlock('models')),
    loadPlan:
      deps.loadPlan ??
      (async (day) => {
        const { loadPlan } = await import('./stream/store.js');
        return loadPlan(day, projects);
      }),
    planForDay:
      deps.planForDay ??
      (async (day, opts) => {
        const { planForDay } = await import('./stream/store.js');
        return planForDay(day, { projects, repo, now: opts.now, batch: opts.batch, ...(opts.minutes ? { minutes: opts.minutes } : {}) });
      }),
    refreshForDay:
      deps.refreshForDay ??
      (async (day, opts) => {
        const { refreshForDay } = await import('./stream/store.js');
        return refreshForDay(day, { projects, repo, now: opts.now, batch: opts.batch });
      }),
    research:
      deps.research ??
      (async (now) => {
        const { gatherResearch } = await import('./production/research.js');
        return gatherResearch({ now, projects, repo, trends: async () => null, pair: false });
      }),
    spent:
      deps.spent ??
      (() => {
        const spent = spentOf('models', Date.now());
        return { usd: spent.day, unknown: spent.unknown.day };
      }),
  };
}

// ---------- prepareDay ----------

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const reason = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').trim().slice(0, 300) || 'an unknown error';
const isPlan = (value: unknown): value is StreamPlan => !!value && typeof value === 'object' && Array.isArray((value as StreamPlan).segments) && typeof (value as StreamPlan).day === 'string';

/** The spend in one line: "$0.00, 0 calls of unknown cost". */
export const spentLine = (usd: number, unknownCalls: number) => `${amount('usd', usd)}, ${plural(unknownCalls, 'call')} of unknown cost`;

/** The plan's parts as the sheet says them: filled, or why not. */
function partsOf(plan: StreamPlan): PrepPart[] {
  return plan.segments.map((segment) => ({
    part: segment.part,
    title: segment.title,
    minutes: segment.minutes,
    items: segment.plan.items.filter((item) => !item.backup).length,
    ...(segment.problem ? { problem: segment.problem } : {}),
  }));
}

const running = new Map<string, Promise<PrepResult>>();

/** Whether a day is being prepared right now in this engine. */
export const preparing = (day: string, projects = projectsDir) => running.has(`${projects}|${day}`);

/**
 * Prepare a day: the pair record, the topics, the games and the stream plan, each step caught. The result
 * is kept in projects/_stream/prep/<day>.json and returned. Two asks for the same day at once get the same run.
 */
export function prepareDay(input: PrepareInput, deps: PrepareDeps = {}): Promise<PrepResult> {
  const projects = deps.projects ?? projectsDir;
  const day = input.day ?? localDay(input.now ?? Date.now(), deps.timeZone);
  const key = `${projects}|${day}`;
  const have = running.get(key);
  if (have) return have;
  const run = prepare({ ...input, day }, deps).finally(() => {
    if (running.get(key) === run) running.delete(key);
  });
  running.set(key, run);
  return run;
}

async function prepare(input: PrepareInput & { day: string }, given: PrepareDeps): Promise<PrepResult> {
  const projects = given.projects ?? projectsDir;
  const repo = given.repo ?? repoRoot;
  const deps = engineDeps(given, projects, repo, given.timeZone);
  const clock = () => input.now ?? Date.now();
  const now = clock();
  const { day } = input;
  if (!isDayText(day)) throw new Error('A day is written like 2026-12-09.');
  const model = input.model === true;
  const startedAt = new Date(now).toISOString();
  const steps: PrepStep[] = [];
  const step = (name: StepName, state: PrepStep['state'], detail: string) => steps.push({ name, state, detail, at: new Date(clock()).toISOString() });
  const before = (() => {
    try {
      return deps.spent();
    } catch {
      return { usd: 0, unknown: 0 };
    }
  })();
  /** Why the model may not be used now, asked each time before a paid step. */
  const spentBudget = () => {
    try {
      return deps.modelBudget();
    } catch {
      return null;
    }
  };

  const result: PrepResult = { v: 1, day, at: startedAt, startedAt, by: input.by, model, steps, games: null, stream: null, pair: null, sources: [], spent: { usd: 0, unknownCalls: 0, line: spentLine(0, 0) } };

  // 1. The pair record.
  if (/^off$/i.test(env('YAPPED_PAIR') ?? '')) step('pair', 'skipped', 'The pair record is off (YAPPED_PAIR=off).');
  else
    try {
      const record = await deps.rebuildPair();
      const line = recordLine(record);
      result.pair = { line, games: record.score.games, creator: record.score.creator, cohost: record.score.cohost, draws: record.score.draws, disputed: record.score.disputed };
      step('pair', 'done', `Made again from the recordings: ${line}`);
    } catch (err) {
      step('pair', 'failed', `The pair record could not be made again: ${reason(err)}`);
    }

  // 2. The day's free raw material, and with the model this week's topics looked up when stale.
  try {
    const file = await deps.gatherTopics(day, now);
    result.sources = file.sources.map(({ name, state, detail }) => ({ name, state, detail }));
    const read = file.sources.filter((source) => source.state === 'used').length;
    step('topics', 'done', `${plural(file.candidates.length, 'thing')} to choose from in ${plural(file.groups.length, 'topic')}, from ${plural(read, 'source')} that gave something (free).`);
  } catch (err) {
    step('topics', 'failed', `The free feeds could not be gathered: ${reason(err)}. The games and the plan use what is on file.`);
  }
  if (!model) step('paid topics', 'skipped', "Not asked for: the producer's model is off for this prep, so this week's topics come from the free feeds.");
  else {
    const spent = spentBudget();
    if (spent) step('paid topics', 'skipped', `${spent} This week's topics come from the free feeds.`);
    else
      try {
        const found = await deps.paidTopics(now);
        const age = now - Date.parse(found.at);
        if (found.trends.length && Math.abs(age) < 60_000) step('paid topics', 'done', `Looked up this week's topics again: ${plural(found.trends.length, 'topic')}.`);
        else if (found.trends.length) step('paid topics', 'done', `No search needed: the ${plural(found.trends.length, 'topic')} looked up ${new Date(found.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} are under a day and a half old.`);
        else step('paid topics', 'done', "The search found nothing it could use (or there is no Gemini key): this week's topics come from the free feeds.");
      } catch (err) {
        step('paid topics', 'failed', `This week's topics could not be looked up: ${reason(err)}. The free feeds' topics are used.`);
      }
  }

  // The morning pitch: twenty games for Joel to tick, written only once he picks (see production/pitches.ts).
  if (!model) step('pitches', 'skipped', "Not asked for: the producer's model is off, so there are no pitches to pick from today.");
  else if (!deps.pitch) step('pitches', 'skipped', 'No pitcher on this computer.');
  else {
    const spent = deps.modelBudget?.() ?? null;
    if (spent) step('pitches', 'skipped', spent);
    else
      try {
        const pitched = await deps.pitch(day, clock());
        const open = pitched.pitches.filter((p) => p.state === 'open').length;
        step('pitches', 'done', `${plural(open, 'game')} pitched for you to pick from on Today; only the ones you like are written.`);
      } catch (err) {
        step('pitches', 'failed', `The games could not be pitched: ${reason(err)}.`);
      }
  }

  // 3. The games.
  let batch: PreparedBatch | null = null;
  let made = false;
  try {
    const existing = await deps.findBatch(day).catch(() => null);
    // (A batch already made is kept by the free prep, and by the morning prep that runs by itself: Joel may be using it.)
    const remake = model && (input.by === 'button' || input.by === 'command');
    if (existing && !remake) {
      batch = existing;
      step('games', 'done', `Kept the ${plural(existing.challenges.length, 'game')} already prepared for ${day} at ${localTime(Date.parse(existing.createdAt), given.timeZone)}${model ? ' (a batch made already is not made again by itself; press Prepare with the model to make a new one)' : ''}.`);
    } else {
      const spent = model ? spentBudget() : null;
      const writer = model && !spent ? await deps.writer().catch(() => null) : null;
      const { weekTopics } = await import('./production/research.js');
      const topicsAt = { projects, day, ...(given.timeZone ? { timeZone: given.timeZone } : {}) };
      batch = await deps.makeBatch({
        now,
        day,
        cohost: await deps.cohost().catch(() => 'gremlin'),
        ...(given.timeZone ? { timeZone: given.timeZone } : {}),
        writer,
        ...(spent ? { modelOff: spent } : {}),
        researchOptions: { projects, repo, trends: (n: number) => weekTopics(n, topicsAt) },
      });
      made = true;
      const how = writer ? `the producer's model (${writer.name}) wrote the briefs and any new decks` : spent ? `the plain rules, because ${spent.charAt(0).toLowerCase()}${spent.slice(1)}` : model ? 'the plain rules: no language model is set up on this computer' : 'the plain rules (free)';
      step('games', 'done', `Prepared ${plural(batch.challenges.length, 'game')} for ${day}: ${how}.`);
    }
  } catch (err) {
    step('games', 'failed', `The games could not be prepared: ${reason(err)}.`);
  }
  if (batch) {
    let readiness: Readiness | null = null;
    let stock: Stock | null = null;
    try {
      const { readiness: ready, stock: count } = await import('./production/showrunner.js');
      const research = await deps.research(now);
      stock = count(research);
      readiness = ready(batch, research);
    } catch {
      // (The games stand; only what is counted about them is missing.)
    }
    const line = `${plural(batch.challenges.length, 'game')} for ${day}${readiness ? `. ${readiness.lines[0]}` : '.'}`;
    result.games = { batchId: batch.id, made, challenges: batch.challenges.length, readiness, stock, line };
  }

  // 4. The stream plan.
  let plan: StreamPlan | null = null;
  try {
    const had = await deps.loadPlan(day);
    const forBatch = async () => batch;
    if (had) {
      plan = await deps.refreshForDay(day, { now, batch: forBatch });
      step('stream', 'done', `Refreshed tonight's plan, keeping your edits: ${plural(plan.segments.reduce((n, s) => n + s.plan.items.length, 0), 'item')} in ${plural(plan.segments.length, 'part')}.`);
    } else {
      plan = await deps.planForDay(day, { now, batch: forBatch, ...(input.minutes ? { minutes: input.minutes } : {}) });
      step('stream', 'done', `Planned tonight's stream: ${plan.minutes} minutes, ${plural(plan.segments.reduce((n, s) => n + s.plan.items.length, 0), 'item')} in ${plural(plan.segments.length, 'part')}.`);
    }
  } catch (err) {
    step('stream', 'failed', `Tonight's stream could not be planned: ${reason(err)}.`);
  }

  /** The plan as P16 left it (P16 keeps it in the plan's turn, so an edit of Joel's meanwhile is never overwritten here). */
  const took = (answer: ModelStepResult | null | void) => {
    if (answer && isPlan(answer.plan)) plan = answer.plan;
    return answer ?? {};
  };
  const modelOpts: ModelStepOptions = { projects, budget: spentBudget, confirm: true };

  if (!plan) {
    step('sharpen', 'skipped', 'There is no plan to sharpen.');
  } else if (!model) step('sharpen', 'skipped', "Not asked for: the producer's model is off for this prep.");
  else if (!sharpenOn()) step('sharpen', 'skipped', 'Sharpening is turned off (YAPPED_STREAM_MODEL=off).');
  else if (!given.sharpen) step('sharpen', 'skipped', 'Sharpening the plan is not available in this engine: the plan is as the rules made it.');
  else {
    const spent = spentBudget();
    if (spent) step('sharpen', 'skipped', `${spent} The plan is as the rules made it.`);
    else
      try {
        const answer = took(await given.sharpen(day, modelOpts));
        if (answer.problem) step('sharpen', 'failed', `${answer.said ?? answer.problem} The plan is as the rules made it.`);
        else step('sharpen', 'done', answer.said ?? "Sharpened the angles and Gremlin's positions.");
      } catch (err) {
        step('sharpen', 'failed', `The plan could not be sharpened: ${reason(err)}. It is as the rules made it.`);
      }
  }

  if (input.readVideos !== true) step('video reads', 'skipped', 'Not asked for: no video is read in this prep.');
  else if (!model) step('video reads', 'skipped', "Not asked for: the producer's model is off for this prep, so Gremlin's brief rests on each video's feed description.");
  else if (!plan) step('video reads', 'skipped', 'There is no plan with videos to read.');
  else if (!given.readVideo) step('video reads', 'skipped', "Reading videos is not available in this engine: Gremlin's brief rests on each video's feed description.");
  else {
    const spent = spentBudget();
    if (spent) step('video reads', 'skipped', `${spent} The videos keep their feed descriptions.`);
    else
      try {
        const answer = took(await given.readVideo(day, modelOpts));
        const reads = answer.reads ?? [];
        const ok = reads.filter((one) => one.ok).length;
        const state: PrepStep['state'] = answer.problem ? 'failed' : ok ? 'done' : reads.length ? 'failed' : 'skipped';
        step('video reads', state, answer.said ?? answer.problem ?? `${ok} of ${plural(reads.length, 'video')} read.`);
      } catch (err) {
        step('video reads', 'failed', `The videos could not be read: ${reason(err)}. They keep their feed descriptions.`);
      }
  }

  // Tonight's plan as it now stands.
  if (plan) {
    const final: StreamPlan = plan;
    const parts = partsOf(final);
    const items = parts.reduce((n, part) => n + part.items, 0);
    result.stream = {
      parts,
      items,
      problems: final.problems ?? [],
      leftOut: final.leftOut?.length ?? 0,
      forecast: final.forecast ?? null,
      madeBy: final.madeBy,
      line: `${final.minutes} minutes, ${plural(items, 'item')}: ${parts.map((part) => (part.problem ? part.problem : `${part.title}: ${part.items ? plural(part.items, 'item') : 'filled'}`)).join('; ')}.`,
    };
  }

  const after = (() => {
    try {
      return deps.spent();
    } catch {
      return before;
    }
  })();
  const usd = Math.max(0, Math.round((after.usd - before.usd) * 1e6) / 1e6);
  const unknownCalls = Math.max(0, after.unknown - before.unknown);
  result.spent = { usd, unknownCalls, line: spentLine(usd, unknownCalls) };
  result.at = new Date(clock()).toISOString();
  await writeWhole(prepFile(day, projects), result);
  return result;
}

// ---------- What Today says ----------

export type PrepStatus = (PrepResult & { state: 'prepared'; line: string }) | { state: 'preparing'; day: string; line: string } | { state: 'not-prepared'; day: string; why: string; line: string };

/** What the timer in this engine knows: when it started, and how its last run went. */
const timerState: { at: string | null; startedAt: number | null; lastError: { day: string; why: string } | null; timeZone?: string } = { at: null, startedAt: null, lastError: null };

/**
 * A day's prep: the kept file ("Prepared 06:00"), that it is running now, or why it was not prepared:
 * nobody has prepared it yet, or the morning prep's time has passed and the engine was not running then.
 */
export async function prepStatus(day: string, opts: { projects?: string; now?: number; timeZone?: string; env?: NodeJS.ProcessEnv } = {}): Promise<PrepStatus> {
  const projects = opts.projects ?? projectsDir;
  const now = opts.now ?? Date.now();
  const timeZone = opts.timeZone ?? timerState.timeZone;
  const kept = await loadPrep(day, projects);
  if (kept) {
    const failed = kept.steps.filter((s) => s.state === 'failed').map((s) => s.name);
    return { ...kept, state: 'prepared', line: `Prepared ${localTime(Date.parse(kept.at), timeZone)}${kept.by === 'timer' ? ' by the morning prep' : kept.by === 'start' ? ' when the engine started' : ''}${failed.length ? `; not done: ${failed.join(', ')}` : ''}.` };
  }
  if (preparing(day, projects)) return { state: 'preparing', day, line: 'Preparing now.' };
  const at = prepAt(opts.env ?? process.env);
  const today = localDay(now, timeZone);
  let why = 'nobody has prepared today yet';
  if (day !== today) why = day < today ? 'that day was never prepared' : 'nobody has prepared that day yet';
  else if (at && localTime(now, timeZone) >= at) {
    if (timerState.lastError?.day === day) why = `the morning prep at ${at} did not finish: ${timerState.lastError.why}`;
    else if (timerState.startedAt !== null && timerState.at === at) why = `the morning prep runs in a minute (its time, ${at}, has passed)`;
    else why = `the engine was not running at ${at}`;
  } else if (at) why = `nobody has prepared today yet; the morning prep runs at ${at}`;
  return { state: 'not-prepared', day, why, line: `Not prepared: ${why}.` };
}

// ---------- Which steps cost money ----------

export interface PaidStep {
  step: string;
  when: string;
  estimate: string;
  /** Whether the figure was measured. */
  known: boolean;
  /** Whether a key it needs is present (never the key). */
  keyPresent: boolean;
  /** Whether it runs by default. */
  on: boolean;
  fallback: string;
}

/**
 * Every step that can cost money, when it runs, what it is estimated to cost, whether that was measured,
 * whether the key it needs is there (yes or no, never the key) and what happens without it.
 */
export function paidSteps(opts: { env?: NodeJS.ProcessEnv; hasLlm?: () => boolean; hasGemini?: () => boolean; rate?: number } = {}): PaidStep[] {
  const e = opts.env ?? process.env;
  const llm = (opts.hasLlm ?? (() => !!getLlm()))();
  // (Whether the key is there, as gemini-live.ts geminiKey reads it: never its value.)
  const gemini = (opts.hasGemini ?? (() => !!(e.GEMINI_API_KEY?.trim() || e.GOOGLE_API_KEY?.trim())))();
  const rate = opts.rate ?? Number(e.YAPPED_VOICE_USD_PER_HOUR ?? NaN);
  const perHour = Number.isFinite(rate) && rate > 0 ? rate : 6.2;
  const modelChoice = e.YAPPED_SHOWRUNNER_MODEL?.trim() ?? '';
  const modelOn = OFF.test(modelChoice) ? false : ON.test(modelChoice) ? true : llm;
  const at = prepAt(e);
  return [
    { step: 'Live voice (Gemini Live)', when: 'While Gremlin is on in a recording or a stream; a break holds no connection.', estimate: `${amount('usd', perHour)} an hour`, known: true, keyPresent: gemini, on: true, fallback: 'Gremlin says a short line and sits out; the recording and the game carry on.' },
    { step: "Whole game's title and stake reader", when: 'Each recorded game, when its Short is cut.', estimate: 'a few cents a game (not measured)', known: false, keyPresent: llm, on: llm, fallback: 'The rule-built cut and the plain stake line.' },
    { step: 'Moment picker', when: 'Each recorded game, when its Shorts are cut.', estimate: 'a few cents a game (not measured)', known: false, keyPresent: llm, on: llm, fallback: 'Only the game kept whole.' },
    { step: "A Short's words (title, caption, tags)", when: 'Each Short that cleared the bar, when it is produced.', estimate: '$0.01 to $0.03 a Short (not measured)', known: false, keyPresent: llm, on: llm && !OFF.test(e.YAPPED_WORDS_AT_PRODUCE?.trim() ?? ''), fallback: 'The working title and two tags, labelled plain.' },
    { step: 'The long edit', when: 'A long recording put together (a stream or a long session).', estimate: 'not measured', known: false, keyPresent: llm, on: llm, fallback: 'None: it waits until a model is set up.' },
    { step: "The producer's model (briefs and new decks)", when: `Each day's prep${at ? ` (by itself at ${at})` : ''} and each new batch; on whenever a language-model key is set (YAPPED_SHOWRUNNER_MODEL=off turns it off).`, estimate: 'about one call per game and one or two per new deck, two decks at most (not measured)', known: false, keyPresent: llm, on: modelOn, fallback: 'The plain rules prepare the games; new decks wait as "needs the model".' },
    { step: "This week's topics, looked up", when: "In the day's prep with the model, only when the topics on file are older than a day and a half.", estimate: 'one search (not measured)', known: false, keyPresent: gemini, on: modelOn && gemini, fallback: "The free feeds' topics." },
    { step: 'Sharpening the stream plan', when: "In the day's prep with the model, or the Sharpen press.", estimate: '$0.05 to $0.15 a plan (not measured)', known: false, keyPresent: llm, on: modelOn && sharpenOn(e), fallback: 'The plan as the rules made it.' },
    { step: 'Reading a video for Gremlin', when: "In the day's prep with the model, at most three a plan (the react video and its backups).", estimate: '$0.03 to $0.15 a video (not measured)', known: false, keyPresent: gemini, on: modelOn && videoReadsOn(e), fallback: "The video's feed description and untimed pause beats." },
  ];
}

// ---------- Estimates before a priced press ----------

export type EstimateWhat = 'sharpen' | 'games' | 'read' | 'day';

/** What a priced step is expected to cost, the models budget as it stands, and why it is blocked, if it is. */
export function estimate(input: { what: EstimateWhat; now?: number }): { what: EstimateWhat; lines: string[]; budget: string; blocked: string | null } {
  const now = input.now ?? Date.now();
  const lines: Record<EstimateWhat, string[]> = {
    games: ["The producer's model writes the four games' briefs (about one call each) and up to two new decks (one or two calls each, and one web look-up each).", "This week's topics are looked up once when the ones on file are older than a day and a half.", 'None of these costs has been measured yet: they are counted as calls of unknown cost until the service says.'],
    sharpen: ["One call for the whole plan: the angles and Gremlin's positions, from what was already gathered.", 'Estimated $0.05 to $0.15 a plan, not measured.'],
    read: ['One call a video, at most three a plan (the react video and its two backups).', 'Estimated $0.03 to $0.15 a video for ten to fifteen minutes, not measured; whether every public video can be read is not known.'],
    day: [],
  };
  lines.day = [...lines.games, ...lines.sharpen, ...lines.read];
  const status = spendStatus('models', now);
  const blocked = budgetBlock('models', now);
  return { what: input.what, lines: lines[input.what], budget: status.level === 'over' ? spentSentence(status) : status.detail, blocked };
}

// ---------- Last night's lines, offered as callbacks ----------

export interface CallbackOffer {
  text: string;
  from: string;
}

const sameWords = (a: string, b: string) => a.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() === b.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The lines born on the latest show that ended on that day or the day before: its story's beats between
 * the two of them (bets, grudges, concessions) and its running jokes, each with where it came from, less
 * any line the pair record already keeps. Joel keeps the ones he wants (POST /api/pair/canon).
 */
export async function callbacks(input: { day: string; projects?: string; canon?: () => Promise<string[]> }): Promise<{ day: string; show: { showId: string; title: string; day: string } | null; lines: CallbackOffer[] }> {
  const projects = input.projects ?? projectsDir;
  if (!isDayText(input.day)) throw new Error('A day is written like 2026-12-09.');
  const days = new Set([input.day, dayBefore(input.day)]);
  const root = path.join(projects, '_shows');
  const shows: { showId: string; title: string; day: string; endedAt: number; rehearsal: boolean }[] = [];
  for (const name of await fsp.readdir(root).catch(() => [] as string[])) {
    try {
      const record = JSON.parse(await fsp.readFile(path.join(root, name, 'show.json'), 'utf8')) as { day?: string; endedAt?: number | null; rehearsal?: boolean; rundown?: { title?: string; showId?: string } };
      if (typeof record.day !== 'string' || !days.has(record.day) || typeof record.endedAt !== 'number') continue;
      shows.push({ showId: record.rundown?.showId ?? name, title: record.rundown?.title ?? name, day: record.day, endedAt: record.endedAt, rehearsal: record.rehearsal !== false });
    } catch {
      // (A folder that is not a readable show is not offered.)
    }
  }
  // The real show before a run-through, the latest first.
  shows.sort((a, b) => Number(a.rehearsal) - Number(b.rehearsal) || b.endedAt - a.endedAt);
  const show = shows[0];
  if (!show) return { day: input.day, show: null, lines: [] };
  const { loadShowStory } = await import('./production/story-store.js');
  const story = await loadShowStory(show.showId, projects);
  const kept =
    (await (input.canon ??
      (async () => {
        const { pairFacts } = await import('./cohost/pair-store.js');
        return (await pairFacts(undefined, { projects })).canon.map((line) => line.text);
      }))().catch(() => [] as string[])) ?? [];
  const from = `show:${show.showId}`;
  const lines: CallbackOffer[] = [];
  for (const text of [...(story?.relationship ?? []), ...(story?.jokes ?? [])]) {
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!clean || kept.some((line) => sameWords(line, clean)) || lines.some((line) => sameWords(line.text, clean))) continue;
    lines.push({ text: clean, from });
  }
  return { day: input.day, show: { showId: show.showId, title: show.title, day: show.day }, lines };
}

// ---------- The morning timer ----------

/** A repeating or one-off timer, stoppable: the real ones never keep the engine up. */
export interface Schedule {
  every: (fn: () => void, ms: number) => () => void;
  after: (fn: () => void, ms: number) => () => void;
}

export const realSchedule: Schedule = {
  every: (fn, ms) => {
    const timer = setInterval(fn, ms);
    timer.unref?.();
    return () => clearInterval(timer);
  },
  after: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return () => clearTimeout(timer);
  },
};

export interface TimerOptions {
  /** 'HH:MM'. */
  at: string;
  now: () => number;
  /** Prepare the day: by 'start' at the first check after the engine started, 'timer' after that. */
  run: (day: string, by: 'timer' | 'start') => Promise<unknown>;
  /** Whether the day was prepared already (its prep file exists). */
  prepared: (day: string) => Promise<boolean>;
  /** Fake timers in a test. Without one, the timer refuses to start under the test runner. */
  schedule?: Schedule;
  timeZone?: string;
  /** How long after start the first check is made (20 s by default). */
  firstAfterMs?: number;
  /** How often it checks (a minute by default). */
  everyMs?: number;
}

/**
 * Check once a minute (and once shortly after start), and prepare the day at the first check at or after
 * its time when it has not been prepared yet: once a day at most. Returns stop. Prints nothing.
 */
export function startPrepTimer(opts: TimerOptions): () => void {
  if (!opts.schedule && process.env.NODE_TEST_CONTEXT) return () => undefined;
  const schedule = opts.schedule ?? realSchedule;
  let ranFor: string | null = null;
  let busy = false;
  let first = true;
  let stopped = false;
  timerState.at = opts.at;
  timerState.startedAt = opts.now();
  timerState.lastError = null;
  timerState.timeZone = opts.timeZone;
  const check = async () => {
    const by: 'timer' | 'start' = first ? 'start' : 'timer';
    first = false;
    if (stopped || busy) return;
    const now = opts.now();
    const day = localDay(now, opts.timeZone);
    if (ranFor === day || localTime(now, opts.timeZone) < opts.at) return;
    busy = true;
    try {
      if (await opts.prepared(day)) {
        ranFor = day;
        return;
      }
      ranFor = day;
      await opts.run(day, by);
      timerState.lastError = null;
    } catch (err) {
      timerState.lastError = { day, why: reason(err) };
      // (Never on stdout: the engine prints only its start lines there.)
      console.error(`[day] the morning prep for ${day} did not finish: ${timerState.lastError.why}`);
    } finally {
      busy = false;
    }
  };
  const stopFirst = schedule.after(() => void check(), opts.firstAfterMs ?? 20_000);
  const stopEvery = schedule.every(() => void check(), opts.everyMs ?? 60_000);
  return () => {
    stopped = true;
    stopFirst();
    stopEvery();
    timerState.startedAt = null;
    timerState.at = null;
    timerState.lastError = null;
  };
}

/**
 * The engine's morning prep: P14 calls this inside the engine's listen callback, handing in P16's sharpen
 * and video read when it has them. Reads YAPPED_PREP_AT (06:00 by default; `off` turns it off). Never
 * starts under the test runner. Each day it prepares with the paid steps when the producer's model is on
 * (and each falls back to the plain rules when its budget is spent), else the free steps.
 */
export function startDayPrep(deps: PrepareDeps = {}, e: NodeJS.ProcessEnv = process.env): () => void {
  if (e.NODE_TEST_CONTEXT) return () => undefined;
  const at = prepAt(e);
  if (!at) return () => undefined;
  const projects = deps.projects ?? projectsDir;
  return startPrepTimer({
    at,
    now: () => Date.now(),
    ...(deps.timeZone ? { timeZone: deps.timeZone } : {}),
    prepared: async (day) => (await loadPrep(day, projects)) !== null,
    run: async (day, by) => {
      const model = await modelByDefault();
      return prepareDay({ day, by, model, readVideos: model && videoReadsOn(e) }, deps);
    },
  });
}
