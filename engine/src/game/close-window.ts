import type { Player } from '@yapped/shared';
import type { CloseWindow } from './game.js';
import { asksForNext } from './player.js';

/**
 * When a standing bid in an auction sells, and what a sale that has come due waits on (brief 5.1, item 2).
 *
 * A bid nobody answers sells after a window of quiet. That window is a setting now (GameOptions.close),
 * and a sale that has come due is not made while the creator's words are still being written down or
 * a line of theirs is still with the referee: a bid said quietly near the end, or one the referee is
 * slow on, was sold over (2026-11-27 replays: the timer fired with the ears mid-line and a referee check
 * in flight, and a late answer was dropped because the lot had gone). Every wait has a limit, so a lot
 * can never hang on a listener or a model that does not answer.
 */

/** A CloseWindow with every timing filled in. */
export interface CloseTimings {
  afterItsBidMs: number;
  afterMs: number;
  listenGraceMs: number;
  maxGraceMs: number;
}

/**
 * The timings the auction has always used for the count itself (8 s for a bid of the cohost's the
 * creator may be weighing, 5 s for any other), and the holds:
 * - two seconds for the ears: their final reading comes 0.53 s after a short line and 1.62 s at the
 *   ninetieth percentile (see Set.earsBusy, where EARS_FINAL_WITHIN_MS comes from);
 * - nine for everything at most: the referee waits 450 ms for a line to settle and gets 4 s an attempt,
 *   twice when the first gets no answer (see askReferee), so 8.45 s covers a check begun as the count ran out.
 */
export const CLOSE_DEFAULTS: CloseTimings = { afterItsBidMs: 8000, afterMs: 5000, listenGraceMs: 2000, maxGraceMs: 9000 };

export function closeTimings(given: CloseWindow = {}): CloseTimings {
  const pick = (value: number | undefined, fallback: number) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback);
  return {
    afterItsBidMs: pick(given.afterItsBidMs, CLOSE_DEFAULTS.afterItsBidMs),
    afterMs: pick(given.afterMs, CLOSE_DEFAULTS.afterMs),
    listenGraceMs: pick(given.listenGraceMs, CLOSE_DEFAULTS.listenGraceMs),
    maxGraceMs: pick(given.maxGraceMs, CLOSE_DEFAULTS.maxGraceMs),
  };
}

/**
 * The window a live session closes on, from the env: left alone it is the adaptive close (see
 * adaptiveFrom), which Joel asked for on 2026-12-05 after the replay of his auctions lost none of his late
 * bids under it. YAPPED_CLOSE_ADAPTIVE=off gives the game's own fixed windows (8 s for a bid of the
 * cohost's the creator may be weighing, 5 s for any other), and YAPPED_CLOSE_AFTER_ITS_BID_MS and
 * YAPPED_CLOSE_AFTER_MS change those. "Gremlin never rushes the creator" is still the rule: the adaptive
 * close never gives a bid of the cohost's less than 6 s of quiet.
 */
export function closeWindowFrom(get: (key: string) => string | undefined): CloseWindow {
  const ms = (key: string) => fixedWindowFrom(get, key);
  const window: CloseWindow = {};
  const afterItsBidMs = ms('YAPPED_CLOSE_AFTER_ITS_BID_MS');
  const afterMs = ms('YAPPED_CLOSE_AFTER_MS');
  if (afterItsBidMs !== undefined) window.afterItsBidMs = afterItsBidMs;
  if (afterMs !== undefined) window.afterMs = afterMs;
  const adaptive = adaptiveFrom(get);
  if (adaptive) window.adaptive = adaptive;
  return window;
}

/** A fixed window set in the env, in ms, or undefined. (A window too short to say a number in is a typo, not a setting: it is left out.) */
function fixedWindowFrom(get: (key: string) => string | undefined, key: string): number | undefined {
  const raw = get(key)?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 1000 && value <= 60_000 ? Math.round(value) : undefined;
}

/**
 * The adaptive close (on unless YAPPED_CLOSE_ADAPTIVE=off, see adaptiveFrom): a standing bid sells after
 * `quietMs` of real quiet when nothing is going on, and after `liveMs` while the talk about it is still
 * live (see liveTalk). Quiet is the same quiet the fixed windows count (nobody's voice, no reply of the
 * cohost's being made or played, no reader), so a window never runs while anyone talks: it only decides
 * how long the quiet after the talk has to be.
 *
 * The numbers are from the replay of his 17 recorded auctions, 87 lots (scripts/close-replay.ts,
 * research/gremlin-review.md): 24 silences of 2.5 s or more under a standing bid had more talk after
 * them, and the ones that ended in his bid were him weighing the cohost's bid ("five?" after 4.7 s,
 * "$1" after 5.1 s). A flat 4 s close would have sold over both, the fixed 5 s switch over the second.
 * So a short wait where nothing is live, and 6 s where it is, which sold over none of them.
 */
