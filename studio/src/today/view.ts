import type { AssetState, PreparedBatch, PreparedChallenge, PresetId } from '@yapped/shared';

/**
 * The Today headquarters' plain logic, kept apart from its markup so it can be tested on its own
 * (engine/test/today-hq.test.ts). The shapes are the engine's (engine/src/hq/headquarters.ts), trimmed to
 * what is shown; the batch is the producer's (PreparedBatch in shared/src/production.ts).
 */

export interface HqDeck {
  id: string;
  title: string;
  format: string;
  pictures: { ready: number; missing: number } | null;
  blocked: { severity: string; code: string; message: string }[];
  warnings: number;
  lastPlayed: string | null;
}

export interface HqSession {
  sessionId: string;
  at: string;
  channel: string;
  title?: string;
  format?: string;
  recordedSec?: number;
  preset?: string;
  briefId?: string;
  stage: string;
  step?: string;
  error?: string;
  shorts: number;
  awaiting: number;
  completeCut: boolean;
  long?: { proposed: number; alternatives: number; belowBar: number; nothing?: string };
}

export interface Headquarters {
  at: string;
  day: string;
  timezone: string;
  decks: HqDeck[];
  voices: { cohost: { id: string; label: string; ready: boolean }[]; reader: boolean };
  ideas: { deckId: string; title: string; format: string; reason: string }[];
  recordedBriefs: Record<string, string[]>;
  inventory: {
    unedited: HqSession[];
    interrupted: HqSession[];
    editing: HqSession[];
    failed: HqSession[];
    ready: HqSession[];
    awaitingReview: number;
    longReview: { sessions: number; proposed: number; alternatives: number };
    tooShort: number;
  };
  publishing: {
    /** Exactly the Publishing review queue's length ("Waiting for review (n)" there). */
    awaitingApproval: number;
    review?: {
      total: number;
      picked: number;
      wholeGame: number;
      episodes: number;
      other: number;
      sessions: number;
      /** By the review's sections (an older engine leaves these out). */
      sections?: { shorts: number; manual: number; episodes: number; segments: number };
      /** Cuts not yet approved, and approved cuts still waiting for destinations: two separate steps. */
      editorial?: number;
      authorize?: number;
    };
    scheduled: { id: string; key: string; title: string; platform: string; profileId: string; at: string; where: 'computer' | 'provider'; auto: boolean }[];
    attention: { blocked: number; failed: number; unknown: number };
    published7d: number;
    paused: boolean;
    authBlocked: boolean;
    legacyScheduled: { key: string; title: string; at: string }[];
  };
  profiles: { id: string; name: string; state: string; label: string; destinations: { platform: string; state: string; handle?: string; trusted: boolean }[]; autopilotOn: boolean }[];
  shows: { id: string; title: string; rehearsal: boolean; state: 'planned' | 'running'; createdAt: number | null; segments: { id: string; kind: string; title: string; deckId?: string; budgetSec?: number }[]; minutes: number | null }[];
  unreadable: string[];
}

// ---------- The producer's batch ----------

/**
 * What asking the producer for today's batch came to. A missing route or no batch yet is not a fault;
 * `canPrepare` says the producer is there and could prepare one on Joel's press.
 */
export type BatchAnswer = { kind: 'none'; why: string; canPrepare?: boolean } | { kind: 'batch'; batch: PreparedBatch; readiness?: BatchReadiness; stock?: BatchStock; carried?: true } | { kind: 'error'; why: string };

/** One challenge as ready or not (engine/src/production/showrunner.ts ChallengeReadiness), as every batch answer carries it. */
export interface ChallengeReady {
  challengeId: string;
  deckId: string;
  title: string;
  ready: boolean;
  pictures: 'ready' | 'fallback' | 'fixable' | 'missing';
  brief: boolean;
  blocked: string[];
  ruleBuiltShort: boolean;
}
export interface BatchReadiness {
  challenges: ChallengeReady[];
  ready: number;
  lines: string[];
}
/** The decks of one kind, and how many Joel has not played (showrunner.ts KindStock). */
export interface KindStock {
  kind: string;
  word: string;
  decks: number;
  unplayed: number;
  daysLeftAtTwoADay: number;
  line: string;
}
export interface BatchStock {
  kinds: KindStock[];
  decks: number;
  unplayed: number;
  lines: string[];
}

