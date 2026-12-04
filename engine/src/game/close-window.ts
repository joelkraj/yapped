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
 * The window a live session closes on, from the env: left alone it is the game's own (8 s for a bid of
 * the cohost's the creator may be weighing, 5 s for any other). A shorter one is a change to how the
 * game feels, and so a switch Joel turns on (YAPPED_CLOSE_AFTER_ITS_BID_MS, YAPPED_CLOSE_AFTER_MS), not a
 * default: the replays of 2026-11-27 sat 8 to 9.5 s after his last sound, but "Gremlin never rushes the
 * creator" is his rule, and a quicker sale is his call to hear first.
 */
export function closeWindowFrom(get: (key: string) => string | undefined): CloseWindow {
  const ms = (key: string) => {
    const raw = get(key)?.trim();
    if (!raw) return undefined;
    const value = Number(raw);
    // (A window too short to say a number in is a typo, not a setting: it is left out.)
    return Number.isFinite(value) && value >= 1000 && value <= 60_000 ? Math.round(value) : undefined;
  };
  const window: CloseWindow = {};
  const afterItsBidMs = ms('YAPPED_CLOSE_AFTER_ITS_BID_MS');
  const afterMs = ms('YAPPED_CLOSE_AFTER_MS');
  if (afterItsBidMs !== undefined) window.afterItsBidMs = afterItsBidMs;
  if (afterMs !== undefined) window.afterMs = afterMs;
  return window;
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
  return null;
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
 * hold lasts listenGraceMs from when it began; a referee hold as long as the check runs; neither past
 * maxGraceMs from when the sale came due.
 */
export function closeStep(prev: Closing | null, o: { now: number; lot: number; by: Player; held: Hold; timings: CloseTimings }): { closing: Closing; sell: boolean } {
  const same = prev && prev.lot === o.lot && prev.by === o.by && prev.dueAt > 0;
  const dueAt = same ? prev.dueAt : o.now;
  const latest = dueAt + o.timings.maxGraceMs;
  const listening = o.held === 'ears' || o.held === 'speech';
  const listenSince = listening ? (same && prev.listenSince ? prev.listenSince : o.now) : 0;
  const until = o.held === 'referee' ? latest : listening ? Math.min(latest, listenSince + o.timings.listenGraceMs) : o.now;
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
