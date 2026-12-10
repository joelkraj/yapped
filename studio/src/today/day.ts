import type { PreparedChallenge } from '@yapped/shared';
import { hooksOpen, type BatchReadiness, type BatchStock, type ChallengeReady } from './view';

/**
 * The day's one sheet, as plain logic kept apart from its markup so it can be tested on its own
 * (engine/test/today-day.test.ts): every request Today sends, held as data; and every answer it reads,
 * turned into the lines and choices the cards show.
 *
 * Opening Today only reads: GET /api/hq, the batch list and today's batch by id (view.ts), GET /api/day,
 * GET /api/stream/plan, GET /api/pair and GET /api/day/callbacks. One press prepares the day for free
 * (POST /api/day/prepare with model false). The two presses that spend (the producer's model, and
 * sharpening tonight's plan) each ask for the engine's estimate first and need a second press.
 *
 * The shapes are the engine's (engine/src/day.ts, stream/plan.ts, cohost/pair-routes.ts), trimmed to what
 * is shown. Any of them may be missing from an older engine: a route that is not there is said plainly.
 */

// ---------- Requests, as data ----------

export interface Request {
  path: string;
  method: 'GET' | 'POST' | 'DELETE';
  body?: Record<string, unknown>;
}

export const DAY_PATH = '/api/day';
export const PREPARE_PATH = '/api/day/prepare';
export const ESTIMATE_PATH = '/api/day/estimate';
export const CALLBACKS_PATH = '/api/day/callbacks';
export const PLAN_PATH = '/api/stream/plan';
export const PAIR_PATH = '/api/pair';

const q = (day: string) => `?day=${encodeURIComponent(day)}`;

/** What opening Today asks, beside headquarters and the batch: reads only. */
export const dayReads = (day: string): Request[] => [
  { path: `${DAY_PATH}${q(day)}`, method: 'GET' },
  { path: `${PLAN_PATH}${q(day)}`, method: 'GET' },
  { path: PAIR_PATH, method: 'GET' },
  { path: `${CALLBACKS_PATH}${q(day)}`, method: 'GET' },
];

/** The one free press: the pair record, free topics, the games and the stream plan, in that order. Never the model. */
export const prepareRequest = (day: string): Request => ({ path: PREPARE_PATH, method: 'POST', body: { day, model: false } });

export type PricedWhat = 'games' | 'sharpen';
/** The estimate a priced press shows before it may be confirmed. */
export const estimateRequest = (what: PricedWhat): Request => ({ path: `${ESTIMATE_PATH}?what=${what}`, method: 'GET' });
/** The priced press itself, sent only on the second press. */
export function pricedRequest(what: PricedWhat, day: string): Request {
  return what === 'games' ? { path: PREPARE_PATH, method: 'POST', body: { day, model: true } } : { path: '/api/stream/plan/sharpen', method: 'POST', body: { day, confirm: true } };
}
export const PRICED_LABEL: Record<PricedWhat, string> = {
  games: "Look up this week's topics and draft decks with the model",
  sharpen: "Sharpen tonight's plan with the model",
};

export type ShowPurpose = 'run-through' | 'tonight';
export const planRequest = (day: string, minutes: number): Request => ({ path: PLAN_PATH, method: 'POST', body: { day, minutes } });
export const refreshRequest = (day: string): Request => ({ path: '/api/stream/plan/refresh', method: 'POST', body: { day } });
export const showRequest = (day: string, purpose: ShowPurpose): Request => ({ path: '/api/stream/plan/show', method: 'POST', body: { day, purpose } });
export const sheetPath = (day: string) => `/api/stream/plan/sheet${q(day)}`;
export const editRequest = (day: string, edit: Record<string, unknown>): Request => ({ path: '/api/stream/plan/edit', method: 'POST', body: { day, ...edit } });

export const settleRequest = (sessionId: string, winner: 'creator' | 'cohost' | 'draw' | null): Request => ({ path: '/api/pair/settle', method: 'POST', body: { sessionId, winner } });
export const stakeRequest = (text: string | null): Request => ({ path: '/api/pair/stake', method: 'POST', body: { text } });
export const canonRequest = (text: string, from?: string): Request => ({ path: '/api/pair/canon', method: 'POST', body: from ? { text, from } : { text } });
export const dropCanonRequest = (id: string): Request => ({ path: `/api/pair/canon/${encodeURIComponent(id)}`, method: 'DELETE' });