export interface AdaptiveClose {
  quietMs: number;
  liveMs: number;
}
export const ADAPTIVE_DEFAULTS: AdaptiveClose = { quietMs: 4000, liveMs: 6000 };

/**
 * Why the quiet after a standing bid is not yet the end of the talk about it. 'overlap' is them talking
 * while the set says a voice of the cohost's or the reader's is sounding or a reply of the cohost's is
 * being made (Set.voicesSounding): it is not only talking over a voice that is heard.
 */
export type Live = 'weighing' | 'question' | 'thinking' | 'overlap' | null;

/** A line and when it was said (epoch ms), the creator's as the ears wrote it down, or the cohost's. */
export interface Said {
  text: string;
  at: number;
}

/**
 * Him thinking out loud rather than saying something finished: a hesitation, a "let me think", "I don't
 * know", weighing a price ("is it worth five"), or a line that trails off on a joining word or "...".
 * The words are a fixed list, never a model's guess.
 */
const THINKS_ALOUD =
  /\b(?:h+m+|u+h+|u+m+|e+r+m*|let me (?:think|see)|lemme (?:think|see)|i don'?t know|not sure|i'?m thinking|thinking|should i|do i|is it worth|worth it|how much|hold on|wait|hang on|maybe|i guess)\b/i;
const TRAILS_OFF = /(?:\.\.\.|…|\b(?:and|but|or|so|because|if|like|the|a|for))\s*$/i;
export function thinksAloud(text: string): boolean {
  const said = text.replace(/[’‘]/g, "'").trim();
  return !!said && (THINKS_ALOUD.test(said) || TRAILS_OFF.test(said));
}