const isReadiness = (x: unknown): x is BatchReadiness => !!x && typeof x === 'object' && Array.isArray((x as BatchReadiness).challenges) && Array.isArray((x as BatchReadiness).lines);
const isStock = (x: unknown): x is BatchStock => !!x && typeof x === 'object' && Array.isArray((x as BatchStock).kinds);

/**
 * The producer's GET for today's batch MAKES one when there is none (a batch file and a brief per
 * challenge, by the plain rules, no model). So opening Today never asks it: Today lists the kept batches
 * and reads today's by id, both plain reads. Today's one press now prepares the whole day through
 * POST /api/day/prepare (day.ts prepareRequest); prepareTodayBatch is kept for the tests that pin this path.
 */
export const PREPARE_TODAY_PATH = '/api/production/batches/today';
export const BATCH_LIST_PATH = '/api/production/batches';

/** The calendar day here (YYYY-MM-DD): the producer dates a batch by this computer's day. */
export function localDay(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** A GET to the engine: the studio's engineFetch, or a fake in a test. */
export type EngineGet = (path: string) => Promise<{ status: number; json(): Promise<unknown> }>;

const NO_PLAN_YET = "The producer has not prepared today's plan yet.";

/**
 * Today's batch, if the producer has already made one, without making one: the kept batches' list, then
 * the newest of today's by id. Neither request writes anything.
 */
export async function findTodayBatch(get: EngineGet, day: string): Promise<BatchAnswer> {
  const listRes = await get(BATCH_LIST_PATH);
  const list = (await listRes.json().catch(() => null)) as unknown;
  if (listRes.status === 404) return { kind: 'none', why: 'The producer has not prepared a batch for today.' };
  if (listRes.status < 200 || listRes.status >= 300) return readBatch(listRes.status, list);
  if (!Array.isArray(list)) return { kind: 'error', why: 'The list of batches could not be read.' };
  const todays = (list as { id?: unknown; day?: unknown; createdAt?: unknown }[])
    .filter((b) => b && b.day === day && typeof b.id === 'string' && /^[a-z0-9-]{1,40}$/.test(b.id))
    .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
  if (!todays.length) {
    // Nothing made for today yet (the day rolled over at midnight; the morning prep runs at 06:00): the
    // newest earlier list stays up, so games Joel picked and has not recorded never vanish at midnight.
    const earlier = (list as { id?: unknown; day?: unknown; createdAt?: unknown }[])
      .filter((b) => b && typeof b.day === 'string' && b.day < day && typeof b.id === 'string' && /^[a-z0-9-]{1,40}$/.test(b.id))
      .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))[0];
    if (!earlier) return { kind: 'none', why: NO_PLAN_YET, canPrepare: true };
    const res = await get(`${BATCH_LIST_PATH}/${earlier.id as string}`);
    const answer = readBatch(res.status, await res.json().catch(() => null));
    return answer.kind === 'batch' ? { ...answer, carried: true } : { kind: 'none', why: NO_PLAN_YET, canPrepare: true };
  }
  const res = await get(`${BATCH_LIST_PATH}/${todays[0]!.id as string}`);
  const answer = readBatch(res.status, await res.json().catch(() => null));
  // Gone between the two reads: as if there were none.
  return answer.kind === 'none' ? { kind: 'none', why: NO_PLAN_YET, canPrepare: true } : answer;
}

