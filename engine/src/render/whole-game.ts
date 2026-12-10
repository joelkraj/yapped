import type { Cut, Timeline } from '@yapped/shared';
import { getLlm } from '../llm/llm.js';
import type { PairFacts } from '../cohost/pair.js';
import { stakeFrom } from '../publish/pair-words.js';
import { editStyle, inOrder, planCuts, RESULT_ROUND_REACH_SEC, speechIn, splitGlued, unwrittenLines, type SessionEvent } from './autoedit.js';
import { asks, beatsFor, CALL_TALK, COMPLETE_CHALLENGE_SEC, isMove, sessionUnits, setOrCallTalk, type Moment, type ShortStrategy, type Unit } from './moments.js';

export { isMove };
import { sessionWords } from './words.js';

/**
 * The whole game as one Short.
 *
 * The channel to beat does not post arguments cut out of a game: it posts the game. Fifteen of its
 * Shorts, measured turn by turn, are a whole auction or ranking in 60 to 100 seconds, about ten
 * seconds an item: the item is read, two or three bids, it goes, one line from whoever feels it most,
 * next. A game played here takes about a minute an item, so the same Short has to be cut out of it.
 *
 * What is kept is decided by the game's own record, not by a model: every item's read, the bids that
 * open and settle it, and the first thing said once it has gone; then the end of the game and a line
 * each. A model is asked one thing only, which lines between those are worth their seconds, and the
 * cut stands without its answer.
 */

/** What the Short aims to run to, and never past: theirs are 60 to 100 seconds. */
const TARGET_SEC = 85;
const LONGEST_SEC = 100;
/** No item gets less than its read and its last move, and none takes over the Short. */
const ITEM_FLOOR_SEC = 5;
const ITEM_CEILING_SEC = 16;
/** What the end of the game gets: the reader's last line and a line each. */
const ENDING_SEC = 10;
/** A line longer than this is a speech, and a speech is what this cut leaves out. */
const LONG_LINE_SEC = 6;
/** Without a reader's choice, a reaction is what is said within this long of the item going. Later than that it is about something else. */
const REACTION_WITHIN_SEC = 8;
/** How long after an item is settled a player's move on it may still be said (a sealed rank, opened). */
const LATE_MOVE_SEC = 9;
const MODEL = process.env.YAPPED_MOMENT_MODEL ?? 'anthropic/claude-sonnet-5.5';

/**
 * Where a card's Short ends, counted as it will play (rank 48, 2026-11-25): the card-on-the-head Shorts
 * end 3 to 6 s after their last solve. (A whole game's end is the first exchange after its last result:
 * see reactionExchange.)
 */
const CARD_ENDS_WITHIN_SEC = 6;
/**
 * What the edit leaves of a pause in a game kept whole: up to about a second stays (see cutsFromSpeech
 * in autoedit.ts), so the seconds above are speech and those pauses, not the session's own clock,
 * where a live reply takes one and a half to three seconds to start.
 */
const PAUSE_KEPT_SEC = 1.1;
/** A silence this long after the end of a game is the moment over: what is said after it is the next conversation. */
const MOMENT_OVER_SEC = 6;

/** The formats that go item by item to a settled result. */
const BY_ITEM = new Set(['blind-auction', 'blind-ranking']);

/**
 * The version of the rules that choose a whole game's stretch and length, and a card's. Change it when
 * a change to them should make the whole-game choice be made again for sessions already cut (produce.ts
 * keys its `select:whole` stage on it). 2: a ranking starts on its first item too, the end is the first
 * exchange after the last result, a card ends from its reveal, and the length is counted as it plays.
 * 3: the ending is never cut to fit the length. 4: each Short says which of the three kinds it is, a
 * game cut whole past 100 s has a complete challenge beside it, and Who Am I played both at once and a
 * top-ten list are cut a round or a list at a time. 5: a round ends on a question's answer and never on
 * asking for the next round, a ranking's complete challenge ends on the whole game's closing exchange and
 * sign-off, it is titled as its own cut, a whole game leaves out set talk wherever it is, and a condensed
 * pick of a round is a moment.
 * 6 (2026-12-07): whole items, between-item asides dropped first, parts by item, rounds over the limit
 * split, filler kept; the fast cut is no longer a fallback.
 * 7 (2026-12-07 review): the talk between two parts goes with one of them, never neither; the fewest words
 * of talk between items are given up to fit, not the longest; the talk before the sign-off is kept when
 * there is room; a round's turn is a question that is answered; a pick opening on a guess said after its
 * own bare answer opens on the question that answer answers.
 */
export const WHOLE_GAME_RULES = '7';

/** Whether a game of this format has a Short made by rule, with no model: a whole game, or Who Am I a card at a time. */
export const hasRuleBuiltShort = (format: string, _turns = false) => BY_ITEM.has(format) || format === 'who-am-i' || format === 'top-ten';

type GameEvent = SessionEvent & { format?: string; item?: string; itemNumber?: number; title?: string; handOut?: boolean };

/** One item of the game: when it came up, when it was settled, and when the next one came. */
export interface ItemSpan {
  number: number;
  name: string;
  startSec: number;
  settledSec: number;
  endSec: number;
  /** Whether the game settled it (sold or placed): an item the session stopped on was never settled. */
  settled?: boolean;
}

/**
 * The game's format. The first auctions (7506d8, 14 Nov) were recorded before the game said its format:
 * their budgets and lineups are an auction's, as the edit's sounds and boards already read them.
 */
export function formatOf(event: SessionEvent): string | undefined {
  const game = event as GameEvent & { budgets?: unknown; lineups?: unknown };
  if (typeof game.format === 'string') return game.format;
  return game.budgets || game.lineups ? 'blind-auction' : undefined;
}

/** When a game was over: its finish, or for a ranking (which never says it is finished) its last item placed. Null when it never was. */
export function overAt(game: { items: ItemSpan[]; finishedSec: number | null }): number | null {
  if (game.finishedSec !== null) return game.finishedSec;
  return game.items.length && game.items.every((item) => item.settled) ? Math.max(...game.items.map((item) => item.settledSec)) : null;
}

/** The game as its record has it: each item's stretch, and when it was over. */
export function gameItems(events: SessionEvent[]): { format: string; items: ItemSpan[]; finishedSec: number | null } | null {
  const game = (events as GameEvent[]).filter((event) => event.type === 'game' && typeof formatOf(event) === 'string');
  const format = game[0] ? formatOf(game[0]) : undefined;
  if (!format || !BY_ITEM.has(format)) return null;
  const items: ItemSpan[] = [];
  for (const event of game) {
    // A leftover handed out after the bidding shows as a thing gone for nothing under the last item's
    // number (handOut, 2026-11-25): it is the end of the game, not part of that item.
    if (event.handOut) continue;
    const number = event.itemNumber ?? 0;
    if (number < 1 || typeof event.item !== 'string') continue;
    let span = items.find((item) => item.number === number);
    if (!span) {
      // The reader names it a moment before the game says so.
      span = { number, name: event.item, startSec: event.t - 0.5, settledSec: NaN, endSec: NaN };
      items.push(span);
    }
    if ((event.phase === 'sold' || event.phase === 'placed') && Number.isNaN(span.settledSec)) span.settledSec = event.t;
  }
  const finished = game.find((event) => event.phase === 'finished')?.t ?? null;
  const last = Math.max(...events.map((event) => event.t), 0);
  items.forEach((item, i) => {
    item.endSec = items[i + 1]?.startSec ?? finished ?? last;
    // An item the game never settled (the session stopped on it) has no result to show.
    item.settled = !Number.isNaN(item.settledSec);
    if (!item.settled) item.settledSec = item.endSec;
  });
  return { format, items: items.filter((item) => item.endSec > item.startSec), finishedSec: finished };
}

/**
 * The last of the lines begun from `fromSec` on that a Short keeps when it is to end within `budgetSec`
 * of that moment as it will play (see PAUSE_KEPT_SEC), or -1. A line begun inside the budget is kept
 * whole unless it is a speech that runs past it; a silence of MOMENT_OVER_SEC ends it.
 */
export function lastWithin(units: Unit[], fromSec: number, budgetSec: number): number {
  let kept = -1;
  let used = 0;
  let edge = fromSec;
  for (const [i, unit] of units.entries()) {
    if (unit.startSec < fromSec) continue;
    const pause = unit.startSec - edge;
    if (pause >= MOMENT_OVER_SEC) break;
    used += Math.min(Math.max(0, pause), PAUSE_KEPT_SEC);
    if (used >= budgetSec) break;
    const long = unit.endSec - unit.startSec;
    if (long > LONG_LINE_SEC && used + long > budgetSec) break;
    used += long;
    edge = Math.max(edge, unit.endSec);
    kept = i;
  }
  return kept;
}

/**
 * How long the reaction to a game's last result runs, as it will play (2026-12-05, editorial evaluation):
 * the first exchange, a line from each of them, and no more than about ten seconds of it. A line begun
 * inside the ten seconds may finish, up to two more; a longer one is left out.
 */
const REACTION_CAP_SEC = 10;
const REACTION_OVERRUN_SEC = 2;
/** The first reply to the last result is kept whole up to this many sentences, however long it runs. */
const CLOSING_REPLY_SENTENCES = 6;
/** Sentences of one player's this close together are one reply. */
const REPLY_GAP_SEC = 1;
/** A reply this short ("Five." "All right.") is the start of the line, not the line: the rest of its breath goes with it. */
const FRAGMENT_WORDS = 3;
/**
 * Talk about the set, not the game: the mic, the connection, a glitch for the developer, the next game.
 * The Short never ends on it (13dad1 opened on "can you hear me now?", f9340e ended on "It's kind of
 * sluggish", 731f3d on "show the coder the glitch").
 */
export const OFF_GAME = /\b(?:mic|microphone|can you hear|hear me|glitch(?:es)?|bug|developer|coder|lag(?:gy|ging)?|sluggish|connection|fix this|screenshot|next game|see ya|see you)\b/i;

// (Talk about the set or the call said during a game, which a whole game leaves out wherever it is, is
// setOrCallTalk in moments.ts: a kept stretch of any Short leaves out the same lines and no others.)

const words = (unit: Unit) => unit.text.trim().split(/\s+/).filter(Boolean).length;

/**
 * The last line of the first reaction exchange after `fromSec`, or -1: the first reply whole (up to
 * CLOSING_REPLY_SENTENCES sentences), then lines in order until each player has said one (a reply of a
 * word or two runs on to the end of its breath), within REACTION_CAP_SEC as it will play. A silence of MOMENT_OVER_SEC, the reader starting something new, or talk about the set
 * ends it before that.
 */
export function reactionExchange(units: Unit[], fromSec: number, after = -1): number {
  let kept = -1;
  let used = 0;
  // (A line still being said at `fromSec` is not a silence before the reaction.)
  let edge = Math.max(fromSec, ...units.filter((unit) => unit.startSec < fromSec).map((unit) => unit.endSec));
  const heard = new Set<string>();
  // The first reply is kept to its end, by sentence: the cap counted from its first word stopped the
  // 41a022 reply three sentences in, before "So I'm not sweating it." (5 Dec).
  let replying: string | null = null;
  let replied = 0;
  for (const [i, unit] of units.entries()) {
    if (i <= after || unit.startSec < fromSec) continue;
    const pause = unit.startSec - edge;
    if (pause >= MOMENT_OVER_SEC || unit.speaker === 'producer' || OFF_GAME.test(unit.text)) break;
    if (kept < 0 || (replying === unit.speaker && pause <= REPLY_GAP_SEC && replied < CLOSING_REPLY_SENTENCES)) {
      replying = unit.speaker;
      replied++;
      used += Math.min(Math.max(0, pause), PAUSE_KEPT_SEC) + (unit.endSec - unit.startSec);
      edge = Math.max(edge, unit.endSec);
      kept = i;
      heard.add(unit.speaker);
      continue;
    }
    replying = null;
    const both = heard.has('creator') && heard.has('cohost');
    if (both) {
      // Only the rest of a reply's breath, when what was said of it is a word or two.
      const last = units[kept]!;
      if (unit.speaker !== last.speaker || pause > ONE_BREATH_SEC || words(last) >= FRAGMENT_WORDS) break;
    }
    used += Math.min(Math.max(0, pause), PAUSE_KEPT_SEC);
    if (used >= REACTION_CAP_SEC) break;
    const long = unit.endSec - unit.startSec;
    if (used + long > REACTION_CAP_SEC + REACTION_OVERRUN_SEC) break;
    used += long;
    edge = Math.max(edge, unit.endSec);
    kept = i;
    heard.add(unit.speaker);
  }
  if (kept < 0 || heard.size > 1) return answered(units, kept);
  // Only one of them has been heard: the other's answer ran past the ten seconds and was left out by
  // that cap, not by anything said (41a022: Gremlin's "So I'm not sweating it." ended the game with
  // Joel's answer and Gremlin's "Doctor's good, Joel. I'll give you that. But a doctor with no food is
  // just a guy watching us starve." left out). The closing exchange is a turn each, whole: what the
  // first one says straight on (a question to the other, two sentences at most), the other's answer,
  // and the first one's reply to that, each up to CLOSING_REPLY_SENTENCES sentences. A silence of
  // MOMENT_OVER_SEC, the reader or talk about the set ends it as before.
  const first = units[kept]!.speaker;
  const turns: { speaker: string; lines: number[] }[] = [];
  let lastEnd = units[kept]!.endSec;
  for (let i = kept + 1; i < units.length; i++) {
    const unit = units[i]!;
    if (unit.startSec - lastEnd >= MOMENT_OVER_SEC || unit.speaker === 'producer' || OFF_GAME.test(unit.text)) break;
    const turn = turns.at(-1);
    if (turn && turn.speaker === unit.speaker) {
      if (turn.lines.length >= (turns.length === 1 && unit.speaker === first ? 2 : CLOSING_REPLY_SENTENCES)) break;
      turn.lines.push(i);
    } else {
      // (F is the first one, O the other: their own run-on, the answer, the reply to it, and no more.)
      const shape = [...turns, { speaker: unit.speaker }].map((each) => (each.speaker === first ? 'F' : 'O')).join('');
      if (!['F', 'FO', 'FOF', 'O', 'OF'].includes(shape)) break;
      turns.push({ speaker: unit.speaker, lines: [i] });
    }
    lastEnd = Math.max(lastEnd, unit.endSec);
  }
  const answer = turns.findIndex((turn) => turn.speaker !== first);
  if (answer < 0) return answered(units, kept);
  // Through the other's answer and the first one's reply to it. An answer nobody replies to is not taken
  // in: the game ends on the first one's reply as before, not on a long answer trailing off (41a022 with
  // no "Doctor's good, Joel." would end on fourteen seconds of Joel).
  const reply = turns[answer + 1];
  if (reply?.speaker !== first) return answered(units, kept);
  return answered(units, reply.lines.at(-1)!);
}

