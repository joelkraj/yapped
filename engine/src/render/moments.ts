import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Cut, Timeline } from '@yapped/shared';
import { tasteFileFor } from '../channels.js';
import { leftOut, ledgerLines, markedCount, readEditorial, touchesLeftOut, type Editorial } from '../editing/evidence.js';
import { editorialReasons, ESSENTIAL } from '../editing/review.js';
import { getLlm } from '../llm/llm.js';
import { withCohostLines, type SessionEvent } from './autoedit.js';
import { heat, signalNote, signalsFor, trackLevels } from './signals.js';
import { sessionSounds, sessionWords, type Word } from './words.js';

/** The model that reads a whole session and chooses what goes in a Short. It is asked a few times per session, so it can be a good one. */
export const PICKER_MODEL = process.env.YAPPED_MOMENT_MODEL ?? 'anthropic/claude-sonnet-5.5';
/** A cut the second reader scores below this, out of ten, is not made. */
const WORTH_POSTING = 6.5;
/** A Short cannot hide a weak opening, ending, or explanation behind one excellent score. */
const ESSENTIAL_SCORE = ESSENTIAL;

type Speaker = Word['speaker'];

type PickerGameEvent = SessionEvent & {
  format?: string;
  item?: string;
  budgets?: unknown;
  lineups?: unknown;
  boards?: unknown;
  placed?: unknown;
  secrets?: unknown;
  lastResult?: { winner?: unknown; item?: unknown } | null;
};

export type PickerGameBeatKind = 'auction-sale' | 'ranking-lock' | 'round-win' | 'round-reveal' | 'legacy-result';

/** One game-result sound, translated into what it meant in that format. */
export interface PickerGameBeat {
  t: number;
  kind: PickerGameBeatKind;
  text: string;
  /** Only a real round win is evidence for the picker's "round won here" signal. */
  roundWon: boolean;
}

/**
 * Old recordings used one cash-register sound for every kind of committed game beat. Recover the
 * meaning from the latest full game state. Auction logs historically omitted `format`, so their
 * budgets/lineups are also treated as a format marker.
 */
function gameFormat(event: PickerGameEvent | null): string | null {
  if (!event) return null;
  if (typeof event.format === 'string') return event.format;
  if (event.budgets || event.lineups) return 'blind-auction';
  if (event.boards || event.placed) return 'blind-ranking';
  if (event.cards) return 'who-am-i';
  return null;
}

function isGameState(event: PickerGameEvent): boolean {
  return event.type === 'game' && (typeof event.phase === 'string' || gameFormat(event) !== null);
}

/** Classify semantic result sounds, plus the overloaded `sale` used by historical logs. */
export function pickerGameBeats(events: SessionEvent[]): PickerGameBeat[] {
  const all = events as PickerGameEvent[];
  const beats: PickerGameBeat[] = [];
  let state: PickerGameEvent | null = null;

  for (let i = 0; i < all.length; i++) {
    const event = all[i]!;
    if (isGameState(event)) state = event;
    if (event.type !== 'sound' || (event.name !== 'sale' && event.name !== 'lock' && event.name !== 'win' && event.name !== 'reveal')) continue;

    // Games publish their settled state immediately after the sound. It adds the winner/item detail,
    // while the state before the sound remains the source of the format for sparse historical logs.
    const after = all.slice(i + 1).find((candidate) => isGameState(candidate) && candidate.t - event.t <= 1) ?? null;
    const format = gameFormat(state) ?? gameFormat(after);
    const settled = after && (!format || gameFormat(after) === format) ? after : null;
    const item = typeof settled?.lastResult?.item === 'string' ? settled.lastResult.item : typeof state?.item === 'string' ? state.item : null;

    // New logs name these result sounds by meaning, so they remain useful even if their surrounding
    // game state is sparse. The format checks below keep old `sale`-only recordings working.
    if (format === 'top-ten') {
      // Guess the Top 10: a name going up on the list, a list ending short, or a clean sweep of it.
      const who = (settled ?? state)?.guesser === 'cohost' ? 'the cohost' : 'the creator';
      if (event.name === 'lock') beats.push({ t: event.t, kind: 'ranking-lock', text: `--- a name ${who} guessed was on the list and went up at its place ---`, roundWon: false });
      else if (event.name === 'win') beats.push({ t: event.t, kind: 'round-win', text: `--- ${who} found the whole list ---`, roundWon: true });
      else beats.push({ t: event.t, kind: 'round-reveal', text: `--- the list ended for ${who} with some of it not found; the rest was revealed ---`, roundWon: false });
      continue;
    }
    if (event.name === 'lock' || (event.name === 'sale' && (format === 'blind-ranking' || (!format && state?.phase === 'placing')))) {
      beats.push({ t: event.t, kind: 'ranking-lock', text: `--- ${item ?? 'the current item'} was locked into both rankings ---`, roundWon: false });
      continue;
    }

    if (event.name === 'reveal') {
      const hidden = format === 'who-am-i' ? 'cards' : format === 'guess-number' ? 'numbers' : 'secrets';
      beats.push({ t: event.t, kind: 'round-reveal', text: `--- the round ended with no winner; the ${hidden} were revealed ---`, roundWon: false });
      continue;
    }

    const roundGame = format === 'who-am-i' || format === 'scale-battle' || format === 'guess-number' || (!format && (state?.phase === 'asking' || state?.phase === 'guessing'));
    if (event.name === 'win' || (event.name === 'sale' && roundGame)) {
      const hasWinner = settled?.lastResult && Object.prototype.hasOwnProperty.call(settled.lastResult, 'winner');
      if (hasWinner && settled!.lastResult!.winner == null) {
        const hidden = format === 'who-am-i' ? 'cards' : format === 'guess-number' ? 'numbers' : 'secrets';
        beats.push({ t: event.t, kind: 'round-reveal', text: `--- the round ended with no winner; the ${hidden} were revealed ---`, roundWon: false });
      } else {
        const result = format === 'who-am-i' ? 'a card was guessed correctly' : format === 'guess-number' ? 'the exact number was guessed' : format === 'scale-battle' ? 'a secret was guessed correctly' : null;
        beats.push({ t: event.t, kind: 'round-win', text: result ? `--- ${result}: the round is won ---` : '--- the round is won ---', roundWon: true });
      }
      continue;
    }

    if (format === 'blind-auction' || (!format && state?.phase === 'bidding')) {
      beats.push({ t: event.t, kind: 'auction-sale', text: `--- ${item ? `${item} was sold` : 'an item was sold'} in the auction ---`, roundWon: false });
      continue;
    }

    // A very old/sparse log may contain only the sound. Keep its former meaning so old projects still
    // produce the same clips; new logs with state take one of the precise branches above.
    beats.push({ t: event.t, kind: 'legacy-result', text: '--- a card was guessed correctly: the round is won ---', roundWon: true });
  }
  return beats;
}

/** One sentence of the session: the smallest piece a Short can keep or drop. */
export interface Unit {
  speaker: Speaker;
  startSec: number;
  endSec: number;
  text: string;
  /** Its words with their timings, so a cut can start on the right one. */
  words?: Word[];
}

/** A Short the picker proposes. */
/**
 * The three kinds of Short a session is cut into (2026-12-05). A MOMENT is one exchange that stands on its
 * own with what started it. A COMPLETE CHALLENGE is one round, list or whole game from its start to its
 * result and the reaction to it, up to 100 s, the length of the reference channel's whole-game Shorts. An
 * EXTENDED CHALLENGE is the same with its talk left in, 100 to 175 s. The seconds are a guide: a challenge
 * is called complete only when its start and its result are both in the cut, whatever it runs to, and no
 * payoff is cut to make a band.
 *
 * (2026-12-07, Joel: "the clips can run to 3 mins", "we cut context that made the game and banter work".
 * A moment runs 15 to 175 s, as long as its context needs, and a complete challenge from 30 s: a short
 * round played whole is one. They were 15 to 45 and 60 to 100.)
 */