/** Joel's press: the producer prepares today's batch by the plain rules (free; it writes the batch and its briefs). */
export async function prepareTodayBatch(get: EngineGet): Promise<BatchAnswer> {
  const res = await get(PREPARE_TODAY_PATH);
  return readBatch(res.status, await res.json().catch(() => null));
}

const isChallenge = (c: unknown): c is PreparedChallenge => {
  const x = c as Partial<PreparedChallenge> | null;
  return !!x && typeof x.id === 'string' && typeof x.deckId === 'string' && typeof x.title === 'string' && typeof x.preset === 'string';
};

/** Read the answer to GET /api/production/batches/today, whatever it was. */
export function readBatch(status: number, body: unknown): BatchAnswer {
  const error = (body as { error?: unknown } | null)?.error;
  const said = typeof error === 'string' && error && error !== 'not found' ? ` (${error})` : '';
  if (status === 404) return { kind: 'none', why: `The producer has not prepared a batch for today${said}.` };
  if (status < 200 || status >= 300) return { kind: 'error', why: typeof error === 'string' && error ? error : `The producer answered ${status}.` };
  // The batch itself, or wrapped as { batch }; a null batch is no batch.
  const raw = body && typeof body === 'object' && 'batch' in body ? (body as { batch: unknown }).batch : body;
  if (raw === null) return { kind: 'none', why: 'The producer has not prepared a batch for today.' };
  const batch = raw as Partial<PreparedBatch> | undefined;
  if (!batch || typeof batch !== 'object' || !Array.isArray(batch.challenges)) return { kind: 'error', why: 'The batch could not be read.' };
  // Each challenge's readiness and the stock per kind ride beside the batch (the producer's answer since P06).
  const beside = (key: 'readiness' | 'stock') => (body as Record<string, unknown>)[key] ?? (batch as Record<string, unknown>)[key];
  const readiness = beside('readiness');
  const stock = beside('stock');
  return {
    ...(isReadiness(readiness) ? { readiness } : {}),
    ...(isStock(stock) ? { stock } : {}),
    kind: 'batch',
    batch: {
      v: 1,
      id: String(batch.id ?? ''),
      createdAt: String(batch.createdAt ?? ''),
      day: String(batch.day ?? ''),
      // A challenge too broken to show is left out rather than shown half-read.
      challenges: batch.challenges.filter(isChallenge),
      sources: Array.isArray(batch.sources) ? batch.sources : [],
    },
  };
}

export type RowState = 'recorded' | 'ready' | 'blocked';

export interface PlanRow {
  challenge: PreparedChallenge;
  state: RowState;
  /** Why it cannot be recorded with one press, in plain words, when it cannot. */
  why?: string;
  /** The sessions recorded from its brief. */
  sessions: string[];
  /** Assets that still need something, worst first. */
  needs: { state: AssetState; detail: string }[];
  /** Hooks shown openly, or hidden because they may name an item the creator will be dealt. */
  hooks: { shown: string[]; hidden: number };
}

const ASSET_ORDER: Record<AssetState, number> = { missing: 0, fixable: 1, fallback: 2, ready: 3 };

/**
 * Hooks are written for the edit and may name the items. In the blind and the produced challenge the
 * creator plays without knowing them, so the hooks stay folded away until asked for; planned
 * entertainment gives the creator the setup, so its hooks are shown.
 */
export const hooksOpen = (preset: PresetId | string) => preset === 'planned-entertainment';

/**
 * The phone sheet's plan rows, or null to show nothing (the sheet's own list carries on): no batch, an
 * empty one, or the records not read yet or unreadable. Without the records a challenge already recorded,
 * or one whose deck is gone, would look ready, one tap from arming the next take.
 */
export function phonePlanRows(batch: BatchAnswer | null, hq: Pick<Headquarters, 'decks' | 'recordedBriefs'> | null | undefined): PlanRow[] | null {
  if (batch?.kind !== 'batch' || !batch.batch.challenges.length || !hq) return null;
  return planRows(batch.batch, hq);
}

