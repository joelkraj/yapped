import fs from 'node:fs';
import path from 'node:path';
import type { HealthState, PreflightItem } from '@yapped/shared';
import { projectsDir } from '../config.js';
import { env } from '../env.js';
import { UserError } from '../http-util.js';
import { liveSessions } from '../live/open.js';

/**
 * What the paid services have cost today and this month, against budgets Joel sets, and what happens
 * when one runs out.
 *
 * Money is spent in six places, each a kind here:
 * - voice: the cohost's live voice (Gemini, Grok, OpenAI realtime, or the chain's writer and ElevenLabs
 *   voice). Counted by live/usage.ts into _live-logs/usage.jsonl when a connection closes; a connection
 *   still open adds what it has spent so far (trackOpenVoice).
 * - models: every language-model call through llm/llm.ts (the writer, the judges, the producer, editing).
 * - transcription: the paid transcriber (render/words.ts, only when this computer's Whisper is not used).
 * - images: the cohost painter and anything else through cohost/paint.ts.
 * - reader: the reader's ElevenLabs voice through fal (voice/fal-tts.ts).
 * - posts: uploads sent to Upload-Post. Counted, never priced here: the plan is a flat fee and Upload-Post
 *   enforces its own limits, so this only warns.
 *
 * Every budget is optional and set in .env (see .env.example, "Budgets"). A spent budget never stops the
 * recording or the game: the cohost says a short line and sits out (budget/retire.ts), the producer writes
 * with plain rules, editing stops with the reason (cut again once the budget allows), and pictures or reader lines that are not made yet wait.
 * Nothing here changes anything at a provider: it only decides whether Yapped asks.
 *
 * The prices for transcription, images and the reader are estimates (research/costs.md), not read from a
 * bill; YAPPED_PRICE_* corrects them. Models and voice use what the services report, or usage.ts's prices.
 *
 * A call whose cost is not known (a service that does not report it and has no price here: Gemini's text
 * and vision calls, a model the price table does not list) is kept as a call of UNKNOWN cost, never as $0.
 * Every figure shown then says so ("$1.20 + 3 calls of unknown cost"), and the dollar limits are checked
 * against what is known: the real spend is higher by those calls. So that a runaway of unpriced calls is
 * still stopped, the model budget also has a daily count of them (unknownCallsCap): once it is reached,
 * model calls wait like a spent budget. It does not apply while a live session is open, where the referee
 * and judges must keep answering.
 */

export type SpendKind = 'voice' | 'models' | 'transcription' | 'images' | 'reader' | 'posts';
export const SPEND_KINDS: readonly SpendKind[] = ['voice', 'models', 'transcription', 'images', 'reader', 'posts'];

interface KindInfo {
  label: string;
  /** Dollars, or a count of uploads. */
  unit: 'usd' | 'uploads';
  /** The default limits, before .env says otherwise. Null: none. */
  day: number | null;
  month: number | null;
  /** What happens once it is spent, in plain words. */
  whenSpent: string;
}

/**
 * The defaults sit well above what Joel spends now (under $1.50 a day, research/costs.md) and above the
 * goal of a daily 2-5 hour stream ($4-22 a day), so they only stop a runaway: a loop, a forgotten
 * connection, a test left calling a paid service. The voice's were raised on 9 December 2026 so a day of
 * four recorded games and a two to three hour stream fits ($40 a day, $900 a month: Joel's green light).
 */
export const KINDS: Record<SpendKind, KindInfo> = {
  voice: { label: 'Live voice', unit: 'usd', day: 40, month: 900, whenSpent: 'the cohost says a short line and sits out; the recording and the game carry on' },
  models: { label: 'Language models', unit: 'usd', day: 10, month: 100, whenSpent: 'the producer writes with plain rules and editing stops with the reason; cut again once the budget allows it' },
  transcription: { label: 'Paid transcription', unit: 'usd', day: 5, month: 30, whenSpent: 'transcription by the paid service waits; this computer\'s Whisper is free and carries on' },
  images: { label: 'Image generation', unit: 'usd', day: 5, month: 40, whenSpent: 'new pictures wait' },
  reader: { label: 'Reader voice', unit: 'usd', day: 3, month: 20, whenSpent: 'reader lines not made before are shown instead of spoken' },
  posts: { label: 'Upload-Post uploads', unit: 'uploads', day: null, month: null, whenSpent: 'nothing is stopped here: Upload-Post enforces your plan itself' },
};