/** How soon an answer follows a question for the two to be one exchange. */
const ANSWER_WITHIN_SEC = 3;

/**
 * A closing exchange never ends on a question the other one answers straight after (d7678f: "Are you gonna
 * eat the dog?" / "No! I'm not eating the dog!"): the answer is taken in, with the rest of its breath, two
 * sentences at most.
 */
function answered(units: Unit[], last: number): number {
  const asked = units[last];
  if (!asked || !/\?["')\]]*$/.test(asked.text.trim())) return last;
  const next = units.findIndex((unit, j) => j > last && unit.startSec >= asked.startSec);
  const answer = units[next];
  if (!answer || answer.speaker === asked.speaker || answer.speaker === 'producer' || OFF_GAME.test(answer.text) || answer.startSec - asked.endSec > ANSWER_WITHIN_SEC) return last;
  // (An answer that is a speech is not the end of an exchange: the question is left for it, and the
  // exchange ends where it did before; see settleLast.)
  if (answer.endSec - answer.startSec > LONG_LINE_SEC) return last;
  let end = next;
  for (let j = next + 1; j < units.length && j <= next + 1; j++) {
    const unit = units[j]!;
    if (unit.speaker !== answer.speaker || unit.startSec - units[end]!.endSec > REPLY_GAP_SEC || OFF_GAME.test(unit.text)) break;
    end = j;
  }
  return end;
}

/**
 * Where a Short of a whole game starts and ends, by the game's own record, as the first and last
 * sentence it may keep. For an auction and a ranking alike (2026-12-05: a ranking was cut from the
 * session's first word to its last, and opened on a mic check and hellos).
 *
 * It starts on the reader's first line, which names the first thing ("First up: Ryan's World."): 65 of
 * 80 reference auctions open on the moderator naming the first thing, none on talk before it. The hello
 * before it is for the call, not the video. (A game with no reader starts on the first line said as the
 * first item comes up.)
 *
 * It ends on the last result and the first exchange after it. The last result is the reader's last line
 * once the game is over ("That's the auction.", the last thing read back in a mystery draft), or, with
 * no reader then, the game finishing, or the last item settled. The talk that goes on after a game (9 to
 * 84 s in the real sessions: a glitch for the developer, the next game) is the next conversation. A
 * player's sign-off said in it ("Good game") is kept after a jump: `codaFirst` to `coda` are its lines.
 */
export function shortSpan(units: Unit[], events: SessionEvent[]): { first: number; last: number; codaFirst?: number; coda?: number } | null {
  const game = gameItems(events);
  if (!game || !game.items.length || !units.length) return null;
  const opening = game.items[0]!;
  // (The reader names a thing a moment before the game says so, and an item's span already starts half a second early.)
  const firstRead = units.findIndex((unit) => unit.speaker === 'producer' && unit.startSec >= opening.startSec - 2 && unit.startSec < opening.startSec + 4);
  const first = firstRead >= 0 ? firstRead : Math.max(0, units.findIndex((unit) => unit.startSec >= opening.startSec - 1.5));
  const settled = Math.max(game.items.at(-1)!.settledSec, game.finishedSec ?? -Infinity);
  // The reader's last line once the game is over: its closing line, or the last thing read back.
  let closing = -1;
  units.forEach((unit, i) => {
    if (unit.speaker === 'producer' && unit.startSec >= settled - 1 && i >= first) closing = i;
  });
  const from = closing >= 0 ? units[closing]!.endSec : settled;
  // Whatever was begun before then is part of the game.
  let before = -1;
  units.forEach((unit, i) => {
    if (unit.startSec < from) before = i;
  });
  const reacted = Math.max(closing, before, reactionExchange(units, from, Math.max(closing, -1)));
  if (reacted < first) return null;
  // Never on a line the next one runs straight into (see settleLast).
  const last = settleLast(units, reacted, Math.max(first, closing, before));
  // And the game's sign-off, when one is said once the talk has moved on ("Good game, my list is still
  // right!", 13dad1, 40 s after the last rank): the Short jumps to it and ends there.
  const coda = units.findIndex((unit, i) => i > last + 1 && unit.speaker !== 'producer' && SIGN_OFF.test(unit.text) && !OFF_GAME.test(unit.text) && unit.startSec - units[last]!.endSec <= CODA_WITHIN_SEC && unit.endSec - unit.startSec <= CODA_LONGEST_SEC);
  if (coda < 0) return { first, last };
  // (With the rest of that breath: "Good game." and "My list is still right!" are one reply.)
  const sign = [coda];
  for (let i = coda + 1; i < units.length && sign.length < 3; i++) {
    const unit = units[i]!;
    if (unit.speaker !== units[coda]!.speaker || unit.startSec - units[sign.at(-1)!]!.endSec > REPLY_GAP_SEC || OFF_GAME.test(unit.text)) break;
    sign.push(i);
  }
  return { first, last, codaFirst: coda, coda: sign.at(-1)! };
}

/** Lines closer than this run straight on: a Short that ends between them has the next word under its end. */
const RUN_ON_SEC = 0.15;
/** How long the next line may be, to be taken in so that the end falls in a pause. */
const NEXT_LINE_SEC = 5;
/** With a question among them, taken in only with its answer: this long. */
const NEXT_LINE_ASKED_SEC = 8;
/** A player's closing word on the game. */
const SIGN_OFF = /\b(?:good game|gg|well played|good match|great game)\b/i;
const CODA_WITHIN_SEC = 60;
const CODA_LONGEST_SEC = 4;

/** How long after line `i` ends the next line starts (0 when one is said across its end). */
function gapAfterLine(units: Unit[], i: number): number {
  const end = units[i]!.endSec;
  const next = units.filter((unit, j) => j !== i && unit.endSec > end + 0.02).map((unit) => Math.max(end, unit.startSec));
  return next.length ? Math.min(...next) - end : Infinity;
}

/**
 * The line a whole game ends on, so that a pause follows it (5 Dec: the d7678f whole game ended inside
 * "food." with "Are you gonna eat the dog?" said straight after, 13dad1 0.01 s before "Mark", b5596f on
 * "tub." 0.1 s before the next word). When line `last` runs straight on into the next, the next lines
 * are taken in when they end, within NEXT_LINE_SEC, on a statement in the game that a pause follows (a
 * question only with its answer, within NEXT_LINE_ASKED_SEC); otherwise the end goes back to the latest
 * line from `floor` on that a pause follows.
 */
export function settleLast(units: Unit[], last: number, floor: number): number {
  if (gapAfterLine(units, last) >= RUN_ON_SEC) return last;
  let at = last;
  let asked = false;
  let weak = -1;
  for (let lines = 0; lines < 4; lines++) {
    const end = units[at]!.endSec;
    const next = units.map((unit, j) => ({ unit, j })).filter(({ unit, j }) => j > at && unit.endSec > end + 0.02).sort((a, b) => a.unit.startSec - b.unit.startSec)[0];
    if (!next) break;
    const { unit } = next;
    const question = /\?["')\]]*$/.test(unit.text.trim());
    asked ||= question;
    if (unit.speaker === 'producer' || OFF_GAME.test(unit.text) || unit.endSec - units[last]!.endSec > (asked ? NEXT_LINE_ASKED_SEC : NEXT_LINE_SEC)) break;
    at = next.j;
    const gap = gapAfterLine(units, at);
    if (question || gap < RUN_ON_SEC) continue;
    const following = units.filter((each, j) => j !== at && each.endSec > units[at]!.endSec + 0.02).sort((a, b) => a.startSec - b.startSec)[0];
    if (gap >= 0.5 || !following || following.speaker !== unit.speaker) return at;
    weak = at;
  }
  if (weak >= 0) return weak;
  for (let k = last - 1; k >= floor; k--) if (gapAfterLine(units, k) >= RUN_ON_SEC) return k;
  return last;
}

const inSpan = (span: { first: number; last: number; codaFirst?: number; coda?: number } | null, i: number) => !span || (i >= span.first && i <= span.last) || (span.coda !== undefined && i >= span.codaFirst! && i <= span.coda);

const FILLER = /^(?:(?:um+|uh+|er+|hm+|oh|so|and|like|okay|ok|all right|alright|well|yeah|i mean|you know)\b[\s,.…-]*)+$/i;

/** Asking for the next item, or a sentence that was never finished. */
const NOT_A_LINE = /\b(?:next one|next item|keep going|move on|let'?s go on)\b|(?:\.\.\.|…|-)$/i;

const seconds = (unit: Unit) => unit.endSec - unit.startSec + 0.3;

export interface WholeGamePlan {
  /** The sentences kept, by number, in order. */
  kept: number[];
  /** Per item, what was kept of it. */
  items: { name: string; kept: number[]; sec: number }[];
  ending: number[];
  sec: number;
  /** The lines left out as talk about the set or the call (planFullGame): a whole game cut as one stretch leaves them out too. */
  callTalk?: number[];
  /** The exchanges between items left out to fit the length, each whole (see asidesOf). */
  dropped?: number[][];
}

/**
 * Choose the sentences of the whole-game cut.
 *
 * `colour` is, per item number, the lines a reader thought worth keeping beyond the moves, best first;
 * `colour[0]` is for the end of the game. Without it the first thing each player says once an item has
 * gone is used: that is where "Damn it." and "That's a steal." are.
 */
export function planWholeGame(units: Unit[], events: SessionEvent[], colour: Record<number, number[]> = {}, targetSec = TARGET_SEC): WholeGamePlan | null {
  const game = gameItems(events);
  if (!game || game.items.length < 3) return null;
  // (Nothing before the reader's first line or after the game's last beat: see shortSpan.)
  const span = shortSpan(units, events);
  const inside = (from: number, to: number) => units.map((unit, i) => ({ unit, i })).filter(({ unit, i }) => unit.startSec >= from && unit.startSec < to && inSpan(span, i));
  const usable = ({ unit }: { unit: Unit }) => !FILLER.test(unit.text.trim()) && !NOT_A_LINE.test(unit.text.trim()) && unit.text.trim().split(/\s+/).length >= 2 && seconds(unit) <= LONG_LINE_SEC;

  // The end first: what it takes comes out of what the items share.
  const ending: number[] = [];
  // (A ranking never says it is finished: its last item placed is its end. 13dad1's tight cut had no
  // ending at all, so it stopped on "Nah, I think I have a better list than you." with the whole game's
  // "Good game, my list is still right!" left out, 2026-12-05 review.)
  const over = overAt(game);
  if (over !== null) {
    // Once the bidding is over the reader goes on alone: in a build-off each leftover by name and then
    // its closing line, in a mystery draft the leftovers, the category and both lineups read back.
    // Each of its lines keeps the first thing said to it. 11 of 80 reference auctions end on the
    // reaction to the last thing handed out, and a muted draft ends on its read-back (2026-11-25).
    const reads = inside(game.items.at(-1)!.settledSec + 0.5, Infinity).filter(({ unit }) => unit.speaker === 'producer');
    reads.forEach(({ unit, i }, n) => {
      ending.push(i);
      // (What answers the last of them is the closing lines, below.)
      if (n === reads.length - 1) return;
      const answer = inside(unit.startSec, Math.min(reads[n + 1]!.unit.startSec, unit.endSec + REACTION_WITHIN_SEC)).find((each) => each.unit.speaker !== 'producer' && usable(each));
      if (answer) ending.push(answer.i);
    });
    const closing = reads.at(-1);
    const after = inside(closing ? closing.unit.startSec : over - 1, Infinity).filter((each) => !ending.includes(each.i));
    const picked = (colour[0] ?? []).filter((i) => after.some((each) => each.i === i));
    // With no reader's choice, the ending is the closing exchange the whole game ends on (see shortSpan and
    // reactionExchange), whole: a line each by the clock ended 41a022's cut on Gremlin repeating the
    // reader's "who built it better?", with Joel's answer and Gremlin's reply to it left out. It is never
    // cut to fit the length (WHOLE_GAME_RULES 3).
    const exchange = !picked.length && span ? after.filter(({ unit, i }) => (i <= span.last || (span.coda !== undefined && i >= span.codaFirst! && i <= span.coda)) && (unit.speaker === 'producer' || (!FILLER.test(unit.text.trim()) && !NOT_A_LINE.test(unit.text.trim()) && !OFF_GAME.test(unit.text) && !CALL_TALK.test(unit.text)))).map(({ i }) => i) : [];
    if (exchange.length) ending.push(...exchange);
    else {
      const lines = picked.length ? picked : (['cohost', 'creator'] as const).map((who) => after.find((each) => each.unit.speaker === who && usable(each))?.i).filter((i): i is number => i !== undefined);
      let room = ENDING_SEC - (closing ? seconds(closing.unit) : 0);
      for (const i of lines.slice(0, 2)) {
        if (seconds(units[i]!) > room) continue;
        ending.push(i);
        room -= seconds(units[i]!);
      }
    }
  }
  const endingSec = ending.reduce((sum, i) => sum + seconds(units[i]!), 0);
  const each = Math.min(ITEM_CEILING_SEC, Math.max(ITEM_FLOOR_SEC, (targetSec - endingSec) / game.items.length));

  const plan: WholeGamePlan = { kept: [], items: [], ending: ending.sort((a, b) => a - b), sec: endingSec };
  // What one item does not use, the next may: a walkover leaves room for a fight.
  let spare = 0;
  for (const item of game.items) {
    const all = inside(item.startSec - 1.5, item.endSec - 0.5).filter(({ i }) => !ending.includes(i));
    const reader = all.find(({ unit }) => unit.speaker === 'producer' && unit.startSec < item.startSec + 4);
    const moves = all.filter(({ unit }) => isMove(unit) && unit.startSec < item.settledSec + 1.5 && unit.startSec > item.startSec);
    // A rank that was sealed is said once the other one is in, so after the game has settled the item:
    // without it the Short showed one player ranking and the other answering nothing.
    for (const who of ['cohost', 'creator'] as const) {
      if (moves.some(({ unit }) => unit.speaker === who)) continue;
      const late = all.find(({ unit }) => unit.speaker === who && isMove(unit) && !unit.text.trim().endsWith('?') && unit.startSec >= item.settledSec && unit.startSec < item.settledSec + LATE_MOVE_SEC);
      if (late) moves.push(late);
    }
    moves.sort((a, b) => a.i - b.i);
    const kept = new Set<number>();
    let room = each + spare;
    const take = (i: number | undefined, must = false) => {
      if (i === undefined || kept.has(i)) return;
      const cost = seconds(units[i]!);
      if (!must && cost > room) return;
      kept.add(i);
      room -= cost;
    };
    // What the item cannot be followed without: what it is, and how it ended.
    take(reader?.i, true);
    take(moves.at(-1)?.i, true);
    // And the other player's last move: their rank, or the bid that was given up to.
    take([...moves].reverse().find(({ unit }) => unit.speaker !== moves.at(-1)!.unit.speaker)?.i, true);
    // Then the bid it ended on being answered, the one that opened it, and the rest from the end back.
    take(moves.at(-2)?.i);
    take(moves[0]?.i);
    // One line from whoever feels it, before more bidding: that line is the Short.
    const after = all.filter((entry) => entry.unit.startSec >= item.settledSec - 0.5 && entry.unit.startSec < item.settledSec + REACTION_WITHIN_SEC && !isMove(entry.unit) && !kept.has(entry.i) && entry.unit.speaker !== 'producer' && usable(entry));
    // (A reader's choice is still held to what a line is: it chose "All right, let's have the next one.")
    const chosen = (colour[item.number] ?? []).filter((i) => all.some((entry) => entry.i === i && entry.unit.speaker !== 'producer' && !FILLER.test(entry.unit.text.trim()) && !NOT_A_LINE.test(entry.unit.text.trim())));
    const reactions = chosen.length ? chosen : (['cohost', 'creator'] as const).map((who) => after.find((entry) => entry.unit.speaker === who)?.i).filter((i): i is number => i !== undefined).sort((a, b) => a - b);
    take(reactions[0]);
    // The item's result is in the cut: when nothing kept is near the moment it goes, the first thing said
    // once it has gone is kept, so the result rings and the board's change is seen. b6e509's lasagne was
    // given up at 102.5 s ("Take it for five.") and logged sold at 142.05 s; the reader's lines for it were
    // both from before 115 s, and the tight cut (5 Dec, arm C) jumped from there to the next item with the
    // sale never rung. (Without a reader's choice the first line once it goes is the reaction anyway.)
    if (item.settled && !Number.isNaN(item.settledSec) && ![...kept].some((i) => units[i]!.endSec >= item.settledSec - RESULT_ROUND_REACH_SEC && units[i]!.startSec < item.settledSec + REACTION_WITHIN_SEC)) take(after[0]?.i, true);
    for (const move of moves.slice(1, -2).reverse()) take(move.i);
    take(reactions[1]);
    spare = Math.max(0, Math.min(room, ITEM_CEILING_SEC - each));
    const list = [...kept].sort((a, b) => a - b);
    const sec = list.reduce((sum, i) => sum + seconds(units[i]!), 0);
    plan.items.push({ name: item.name, kept: list, sec });
    plan.kept.push(...list);
    plan.sec += sec;
  }
  plan.kept = [...new Set([...plan.kept, ...ending])].sort((a, b) => a - b);
  return plan;
}

/** How long a whole game holds its final board once the last word is said. */
export const FINAL_BOARD_HOLD_SEC = 1.5;

/**
 * The stretch a whole game's final board is held over: the first FINAL_BOARD_HOLD_SEC after `fromSec`
 * with nobody in it, the room as recorded there. It is given to the edit as a last beat with nobody in
 * it, which the edit holds rather than cuts by speech. Null when there is none before the recording ends.
 */
export async function finalHold(projectDir: string, timeline: Timeline, events: SessionEvent[], units: Unit[], fromSec: number): Promise<Cut | null> {
  let speech: { startSec: number; endSec: number }[] = [];
  try {
    const { spoke, readerSpans } = await speechIn(projectDir, timeline, events);
    speech = [...spoke.creator, ...spoke.cohost, ...readerSpans];
  } catch {
    // (Without the tracks, the words are all there is to go by.)
  }
  const words = units.flatMap((unit) => unit.words ?? [{ startSec: unit.startSec, endSec: unit.endSec }]);
  return holdAfter(fromSec, timeline.durationSec, speech, words);
}

/** The first FINAL_BOARD_HOLD_SEC from `fromSec` on with no speech and no word in it, or null. */
export function holdAfter(fromSec: number, durationSec: number, speech: { startSec: number; endSec: number }[], words: { startSec: number; endSec: number }[]): Cut | null {
  const busy = [...speech, ...words].map((span) => ({ startSec: span.startSec - 0.1, endSec: span.endSec + 0.1 })).sort((a, b) => a.startSec - b.startSec);
  let edge = fromSec;
  for (const span of busy) {
    if (span.endSec <= edge) continue;
    if (span.startSec - edge >= FINAL_BOARD_HOLD_SEC) break;
    edge = Math.max(edge, span.endSec);
  }
  return edge + FINAL_BOARD_HOLD_SEC <= durationSec ? { startSec: edge, endSec: edge + FINAL_BOARD_HOLD_SEC } : null;
}

/** A Short can run to three minutes. This is as long as the whole game is let run, with a little in hand. */
const FULL_LIMIT_SEC = 172;

/**
 * The whole game with its talk left in.
 *
 * The tight cut above was made to the other channel's pace, about ten seconds an item, and on a game
 * where the two of them argue it kept the skeleton and threw the argument away: the creator's own
 * one-word bids went as filler, a long line was a "speech", and a reply was kept without the line it
 * answered. What is worth watching here is the back and forth. So everything said is kept, in order,
 * and only talk about the set or the call goes (setOrCallTalk), with silence (which the edit takes out
 * anyway). Since 2026-12-07 a "Yeah." or a "next one" stays too: it belongs to the exchange (Joel: "a lot
 * of words are cut out").
 *
 * Over `limitSec` of speech, whole exchanges said between one item's reaction and the next item's read
 * go, longest first (see asidesOf): never a line out of an exchange, never a move, a read, an item's
 * reaction, the setup or the ending. The whole game as a Short is fitted by how it plays, not by this
 * count (see wholeGameMoment); the count is for a measure without the tracks.
 */
export function planFullGame(units: Unit[], events: SessionEvent[], limitSec = FULL_LIMIT_SEC): WholeGamePlan | null {
  const game = gameItems(events);
  if (!game || game.items.length < 3) return null;
  // (From the reader's first line to the game's last beat: see shortSpan.)
  const span = shortSpan(units, events);
  // (Nor talk about the call itself said during the game: f9340e's read-back kept "Wa alaikum assalam,
  // how's it going man?" and "Huh, I lost you there, oh no." over the final board.)
  const callTalk = setOrCallTalk(units).filter((i) => inSpan(span, i));
  const off = new Set(callTalk);
  let kept = units.map((_, i) => i).filter((i) => inSpan(span, i) && !off.has(i));
  const total = () => kept.reduce((sum, i) => sum + seconds(units[i]!), 0);
  const dropped: number[][] = [];
  for (const aside of asidesOf(units, events, span).filter((each) => each.droppable).sort((x, y) => y.endSec - y.startSec - (x.endSec - x.startSec))) {
    if (total() <= limitSec) break;
    kept = kept.filter((i) => !aside.lines.includes(i));
    dropped.push(aside.lines);
  }
  if (kept.length < 6) return null;
  const items = game.items.map((item) => {
    const mine = kept.filter((i) => units[i]!.startSec >= item.startSec - 1.5 && units[i]!.startSec < item.endSec - 0.5);
    return { name: item.name, kept: mine, sec: mine.reduce((sum, i) => sum + seconds(units[i]!), 0) };
  });
  return { kept, items, ending: overAt(game) === null ? [] : kept.filter((i) => units[i]!.startSec >= overAt(game)! - 1), sec: total(), callTalk, ...(dropped.length ? { dropped } : {}) };
}

/**
 * A game (or part) gives up talk between items for length only while that is at most this share of its
 * words: a game that would lose more is cut into parts of whole items instead, so a viewer of each part
 * hears all but a tenth of what was said in it (2026-12-07: 731f3d lost 18% of its words to asides,
 * fc1d12's round 3 26%).
 */
const ASIDE_WORDS_SHARE = 0.1;
const wordsOf = (units: Unit[], lines: number[]) => lines.reduce((sum, i) => sum + words(units[i]!), 0);

/** Inside a stretch between items, a pause this long ends one exchange and starts the next. */
const EXCHANGE_PAUSE_SEC = 1.5;
/** The talk between items stops this long before the next item is read. */
const BEFORE_READ_SEC = 1;

/**
 * The talk said between one item's reaction and the next item's read, as exchanges: runs of lines with no
 * pause of EXCHANGE_PAUSE_SEC inside them (2026-12-07). They are the only talk a viewer does not need to
 * follow the next item, so a game over three minutes gives them up first, each whole, before it is cut
 * into parts. One with a move or a reader's line in it, or one another line is said across, is not
 * droppable. Item k's stretch runs from the end of its reaction exchange (and no earlier than
 * REACTION_WITHIN_SEC after it settles) to BEFORE_READ_SEC before item k+1's read; the last item has none,
 * its talk is the ending.
 */
export interface Aside {
  /** The item (from 0) it follows. */
  item: number;
  lines: number[];
  startSec: number;
  endSec: number;
  droppable: boolean;
}

/**
 * A move said between items: a bid, a pass or a rank, said short ("Six.", "Deal.", "Pass.", "Seven bucks.").
 * A longer line with a number in it there is talk about the game, not a move in it ("You have one vending
 * machine that's gonna last you at most six months", 41a022), and asking for the next one is not a move
 * at all: isMove alone took every aside of 41a022 and b5596f for one (2026-12-07 measure).
 */
const bidLike = (unit: Unit) => isMove(unit) && words(unit) <= 4 && !ASKS_NEXT.test(unit.text);

/** The reader's line naming an item, or -1 (see shortSpan). */
function readOf(units: Unit[], item: ItemSpan): number {
  return units.findIndex((unit) => unit.speaker === 'producer' && unit.startSec >= item.startSec - 2 && unit.startSec < item.startSec + 4);
}

export function asidesOf(units: Unit[], events: SessionEvent[], span: ReturnType<typeof shortSpan> = shortSpan(units, events)): Aside[] {
  const game = gameItems(events);
  if (!game) return [];
  const off = new Set(setOrCallTalk(units));
  const out: Aside[] = [];
  game.items.forEach((item, k) => {
    const next = game.items[k + 1];
    if (!next) return;
    const read = readOf(units, next);
    const to = (read >= 0 ? units[read]!.startSec : next.startSec + 0.5) - BEFORE_READ_SEC;
    const reaction = reactionExchange(units, item.settledSec);
    const from = Math.max(item.settledSec + REACTION_WITHIN_SEC, reaction >= 0 ? units[reaction]!.endSec : item.settledSec);
    const lines = units.map((_, i) => i).filter((i) => inSpan(span, i) && !off.has(i) && units[i]!.startSec >= from && units[i]!.startSec < to);
    let run: number[] = [];
    // (Talk that runs straight on from the reaction, with no pause of EXCHANGE_PAUSE_SEC, is still the
    // reaction: 41a022's "I can't hunt for dinner with a can opener. But I'd still take the food..." is one
    // reply, and leaving out its second half left the first as a fragment.)
    let edge = Math.max(-Infinity, ...units.filter((unit, i) => !off.has(i) && unit.startSec < from).map((unit) => unit.endSec));
    let attached = true;
    const close = () => {
      if (!run.length) return;
      const startSec = units[run[0]!]!.startSec;
      const endSec = Math.max(...run.map((i) => units[i]!.endSec));
      const across = units.some((unit, j) => !run.includes(j) && !off.has(j) && unit.startSec < endSec && unit.endSec > startSec);
      const droppable = !attached && endSec <= to + BEFORE_READ_SEC && !across && run.every((i) => units[i]!.speaker !== 'producer' && !bidLike(units[i]!));
      out.push({ item: k, lines: run, startSec, endSec, droppable });
      run = [];
      attached = false;
    };
    for (const i of lines) {
      if (units[i]!.startSec - edge >= EXCHANGE_PAUSE_SEC) {
        if (run.length) close();
        attached = false;
      }
      run.push(i);
      edge = Math.max(edge, units[i]!.endSec);
    }
    close();
  });
  return out;
}

/** What the reader of a whole game is asked (exported for the test that holds what it may say about the two of them). */
export const WHOLE_GAME_ASK = `You are cutting a whole party game between a creator and their AI cohost down to one fast Short of about eighty seconds: every item, about ten seconds each. The bids, passes and ranks are kept by rule already. Your job is the one or two OTHER lines per item that make it worth watching.

The best are, in this order: how a player feels the moment an item goes ("Damn it." "I wanted that." "Let's go."); a grudging word for the other one's good move; a short, funny reason for wanting the thing or a quick line about the thing itself; a short jab that lands. Short beats long: four to eight words. Never a speech, never a line that needs an earlier line to make sense, never a line that only repeats a bid.

For each item you are given its numbered lines. Choose at most two for each, best first, and at most two for THE END (a line each from the two players that closes the game: the boast, the sore loser, the last word). Choose none for an item where nothing is worth it.

Also write the title and the stake for the opening card.

Reply with JSON only:
{"title":"under 60 characters: a QUESTION a stranger would want to answer, about the most arguable pick in the game (\"Does Lord Farquaad solo???\" \"Is pickleball the greatest sport of all time???\"). Not a description of the game","stake":"two to four words for the opening card, about what is at stake between the two of them; if a true line about the two of them is given below you may use it exactly, and never say a score, a win, a lead or a streak that line does not","items":{"1":[line numbers],"2":[...]},"end":[line numbers]}`;

/**
 * What the reader chose for a session, asked once: the whole game and the complete challenge beside it
 * share it (2026-12-05 review: the tight cut asked again, a second paid call whose title and ending could
 * differ from the whole game's).
 */
const chosenFor = new Map<string, ReturnType<typeof askColour>>();
function chooseColour(units: Unit[], events: SessionEvent[], names: { creator: string; cohost: string }, projectDir = '', pair: PairWords = {}): ReturnType<typeof askColour> {
  if (!getLlm() || !projectDir) return askColour(units, events, names, pair);
  const key = JSON.stringify([projectDir, names, units.length, units.at(-1)?.endSec ?? 0, events.length, pair.line ?? '']);
  if (!chosenFor.has(key)) chosenFor.set(key, askColour(units, events, names, pair));
  return chosenFor.get(key)!;
}

/**
 * The record between the two, for the opening card's stake: one true line from it (publish/pair-words.ts
 * cardStake, '' for none) and the facts a reader's stake is checked against.
 */
export interface PairWords {
  line?: string;
  facts?: PairFacts | null;
}

/** Ask a reader which lines, beyond the moves, each item should keep. Null when there is no model or no usable answer. */
async function askColour(units: Unit[], events: SessionEvent[], names: { creator: string; cohost: string }, pair: PairWords = {}): Promise<{ colour: Record<number, number[]>; title?: string; stake?: string } | null> {
  const llm = getLlm();
  const game = gameItems(events);
  if (!llm || !game) return null;
  const who = (unit: Unit) => (unit.speaker === 'cohost' ? names.cohost : unit.speaker === 'producer' ? 'Reader' : names.creator).toUpperCase();
  const line = (unit: Unit, i: number) => `[${i}] ${who(unit)}: ${unit.text}  (${seconds(unit).toFixed(1)}s)`;
  const blocks = game.items.map((item) => {
    const lines = units.map((unit, i) => ({ unit, i })).filter(({ unit }) => unit.startSec >= item.startSec - 1.5 && unit.startSec < item.endSec - 0.5);
    return `ITEM ${item.number}: ${item.name}\n${lines.map(({ unit, i }) => line(unit, i)).join('\n')}`;
  });
  const over = overAt(game);
  const end = over === null ? [] : units.map((unit, i) => ({ unit, i })).filter(({ unit }) => unit.startSec >= over - 1);
  const reply = await llm
    .complete(MODEL, [
      { role: 'system', content: WHOLE_GAME_ASK },
      { role: 'user', content: `${names.creator} is the creator and ${names.cohost} is the AI cohost.${pair.line ? `\nTrue between them: ${pair.line}` : ''}\n\n${blocks.join('\n\n')}\n\nTHE END\n${end.map(({ unit, i }) => line(unit, i)).join('\n') || '(the recording stops with the last item)'}` },
    ])
    .catch(() => null);
  const json = reply?.text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as { title?: string; stake?: string; items?: Record<string, number[]>; end?: number[] };
    const whole = (list: unknown) => (Array.isArray(list) ? list.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < units.length) : []);
    const colour: Record<number, number[]> = { 0: whole(parsed.end) };
    for (const [number, list] of Object.entries(parsed.items ?? {})) colour[Number(number)] = whole(list);
    // (A stake that says something about the two of them the record does not hold gives way to the record's own line.)
    const stake = stakeFrom(parsed.stake, pair.line ?? '', pair.facts);
    return { colour, title: parsed.title, ...(stake ? { stake } : {}) };
  } catch {
    return null;
  }
}

/** The name of the game and what is at stake, as the cohost says it over the first card (see deal() in who-am-i-turns.ts). */
const TITLE_LINE = /^guess your\b|fewest questions wins|last one to get it loses/i;
/** Sentences this close together are one breath: one line of the cohost's, said in pieces. */
const ONE_BREATH_SEC = 1;
/**
 * A card's Short shorter than this is no Short. (2026-11-25: it was 12 s when a card ran from two
 * seconds before it went on to nine after its solve. The stretch starts and ends tighter now, and a
 * card solved on the first question, the best a "fewest questions wins" game makes, runs about 8 to 11.)
 */
const CARD_SHORTEST_SEC = 8;

/**
 * The title line the first card's Short starts on, or none. It is said in the cohost's first breath
 * once the card is on (just before it, in older sessions). None when his first question came before it:
 * on Gemini Live the reply is held under his voice and a chain voice waits for his, so the title can
 * land after he has asked, and the Short starting on it cut his question and kept the answer to it. A
 * later line that says the rule again is a taunt and not the title (2026-11-25).
 */
function titleLine(units: Unit[], dealtSec: number): Unit | undefined {
  const isTitle = (unit: Unit) => unit.speaker !== 'creator' && TITLE_LINE.test(unit.text.trim());
  const early = units.find((unit) => isTitle(unit) && unit.startSec >= dealtSec - 4 && unit.startSec < dealtSec - 0.5);
  if (early) return early;
  let before: Unit | undefined;
  for (const unit of units) {
    if (unit.startSec < dealtSec - 0.5) continue;
    if (unit.speaker === 'creator' || unit.startSec >= dealtSec + 12 || (before && unit.startSec - before.endSec > ONE_BREATH_SEC)) return undefined;
    if (isTitle(unit)) return unit;
    before = unit;
  }
  return undefined;
}

/** How long after a card is over its name may still be said as the reveal. */
const REVEAL_WITHIN_SEC = 12;
const SMALL_WORDS = new Set(['the', 'and', 'man', 'mrs', 'miss', 'mr', 'of', 'a', 'an']);

/**
 * When the card was revealed: the end of the first line from a little before `overSec` that names it,
 * when that line ends after the game marked the card over (a give-up, then "You were Iron Man."), or
 * `overSec`. A card guessed right is named in the guess, before the game marks it solved.
 */
export function revealedAt(units: Unit[], card: string, overSec: number, untilSec = Infinity): number {
  const names = card
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !SMALL_WORDS.has(word));
  const full = card.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!full) return overSec;
  const namesIt = (unit: Unit) => {
    const said = ` ${unit.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
    return said.includes(` ${full} `) || names.some((word) => said.includes(` ${word} `));
  };
  const line = units.find((unit) => unit.endSec > overSec - 3 && unit.startSec < Math.min(untilSec, overSec + REVEAL_WITHIN_SEC) && namesIt(unit));
  return line && line.endSec > overSec ? line.endSec : overSec;
}

/** One card of Who Am I played a turn at a time, as a Short: whose card, which, and the stretch of the session it runs over. */
export interface CardShort {
  guesser: 'creator' | 'cohost';
  card: string;
  startSec: number;
  endSec: number;
  units: number[];
}

/**
 * Where each card's Short of Who Am I starts and ends, by the game's own record (rank 48, 2026-11-25).
 * The first card's starts on the title line ("Guess your Marvel character. Fewest questions wins."), the
 * first words of ten of the eleven card-on-the-head Shorts measured, unless he asked first (see
 * titleLine); a later card's, and a first card with no title to start on, where it goes on,
 * since nothing is read out between cards. Each ends within CARD_ENDS_WITHIN_SEC of its reveal as it
 * will play (those Shorts end 3 to 6 s after the last solve), and never runs into the next card. The
 * edit takes out every pause over about a second (see cutsFromSpeech), which is the rest of what those
 * Shorts do: no gap over a second, and a move every three or four.
 */
export function cardShorts(units: Unit[], events: SessionEvent[], durationSec: number): CardShort[] {
  type Who = SessionEvent & { guesser?: 'creator' | 'cohost' | null; round?: number };
  const game = (events as Who[]).filter((event) => event.type === 'game' && event.format === 'who-am-i' && event.guesser);
  const out: CardShort[] = [];
  let open: { guesser: 'creator' | 'cohost'; card: string; from: number } | null = null;
  let titled = false;
  const close = (until: number) => {
    if (!open) return;
    const startSec = Math.max(0, open.from);
    const endSec = Math.min(durationSec, until);
    const inside = units.map((unit, i) => ({ unit, i })).filter(({ unit }) => unit.startSec >= startSec && unit.startSec < endSec).map(({ i }) => i);
    if (inside.length >= 4 && endSec - startSec >= CARD_SHORTEST_SEC) out.push({ guesser: open.guesser, card: open.card, startSec, endSec, units: inside });
    open = null;
  };
  for (const [i, event] of game.entries()) {
    const held = (event.cards as Record<string, unknown> | null | undefined)?.[event.guesser!];
    const card = typeof held === 'string' ? held : ((held as { name?: string } | null | undefined)?.name ?? '');
    if (event.phase === 'asking' && card && (!open || open.card !== card || open.guesser !== event.guesser)) {
      close(event.t - 0.5);
      // (The title is asked for with the first card, so it is said just after the card goes on.)
      const title = titled ? undefined : titleLine(units, event.t);
      titled = true;
      open = { guesser: event.guesser!, card, from: title ? title.startSec - 0.3 : event.t - 0.5 };
    } else if (open && (event.phase === 'solved' || event.phase === 'finished')) {
      // How it ended and what is said straight after, but never into the next card.
      const next = game.slice(i + 1).find((later) => later.phase === 'asking');
      // Counted from the reveal: a card given up on is named after the game has finished it ("Iron Man,
      // you were Iron Man."), and the reaction is to that line, not to the give-up (0130bf, 2026-12-05).
      const from = revealedAt(units, open.card, event.t, next ? next.t - 0.5 : Infinity);
      const said = lastWithin(units, from, CARD_ENDS_WITHIN_SEC);
      const ends = said >= 0 ? Math.max(from + 0.5, units[said]!.endSec + 0.3) : from + 1;
      close(Math.min(ends, next ? next.t - 0.5 : Infinity));
    }
  }
  close(durationSec);
  return out;
}

/**
 * Who Am I played a turn at a time: each card is a Short of its own, whole. The creator guessing theirs,
 * then the cohost guessing its own: from the card going on someone's head to how it ended and the first
 * thing said about that (see cardShorts).
 *
 * Each card's id is the same on every run (`who-1-creator`): whether a run builds it again in place or
 * beside a posted one as `-r<k>` is the stages' call (see produce.ts), never a new `-again` copy.
 */
export async function turnMoments(projectDir: string, timeline: Timeline, names: { creator: string; cohost: string }, notes: string[] = []): Promise<Moment[]> {
  const { units, events } = await sessionUnits(projectDir, timeline);
  const out: Moment[] = [];
  const cards = cardShorts(units, events, timeline.durationSec);
  const rounds = roundShorts(units, events, timeline.durationSec);
  if (!cards.length && !rounds.length) return out;
  const played = (await playedBy(projectDir, timeline, events)) ?? playedFromLines(units);
  for (const card of cards) {
    const who = card.guesser === 'creator' ? names.creator : names.cohost;
    const id = `who-${out.length + 1}-${card.guesser}`;
    const playedSec = played([{ startSec: card.startSec, endSec: card.endSec }]);
    out.push({ id, title: `Can ${who} guess ${card.card}?`.slice(0, 80), stake: card.guesser === 'creator' ? 'Human guessing' : 'AI guessing', why: `${who}'s card, whole: ${Math.round(card.endSec - card.startSec)} seconds.`, whole: true, strategy: challengeStrategy(playedSec, true), complete: true, playedSec: Math.round(playedSec * 10) / 10, units: card.units, beats: [{ startSec: card.startSec, endSec: card.endSec }] });
  }
  for (const round of rounds) {
    const beats = [{ startSec: round.startSec, endSec: round.endSec }];
    const playedSec = played(beats);
    const title = round.creatorCard !== undefined
      ? `Can ${names.creator} guess ${round.creatorCard} before ${names.cohost} guesses ${round.cohostCard}?`
      : `Can ${round.guesser === 'cohost' ? names.cohost : names.creator} name the ${round.list}?`;
    if (playedSec <= PLAYED_LIMIT_SEC) {
      out.push({ id: round.id, title: title.slice(0, 80), stake: 'Human vs AI', why: `${round.label}, whole, from its start to its result: ${Math.round(playedSec)} seconds as it plays.`, whole: true, strategy: challengeStrategy(playedSec, true), complete: true, playedSec: Math.round(playedSec * 10) / 10, units: round.units, beats });
      continue;
    }
    // A round longer than a Short gives up the talk between its questions first, then is cut into parts of
    // whole questions, as a game is cut into parts of whole items (2026-12-07: fc1d12's round 3 had no
    // Short at all, at 262 s).
    const parts = fitRound(units, round, played, timeline.durationSec);
    if (!parts) {
      notes.push(`${round.label} plays ${Math.round(playedSec)} s from its start to its result, longer than a Short, and a single question of it is longer still, so it has no Short made by rule`);
      continue;
    }
    for (const [k, part] of parts.entries()) {
      const suffix = parts.length > 1 ? ` (part ${k + 1} of ${parts.length})` : '';
      const asides = part.dropped.length ? ` ${part.dropped.length} exchange${part.dropped.length === 1 ? '' : 's'} of talk between questions left out to fit.` : '';
      out.push({
        id: parts.length > 1 ? `${round.id}-p${k + 1}` : round.id,
        title: `${title.slice(0, 80 - suffix.length)}${suffix}`,
        stake: 'Human vs AI',
        why: `${round.label}${parts.length > 1 ? `, part ${k + 1} of ${parts.length}, whole questions` : ', whole, from its start to its result'}: ${Math.round(part.playedSec)} seconds as it plays.${asides}`,
        whole: true,
        strategy: challengeStrategy(part.playedSec, true),
        complete: true,
        ...(parts.length > 1 ? { part: k + 1, parts: parts.length } : {}),
        playedSec: Math.round(part.playedSec * 10) / 10,
        units: part.kept,
        beats: part.beats,
      });
    }
  }
  return out;
}