export function planRows(batch: PreparedBatch, hq: Pick<Headquarters, 'decks' | 'recordedBriefs'> | null): PlanRow[] {
  const decks = new Map((hq?.decks ?? []).map((d) => [d.id, d]));
  return batch.challenges.map((c) => {
    const sessions = hq?.recordedBriefs[c.briefId] ?? [];
    const needs = (c.assets ?? []).filter((a) => a.state !== 'ready').sort((a, b) => ASSET_ORDER[a.state] - ASSET_ORDER[b.state]);
    const deckGone = hq !== null && !decks.has(c.deckId);
    const blocked = (c.blocked ?? []).filter((b) => b.severity === 'block');
    const why = deckGone ? 'Its deck is not on this computer any more.' : blocked.length ? blocked.map((b) => b.message).join(' ') : undefined;
    const open = hooksOpen(c.preset);
    return {
      challenge: c,
      state: sessions.length ? 'recorded' : why ? 'blocked' : 'ready',
      ...(why ? { why } : {}),
      sessions,
      needs,
      hooks: { shown: open ? (c.hooks ?? []) : [], hidden: open ? 0 : (c.hooks ?? []).length },
    };
  });
}

/** The one to do next: the first prepared challenge not yet recorded and not held back. */
export const nextRow = (rows: PlanRow[]) => rows.find((r) => r.state === 'ready') ?? null;

export function planSummary(rows: PlanRow[]): string {
  if (!rows.length) return 'Nothing prepared.';
  // Only what can be recorded now: a held-back challenge's minutes are not on today's clock.
  const minutes = rows.filter((r) => r.state === 'ready').reduce((n, r) => n + (r.challenge.minutes || 0), 0);
  const done = rows.filter((r) => r.state === 'recorded').length;
  const held = rows.filter((r) => r.state === 'blocked').length;
  const parts = [`${rows.length} challenge${rows.length === 1 ? '' : 's'}`];
  if (done) parts.push(`${done} recorded`);
  if (held) parts.push(`${held} held back`);
  if (minutes) parts.push(`about ${minutes} min to record`);
  return parts.join(' · ');
}

export const STYLE_WORD: Record<string, string> = { authentic: 'played for real', directed: 'steered by the producer', 'semi-scripted': 'planned beats' };
export const PRESET_WORD: Record<string, string> = { 'blind-challenge': 'blind challenge', 'produced-challenge': 'produced challenge', 'planned-entertainment': 'planned entertainment' };
export const ASSET_WORD: Record<AssetState, string> = { ready: 'ready', fixable: 'can be fixed here', fallback: 'has a fallback', missing: 'needs you' };

// ---------- What is waiting ----------

