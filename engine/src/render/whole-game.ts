import fs from 'node:fs';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { getLlm } from '../llm/llm.js';
import type { SessionEvent } from './autoedit.js';
import { beatsFor, sessionUnits, type Moment, type Unit } from './moments.js';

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
 * Where a Short ends, counted as it will play (rank 48, 2026-11-25). The reference auctions end a
 * median 7.6 s after the moderator's last line, and the muted drafts about eight seconds after their
 * last line read back; the card-on-the-head Shorts end 3 to 6 s after their last solve.
 */
const ENDS_WITHIN_SEC = 8;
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

type GameEvent = SessionEvent & { format?: string; item?: string; itemNumber?: number; title?: string; handOut?: boolean };

/** One item of the game: when it came up, when it was settled, and when the next one came. */
export interface ItemSpan {
  number: number;
  name: string;
  startSec: number;
  settledSec: number;
  endSec: number;
}

/** The game as its record has it: each item's stretch, and when it was over. */
export function gameItems(events: SessionEvent[]): { format: string; items: ItemSpan[]; finishedSec: number | null } | null {
  const game = (events as GameEvent[]).filter((event) => event.type === 'game' && typeof event.format === 'string');
  const format = game[0]?.format;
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
    if (Number.isNaN(item.settledSec)) item.settledSec = item.endSec;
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
 * Where a Short of a whole auction starts and ends, by the game's own record (rank 48, 2026-11-25),
 * as the first and last sentence it may keep.
 *
 * It starts on the reader's first line, which names the game and the first thing ("The first thing
 * going in your doomsday bunker is ..."): 65 of 80 reference auctions open on the moderator naming
 * the first thing, none on talk before it. The hello before it is for the call, not the video. (A
 * game the cohost reads itself opens the video on its own line, so that one starts where it did.)
 *
 * It ends within ENDS_WITHIN_SEC of the reader's last line, as it will play: in a build-off that is
 * "That's the auction." and the last beat after it (a claim, a tease, or nothing new after the last
 * thing handed out), in a mystery draft the last thing read back and the line or two after it. The
 * talk that goes on after a game (9 to 84 s after the last card in the real Who Am I sessions) is
 * the next conversation.
 *
 * Null for any other game: a ranking is cut as it always was.
 */
export function shortSpan(units: Unit[], events: SessionEvent[]): { first: number; last: number } | null {
  const game = gameItems(events);
  if (!game || game.format !== 'blind-auction' || !game.items.length || !units.length) return null;
  const reads = units.some((unit) => unit.speaker === 'producer');
  const opening = game.items[0]!;
  // (The reader names a thing a moment before the game says so, and an item's span already starts half a second early.)
  const firstRead = units.findIndex((unit) => unit.speaker === 'producer' && unit.startSec >= opening.startSec - 2 && unit.startSec < opening.startSec + 4);
  const first = !reads ? 0 : firstRead >= 0 ? firstRead : Math.max(0, units.findIndex((unit) => unit.startSec >= opening.startSec - 1.5));
  let last = units.length - 1;
  if (game.finishedSec !== null) {
    // The reader's last line once the game is over: its closing line, or the last thing read back.
    let closing = -1;
    units.forEach((unit, i) => {
      if (unit.speaker === 'producer' && unit.startSec >= game.finishedSec! - 1) closing = i;
    });
    const from = closing >= 0 ? units[closing]!.endSec : game.finishedSec;
    let before = -1;
    units.forEach((unit, i) => {
      if (unit.startSec < from) before = i;
    });
    last = Math.max(closing, before, lastWithin(units, from, ENDS_WITHIN_SEC));
  }
  return last >= first ? { first, last } : null;
}

const inSpan = (span: { first: number; last: number } | null, i: number) => !span || (i >= span.first && i <= span.last);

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
  if (game.finishedSec !== null) {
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
    const after = inside(closing ? closing.unit.startSec : game.finishedSec - 1, Infinity).filter((each) => !ending.includes(each.i));
    const picked = (colour[0] ?? []).filter((i) => after.some((each) => each.i === i));
    const lines = picked.length ? picked : (['cohost', 'creator'] as const).map((who) => after.find((each) => each.unit.speaker === who && usable(each))?.i).filter((i): i is number => i !== undefined);
    let room = ENDING_SEC - (closing ? seconds(closing.unit) : 0);
    for (const i of lines.slice(0, 2)) {
      if (seconds(units[i]!) > room) continue;
      ending.push(i);
      room -= seconds(units[i]!);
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
  const worth = (unit: Unit) => unit.speaker === 'producer' || isMove(unit) || (!FILLER.test(unit.text.trim()) && !NOT_A_LINE.test(unit.text.trim()));
  // (From the reader's first line to the game's last beat: see shortSpan.)
  const span = shortSpan(units, events);
  let kept = units.map((unit, i) => ({ unit, i })).filter(({ unit, i }) => worth(unit) && inSpan(span, i)).map(({ i }) => i);
  const total = () => kept.reduce((sum, i) => sum + seconds(units[i]!), 0);
  // Over the limit: the longest things said that are not moves or the reader go, longest first, each with the line that answered it.
  const droppable = () => kept.filter((i) => units[i]!.speaker !== 'producer' && !isMove(units[i]!)).sort((a, b) => seconds(units[b]!) - seconds(units[a]!));
  for (let guard = 0; total() > limitSec && guard < 200; guard++) {
    const longest = droppable()[0];
    if (longest === undefined) break;
    const answer = kept.find((i) => i > longest && units[i]!.speaker !== units[longest]!.speaker && units[i]!.speaker !== 'producer' && !isMove(units[i]!) && units[i]!.startSec - units[longest]!.endSec < 2.5);
    kept = kept.filter((i) => i !== longest && i !== answer);
  }
  if (kept.length < 6) return null;
  const items = game.items.map((item) => {
    const mine = kept.filter((i) => units[i]!.startSec >= item.startSec - 1.5 && units[i]!.startSec < item.endSec - 0.5);
    return { name: item.name, kept: mine, sec: mine.reduce((sum, i) => sum + seconds(units[i]!), 0) };
  });
  return { kept, items, ending: game.finishedSec === null ? [] : kept.filter((i) => units[i]!.startSec >= game.finishedSec! - 1), sec: total() };
}

const ASK = `You are cutting a whole party game between a creator and their AI cohost down to one fast Short of about eighty seconds: every item, about ten seconds each. The bids, passes and ranks are kept by rule already. Your job is the one or two OTHER lines per item that make it worth watching.

The best are, in this order: how a player feels the moment an item goes ("Damn it." "I wanted that." "Let's go."); a grudging word for the other one's good move; a short, funny reason for wanting the thing or a quick line about the thing itself; a short jab that lands. Short beats long: four to eight words. Never a speech, never a line that needs an earlier line to make sense, never a line that only repeats a bid.

For each item you are given its numbered lines. Choose at most two for each, best first, and at most two for THE END (a line each from the two players that closes the game: the boast, the sore loser, the last word). Choose none for an item where nothing is worth it.

Also write the title and the stake for the opening card.

Reply with JSON only:
{"title":"under 60 characters: a QUESTION a stranger would want to answer, about the most arguable pick in the game (\"Does Lord Farquaad solo???\" \"Is pickleball the greatest sport of all time???\"). Not a description of the game","stake":"two to four words, e.g. Human vs AI","items":{"1":[line numbers],"2":[...]},"end":[line numbers]}`;

/** Ask a reader which lines, beyond the moves, each item should keep. Null when there is no model or no usable answer. */
async function chooseColour(units: Unit[], events: SessionEvent[], names: { creator: string; cohost: string }): Promise<{ colour: Record<number, number[]>; title?: string; stake?: string } | null> {
  const llm = getLlm();
  const game = gameItems(events);
  if (!llm || !game) return null;
  const who = (unit: Unit) => (unit.speaker === 'cohost' ? names.cohost : unit.speaker === 'producer' ? 'Reader' : names.creator).toUpperCase();
  const line = (unit: Unit, i: number) => `[${i}] ${who(unit)}: ${unit.text}  (${seconds(unit).toFixed(1)}s)`;
  const blocks = game.items.map((item) => {
    const lines = units.map((unit, i) => ({ unit, i })).filter(({ unit }) => unit.startSec >= item.startSec - 1.5 && unit.startSec < item.endSec - 0.5);
    return `ITEM ${item.number}: ${item.name}\n${lines.map(({ unit, i }) => line(unit, i)).join('\n')}`;
  });
  const end = game.finishedSec === null ? [] : units.map((unit, i) => ({ unit, i })).filter(({ unit }) => unit.startSec >= game.finishedSec! - 1);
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
      const said = lastWithin(units, event.t, CARD_ENDS_WITHIN_SEC);
      const ends = said >= 0 ? Math.max(event.t + 0.5, units[said]!.endSec + 0.3) : event.t + 1;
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
 */
export async function turnMoments(projectDir: string, timeline: Timeline, names: { creator: string; cohost: string }): Promise<Moment[]> {
  const { units, events } = await sessionUnits(projectDir, timeline);
  const out: Moment[] = [];
  for (const card of cardShorts(units, events, timeline.durationSec)) {
    const who = card.guesser === 'creator' ? names.creator : names.cohost;
    let id = `who-${out.length + 1}-${card.guesser}`;
    while (fs.existsSync(path.join(projectDir, 'edits', `${id}.json`))) id = `${id}-again`;
    out.push({ id, title: `Can ${who} guess ${card.card}?`.slice(0, 80), stake: card.guesser === 'creator' ? 'Human guessing' : 'AI guessing', why: `${who}'s card, whole: ${Math.round(card.endSec - card.startSec)} seconds.`, whole: true, units: card.units, beats: [{ startSec: card.startSec, endSec: card.endSec }] });
  }
  return out;
}

/** The whole game as one Short, or null when the session is not a game that goes item by item (or stopped too early to be one). */
export async function wholeGameMoment(projectDir: string, timeline: Timeline, names: { creator: string; cohost: string }): Promise<Moment | null> {
  const { units, events } = await sessionUnits(projectDir, timeline);
  if (!gameItems(events)) return null;
  const chosen = await chooseColour(units, events, names);
  // The game with its talk left in, as long as it needs (YAPPED_WHOLE=tight asks for the fast cut instead).
  let plan = process.env.YAPPED_WHOLE === 'tight' ? null : planFullGame(units, events);
  // What is posted runs from the reader's first line to the game's last beat (see shortSpan), or the
  // whole session for a game that has no such marks.
  const span = shortSpan(units, events);
  const first = span?.first ?? 0;
  const last = span?.last ?? units.length - 1;
  // (About a quarter of a game is dead air, so one of up to four minutes fits a Short's three once it is out.)
  const everything = !!plan && process.env.YAPPED_WHOLE !== 'lines' && (span ? units[last]!.endSec - units[first]!.startSec : timeline.durationSec) <= 235;
  if (!plan) {
    plan = planWholeGame(units, events, chosen?.colour);
    // Never past what a Short of this kind runs to: ask for less until it fits.
    for (let target = TARGET_SEC - 10; plan && plan.sec > LONGEST_SEC && target >= 45; target -= 10) plan = planWholeGame(units, events, chosen?.colour, target);
  }
  if (!plan || plan.kept.length < 6) return null;
  const deckTitle = (events as GameEvent[]).find((event) => event.type === 'game' && event.title)?.title ?? 'The whole game';
  let id = 'whole-game';
  while (fs.existsSync(path.join(projectDir, 'edits', `${id}.json`))) id = `${id}-again`;
  return {
    id,
    title: (chosen?.title || `${deckTitle}: the whole game`).slice(0, 80),
    stake: (chosen?.stake ?? '').slice(0, 30),
    why: `The whole game in ${Math.round(plan.sec)} seconds: ${plan.items.length} items, about ${Math.round((plan.sec - plan.ending.reduce((sum, i) => sum + seconds(units[i]!), 0)) / plan.items.length)} seconds each.`,
    whole: true,
    units: plan.kept,
    // A game short enough to post whole is one stretch from its first word to its last: nothing said is
    // left out, and only the dead air between lines goes (see cutsFromSpeech). A longer one is cut by line.
    beats:
      everything && units.length
        ? [{ startSec: Math.max(0, units[first]!.startSec - 0.4), endSec: Math.min(timeline.durationSec, units[last]!.endSec + 0.8) }]
        : beatsFor(units, plan.kept, timeline),
  };
}
