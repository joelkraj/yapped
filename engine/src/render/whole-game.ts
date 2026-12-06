import type { Cut, Timeline } from '@yapped/shared';
import { getLlm } from '../llm/llm.js';
import { editStyle, inOrder, planCuts, RESULT_ROUND_REACH_SEC, speechIn, splitGlued, unwrittenLines, type SessionEvent } from './autoedit.js';
import { beatsFor, COMPLETE_CHALLENGE_SEC, sessionUnits, type Moment, type ShortStrategy, type Unit } from './moments.js';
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
 */
export const WHOLE_GAME_RULES = '5';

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

/**
 * Talk about the set said during a game, which the whole game leaves out wherever it is: OFF_GAME without
 * the words that turn up in the game's own banter (41a022's "I'll be the guy who sits in the dark with a
 * dead connection", 731f3d's "Let's see you try to keep up", 2026-12-05 review).
 */
const SET_TALK = /\b(?:mic|microphone|can you hear|hear me|glitch(?:es)?|bug|developer|coder|lag(?:gy|ging)?|sluggish|fix this|screenshot)\b/i;

/** Talk about the call, not the game: whether they can hear each other, a greeting. */
const CALL_TALK = /\b(?:lost you|are you there|you there\?|hear you|how'?s it going|wa ?alaikum|assalam)/i;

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

const NUMBER = /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|first|second|third|fourth|fifth|last)\b/i;
const GIVES_UP = /\b(?:take it|pass|all yours|it'?s yours|you can have|have it|keep it|i'?m out)\b/i;
const FILLER = /^(?:(?:um+|uh+|er+|hm+|oh|so|and|like|okay|ok|all right|alright|well|yeah|i mean|you know)\b[\s,.…-]*)+$/i;