/** Estimated prices, dollars: see research/costs.md. Each can be corrected in .env. */
export const PRICES = {
  /** ElevenLabs through fal, per 1,000 characters read. */
  readerPer1kChars: () => price('YAPPED_PRICE_READER_PER_1K_CHARS', 0.1),
  /** fal's ElevenLabs speech-to-text, per minute of audio. */
  transcriptionPerMin: () => price('YAPPED_PRICE_TRANSCRIPTION_PER_MIN', 0.03),
  /** One picture from the image model. */
  image: () => price('YAPPED_PRICE_IMAGE', 0.08),
};

function price(key: string, fallback: number): number {
  const value = Number(env(key));
  return Number.isFinite(value) && value >= 0 && env(key) !== undefined ? value : fallback;
}

const KEY: Record<SpendKind, string> = { voice: 'VOICE', models: 'MODELS', transcription: 'TRANSCRIPTION', images: 'IMAGES', reader: 'READER', posts: 'POSTS' };

/**
 * A limit from .env: a number of dollars (or uploads), "off" or "none" for no limit, or blank for the
 * default. 0 means nothing may be spent: the kind is spent from the start (YAPPED_BUDGET_VOICE_DAY=0 is a
 * day without the live voice), never "no limit".
 */
function limit(kind: SpendKind, period: 'day' | 'month'): number | null {
  const raw = env(`YAPPED_BUDGET_${KEY[kind]}_${period.toUpperCase()}`)?.trim();
  if (raw === undefined || raw === '') return KINDS[kind][period];
  if (/^(off|none)$/i.test(raw)) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : KINDS[kind][period];
}

/** The env key for the daily count of model calls of unknown cost. */
export const UNKNOWN_CALLS_KEY = 'YAPPED_BUDGET_MODELS_UNKNOWN_CALLS_DAY';

/**
 * How many model calls of unknown cost may be made in a day outside a live session
 * (YAPPED_BUDGET_MODELS_UNKNOWN_CALLS_DAY, 1000; "off" for no limit, 0 for none at all). Well above a day's
 * deck pictures and searches (a 40-item deck is about 40 checks), so it only stops a loop.
 */
export function unknownCallsCap(): number | null {
  const raw = env(UNKNOWN_CALLS_KEY);
  if (raw === undefined) return 1000;
  if (/^(off|none)$/i.test(raw)) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 1000;
}

/** The share of a budget at which the creator is warned (0.8 unless YAPPED_BUDGET_WARN_AT says). */
export function warnShare(): number {
  const value = Number(env('YAPPED_BUDGET_WARN_AT'));
  return Number.isFinite(value) && value > 0 && value < 1 ? value : 0.8;
}

/**
 * Room the live judges and the live producer may still use past the model budget while a live session is
 * open, in dollars (YAPPED_BUDGET_LIVE_RESERVE, $2): a game in progress should not lose its referee to
 * the budget mid-round. A judgement costs a fraction of a cent.
 */
export function liveReserve(): number {
  const value = Number(env('YAPPED_BUDGET_LIVE_RESERVE'));
  return Number.isFinite(value) && value >= 0 && env('YAPPED_BUDGET_LIVE_RESERVE') !== undefined ? value : 2;
}

// ---------- Where it is kept ----------

let rootOverride: string | null = null;
/** For tests: count in this folder instead of the projects folder. */
export function setBudgetRoot(root: string | null): void {
  rootOverride = root;
  cache.clear();
}
const root = () => rootOverride ?? process.env.YAPPED_PROJECTS ?? projectsDir;
export const ledgerFile = () => path.join(root(), '_budget', 'spend.jsonl');
const usageFile = () => path.join(root(), '_live-logs', 'usage.jsonl');
const outboxDir = () => path.join(root(), '_publishing', 'outbox');

export interface SpendEntry {
  at: string;
  kind: SpendKind;
  /** Null: the call was made and billed, but what it cost is not known (see `unknown`). */
  usd: number | null;
  /** True for a call of unknown cost. */
  unknown?: true;
  /** Characters, seconds, pictures or uploads, when that is what was counted. */
  units?: number;
  what: string;
}

/** One counted spend: dollars, units, and how many calls in it were of unknown cost (a ledger line is 1 or 0; a closed live session counts its own). */
interface Row {
  at: number;
  kind: SpendKind;
  usd: number;
  units: number;
  unknown: number;
}

/** A file read once and again only when it has changed. */
const cache = new Map<string, { size: number; mtimeMs: number; rows: Row[] }>();

