import { mock } from 'node:test';
import type { Deck, DirectorCue, GameItem, GameState, LiveEvent, ProductionBrief } from '@yapped/shared';
import type { Game } from '../game/game.js';
import { createDirection } from './direction.js';
import { withRevision } from './revision.js';

/**
 * The private cues, measured over real recordings (docs/studio/cue-eval.md).
 *
 * A recorded session's live log (projects/_live-logs/<start>.jsonl) is replayed through the real
 * direction module (production/direction.ts) on a mocked clock: every entry goes in at the time it was
 * logged, the board is rebuilt from each `game` entry, and how long nobody has been talking is worked
 * out from the speech in the log. What comes out is every cue that would have reached the monitor:
 * when, how long after the moment that justified it, whether Joel was talking as it went up, how long
 * it stayed, how many words, and what was dropped and why.
 *
 * Whether a cue would have helped is a proxy here, not a verdict: a cue that went up while Joel was
 * talking, long after its moment, or just before the board moved on is counted a likely distraction;
 * one that went up in a gap while its moment was still on the board is counted likely useful. Only
 * Joel, performing with them, can say which they were.
 *
 * Nothing here calls a model or the network: the director decides by plain rules, and rewording is
 * left off (it is off unless YAPPED_DIRECTOR_REWORD=on).
 */

export interface LogEntry {
  /** Seconds since the session's log began. */
  t: number;
  type: string;
  [key: string]: unknown;
}

/** One stretch of speech, in log seconds. */
export type Span = [number, number];

/**
 * Who was talking when, from the log alone. Joel: the studio's you-start/you-stop, and every reading
 * of the producer's ears (`ears-hearing`, `ears-heard`) placed back on the clock by its own timing
 * (`quiet` plus `behind` is how long after his last sound it arrived; `audio` is the sound it read). The
 * cohost: from each reply's start to the line it was heard to say. An estimate to a few tenths of a second.
 */
export function speechOf(entries: LogEntry[]): { joel: Span[]; cohost: Span[] } {
  const joel: Span[] = [];
  const cohost: Span[] = [];
  let open: number | null = null;
  let replyAt: number | null = null;
  for (const e of entries) {
    if (e.type === 'you-start') open = e.t;
    else if (e.type === 'you-stop' && open !== null) {
      if (e.t > open) joel.push([open, e.t]);
      open = null;
    } else if (e.type === 'ears-hearing' || e.type === 'ears-heard' || e.type === 'you-text') {
      const timing = e.timing as { audio?: number; quiet?: number; behind?: number } | undefined;
      if (!timing || typeof timing.audio !== 'number') continue;
      if (e.type === 'ears-heard' && !String(e.text ?? '').trim()) continue;
      const end = e.t - ((timing.quiet ?? 0) + (timing.behind ?? 0)) / 1000;
      const length = Math.max(0.2, (timing.audio - (timing.quiet ?? 0)) / 1000);
      joel.push([end - length, end]);
    } else if (e.type === 'cohost-start') replyAt = e.t;
    else if (e.type === 'cohost-said' && replyAt !== null) {
      cohost.push([replyAt, Math.max(replyAt + 0.3, e.t)]);
      replyAt = null;
    }
  }
  return { joel: merge(joel), cohost: merge(cohost) };
}

function merge(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1] + 0.15) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

const inside = (spans: Span[], t: number) => spans.some(([a, b]) => t >= a && t <= b);
/** How much of [from, to] the spans cover, 0 to 1. */
const covered = (spans: Span[], from: number, to: number) => {
  if (to <= from) return 0;
  let sum = 0;
  for (const [a, b] of spans) sum += Math.max(0, Math.min(b, to) - Math.max(a, from));
  return sum / (to - from);
};

/** The board as the game had it, rebuilt from the entry the game logged. Enough for the director and the knowledge check. */
export function boardOf(entry: LogEntry, deck: Deck): GameState {
  const byName = (name: unknown): Pick<GameItem, 'id' | 'name'> | null => {
    if (typeof name !== 'string' || !name) return null;
    const item = deck.items.find((one) => one.name === name);
    return item ? { id: item.id, name: item.name } : { id: name, name };
  };
  switch (entry.format) {
    case 'blind-auction': {
      const lineups = (entry.lineups ?? {}) as Record<string, { item: string; price: number }[]>;
      const budgets = (entry.budgets ?? {}) as Record<string, number>;
      const last = entry.lastResult as { item?: string } | null;
      const secret = entry.secret === true;
      return {
        format: 'blind-auction',
        phase: entry.phase,
        itemNumber: entry.itemNumber,
        itemCount: entry.itemCount,
        secret,
        goal: secret && entry.phase !== 'finished' ? '' : String(entry.category ?? ''),
        current: entry.phase === 'bidding' || entry.phase === 'choosing' ? byName(entry.item) : null,
        players: Object.fromEntries(['creator', 'cohost'].map((who) => [who, { budget: budgets[who] ?? 0, lineup: (lineups[who] ?? []).map((row) => ({ item: byName(row.item), price: row.price })) }])),
        unsold: [],
        lastResult: last ? { ...last, item: byName(last.item) } : null,
      } as unknown as GameState;
    }
    case 'blind-ranking': {
      const boards = (entry.boards ?? {}) as Record<string, (string | null)[]>;
      return {
        format: 'blind-ranking',
        phase: entry.phase,
        itemNumber: entry.itemNumber,
        current: byName(entry.item),
        placed: entry.placed ?? { creator: null, cohost: null },
        boards: Object.fromEntries(Object.entries(boards).map(([who, list]) => [who, list.map((name) => byName(name))])),
      } as unknown as GameState;
    }
    default:
      return { ...entry, format: entry.format } as unknown as GameState;
  }
}