/** A call to the engine: the studio's engineFetch, or a fake in a test. */
export type EngineCall = (path: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

/** What one request came to. 'absent': this engine has no such route yet (an older engine, or a part not built). */
export type Reach<T> = { kind: 'ok'; value: T } | { kind: 'absent'; why: string } | { kind: 'error'; why: string };

/**
 * An answer read plainly. The engine answers an /api path it does not know with 404 { error: 'not found' };
 * that is "not in this engine yet", said in the card's own words, never a failure of the whole page.
 */
export function reach<T>(status: number, body: unknown, what: string, read: (body: unknown) => T | null = (b) => b as T): Reach<T> {
  const error = (body as { error?: unknown } | null)?.error;
  if (status === 404 && (error === 'not found' || body === null || body === undefined)) return { kind: 'absent', why: `${what} is not in this engine yet.` };
  if (status < 200 || status >= 300) return { kind: 'error', why: typeof error === 'string' && error ? error : `The engine answered ${status}.` };
  const value = read(body);
  return value === null ? { kind: 'error', why: `${what} could not be read.` } : { kind: 'ok', value };
}

/** Send one request and read its answer. A network failure is a plain sentence too. */
export async function send<T>(call: EngineCall, request: Request, what: string, read?: (body: unknown) => T | null): Promise<Reach<T>> {
  try {
    const res = await call(request.path, {
      method: request.method,
      ...(request.body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(request.body) } : {}),
    });
    return reach(res.status, await res.json().catch(() => null), what, read);
  } catch (err) {
    return { kind: 'error', why: err instanceof Error ? err.message : String(err) };
  }
}

// ---------- Money, never shown as zero when it is not known ----------

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const dollars = (usd: number) => `$${usd.toFixed(2)}`;
/** "4 calls of unknown cost". */
export const unknownCalls = (n: number) => `${plural(Math.max(1, Math.round(n)), 'call')} of unknown cost`;
const ZERO = /\$0(?:\.0+)?(?!\d|\.\d)/g;
const HAS_ZERO = /\$0(?:\.0+)?(?!\d|\.\d)/;

/**
 * A line the engine wrote, with a zero amount taken out when the cost is not known: a cost nobody measured
 * is never shown as $0.
 */
export function noFalseZero(line: string, unknown: boolean): string {
  return unknown ? line.replace(ZERO, 'an unknown amount') : line;
}

/** What was spent: a known sum, and the calls whose cost the service did not say, counted, never zeroed. */
export function spentLine(spent: { usd?: number | null; unknownCalls?: number } | null | undefined): string {
  if (!spent) return '';
  const unknown = spent.unknownCalls ?? 0;
  const usd = typeof spent.usd === 'number' && Number.isFinite(spent.usd) ? spent.usd : null;
  if (unknown > 0) return `Spent: ${usd ? `${dollars(usd)} known, plus ` : ''}${unknownCalls(unknown)}.`;
  if (usd === null) return 'Spent: not known.';
  return `Spent: ${dollars(usd)}.`;
}

/** The engine's estimate for a priced press (engine/src/day.ts estimate). */
export interface Estimate {
  lines: string[];
  /** The models budget in one sentence (spendStatus and spentSentence). */
  budget: string;
  /** Why the budget allows no call now, or null. */
  blocked: string | null;
  usd?: number | null;
  /** True when the cost is measured. */
  known?: boolean;
  calls?: number;
  unknownCalls?: number;
}

export function readEstimate(body: unknown): Estimate | null {
  const b = body as Partial<Estimate> | null;
  if (!b || typeof b !== 'object' || !Array.isArray(b.lines)) return null;
  return {
    lines: b.lines.filter((l): l is string => typeof l === 'string'),
    budget: typeof b.budget === 'string' ? b.budget : '',
    blocked: typeof b.blocked === 'string' && b.blocked ? b.blocked : null,
    ...(typeof b.usd === 'number' ? { usd: b.usd } : {}),
    ...(typeof b.known === 'boolean' ? { known: b.known } : {}),
    ...(typeof b.calls === 'number' ? { calls: b.calls } : {}),
    ...(typeof b.unknownCalls === 'number' ? { unknownCalls: b.unknownCalls } : {}),
  };
}