/** A question still waiting on its answer: the last line said in the lot ends in one. */
const ASKS = /\?\s*["”')\]]*\s*$/;

/**
 * Whether the talk about a standing bid is still live, and why: the bid is the cohost's (theirs to
 * weigh until they bid or give it up, whatever they say meanwhile), the last line said was a question,
 * their last words were thinking out loud, or they talked while the cohost's floor was taken since the
 * bid ('overlap'). A line counts from a moment before the bid, since a bid is often the end of the line
 * it came in ("Is it worth five? Five.").
 *
 * A bid of the cohost's never gets the short quiet window: a plain comment of theirs on it ("Nobody
 * needs a teddy bear.") is still them weighing it, and selling it 4 s after that, with the line that
 * keeps them company 2 s after it and the countdown on the board after 1 s, would hurry them (review of
 * 2026-12-04). The 6 s live window is the shortest it gets.
 */
export function liveTalk(o: { now: number; bidAt: number; by: Player; creator: Said | null; cohost: Said | null; overlapAt: number; noLean?: boolean }): Live {
  const since = o.bidAt - 1500;
  const theirs = o.creator && o.creator.at >= since ? o.creator : null;
  const its = o.cohost && o.cohost.at >= since ? o.cohost : null;
  const last = theirs && (!its || theirs.at >= its.at) ? theirs : its;
  // (Their turn to answer the cohost's bid, whether or not they have said something since: "He's
  // anchoring my entire lineup." then 4.7 s before his "five?", 2026-11-20T20-07-01.)
  if (o.by === 'cohost' && !o.noLean) return 'weighing';
  if (last && ASKS.test(last.text.trim())) return 'question';
  if (last && last === theirs && thinksAloud(theirs.text)) return 'thinking';
  if (o.overlapAt > o.bidAt) return 'overlap';
  return null;
}

/** The quiet a standing bid needs before it sells under the adaptive close. */
export function quietNeeded(live: Live, adaptive: AdaptiveClose): number {
  return live ? adaptive.liveMs : adaptive.quietMs;
}

/**
 * The adaptive close from the env. It is how live sessions close since 2026-12-05 (Joel asked for it in
 * the sessions he records tests with, and every recorded session is opened through this): 4 s of quiet,
 * 6 s while the talk is live. YAPPED_CLOSE_QUIET_MS (3000 to 5000) and YAPPED_CLOSE_LIVE_MS (the quiet
 * to 8000) tune it.
 *
 * YAPPED_CLOSE_ADAPTIVE=off (or fixed, no, false, 0) is the way back to the fixed close (8 s after the cohost's bid, 5 s after
 * theirs). A fixed window set by hand (YAPPED_CLOSE_AFTER_ITS_BID_MS, YAPPED_CLOSE_AFTER_MS) with the
 * switch left blank is kept as the fixed close it was set as: it was someone's choice, and is not
 * quietly replaced. YAPPED_CLOSE_ADAPTIVE=on turns it on whatever else is set.
 */
/**
 * The values of YAPPED_CLOSE_ADAPTIVE that keep the fixed close. Before 2026-12-05 only "on" turned the
 * adaptive close on, so an env that kept it off with "no", "false" or "0" still gets the fixed close it chose.
 */
const CLOSE_ADAPTIVE_OFF = new Set(['off', 'fixed', 'no', 'false', '0', 'disabled']);

export function adaptiveFrom(get: (key: string) => string | undefined): AdaptiveClose | undefined {
  const switched = get('YAPPED_CLOSE_ADAPTIVE')?.trim().toLowerCase() ?? '';
  if (CLOSE_ADAPTIVE_OFF.has(switched)) return undefined;
  const fixedByHand = ['YAPPED_CLOSE_AFTER_ITS_BID_MS', 'YAPPED_CLOSE_AFTER_MS'].some((key) => fixedWindowFrom(get, key) !== undefined);
  if (switched !== 'on' && fixedByHand) return undefined;
  const ms = (key: string, low: number, high: number, fallback: number) => {
    const raw = get(key)?.trim();
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value >= low && value <= high ? Math.round(value) : fallback;
  };
  const quietMs = ms('YAPPED_CLOSE_QUIET_MS', 3000, 5000, ADAPTIVE_DEFAULTS.quietMs);
  const liveMs = ms('YAPPED_CLOSE_LIVE_MS', quietMs, 8000, Math.max(quietMs, ADAPTIVE_DEFAULTS.liveMs));
  return { quietMs, liveMs };
}

/**
 * When the line that keeps the creator company while they weigh the cohost's bid comes: 5 s, as it has
 * since 2026-11-25, or 3 s before the sale where the window is shorter than 8 s. The sale is tested
 * before it each tick, so a lean due at or after the sale would never be said (the two were moved
 * together on 2026-11-25 for that reason). Never sooner than 2 s: before then they are still taking the bid in.
 */
export function needleAfter(afterItsBidMs: number, usual = 5000): number {
  return Math.min(usual, Math.max(2000, afterItsBidMs - 3000));
}

/** What a sale that has come due is waiting on: words still being written down ('ears'), a voice still going ('speech'), or a line with the referee. */
export type Hold = 'speech' | 'ears' | 'referee' | null;

/** How long a listening hold may run, and how long anything may, past the moment the sale came due. */
export interface Listening {
  /** A line of the creator's is with the referee (asked, or asked again after no answer). */
  refereePending: boolean;
  /** The producer's ears are on a line of theirs they have not finished writing down. */
  earsBusy: boolean;
  /** ...but they have been on it so long with nothing written that it is the room (see inFlow in blind-auction.ts). */
  earsAreTheRoom: boolean;
  /** How long the voice service has heard them talking, 0 when not. */
  talkingMs: number;
  /** How long since their microphone last carried a voice. */
  micQuietMs: number;
  /** ...where the microphone is loud and the ears say nobody is mid-sentence: the level is the room. */
  micIsTheRoom: boolean;
  /** How long since words of theirs (not a noise) were last written down. */
  wordsAgoMs: number;
  /**
   * The cohost's or the reader's voice is sounding, or a reply of the cohost's is being made (which may
   * carry a bid of its own): Set.voicesSounding. Missing is false.
   */
  voicesSounding?: boolean;
}

/** A voice the voice service has heard for this long is a room it cannot tell from talk (as EARS_TRUSTED_MS in blind-auction.ts). */
const TALK_TRUSTED_MS = 20_000;
/** A microphone quiet for less than this still carries a voice (as MIC_QUIET_MS). */
const MIC_QUIET_MS = 400;
/** Words written this recently may still be going on (as IN_FLOW_MS). */
const IN_FLOW_MS = 1500;

export function holdFor(o: Listening): Hold {
  if (o.refereePending) return 'referee';
  if (o.earsBusy && !o.earsAreTheRoom) return 'ears';
  if ((o.talkingMs > 0 && o.talkingMs < TALK_TRUSTED_MS) || (o.micQuietMs < MIC_QUIET_MS && !o.micIsTheRoom) || o.wordsAgoMs < IN_FLOW_MS) return 'speech';
  // (The cohost talking, or making a reply that may raise: the gavel never comes down over its voice. A
  // sale due from the quiet never meets this, since quiet means no voice; the backstops can.)
  if (o.voicesSounding) return 'speech';
  return null;
}

/**
 * How long the referee may hold a sale: as long as the check now with it runs (450 ms for the line to
 * settle, then two tries of 4 s at most, see askReferee and referee.ts: maxGraceMs covers it), and never
 * past twice maxGraceMs from when the sale came due, so a lot cannot hang on checks that keep coming.
 * A check begun before the sale came due is covered by dueAt + maxGraceMs, as before; one begun during a
 * listening hold after it (a line written down in the last moments) gets its whole time too, where the
 * old limit cut its second try short.
 */
export function refereeUntil(dueAt: number, refereeSince: number | undefined, maxGraceMs: number): number {
  const latest = dueAt + maxGraceMs;
  if (!refereeSince) return latest;
  return Math.min(dueAt + 2 * maxGraceMs, Math.max(latest, refereeSince + maxGraceMs));
}

/** A lot that is closing: the bid it is closing on (`lot`), when its sale came due (0 while it is still counting down), and what holds it. */
export interface Closing {
  lot: number;
  by: Player;
  /** When the sale is made if nothing changes (epoch ms). */
  until: number;
  held: Hold;
  /** When the count ran out: 0 while it is still running. */
  dueAt: number;
  /** When the hold it is under now began to be a listening one (0 for none). */
  listenSince: number;
}

/**
 * The step taken each tick once a sale has come due: sell now, or hold it, and until when. A listening
 * hold lasts listenGraceMs from when it began, and one for a voice of the set's (`voice`) as long as it
 * sounds; neither past maxGraceMs from when the sale came due. A referee hold lasts as long as the check
 * runs (see refereeUntil, with `refereeSince` when the check now pending began).
 */
export function closeStep(prev: Closing | null, o: { now: number; lot: number; by: Player; held: Hold; timings: CloseTimings; voice?: boolean; refereeSince?: number }): { closing: Closing; sell: boolean } {
  const same = prev && prev.lot === o.lot && prev.by === o.by && prev.dueAt > 0;
  const dueAt = same ? prev.dueAt : o.now;
  const latest = dueAt + o.timings.maxGraceMs;
  const listening = o.held === 'ears' || o.held === 'speech';
  const listenSince = listening ? (same && prev.listenSince ? prev.listenSince : o.now) : 0;
  const until =
    o.held === 'referee'
      ? refereeUntil(dueAt, o.refereeSince, o.timings.maxGraceMs)
      : listening
        ? o.held === 'speech' && o.voice
          ? latest
          : Math.min(latest, listenSince + o.timings.listenGraceMs)
        : o.now;
  const sell = !o.held || o.now >= until;
  return { closing: { lot: o.lot, by: o.by, until: sell ? o.now : until, held: sell ? null : o.held, dueAt, listenSince }, sell };
}

/** The count before a sale, shown for its last stretch: `until` is when the window of quiet runs out. */
export function countingDown(o: { lot: number; by: Player; until: number }): Closing {
  return { lot: o.lot, by: o.by, until: o.until, held: null, dueAt: 0, listenSince: 0 };
}

/** Whether two closings would look the same on the board (an `until` a quarter of a second off is the same count). */
export function sameClosing(a: Closing | null, b: Closing | null): boolean {
  if (!a || !b) return a === b;
  return a.lot === b.lot && a.by === b.by && a.held === b.held && Math.abs(a.until - b.until) < 250;
}

/**
 * "Sold." "Going once, going twice, sold!" Said by itself, the creator is calling the lot. ("I'm sold" is
 * someone convinced, and is not here.)
 */
const CALLS_SOLD = /^(?:\W*(?:all ?right|alright|okay|ok|yeah|yep|fine|well|so|then|and|bro|man)\W+)*(?:going once\W+(?:going twice\W+)?)?sold(?: it)?(?: to (?:you|him|her|me|gremlin|the cohost))?\W*(?:buddy|man|bro|dude)?\W*$/i;

/**
 * The same "next" heard again just after it brought this item in is the request that did, not a call to
 * end it (see the CALLS_NEXT test in blind-auction.ts, which waits as long).
 */
export const NEXT_HEARD_TWICE_MS = 6000;

/**
 * A line of the creator's that calls time on a standing bid: "Sold." at any point, or, once the item has
 * been open a while, a plain call for the next one ("Alright, let's see what's next.", "Next item.",
 * "What's next?"). The words are a fixed list (asksForNext's plain calls), never a model's guess: a
 * line said to the cohost about it ("Hurry up.", "What will you buy next?") is not one. 'sold' is a call
 * on the lot only; 'next' asks for the next item too. In two replays of 2026-11-27 the item sat 9.5 and
 * 16 s after "Alright, let's see what's next." with the cohost's bid standing (21-11-16 t=21.7,
 * 21-05-06 t=193.5).
 */
export function endsBidding(text: string, openForMs: number): 'sold' | 'next' | null {
  const said = text.replace(/[’‘]/g, "'").trim();
  if (!said) return null;
  const sentences = said.split(/(?<=[.!?])\s+/).map((sentence) => sentence.trim()).filter(Boolean);
  if (CALLS_SOLD.test(sentences.at(-1) ?? '')) return 'sold';
  if (openForMs >= NEXT_HEARD_TWICE_MS && asksForNext(said, { plain: true })) return 'next';
  return null;
}