export interface ShownCue {
  /** Log seconds. */
  at: number;
  text: string;
  words: number;
  requested: boolean;
  /** The moment it rests on (log seconds), or null for one that rests on nothing (a long quiet). */
  triggerAt: number | null;
  /** Seconds from that moment to the monitor. */
  lagSec: number | null;
  /** How long it stayed up, and why it went. */
  upSec: number;
  endedBy: string;
  /** Joel was talking as it went up. */
  overJoel: boolean;
  /** Share of its time up that Joel spent talking (did he have room to act on it). */
  joelTalkingShare: number;
  /** The board moved on (a reveal, a sale, a placement) while it was up, or before it went up. */
  boardMovedWithinSec: number | null;
  verdict: 'likely-useful' | 'likely-distraction';
  why: string;
}

export interface CueReplay {
  label: string;
  minutes: number;
  shown: ShownCue[];
  dropped: Record<string, number>;
  /** Cues made by the director, before pacing. */
  proposed: number;
}

const TICK_MS = 250;
/** The session clock the replay is run on (any fixed time does). */
const EPOCH = Date.parse('2026-12-04T12:00:00Z');

/**
 * Replay one recorded session's log through direction under this brief. Synchronous: the clock is
 * mocked for its length and restored after.
 */
export function replayCues(label: string, entries: LogEntry[], deck: Deck, brief: ProductionBrief, opts: { mic?: boolean } = {}): CueReplay {
  const speech = speechOf(entries);
  const end = entries.at(-1)?.t ?? 0;
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: EPOCH });
  try {
    let clock = 0;
    let board: GameState | null = null;
    const game = withRevision({ state: () => board } as unknown as Game);
    const boardTimes: number[] = [];
    let lastMoment = -1;
    const sent: { at: number; event: LiveEvent }[] = [];
    const kept: Record<string, unknown>[] = [];
    const seqAt = new Map<number, number>();
    const quietFor = () => {
      const t = clock / 1000;
      if (inside(speech.joel, t) || inside(speech.cohost, t)) return 0;
      const before = [...speech.joel, ...speech.cohost].map(([, b]) => b).filter((b) => b <= t);
      return Math.round((t - (before.length ? Math.max(...before) : 0)) * 1000);
    };
    /** The microphone as the session had it: loud while Joel's voice was on it. */
    const creatorQuietFor = () => {
      const t = clock / 1000;
      if (inside(speech.joel, t)) return 0;
      const before = speech.joel.map(([, b]) => b).filter((b) => b <= t);
      return before.length ? Math.round((t - Math.max(...before)) * 1000) : Infinity;
    };
    const direction = createDirection({
      connectionId: 'replay',
      production: { policy: brief.policy, brief },
      deck,
      cohostName: 'Gremlin',
      send: (event) => void sent.push({ at: clock / 1000, event }),
      keep: (entry) => void kept.push({ ...entry, atLog: clock / 1000 }),
      log: () => undefined,
      game: () => game,
      quietFor,
      ...(opts.mic === false ? {} : { creatorQuietFor }),
      aside: () => undefined,
      cutCohost: () => undefined,
    });
    game.revision!();
    let seq = 0;
    for (const entry of entries) {
      const to = Math.round(entry.t * 1000);
      while (clock + TICK_MS <= to) {
        clock += TICK_MS;
        mock.timers.tick(TICK_MS);
      }
      if (to > clock) {
        mock.timers.tick(to - clock);
        clock = to;
      }
      seq += 1;
      seqAt.set(seq, entry.t);
      if (entry.type === 'game') {
        board = boardOf(entry, deck);
        const before = lastMoment;
        lastMoment = game.revision!();
        if (lastMoment !== before) boardTimes.push(entry.t);
      }
      const { t: _t, ...rest } = entry;
      direction.observe({ ...rest, seq });
    }
    // Let the last cue run out.
    for (let i = 0; i < 80; i++) {
      clock += TICK_MS;
      mock.timers.tick(TICK_MS);
    }
    void direction.close();

    const shown: ShownCue[] = [];
    const outcomes = kept.filter((e) => e.type === 'proposal');
    const dropped: Record<string, number> = {};
    let proposed = 0;
    for (const o of outcomes) {
      if (o.action !== 'cue') continue;
      proposed += 1;
      if (o.outcome === 'dropped') dropped[String(o.why)] = (dropped[String(o.why)] ?? 0) + 1;
    }
    const ups = sent.filter((s) => s.event.type === 'direction');
    for (let i = 0; i < ups.length; i++) {
      const { at, event } = ups[i]!;
      const cue = (event as { cue: DirectorCue | null }).cue;
      if (!cue) continue;
      const next = ups.slice(i + 1).find((s) => s.event.type === 'direction');
      const off = next?.at ?? at + (cue.expiresAt - cue.createdAt) / 1000;
      const refs = cue.because.map((ref) => seqAt.get(Number(ref.split('#')[1]))).filter((t): t is number => typeof t === 'number');
      const triggerAt = refs.length ? Math.max(...refs) : null;
      const lagSec = triggerAt === null ? null : Math.round((at - triggerAt) * 10) / 10;
      const upSec = Math.round((off - at) * 10) / 10;
      const moved = boardTimes.find((b) => b > (triggerAt ?? at) && b <= off);
      const boardMovedWithinSec = moved === undefined ? null : Math.round((moved - at) * 10) / 10;
      const overJoel = inside(speech.joel, at);
      const joelTalkingShare = Math.round(covered(speech.joel, at, off) * 100) / 100;
      const words = cue.text.trim().split(/\s+/).length;
      const reasons: string[] = [];
      if (overJoel) reasons.push('went up while Joel was talking');
      if (lagSec !== null && lagSec > 6) reasons.push(`went up ${lagSec} s after its moment`);
      if (boardMovedWithinSec !== null && boardMovedWithinSec < 3) reasons.push(boardMovedWithinSec < 0 ? 'its moment had passed before it went up' : `the board moved on ${boardMovedWithinSec} s after it went up`);
      if (words > 7 || words < 3) reasons.push(`${words} words`);
      shown.push({
        at,
        text: cue.text,
        words,
        requested: !!cue.requested,
        triggerAt,
        lagSec,
        upSec,
        endedBy: next ? 'replaced or cleared' : 'expired',
        overJoel,
        joelTalkingShare,
        boardMovedWithinSec,
        verdict: reasons.length ? 'likely-distraction' : 'likely-useful',
        why: reasons.join('; ') || 'went up in a gap, with its moment still on the board',
      });
    }
    // (The clear that follows each cue is the 'direction' event with no cue: its time is the cue's end.)
    for (const cue of shown) {
      const clear = sent.find((s) => s.event.type === 'direction' && !(s.event as { cue: unknown }).cue && s.at >= cue.at);
      if (clear) cue.upSec = Math.round((clear.at - cue.at) * 10) / 10;
    }
    return { label, minutes: Math.round((end / 60) * 10) / 10, shown, dropped, proposed };
  } finally {
    mock.timers.reset();
  }
}