/** The estimate as Today shows it: its lines, what it costs in one line, the budget, and whether it may be pressed. */
export function estimateView(e: Estimate): { lines: string[]; cost: string; budget: string; blocked: string | null } {
  const unknownCount = e.unknownCalls ?? (e.known === false ? (e.calls ?? 1) : 0);
  const unknown = unknownCount > 0 || e.known === false || (e.usd === undefined && e.unknownCalls === undefined && e.known === undefined);
  const usd = typeof e.usd === 'number' && e.usd > 0 ? e.usd : null;
  let cost: string;
  if (unknownCount > 0) cost = `${usd ? `About ${dollars(usd)}, plus ` : ''}${unknownCalls(unknownCount)}.`;
  else if (usd !== null && e.known !== false) cost = `About ${dollars(usd)}.`;
  else cost = 'Cost not known: the engine did not say.';
  return { lines: e.lines.map((l) => noFalseZero(l, unknown)), cost, budget: e.budget, blocked: e.blocked };
}

// ---------- When the day was prepared ----------

export type StepState = 'done' | 'failed' | 'skipped';
export interface PrepStep {
  name: string;
  state: StepState;
  detail: string;
  at?: string;
}
export interface PrepResult {
  day: string;
  at: string;
  by: 'button' | 'command' | 'timer' | 'start' | string;
  steps: PrepStep[];
  spent?: { usd?: number | null; unknownCalls?: number };
}
/**
 * GET /api/day's status (engine/src/day.ts prepStatus): the kept result when prepared, else
 * { state: 'preparing', line } or { state: 'not-prepared', why, line }. Every state carries a line.
 */
export type PrepStatus = PrepResult | { state: string; why?: string; line?: string };

export const isPrepResult = (x: unknown): x is PrepResult => !!x && typeof x === 'object' && typeof (x as PrepResult).at === 'string' && Array.isArray((x as PrepResult).steps);

/** A prepare answer: the result itself, or wrapped as { result } or { status }. */
export function readPrepResult(body: unknown): PrepResult | null {
  if (isPrepResult(body)) return body;
  const inner = (body as { result?: unknown; status?: unknown } | null) ?? null;
  if (inner && isPrepResult(inner.result)) return inner.result;
  if (inner && isPrepResult(inner.status)) return inner.status;
  return null;
}

const BY_WORD: Record<string, string> = { timer: 'by the morning timer', button: 'from Today', command: 'with pnpm day', start: 'when the engine started' };
const clock = (iso: string) => {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};

/** The header line: "Prepared 07:02 (by the morning timer)", or "Not prepared: <why>". */
export function prepLine(status: PrepStatus | null | undefined): { text: string; tone: 'pass' | 'warn' | 'bad' } {
  if (!status) return { text: 'Not prepared: the engine did not say whether today was prepared.', tone: 'warn' };
  if (isPrepResult(status)) {
    const failed = status.steps.filter((s) => s.state === 'failed').length;
    const by = BY_WORD[status.by] ?? (status.by ? `by ${status.by}` : '');
    return { text: `Prepared ${clock(status.at)}${by ? ` (${by})` : ''}${failed ? `, ${plural(failed, 'step')} failed` : ''}`, tone: failed ? 'warn' : 'pass' };
  }
  if (status.state === 'preparing') return { text: typeof status.line === 'string' && status.line.trim() ? status.line.trim() : 'Preparing now.', tone: 'warn' };
  const why = typeof status.why === 'string' && status.why.trim() ? status.why.trim() : 'nobody has prepared today yet';
  return { text: `Not prepared: ${why}`, tone: status.state === 'failed' ? 'bad' : 'warn' };
}

const STEP_WORD: Record<string, string> = { pair: 'Score between you and Gremlin', topics: "This week's topics", 'paid topics': "This week's topics, looked up", pitches: 'Pitches to pick from', games: "Today's games", stream: "Tonight's stream plan", sharpen: 'Sharpen the plan', read: 'Video reads', 'video reads': 'Video reads' };
/** What the press did, step by step, as the engine returns it. */
export function stepLines(result: PrepResult): { text: string; tone: 'pass' | 'warn' | 'bad' }[] {
  return result.steps.map((s) => {
    const name = STEP_WORD[s.name] ?? s.name;
    const state = s.state === 'done' ? 'done' : s.state === 'failed' ? 'failed' : 'skipped';
    return { text: `${name}: ${state}${s.detail ? `. ${s.detail}` : '.'}`, tone: s.state === 'done' ? 'pass' : s.state === 'failed' ? 'bad' : 'warn' };
  });
}