function rowsOf(file: string, parse: (line: string) => Row | null) {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return [];
  }
  const was = cache.get(file);
  if (was && was.size === stat.size && was.mtimeMs === stat.mtimeMs) return was.rows;
  const rows: Row[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = parse(line);
      if (row && Number.isFinite(row.at)) rows.push(row);
    } catch {
      // A torn last line (the engine stopped mid-write) is skipped, never fatal.
    }
  }
  cache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, rows });
  return rows;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function ledgerRows() {
  return rowsOf(ledgerFile(), (line) => {
    const e = JSON.parse(line) as Partial<SpendEntry>;
    if (!e.kind || !SPEND_KINDS.includes(e.kind)) return null;
    return { at: Date.parse(String(e.at)), kind: e.kind, usd: num(e.usd), units: num(e.units), unknown: e.unknown === true || e.usd === null ? 1 : 0 };
  });
}

/** Closed live connections, from live/usage.ts's running log. */
function voiceRows() {
  return rowsOf(usageFile(), (line) => {
    const u = JSON.parse(line) as { at?: string; cost?: { usd?: number }; unknownCalls?: number };
    // A session's calls of unknown cost (the chain's writer unpriced) stay unknown here too, never $0.
    return { at: Date.parse(String(u.at)), kind: 'voice', usd: num(u.cost?.usd), units: 0, unknown: Math.max(0, Math.round(num(u.unknownCalls))) };
  });
}