export type ShortStrategy = 'moment' | 'complete-challenge' | 'extended-challenge';
export const STRATEGY_SEC: Record<ShortStrategy, { fromSec: number; toSec: number }> = {
  moment: { fromSec: 15, toSec: 175 },
  'complete-challenge': { fromSec: 30, toSec: 100 },
  'extended-challenge': { fromSec: 100, toSec: 175 },
};
/** A challenge that plays longer than this is an extended one. */
export const COMPLETE_CHALLENGE_SEC = 100;

export interface Moment {
  id: string;
  title: string;
  /** A few words under the game's name in the opening title: what is at stake. */
  stake: string;
  why: string;
  /** What the second reader made of it: marks out of ten, and what it changed. (`premise` and `coherent` from 2026-12-04.) */
  review?: { hook: number; payoff: number; clarity: number; conflict: number; premise?: number; coherent?: number; note: string };
  /** Whether the second reader would post it at all. */
  post?: boolean;
  /** How many of its sentences fall inside something the creator marked during the recording. */
  marked?: number;
  /** The sentences it is made of, by number, after repairs. */
  units: number[];
  /** How many of its lines the audio and the game mark as hot (two or more signals agreeing). */
  hot?: number;
  /** What the cohost was reminded of from earlier sessions just before a line in this cut, if anything. */
  memories?: string[];
  /** The reviewer's marks did not clear the bar for posting. Kept and shown, ranked under the ones that did. */
  belowBar?: boolean;
  /** The whole game cut down to one Short, not a moment out of it. No reviewer has marked it. */
  whole?: boolean;
  /** Where in a long show it was found: the segment and the windows that proposed it (see editing/long-select.ts). */
  source?: { segmentId: string; windows: string[] };
  /** Which of the three kinds it is. Set by the rules that build it, or what the picker said, which produce() checks against the game's record. */
  strategy?: ShortStrategy;
  /** Whether the challenge it shows reached its result: a game the session stopped part way is never a complete challenge. */
  complete?: boolean;
  /** How long it plays, when the rules that built it measured that. */
  playedSec?: number;
  /** A game or round too long for one Short is cut into parts of whole items: this is part `part` of `parts`. */
  part?: number;
  parts?: number;
  /**
   * What withContext (whole-game.ts) did to a picked moment: the lines put back inside it, the lines of
   * context put in before it, how long it then plays, and whether that is past what a Short runs to (such
   * a moment is not cut short to fit: it does not stand within three minutes with the context it needs).
   */
  context?: { restored: number[]; opened: number[]; playedSec: number; tooLong: boolean };
  beats: Cut[];
}

type EditorialReview = NonNullable<Moment['review']>;

export const isStrategy = (value: unknown): value is ShortStrategy => typeof value === 'string' && value in STRATEGY_SEC;

/** The release gate is deliberately fail-closed: both the reviewer and the scores must approve. */
export function passesEditorialGate(review: EditorialReview, post: boolean | undefined): boolean {
  const scores = [review.hook, review.payoff, review.clarity, review.conflict];
  const mark = (review.hook + review.payoff + review.clarity + review.conflict) / 4;
  return post === true
    && scores.every((score) => Number.isFinite(score) && score >= 0 && score <= 10)
    && mark >= WORTH_POSTING
    && review.hook >= ESSENTIAL_SCORE
    && review.payoff >= ESSENTIAL_SCORE
    && review.clarity >= ESSENTIAL_SCORE
    // Asked for since 2026-12-04: whether a stranger gets the premise, and whether the exchange holds together.
    && (review.premise === undefined || review.premise >= ESSENTIAL_SCORE)
    && (review.coherent === undefined || review.coherent >= ESSENTIAL_SCORE);
}

/**
 * The high bar a picked moment clears to be offered as a Short of its own (2026-12-07, Joel: "the banter
 * or specific part of the game can make solo edits if it is absolutely a great clip"; "Don't offer
 * below-bar picks"). The game itself is the Short; a moment out of it is offered beside it only when the
 * reviewer would post it alone: hook and payoff both GREAT_HOOK / GREAT_PAYOFF or more and the mean of
 * hook, payoff, clarity and conflict GREAT_MEAN or more; or when the creator marked it while recording and
 * hook and payoff are both MARKED_MIN or more. It must still pass the release gate (passesEditorialGate).
 * These are constants, not settings: the bar is the editor's, not a dial.
 */
export const GREAT_HOOK = 8;
export const GREAT_PAYOFF = 8;
export const GREAT_MEAN = 7.5;
export const MARKED_MIN = 7;
/** A solo moment whose played lines are this much inside one offered game Short is a near-copy of it. */
export const SAME_STRETCH_SHARE = 0.8;

/**
 * Why a picked moment is not great enough to stand alone, in plain words, or null when it is (see
 * GREAT_HOOK). Judged on the stored marks only: no model is asked.
 */