/** One paid step from GET /api/day (engine/src/day.ts paidSteps). */
export interface PaidStep {
  step: string;
  when: string;
  estimate: string;
  known: boolean;
  keyPresent: boolean;
  fallback: string;
}
export interface DayAnswer {
  status: PrepStatus | null;
  paid: PaidStep[];
  stock: BatchStock | null;
}

export function readDay(body: unknown): DayAnswer | null {
  const b = body as { status?: unknown; paid?: unknown; stock?: unknown } | null;
  if (!b || typeof b !== 'object') return null;
  const other = b.status && typeof b.status === 'object' ? (b.status as { state?: unknown; why?: unknown; line?: unknown }) : null;
  // (Not prepared carries why; preparing carries only its line.)
  const status = isPrepResult(b.status) ? b.status : other && (typeof other.why === 'string' || (typeof other.state === 'string' && typeof other.line === 'string')) ? (other as PrepStatus) : null;
  const paid = Array.isArray(b.paid) ? (b.paid as PaidStep[]).filter((p) => p && typeof p.step === 'string') : [];
  const stock = b.stock && typeof b.stock === 'object' && Array.isArray((b.stock as BatchStock).kinds) ? (b.stock as BatchStock) : null;
  return { status, paid, stock };
}

/** The fold "What costs money today": each paid step, with its cost or "unknown", never $0 when not measured. */
export function paidRows(paid: PaidStep[]): { step: string; when: string; cost: string; key: string; fallback: string }[] {
  return paid.map((p) => {
    const estimate = (p.estimate ?? '').trim();
    const cost = p.known && estimate ? estimate : `unknown${estimate && !HAS_ZERO.test(estimate) ? ` (a guess: ${estimate})` : ''}`;
    return { step: p.step, when: p.when, cost: noFalseZero(cost, !p.known), key: p.keyPresent ? 'key set' : 'no key on this computer', fallback: p.fallback };
  });
}

// ---------- The games: readiness, stock and the producer's hints ----------

export function readinessFor(readiness: BatchReadiness | undefined, challengeId: string): ChallengeReady | null {
  return readiness?.challenges.find((c) => c.challengeId === challengeId) ?? null;
}

const PICTURE_WORD: Record<ChallengeReady['pictures'], { text: string; tone: 'pass' | 'warn' | 'fail' }> = {
  ready: { text: 'Pictures ready', tone: 'pass' },
  fallback: { text: 'Name cards stand in for some pictures', tone: 'warn' },
  fixable: { text: 'Pictures one command from fixed', tone: 'warn' },
  missing: { text: 'Pictures missing', tone: 'fail' },
};

/** A challenge's readiness as tags: ready or not, pictures, brief, and "gives no rule-built Short" where true. */
export function readinessTags(r: ChallengeReady): { text: string; tone: 'pass' | 'warn' | 'fail' }[] {
  const tags: { text: string; tone: 'pass' | 'warn' | 'fail' }[] = [r.ready ? { text: 'Ready to record', tone: 'pass' } : { text: 'Not ready', tone: 'fail' }, PICTURE_WORD[r.pictures] ?? { text: r.pictures, tone: 'warn' }, r.brief ? { text: 'Brief saved', tone: 'pass' } : { text: 'No brief saved', tone: 'fail' }];
  if (!r.ruleBuiltShort) tags.push({ text: 'Gives no rule-built Short', tone: 'warn' });
  for (const b of r.blocked) tags.push({ text: b, tone: 'fail' });
  return tags;
}

/** One stock row per kind; a kind with no unplayed deck is a warning with what to do. */
export function stockRows(stock: BatchStock | null | undefined, modelOn?: boolean): { text: string; warn: boolean; advice?: string }[] {
  if (!stock) return [];
  return stock.kinds.map((k) => {
    const text = `${k.word}: ${plural(k.unplayed, 'unplayed deck')}${k.unplayed ? `, ${plural(k.daysLeftAtTwoADay, 'day')} left at two a day` : ''}`;
    if (k.unplayed > 0) return { text, warn: false };
    const advice = modelOn ? 'The producer\'s model can draft new ones (the priced press below), or replay one you have.' : "Turn the producer's model on to draft new ones, or replay.";
    return { text, warn: true, advice };
  });
}