/** Uploads sent to Upload-Post, from the publishing outbox (read only: the outbox is never written here). */
function uploadTimes(): number[] {
  let names: string[];
  try {
    names = fs.readdirSync(outboxDir()).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const times: number[] = [];
  for (const name of names.slice(0, 5000)) {
    try {
      const item = JSON.parse(fs.readFileSync(path.join(outboxDir(), name), 'utf8')) as { attempts?: { kind?: string; startedAt?: string }[] };
      for (const a of item.attempts ?? []) if (a.kind === 'upload' && a.startedAt) times.push(Date.parse(a.startedAt));
    } catch {
      // A record being written is read next time.
    }
  }
  return times;
}

/** What open live connections have spent so far, by connection. Added to the day's voice. */
const openVoice = new Map<string, () => number>();
export function trackOpenVoice(connectionId: string, spent: () => number): () => void {
  openVoice.set(connectionId, spent);
  return () => {
    openVoice.delete(connectionId);
  };
}

/**
 * Keep one spend. Zero costs are not written (a mock, a cached line). `usd` null is a call that was made
 * and billed at a price not known here: it is kept as a call of unknown cost, never as $0.
 */
export function noteSpend(kind: SpendKind, usd: number | null, what: string, units?: number): void {
  const unknown = usd === null || !Number.isFinite(usd);
  if (!unknown && !(usd! > 0) && !(kind === 'posts' && units)) return;
  const entry: SpendEntry = { at: new Date().toISOString(), kind, usd: unknown ? null : Math.round(usd! * 1e6) / 1e6, ...(unknown ? { unknown: true as const } : {}), ...(units ? { units } : {}), what: what.slice(0, 120) };
  try {
    fs.mkdirSync(path.dirname(ledgerFile()), { recursive: true });
    fs.appendFileSync(ledgerFile(), `${JSON.stringify(entry)}\n`);
  } catch (err) {
    // The spend still happened; only the count of it is short. Said once in the engine's log.
    console.warn(`[budget] could not keep a ${kind} spend: ${err instanceof Error ? err.message : err}`);
  }
}

// ---------- How much is left ----------

/** The day and month a time falls in, on this computer's clock (Joel's time zone). */
function periods(now: number) {
  const d = new Date(now);
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const monthStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  return { dayStart, monthStart };
}

export interface Spent {
  /** What is known: dollars, or uploads for posts. */
  day: number;
  month: number;
  /** Calls made whose cost is not known, today and this month: not in the figures above. */
  unknown: { day: number; month: number };
}

/** What a kind has cost today and this month: dollars, or uploads for posts, and the calls of unknown cost. */
export function spentOf(kind: SpendKind, now = Date.now()): Spent {
  const { dayStart, monthStart } = periods(now);
  const out: Spent = { day: 0, month: 0, unknown: { day: 0, month: 0 } };
  const add = (at: number, amount: number, unknown = 0) => {
    if (at >= monthStart && at <= now + 60_000) {
      out.month += amount;
      out.unknown.month += unknown;
    }
    if (at >= dayStart && at <= now + 60_000) {
      out.day += amount;
      out.unknown.day += unknown;
    }
  };
  if (kind === 'posts') {
    for (const at of uploadTimes()) add(at, 1);
    return out;
  }
  for (const row of ledgerRows()) if (row.kind === kind) add(row.at, row.usd, row.unknown);
  if (kind === 'voice') {
    for (const row of voiceRows()) add(row.at, row.usd, row.unknown);
    let open = 0;
    for (const spent of openVoice.values()) {
      try {
        open += Math.max(0, spent());
      } catch {
        // A connection that cannot say is counted at what it last filed.
      }
    }
    out.day += open;
    out.month += open;
  }
  return out;
}

export interface SpendStatus {
  kind: SpendKind;
  label: string;
  unit: 'usd' | 'uploads';
  spent: Spent;
  limits: { day: number | null; month: number | null };
  /** ok: under the warning share; warn: past it; over: a limit is reached. */
  level: 'ok' | 'warn' | 'over';
  /** The period whose limit decided the level, if any. */
  period: 'day' | 'month' | null;
  detail: string;
  whenSpent: string;
  /** Set when the day's count of model calls of unknown cost decided the level (unknownCallsCap). */
  unknownCap?: number;
}

export const amount = (unit: 'usd' | 'uploads', n: number) => (unit === 'usd' ? `$${n.toFixed(2)}` : `${Math.round(n)} upload${Math.round(n) === 1 ? '' : 's'}`);

/** A spend with its calls of unknown cost said plainly: "$1.20", or "$1.20 + 3 calls of unknown cost". */
export const amountKnown = (unit: 'usd' | 'uploads', n: number, unknownCalls = 0) => `${amount(unit, n)}${unknownCalls > 0 ? ` + ${unknownCalls} call${unknownCalls === 1 ? '' : 's'} of unknown cost` : ''}`;

/** Said after a figure that leaves calls out, so nobody reads it as the whole bill. */
const UNKNOWN_NOTE = 'Calls of unknown cost are not in the totals or the limits, so the real spend is higher.';

/** One kind's standing. `extra` is room allowed past the limits (the live reserve). */
export function spendStatus(kind: SpendKind, now = Date.now(), extra = 0): SpendStatus {
  const info = KINDS[kind];
  const spent = spentOf(kind, now);
  const limits = { day: limit(kind, 'day'), month: limit(kind, 'month') };
  const share = warnShare();
  let level: SpendStatus['level'] = 'ok';
  let period: SpendStatus['period'] = null;
  for (const p of ['month', 'day'] as const) {
    const cap = limits[p];
    if (cap === null) continue;
    if (spent[p] >= cap + extra) {
      level = 'over';
      period = p;
    } else if (level !== 'over' && spent[p] >= cap * share) {
      level = 'warn';
      period ??= p;
    }
  }
  // The day's count of unpriced model calls, outside a live session: the dollar limits cannot see them.
  let unknownCap: number | undefined;
  const callCap = kind === 'models' && liveSessions.open === 0 ? unknownCallsCap() : null;
  if (callCap !== null && level !== 'over') {
    if (spent.unknown.day >= callCap) {
      level = 'over';
      period = 'day';
      unknownCap = callCap;
    } else if (level === 'ok' && callCap > 0 && spent.unknown.day >= callCap * share) {
      level = 'warn';
      period = 'day';
      unknownCap = callCap;
    }
  }
  const part = (p: 'day' | 'month') => `${amountKnown(info.unit, spent[p], spent.unknown[p])} ${p === 'day' ? 'today' : 'this month'}${limits[p] === null ? '' : ` of ${amount(info.unit, limits[p]!)}`}`;
  const detail = `${info.label}: ${part('day')}, ${part('month')}.${spent.unknown.month > 0 ? ` ${UNKNOWN_NOTE}` : ''}`;
  return { kind, label: info.label, unit: info.unit, spent, limits, level, period, detail: `${detail}${unknownCap !== undefined ? ` ${spent.unknown.day} of ${unknownCap} calls of unknown cost allowed today (${UNKNOWN_CALLS_KEY}).` : ''}`, whenSpent: info.whenSpent, ...(unknownCap !== undefined ? { unknownCap } : {}) };
}

/** The env key that sets a kind's limit for a period, for the fix the creator is shown. */
export const limitKey = (kind: SpendKind, period: 'day' | 'month') => `YAPPED_BUDGET_${KEY[kind]}_${period.toUpperCase()}`;

/** A sentence for a spent budget: what was spent, what happens now, and how to change it. */
export function spentSentence(status: SpendStatus): string {
  const p = status.period ?? 'day';
  if (status.unknownCap !== undefined && status.level === 'over') {
    return `Today's limit of ${status.unknownCap} model calls of unknown cost is used up (${status.spent.unknown.day} made; they have no price, so the dollar budget cannot count them), so ${status.whenSpent}. It resets at midnight, or raise ${UNKNOWN_CALLS_KEY} in .env (Gemini's calls can be priced with YAPPED_PRICE_GEMINI_IN_PER_M and _OUT_PER_M).`;
  }
  const cap = status.limits[p];
  if (cap === 0) return `The ${status.label.toLowerCase()} budget ${p === 'day' ? 'for today' : 'for this month'} is set to nothing (${limitKey(status.kind, p)}=0), so ${status.whenSpent}. Set a figure or "off" in .env to allow it.`;
  return `The ${status.label.toLowerCase()} budget ${p === 'day' ? 'for today' : 'for this month'} is spent (${amountKnown(status.unit, status.spent[p], status.spent.unknown[p])}${cap === null ? '' : ` of ${amount(status.unit, cap)}`}), so ${status.whenSpent}. It resets ${p === 'day' ? 'at midnight' : 'on the 1st'}, or raise ${limitKey(status.kind, p)} in .env.`;
}

/** A paid call refused because its budget is spent. Status 429: try again later. */
export class BudgetSpent extends UserError {
  constructor(
    public kind: SpendKind,
    message: string,
  ) {
    super(message, 429);
  }
}

/** Why this kind may not spend now, or null when it may. */
export function budgetBlock(kind: SpendKind, now = Date.now(), extra = 0): string | null {
  if (kind === 'posts') return null; // Upload-Post enforces its plan itself.
  const status = spendStatus(kind, now, extra);
  return status.level === 'over' ? spentSentence(status) : null;
}

/** Throw if the kind's budget is spent: before a paid call that can wait. */
export function checkBudget(kind: SpendKind, extra = 0): void {
  const why = budgetBlock(kind, Date.now(), extra);
  if (why) throw new BudgetSpent(kind, why);
}

/**
 * Before a language-model call: refused once the model budget is spent, except that while a live session
 * is open the reserve keeps the referee and the judges answering (see liveReserve).
 */
export function checkModels(): void {
  checkBudget('models', liveSessions.open > 0 ? liveReserve() : 0);
}

/** After a language-model call: keep what it cost, or a call of unknown cost when the service did not say. */
export function noteModelSpend(costUsd: number | null, model: string): void {
  noteSpend('models', costUsd, model);
}

/** Gemini's own count of a call's tokens, as generateContent reports it. */
export interface GeminiUsage {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  toolUsePromptTokenCount?: number;
}

/**
 * The price of a Gemini text or vision call, from its token counts, when .env gives one: dollars a million
 * tokens in (YAPPED_PRICE_GEMINI_IN_PER_M) and out, thinking included (YAPPED_PRICE_GEMINI_OUT_PER_M). The
 * repo has no confirmed price for these models, so with either blank the cost is unknown (null), never 0.
 * Search grounding, billed per search, is not priced here either.
 */
export function geminiCost(usage: GeminiUsage | undefined): number | null {
  const inPerM = env('YAPPED_PRICE_GEMINI_IN_PER_M');
  const outPerM = env('YAPPED_PRICE_GEMINI_OUT_PER_M');
  if (!usage || inPerM === undefined || outPerM === undefined || inPerM.trim() === '' || outPerM.trim() === '') return null;
  const i = Number(inPerM);
  const o = Number(outPerM);
  if (!Number.isFinite(i) || !Number.isFinite(o) || i < 0 || o < 0) return null;
  const tokensIn = num(usage.promptTokenCount) + num(usage.toolUsePromptTokenCount);
  const tokensOut = num(usage.candidatesTokenCount) + num(usage.thoughtsTokenCount);
  return (tokensIn * i + tokensOut * o) / 1e6;
}

/**
 * The one line after a Gemini generateContent call that answered (a refused call is not billed): keep it
 * under the model budget, at its price when one is set, else as a call of unknown cost. `units` keeps the
 * tokens Gemini counted, so the call can be priced later.
 */
export function noteGeminiCall(body: unknown, what: string): void {
  const usage = body && typeof body === 'object' ? (body as { usageMetadata?: GeminiUsage }).usageMetadata : undefined;
  const tokens = usage ? num(usage.promptTokenCount) + num(usage.toolUsePromptTokenCount) + num(usage.candidatesTokenCount) + num(usage.thoughtsTokenCount) : 0;
  noteSpend('models', geminiCost(usage), `${what} (gemini${tokens ? `, ${tokens} tokens` : ''})`, tokens || undefined);
}

/**
 * The one line a paid call that is priced up front makes: refuse if the budget is spent, else keep what it
 * is about to cost. Counted before the call, so a call that then fails is still counted (on the safe side).
 */
export function paid(kind: Exclude<SpendKind, 'voice' | 'models' | 'posts'>, units: number, what: string): void {
  checkBudget(kind);
  const usd = kind === 'reader' ? (units / 1000) * PRICES.readerPer1kChars() : kind === 'transcription' ? (units / 60) * PRICES.transcriptionPerMin() : units * PRICES.image();
  noteSpend(kind, usd, what, units);
}

// ---------- What the studio is shown ----------

/**
 * The health line: one 'spending' line for all kinds. Fine when every kind is under its warning share
 * (with today's figures for the ones that cost anything); degraded when one is near its budget; down when
 * one is spent, saying what has stopped.
 */
export function spendingHealth(now = Date.now()): HealthState {
  const all = SPEND_KINDS.map((kind) => spendStatus(kind, now));
  const over = all.filter((s) => s.level === 'over');
  const warn = all.filter((s) => s.level === 'warn');
  if (over.length) return { component: 'spending', state: 'down', detail: [...over.map(spentSentence), ...(warn.length ? [`Near a budget too. ${warn.map((s) => s.detail).join(' ')}`] : [])].join(' '), at: now };
  if (warn.length) return { component: 'spending', state: 'degraded', detail: `Near a budget. ${warn.map((s) => s.detail).join(' ')}`, at: now };
  const today = all.filter((s) => s.unit === 'usd' && (s.spent.day >= 0.005 || s.spent.unknown.day > 0)).map((s) => `${s.label.toLowerCase()} ${amountKnown('usd', s.spent.day, s.spent.unknown.day)}`);
  const unknown = all.some((s) => s.spent.unknown.day > 0);
  return { component: 'spending', state: 'ok', detail: today.length ? `Within budgets. Today: ${today.join(', ')}.${unknown ? ` ${UNKNOWN_NOTE}` : ''}` : 'Within budgets. Nothing paid for yet today.', at: now };
}

/** Which kind a cohost voice spends. Every one is the live voice; it is said here for the preflight's sake. */
const VOICE_LABEL: Record<string, string> = { gemini: 'Gemini Live', grok: 'Grok Voice', openai: 'OpenAI realtime' };

/**
 * The preflight item: never a failure, because nothing about the recording stops when a budget is spent.
 * A warning says what will be different, so it is no surprise mid-game.
 */
export function spendingPreflight(model?: string, now = Date.now()): PreflightItem {
  const all = SPEND_KINDS.map((kind) => spendStatus(kind, now));
  const voice = all.find((s) => s.kind === 'voice')!;
  const notes = all.filter((s) => s.level !== 'ok');
  const voiceName = model ? (VOICE_LABEL[model] ?? (model.startsWith('chain-') ? 'the chain (Claude and ElevenLabs)' : model)) : 'the live voice';
  const unknownToday = all.reduce((n, s) => n + s.spent.unknown.day, 0);
  const unknownSaid = unknownToday > 0 ? ` Today ${unknownToday} call${unknownToday === 1 ? '' : 's'} of unknown cost ${unknownToday === 1 ? 'is' : 'are'} not counted, so the real spend is higher.` : '';
  if (!notes.length) {
    const left = voice.limits.day === null ? 'no daily limit set' : `${amount('usd', Math.max(0, voice.limits.day - voice.spent.day))} of today's live-voice budget left`;
    return { id: 'spending', label: 'Spending', state: 'ok', detail: `Within every budget; ${left} for ${voiceName}.${unknownSaid}` };
  }
  const said = notes.map((s) => (s.level === 'over' ? spentSentence(s) : `${s.detail} Past ${Math.round(warnShare() * 100)}% of its budget.`));
  return {
    id: 'spending',
    label: 'Spending',
    state: 'warn',
    detail: said.join(' '),
    fix: voice.level === 'over' ? 'You can still record: the cohost sits this one out. To have it, raise the live-voice budget in .env and restart the engine.' : 'Recording is not affected. Raise the budget in .env if this is expected.',
  };
}