/** Asking for the next item, or a sentence that was never finished. */
const NOT_A_LINE = /\b(?:next one|next item|keep going|move on|let'?s go on)\b|(?:\.\.\.|…|-)$/i;

/** A bid, a pass or a rank said out loud. */
export const isMove = (unit: Unit) => unit.speaker !== 'producer' && (NUMBER.test(unit.text) || GIVES_UP.test(unit.text));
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
 * and only what nobody would miss goes: a grunt, a line that only asks for the next item, and silence
 * (which the edit takes out anyway). If that is over a Short's limit, the longest lines that are not
 * moves go first, a line together with whatever answered it.
 */
export function planFullGame(units: Unit[], events: SessionEvent[], limitSec = FULL_LIMIT_SEC): WholeGamePlan | null {
  const game = gameItems(events);
  if (!game || game.items.length < 3) return null;
  // (Nor talk about the call itself said during the game: f9340e's read-back kept "Wa alaikum assalam,
  // how's it going man?" and "Huh, I lost you there, oh no." over the final board.)
  const worth = (unit: Unit) => unit.speaker === 'producer' || isMove(unit) || (!FILLER.test(unit.text.trim()) && !NOT_A_LINE.test(unit.text.trim()) && !SET_TALK.test(unit.text) && !CALL_TALK.test(unit.text));
  // (From the reader's first line to the game's last beat: see shortSpan.)
  const span = shortSpan(units, events);
  // (With the exclamation said in the same breath around it: "Huh? I lost you there. Oh no." is one line heard.)
  const call = (i: number) => {
    const unit = units[i]!;
    if (unit.speaker === 'producer') return false;
    // (Before the move test: "You lost this one buddy and note for the developer... we got to look into a
    // bug." has a number in it, and f9340e's whole game kept it, 2026-12-05 review. A bid never names the set.)
    if (SET_TALK.test(unit.text) || CALL_TALK.test(unit.text)) return true;
    // (And what the other one says wholly under it, answering it: Gremlin's "Go ahead, I'm listening.")
    if (units.some((other, j) => j !== i && other.speaker !== unit.speaker && other.speaker !== 'producer' && other.startSec <= unit.startSec && other.endSec >= unit.endSec && (SET_TALK.test(other.text) || CALL_TALK.test(other.text)))) return true;
    if (isMove(unit)) return false;
    const near = (j: number) => units[j] && units[j]!.speaker === unit.speaker && Math.abs(units[j]!.startSec - unit.startSec) < 3 && (SET_TALK.test(units[j]!.text) || CALL_TALK.test(units[j]!.text));
    return words(unit) <= 2 && (near(i - 1) || near(i + 1) || near(i - 2) || near(i + 2));
  };
  let kept = units.map((unit, i) => ({ unit, i })).filter(({ unit, i }) => worth(unit) && !call(i) && inSpan(span, i)).map(({ i }) => i);
  const total = () => kept.reduce((sum, i) => sum + seconds(units[i]!), 0);
  // The ending (from the last result on) is never cut for length: it is what the whole game was for, and
  // b6e509's reaction to the category was the first thing to go when it was (2026-12-05).
  const result = Math.max(game.items.at(-1)!.settledSec, game.finishedSec ?? -Infinity) - 0.5;
  // Over the limit: the longest things said that are not moves or the reader go, longest first, each with the line that answered it.
  const droppable = () => kept.filter((i) => units[i]!.speaker !== 'producer' && !isMove(units[i]!) && units[i]!.startSec < result).sort((a, b) => seconds(units[b]!) - seconds(units[a]!));
  for (let guard = 0; total() > limitSec && guard < 200; guard++) {
    const longest = droppable()[0];
    if (longest === undefined) break;
    const answer = kept.find((i) => i > longest && units[i]!.speaker !== units[longest]!.speaker && units[i]!.speaker !== 'producer' && !isMove(units[i]!) && units[i]!.startSec < result && units[i]!.startSec - units[longest]!.endSec < 2.5);
    kept = kept.filter((i) => i !== longest && i !== answer);
  }
  if (kept.length < 6) return null;
  const callTalk = units.map((_, i) => i).filter((i) => inSpan(span, i) && call(i));
  const items = game.items.map((item) => {
    const mine = kept.filter((i) => units[i]!.startSec >= item.startSec - 1.5 && units[i]!.startSec < item.endSec - 0.5);
    return { name: item.name, kept: mine, sec: mine.reduce((sum, i) => sum + seconds(units[i]!), 0) };
  });
  return { kept, items, ending: overAt(game) === null ? [] : kept.filter((i) => units[i]!.startSec >= overAt(game)! - 1), sec: total(), callTalk };
}

const ASK = `You are cutting a whole party game between a creator and their AI cohost down to one fast Short of about eighty seconds: every item, about ten seconds each. The bids, passes and ranks are kept by rule already. Your job is the one or two OTHER lines per item that make it worth watching.

The best are, in this order: how a player feels the moment an item goes ("Damn it." "I wanted that." "Let's go."); a grudging word for the other one's good move; a short, funny reason for wanting the thing or a quick line about the thing itself; a short jab that lands. Short beats long: four to eight words. Never a speech, never a line that needs an earlier line to make sense, never a line that only repeats a bid.

For each item you are given its numbered lines. Choose at most two for each, best first, and at most two for THE END (a line each from the two players that closes the game: the boast, the sore loser, the last word). Choose none for an item where nothing is worth it.

Also write the title and the stake for the opening card.

Reply with JSON only:
{"title":"under 60 characters: a QUESTION a stranger would want to answer, about the most arguable pick in the game (\"Does Lord Farquaad solo???\" \"Is pickleball the greatest sport of all time???\"). Not a description of the game","stake":"two to four words, e.g. Human vs AI","items":{"1":[line numbers],"2":[...]},"end":[line numbers]}`;

/**
 * What the reader chose for a session, asked once: the whole game and the complete challenge beside it
 * share it (2026-12-05 review: the tight cut asked again, a second paid call whose title and ending could
 * differ from the whole game's).
 */
const chosenFor = new Map<string, ReturnType<typeof askColour>>();
function chooseColour(units: Unit[], events: SessionEvent[], names: { creator: string; cohost: string }, projectDir = ''): ReturnType<typeof askColour> {
  if (!getLlm() || !projectDir) return askColour(units, events, names);
  const key = JSON.stringify([projectDir, names, units.length, units.at(-1)?.endSec ?? 0, events.length]);
  if (!chosenFor.has(key)) chosenFor.set(key, askColour(units, events, names));
  return chosenFor.get(key)!;
}

/** Ask a reader which lines, beyond the moves, each item should keep. Null when there is no model or no usable answer. */
async function askColour(units: Unit[], events: SessionEvent[], names: { creator: string; cohost: string }): Promise<{ colour: Record<number, number[]>; title?: string; stake?: string } | null> {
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
      { role: 'system', content: ASK },
      { role: 'user', content: `${names.creator} is the creator and ${names.cohost} is the AI cohost.\n\n${blocks.join('\n\n')}\n\nTHE END\n${end.map(({ unit, i }) => line(unit, i)).join('\n') || '(the recording stops with the last item)'}` },
    ])
    .catch(() => null);
  const json = reply?.text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as { title?: string; stake?: string; items?: Record<string, number[]>; end?: number[] };
    const whole = (list: unknown) => (Array.isArray(list) ? list.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < units.length) : []);
    const colour: Record<number, number[]> = { 0: whole(parsed.end) };
    for (const [number, list] of Object.entries(parsed.items ?? {})) colour[Number(number)] = whole(list);
    return { colour, title: parsed.title, stake: parsed.stake };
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
    // A round longer than a Short is not cut down to one here: what to leave out of it is a choice of lines, not of where it starts and ends.
    if (playedSec > PLAYED_LIMIT_SEC) {
      notes.push(`${round.label} plays ${Math.round(playedSec)} s from its start to its result, longer than a Short, so it has no Short made by rule`);
      continue;
    }
    const title = round.creatorCard !== undefined
      ? `Can ${names.creator} guess ${round.creatorCard} before ${names.cohost} guesses ${round.cohostCard}?`
      : `Can ${round.guesser === 'cohost' ? names.cohost : names.creator} name the ${round.list}?`;
    out.push({ id: round.id, title: title.slice(0, 80), stake: 'Human vs AI', why: `${round.label}, whole, from its start to its result: ${Math.round(playedSec)} seconds as it plays.`, whole: true, strategy: challengeStrategy(playedSec, true), complete: true, playedSec: Math.round(playedSec * 10) / 10, units: round.units, beats });
  }
  return out;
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
async function playedBy(projectDir: string, timeline: Timeline, events: SessionEvent[]): Promise<PlayedSeconds | null> {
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

/**
 * The whole game as one Short, or null when the session is not a game that goes item by item (or stopped
 * too early to be one). Its id is `whole-game` on every run: whether a run builds it again in place or
 * beside a posted one as `-r<k>` is the stages' call (see produce.ts). (It was `whole-game-again` whenever
 * an edit of that name was on disk, so every run made another whole game and rendered it again.)
 */
export async function wholeGameMoment(projectDir: string, timeline: Timeline, names: { creator: string; cohost: string }, measure?: PlayedSeconds): Promise<Moment | null> {
  const { units, events } = await sessionUnits(projectDir, timeline);
  if (!gameItems(events) || !units.length) return null;
  const chosen = await chooseColour(units, events, names, projectDir);
  const played = measure ?? (await playedBy(projectDir, timeline, events)) ?? playedFromLines(units);
  // What is posted runs from the reader's first line to the first exchange after the last result (see
  // shortSpan), or the whole session for a game that has no such marks.
  const span = shortSpan(units, events);
  const first = span?.first ?? 0;
  const last = span?.last ?? units.length - 1;
  // One stretch from its first word to its last, never reaching into a line either side of it.
  const before = units[first - 1];
  const after = units[last + 1];
  const opens = Math.max(0, units[first]!.startSec - 0.4, before && before.endSec <= units[first]!.startSec ? before.endSec + 0.02 : 0);
  const closes = Math.max(units[last]!.endSec, Math.min(timeline.durationSec, units[last]!.endSec + 0.8, after && after.startSec >= units[last]!.endSec ? after.startSec - 0.02 : Infinity));
  let fitted: { plan: WholeGamePlan; beats: Cut[]; playedSec: number } | null = null;
  if (process.env.YAPPED_WHOLE !== 'tight') {
    // The game with its talk left in, as long as it needs: a game short enough to post whole is one
    // stretch, so nothing said is left out and only the dead air between lines goes (see cutsFromSpeech).
    const plan = planFullGame(units, events);
    if (plan && process.env.YAPPED_WHOLE !== 'lines') {
      const beats = [...withoutLines(units, { startSec: opens, endSec: closes }, plan.callTalk ?? []), ...(span?.coda !== undefined ? beatsFor(units, Array.from({ length: span.coda - span.codaFirst! + 1 }, (_, k) => span.codaFirst! + k), timeline) : [])];
      const playedSec = played(beats);
      if (playedSec <= PLAYED_LIMIT_SEC) fitted = { plan, beats, playedSec };
    }
    // A longer one is cut by line, the longest talk going first, until it plays inside the limit.
    if (!fitted && plan) fitted = toLength((limitSec) => {
      const less = planFullGame(units, events, limitSec);
      return less ? { plan: less, beats: beatsFor(units, less.kept, timeline) } : null;
    }, played, plan.sec);
  }
  if (!fitted) fitted = tightFit(units, events, chosen?.colour, played, timeline);
  if (!fitted || fitted.plan.kept.length < 6) return null;
  return wholeOf(projectDir, timeline, units, events, chosen, played, fitted, PLAYED_LIMIT_SEC, 'whole-game');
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

async function wholeOf(projectDir: string, timeline: Timeline, units: Unit[], events: SessionEvent[], chosen: Awaited<ReturnType<typeof chooseColour>>, played: PlayedSeconds, fitted: { plan: WholeGamePlan; beats: Cut[]; playedSec: number }, capSec: number, id: string): Promise<Moment> {
  const { plan } = fitted;
  let { beats, playedSec } = fitted;
  // The final board, held over the room once the last word is said (see holdBeat in autoedit.ts), when it
  // still plays inside the limit.
  // (Only over a board that is final: a game stopped part way, like cae512 on its fourth pick, has no
  // final board, and holding the unfinished one is dead air.)
  const game = gameItems(events)!;
  // (A ranking never says it is finished: its last item placed is its result.)
  const complete = game.items.every((item) => item.settled);
  const hold = complete ? await finalHold(projectDir, timeline, events, units, beats.at(-1)!.endSec) : null;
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
  return {
    id,
    // (No length in the title: the edit's own length can differ from the plan's by a few seconds.)
    title: (tight ? `${deckTitle}: every item, the fast cut` : chosen?.title || `${deckTitle}: the whole game`).slice(0, 80),
    stake: (chosen?.stake ?? '').slice(0, 30),
    // (As it plays, not the seconds of speech: the pauses the edit leaves are in it.)
    why: `${tight ? 'Every item, its moves, the first thing said once it goes and the whole ending,' : 'The whole game'} in ${Math.round(playedSec)} seconds as it plays: ${plan.items.length} items, about ${Math.round((plan.sec - endingSec) / plan.items.length)} seconds of talk each.${complete ? '' : ' The game stopped part way, so it is not a complete challenge.'}`,
    whole: true,
    strategy,
    complete,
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
export async function tightGameMoment(projectDir: string, timeline: Timeline, names: { creator: string; cohost: string }, measure?: PlayedSeconds): Promise<Moment | null> {
  const { units, events } = await sessionUnits(projectDir, timeline);
  const game = gameItems(events);
  if (!game || !units.length || !game.items.every((item) => item.settled)) return null;
  const chosen = await chooseColour(units, events, names, projectDir);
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