export interface Hints {
  /** Shown openly: the engine's creator view, from which what Joel may not know is already gone. */
  open: boolean;
  /** Why they are hidden, when they are. */
  hidden?: string;
  /** A rematch line checked against the record. */
  rematch?: string;
  /** The hook for the first two seconds. */
  hook?: string;
  heat?: string;
  payoff?: string;
  needle?: string;
  /** One true callback: the score line, or the last game on this deck. */
  callback?: string;
  /** The viral playbook: direct moves for each of them, and the asks that farm comments, retention and subs. */
  joelPlay?: string;
  gremlinPlay?: string;
  comments?: string;
  retention?: string;
  subs?: string;
  /** Whether the game is in Joel's lane (his interests), and what to do about it. */
  lane?: string;
  /** The likely clip moments (the producer's clip bets). */
  clips: string[];
}

const HEAT = 'Bring the heat on ';
const PAYOFF = 'Payoff to land: ';
const NEEDLE = 'Gremlin will needle Joel about ';
const after = (lines: string[], prefix: string) => {
  const line = lines.find((l) => l.startsWith(prefix));
  return line ? line.slice(prefix.length).trim() : undefined;
};

/**
 * The producer's hints for a Short (P06 fills them; Joel's green light, item 3): the hook for the first two
 * seconds, the item to bring the heat on, the payoff, what Gremlin will needle Joel about, one true
 * callback, and the likely clips. Shown openly only from the engine's creator view (the batch route's
 * default), where every sentence that would name an item Joel is to be dealt blind is already gone, or for
 * a game Joel is meant to know (planned entertainment). A full producer's copy of a blind game is not shown.
 */
export function producerHints(c: Pick<PreparedChallenge, 'hooks' | 'plan' | 'preset'> & { view?: string }): Hints {
  const open = c.view === 'creator' || hooksOpen(c.preset);
  if (!open) return { open: false, hidden: 'Hidden: this copy of the producer\'s notes may name things you will be dealt blind.', clips: [] };
  const hooks = c.hooks ?? [];
  const points = c.plan?.talkingPoints ?? [];
  const rematch = hooks[0]?.startsWith('Rematch: ') ? hooks[0] : undefined;
  const hook = rematch ? hooks[1] : hooks[0];
  const out: Hints = { open: true, clips: (c.plan?.clipBets ?? []).slice(0, 4) };
  if (rematch) out.rematch = rematch;
  if (hook) out.hook = hook;
  const heat = after(points, HEAT);
  if (heat) out.heat = heat;
  const payoff = after(points, PAYOFF);
  if (payoff) out.payoff = payoff;
  const needle = after(points, NEEDLE);
  if (needle) out.needle = needle;
  const plays: [keyof Hints, string][] = [['joelPlay', 'Your play: '], ['gremlinPlay', "Gremlin's play: "], ['comments', 'Comment bait: '], ['retention', 'Keep them watching: '], ['subs', 'Sub ask: ']];
  for (const [key, prefix] of plays) {
    const line = after(points, prefix);
    if (line) (out as unknown as Record<string, string>)[key] = line;
  }
  const lane = points.find((l) => l.startsWith('Your lane: ') || l.startsWith('Outside your lane: '));
  if (lane) out.lane = lane.replace(/^Your lane: /, '');
  const callback = (c.plan?.callbacks ?? [])[0];
  if (callback) out.callback = callback;
  return out;
}

// ---------- Tonight's stream plan ----------

export interface PlanItem {
  id: string;
  kind: string;
  title: string;
  source: string;
  summary?: string;
  why: string;
  text?: string;
  author?: string;
  via?: string;
  url?: string;
  backup?: boolean;
  pinned?: boolean;
  fresh?: boolean;
  stale?: string;
  touched?: boolean;
}
export interface PlanSegment {
  id: string;
  part: string;
  kind: string;
  title: string;
  minutes: number;
  problem?: string;
  plan: { type: string; items: PlanItem[]; notes?: string };
  game?: { challengeId: string; title: string; format: string; hooks: string[] };
}
export interface StreamPlan {
  day: string;
  rev: number;
  minutes: number;
  madeAt: string;
  refreshedAt?: string;
  madeBy: string;
  title: string;
  segments: PlanSegment[];
  leftOut: { candidate: { id: string; title: string; source: string }; why: { id: string; label: string } }[];
  problems: string[];
  shows: Partial<Record<ShowPurpose, string>>;
  forecast?: { lines: string[]; fits: boolean; usd: number; rateKnown: boolean };
}
export interface PlanAnswer {
  plan: StreamPlan | null;
  forecast: { lines: string[]; fits: boolean } | null;
}