/** The numbers over many replays, for the report. */
export interface CueSummary {
  sessions: number;
  minutes: number;
  shown: number;
  perMinute: number;
  wordsMin: number;
  wordsMax: number;
  overJoel: number;
  lagMedian: number | null;
  lagMax: number | null;
  upMedian: number | null;
  likelyUseful: number;
  likelyDistraction: number;
  dropped: Record<string, number>;
  gapMinSec: number | null;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)]!;
};

export function summarise(replays: CueReplay[]): CueSummary {
  const shown = replays.flatMap((r) => r.shown);
  const minutes = replays.reduce((sum, r) => sum + r.minutes, 0);
  const lags = shown.map((c) => c.lagSec).filter((x): x is number => x !== null);
  const gaps = replays.flatMap((r) => r.shown.slice(1).map((c, i) => c.at - r.shown[i]!.at));
  const dropped: Record<string, number> = {};
  for (const r of replays) for (const [why, n] of Object.entries(r.dropped)) dropped[why] = (dropped[why] ?? 0) + n;
  return {
    sessions: replays.length,
    minutes: Math.round(minutes * 10) / 10,
    shown: shown.length,
    perMinute: minutes ? Math.round((shown.length / minutes) * 100) / 100 : 0,
    wordsMin: shown.length ? Math.min(...shown.map((c) => c.words)) : 0,
    wordsMax: shown.length ? Math.max(...shown.map((c) => c.words)) : 0,
    overJoel: shown.filter((c) => c.overJoel).length,
    lagMedian: median(lags),
    lagMax: lags.length ? Math.max(...lags) : null,
    upMedian: median(shown.map((c) => c.upSec)),
    likelyUseful: shown.filter((c) => c.verdict === 'likely-useful').length,
    likelyDistraction: shown.filter((c) => c.verdict === 'likely-distraction').length,
    dropped,
    gapMinSec: gaps.length ? Math.round(Math.min(...gaps) * 10) / 10 : null,
  };
}