export function whyNotGreat(moment: Pick<Moment, 'review' | 'post' | 'marked' | 'belowBar'>): string | null {
  const r = moment.review;
  if (!r) return 'no reviewer marks: a solo moment needs the reviewer to mark it 8 or more for hook and payoff';
  if (!passesEditorialGate(r, moment.post ?? !moment.belowBar)) {
    const reasons = editorialReasons(r, moment.post ?? !moment.belowBar);
    return `below the reviewer's bar to post${reasons.length ? ` (${reasons.join('; ')})` : ''}`;
  }
  const mean = (r.hook + r.payoff + r.clarity + r.conflict) / 4;
  if (r.hook >= GREAT_HOOK && r.payoff >= GREAT_PAYOFF && mean >= GREAT_MEAN) return null;
  if ((moment.marked ?? 0) > 0 && r.hook >= MARKED_MIN && r.payoff >= MARKED_MIN) return null;
  if (r.hook >= GREAT_HOOK && r.payoff >= GREAT_PAYOFF) return `the mean of hook, payoff, clarity and conflict is ${round1(mean)}: a solo moment needs ${GREAT_MEAN}`;
  return `hook ${r.hook} and payoff ${r.payoff}: a solo moment needs ${GREAT_HOOK} and ${GREAT_PAYOFF}${(moment.marked ?? 0) > 0 ? `, or ${MARKED_MIN} and ${MARKED_MIN} when the creator marked it` : ''}`;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * What a moment opens on without the line it needs before it, or null: an answer whose question (the other
 * player's, ended within two seconds) is left out, or a reaction to a reader's line (ended within six
 * seconds) that is left out. The same checks withContext makes when it puts those lines in, made again on
 * the moment as it will be built: a moment that still fails them does not stand on its own.
 */
export function missingContext(moment: Pick<Moment, 'beats'>, units: Unit[]): string | null {
  const kept = linesIn(moment.beats, units);
  if (!kept.length) return null;
  const first = kept[0]!;
  const line = units[first]!;
  if (line.speaker === 'producer') return null;
  const off = new Set(setOrCallTalk(units));
  let j = first - 1;
  while (j >= 0 && (off.has(j) || units[j]!.endSec > line.startSec + 0.3)) j--;
  const before = units[j];
  if (before && before.speaker !== line.speaker && before.speaker !== 'producer' && asks(before) && line.startSec - before.endSec <= 2) return `it opens on an answer to a question it leaves out ("${before.text.trim().slice(0, 60)}")`;
  const reader = units.findIndex((unit, i) => i < first && unit.speaker === 'producer' && unit.endSec <= line.startSec + 0.3 && line.startSec - unit.endSec <= 6);
  if (reader >= 0) return `it opens on a reaction to the reader's line it leaves out ("${units[reader]!.text.trim().slice(0, 60)}")`;
  return null;
}

/** The lines (by number) whose middle plays inside the beats, in order: what a cut is heard to hold. */
const linesIn = (beats: Cut[], units: Unit[]) => units.map((unit, i) => ({ mid: (unit.startSec + unit.endSec) / 2, i })).filter(({ mid }) => beats.some((b) => mid >= b.startSec && mid <= b.endSec)).map(({ i }) => i);

/** How much of a moment plays inside the given beats (0 to 1): by its lines' seconds, or by its own seconds when it holds no line. */
export function shareInside(moment: Pick<Moment, 'beats'>, units: Unit[], beats: Cut[]): number {
  const inside = (from: number, to: number) => beats.reduce((sum, b) => sum + Math.max(0, Math.min(to, b.endSec) - Math.max(from, b.startSec)), 0);
  const lines = linesIn(moment.beats, units).map((i) => units[i]!);
  if (!lines.length) {
    const total = moment.beats.reduce((sum, b) => sum + Math.max(0, b.endSec - b.startSec), 0);
    return total ? moment.beats.reduce((sum, b) => sum + inside(b.startSec, b.endSec), 0) / total : 0;
  }
  const mid = (unit: Unit) => (unit.startSec + unit.endSec) / 2;
  const sec = (unit: Unit) => Math.max(0.01, unit.endSec - unit.startSec);
  const total = lines.reduce((sum, unit) => sum + sec(unit), 0);
  return lines.filter((unit) => beats.some((b) => mid(unit) >= b.startSec && mid(unit) <= b.endSec)).reduce((sum, unit) => sum + sec(unit), 0) / total;
}

/**
 * Whether a picked moment is offered as a Short of its own, or held, and why (2026-12-07). Offered only when
 * it is great (whyNotGreat), stands within three minutes with the context it needs (withContext's
 * `context.tooLong`, and missingContext), and is not a near-copy of an offered game Short or part (its lines
 * SAME_STRETCH_SHARE or more inside one). A solo edit of one part of a game is allowed; a copy is not.
 */
export function soloVerdict(moment: Moment, units: Unit[], games: { id?: string; title: string; beats: Cut[] }[]): { offered: true } | { offered: false; why: string; copyOf?: string } {
  const great = whyNotGreat(moment);
  if (great) return { offered: false, why: great };
  if (moment.context?.tooLong) return { offered: false, why: `it does not stand within three minutes with the context it needs (it plays ${Math.round(moment.context.playedSec)} s with it)` };
  const missing = missingContext(moment, units);
  if (missing) return { offered: false, why: missing };
  const copy = games.find((game) => shareInside(moment, units, game.beats) >= SAME_STRETCH_SHARE);
  // (`copyOf` names the game Short: if that one is held after all, for a technical fault found once it is
  // built, the moment is no copy of anything offered, and produce() makes it after all.)
  if (copy) return { offered: false, why: `it is mostly the same stretch as "${copy.title}", which is offered whole`, ...(copy.id ? { copyOf: copy.id } : {}) };
  return { offered: true };
}

const FILLER = /^(?:(?:um+|uh+|er+|hm+|oh|so|and|like|okay|ok|all right|alright|well|i mean|you know)\b[\s,.…-]*)+$/i;
const BARE_ANSWER = /^(?:yes|yeah|yep|yup|no|nope|nah|kind of|sort of|sometimes|part|wrong|correct|wrong guess)[\s,.!…-]*(?:uh+|um+)?[\s,.!…-]*$/i;
/**
 * Asking for the game to move on: dealing, the next round, a button. "Deal." said as the answer to a bid
 * is a move, not this (7506d8's whole game, 2026-12-07 cut audit): only "deal the cards" or "new deal" is.
 */
export const HOUSEKEEPING = /\b(deal (?:the |some )?(?:new )?cards|new deal|new cards|next round|put the cards|press the button|click the|round (?:two|three|four|five))\b/i;
export const asks = (unit: Unit) => /\?["']?$/.test(unit.text.trim());

/**
 * Talk about the set said during a game, which a kept stretch leaves out wherever it is: the mic, a glitch
 * for the developer, the lag. Not "connection" or "see you", which turn up in the game's own banter
 * (41a022's "I'll be the guy who sits in the dark with a dead connection", 731f3d's "Let's see you try to
 * keep up", 2026-12-05 review).
 */
export const SET_TALK = /\b(?:mic|microphone|can you hear|hear me|glitch(?:es)?|bug|developer|coder|lag(?:gy|ging)?|sluggish|fix this|screenshot)\b/i;

/** Talk about the call, not the game: whether they can hear each other, a greeting. */
export const CALL_TALK = /\b(?:lost you|are you there|you there\?|hear you|how'?s it going|wa ?alaikum|assalam)/i;

const NUMBER = /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|first|second|third|fourth|fifth|last)\b/i;
const GIVES_UP = /\b(?:take it|pass|all yours|it'?s yours|you can have|have it|keep it|i'?m out)\b/i;

/** A bid, a pass or a rank said out loud. */
export const isMove = (unit: Unit) => unit.speaker !== 'producer' && (NUMBER.test(unit.text) || GIVES_UP.test(unit.text));

const wordCount = (unit: Unit) => unit.text.trim().split(/\s+/).filter(Boolean).length;
const namesSet = (unit: Unit) => SET_TALK.test(unit.text) || CALL_TALK.test(unit.text);

/**
 * The lines a kept stretch still leaves out (2026-12-07, Joel: "a lot of words are cut out"): talk about the
 * set or the call, and what goes with it. A line that names the set or the call ("note for the developer,
 * we got to look into a bug", f9340e, even with a number in it); a line of a word or two said within three
 * seconds of such a line by the same one ("Hello." beside "Are you there?"); and a line said wholly under
 * the other one's set or call talk, answering it ("Go ahead, I'm listening."). A move (a bid, a pass, a
 * rank) is never taken for the second or third: "Deal." and "Five." are the game. Nothing else goes: a
 * "Yeah.", an "okay" or a "next one" belongs to the exchange, and the edit keeps it short by closing the
 * silence around it. Dead air is the edit's to take out (see cutsFromSpeech).
 */
export function setOrCallTalk(units: Unit[]): number[] {
  const call = (i: number) => {
    const unit = units[i]!;
    if (unit.speaker === 'producer') return false;
    if (namesSet(unit)) return true;
    if (isMove(unit)) return false;
    if (units.some((other, j) => j !== i && other.speaker !== unit.speaker && other.speaker !== 'producer' && other.startSec <= unit.startSec && other.endSec >= unit.endSec && namesSet(other))) return true;
    const near = (j: number) => units[j] && units[j]!.speaker === unit.speaker && Math.abs(units[j]!.startSec - unit.startSec) < 3 && namesSet(units[j]!);
    return wordCount(unit) <= 2 && (near(i - 1) || near(i + 1) || near(i - 2) || near(i + 2));
  };
  return units.map((_, i) => i).filter(call);
}

/** How long after a reminder the cohost's lines are taken to be using it. */
const MEMORY_REACH_SEC = 25;

/**
 * What the cohost was reminded of from earlier sessions, and when. A viewer of a Short was not there
 * for those, so the editors are told which lines may lean on them.
 */
export function memoryNotes(events: SessionEvent[], cohost: string): { t: number; text: string; memory: string }[] {
  const out: { t: number; text: string; memory: string }[] = [];
  for (const event of events as (SessionEvent & { text?: string; texts?: string[] })[]) {
    if (event.type === 'memory' && event.text) out.push({ t: event.t, memory: event.text, text: `--- ${cohost} is privately reminded of something from an EARLIER session, which the viewer has not seen: "${event.text}" ---` });
    if (event.type === 'memory-opening' && event.texts?.length) out.push({ t: event.t, memory: '', text: `--- ${cohost} came into this session remembering, from EARLIER sessions the viewer has not seen: ${event.texts.map((text) => `"${text}"`).join(' ')} ---` });
  }
  return out;
}

/** The memories a cut leans on: those the cohost was reminded of shortly before one of its kept lines. */
export function memoriesIn(units: Unit[], kept: number[], reminders: { t: number; memory: string }[]): string[] {
  return reminders.filter((r) => r.memory && kept.some((i) => units[i]!.speaker === 'cohost' && units[i]!.startSec >= r.t - 1 && units[i]!.startSec - r.t < MEMORY_REACH_SEC)).map((r) => r.memory);
}

/**
 * The session as numbered sentences, in the order they were said.
 *
 * A sentence that touches a stretch the creator left out, or a take they flagged as bad, is not among
 * them: nothing chooses it, so no cut or title is built on it (the cutter takes the stretches out again,
 * in case a cut reaches into one by its edges).
 */
export async function sessionUnits(projectDir: string, timeline: Timeline): Promise<{ units: Unit[]; events: SessionEvent[]; editorial: Editorial }> {
  const events = (await fsp.readFile(path.join(projectDir, timeline.events ?? 'events/session.jsonl'), 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SessionEvent);
  const words = withCohostLines(await sessionWords(projectDir, timeline), events).filter((word) => !word.text.endsWith('-'));
  const units: Unit[] = [];
  for (const speaker of ['creator', 'cohost', 'producer'] as Speaker[]) {
    let open: Unit | null = null;
    let last: Word | null = null;
    for (const word of words.filter((each) => each.speaker === speaker)) {
      if (open && last && word.startSec - last.endSec < 0.9 && !/[.?!…]["']?$/.test(last.text)) {
        open.text += ` ${word.text}`;
        open.endSec = word.endSec;
        open.words!.push(word);
      } else {
        open = { speaker, startSec: word.startSec, endSec: word.endSec, text: word.text, words: [word] };
        units.push(open);
      }
      last = word;
    }
  }
  const editorial = await readEditorial(projectDir, events as never, timeline.durationSec);
  const out = leftOut(editorial);
  return { units: units.filter((unit) => !touchesLeftOut(unit, out)).sort((a, b) => a.startSec - b.startSec), events, editorial };
}

/**
 * Make a chosen set of sentences hold together, by rule. A model choosing lines makes the same few
 * mistakes however it is asked: it keeps a question and drops the answer, keeps a reaction and drops
 * what it reacts to, leaves "um" in, and ends on someone asking for the next round.
 *
 * `keepInside` (a Short's picks since 2026-12-07): nothing is taken out from inside the cut, a "Yeah." or
 * a bare "No." included; only its opening and its end are trimmed (housekeeping, filler, an answer to a
 * question it does not have, a question nobody answers). A long recording's windows still use the rule
 * before (see editing/long-select.ts).
 */
export function repair(units: Unit[], chosen: number[], opts: { keepInside?: boolean } = {}): number[] {
  const keep = new Set(chosen.filter((i) => i >= 0 && i < units.length));
  const other = (i: number, step: 1 | -1, within: number): number => {
    for (let j = i + step; j >= 0 && j < units.length; j += step) {
      const gap = step === 1 ? units[j]!.startSec - units[i]!.endSec : units[i]!.startSec - units[j]!.endSec;
      if (gap > within) break;
      if (units[j]!.speaker !== units[i]!.speaker && !FILLER.test(units[j]!.text)) return j;
    }
    return -1;
  };
  if (!opts.keepInside) for (const i of [...keep]) if (FILLER.test(units[i]!.text)) keep.delete(i);
  // A question keeps its answer, and an answer keeps its question.
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (asks(units[i]!)) {
      const answer = other(i, 1, 10);
      if (answer >= 0) keep.add(answer);
    }
    if (BARE_ANSWER.test(units[i]!.text)) {
      const question = other(i, -1, 12);
      if (question >= 0 && asks(units[question]!)) keep.add(question);
      else if (!opts.keepInside && (question < 0 || !keep.has(question))) keep.delete(i);
    }
  }
  const ordered = () => [...keep].sort((a, b) => a - b);
  // A reply keeps what it replies to. Thinning one side of an argument leaves the other talking to
  // itself: where a kept line was said straight after the other speaker, their last sentence stays.
  for (const i of ordered().slice(1)) {
    const before = units[i - 1];
    if (!before || before.speaker === units[i]!.speaker || keep.has(i - 1)) continue;
    if (units[i]!.startSec - before.endSec < 6 && !FILLER.test(before.text) && !HOUSEKEEPING.test(before.text)) keep.add(i - 1);
  }
  // It opens on something being asked or claimed, never on the tail of an earlier exchange (nor, keeping
  // the inside whole, on a grunt).
  while (keep.size && ((BARE_ANSWER.test(units[ordered()[0]!]!.text) && !keep.has(other(ordered()[0]!, -1, 12))) || (opts.keepInside && FILLER.test(units[ordered()[0]!]!.text)))) keep.delete(ordered()[0]!);
  // It does not stop halfway through a thought: a last line that trails off on a comma takes the rest of
  // what that speaker said straight after.
  for (let guard = 0; guard < 3 && keep.size; guard++) {
    const last = ordered().at(-1)!;
    const next = units.findIndex((unit, j) => j > last && unit.speaker === units[last]!.speaker);
    if (!/,["']?$/.test(units[last]!.text.trim()) || next < 0 || units[next]!.startSec - units[last]!.endSec > 3 || HOUSEKEEPING.test(units[next]!.text)) break;
    keep.add(next);
  }
  // It does not end on housekeeping, or on a question nobody answers.
  for (let guard = 0; guard < 6 && keep.size; guard++) {
    const last = ordered().at(-1)!;
    if (HOUSEKEEPING.test(units[last]!.text) || FILLER.test(units[last]!.text) || (asks(units[last]!) && other(last, 1, 10) < 0)) keep.delete(last);
    else break;
  }
  if (!opts.keepInside || keep.size < 2) return ordered();
  // Every line between the first and the last kept is kept, apart from talk about the set or the call.
  const sorted = ordered();
  const a2 = new Set(setOrCallTalk(units));
  for (let i = sorted[0]!; i <= sorted.at(-1)!; i++) if (!a2.has(i)) keep.add(i);
  return ordered();
}

/** Where the creator's verdicts on earlier cuts are kept: one per line, newest last. */
export const tasteFile = tasteFileFor('main');

export interface Verdict {
  good: boolean;
  why: string;
  title: string;
  script: string[];
}

/** A verdict on a finished edit: the cut as it was heard, each speaker's caption cards joined back into lines. */
export function verdictFor(edit: { title: string; captions: { text: string; speaker?: string }[]; names?: { creator: string; cohost: string } }, good: boolean, why = ''): Verdict {
  const script: string[] = [];
  let last = '';
  for (const cap of edit.captions) {
    const who = (cap.speaker === 'cohost' ? edit.names?.cohost : cap.speaker === 'producer' ? 'Producer' : (edit.names?.creator ?? cap.speaker)) ?? '';
    if (who === last) script[script.length - 1] += ` ${cap.text}`;
    else script.push(`${who.toUpperCase()}: ${cap.text}`);
    last = who;
  }
  return { good, why, title: edit.title, script };
}

/** Remember a verdict for the next time the picker runs. */
export async function addVerdict(verdict: Verdict, channel = 'main') {
  const file = tasteFileFor(channel);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.appendFile(file, `${JSON.stringify(verdict)}
`);
}

/** What the creator thought of earlier cuts, as something the picker can learn their taste from. */
export function taste(channel: string): string {
  const tasteFile = tasteFileFor(channel);
  if (!fs.existsSync(tasteFile)) return '';
  const verdicts = fs
    .readFileSync(tasteFile, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Verdict)
    .slice(-10);
  if (!verdicts.length) return '';
  const NL = String.fromCharCode(10);
  const shown = verdicts.map((verdict) => [`${verdict.good ? 'POSTED' : 'REJECTED'}: "${verdict.title}"${verdict.why ? `. The creator said: ${verdict.why}` : ''}`, ...verdict.script.slice(0, 14).map((line) => `  ${line}`)].join(NL));
  return [
    '',
    '',
    'The creator has judged earlier cuts from this show. Their taste outranks every rule above: find more like the ones they posted, and do not repeat what they rejected.',
    shown.join(NL + NL),
  ].join(NL);
}

const DANGLING = /^(so|and|but|then|because|cause|like|anyway|um+|uh+)[,.…]?$/i;

/** When a sentence should start if it opens a stretch: past any word that only links back to what came before. */
export function openingWord(unit: Unit): number {
  const words = unit.words ?? [];
  let i = 0;
  while (i < words.length - 2 && i < 2 && DANGLING.test(words[i]!.text)) i++;
  return words[i]?.startSec ?? unit.startSec;
}

/** The stretches of the session a set of sentences covers. Sentences said back to back become one stretch. */
export function beatsFor(units: Unit[], kept: number[], timeline: Timeline): Cut[] {
  const beats: Cut[] = [];
  for (const i of kept) {
    const unit = units[i]!;
    // Never reach into a neighbour that was dropped: the same speaker's next sentence can start almost at once.
    const before = units.slice(0, i).filter((each) => each.speaker === unit.speaker).at(-1);
    const after = units.slice(i + 1).find((each) => each.speaker === unit.speaker);
    const open = beats.at(-1);
    // A stretch never opens on a word that hangs off something cut away: "so", "and", "but".
    let first = unit.startSec;
    if (!open || first - open.endSec >= 0.5) first = openingWord(unit);
    const startSec = Math.max(0, first - 0.15, before ? before.endSec + 0.02 : 0);
    const endSec = Math.min(timeline.durationSec, unit.endSec + 0.3, after ? Math.max(unit.endSec, after.startSec - 0.02) : Infinity);
    if (open && startSec - open.endSec < 0.5) open.endSec = Math.max(open.endSec, endSec);
    else beats.push({ startSec, endSec });
  }
  return beats;
}

export const PICK = `You are the editor of a YouTube Shorts channel. The footage is one recorded session of a party game between a creator and their AI cohost, who talk, play and argue, conducted by a brief off-camera producer voice. You are given the whole session as numbered sentences, with the game's own events between them. Find the Shorts in it.

What a Short is. One self-contained piece of the session that a stranger scrolling past, with no context, understands in two seconds and watches to the end. The viewer sees both players' cards on screen the whole time, so they always know more than the players do: the fun is watching someone be confidently wrong, or get it.

What makes people watch to the end and send it to someone (this is what you are selecting for):
- CONFLICT WITH A SIDE TO TAKE. A real disagreement where each of them gives reasons and neither backs down, about something the viewer has an opinion on ("can Thanos fly"). The viewer picks a side and wants to see who folds. This is the strongest material there is.
- A PAYOFF THAT WAS SET UP. A wrong answer earlier that comes back; a boast followed by a loss; a guess that lands. The setup and the payoff must both be in the cut.
- THE AI BEING A CHARACTER. The cohost being petty, stubborn, caught out, sore about losing, or wrong and certain. The creator calling it out.
- A LINE PEOPLE WOULD QUOTE. If the best line of the session is in it, it is probably a Short.
What does not travel: a round that simply goes question, answer, question, answer and ends; the creator ranting with nothing coming back; anything about the software or the buttons unless it is clearly a joke that lands; swearing for its own sake.

How to cut one:
- OPEN on the line that sets up the conflict or the round: a question, a claim, a guess. Never a greeting, an explanation, filler, or an answer to something the viewer did not hear.
- If the argument or the payoff is about something said earlier (an answer given two minutes before), that earlier question and answer is the opening of the Short, however far back it is. Reach back for it.
- Then only what is needed, in order. Skip sentences freely: a dull exchange in the middle goes. But every answer kept has its question kept, every reaction has the thing it reacts to, and if a guess is in, its answer is in.
- END on the strongest line: the punchline, the win, the last word of the argument. Stop there. Do not let it trail into a weaker line, a question nobody answers, or anyone asking for the next round.
- Length follows the content. An argument is twenty to sixty seconds of talking. A whole round only if every exchange in it earns its place. Never pad.
- Each Short is one of three kinds; say which. A MOMENT is one exchange that stands on its own, about 15 to 45 seconds. A COMPLETE CHALLENGE is one whole round (a card guessed, a list, the whole game) from the line that starts it to its result and the first reaction to that, about 60 to 100 seconds. An EXTENDED CHALLENGE is the same with more of its talk left in, about 100 to 175 seconds. Call a Short a challenge only if both its start and its result are in it; a part of a round is a moment. Never cut a payoff to make a length.
- A note may say the cohost is reminded of something from an EARLIER session. The viewer never saw that session. A line that brings it up belongs in a Short only if the line itself says what happened ("last time you paid nine dollars for anchovies"), in which case it is good material: a grudge with history. If it only points at it ("like last time", a nickname, an in-joke), leave that line and what answers it out, or do not build the Short on it.
- PRODUCER lines reveal items and rulings. Keep one when the viewer needs it to understand what appears or changes on the board; do not attribute it to the cohost and do not keep routine producer lines that add no setup or payoff.

Markers after a line come from the audio and the game, not from the words: "<Joel laughs right after>", "<said loud>", "<fast back-and-forth>", "<round won here>". A laugh marks the line BEFORE it as the one that landed. One marker alone means little (a loud line can just be a loud line). Where two or more agree, the line is marked HOT: that is very likely a real moment, and a Short that builds to a HOT line and ends on it is usually the best one in the session. Still judge by the words: a HOT line with nothing set up before it is not a Short.

A line ending "<MARKED>" is inside a moment the creator marked while recording it: they felt something happen there. Look there first, but a mark is not a Short by itself either: judge it by the words like any other line.

WHAT HAPPENED, at the end, is the game's own account of what was observed: claims, choices, reversals and reactions. It is the only evidence of what happened. A title may say someone changed their mind, went back on a claim, won, lost or paid an amount ONLY if WHAT HAPPENED shows it inside that Short's sentences. A line marked as interpretation is a reading, not a fact. Something nobody did is never in a title, however good a story it would make.

Propose the candidates you would genuinely post, best first, at most the number asked for. Fewer is fine; none is fine. They must not overlap.

Reply with JSON only:
{"shorts":[{"title":"under 60 characters: a QUESTION a stranger would want to answer, about the most arguable thing in the cut, the way the channels this is measured against title theirs (\"Does Lord Farquaad solo???\" \"Is pickleball the greatest sport of all time???\"). Not a description of what happens","stake":"two to four words for the opening title card, e.g. Human vs AI","why":"one sentence: what the viewer gets out of it","strategy":"moment, complete-challenge or extended-challenge","ranges":[[first sentence number, last sentence number], ...]}]}
A range is a run of consecutive sentence numbers, both ends included. One sentence is [n, n].`;

export const REVIEW = `You are the second editor. Below is a Short exactly as the viewer will hear it: only these sentences, in this order, with nothing before or after. Under it is the whole session, numbered.

Read the cut cold, the way a stranger scrolling past meets it. Three things to know first. The video opens with a big title on screen for its first seconds: the name of the game, and under it what is at stake in this cut (both are given to you as THE OPENING TITLE). So the viewer knows what game this is and what the argument is about before anyone speaks: do not mark the hook or the clarity down because the first line does not explain the game. The viewer also sees both players' cards on screen for the whole video, with a picture of each, so they always know who each player is. And jumps in time are normal in a Short: skipping from an early question to the end of the round is fine. A jump is only a fault if a kept line refers to something the viewer was not shown on screen or told.

Decide your changes first (below), then mark the cut AS IT WILL BE once they are made, out of ten. If you move the ending to a stronger line, mark the payoff of that ending, not of the one you removed:
- hook: do the opening title and the first line together pull a stranger in within two seconds?
- payoff: does it end on its strongest line?
- clarity: can a stranger follow every line? Where the session notes that the cohost was reminded of something from an EARLIER session, the viewer has not seen that session: a kept line that leans on it without saying what happened is a line a stranger cannot follow. Drop that exchange if the cut stands without it; mark clarity down if it does not.
- conflict: is there something to take a side on, or a character worth watching?
- premise: does a stranger understand what is going on and what is at stake (the game, and the question being argued)?
- coherent: does every exchange hold together: each answer with its question, each reaction with what it reacts to, nobody answering something the viewer did not hear?

You may make three kinds of change, and no others:
- end_at: the number of the sentence the Short should END on, if a stronger ending comes earlier than where it ends now. Everything after it goes. Use null to leave the ending alone. A cut that trails off after its best line is the commonest fault: look for the punchline, the win or the last real blow of the argument, and end there.
- setup: one run of sentences from EARLIER in the session to open the Short with, if what they argue about or pay off was set up there (for example the question and answer an argument is about). Give [first, last]. Use null if nothing is missing.
- drop: runs of sentences inside the cut that are a whole exchange adding nothing (a dull question with its answer, a repeat). Never drop one side of an exchange. Usually this is empty.
Say "post": false only if no change could make it worth posting.

Reply with JSON only:
{"hook":0,"payoff":0,"clarity":0,"conflict":0,"premise":0,"coherent":0,"end_at":null,"setup":null,"drop":[],"post":true,"note":"one sentence: the weakest thing about this cut"}`;

/** One change to a prompt: `from` must be in it, once, or the module does not load (a silent no-op is how a prompt drifts). */
function swap(text: string, from: string, to: string): string {
  const at = text.indexOf(from);
  if (at < 0 || text.indexOf(from, at + 1) >= 0) throw new Error(`prompt change not applied: ${from.slice(0, 60)}`);
  return text.slice(0, at) + to + text.slice(at + from.length);
}

/**
 * The picker's prompt for a session's Shorts (2026-12-07, Joel: "a lot of words are cut out and the picks
 * are not cohesive and full"; "the banter or specific part of the game can make solo edits if it is
 * absolutely a great clip"). PICK with a pick made one unbroken stretch, the game whole as the usual Short,
 * and a solo moment proposed only when it is great. PICK itself stays as it is for long recordings' windows
 * (editing/long-select.ts), which are long-form's.
 */
export const PICK_SHORT = [
  [
    '- Then only what is needed, in order. Skip sentences freely: a dull exchange in the middle goes. But every answer kept has its question kept, every reaction has the thing it reacts to, and if a guess is in, its answer is in.',
    '- A pick is one unbroken stretch: every line between its first and last stays, apart from talk about the mic, the call or a glitch. Every answer has its question in it, every reaction the thing it reacts to, and if a guess is in, its answer is in.',
  ],
  ['- END on the strongest line: the punchline,', '- END on the strongest line, after the reaction to it: the punchline,'],
  [
    '- Length follows the content. An argument is twenty to sixty seconds of talking. A whole round only if every exchange in it earns its place. Never pad.',
    '- The best Short is usually a whole round or challenge from its setup to its result and the reaction, up to three minutes. Banter is a Short only with what started it: the question, the item, the setup. Propose a solo moment only when it is absolutely great, a clip people would send to a friend. Proposing nothing is often right, because the games are already cut whole.',
  ],
  ['A MOMENT is one exchange that stands on its own, about 15 to 45 seconds.', 'A MOMENT is one exchange that stands on its own with what started it, as long as that takes, up to three minutes.'],
  ['about 60 to 100 seconds. An EXTENDED', 'up to about 100 seconds. An EXTENDED'],
].reduce((text, [from, to]) => swap(text, from!, to!), PICK);

/**
 * The second reader's prompt for a session's Shorts (2026-12-07): it may drop only talk about the mic, the
 * call or a glitch, may not end before the reaction to the result, puts back whatever context the first line
 * needs however long, and is told what an 8 means (see GREAT_HOOK). REVIEW stays as it is for long-form.
 */
export const REVIEW_SHORT = [
  [
    'If you move the ending to a stronger line, mark the payoff of that ending, not of the one you removed:',
    'If you move the ending to a stronger line, mark the payoff of that ending, not of the one you removed. 8 or more for hook and payoff means you would post this alone, out of the game:',
  ],
  [
    'Use null to leave the ending alone.',
    'It may never cut the reaction to a result: end after it. Use null to leave the ending alone.',
  ],
  [
    "- setup: one run of sentences from EARLIER in the session to open the Short with, if what they argue about or pay off was set up there (for example the question and answer an argument is about). Give [first, last].",
    "- setup: one run of sentences from EARLIER in the session to open the Short with: put back whatever a viewer needs to follow the first line (the question, the item read, the joke's setup), however long. Give [first, last].",
  ],
  [
    '- drop: runs of sentences inside the cut that are a whole exchange adding nothing (a dull question with its answer, a repeat). Never drop one side of an exchange. Usually this is empty.',
    '- drop: runs of sentences inside the cut that are only talk about the mic, the call or a glitch. Nothing else may be dropped. Usually this is empty.',
  ],
].reduce((text, [from, to]) => swap(text, from!, to!), REVIEW);

export function parse<T>(text: string): T | null {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

/** A Short the picker proposed, as the rest of the step can use it (see proposedShorts). */
export interface ProposedShort {
  title: string;
  stake: string;
  why: string;
  strategy?: ShortStrategy;
  /** Sentence numbers, each pair from and to (inclusive), all inside the script. */
  ranges: [number, number][];
}

/** What the second reader made of a cut, as the rest of the step can use it (see reviewVerdict). */
export interface ReviewVerdict {
  hook: number;
  payoff: number;
  clarity: number;
  conflict: number;
  premise?: number;
  coherent?: number;
  endAt: number | null;
  setup: [number, number] | null;
  drop: [number, number][];
  post: boolean;
  note: string;
}

/** A whole number written as a number or as digits ("12"), or null. */
const wholeNumber = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\s*-?\d+\s*$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) ? n : null;
};

/**
 * Sentence ranges as a model wrote them, checked against a script of `count` sentences: a pair of whole
 * numbers ([3, 7]) or one number (5, read as [5, 5]). A range reaching past the script is cut back to it;
 * one wholly outside it, or anything else, is left out and said why (`log`).
 */
export function sentenceRanges(value: unknown, count: number, what: string, log: (line: string) => void): [number, number][] {
  if (value === undefined || value === null) return [];
  // One pair written on its own ([3, 7]) rather than in a list of them.
  const list: unknown[] = Array.isArray(value) ? (value.length === 2 && value.every((each) => wholeNumber(each) !== null) ? [value] : value) : [value];
  const out: [number, number][] = [];
  for (const entry of list) {
    const pair = Array.isArray(entry) ? entry.map(wholeNumber) : [wholeNumber(entry), wholeNumber(entry)];
    if (pair.length !== 2 || pair[0] === null || pair[1] === null) {
      log(`${what}: left out ${JSON.stringify(entry)?.slice(0, 60)}, not a sentence range`);
      continue;
    }
    const from = Math.max(0, Math.min(pair[0]!, pair[1]!));
    const to = Math.min(count - 1, Math.max(pair[0]!, pair[1]!));
    if (from > to) {
      log(`${what}: left out ${JSON.stringify(entry)}, outside the ${count} sentences`);
      continue;
    }
    out.push([from, to]);
  }
  return out;
}

/**
 * The picker's proposals, checked one by one against a script of `count` sentences. A proposal that is
 * not an object, or has no range left once its ranges are checked, is left out with the reason logged;
 * the rest are kept, so one malformed proposal never costs the others (b5596f's answer had thrown on
 * one, and the whole paid answer was lost).
 */
export function proposedShorts(raw: unknown, count: number, log: (line: string) => void): ProposedShort[] {
  const shorts = raw && typeof raw === 'object' ? (raw as { shorts?: unknown }).shorts : undefined;
  if (shorts === undefined || shorts === null) return [];
  if (!Array.isArray(shorts)) {
    log(`the picker's "shorts" was not a list: ${JSON.stringify(shorts)?.slice(0, 80)}`);
    return [];
  }
  const text = (value: unknown) => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '');
  const out: ProposedShort[] = [];
  shorts.forEach((short, n) => {
    if (!short || typeof short !== 'object' || Array.isArray(short)) {
      log(`left out proposal ${n + 1}: not a Short (${JSON.stringify(short)?.slice(0, 60)})`);
      return;
    }
    const entry = short as Record<string, unknown>;
    const title = text(entry.title) || 'Untitled';
    const ranges = sentenceRanges(entry.ranges, count, `"${title}"`, log);
    if (!ranges.length) {
      log(`left out "${title}": no sentence range in it`);
      return;
    }
    out.push({ title, stake: text(entry.stake), why: text(entry.why), ...(isStrategy(entry.strategy) ? { strategy: entry.strategy } : {}), ranges });
  });
  return out;
}

/**
 * The second reader's verdict, checked against a script of `count` sentences. A mark that is not a
 * number from 0 to 10 counts as 0, an end or a setup that is not in the script is ignored, and a drop
 * keeps the ranges that are; each is logged. Null only when the answer is not an object at all.
 */
export function reviewVerdict(raw: unknown, count: number, what: string, log: (line: string) => void): ReviewVerdict | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  const mark = (key: string): number | undefined => {
    if (v[key] === undefined || v[key] === null) return undefined;
    const n = typeof v[key] === 'number' ? (v[key] as number) : typeof v[key] === 'string' ? Number(v[key]) : NaN;
    if (Number.isFinite(n) && n >= 0 && n <= 10) return n;
    log(`${what}: the mark for ${key} (${JSON.stringify(v[key])?.slice(0, 30)}) is not 0 to 10, so counts as 0`);
    return 0;
  };
  let endAt = v.end_at === undefined || v.end_at === null ? null : wholeNumber(v.end_at);
  if (endAt !== null && (endAt < 0 || endAt >= count)) endAt = null;
  if (endAt === null && v.end_at !== undefined && v.end_at !== null) log(`${what}: ignored end_at ${JSON.stringify(v.end_at)?.slice(0, 30)}, not a sentence`);
  let setup: [number, number] | null = null;
  if (v.setup !== undefined && v.setup !== null) {
    const ranges = sentenceRanges(Array.isArray(v.setup) && v.setup.length === 2 && !Array.isArray(v.setup[0]) ? [v.setup] : v.setup, count, `${what} setup`, log);
    if (ranges.length === 1) setup = ranges[0]!;
    else log(`${what}: ignored setup ${JSON.stringify(v.setup)?.slice(0, 40)}, not one sentence range`);
  }
  const post = v.post === true || v.post === 'true';
  return {
    hook: mark('hook') ?? 0,
    payoff: mark('payoff') ?? 0,
    clarity: mark('clarity') ?? 0,
    conflict: mark('conflict') ?? 0,
    ...(mark('premise') !== undefined ? { premise: mark('premise')! } : {}),
    ...(mark('coherent') !== undefined ? { coherent: mark('coherent')! } : {}),
    endAt,
    setup,
    drop: sentenceRanges(v.drop, count, `${what} drop`, log),
    post,
    note: typeof v.note === 'string' ? v.note : '',
  };
}

/**
 * A cut with a verdict's changes made: ended early, sentences dropped, a setup from before it put back.
 *
 * With `units` (a Short's pick since 2026-12-07) the reviewer's changes are held to what keeps the words:
 * a `drop` is made only of a run that is wholly talk about the set or the call (setOrCallTalk); an
 * `end_at` is made only when it does not cut away a game result after it, the reaction to one, or the
 * answer to a question it ends on; and a `setup` from before the cut is put back however long it is (the
 * 175 s limit is checked on the whole of it, see withContext). Without `units` (a long recording's windows)
 * the rule before stands.
 */
export function withVerdict(kept: number[], verdict: ReviewVerdict, opts?: { units: Unit[]; /** When the game's results were, on the session clock. */ results?: number[] }): number[] {
  const next = new Set(kept);
  if (!opts) {
    if (verdict.endAt !== null && next.has(verdict.endAt)) for (const i of kept) if (i > verdict.endAt) next.delete(i);
    for (const [from, to] of verdict.drop) for (let i = from; i <= to; i++) next.delete(i);
    // A setup is a short run from before the cut, not a second Short stapled on.
    if (verdict.setup && verdict.setup[1] < kept[0]! && verdict.setup[1] - verdict.setup[0] < 8) for (let i = verdict.setup[0]; i <= verdict.setup[1]; i++) next.add(i);
    return [...next];
  }
  const { units } = opts;
  const sorted = [...kept].sort((a, b) => a - b);
  const end = verdict.endAt;
  if (end !== null && next.has(end) && units[end]) {
    const lastKept = units[sorted.at(-1)!]!;
    const after = sorted.filter((i) => i > end);
    // (A result after the new end, up to the old one, would go with its reaction.)
    const cutsResult = (opts.results ?? []).some((t) => t > units[end]!.endSec - 0.5 && t <= lastKept.endSec + 0.5);
    // (A question the new end is would go without its answer.)
    const cutsAnswer = asks(units[end]!) && after.some((i) => units[i]!.speaker !== units[end]!.speaker && units[i]!.startSec - units[end]!.endSec <= 10);
    if (!cutsResult && !cutsAnswer) for (const i of after) next.delete(i);
  }
  const a2 = new Set(setOrCallTalk(units));
  for (const [from, to] of verdict.drop) {
    const run = Array.from({ length: to - from + 1 }, (_, k) => from + k);
    if (run.every((i) => a2.has(i))) for (const i of run) next.delete(i);
  }
  if (verdict.setup && verdict.setup[1] < sorted[0]!) for (let i = verdict.setup[0]; i <= verdict.setup[1]; i++) next.add(i);
  return [...next];
}

/**
 * Find the Shorts in a session, best first.
 *
 * Three steps. A model reads the whole session, sentence by sentence, and proposes cuts. Each cut is
 * repaired by rule so its exchanges are whole. Then the model is shown each cut on its own, the way a
 * viewer meets it, marks it, and may take sentences out or put neighbours back. Cuts it marks low are
 * dropped.
 */
export async function pickMoments(projectDir: string, timeline: Timeline, names: { creator: string; cohost: string }, count: number, channel = 'main'): Promise<Moment[]> {
  const { units, events, editorial } = await sessionUnits(projectDir, timeline);
  if (!units.length) throw new Error('nobody says anything in this session');
  const llm = getLlm();
  if (!llm) throw new Error('Picking moments needs a language-model key (FAL_KEY or OPENROUTER_API_KEY) in the .env file.');
  const who = (unit: Unit) => (unit.speaker === 'cohost' ? names.cohost : unit.speaker === 'producer' ? 'Producer' : names.creator).toUpperCase();

  // The script the model reads: sentences in order, with what the game did in between.
  const notes: { t: number; text: string }[] = [];
  const gameBeats = pickerGameBeats(events);
  let lastRound = 0;
  for (const event of events) {
    if (event.type === 'game' && event.phase === 'asking' && event.round && event.round !== lastRound && event.cards?.creator && event.cards.cohost) {
      lastRound = event.round;
      notes.push({ t: event.t, text: `--- round ${event.round} begins. On ${names.creator}'s head: ${event.cards.creator}. On ${names.cohost}'s head: ${event.cards.cohost}. Neither can see their own. ---` });
    }
  }
  notes.push(...gameBeats.map((beat) => ({ t: beat.t, text: beat.text })));
  const reminders = memoryNotes(events, names.cohost);
  notes.push(...reminders);
  // What the audio and the game say about each line, beyond its words.
  const wins = gameBeats.filter((beat) => beat.roundWon).map((beat) => beat.t);
  // Producer lines share the cohost audio track today, but they are not part of the two-player energy
  // comparison: a flat item reveal must not make the surrounding banter look fast or loud.
  const players = units.filter((unit): unit is Unit & { speaker: 'creator' | 'cohost' } => unit.speaker !== 'producer');
  const playerSignals = signalsFor(players, await trackLevels(projectDir, timeline), await sessionSounds(projectDir, timeline).catch(() => []), wins);
  const byUnit = new Map<Unit, (typeof playerSignals)[number]>(players.map((unit, i) => [unit, playerSignals[i]!]));
  const signals = units.map((unit) => byUnit.get(unit) ?? { laugh: false, loud: false, fast: false, won: false });
  const numbered = units.map((unit, i) => ({ t: unit.startSec, text: `[${i}] ${who(unit)}: ${unit.text}${i > 0 && unit.startSec < units[i - 1]!.endSec - 0.2 ? '  (talking over the line before)' : ''}${signalNote(signals[i]!, names.creator)}${markedCount([unit], editorial.marks) ? '  <MARKED>' : ''}` }));
  const script = [...numbered, ...notes].sort((a, b) => a.t - b.t).map((entry) => entry.text);
  // The ledger goes after the script, apart from it, so it reads as the record of what happened and not as more talk.
  const out = leftOut(editorial);
  // Each entry says which sentence it sits at, so the picker can tell whether a Short contains it.
  const near = (sec: number) => {
    const i = units.findIndex((unit) => unit.endSec >= sec - 0.5);
    return `(at [${i < 0 ? units.length - 1 : i}])`;
  };
  const happened = ledgerLines(editorial.ledger.filter((entry) => !touchesLeftOut({ startSec: entry.atSec, endSec: entry.atSec + 0.01 }, out)), near);

  const first = await llm.complete(PICKER_MODEL, [
    { role: 'system', content: PICK_SHORT + taste(channel) },
    { role: 'user', content: `${names.creator} is the creator, ${names.cohost} is the AI cohost, and PRODUCER is the off-camera game conductor. Propose up to ${count + 1} Shorts.\n\n${script.join('\n')}\n\nWHAT HAPPENED\n${happened.join('\n') || '(nothing the game could observe)'}` },
  ]);
  const answer = parse<unknown>(first.text);
  if (!answer) throw new Error(`the picker did not answer with JSON: ${first.text.slice(0, 200)}`);
  const say = (line: string) => console.log(`   ${line}`);
  const proposed = proposedShorts(answer, units.length, say);

  // What the opening title will say: the deck's own name for the game.
  const deckDir = path.join(projectDir, 'deck');
  const deckFile = fs.existsSync(deckDir) ? fs.readdirSync(deckDir).find((name) => name.endsWith('.json')) : undefined;
  const gameName = deckFile ? ((JSON.parse(fs.readFileSync(path.join(deckDir, deckFile), 'utf8')) as { title?: string }).title ?? '') : '';

  const moments: Moment[] = [];
  for (const short of proposed) {
    const chosen: number[] = [];
    for (const [from, to] of short.ranges) for (let i = from; i <= to; i++) chosen.push(i);
    // (Nothing is taken out from inside a pick: every line between its first and its last stays, apart
    // from talk about the set or the call, 2026-12-07.)
    let kept = repair(units, chosen, { keepInside: true });
    if (kept.length < 2) continue;

    // Read back cold, by a reader that sees only the cut and its surroundings.
    const around = script;
    const reviewed = await llm.complete(PICKER_MODEL, [
      { role: 'system', content: REVIEW_SHORT },
      { role: 'user', content: `THE OPENING TITLE\n${gameName || 'the name of the game'}\n${(short.stake ?? '').slice(0, 30) || '(no line under it)'}\n\nTHE CUT ("${short.title ?? ''}")\n${kept.map((i) => `[${i}] ${who(units[i]!)}: ${units[i]!.text}`).join('\n')}\n\nTHE WHOLE SESSION\n${around.join('\n')}` },
    ]);
    const verdict = reviewVerdict(parse<unknown>(reviewed.text), units.length, `"${short.title}"`, say);
    if (!verdict) {
      console.log(`   dropped "${short.title}": reviewer returned no usable verdict`);
      continue;
    }
    kept = repair(units, withVerdict(kept, verdict, { units, results: gameBeats.map((beat) => beat.t) }), { keepInside: true });
    const review: EditorialReview = { hook: verdict.hook, payoff: verdict.payoff, clarity: verdict.clarity, conflict: verdict.conflict, ...(verdict.premise !== undefined ? { premise: verdict.premise } : {}), ...(verdict.coherent !== undefined ? { coherent: verdict.coherent } : {}), note: verdict.note };
    const mark = (review.hook + review.payoff + review.clarity + review.conflict) / 4;
    // The bar marks a cut, it does not remove it: the creator chooses from all of them, and their Post
    // and Skip are what teach the picker. Only a cut with nothing left in it is dropped.
    if (kept.length < 2) {
      console.log(`   dropped "${short.title}": nothing left of it after the review`);
      continue;
    }
    const belowBar = !passesEditorialGate(review, verdict.post);
    if (belowBar) console.log(`   below the bar "${short.title}": ${mark.toFixed(1)}/10. ${review.note}`);
    // Two cuts never share a sentence: the better one, which came first, keeps it.
    if (moments.some((moment) => moment.units.some((i) => kept.includes(i)))) continue;

    const title = short.title.slice(0, 80);
    let id = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-$/, '') || `short-${moments.length + 1}`;
    while (moments.some((moment) => moment.id === id) || fs.existsSync(path.join(projectDir, 'edits', `${id}.json`))) id = `${id}-${moments.length + 2}`;
    const memories = memoriesIn(units, kept, reminders);
    const marked = markedCount(kept.map((i) => units[i]!), editorial.marks);
    moments.push({ id, title, stake: short.stake.slice(0, 30), why: short.why, review, post: verdict.post, ...(marked ? { marked } : {}), ...(belowBar ? { belowBar } : {}), ...(memories.length ? { memories } : {}), ...(short.strategy ? { strategy: short.strategy } : {}), units: kept, hot: kept.filter((i) => heat(signals[i]!) >= 2).length, beats: beatsFor(units, kept, timeline) });
  }
  // The order is the first reader's, who saw the whole session. The second reader's marks are shown, not
  // ranked on: marking the same cut twice gives different numbers.
  return moments.slice(0, count);
}

/** A cut as the viewer hears it, for printing. */
export async function scriptOf(projectDir: string, timeline: Timeline, moment: Moment, names: { creator: string; cohost: string }): Promise<string[]> {
  const { units } = await sessionUnits(projectDir, timeline);
  return moment.units.map((i) => `${(units[i]!.speaker === 'cohost' ? names.cohost : units[i]!.speaker === 'producer' ? 'Producer' : names.creator).toUpperCase()}: ${units[i]!.text}`);
}