export function readPlanAnswer(body: unknown): PlanAnswer | null {
  const b = body as { plan?: unknown; forecast?: unknown } | null;
  if (!b || typeof b !== 'object' || !('plan' in b)) return null;
  const plan = b.plan && typeof b.plan === 'object' && Array.isArray((b.plan as StreamPlan).segments) ? (b.plan as StreamPlan) : null;
  const f = (b.forecast ?? plan?.forecast) as PlanAnswer['forecast'] | undefined;
  return { plan, forecast: f && Array.isArray(f.lines) ? f : null };
}

export const MINUTE_CHOICES = [90, 120, 150, 180] as const;

/** The edits Joel can make to one item, as the plan's edit route takes them. */
export function itemEdits(segment: PlanSegment, index: number): { label: string; edit: Record<string, unknown> }[] {
  const item = segment.plan.items[index]!;
  const out: { label: string; edit: Record<string, unknown> }[] = [];
  if (index > 0) out.push({ label: 'Move up', edit: { op: 'move', itemId: item.id, part: segment.part, index: index - 1 } });
  if (index < segment.plan.items.length - 1) out.push({ label: 'Move down', edit: { op: 'move', itemId: item.id, part: segment.part, index: index + 1 } });
  if (item.backup) out.push({ label: 'Use backup', edit: { op: 'promote', itemId: item.id } });
  out.push(item.pinned ? { label: 'Unpin', edit: { op: 'unpin', itemId: item.id } } : { label: 'Pin', edit: { op: 'pin', itemId: item.id } });
  out.push({ label: 'Drop', edit: { op: 'drop', itemId: item.id } });
  return out;
}

export interface PartRow {
  id: string;
  part: string;
  title: string;
  minutes: number;
  /** "Second story: nothing found", as it is. */
  problem?: string;
  notes?: string;
  game?: PlanSegment['game'];
  items: { item: PlanItem; index: number; tags: string[] }[];
  /** Arrived with a refresh. */
  fresh: { item: PlanItem; index: number; tags: string[] }[];
}

/** The plan's parts with their minutes; each part's items, fresh ones apart under "new since this morning". */
export function planParts(plan: StreamPlan): PartRow[] {
  return plan.segments.map((s) => {
    const rows = s.plan.items.map((item, index) => {
      const tags: string[] = [];
      if (item.backup) tags.push('Backup');
      if (item.pinned) tags.push('Pinned');
      if (item.stale) tags.push(`Stale: ${item.stale}`);
      return { item, index, tags };
    });
    return {
      id: s.id,
      part: s.part,
      title: s.title,
      minutes: s.minutes,
      ...(s.problem ? { problem: s.problem } : {}),
      ...(s.plan.notes ? { notes: s.plan.notes } : {}),
      ...(s.game ? { game: s.game } : {}),
      items: rows.filter((r) => !r.item.fresh),
      fresh: rows.filter((r) => r.item.fresh),
    };
  });
}

export function leftOutRows(plan: StreamPlan): { candidateId: string; title: string; source: string; why: string; edit: Record<string, unknown> }[] {
  return (plan.leftOut ?? []).map((l) => ({ candidateId: l.candidate.id, title: l.candidate.title, source: l.candidate.source, why: l.why?.label ?? 'left out', edit: { op: 'restore', candidateId: l.candidate.id } }));
}

export const VIA_CHOICES = ['', 'X', 'TikTok', 'Reddit', 'Instagram', 'Bluesky'] as const;