/** A question in a round is a turn when the other one answers it within this long. */
const ROUND_ANSWER_WITHIN_SEC = 4;

/**
 * A round over the limit fitted as a game is (see fitGame), with its questions for items: a question
 * (or, in a list, a guess) is "read" when it is asked, its answer and what is said straight on is its
 * reaction, and the talk after that until the next question is the talk between items. The round's
 * opening and its last answer and reaction are kept as they are.
 */
export function fitRound(units: Unit[], round: RoundShort, played: PlayedSeconds, durationSec: number, capSec = PLAYED_LIMIT_SEC): PartFit[] | null {
  const off = new Set(setOrCallTalk(units));
  const lines = round.units.filter((i) => !off.has(i));
  if (!lines.length) return null;
  // Its items: each question asked and answered (a list's guesses: each line of the guesser's). A question
  // nobody answers is talk, not a turn of the round: a part never opens on "How can the AI repeat itself
  // over and over again?" (2026-12-07 review).
  const answeredBy = (i: number) => lines.some((j) => j > i && units[j]!.speaker !== units[i]!.speaker && units[j]!.speaker !== 'producer' && units[j]!.startSec >= units[i]!.startSec && units[j]!.startSec - units[i]!.endSec <= ROUND_ANSWER_WITHIN_SEC);
  const items = lines.filter((i, n) => n > 0 && units[i]!.speaker !== 'producer' && (round.list !== undefined ? units[i]!.speaker === (round.guesser ?? 'creator') : asks(units[i]!) && answeredBy(i)));
  if (!items.length) return null;
  const starts = [lines[0]!, ...items.slice(1)];
  const count = starts.length;
  const lastOf = (k: number) => (k === count - 1 ? lines.at(-1)! : Math.max(starts[k]!, ...lines.filter((i) => i < starts[k + 1]!)));
  // The talk between one question's answer and the next question.
  const asides: Aside[] = [];
  for (let k = 0; k < count - 1; k++) {
    const q = k === 0 ? items[0]! : starts[k]!;
    const next = starts[k + 1]!;
    let answer = lines.find((i) => i > q && i < next && units[i]!.speaker !== units[q]!.speaker && units[i]!.speaker !== 'producer');
    if (answer !== undefined) {
      // (With the rest of the answer's breath.)
      for (const i of lines.filter((j) => j > answer! && j < next)) {
        if (units[i]!.speaker !== units[answer]!.speaker || units[i]!.startSec - units[answer]!.endSec > REPLY_GAP_SEC) break;
        answer = i;
      }
    }
    const from = answer !== undefined ? units[answer]!.endSec : units[q]!.endSec;
    const to = units[next]!.startSec - BEFORE_READ_SEC;
    for (const run of exchangesIn(units, lines.filter((i) => units[i]!.startSec >= from && units[i]!.startSec < to && i > (answer ?? q)))) {
      const startSec = units[run[0]!]!.startSec;
      const endSec = Math.max(...run.map((i) => units[i]!.endSec));
      // (Talk straight on from the answer, with no pause between, is still the answer's.)
      const attached = startSec - from < EXCHANGE_PAUSE_SEC;
      asides.push({ item: k, lines: run, startSec, endSec, droppable: !attached && endSec <= to + BEFORE_READ_SEC && run.every((i) => units[i]!.speaker !== 'producer' && !asks(units[i]!)) });
    }
  }
  const make = (k0: number, k1: number, dropped: number[][]) => {
    const gone = new Set([...off, ...dropped.flat()]);
    const a = starts[k0]!;
    const b = lastOf(k1);
    const kept = round.units.filter((i) => i >= a && i <= b && !gone.has(i));
    const opens = k0 === 0 ? round.startSec : opensAt(units, a);
    const closes = k1 === count - 1 ? round.endSec : closesAt(units, b, durationSec);
    return { beats: withoutLines(units, { startSec: opens, endSec: closes }, [...gone].filter((i) => i >= a && i <= b)), kept };
  };
  const memo = new Map<string, PartFit>();
  const fit = (k0: number, k1: number): PartFit => {
    const key = `${k0}-${k1}`;
    if (memo.has(key)) return memo.get(key)!;
    const budget = wordsOf(units, make(k0, k1, []).kept) * ASIDE_WORDS_SHARE;
    const fitted = dropToFit(asides.filter((each) => each.droppable && each.item >= k0 && each.item < k1), units, (dropped) => make(k0, k1, dropped), played, capSec, budget);
    const { got, playedSec } = fitted;
    const part = { from: k0, to: k1, beats: got.beats, kept: got.kept, dropped: fitted.dropped.map((aside) => aside.lines), playedSec, fits: playedSec <= capSec };
    memo.set(key, part);
    return part;
  };
  const one = fit(0, count - 1);
  if (one.fits) return [one];
  return count > 1 ? chooseParts(count, fit) : null;
}