export interface Waiting {
  key: string;
  text: string;
  detail?: string;
  tone: 'go' | 'plain' | 'bad';
  /** Where it is dealt with. */
  link?: 'publish' | 'live' | 'learning' | 'review';
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** A recording as Joel would know it: what it played, when, and how long. */
export function sessionLabel(s: Pick<HqSession, 'title' | 'at' | 'recordedSec'>): string {
  const day = new Date(s.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const sec = s.recordedSec;
  const length = sec === undefined ? '' : sec < 90 ? `, ${sec} s` : `, ${Math.round(sec / 60)} min`;
  return `${s.title ?? 'A session'} (${day}${length})`;
}

/** What the review queue is made of, in Joel's words: "65 Shorts the editor picked, 10 whole-game cuts, ...". */
export function reviewParts(r: NonNullable<Headquarters['publishing']['review']>): string {
  const parts = [
    r.picked && plural(r.picked, 'Short the editor picked', 'Shorts the editor picked'),
    r.wholeGame && plural(r.wholeGame, 'whole-game cut'),
    r.episodes && plural(r.episodes, 'full episode'),
    r.other && `${plural(r.other, 'other edit')} (cut by hand, or left from an earlier edit)`,
    r.sections?.segments && plural(r.sections.segments, 'segment video'),
  ].filter(Boolean) as string[];
  return parts.length ? parts.join(', ') : plural(r.total, 'video');
}

/** The two steps, as Publishing says them: cuts to approve, and approved cuts waiting for where and when. */
export function reviewSteps(r: NonNullable<Headquarters['publishing']['review']>): string {
  if (r.editorial === undefined || r.authorize === undefined) return '';
  return `${plural(r.editorial, 'cut')} to approve, ${r.authorize} approved and waiting for destinations`;
}

const shortWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

/** The few lines of "waiting on you", most useful first. Nothing here is shown as fine when it was not seen to be. */
export function waitingLines(hq: Headquarters): Waiting[] {
  const out: Waiting[] = [];
  const { inventory: inv, publishing: pub } = hq;
  if (pub.attention.blocked || pub.attention.failed || pub.attention.unknown) {
    const bits = [pub.attention.blocked && `${pub.attention.blocked} held`, pub.attention.failed && `${pub.attention.failed} failed`, pub.attention.unknown && `${pub.attention.unknown} with no answer`].filter(Boolean);
    out.push({ key: 'outbox', text: `Posts that need a look: ${bits.join(', ')}`, detail: 'In the Publishing outbox. Nothing is sent again by itself.', tone: 'bad', link: 'publish' });
  }
  if (pub.authBlocked) out.push({ key: 'auth', text: 'Upload-Post refused the API key', detail: 'Nothing is sent until it is fixed and you say so in Publishing.', tone: 'bad', link: 'publish' });
  if (pub.awaitingApproval) {
    const newest = inv.ready[0];
    const r = pub.review;
    out.push({
      key: 'review',
      // The same number, in the same words, as Publishing's "Waiting for review" heading.
      text: `${pub.awaitingApproval} waiting for review in Publishing`,
      detail: `${r ? `${reviewParts(r)}, from ${plural(r.sessions, 'recording')}${reviewSteps(r) ? `; ${reviewSteps(r)}` : ''}` : `From ${plural(inv.ready.length, 'session')}`}${newest ? `; the newest is ${sessionLabel(newest)}` : ''}.`,
      tone: 'go',
      link: 'publish',
    });
  }
  if (inv.longReview.proposed) out.push({ key: 'long', text: `Long-show review: ${plural(inv.longReview.proposed, 'moment')} proposed`, detail: `From ${plural(inv.longReview.sessions, 'long recording')}${inv.longReview.alternatives ? `, with ${plural(inv.longReview.alternatives, 'alternative')} beside them` : ''}. In the Review tab.`, tone: 'go', link: 'review' });
  for (const s of inv.editing) out.push({ key: `edit-${s.sessionId}`, text: `Editing ${sessionLabel(s)}`, detail: s.step ?? (s.stage === 'waiting' ? 'Waiting its turn.' : 'Working.'), tone: 'plain' });
  if (inv.unedited.length) out.push({ key: 'unedited', text: `${plural(inv.unedited.length, 'recording')} not edited yet`, detail: `${inv.unedited.slice(0, 3).map(sessionLabel).join('; ')}${inv.unedited.length > 3 ? `; and ${inv.unedited.length - 3} more` : ''}.`, tone: 'plain' });
  if (inv.failed.length) out.push({ key: 'failed', text: `${plural(inv.failed.length, 'edit')} stopped with an error`, detail: `${inv.failed.slice(0, 3).map(sessionLabel).join('; ')}: ${[...new Set(inv.failed.map((s) => s.error ?? 'it failed'))].slice(0, 2).join('; ')}.`, tone: 'bad' });
  if (inv.interrupted.length) out.push({ key: 'interrupted', text: `${plural(inv.interrupted.length, 'recording')} cut off before ${inv.interrupted.length === 1 ? 'it was' : 'they were'} saved`, detail: 'Their timelines were never written; recover-session can rebuild what is there.', tone: 'plain' });
  const next = pub.scheduled[0];
  if (next) out.push({ key: 'scheduled', text: `${plural(pub.scheduled.length, 'post')} scheduled`, detail: `Next: ${next.title} on ${next.platform}, ${shortWhen(next.at)}${next.where === 'provider' ? ' (held by Upload-Post)' : ''}.`, tone: 'plain', link: 'publish' });
  if (pub.legacyScheduled.length) out.push({ key: 'legacy', text: `${plural(pub.legacyScheduled.length, 'post')} scheduled in the old posts file`, detail: `Next: ${pub.legacyScheduled[0]!.title}, ${shortWhen(pub.legacyScheduled[0]!.at)}.`, tone: 'plain', link: 'publish' });
  if (pub.paused) out.push({ key: 'paused', text: 'Sending is paused on this computer', detail: 'What Upload-Post already holds still goes out.', tone: 'plain', link: 'publish' });
  return out;
}

// ---------- What there is to work with ----------

export const PROFILE_MARK: Record<string, { word: string; tone: 'pass' | 'warn' | 'fail' }> = {
  connected: { word: 'Connected', tone: 'pass' },
  unverified: { word: 'Not checked', tone: 'warn' },
  unconfigured: { word: 'Not set up', tone: 'fail' },
  'needs-attention': { word: 'Needs attention', tone: 'fail' },
  'not-brought-in': { word: 'Not in Publishing yet', tone: 'warn' },
};

export function deckSummary(decks: HqDeck[]): { ready: number; held: number; missingPictures: number; text: string } {
  const held = decks.filter((d) => d.blocked.length).length;
  const missingPictures = decks.filter((d) => !d.blocked.length && d.pictures && d.pictures.missing > 0).length;
  const ready = decks.length - held;
  const parts = [`${ready} of ${decks.length} decks can be recorded`];
  if (missingPictures) parts.push(`${missingPictures} of those miss some pictures`);
  return { ready, held, missingPictures, text: parts.join('; ') + '.' };
}

export function voiceSummary(voices: Headquarters['voices']): { ok: boolean; text: string } {
  const ready = voices.cohost.filter((m) => m.ready);
  const cohost = ready.length ? `Cohost voice: ${ready.map((m) => m.label.split(' (')[0]).join(', ')}` : 'No cohost voice has its key set';
  return { ok: ready.length > 0, text: `${cohost}. Reader voice ${voices.reader ? 'ready' : 'not set up (reveals shown, not spoken)'}.` };
}

// ---------- Where Today opens ----------

export type Tab = 'live' | 'today' | 'publish' | 'learning' | 'lab' | 'capture';

/**
 * Which tab the studio opens on. An address that names one keeps it (bookmarks and the automated capture
 * test still work); otherwise the computer opens on Today and the phone on its camera, as it always has.
 */
export function startTab(hash: string, search: string, phone: boolean): Tab {
  if (hash === '#capture' || search.includes('autostart')) return 'capture';
  const named = hash.replace(/^#/, '');
  if (['live', 'today', 'publish', 'learning', 'lab'].includes(named)) return named as Tab;
  return phone ? 'live' : 'today';
}

/**
 * How old the audience's busy hours are, for the line beside "Ask Upload-Post": they are only asked for on
 * that press (nothing leaves the machine on opening Today), so the answer shown may be days old.
 */
export function bestTimesAge(at: string | null, now = Date.now()): string {
  if (!at) return 'Never asked.';
  const ms = now - Date.parse(at);
  if (!Number.isFinite(ms)) return 'Never asked.';
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return 'Asked just now.';
  if (minutes < 60) return `Asked ${minutes} minute${minutes === 1 ? '' : 's'} ago.`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `Asked ${hours} hour${hours === 1 ? '' : 's'} ago.`;
  const days = Math.round(hours / 24);
  return `Asked ${days} days ago.`;
}