/** A find for the inbox: a link, or pasted words with a handle and where from, with an optional picture as a data address. */
export function findRequest(input: { url?: string; text?: string; author?: string; via?: string; note?: string; pictureDataUrl?: string }): Request | { problem: string } {
  const clean = (v?: string) => (v ?? '').trim();
  const body: Record<string, unknown> = {};
  for (const key of ['url', 'text', 'author', 'via', 'note', 'pictureDataUrl'] as const) if (clean(input[key])) body[key] = clean(input[key]);
  if (!body.url && !body.text && !body.pictureDataUrl) return { problem: 'Paste a link, the post\'s words, or a screenshot.' };
  if (body.url && !/^https:\/\//i.test(body.url as string)) return { problem: 'A link starts with https://.' };
  if (body.pictureDataUrl && !/^data:image\/(?:png|jpeg|webp);base64,/.test(body.pictureDataUrl as string)) return { problem: 'A screenshot is a PNG, JPEG or WebP picture.' };
  return { path: '/api/stream/inbox', method: 'POST', body };
}

// ---------- The pair ----------

export interface PairRow {
  sessionId: string;
  at: string;
  title: string;
  format: string;
  winner: string;
  claim?: string;
  why: string;
  canSettle?: boolean;
}
export interface PairView {
  names: { creator: string; cohost: string };
  nameNote: string;
  score: { creator: number; cohost: number; draws: number; disputed: number; games: number };
  disputed: PairRow[];
  open: PairRow[];
  receipts: { text: string; sessionId: string; day: string }[];
  stake: { text: string; setAt: string } | null;
  stakes: string[];
  canon: { id: string; text: string; at: string; from?: string }[];
  recordLine: string;
}

export function readPair(body: unknown): PairView | null {
  const b = body as Partial<PairView> | null;
  if (!b || typeof b !== 'object' || !b.score || typeof b.recordLine !== 'string') return null;
  return {
    names: b.names ?? { creator: '', cohost: 'Gremlin' },
    nameNote: b.nameNote ?? '',
    score: b.score,
    disputed: Array.isArray(b.disputed) ? b.disputed : [],
    open: Array.isArray(b.open) ? b.open : [],
    receipts: Array.isArray(b.receipts) ? b.receipts : [],
    stake: b.stake ?? null,
    stakes: Array.isArray(b.stakes) ? b.stakes : [],
    canon: Array.isArray(b.canon) ? b.canon : [],
    recordLine: b.recordLine,
  };
}

/** The choices on a game Gremlin still disputes, or one the recording left open. */
export function settleChoices(view: Pick<PairView, 'names'>, row: PairRow): { label: string; request: Request }[] {
  const joel = view.names.creator || 'Joel';
  const gremlin = view.names.cohost || 'Gremlin';
  const disputed = row.claim === 'cohost';
  return [
    { label: `${joel} won`, request: settleRequest(row.sessionId, 'creator') },
    { label: `${gremlin} won`, request: settleRequest(row.sessionId, 'cohost') },
    disputed ? { label: 'Leave it disputed', request: settleRequest(row.sessionId, null) } : { label: 'A draw', request: settleRequest(row.sessionId, 'draw') },
  ];
}

/** The score in one line, with what is still to settle. */
export function scoreLine(view: PairView): string {
  const open = view.disputed.length + view.open.length;
  return `${view.recordLine}${open ? ` ${plural(open, 'game')} to settle.` : ''}`;
}

export interface Callback {
  text: string;
  from: string;
}

/** GET /api/day/callbacks: an array, or { callbacks } or { lines }. */
export function readCallbacks(body: unknown): Callback[] | null {
  const list = Array.isArray(body) ? body : ((body as { callbacks?: unknown; lines?: unknown } | null)?.callbacks ?? (body as { lines?: unknown } | null)?.lines);
  if (!Array.isArray(list)) return null;
  return list.filter((c): c is Callback => !!c && typeof (c as Callback).text === 'string' && !!(c as Callback).text.trim()).map((c) => ({ text: c.text.trim(), from: typeof c.from === 'string' ? c.from : '' }));
}

/** Last night's lines, each with Keep and No, leaving out any already kept or already said no to. */
export function callbackRows(callbacks: Callback[], canon: PairView['canon'], refused: string[] = []): { text: string; from: string; keep: Request }[] {
  const kept = new Set(canon.map((c) => c.text.trim().toLowerCase()));
  const no = new Set(refused.map((t) => t.trim().toLowerCase()));
  return callbacks.filter((c) => !kept.has(c.text.toLowerCase()) && !no.has(c.text.toLowerCase())).map((c) => ({ text: c.text, from: c.from, keep: canonRequest(c.text, c.from || undefined) }));
}