/** How much further a round's Short may run to finish the reaction being said where it would stop. */
const ROUND_REACTION_MORE_SEC = 12;
/** Asking for the next round: the game moving on, never the round's last word. */
const ASKS_NEXT = /\b(?:next (?:one|item|card|cards|round|question)|(?:deal|give me) (?:the |a |some )?(?:new |next )?cards?|keep going|move on|let'?s go on)\b/i;
/** "All right, man." said into asking for the next round. */
const LEAD_IN = /^(?:all right|alright|okay|ok|yeah|fine|cool)\b/i;
/** A line said straight on into the next, by the same one: one breath (see settleLast). */
const SAME_BREATH_SEC = 0.5;

/**
 * Where a round's Short ends, from the end `ends` its reaction gives it (2026-12-05 review: the round
 * Shorts ended on a question answered straight after, f77276's "how can Thanos fly?" with "He has the
 * Gauntlet. He doesn't need wings." left out, and on asking for the next round, e1f767's "All right,
 * man. Next one."). A question the Short ends on, or one said in the same breath straight after, is
 * kept with its answer (see answered) when that is said before the next round; asking for the next
 * round, with the "All right" said into it, is left out. Never before the result `from`, never into
 * `limit` (the next round).
 */
export function closeRound(units: Unit[], from: number, ends: number, limit: number): number {
  let last = -1;
  units.forEach((unit, i) => {
    if (unit.startSec < ends - 0.05) last = i;
  });
  if (last < 0) return ends;
  const was = last;
  const fits = (i: number) => units[i]!.endSec + 0.3 <= limit;
  // A question said straight on from the last line, by the same one, goes with it.
  const after = units.findIndex((unit, i) => i > last && unit.startSec >= units[last]!.startSec);
  if (after >= 0 && units[after]!.speaker === units[last]!.speaker && units[after]!.startSec - units[last]!.endSec <= SAME_BREATH_SEC && /\?["')\]]*$/.test(units[after]!.text.trim()) && fits(after)) last = after;
  // A question with its answer.
  const answer = answered(units, last);
  if (answer !== last && fits(answer)) last = answer;
  // Not on asking for the next round, nor on the word or two said into it.
  const asks = (i: number) => units[i]!.speaker !== 'producer' && ASKS_NEXT.test(units[i]!.text);
  let floor = units.findIndex((unit) => unit.endSec > from);
  if (floor < 0) floor = last;
  while (last > floor && (asks(last) || units[last]!.speaker === 'producer' || (words(units[last]!) <= FRAGMENT_WORDS && LEAD_IN.test(units[last]!.text.trim()) && units.slice(last + 1).some((unit, k) => asks(last + 1 + k) && unit.speaker === units[last]!.speaker && unit.startSec - units[last]!.endSec <= REPLY_GAP_SEC)))) last--;
  if (last === was) return ends;
  if (last > was) return Math.min(Math.max(ends, units[last]!.endSec + 0.3), limit);
  // (Back to the end of the last line kept whole, whoever said it: a line still being said by the other
  // one then is not cut into, as before.)
  const end = Math.max(units[last]!.endSec, ...units.slice(0, last + 1).filter((unit) => unit.endSec + 0.3 <= ends).map((unit) => unit.endSec));
  return Math.min(Math.max(from + 0.5, end + 0.3), ends, limit);
}

export interface RoundShort {
  id: string;
  label: string;
  startSec: number;
  endSec: number;
  units: number[];
  /** Who Am I played both at once: each player's card. */
  creatorCard?: string;
  cohostCard?: string;
  /** A top-ten list: what it is, and who guessed it. */
  list?: string;
  guesser?: 'creator' | 'cohost';
}

/**
 * The rounds of a game that has no whole-game Short and no card-at-a-time Who Am I (2026-12-05: 7 of the 19
 * evaluation sessions had no Short without a model). Who Am I played both at once: each round, from the
 * cards going on (the first from its title line) to the card guessed and what is said straight after it,
 * never into the next round. A top-ten list: from the list being set to it solved and the reaction. A round
 * the game never finished (the session stopped in it) has no result, so it is not a challenge and is not cut.
 */
export function roundShorts(units: Unit[], events: SessionEvent[], durationSec: number): RoundShort[] {
  type Any = SessionEvent & { phase?: string; round?: number; guesser?: 'creator' | 'cohost' | null; list?: string; cards?: Record<string, unknown> | null; score?: Record<string, number> };
  const game = (events as Any[]).filter((event) => event.type === 'game' && typeof event.format === 'string');
  const cardName = (held: unknown) => (typeof held === 'string' ? held : ((held as { name?: string } | null | undefined)?.name ?? ''));
  const out: RoundShort[] = [];
  const inside = (from: number, to: number) => units.map((unit, i) => ({ unit, i })).filter(({ unit }) => unit.startSec >= from && unit.startSec < to).map(({ i }) => i);
  const ending = (from: number, next: number) => {
    const said = lastWithin(units, from, CARD_ENDS_WITHIN_SEC);
    let ends = Math.min(said >= 0 ? Math.max(from + 0.5, units[said]!.endSec + 0.3) : from + 1, next, durationSec);
    // A reaction being said as it would stop is the round's closing line, and is kept to its end (fc1d12
    // round 2: "I was this close to eSports, one more question away, you threw me off..."), unless it is a
    // speech or runs into the next round.
    for (const unit of units) {
      if (unit.startSec < ends - 0.05 && unit.endSec > ends && unit.speaker !== 'producer' && unit.endSec + 0.3 <= Math.min(next, durationSec) && unit.endSec - ends <= ROUND_REACTION_MORE_SEC) ends = unit.endSec + 0.3;
    }
    return closeRound(units, from, ends, Math.min(next, durationSec));
  };
  const push = (round: Omit<RoundShort, 'units'>) => {
    const kept = inside(round.startSec, round.endSec);
    if (kept.length >= 4 && round.endSec - round.startSec >= CARD_SHORTEST_SEC) out.push({ ...round, units: kept });
  };

  // Who Am I with both cards on at once.
  const who = game.filter((event) => event.format === 'who-am-i' && !event.guesser);
  let open: { round: number; from: number; creator: string; cohost: string } | null = null;
  let score: Record<string, number> = {};
  let titled = false;
  for (const [i, event] of who.entries()) {
    const creator = cardName(event.cards?.creator);
    const cohost = cardName(event.cards?.cohost);
    if (event.phase === 'asking' && creator && cohost && (!open || open.round !== event.round)) {
      const title = titled ? undefined : titleLine(units, event.t);
      titled = true;
      open = { round: event.round ?? out.length + 1, from: Math.max(0, title ? title.startSec - 0.3 : event.t - 0.5), creator, cohost };
    } else if (open && (event.phase === 'solved' || event.phase === 'finished')) {
      const next = who.slice(i + 1).find((later) => later.phase === 'asking' && later.round !== open!.round);
      const until = next ? next.t - 0.5 : Infinity;
      // Whose card it was: the one whose score went up.
      const scorer = (['creator', 'cohost'] as const).find((side) => (event.score?.[side] ?? 0) > (score[side] ?? 0));
      const from = scorer ? revealedAt(units, scorer === 'creator' ? open.creator : open.cohost, event.t, until) : event.t;
      push({ id: `round-${open.round}`, label: `Round ${open.round}`, startSec: open.from, endSec: ending(from, until), creatorCard: open.creator, cohostCard: open.cohost });
      open = null;
    }
    if (event.score) score = { ...event.score };
  }

  // Top ten, a list at a time.
  const lists = game.filter((event) => event.format === 'top-ten');
  let list: { name: string; guesser: 'creator' | 'cohost'; from: number } | null = null;
  for (const [i, event] of lists.entries()) {
    if (event.phase === 'guessing' && event.list && event.guesser && (!list || list.name !== event.list)) {
      list = { name: event.list, guesser: event.guesser, from: Math.max(0, event.t - 0.5) };
    } else if (list && (event.phase === 'solved' || event.phase === 'finished')) {
      const next = lists.slice(i + 1).find((later) => later.phase === 'guessing' && later.list && later.list !== list!.name);
      push({ id: `list-${out.filter((r) => r.list).length + 1}`, label: `The list "${list.name}"`, startSec: list.from, endSec: ending(event.t, next ? next.t - 0.5 : Infinity), list: list.name, guesser: list.guesser });
      list = null;
    }
  }
  return out;
}

/**
 * What a whole game may run to as it plays. A Short stops at three minutes; this leaves five seconds in
 * hand (b6e509's was planned at 172 s of speech and played 182 s, 2026-12-05).
 */
export const PLAYED_LIMIT_SEC = 175;

/** How long a set of beats plays once the edit has taken the dead air out of them. */
export type PlayedSeconds = (beats: Cut[]) => number;

/** The same rule the edit cuts by (planCuts over who was talking when), or null when the tracks cannot be read. */
export async function playedBy(projectDir: string, timeline: Timeline, events: SessionEvent[]): Promise<PlayedSeconds | null> {
  try {
    const { spoke, readerSpans } = await speechIn(projectDir, timeline, events);
    const style = editStyle();
    // (With the words, as the edit cuts: a word is never cut out as silence.)
    const words = splitGlued(await sessionWords(projectDir, timeline).catch(() => []));
    // (And with the lines the log has and the transcript lacks, which keep the gap they fall in, as buildEdit
    // does: the measure is what the edit will play, sentences finished included, so a whole game kept to
    // PLAYED_LIMIT_SEC by it plays inside a Short's three minutes.)
    const logged = unwrittenLines(events as never, words, spoke);
    return (beats) => planCuts(beats, spoke, readerSpans, timeline.durationSec, { style, words, logged }).reduce((sum, cut) => sum + (cut.endSec - cut.startSec), 0);
  } catch {
    return null;
  }
}

/** Without the tracks: the lines inside the beats, and what the edit leaves of the pauses between them. */
export function playedFromLines(units: Unit[]): PlayedSeconds {
  return (beats) =>
    beats.reduce((sum, beat) => {
      let edge = -Infinity;
      let sec = 0;
      for (const unit of units) {
        const startSec = Math.max(unit.startSec, beat.startSec);
        const endSec = Math.min(unit.endSec, beat.endSec);
        if (endSec <= startSec) continue;
        if (edge > -Infinity) sec += Math.min(Math.max(0, startSec - edge), PAUSE_KEPT_SEC);
        sec += Math.max(0, endSec - Math.max(startSec, edge));
        edge = Math.max(edge, endSec);
      }
      return sum + sec;
    }, 0);
}

/**
 * The longest cut that plays within `capSec`: `make` is asked for less, by what the last one played over
 * the limit, until one fits. Null when none does.
 */
export function toLength(make: (limitSec: number) => { plan: WholeGamePlan; beats: Cut[] } | null, played: PlayedSeconds, startSec: number, capSec = PLAYED_LIMIT_SEC): { plan: WholeGamePlan; beats: Cut[]; playedSec: number } | null {
  let limit = startSec;
  for (let tries = 0; tries < 30 && limit >= 30; tries++) {
    const got = make(limit);
    if (!got) return null;
    const playedSec = played(got.beats);
    if (playedSec <= capSec) return { ...got, playedSec };
    limit = Math.min(limit, got.plan.sec) - Math.max(2, playedSec - capSec);
  }
  return null;
}

/** One Short of a game cut into parts: items `from` to `to` (from 0), and how it plays. */
export interface PartFit {
  from: number;
  to: number;
  beats: Cut[];
  /** The lines it keeps, and the exchanges it leaves out to fit (each whole). */
  kept: number[];
  dropped: number[][];
  playedSec: number;
  fits: boolean;
  /** Exchanges inside a single item had to go too (an item alone over the limit). */
  inside?: boolean;
}

/**
 * The smallest number of parts (two or more) of consecutive items that each fit, and of those the split
 * whose longest part is shortest; null when none does. `fit(k0, k1, head, tail)` is how items k0 to k1
 * play as one part (memoised by the caller): `tail`, it carries the talk said after its last item up to
 * the next item's read; `head`, it opens on the talk after the item before it instead. That talk goes
 * with the part before it when that part still fits with it, and opens the next one only when it does
 * not, so nothing said between two parts is in neither (2026-12-07 review: 13dad1's whole Jake Paul
 * argument, 220 words, was between its two parts). Of the splits with the fewest parts, one with less
 * talk moved to the head of the next part is chosen first. A part that does not fit is never made longer,
 * so a split is not looked at past the first item range that does not fit.
 */
export function chooseParts(count: number, fit: (from: number, to: number, head: boolean, tail: boolean) => PartFit, most = 400): PartFit[] | null {
  for (let n = 2; n <= count; n++) {
    let best: { parts: PartFit[]; heads: number; longest: number } | null = null;
    let tried = 0;
    const walk = (start: number, left: number, head: boolean, acc: PartFit[], heads: number) => {
      if (tried >= most) return;
      if (left === 1) {
        tried++;
        const last = fit(start, count - 1, head, false);
        if (!last.fits) return;
        const parts = [...acc, last];
        const longest = Math.max(...parts.map((part) => part.playedSec));
        if (!best || heads < best.heads || (heads === best.heads && longest < best.longest)) best = { parts, heads, longest };
        return;
      }
      for (let end = start; end <= count - left; end++) {
        // The talk after it with this part, or else at the head of the next.
        const withTalk = fit(start, end, head, true);
        if (withTalk.fits) walk(end + 1, left - 1, false, [...acc, withTalk], heads);
        else {
          const without = fit(start, end, head, false);
          if (!without.fits) break;
          walk(end + 1, left - 1, true, [...acc, without], heads + 1);
        }
      }
    };
    walk(0, n, false, [], 0);
    if (best) return (best as { parts: PartFit[] }).parts;
  }
  return null;
}

/** Room a left-out exchange can free beyond its own length: the pauses either side of it. */
const ASIDE_PAUSE_ROOM_SEC = 2;

/**
 * Whole exchanges between items given up until a part plays within `cap`, at most `budget` words of them
 * (2026-12-07 review: 731f3d played 1.1 s over and lost its five longest lines of banter, 46 words, when
 * one short exchange would have done). The fewest words that make it fit: an exchange that alone brings
 * it in, the one with fewest words (then the shortest); when none does, the longest goes and it looks
 * again; and at the end any that are no longer needed are put back, the most words first.
 */
export function dropToFit(candidates: Aside[], units: Unit[], make: (dropped: number[][]) => { beats: Cut[]; kept: number[] }, played: PlayedSeconds, cap: number, budget: number): { got: { beats: Cut[]; kept: number[] }; dropped: Aside[]; playedSec: number } {
  let dropped: Aside[] = [];
  const linesOf = (asides: Aside[]) => asides.map((aside) => aside.lines);
  const wordsIn = (aside: Aside) => wordsOf(units, aside.lines);
  const span = (aside: Aside) => aside.endSec - aside.startSec;
  let got = make([]);
  let playedSec = played(got.beats);
  while (playedSec > cap) {
    const used = wordsOf(units, dropped.flatMap((aside) => aside.lines));
    const options = candidates.filter((aside) => !dropped.includes(aside) && used + wordsIn(aside) <= budget);
    if (!options.length) break;
    const over = playedSec - cap;
    let done = false;
    for (const aside of options.filter((each) => span(each) + ASIDE_PAUSE_ROOM_SEC >= over).sort((a, b) => wordsIn(a) - wordsIn(b) || span(a) - span(b))) {
      const next = make(linesOf([...dropped, aside]));
      const sec = played(next.beats);
      if (sec > cap) continue;
      dropped.push(aside);
      got = next;
      playedSec = sec;
      done = true;
      break;
    }
    if (done) break;
    dropped.push([...options].sort(longestFirst)[0]!);
    got = make(linesOf(dropped));
    playedSec = played(got.beats);
  }
  if (playedSec <= cap) {
    for (const aside of [...dropped].sort((a, b) => wordsIn(b) - wordsIn(a))) {
      const rest = dropped.filter((each) => each !== aside);
      const next = make(linesOf(rest));
      const sec = played(next.beats);
      if (sec > cap) continue;
      dropped = rest;
      got = next;
      playedSec = sec;
    }
  }
  return { got, dropped: inOrderOf(dropped), playedSec };
}

/** Exchanges in the order they were said. */
const inOrderOf = (asides: Aside[]) => [...asides].sort((a, b) => a.startSec - b.startSec);

/** Where a Short opening on line `i` starts: a little before it, never into the line before. */
function opensAt(units: Unit[], i: number): number {
  const before = units[i - 1];
  return Math.max(0, units[i]!.startSec - 0.4, before && before.endSec <= units[i]!.startSec ? before.endSec + 0.02 : 0);
}

/** Where a Short ending on line `i` stops: a little after it, never into the line after. */
function closesAt(units: Unit[], i: number, durationSec: number): number {
  const after = units[i + 1];
  return Math.max(units[i]!.endSec, Math.min(durationSec, units[i]!.endSec + 0.8, after && after.startSec >= units[i]!.endSec ? after.startSec - 0.02 : Infinity));
}

/** The longest first: a run of lines' time from its first word to its last. */
const longestFirst = (a: { startSec: number; endSec: number }, b: { startSec: number; endSec: number }) => b.endSec - b.startSec - (a.endSec - a.startSec);

/** A game whose lines alone play this much shorter than its stretch has a mic that carries the room. */
const ROOM_SEC = 20;

/** Runs of lines with no pause of EXCHANGE_PAUSE_SEC inside them. */
function exchangesIn(units: Unit[], lines: number[]): number[][] {
  const out: number[][] = [];
  let edge = -Infinity;
  for (const i of lines) {
    if (!out.length || units[i]!.startSec - edge >= EXCHANGE_PAUSE_SEC) out.push([]);
    out.at(-1)!.push(i);
    edge = Math.max(edge, units[i]!.endSec);
  }
  return out;
}

/** Talk before the first read that a line said across it belongs to: no pause this long inside it, */
const OPENING_PAUSE_SEC = 2.5;
/** and starting no further back than this before the read. */
const OPENING_BACK_SEC = 15;

/**
 * Where a whole game opens: on its first read (shortSpan), or, when a line is said across that read, on
 * the exchange that line ends (2026-12-07 review: b5596f opened under the read on the tail of Gremlin's
 * "You built me to outperform you, buddy." with Joel's "You're just an AI" before it left out). Never on
 * talk about the set, the call or another game, nor a reader's line.
 */
export function openingOf(units: Unit[], first: number): number {
  const read = units[first];
  if (!read) return first;
  const off = new Set(setOrCallTalk(units));
  const across = units.findIndex((unit, i) => i < first && !off.has(i) && unit.speaker !== 'producer' && unit.startSec < read.startSec && unit.endSec > read.startSec + 0.3);
  if (across < 0) return first;
  let k = across;
  for (let j = across - 1; j >= 0; j--) {
    const unit = units[j]!;
    if (off.has(j) || unit.speaker === 'producer' || OFF_GAME.test(unit.text) || units[k]!.startSec - unit.endSec >= OPENING_PAUSE_SEC || read.startSec - unit.startSec > OPENING_BACK_SEC) break;
    k = j;
  }
  return k;
}

/**
 * How a game is fitted into Shorts of at most PLAYED_LIMIT_SEC as they play (2026-12-07, Joel: "the picks
 * are not cohesive and full ... the clips can run to 3 mins"). In order:
 * 1. One stretch from the reader's first line to the end of the reaction to the last result (shortSpan),
 *    with only talk about the set or the call out (setOrCallTalk).
 * 2. Whole exchanges between items (asidesOf) go, the fewest words that make it fit (dropToFit), never
 *    more than ASIDE_WORDS_SHARE of its words.
 * 3. Otherwise it is cut into the fewest parts of whole items that each fit, the longest of them as short
 *    as can be: part 1 opens with the setup, each later part on its first item's read, every part but the
 *    last ends on the talk after its last item (or, when that does not fit, on its last item's reaction,
 *    and the talk opens the next part: see chooseParts), and the last runs to the game's real ending.
 *    Step 2 is made within each part. Nothing said between two parts is in neither. (No item measured runs past 94 s; an item that alone plays over the limit loses
 *    whole exchanges inside it that hold no move or read, and says so.)
 * Null when not even that fits.
 */
export function fitGame(units: Unit[], events: SessionEvent[], played: PlayedSeconds, timeline: Timeline, opts: { byLines?: boolean; capSec?: number } = {}): PartFit[] | null {
  const game = gameItems(events);
  if (!game || !game.items.length || !units.length) return null;
  const cap = opts.capSec ?? PLAYED_LIMIT_SEC;
  const span = shortSpan(units, events);
  const last = span?.last ?? units.length - 1;
  const first = openingOf(units, span?.first ?? 0);
  const off = new Set(setOrCallTalk(units).filter((i) => inSpan(span, i) || (i >= first && i <= last)));
  const asides = asidesOf(units, events, span);
  const codaLines = span?.coda !== undefined ? Array.from({ length: span.coda - span.codaFirst! + 1 }, (_, k) => span.codaFirst! + k) : [];
  // The talk between the game's end and its sign-off, kept instead of the jump when the Short has room for
  // it (2026-12-07 review: 13dad1's last part played 109 s and still jumped over 81 words of the two of them
  // arguing over PewDiePie and Mark Rober). Not when the reader speaks in it (the next game is coming up);
  // talk about the set, the call or moving on ("let's get on to the next game, see ya") stays out, with a
  // word or two said into it.
  const bridgeOut = (() => {
    if (span?.coda === undefined) return null;
    const between = Array.from({ length: span.codaFirst! - last - 1 }, (_, k) => last + 1 + k);
    if (!between.length || between.some((i) => units[i]!.speaker === 'producer')) return null;
    const moving = between.filter((i) => OFF_GAME.test(units[i]!.text));
    const near = (i: number) => moving.some((j) => units[j]!.speaker === units[i]!.speaker && Math.abs(units[j]!.startSec - units[i]!.startSec) < 3);
    return between.filter((i) => off.has(i) || moving.includes(i) || (words(units[i]!) <= 2 && near(i)));
  })();
  let bridged = false;
  const count = game.items.length;
  // Each item's read, and the last line of its reaction.
  const readLine = (k: number) => {
    if (k === 0) return first;
    const read = readOf(units, game.items[k]!);
    const at = read >= 0 ? read : units.findIndex((unit) => unit.startSec >= game.items[k]!.startSec - 1.5);
    return Math.max(first, at < 0 ? last : at);
  };
  const settleLine = (k: number) => {
    if (k === count - 1) return last;
    const item = game.items[k]!;
    const next = readLine(k + 1);
    let end = reactionExchange(units, item.settledSec);
    if (end < 0 || end >= next) end = next - 1;
    // (Never on a line the next one runs straight into: see settleLast.)
    end = Math.min(settleLast(units, end, Math.max(first, units.findIndex((unit) => unit.startSec >= item.startSec - 1.5))), next - 1);
    return Math.max(readLine(k), end);
  };
  // The last line of the talk after item k, before item k+1's read: a line said across the read goes with it.
  const talkLine = (k: number) => {
    const read = readLine(k + 1);
    let end = read - 1;
    while (end > settleLine(k) && units[end]!.endSec > units[read]!.startSec + 0.3) end--;
    return Math.max(settleLine(k), end);
  };
  // Each part's first and last line: with the talk between items carried at its end (tail) or its head.
  const firstLine = (k: number, head = false) => (k > 0 && head ? Math.min(readLine(k), settleLine(k - 1) + 1) : readLine(k));
  const lastLine = (k: number, tail = false) => (k < count - 1 && tail ? talkLine(k) : settleLine(k));
  let byLines = !!opts.byLines;
  const make = (k0: number, k1: number, dropped: number[][], head = false, tail = false): { beats: Cut[]; kept: number[] } => {
    const a = firstLine(k0, head);
    const bridging = bridged && k1 === count - 1 && bridgeOut !== null;
    const b = bridging ? span!.coda! : lastLine(k1, tail);
    const gone = new Set([...off, ...dropped.flat(), ...(bridging ? bridgeOut : [])]);
    const kept = units.map((_, i) => i).filter((i) => i >= a && i <= b && !gone.has(i));
    const coda = k1 === count - 1 && !bridging ? codaLines : [];
    // (One stretch with the lines out, so nothing said is left out by accident; or line by line, YAPPED_WHOLE=lines.)
    const beats = byLines || !kept.length
      ? beatsFor(units, [...kept, ...coda], timeline)
      : [...withoutLines(units, { startSec: opensAt(units, a), endSec: closesAt(units, b, timeline.durationSec) }, [...gone].filter((i) => i >= a && i <= b)), ...(coda.length ? beatsFor(units, coda, timeline) : [])];
    return { beats, kept: [...kept, ...coda] };
  };
  const memo = new Map<string, PartFit>();
  const fit = (k0: number, k1: number, head = false, tail = false): PartFit => {
    // (The last part with the talk before the sign-off, when it fits with it; else with the jump.)
    if (k1 === count - 1 && bridgeOut !== null && !bridged) {
      bridged = true;
      try {
        const withTalk = fit(k0, k1, head, tail);
        if (withTalk.fits) return withTalk;
      } finally {
        bridged = false;
      }
    }
    const key = `${k0}-${k1}-${head}-${tail}-${bridged}`;
    if (memo.has(key)) return memo.get(key)!;
    // (Never more than ASIDE_WORDS_SHARE of the part's words: past that it is cut into parts instead. The
    // talk it carries before or after its items is talk between items like any other.)
    const budget = wordsOf(units, make(k0, k1, [], head, tail).kept) * ASIDE_WORDS_SHARE;
    const mine = asides.filter((each) => each.droppable && ((each.item >= k0 && each.item < k1) || (tail && each.item === k1) || (head && each.item === k0 - 1)));
    const fitted = dropToFit(mine, units, (dropped) => make(k0, k1, dropped, head, tail), played, cap, budget);
    let { got, playedSec } = fitted;
    const dropped = fitted.dropped.map((aside) => aside.lines);
    let inside = false;
    if (playedSec > cap && k0 === k1) {
      // One item alone over the limit: whole exchanges inside it, between its read and its settling, that
      // hold no move, read or question.
      const item = game.items[k0]!;
      const read = readLine(k0);
      const lines = got.kept.filter((i) => i > read && units[i]!.startSec < item.settledSec);
      for (const run of exchangesIn(units, lines).filter((run) => run.every((i) => units[i]!.speaker !== 'producer' && !isMove(units[i]!) && !asks(units[i]!))).sort((x, y) => longestFirst({ startSec: units[x[0]!]!.startSec, endSec: units[x.at(-1)!]!.endSec }, { startSec: units[y[0]!]!.startSec, endSec: units[y.at(-1)!]!.endSec }))) {
        if (playedSec <= cap) break;
        dropped.push(run);
        got = make(k0, k1, dropped, head, tail);
        playedSec = played(got.beats);
        inside = true;
      }
    }
    const part: PartFit = { from: k0, to: k1, beats: got.beats, kept: got.kept, dropped, playedSec, fits: playedSec <= cap, ...(inside ? { inside } : {}) };
    memo.set(key, part);
    return part;
  };
  // 1. One stretch, as it was played.
  if (!byLines) {
    if (bridgeOut !== null) {
      bridged = true;
      const whole = make(0, count - 1, []);
      bridged = false;
      const playedSec = played(whole.beats);
      if (playedSec <= cap) return [{ from: 0, to: count - 1, beats: whole.beats, kept: whole.kept, dropped: [], playedSec, fits: true }];
    }
    const whole = make(0, count - 1, []);
    const playedSec = played(whole.beats);
    if (playedSec <= cap) return [{ from: 0, to: count - 1, beats: whole.beats, kept: whole.kept, dropped: [], playedSec, fits: true }];
    // A mic that carries the room (6b90ef: music under the whole session) leaves no silence in a stretch to
    // take out: the same lines, each as its own beat, play much shorter, and are what it is cut from then.
    // (Every line is still kept; only the room between them goes.)
    byLines = true;
    const lines = make(0, count - 1, []);
    const linesSec = played(lines.beats);
    if (linesSec >= playedSec - ROOM_SEC) byLines = false;
    else if (linesSec <= cap) return [{ from: 0, to: count - 1, beats: lines.beats, kept: lines.kept, dropped: [], playedSec: linesSec, fits: true }];
  }
  // 2. The talk between items: the fewest words of it that make it fit (see dropToFit).
  const one = fit(0, count - 1);
  if (one.fits) return [one];
  // 3. Parts of whole items.
  return count > 1 ? chooseParts(count, fit) : null;
}

/**
 * The whole game as Shorts: one when it plays inside the limit (with the talk between items given up first
 * if it has to), or parts of whole items (see fitGame). Empty when the session is not a game that goes
 * item by item (or stopped too early to be one). Each id is the same on every run, `whole-game`, or
 * `whole-game-p1` to `whole-game-pN`: whether a run builds it again in place or beside a posted one as
 * `-r<k>` is the stages' call (see produce.ts). The fast cut (planWholeGame) is made instead only with
 * YAPPED_WHOLE=tight; it is no longer what a long game falls back to.
 */
export async function wholeGameMoments(projectDir: string, timeline: Timeline, names: { creator: string; cohost: string }, measure?: PlayedSeconds, notes: string[] = [], pair: PairWords = {}): Promise<Moment[]> {
  const { units, events } = await sessionUnits(projectDir, timeline);
  const game = gameItems(events);
  if (!game || !units.length) return [];
  const chosen = await chooseColour(units, events, names, projectDir, pair);
  const played = measure ?? (await playedBy(projectDir, timeline, events)) ?? playedFromLines(units);
  if (process.env.YAPPED_WHOLE === 'tight') {
    const fitted = tightFit(units, events, chosen?.colour, played, timeline);
    if (!fitted || fitted.plan.kept.length < 6) return [];
    return [await wholeOf(projectDir, timeline, units, events, chosen, played, fitted, PLAYED_LIMIT_SEC, 'whole-game')];
  }
  const plan = planFullGame(units, events, Infinity);
  if (!plan) return [];
  const parts = fitGame(units, events, played, timeline, { byLines: process.env.YAPPED_WHOLE === 'lines' });
  if (!parts) {
    notes.push('No whole-game Short: an item of it plays over three minutes on its own, even without the talk around it');
    return [];
  }
  const out: Moment[] = [];
  for (const [k, part] of parts.entries()) {
    const keptSet = new Set(part.kept);
    const items = game.items.slice(part.from, part.to + 1).map((item) => {
      const mine = part.kept.filter((i) => units[i]!.startSec >= item.startSec - 1.5 && units[i]!.startSec < item.endSec - 0.5);
      return { name: item.name, kept: mine, sec: mine.reduce((sum, i) => sum + seconds(units[i]!), 0) };
    });
    const lastPart = k === parts.length - 1;
    const partPlan: WholeGamePlan = { kept: part.kept, items, ending: lastPart ? plan.ending.filter((i) => keptSet.has(i)) : [], sec: part.kept.reduce((sum, i) => sum + seconds(units[i]!), 0), callTalk: plan.callTalk, ...(part.dropped.length ? { dropped: part.dropped } : {}) };
    const id = parts.length === 1 ? 'whole-game' : `whole-game-p${k + 1}`;
    out.push(await wholeOf(projectDir, timeline, units, events, chosen, played, { plan: partPlan, beats: part.beats, playedSec: part.playedSec }, PLAYED_LIMIT_SEC, id, parts.length > 1 ? { k: k + 1, n: parts.length, from: part.from, to: part.to, inside: !!part.inside } : undefined));
  }
  return out;
}

/** The whole game as one Short, or its first part (see wholeGameMoments, which produce() uses). */
export async function wholeGameMoment(projectDir: string, timeline: Timeline, names: { creator: string; cohost: string }, measure?: PlayedSeconds, pair: PairWords = {}): Promise<Moment | null> {
  return (await wholeGameMoments(projectDir, timeline, names, measure, [], pair))[0] ?? null;
}

/**
 * A stretch with the given lines taken out of it (f9340e's whole game kept Joel's "note for the
 * developer... we got to look into a bug" in the middle of the read-back, 2026-12-05 review). A line said
 * under anyone else's is left in: taking it out would cut theirs.
 */
export function withoutLines(units: Unit[], stretch: Cut, lines: number[]): Cut[] {
  let out: Cut[] = [{ ...stretch }];
  for (const i of lines) {
    const unit = units[i]!;
    const from = unit.startSec - 0.05;
    const to = unit.endSec + 0.05;
    if (to <= stretch.startSec || from >= stretch.endSec) continue;
    if (units.some((other, j) => j !== i && !lines.includes(j) && other.startSec < to && from < other.endSec)) continue;
    out = out.flatMap((cut) => (cut.endSec <= from || cut.startSec >= to ? [cut] : [{ startSec: cut.startSec, endSec: from }, { startSec: to, endSec: cut.endSec }].filter((piece) => piece.endSec - piece.startSec >= 0.3)));
  }
  return out.length ? out : [{ ...stretch }];
}

/** The fast cut, to the other channel's pace: never past what a Short of this kind runs to. */
function tightFit(units: Unit[], events: SessionEvent[], colour: Record<number, number[]> | undefined, played: PlayedSeconds, timeline: Timeline, capSec = PLAYED_LIMIT_SEC) {
  return toLength((target) => {
    let plan = planWholeGame(units, events, colour, target);
    for (let less = target - 10; plan && plan.sec > LONGEST_SEC && less >= 45; less -= 10) plan = planWholeGame(units, events, colour, less);
    return plan ? { plan, beats: beatsFor(units, plan.kept, timeline) } : null;
  }, played, TARGET_SEC, capSec);
}

/** Which kind a challenge is by how long it plays: never a complete one when it did not reach its result. */
export function challengeStrategy(playedSec: number, complete: boolean): ShortStrategy {
  if (!complete) return 'moment';
  return playedSec <= COMPLETE_CHALLENGE_SEC + 0.5 ? 'complete-challenge' : 'extended-challenge';
}

async function wholeOf(projectDir: string, timeline: Timeline, units: Unit[], events: SessionEvent[], chosen: Awaited<ReturnType<typeof chooseColour>>, played: PlayedSeconds, fitted: { plan: WholeGamePlan; beats: Cut[]; playedSec: number }, capSec: number, id: string, part?: { k: number; n: number; from: number; to: number; inside: boolean }): Promise<Moment> {
  const { plan } = fitted;
  let { beats, playedSec } = fitted;
  // The final board, held over the room once the last word is said (see holdBeat in autoedit.ts), when it
  // still plays inside the limit.
  // (Only over a board that is final: a game stopped part way, like cae512 on its fourth pick, has no
  // final board, and holding the unfinished one is dead air. Nor at the end of a part before the last.)
  const game = gameItems(events)!;
  const lastPart = !part || part.k === part.n;
  // (A ranking never says it is finished: its last item placed is its result. A part before the last is
  // complete when each of its items was played from its read to its settling.)
  const complete = lastPart ? game.items.every((item) => item.settled) : game.items.slice(part.from, part.to + 1).every((item) => item.settled);
  const hold = complete && lastPart && game.items.every((item) => item.settled) ? await finalHold(projectDir, timeline, events, units, beats.at(-1)!.endSec) : null;
  if (hold) {
    const held = played([...beats, hold]);
    if (held <= capSec) {
      beats = [...beats, hold];
      playedSec = held;
    }
  }
  // (The first auctions have no deck title: "The whole game: the whole game" was 7506d8's title.)
  const deckTitle = (events as GameEvent[]).find((event) => event.type === 'game' && event.title)?.title ?? (game.format === 'blind-ranking' ? 'The ranking' : 'The auction');
  // The complete challenge beside a whole game is packaged as what it is, never a copy of the whole
  // game's title and why (2026-12-05 review: both carried "Build your doomsday bunker: the whole game").
  const tight = id.startsWith('whole-game-tight');
  const endingSec = plan.ending.reduce((sum, i) => sum + seconds(units[i]!), 0);
  const strategy = challengeStrategy(playedSec, complete);
  const suffix = part ? ` (part ${part.k} of ${part.n})` : '';
  const base = tight ? `${deckTitle}: every item, the fast cut` : chosen?.title || `${deckTitle}: the whole game`;
  const asides = plan.dropped?.length ? ` ${plan.dropped.length} exchange${plan.dropped.length === 1 ? '' : 's'} of talk between items left out to fit.` : '';
  const items = part ? `items ${part.from + 1} to ${part.to + 1} of ${game.items.length}` : `${plan.items.length} items`;
  return {
    id,
    // (No length in the title: the edit's own length can differ from the plan's by a few seconds.)
    title: `${base.slice(0, 80 - suffix.length)}${suffix}`,
    stake: (chosen?.stake ?? '').slice(0, 30),
    // (As it plays, not the seconds of speech: the pauses the edit leaves are in it.)
    why: `${tight ? 'Every item, its moves, the first thing said once it goes and the whole ending,' : part ? `Part ${part.k} of ${part.n} of the game, whole items,` : 'The whole game'} in ${Math.round(playedSec)} seconds as it plays: ${items}, about ${Math.round((plan.sec - endingSec) / Math.max(1, plan.items.length))} seconds of talk each.${asides}${part?.inside ? ' The item plays over three minutes alone, so exchanges inside it that hold no move were left out.' : ''}${complete ? '' : ' The game stopped part way, so it is not a complete challenge.'}`,
    whole: true,
    strategy,
    complete,
    ...(part ? { part: part.k, parts: part.n } : {}),
    playedSec: Math.round(playedSec * 10) / 10,
    units: plan.kept,
    beats,
  };
}

/**
 * The complete challenge beside an extended one: the same finished game cut to its moves, the first thing
 * said once each item goes and its whole ending, inside 100 s as it plays (planWholeGame). None for a game
 * that stopped part way (a complete challenge is never faked), or when the game already plays inside 100 s.
 */
export async function tightGameMoment(projectDir: string, timeline: Timeline, names: { creator: string; cohost: string }, measure?: PlayedSeconds, pair: PairWords = {}): Promise<Moment | null> {
  const { units, events } = await sessionUnits(projectDir, timeline);
  const game = gameItems(events);
  if (!game || !units.length || !game.items.every((item) => item.settled)) return null;
  const chosen = await chooseColour(units, events, names, projectDir, pair);
  const played = measure ?? (await playedBy(projectDir, timeline, events)) ?? playedFromLines(units);
  // (Its ending is the closing exchange the whole game ends on, never the reader's own pick for the end,
  // which the whole game does not use: see planWholeGame.)
  const fitted = tightFit(units, events, chosen ? { ...chosen.colour, 0: [] } : undefined, played, timeline, COMPLETE_CHALLENGE_SEC);
  if (!fitted || fitted.plan.kept.length < 6) return null;
  const made = await wholeOf(projectDir, timeline, units, events, chosen, played, fitted, COMPLETE_CHALLENGE_SEC, 'whole-game-tight');
  return made.strategy === 'complete-challenge' ? made : null;
}

/** A round, list or game from its start to its result, by the game's own record: what a challenge Short must hold. */
export interface Challenge {
  startSec: number;
  /** When the game marked it over; null when it never was. */
  resultSec: number | null;
  label: string;
}

/**
 * Every round of the session: each item game whole, each Who Am I card (or round, when both guess at once),
 * each top-ten list, and any other game from its first move to its result. Used to check that a Short
 * called a challenge holds one from its start to its result (see produce.ts).
 */
export function challengesOf(events: SessionEvent[]): Challenge[] {
  type Any = GameEvent & { phase?: string; round?: number; guesser?: string | null; list?: string; cards?: Record<string, unknown> | null; lastResult?: unknown };
  const game = (events as Any[]).filter((event) => event.type === 'game');
  const items = gameItems(events);
  if (items?.items.length) return [{ startSec: items.items[0]!.startSec, resultSec: items.items.every((item) => item.settled) ? Math.max(...items.items.map((item) => item.settledSec)) : null, label: 'the whole game' }];
  const out: Challenge[] = [];
  let open: { key: string; startSec: number; label: string } | null = null;
  const over = (event: Any) => event.phase === 'solved' || event.phase === 'finished' || event.phase === 'over' || event.phase === 'result';
  for (const event of game) {
    const format = formatOf(event);
    const key = format === 'who-am-i' ? `${event.round ?? ''}/${event.guesser ?? ''}` : format === 'top-ten' ? `${event.list ?? ''}/${event.guesser ?? ''}` : `${format}/${event.round ?? ''}`;
    const playing = event.phase === 'asking' || event.phase === 'guessing' || event.phase === 'bidding' || event.phase === 'playing';
    if (playing && (!open || open.key !== key)) {
      if (open) out.push({ startSec: open.startSec, resultSec: null, label: open.label });
      open = { key, startSec: event.t - 0.5, label: format === 'top-ten' ? `the list "${event.list}"` : format === 'who-am-i' ? `round ${event.round ?? out.length + 1}${event.guesser ? `, ${event.guesser === 'creator' ? "the creator's" : "the cohost's"} card` : ''}` : `the ${format ?? 'game'}` };
    } else if (open && over(event)) {
      out.push({ startSec: open.startSec, resultSec: event.t, label: open.label });
      open = null;
    }
  }
  if (open) out.push({ startSec: open.startSec, resultSec: null, label: open.label });
  return out;
}

/**
 * The finished challenge a cut holds from its start to its result, if any: it opens on the round, keeps
 * its result, and keeps at least CHALLENGE_KEPT_SHARE of the time between (2026-12-05 review: a model pick
 * of e1f767's round 2 that left out 14 of its 34 s, playing 14 s, was called a complete challenge).
 */
export function challengeIn(beats: Cut[], challenges: Challenge[]): Challenge | undefined {
  if (!beats.length) return undefined;
  const opens = Math.min(...beats.map((beat) => beat.startSec));
  const share = (c: Challenge) => {
    const from = Math.max(opens, c.startSec);
    const to = c.resultSec!;
    if (to <= from) return 1;
    const kept = inOrder(beats).reduce((sum, beat) => sum + Math.max(0, Math.min(beat.endSec, to) - Math.max(beat.startSec, from)), 0);
    return kept / (to - from);
  };
  return challenges.find((c) => c.resultSec !== null && opens <= c.startSec + CHALLENGE_OPENS_WITHIN_SEC && beats.some((beat) => beat.startSec <= c.resultSec! + 0.5 && beat.endSec >= c.resultSec!) && share(c) >= CHALLENGE_KEPT_SHARE);
}

/** How much of a round, from its start to its result, a cut must keep to be called that challenge. */
const CHALLENGE_KEPT_SHARE = 0.6;

/** How far into a round a challenge Short may start: a card going on, or a list read, before the first move. */
const CHALLENGE_OPENS_WITHIN_SEC = 4;

/** A question before a moment's first line is put in with it when it ended this soon before. */
const QUESTION_WITHIN_SEC = 2;
/** A line a moment opens by replying to is put in when it ended this soon before, and is this long. */
const REPLY_WITHIN_SEC = 1.5;
const REPLY_WORDS = 3;
/** At most this many lines, and this far back, are put in before a moment as the lines it answers. */
const ANSWERS_BACK_LINES = 3;
const ANSWERS_BACK_SEC = 20;
/** A same-speaker line of this many words or fewer, said this soon before a moment's first line, is a bare answer it follows on from. */
const BARE_ANSWER_WORDS = 2;
const BARE_ANSWER_WITHIN_SEC = 1.5;
/** A reader's line ending this soon before a moment is the thing it reacts to. */
const READER_WITHIN_SEC = 6;
/** A moment inside a game's item (or round) opens on its read when that is this close before it. */
const ITEM_READ_WITHIN_SEC = 30;

/**
 * A picked moment made one stretch with the context it needs (2026-12-07, Joel: "we cut context that made
 * the game and banter work"). Applied to every model moment after it is chosen, stored picks included, so
 * no model is asked again:
 * 1. Every line from its first kept line to its last is put back, apart from talk about the set or the
 *    call (setOrCallTalk): the picker's skipped sentences, the reviewer's drops and the old repair's.
 * 2. A first line that answers a question asked just before it (QUESTION_WITHIN_SEC), or replies straight
 *    on to a line of the other one's (REPLY_WITHIN_SEC), opens with that line; and so on back, at most
 *    ANSWERS_BACK_LINES lines and ANSWERS_BACK_SEC (f77276's "No." gets Gremlin's "Am I Thanos?").
 * 3. A reader's line ending within READER_WITHIN_SEC before it is put in; and a moment inside a game's item
 *    or round opens on that item's read when it is within ITEM_READ_WITHIN_SEC (b6e509's "Two dollars."
 *    gets "$3?" and the lasagne read).
 * 4. It is never cut short to fit: when the context carries it past PLAYED_LIMIT_SEC as it plays,
 *    `context.tooLong` says so (it does not stand within three minutes with the context it needs).
 */
export function withContext(moment: Moment, units: Unit[], events: SessionEvent[], durationSec: number, played: PlayedSeconds = playedFromLines(units)): Moment {
  const beats = inOrder(moment.beats);
  if (!beats.length || !units.length) return moment;
  const mid = (unit: Unit) => (unit.startSec + unit.endSec) / 2;
  const inBeats = units.map((unit, i) => ({ unit, i })).filter(({ unit }) => beats.some((beat) => mid(unit) >= beat.startSec && mid(unit) <= beat.endSec)).map(({ i }) => i);
  if (!inBeats.length) return moment;
  const off = new Set(setOrCallTalk(units));
  let first = Math.min(...inBeats);
  const last = Math.max(...inBeats);
  // 2. The question, or the line, it answers.
  const opened: number[] = [];
  const startAt = units[first]!.startSec;
  const lineBefore = (i: number) => {
    let j = i - 1;
    while (j >= 0 && (off.has(j) || units[j]!.endSec > units[i]!.startSec + 0.3)) j--;
    return j;
  };
  for (let back = 0; back < ANSWERS_BACK_LINES; back++) {
    const line = units[first]!;
    const j = lineBefore(first);
    const before = units[j];
    // (A bare answer said just before by the same one is the end of the exchange this line follows on
    // from: f77276's "Am I Black Widow?" came 0.3 s after Joel's "No." to Gremlin's "Am I Thanos?", and
    // the Short opened on the "No." with the question left out, 2026-12-07 review. It opens on the
    // question, the answer and the line.)
    if (before && before.speaker === line.speaker && words(before) <= BARE_ANSWER_WORDS && line.startSec - before.endSec <= BARE_ANSWER_WITHIN_SEC) {
      const k = lineBefore(j);
      const asked = units[k];
      if (asked && asked.speaker !== before.speaker && asked.speaker !== 'producer' && asks(asked) && before.startSec - asked.endSec <= QUESTION_WITHIN_SEC && startAt - asked.startSec <= ANSWERS_BACK_SEC) {
        opened.push(j, k);
        first = k;
        back++;
        continue;
      }
      break;
    }
    if (!before || before.speaker === line.speaker || before.speaker === 'producer' || startAt - before.startSec > ANSWERS_BACK_SEC) break;
    const gap = line.startSec - before.endSec;
    const question = asks(before) && gap <= QUESTION_WITHIN_SEC;
    const replied = gap <= REPLY_WITHIN_SEC && before.text.trim().split(/\s+/).length >= REPLY_WORDS;
    if (!question && !replied) break;
    first = j;
    opened.push(j);
  }
  // 3. The reader's line it reacts to, and the read of the item or round it is in.
  const reader = units.map((unit, i) => ({ unit, i })).filter(({ unit, i }) => i < first && unit.speaker === 'producer' && unit.endSec <= units[first]!.startSec + 0.3 && units[first]!.startSec - unit.endSec <= READER_WITHIN_SEC).at(-1);
  if (reader) {
    opened.push(reader.i);
    first = reader.i;
  }
  const at = units[first]!.startSec;
  const game = gameItems(events);
  let read = -1;
  if (game) {
    const item = game.items.find((each) => at >= each.startSec - 1.5 && at < each.endSec);
    if (item) read = readOf(units, item);
  } else {
    const challenge = challengesOf(events).find((each) => at >= each.startSec - 0.5 && (each.resultSec === null || at <= each.resultSec + MOMENT_OVER_SEC));
    if (challenge) read = units.findIndex((unit, i) => !off.has(i) && unit.startSec >= challenge.startSec - 0.5);
  }
  if (read >= 0 && read < first && at - units[read]!.startSec <= ITEM_READ_WITHIN_SEC) {
    opened.push(read);
    first = read;
  }
  // 1. One stretch, first line to last, with only the set and call talk out.
  const kept = units.map((_, i) => i).filter((i) => i >= first && i <= last && !off.has(i));
  // Its beats are its lines (beatsFor), not one stretch of the recording: a mic that carries the room
  // (6b90ef, 41a022) leaves no silence in a stretch for the edit to take out. Every line between the first
  // and the last is in them; it ends where it was picked to.
  const lines = beatsFor(units, kept, { durationSec } as Timeline);
  const end = beats.at(-1)!.endSec;
  if (lines.length && end > lines.at(-1)!.endSec && !units.some((unit, i) => i > last && !off.has(i) && unit.startSec < end && unit.startSec >= lines.at(-1)!.endSec)) lines.at(-1)!.endSec = Math.min(durationSec, end);
  const playedSec = played(lines);
  const restored = kept.filter((i) => !inBeats.includes(i) && !opened.includes(i));
  return {
    ...moment,
    units: kept,
    beats: lines,
    context: { restored, opened: [...new Set(opened)].sort((a, b) => a - b), playedSec: Math.round(playedSec * 10) / 10, tooLong: playedSec > PLAYED_LIMIT_SEC },
  };
}
