import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Caption, ContentKind, Cut, Deck, EditDecision, GameBoardFrame, GameBoardSlot, GameItem, Label, Persona, PicturePop, Player, PoseChange, Shot, SoundCue, Stamp, Timeline, TrackRef } from '@yapped/shared';
import { LeftOutError, ledgerIn, leftOut, markedCount, mutedIn, onlyHeard, readEditorial, rejectsCut, subtract, technicalFaults, unheardWords, type EditEvidence, type PackagingCheck } from '../editing/evidence.js';
import { getDeck } from '../game/decks.js';
import { askFaces, facesMode } from './faces.js';
import { loudness, posesIn } from './avatar.js';
import { ensureBuilds, sessionBuilds } from './builds.js';
import { sessionWords, type Word } from './words.js';

// The numbers here come from measuring seventeen game Shorts with between 5 and 52 million views
// (2026-11-15). Nobody leaves thinking time in: the longest silence is under a second and a new
// speaker starts a fifth of a second after the last one. Shots average one and a half to two seconds.
// Captions are two to four words. What follows turns a stretch of a session into an edit like that.
//
// That rhythm is one style, 'tight'. It is not a rule for every moment (brief 7.3): the 'moment' style
// lets a pause, a reaction or an argument that is still developing keep its time, holds on a long line
// before cutting away, and leaves a longer silence just before a game result (the anticipation) or inside
// something the creator marked.
//
// The default since 2026-12-07 is 'game' (Joel: "a lot of words are cut out ... we cut context that made
// the game and banter work"). A Short is now mostly a whole game, and the edit's job inside it is to take
// out dead air, not words: a pause of up to three quarters of a second stays, every transcribed word keeps
// a little air either side of it (a word said under the loudness the tracks are read by is still a word),
// a sentence cut by a beat edge is finished when that takes up to four seconds, and a game over three
// minutes never has its pauses squeezed under half a second (it is cut by whole exchanges or into parts
// instead, see whole-game.ts). YAPPED_EDIT_STYLE=tight brings back the 0.35 s pacing before then.

/** How a cut is paced. */
export type EditStyle = 'game' | 'tight' | 'moment';
export interface Pacing {
  /** A silence longer than this is cut out (between stretches of speech with their lead and tail). */
  longestGap: number;
  /** The longest pause kept inside an earned stretch: before a result, after it, inside a mark. */
  earnedGap: number;
  reactionAfter: number;
  zoomAfter: number;
  /** Air left before the first word and after the last of each stretch of speech. */
  lead: number;
  tail: number;
  /** How much each transcribed word is widened by, before and after, when deciding what is speech. */
  wordPad: [number, number];
  /** The longest pauses tried, in turn, to bring a whole conversation under three minutes; the last is the floor. */
  squeeze: number[];
  /** A sentence split by a cut edge is finished when that takes at most this much more of it. */
  finishSec: number;
}
export const PACING: Record<EditStyle, Pacing> = {
  game: { longestGap: 0.75, earnedGap: 1.6, reactionAfter: 3.5, zoomAfter: 3, lead: 0.15, tail: 0.25, wordPad: [0.12, 0.2], squeeze: [0.75, 0.6, 0.5], finishSec: 4 },
  tight: { longestGap: 0.35, earnedGap: 0.35, reactionAfter: 3.5, zoomAfter: 3, lead: 0.08, tail: 0.14, wordPad: [0, 0], squeeze: [0.9, 0.7, 0.5, 0.35], finishSec: 2.5 },
  moment: { longestGap: 0.6, earnedGap: 1.6, reactionAfter: 6, zoomAfter: 5, lead: 0.08, tail: 0.14, wordPad: [0, 0], squeeze: [0.9, 0.7, 0.5, 0.35], finishSec: 2.5 },
};
/** The style asked for: YAPPED_EDIT_STYLE=tight or =moment, or the game default. */
export const editStyle = (asked?: string): EditStyle => {
  const style = asked ?? process.env.YAPPED_EDIT_STYLE;
  return style === 'tight' ? 'tight' : style === 'moment' ? 'moment' : 'game';
};
/** A pause this long before a game result, or this long after it, is the anticipation and the reaction. */
const ANTICIPATION_SEC = 2.5;
const REACTION_AFTER_RESULT_SEC = 1.5;

/** Louder than this, as a share of full scale, is someone talking. */
const TALKING = 0.015;
const WINDOW = 0.01;
/** Air left before the first word and after the last, so nothing is clipped. */
const LEAD = 0.08;
const TAIL = 0.14;
/** A silence longer than this is cut out. */
const LONGEST_GAP = 0.35;
/** The last frame is held this long, so the ending lands. */
const FINAL_HOLD = 2.5;
// (A shot of the cohost longer than PACING's `reactionAfter` gets a look at the creator's face in the
// middle of it, for this long; a shot of the creator longer than `zoomAfter` punches in part of the way through.)
const REACTION_SEC = 0.9;
const WORDS_PER_CARD = 4;
const YES = /^(yes|yeah|yep|yup)[.,!?]*$/i;
const NO = /^(no|nope|nah)[.,!?]*$/i;

type OnCameraSpeaker = 'creator' | 'cohost';
type Speaker = OnCameraSpeaker | 'producer';
interface Span {
  startSec: number;
  endSec: number;
}
interface Turn extends Span {
  speaker: OnCameraSpeaker;
}

/** When someone is talking on a track, on the session clock. */
async function talking(projectDir: string, track: TrackRef): Promise<Span[]> {
  const loud = await loudness(path.join(projectDir, track.file), WINDOW);
  const spans: Span[] = [];
  let from = -1;
  for (let i = 0; i <= loud.length; i++) {
    const on = i < loud.length && loud[i]! >= TALKING;
    if (on && from < 0) from = i;
    if (!on && from >= 0) {
      spans.push({ startSec: track.offsetSec + from * WINDOW, endSec: track.offsetSec + i * WINDOW });
      from = -1;
    }
  }
  // A breath between two words is not a pause, and a click is not a word.
  const merged: Span[] = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last && span.startSec - last.endSec < 0.25) last.endSec = span.endSec;
    else merged.push({ ...span });
  }
  return merged.filter((span) => span.endSec - span.startSec >= 0.1);
}

const clip = (span: Span, to: Span): Span | null => {
  const startSec = Math.max(span.startSec, to.startSec);
  const endSec = Math.min(span.endSec, to.endSec);
  return endSec - startSec > 0.05 ? { startSec, endSec } : null;
};

/** Join the spoken stretches that must survive inside the editor's chosen beats. */
/**
 * `loose` is for a whole conversation kept as it was had: a pause of up to a second stays a pause (it is
 * someone thinking, or taking a hit), every line keeps the breath before and after it, and only dead
 * air goes. The tight setting is for a Short cut from picked lines, where every gap is a jump.
 */
export function cutsFromSpeech(beats: Cut[], spoken: Cut[], loose: boolean | number = false, earned: { spans: Cut[]; gap: number } = { spans: [], gap: 0 }, pad?: { lead: number; tail: number }): Cut[] {
  // (A style's own air, when it gives one, for a Short paced by the style rather than kept as it was had.)
  const lead = pad && typeof loose === 'number' ? pad.lead : loose ? 0.22 : LEAD;
  const tail = pad && typeof loose === 'number' ? pad.tail : loose ? 0.38 : TAIL;
  // (A number is the longest pause to leave in, for a conversation that has to be brought under a limit.)
  const longestGap = typeof loose === 'number' ? loose : loose ? 1.1 : LONGEST_GAP;
  // A pause inside an earned stretch (just before a result, inside a mark) may run longer.
  const allowed = (from: number, to: number) => (earned.spans.some((span) => from < span.endSec && to > span.startSec) ? Math.max(longestGap, earned.gap) : longestGap);
  const cuts: Cut[] = [];
  for (const beat of beats) {
    const said = spoken
      .map((span) => clip({ startSec: span.startSec - lead, endSec: span.endSec + tail }, beat))
      .filter((span): span is Span => !!span)
      .sort((a, b) => a.startSec - b.startSec);
    let open: Cut | null = null;
    for (const span of said) {
      if (open && span.startSec - open.endSec <= allowed(open.endSec, span.startSec)) open.endSec = Math.max(open.endSec, span.endSec);
      else {
        open = { ...span };
        cuts.push(open);
      }
    }
  }
  return cuts;
}

/** Cuts in the order they play, none sharing any time with another: overlapping or touching ones become one. */
export function inOrder(cuts: Cut[]): Cut[] {
  const out: Cut[] = [];
  for (const cut of [...cuts].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec)) {
    const last = out.at(-1);
    if (last && cut.startSec <= last.endSec + 0.001) last.endSec = Math.max(last.endSec, cut.endSec);
    else out.push({ ...cut });
  }
  return out;
}

/** Remove off-camera reader audio from the cohost's speaking spans without losing speech either side. */
function without(spans: Span[], masks: Span[]): Span[] {
  let out = spans.map((span) => ({ ...span }));
  for (const mask of masks) {
    const next: Span[] = [];
    for (const span of out) {
      if (mask.endSec <= span.startSec || mask.startSec >= span.endSec) next.push(span);
      else {
        if (mask.startSec - span.startSec > 0.05) next.push({ startSec: span.startSec, endSec: mask.startSec });
        if (span.endSec - mask.endSec > 0.05) next.push({ startSec: mask.endSec, endSec: span.endSec });
      }
    }
    out = next;
  }
  return out;
}

export interface SessionEvent {
  t: number;
  type: string;
  format?: string;
  title?: string;
  topic?: string;
  noun?: string;
  phase?: string;
  round?: number;
  rounds?: number;
  item?: string;
  itemNumber?: number;
  itemCount?: number;
  slots?: number;
  category?: string;
  highBid?: { by: Player; amount: number } | null;
  budgets?: Record<OnCameraSpeaker, number>;
  lineups?: Record<OnCameraSpeaker, { item: string; price: number }[]>;
  boards?: Record<OnCameraSpeaker, (string | null)[]>;
  /** Blind ranking: the cohost's rank for the item on the table is locked and not yet shown. */
  sealed?: boolean;
  /** Guess the Top 10: what each player's list is of, the list being guessed, the whole of it, and the names that were not on it. */
  lists?: Record<OnCameraSpeaker, string>;
  list?: string;
  answers?: string[] | null;
  misses?: string[];
  missesAllowed?: number;
  size?: number;
  tries?: Record<OnCameraSpeaker, { text: string; score: number | null }[]>;
  secrets?: Record<OnCameraSpeaker, string> | null;
  questions?: Record<OnCameraSpeaker, number>;
  cards?: Record<OnCameraSpeaker, string | null> | null;
  /** Who Am I a turn at a time: who is guessing, and each card they have had (how many questions, or given up on). */
  guesser?: OnCameraSpeaker | null;
  tally?: Record<OnCameraSpeaker, { card: string; questions: number; gaveUp: boolean }[]>;
  score?: Record<OnCameraSpeaker, number> | null;
  name?: string;
  text?: string;
  /** Which of the cohost's replies a `cohost-reply` is. The reader's lines are numbered below zero. */
  reply?: number;
  /** The creator cut this reply off, so its record is a guess at the words that were heard. */
  cut?: boolean;
  durationSec?: number;
  ms?: number;
  lastResult?: Record<string, unknown> | null;
}

export interface BuildOptions {
  projectDir: string;
  timeline: Timeline;
  id: string;
  title: string;
  /** The stretches of the session the Short is made from, in order. Silence inside them is removed. */
  beats: Cut[];
  hook?: EditDecision['hook'];
  names: { creator: string; cohost: string };
  /** Folder of avatar art, to know which poses exist. */
  avatarDir: string;
  /** How it is paced (see PACING). The tight pacing when not given (buildEdit's callers pass editStyle()). */
  style?: EditStyle;
}

/** Who is talking when, on the session clock: the creator's mic, the cohost's voice, and the reader's lines (which share the voice track). */
export async function speechIn(projectDir: string, timeline: Timeline, events: SessionEvent[]): Promise<{ spoke: Record<OnCameraSpeaker, Span[]>; readerSpans: Span[] }> {
  const mic = timeline.tracks.find((track) => track.id === 'creator-mic');
  const voice = timeline.tracks.find((track) => track.id === 'cohost-voice');
  if (!mic || !voice) throw new Error('an edit needs the creator mic and the cohost voice');
  const readerSpans = events
    .filter((event) => event.type === 'reader' && event.ms && event.ms > 0)
    .map((event) => ({ startSec: Math.max(0, event.t - 0.08), endSec: event.t + event.ms! / 1000 + 0.12 }));
  const spoke: Record<OnCameraSpeaker, Span[]> = {
    creator: await talking(projectDir, mic),
    // The reader shares the voice WAV, but it has no shot. Keeping it out of this lane makes the edit
    // hold on (or anticipate) a player's reaction while the producer names the item.
    cohost: without(await talking(projectDir, voice), readerSpans),
  };
  return { spoke, readerSpans };
}

/**
 * The stretches of the session a Short keeps, in order, from the editor's beats and who was talking when.
 *
 * Every cut starts after the one before it ends. A beat that is widened to take in the rest of a breath of
 * speech could reach into the next beat, which was itself widened back to the start of the same breath:
 * the two cuts then shared a few tenths of a second, and the Short played them twice (ten edits on disk
 * from 21 to 27 Nov, the worst a second and a half). Beats now widen only up to where their neighbours,
 * as widened, begin and end, and the cuts are put in order and joined where they still touch.
 */
export function planCuts(beatsIn: Cut[], spoke: Record<OnCameraSpeaker, Span[]>, readerSpans: Span[], durationSec: number, pace: { style?: EditStyle; earned?: Cut[]; words?: Timed[]; logged?: Span[]; /** Stretches left out: a sentence is never finished into one. */ out?: Span[]; /** What the ending is checked against (see endingCuts). */ ending?: EndingContext; /** Told why the ending moved. */ onNote?: (note: string) => void } = {}): Cut[] {
  const style = PACING[pace.style ?? 'tight'];
  // The session's own words (events/words.json), when there are any: they say where a line starts and
  // ends, and a stretch of sound with no word in it (a breath, a chair, the room) is nobody's line.
  // (A word with two sentences run together in it is two words: the line ends in the middle of it.)
  const words = splitGlued((pace.words ?? []).filter((word) => word.endSec > word.startSec)).sort((a, b) => a.startSec - b.startSec);
  // Cuts: everything said inside each beat, with the silences taken out. Producer lines share the
  // cohost WAV, but they remain editorial speech even though they never own an on-camera shot.
  // A beat ends where the written words say a line ends, and for a bid they are wrong: "uh, two dollars"
  // is written "$2" and timed to its first third of a second, so the Short kept "uh" and cut the bid.
  // A beat that stops while its speaker is still in the middle of a breath of speech runs on to the end
  // of it (up to a second and a half, or to the end of the sentence by the words), and never into the next
  // beat or a new sentence.
  const sorted = [...beatsIn].sort((a, b) => a.startSec - b.startSec);
  // A last beat with nobody in it is not something said: it asks for a hold of that length on the end
  // (a whole game's final board, see holdBeat), and is taken off the beats to be cut by speech.
  const hold = sorted.length > 1 && isQuiet(sorted.at(-1)!, [...spoke.creator, ...spoke.cohost, ...readerSpans], pace.words ?? []) ? sorted.pop()! : null;
  // (And the other way round: the written "$2" was timed to the last sixth of a second of the breath it
  // was said in, so a beat that opens in the middle of someone's speech starts where they started.)
  const everyone = [...spoke.creator, ...spoke.cohost];
  // Each beat widens back no further than where the beat before it now ends (not where it ended before
  // it was widened), and on no further than where the next one starts.
  const beats: Cut[] = [];
  sorted.forEach((beat, i) => {
    let { startSec, endSec } = beat;
    const before = everyone.find((span) => span.startSec < startSec - 0.08 && span.endSec > startSec + 0.05);
    // (Not back into someone else's line that is over by the time the beat's own first word starts: a part
    // of b5596f's whole game opened on the read "Next: A ten-year food supply." and took in Gremlin's
    // "You're just jealous of my superior lineup strategy." before it, from the line before the part,
    // because his voice and the reader's are one track, 2026-12-07 review.)
    const opener = words.find((word) => word.startSec >= startSec - 0.02);
    const inProgress = words.filter((word) => word.startSec < startSec - 0.02 && word.endSec > startSec - 0.6);
    // (A reader's line is always a line of its own: whatever its span's edge says of the word before it.)
    const theirs = !!opener && inProgress.length > 0 && inProgress.every((word) => (voiceOf(opener, readerSpans) === 'producer' || voiceOf(word, readerSpans) !== voiceOf(opener, readerSpans)) && word.endSec <= opener.startSec + 0.05);
    if (before && !theirs) {
      // Back to where the line in progress began, never further than a second and a half, and only to a
      // word: the samurai Short (27 Nov) widened back a second and a half into a stretch with no words,
      // and opened on three seconds of an empty desk.
      const from = words.length ? lineStart(words, startSec, Math.max(before.startSec - 0.1, startSec - 1.5)) : before.startSec;
      if (from !== null) startSec = Math.max(from - 0.05, startSec - 1.5, beats.at(-1)?.endSec ?? 0);
    }
    // A word the transcript timed late: Gremlin's "Six." (6b90ef, 27 Nov) is on the voice track from
    // 82.68 s, but written at 83.16 s, and the beat opened at 83.01 s on the middle of it. A beat that opens
    // just before a word, inside that speaker's own stretch of sound, opens where the sound does (when that
    // is close: the creator's mic can carry the room for a minute, and that is no word's onset).
    const first = words.find((word) => word.startSec >= startSec - 0.02 && word.startSec <= startSec + 0.5);
    // (Unless that sound is another word, already written before it: f77276's Short opened on Joel's "No.",
    // a finished answer 0.3 s before the "Am I Black Widow?" it was cut from, in one stretch of his sound,
    // 2026-12-07 review.)
    const onset = first && spoke[first.speaker as OnCameraSpeaker]?.find((span) => span.startSec < startSec - 0.05 && span.endSec > first.startSec && !words.some((word) => word !== first && word.endSec > span.startSec && word.endSec <= first.startSec + 0.02));
    if (onset && startSec - onset.startSec <= 0.6) startSec = Math.min(startSec, Math.max(onset.startSec - 0.05, beats.at(-1)?.endSec ?? 0));
    const going = everyone.find((span) => span.startSec < endSec - 0.05 && span.endSec > endSec + 0.08);
    if (going) {
      // On to the end of the line in progress, and never into a new sentence: the penthouse Short (18 Nov)
      // ran on into "Do you make under thirty thousand?" and ended on the question.
      // (Going by the words, the sentence may take up to two seconds to finish, three for the line the
      // Short ends on; going by the sound alone, a second and a half.)
      const reach = !words.length ? 1.5 : i === sorted.length - 1 ? 3 : 2;
      const to = words.length ? lineEnd(words, endSec, endSec + reach) : going.endSec;
      if (to !== null) endSec = Math.max(endSec, Math.min(to + 0.05, endSec + reach + 0.05, sorted[i + 1]?.startSec ?? Infinity));
    }
    beats.push({ ...beat, startSec: Math.min(startSec, beat.startSec), endSec });
  });
  // (One beat that runs for a minute or more is a whole conversation, not picked lines: see cutsFromSpeech;
  // a gap kept below does not make one.)
  const whole = beats.some((beat) => beat.endSec - beat.startSec > 30);
  // Lines the session log says were said where the transcript has no word (see unwrittenLines). Two beats
  // with one of them in the short gap between them keep the gap: it is the exchange. The 6b90ef whole
  // game (27 Nov) cut Joel's "Four." between Gremlin's "Three." and "Five.", and his opening "$2" before
  // Gremlin's "Three.", because local Whisper wrote neither. (The silences in a kept gap still go.)
  for (const said of pace.logged ?? []) {
    beats.forEach((beat, i) => {
      const next = beats[i + 1];
      if (next && next.startSec - beat.endSec <= BRIDGE_SEC && said.startSec < next.startSec && said.endSec > beat.endSec) beat.endSec = Math.max(beat.endSec, next.startSec);
    });
  }
  const earned = { spans: pace.earned ?? [], gap: style.earnedGap };
  // What is cut out as silence is where nobody's track is loud AND no word was transcribed. A word said
  // under the loudness the tracks are read by is still a word: the f9340e whole game (5 Dec audit) kept
  // "All right, I'll go" and dropped "five", the bid, and kept Gremlin's "Take" without "it.".
  // (In the game style each word is widened a little first: a word's written timing can sit a tenth of a
  // second inside the sound of it, and the 2026-12-07 cut audit found 17 words of arm C cut that way.)
  const [padBefore, padAfter] = style.wordPad;
  const heard = [...spoke.creator, ...spoke.cohost, ...readerSpans, ...words.map((word) => ({ startSec: Math.max(0, word.startSec - padBefore), endSec: word.endSec + padAfter }))];
  // (In the game style a whole game is paced as any Short is, pauses up to PACING.game.longestGap: the
  // second-long pauses the loose setting keeps left 6b90ef's 112 s of dead air playing at 300 s.)
  const game = pace.style === 'game';
  const pad = game ? { lead: style.lead, tail: style.tail } : undefined;
  let cuts = cutsFromSpeech(beats, heard, game ? style.longestGap : whole || (style.longestGap !== LONGEST_GAP ? style.longestGap : false), earned, pad);
  // A Short stops at three minutes: a whole conversation over that gives up its longer pauses first, never
  // past the style's floor (half a second in the game style: a game longer than that is cut by whole
  // exchanges or into parts before it gets here, see whole-game.ts). No word is ever taken out for length.
  // (The game style squeezes to 174.5 s, inside what a whole game is planned to, PLAYED_LIMIT_SEC in
  // whole-game.ts, so a game that fits at the floor is not cut into parts for a second: 7506d8 played 176.0.)
  const squeezeTo = game ? 174.5 : 176;
  for (const gap of style.squeeze) {
    if (!whole || cuts.reduce((sum, cut) => sum + (cut.endSec - cut.startSec), 0) <= squeezeTo) break;
    cuts = cutsFromSpeech(beats, heard, gap, earned, pad);
  }
  // Beats the editor chose overlapping each other still make overlapping cuts: one stretch, said once.
  cuts = inOrder(cuts);
  if (!cuts.length) throw new Error('nobody says anything in those beats');
  // No cut starts or ends in the middle of a word, or keeps part of a sentence and drops the rest.
  if (words.length) cuts = inOrder(wholeWords(cuts, words, durationSec));
  if (words.length) cuts = inOrder(wholeWords(wholeSentences(cuts, sentencesOf(words, readerSpans), pace.out ?? [], durationSec, { finishSec: style.finishSec, keep: pace.style === 'game' }), words, durationSec));
  if (words.length) cuts = withoutSlivers(cuts, words);
  // A Short opens where its first beat does: finishing a sentence never reaches back into a line that was
  // over before it (2026-12-07 review: a part of b5596f's whole game opened on the read, the reader's span
  // began inside Gremlin's last word before it, and finishing that "sentence" took in his whole jab, from
  // the part before). A beat that opens well into a sentence still gets the sentence's start.
  if (words.length && beats.length) {
    const opening = beats[0]!.startSec;
    const own = words.find((word) => word.startSec >= opening - 0.02);
    const sentence = own ? sentencesOf(words, readerSpans).find((each) => each.includes(own)) : undefined;
    const intoSentence = !!sentence && opening - sentence[0]!.startSec >= INTO_SENTENCE_SEC;
    const over = words.filter((word) => word.endSec <= opening + 0.02).reduce((most, word) => Math.max(most, word.endSec + 0.02), -Infinity);
    if (!intoSentence && cuts[0]!.startSec < over - 0.02 && cuts[0]!.endSec > over + 0.1) cuts = [{ ...cuts[0]!, startSec: Math.min(over, opening) }, ...cuts.slice(1)];
  }
  // The hold must not run into whatever was said next, and stops before the next word, whoever says it.
  // The Jake Paul Short (19 Nov) was cut at the end of its beat in the middle of a breath; the hold looked
  // only for speech starting after that, and ran four seconds on to end inside "Ryan". Speech that
  // starts after the cut caps the hold, as it always did; so does any word still to come. Sound already
  // going when the cut ends caps it too when there are no words to go by; with words, a laugh or a
  // breath with no word in it is held over, as it is the reaction.
  // A Short never ends with the next word starting under its last frame: when its last line runs
  // straight on into the next, it takes that line in (when it is short and no question) or ends on an
  // earlier sentence that a pause follows (d7678f, 13dad1 and b5596f whole games, 5 Dec).
  if (words.length) {
    const closing = cuts.at(-1)!;
    const settled = settledEnd(words, closing);
    if (settled !== null) {
      const gap = gapAfter(words, settled);
      closing.endSec = Math.max(closing.startSec + 0.1, settled + Math.min(style.tail, Math.max(0.02, gap - 0.04)));
    }
    // Nor on a line that was cut off, a dangling word, the next item's lead-in or a setup whose answer is
    // outside it (see endingCuts).
    if (pace.ending) {
      const ended = endingCuts(cuts, words, pace.ending, pace.out ?? []);
      cuts = ended.cuts;
      for (const note of ended.notes) pace.onNote?.(note);
    }
  }
  const lastCut = cuts.at(-1)!;
  const end = lastCut.endSec;
  const speech = [...spoke.creator, ...spoke.cohost, ...readerSpans];
  // A sound with no word in it, logged or written, begun within the post-roll is a reaction (a laugh),
  // held rather than stopped before.
  const said = [...words, ...(pace.logged ?? [])];
  const reaction = (span: Span) => words.length > 0 && span.startSec < end + POST_ROLL_SEC && !said.some((word) => word.startSec < span.endSec && span.startSec < word.endSec);
  const nextWord = Math.min(
    durationSec,
    ...speech.filter((span) => span.startSec > end - style.tail + 0.02 && !reaction(span)).map((span) => span.startSec),
    ...(words.length
      ? words.filter((word) => word.endSec > end + 0.02).map((word) => Math.max(end + 0.04, word.startSec))
      : speech.filter((span) => span.startSec <= end - style.tail + 0.02 && span.endSec > end + 0.15).map(() => end + 0.04)),
  );
  // The post-roll is short (about 15 Shorts of the 5 Dec final set ended in 1.5 to 3 s of near silence
  // after their last word): POST_ROLL_SEC after the last word, longer only for a reaction still sounding
  // with no word in it (a laugh) or for a hold the beats ask for (a whole game's final board).
  // (A line the log says was said, that the transcript has no word for, is said too: 6b90ef's "Four.")
  const lastWordEnd = Math.max(words.length ? lastWordIn(words, lastCut) ?? end - style.tail : end - style.tail, ...(pace.logged ?? []).filter((line) => line.startSec >= lastCut.startSec && line.startSec < end).map((line) => Math.min(line.endSec, end)));
  const wanted = hold ? Math.min(FINAL_HOLD, hold.endSec - hold.startSec) : POST_ROLL_SEC;
  let holdTo = lastWordEnd + wanted;
  for (const span of speech) {
    if (span.startSec < holdTo && span.endSec > Math.min(end, lastWordEnd + wanted) && !words.some((word) => word.endSec > end + 0.02 && word.startSec < span.endSec)) holdTo = Math.max(holdTo, Math.min(span.endSec + 0.2, lastWordEnd + FINAL_HOLD));
  }
  // It is held that long and no longer: a beat that ran on past its last word into the room (37c146's
  // "I dare you.", 2.56 s of quiet after it in the 5 Dec renders) is ended at the last word plus the
  // usual post-roll, as one ending early is held to it.
  const want = Math.min(holdTo, nextWord - 0.04);
  lastCut.endSec = want >= end ? want : Math.max(want, lastWordEnd + 0.02, lastCut.startSec + 0.1);
  return cuts;
}

/** A kept piece shorter than this with no word in it, apart from the pieces either side, is a sliver. */
export const SLIVER_SEC = 0.35;

/**
 * Cuts without the slivers: pieces of a few frames with no transcribed word in them, cut apart from the
 * pieces either side (2026-12-05 review: 0.06 to 0.3 s pieces in the d7678f, f9340e, 41a022 and 13dad1
 * whole games and some picks, several of them the first syllable of a word the transcript times a tenth
 * or two later and the cut leaves out, d7678f's "fair" at 236.15 s; each played as a clipped syllable or a
 * flash of a few frames between two jumps). A piece touching the one before or after is part of it.
 */
export function withoutSlivers(cuts: Cut[], words: Timed[]): Cut[] {
  const kept = cuts.filter((cut, i) => {
    if (cut.endSec - cut.startSec >= SLIVER_SEC) return true;
    const apart = (!cuts[i - 1] || cut.startSec - cuts[i - 1]!.endSec > 0.05) && (!cuts[i + 1] || cuts[i + 1]!.startSec - cut.endSec > 0.05);
    return !apart || words.some((word) => (word.startSec + word.endSec) / 2 >= cut.startSec && (word.startSec + word.endSec) / 2 <= cut.endSec);
  });
  return kept.length ? kept : cuts;
}

/** After the last word, this much of the room is kept, unless a reaction or a final board is held longer. */
export const POST_ROLL_SEC = 0.8;
/** A Short's end with less than this after its last word gets a hold of quiet from nearby (see buildEdit). */
export const POST_ROLL_MIN_SEC = 0.5;
/** Before a Short's first word: a little of the room, so the first sound is not its first frame. */
export const PRE_ROLL_SEC = 0.3;
const PRE_ROLL_MIN_SEC = 0.15;
const PRE_ROLL_MAX_SEC = 0.6;
/** A gap shorter than this between a word and the next is no pause: a cut there has the next word under its end. */
export const RUN_ON_SEC = 0.15;
/** The next line a Short's end may take in, to end on a pause: at most this long. */
const NEXT_LINE_SEC = 5;
/** And with a question in them, taken in only with its answer: this long. */
const NEXT_LINE_ASKED_SEC = 8;

/** Whether nobody says or sounds anything in a stretch. */
export function isQuiet(span: Cut, speech: Span[], words: Timed[]): boolean {
  return !speech.some((each) => each.startSec < span.endSec && span.startSec < each.endSec) && !words.some((word) => word.startSec < span.endSec && span.startSec < word.endSec);
}

/** The end of the last word said inside a cut, or null. */
function lastWordIn(words: Timed[], cut: Cut): number | null {
  const inside = words.filter((word) => word.startSec >= cut.startSec - 0.06 && word.endSec <= cut.endSec + 0.02);
  return inside.length ? Math.max(...inside.map((word) => word.endSec)) : null;
}

/** How long after `at` the next word starts (0 when someone is still talking across it). */
export function gapAfter(words: Timed[], at: number): number {
  const next = words.filter((word) => word.endSec > at + 0.02).map((word) => Math.max(at, word.startSec));
  return next.length ? Math.min(...next) - at : Infinity;
}

/**
 * Where a Short's last cut should end so that a pause follows its last word, or null when it already
 * does (or nothing better can be found). When the last word runs straight on into the next (a gap under
 * RUN_ON_SEC), the next lines are taken in when they end, within NEXT_LINE_SEC, on a statement that a
 * pause follows (a question only with its answer, within NEXT_LINE_ASKED_SEC: d7678f's "Are you gonna eat
 * the dog?" and "No! I'm not eating the dog!"); otherwise the cut ends on the latest earlier sentence end
 * that a pause follows.
 */
export function settledEnd(words: Timed[], cut: Cut): number | null {
  const kept = words.filter((word) => word.startSec >= cut.startSec - 0.06 && word.endSec <= cut.endSec + 0.02).sort((a, b) => a.endSec - b.endSec);
  const last = kept.at(-1);
  if (!last || gapAfter(words, last.endSec) >= RUN_ON_SEC) return null;
  // The lines after it, one at a time: a statement a pause follows ends it, best where the next voice is
  // another's or the pause is half a second; a question is only taken in with its answer.
  let at = last.endSec;
  let asked = false;
  let weak: number | null = null;
  for (let lines = 0; lines < 4; lines++) {
    const next = words.filter((word) => word.endSec > at + 0.02).sort((a, b) => a.startSec - b.startSec)[0];
    if (!next) break;
    let end: number | null = null;
    let question = false;
    let edge = next.startSec;
    for (const word of words.filter((each) => each.speaker === next.speaker && each.startSec >= next.startSec - 0.02).sort((a, b) => a.startSec - b.startSec)) {
      if (word.startSec - edge > 0.6) break;
      edge = word.endSec;
      if (endsSentence(word)) {
        end = word.endSec;
        question = /\?["')\]]*$/.test(word.text ?? '');
        break;
      }
    }
    if (end === null) break;
    asked ||= question;
    if (end - last.endSec > (asked ? NEXT_LINE_ASKED_SEC : NEXT_LINE_SEC)) break;
    // (Someone talking across it to past its end is part of it.)
    at = Math.max(end, ...words.filter((word) => word.startSec < end! && word.endSec > end!).map((word) => word.endSec));
    const gap = gapAfter(words, at);
    if (question || gap < RUN_ON_SEC) continue;
    const following = words.filter((word) => word.endSec > at + 0.02).sort((a, b) => a.startSec - b.startSec)[0];
    if (gap >= 0.5 || !following || following.speaker !== next.speaker) return at;
    weak = at;
  }
  if (weak !== null) return weak;
  const earlier = kept.filter((word) => endsSentence(word) && word.endSec < last.endSec - 0.02 && word.endSec >= cut.startSec + 1).sort((a, b) => b.endSec - a.endSec);
  return earlier.find((word) => gapAfter(words, word.endSec) >= RUN_ON_SEC)?.endSec ?? null;
}

/** What a Short's ending is checked against, from the session's record (see endingCuts). */
export interface EndingContext {
  /** The reader's lines, and whether each opens an item, a round or a turn ("Next: A flamethrower."). */
  readerLines?: { startSec: number; endSec: number; text: string; opens: boolean; /** For a line that opens one: when the game logged a move for what it put up (a bid, a placing), when that never had a result (the game stopped in the middle of it). */ unresolvedMoves?: number[] }[];
  /** When the game logged a result (a sale, a lock, a win, a reveal, an item sold or placed) or its end. */
  results?: number[];
  /** The words as they are captioned (the cohost's replies with their record's stops, see cohostLines), when they differ from the transcript's. */
  words?: Timed[];
}

/**
 * The session's record as endingCuts reads it: the reader's lines, each marked when it puts up the next
 * item, round or turn (by its words, or by the game changing item, round or turn as it is read), and when
 * the game logged a result or its end.
 */
export function endingContext(events: SessionEvent[]): EndingContext {
  const game = events.filter((event) => event.type === 'game');
  const which = (event: SessionEvent | undefined) => (event ? JSON.stringify([event.itemNumber ?? event.item ?? null, event.round ?? null, event.guesser ?? null, event.list ?? null]) : '');
  const readerLines = events
    .filter((event) => event.type === 'reader' && event.ms && event.ms > 0 && event.text)
    .map((event) => {
      const before = game.filter((each) => each.t < event.t - 0.5).at(-1);
      const changes = game.some((each) => each.t >= event.t - 0.5 && each.t <= event.t + 2 && before !== undefined && which(each) !== which(before) && each.phase !== 'finished');
      return { startSec: event.t, endSec: event.t + event.ms! / 1000, text: event.text!, opens: OPENS_NEXT.test(event.text!.trim()) || changes };
    });
  // (An item can be logged sold with no sound: 37c146's doctor, 112.76 s.)
  const results = [...events.filter((event) => event.type === 'sound' && ['sale', 'lock', 'win', 'reveal'].includes(event.name ?? '')).map((event) => event.t), ...game.filter((event) => ['sold', 'placed', 'solved', 'finished', 'over'].includes(event.phase ?? '')).map((event) => event.t)];
  // What a line opening an item put up, when the game stopped before its result: the moves made on it.
  // (cae512's "Glowing in the dark", ranked by both and never logged placed; 37c146's home cinema, bid
  // on and never sold: the game's last item, played out, is its whole game's ending, not a lead-in.)
  const opening = readerLines.filter((line) => line.opens);
  for (const [k, line] of opening.entries()) {
    const until = opening[k + 1]?.startSec ?? Infinity;
    if (results.some((t) => t > line.startSec - 0.5 && t < until)) continue;
    const first = game.find((event) => event.t >= line.startSec - 0.5 && event.t <= line.startSec + 2);
    if (!first) continue;
    const moves = game.filter((event) => event !== first && event.t > line.startSec && event.t < until && which(event) === which(first) && event.phase !== 'finished').map((event) => event.t);
    if (moves.length) Object.assign(line, { unresolvedMoves: moves });
  }
  return { readerLines, results };
}

/** A reader's line that puts up the next item, round or turn. */
export const OPENS_NEXT = /^(?:next\b|first up\b|and finally\b|finally\b|last one\b|round \w+[.!]?$|.*'s turn[.!]?$)/i;
/** A word no line ends on. */
const DANGLING = /^(?:a|an|the|your|my|his|her|their|our|its|to|of|and|but|or|nor|with|for|at|in|on|from|by|into|onto|about|than|as|if|because|cause|cuz|is|are|was|were|be|been|am|i|i'm|you're|we're|they're|he's|she's|it's|that's|um+|uh+)$/i;
/** A line that hands over to the next round or item: what a Short ends before, never on. */
const HANDS_OVER = /^(?:all right|alright|okay|ok|now|right|so)\b[,.]?\s+.*\b(?:let'?s (?:see|go|do|start|play|begin|get)|your turn|my turn|next (?:one|round|item|card|up))\b/i;
/** A reader's line putting up the next item this near the end of a Short (as it plays) is its lead-in, not its subject. */
const LEAD_IN_TAIL_SEC = 10;
/** How far back an ending may be moved; further than this and it is left as it was (and logged). */
const ENDING_BACK_MAX_SEC = 15;
/** A question answered this soon after, outside the cut, leaves its answer out. */
const ANSWER_WITHIN_SEC = 2.5;
/** And the answer is taken in when its sentence is finished this soon after the question. */
const ANSWER_TAKEN_SEC = 6;
/** How far another voice's word may start before a word ends, for a cut there to still be clean. */
const CLEAN_OVERLAP_SEC = 0.08;
/** An unfinished last line whose speaker carries straight on is finished instead, when that takes this little more. */
const FINISH_LINE_SEC = 2.5;

/**
 * A Short's last cut ended where it should, by what was said at the end (the 6 Dec endings review: the
 * word and sentence audit passed these, because the fault is in the recording itself). A Short never ends
 * on:
 *  - a line that was itself cut off or left unfinished in the recording: 0130bf's "You really think a s",
 *    when Joel spoke over Gremlin; b5596f's "before you even clear your", when the reader came in;
 *  - a word no line ends on, or a line its speaker carries straight on from ("your", a trailing comma);
 *  - the reader putting up the next item or round, when that item's result is not in the Short
 *    ("Next: A flamethrower.", "Next: A vending machine.");
 *  - a line handing over to the next round ("All right, let's see what you have"), or a question whose
 *    answer comes straight after, outside the cut (which is taken in instead, when it is short).
 * The end moves back to the last complete line before it, never past a result the Short rings (a payoff is
 * never cut to make an ending) and never more than ENDING_BACK_MAX_SEC; when it cannot, it is left and the
 * reason given. `words` are the session's words; the reader's words share the cohost's track and are told
 * apart by `ctx.readerLines`.
 */
export function endingCuts(cutsIn: Cut[], wordsIn: Timed[], ctx: EndingContext, out: Span[] = []): { cuts: Cut[]; notes: string[] } {
  let cuts = cutsIn.map((cut) => ({ ...cut }));
  const notes: string[] = [];
  const readers = ctx.readerLines ?? [];
  const mid = (word: Span) => (word.startSec + word.endSec) / 2;
  const inReader = (word: Timed) => readers.find((line) => mid(word) >= line.startSec - 0.08 && mid(word) <= line.endSec + 0.12);
  const words = (ctx.words ?? wordsIn)
    .filter((word) => word.endSec > word.startSec)
    .map((word): Timed => ({ ...word, speaker: word.speaker === 'cohost' && inReader(word) ? 'producer' : word.speaker }))
    .sort((a, b) => a.startSec - b.startSec);
  const kept = (span: Span) => cuts.some((cut) => mid(span) >= cut.startSec && mid(span) <= cut.endSec);
  const theirs = (word: Timed) => words.filter((each) => each.speaker === word.speaker);
  const nextOwn = (word: Timed) => theirs(word).find((each) => each.startSec >= word.endSec - 0.02 && each !== word);
  const bare = (word: Timed) => (word.text ?? '').replace(/[^a-z']/gi, '');
  // Whether a line can end on this word: a stop, or the end of a turn that nobody cut into.
  const complete = (word: Timed) => {
    const text = word.text ?? '';
    if (endsSentence(word)) return true;
    if (/-$/.test(text) || (/^[a-z]$/i.test(bare(word)) && !/^(?:i|a)$/i.test(bare(word)))) return false;
    if (/[,;:…]$/.test(text) || DANGLING.test(bare(word))) return false;
    const next = nextOwn(word);
    if (next && next.startSec - word.endSec < SENTENCE_JOIN_SEC) return false;
    // Cut off: another voice (the other player, or the reader) comes in as it stops (the start of their
    // turn, not a word in the middle of one).
    return !words.some((other) => other.speaker !== word.speaker && other.startSec >= word.endSec - 0.02 && other.startSec <= word.endSec + 0.3 && !theirs(other).some((before) => before !== other && before.endSec > other.startSec - 0.3 && before.startSec < other.startSec));
  };
  // Whether a cut can end just after this word without ending inside anyone's.
  // (A word of another voice starting up to CLEAN_OVERLAP_SEC before it ends is the transcript's timing,
  // not speech cut into: 0130bf's "...where you will be retuned" ends 0.05 s after Gremlin's "You" starts.)
  const clean = (word: Timed) => !words.some((other) => other !== word && other.startSec < word.endSec - (other.speaker === word.speaker ? 0.02 : CLEAN_OVERLAP_SEC) && other.endSec > word.endSec + 0.02);
  const sentenceStart = (word: Timed) => {
    const list = theirs(word);
    let i = list.indexOf(word);
    while (i > 0 && !breaksOff(list[i - 1]!) && list[i]!.startSec - list[i - 1]!.endSec < SENTENCE_JOIN_SEC) i--;
    return list[i]!;
  };
  const played = (list: Cut[]) => list.reduce((sum, cut) => sum + (cut.endSec - cut.startSec), 0);
  const results = ctx.results ?? [];
  const endAfter = (word: Timed) => {
    const following = words.filter((each) => each.endSec > word.endSec + 0.02).map((each) => Math.max(word.endSec, each.startSec));
    const gap = following.length ? Math.min(...following) - word.endSec : Infinity;
    return word.endSec + Math.min(TAIL, Math.max(0.02, gap - 0.04));
  };
  const runsOn = (word: Timed) => {
    const next = nextOwn(word);
    return !!next && next.startSec - word.endSec < RUN_ON_SEC && !kept(next);
  };
  // The cut taken on to the end of the sentence its last word's speaker carries straight on with, when that
  // ends within FINISH_LINE_SEC, clean, and outside what the Short leaves out. False when it does not.
  const finish = (last: Timed, end: number) => {
    const rest: Timed[] = [];
    for (let word = nextOwn(last); word && word.startSec - (rest.at(-1) ?? last).endSec < SENTENCE_JOIN_SEC && word.endSec - last.endSec <= FINISH_LINE_SEC; word = nextOwn(word)) {
      rest.push(word);
      if (breaksOff(word)) break;
    }
    const to = rest.at(-1);
    if (!to || !endsSentence(to) || !clean(to) || kept(to) || out.some((span) => span.startSec < to.endSec && span.endSec > end)) return false;
    cuts[cuts.length - 1]!.endSec = Math.max(end, endAfter(to));
    notes.push(`its last line is finished ("…${[last, ...rest].map((w) => w.text).join(' ')}")`);
    return true;
  };
  const endAt = (at: number) => inOrder(cuts.filter((cut) => cut.startSec < at - 0.05).map((cut) => ({ ...cut, endSec: Math.min(cut.endSec, at) })));
  for (let pass = 0; pass < 8; pass++) {
    const end = cuts.at(-1)!.endSec;
    const said = words.filter(kept);
    const last = said.at(-1) && said.reduce((latest, word) => (word.endSec > latest.endSec ? word : latest));
    if (!last) break;
    let from: number | null = null;
    let why = '';
    // The reader putting up what comes next, with its result left out of the Short.
    // (Only at the end: a Short that opens on the reader putting up the item it is about is another thing.)
    const playedAfter = (t: number) => cuts.reduce((sum, cut) => sum + Math.max(0, cut.endSec - Math.max(cut.startSec, t)), 0);
    // (A line is in the Short when any of it is: the log's time for it can be before its first word.)
    // (Nor is a line putting up an item the game stopped in the middle of, when a move made on it is in the
    // Short: there is no result to leave out.)
    const playing = (line: (typeof readers)[number]) => line.unresolvedMoves?.some((t) => cuts.some((cut) => t >= cut.startSec && t <= cut.endSec)) ?? false;
    const opening = readers.filter((line) => line.opens && !playing(line) && playedAfter(line.startSec) <= LEAD_IN_TAIL_SEC && cuts.some((cut) => cut.startSec < line.endSec && cut.endSec > line.startSec + 0.1) && !results.some((t) => t > line.startSec - 0.5 && t <= end + RESULT_REACH_SEC)).sort((a, b) => a.startSec - b.startSec)[0];
    if (opening) {
      from = opening.startSec;
      why = `the reader puts up what comes next ("${opening.text}") and its result is not in the Short`;
    } else if (endsSentence(last) && runsOn(last) && finish(last, end)) {
      // (A stop its speaker runs straight on from, with no breath, is taken on to the end of the next sentence
      // when that ends soon: fc1d12's "I was this close to esports." with "One more question away." 0.04 s
      // after. When it does not, the stop is the end: 13dad1's "He's an entertainer." with "So as an
      // entertainer, ..." 0.06 s after.)
      continue;
    } else if (!complete(last)) {
      // Finished, when its speaker carries straight on and ends the sentence soon (0.3 s later: ecd0db's
      // "Fine, pizza." had been cut after "Fine,").
      if (finish(last, end)) continue;
      from = sentenceStart(last).startSec;
      why = `its last line stops unfinished ("…${theirs(last).filter((w) => w.startSec >= from! - 0.02 && w.endSec <= last.endSec + 0.02).map((w) => w.text).join(' ')}")`;
    } else {
      const head = sentenceStart(last);
      const line = theirs(last).filter((w) => w.startSec >= head.startSec - 0.02 && w.endSec <= last.endSec + 0.02);
      const text = line.map((w) => w.text).join(' ');
      if (last.speaker !== 'producer' && HANDS_OVER.test(text)) {
        from = head.startSec;
        why = `its last line hands over to what comes next ("${text}")`;
      } else if (last.speaker !== 'producer' && /\?["')\]]*$/.test(last.text ?? '')) {
        const answer = words.find((w) => w.speaker !== last.speaker && w.speaker !== 'producer' && w.startSec > last.endSec - 0.05 && !kept(w));
        if (answer && answer.startSec - last.endSec < ANSWER_WITHIN_SEC) {
          const closes = theirs(answer).find((w) => w.startSec >= answer.startSec - 0.02 && (endsSentence(w) || w.endSec - answer.startSec > ANSWER_TAKEN_SEC));
          const to = closes && endsSentence(closes) && closes.endSec - last.endSec <= ANSWER_TAKEN_SEC && clean(closes) ? closes : null;
          if (to && !out.some((span) => span.startSec < to.endSec && span.endSec > end)) {
            cuts[cuts.length - 1]!.endSec = endAfter(to);
            notes.push(`the question "${text}" is answered straight after, so the answer is taken in`);
            continue;
          }
          from = head.startSec;
          why = `its last line asks "${text}" and the answer is not in the Short`;
        }
      }
    }
    if (from === null) break;
    // The last complete line before it, that a cut can end clean after.
    const back = said.filter((w) => w.endSec <= from! + (w.speaker === last.speaker ? 0.02 : CLEAN_OVERLAP_SEC) && w.speaker !== undefined && complete(w) && clean(w) && w.endSec > cuts[0]!.startSec + 1).sort((a, b) => b.endSec - a.endSec)[0];
    // (A reply laid on the voice from its record, where the transcript heard other words for the same sound
    // (cae512's "不客气。", transcribed "book a T"), ends where the transcript's words of it end.)
    let last2 = back;
    if (back && back.speaker !== 'creator' && !wordsIn.some((w) => Math.abs(w.startSec - back.startSec) < 0.005 && Math.abs(w.endSec - back.endSec) < 0.005)) {
      for (const w of wordsIn.filter((each) => each.speaker === 'cohost' && each.endSec > each.startSec).sort((a, b) => a.startSec - b.startSec)) {
        if (w.startSec < last2!.endSec + 0.3 && w.endSec > last2!.endSec && w.startSec >= back.startSec - 0.3 && w.endSec <= from - 0.02) last2 = { ...w, text: back.text };
      }
    }
    const to = last2 ? endAfter(last2) : null;
    // (Counted from the ending it was given, over every move: never more than ENDING_BACK_MAX_SEC in all.)
    const lost = to === null ? Infinity : Math.max(played(cuts), played(cutsIn)) - played(endAt(to));
    const payoff = to === null ? undefined : results.find((t) => t > to + RESULT_REACH_SEC && t <= end + 0.05 && cuts.some((cut) => cut.startSec <= t + 0.05));
    if (to === null || lost > ENDING_BACK_MAX_SEC || payoff !== undefined) {
      notes.push(`the ending was left as it is, though ${why}: ${to === null ? 'there is no complete line before it' : payoff !== undefined ? `ending earlier would lose the result at ${payoff.toFixed(2)} s` : `ending earlier would lose ${lost.toFixed(1)} s`}`);
      break;
    }
    cuts = endAt(to);
    notes.push(`it ends on "${back!.text}" at ${back!.endSec.toFixed(2)} s, because ${why}`);
  }
  return { cuts, notes };
}

/**
 * A stretch of `lengthSec` with nobody in it, inside [from, to], as near `near` as there is one, never
 * touching `avoid`. Null when there is none. The hold a Short's end or start is padded with: the room as
 * it was then, not silence made up.
 */
export function quietStretch(from: number, to: number, lengthSec: number, near: number, speech: Span[], words: Timed[], avoid: Cut[] = []): Cut | null {
  const busy = inOrder([...speech, ...words, ...avoid].map((span) => ({ startSec: span.startSec - 0.1, endSec: span.endSec + 0.1 })));
  const free: Cut[] = [];
  let edge = from;
  for (const span of busy) {
    if (span.startSec > edge) free.push({ startSec: edge, endSec: Math.min(span.startSec, to) });
    edge = Math.max(edge, span.endSec);
    if (edge >= to) break;
  }
  if (edge < to) free.push({ startSec: edge, endSec: to });
  const fits = free.filter((span) => span.endSec - span.startSec >= lengthSec - 1e-9);
  if (!fits.length) return null;
  // The part of each free stretch nearest `near`.
  const placed = fits.map((span) => {
    const startSec = Math.min(Math.max(near - lengthSec / 2, span.startSec), span.endSec - lengthSec);
    return { startSec, endSec: startSec + lengthSec };
  });
  return placed.sort((a, b) => Math.abs(a.startSec + lengthSec / 2 - near) - Math.abs(b.startSec + lengthSec / 2 - near))[0]!;
}

/** The hold a whole game asks for on its end: its last beat, when nobody is in it (see planCuts). */
export function holdBeat(beats: Cut[], speech: Span[], words: Timed[]): Cut | null {
  const sorted = [...beats].sort((a, b) => a.startSec - b.startSec);
  return sorted.length > 1 && isQuiet(sorted.at(-1)!, speech, words) ? sorted.at(-1)! : null;
}

/**
 * A Short's first and last cut, finished (editorial evaluation, 5 Dec).
 *
 * It opens a little before its first word, on the room, with the game's board already drawn: the dog
 * Short (d7678f) opened on its first word at 0.00 s, and the samurai Short (6b90ef) half a second before
 * the game had drawn anything. A lead-in of more than PRE_ROLL_MAX_SEC with nobody in it is trimmed; one
 * with no room before the word (another word runs straight into it) is a short stretch of the room from
 * just before, where nobody speaks.
 *
 * It ends with a pause after its last word: when the source has none (the next word follows at once),
 * a short stretch of the room from after the end, before the board changes, is held; a whole game's
 * final board is held over the stretch its beats asked for (`hold`). Every such stretch is the room as
 * recorded, never silence made up, and never inside a stretch left out.
 */
export function shortEdges(cutsIn: Cut[], ctx: { speech: Span[]; words: Timed[]; changes: number[]; durationSec: number; hold?: Cut | null; out?: Span[] }): Cut[] {
  const cuts = cutsIn.map((cut) => ({ ...cut }));
  if (!cuts.length) return cuts;
  const { speech, words, changes } = ctx;
  const avoid = ctx.out ?? [];
  const touchesOut = (from: number, to: number) => avoid.some((span) => span.startSec < to && from < span.endSec);
  const first = cuts[0]!;
  const firstWord = words.filter((word) => word.startSec >= first.startSec - 0.02 && word.startSec < first.endSec).sort((a, b) => a.startSec - b.startSec)[0];
  const onsets = [...(firstWord ? [firstWord.startSec] : []), ...speech.filter((span) => span.startSec >= first.startSec - 0.05 && span.startSec < first.endSec).map((span) => span.startSec)];
  const onset = onsets.length ? Math.min(...onsets) : null;
  // When the game first drew its board.
  const drawn = changes.length ? Math.min(...changes) + 0.05 : -Infinity;
  if (onset !== null) {
    if (first.startSec < drawn && drawn <= onset - 0.1) first.startSec = drawn;
    if (onset - first.startSec > PRE_ROLL_MAX_SEC) first.startSec = Math.max(first.startSec, onset - PRE_ROLL_SEC);
  }
  if (firstWord && firstWord.startSec - first.startSec < PRE_ROLL_MIN_SEC) {
    const want = firstWord.startSec - PRE_ROLL_SEC;
    const blocked =
      words.some((word) => word !== firstWord && word.endSec > want + 0.02 && word.startSec < firstWord.startSec - 0.02) ||
      speech.some((span) => (span.endSec > want && span.endSec < firstWord.startSec - 0.02) || (span.startSec < want - 0.1 && span.endSec >= firstWord.startSec));
    if (!blocked) {
      const from = drawn > want && drawn <= firstWord.startSec - PRE_ROLL_MIN_SEC ? drawn : want;
      if (!touchesOut(from, first.startSec)) first.startSec = Math.max(0, Math.min(first.startSec, from));
    } else {
      // (A result between it and the first word is not rung: see buildEdit.) Only from after the board last
      // changed before the first word: the b5596f whole game opened on an empty board before its first
      // item's card, and the d7678f dog Short on the hot tub's card and an old budget, then jumped.
      const boardFrom = Math.max(drawn, ...changes.filter((t) => t <= firstWord.startSec).map((t) => t + 0.05));
      const pad = quietStretch(Math.max(0, firstWord.startSec - 30, boardFrom), first.startSec, PRE_ROLL_SEC, first.startSec, speech, words, avoid);
      if (pad) cuts.unshift(pad);
    }
  }
  const last = cuts.at(-1)!;
  const lastWord = lastWordIn(words, last);
  if (lastWord !== null) {
    const holdSec = ctx.hold ? Math.min(FINAL_HOLD, ctx.hold.endSec - ctx.hold.startSec) : 0;
    const have = last.endSec - lastWord;
    if (have < (ctx.hold ? holdSec : POST_ROLL_MIN_SEC) - 0.05) {
      const need = (ctx.hold ? holdSec : POST_ROLL_SEC) - have;
      let pad: Cut | null = null;
      if (ctx.hold && ctx.hold.startSec >= last.endSec && !touchesOut(ctx.hold.startSec, ctx.hold.startSec + need)) pad = { startSec: ctx.hold.startSec, endSec: ctx.hold.startSec + Math.min(need, holdSec) };
      else {
        const nextChange = Math.min(ctx.durationSec, ...changes.filter((t) => t > lastWord + 0.05));
        pad = quietStretch(last.endSec, Math.min(nextChange, last.endSec + 30), Math.max(0.3, need), last.endSec, speech, words, avoid);
      }
      if (pad && pad.endSec - pad.startSec >= 0.25) cuts.push(pad);
    }
  }
  return cuts;
}

type Timed = Span & { text?: string; speaker?: string };

/** A sentence's stop run straight into the next one's capital: "door.One", "wins?Doctor's". */
const GLUED = /([a-z0-9][.!?]+["”')\]]*)(?=["“]?[A-Z])/g;
/** Text with a space put back wherever one sentence runs into the next. */
export const unglue = (text: string) => text.replace(GLUED, '$1 ');

/**
 * Words with two sentences run together in one ("out.So") split in two, the time shared by their
 * letters: a sentence ends inside such a word, and the cut, the hold and the captions need to see it.
 * The record of a reply on 25 Nov ran every sentence into the next one, and a transcription can do the
 * same where they were said in one breath.
 */
export function splitGlued<T extends Timed>(words: T[]): T[] {
  return words.flatMap((word) => {
    const parts = word.text ? unglue(word.text).split(' ').filter(Boolean) : [];
    if (parts.length < 2) return [word];
    const letters = parts.reduce((sum, part) => sum + part.length, 0);
    let at = word.startSec;
    return parts.map((part) => {
      const endSec = at + ((word.endSec - word.startSec) * part.length) / letters;
      const piece = { ...word, text: part, startSec: at, endSec };
      at = endSec;
      return piece;
    });
  });
}

/** Two beats this close, with a line the transcript missed between them, are kept joined. */
const BRIDGE_SEC = 3.5;

/**
 * Lines the session log records as said, where the transcript (events/words.json) has no word: local
 * Whisper leaves out short loud ones, often the bids ("Four.", "$2."). The creator's are logged by the
 * live speech-to-text a second or two after they were said (`you-text`), so the line is placed on the
 * creator's sound in the second and a half or so before that, longer for more words; the cohost's
 * (`cohost-reply`) are logged as they start, with their length. A line is left out when the transcript
 * has a word of that speaker's there, or nobody's sound is on that track there.
 */
export function unwrittenLines(events: { t: number; type: string; text?: string; durationSec?: number }[], words: Timed[], spoke: Record<OnCameraSpeaker, Span[]>): (Span & { text: string; speaker: OnCameraSpeaker })[] {
  const out: (Span & { text: string; speaker: OnCameraSpeaker })[] = [];
  for (const event of events) {
    const speaker: OnCameraSpeaker | null = event.type === 'you-text' ? 'creator' : event.type === 'cohost-reply' ? 'cohost' : null;
    if (!speaker || !event.text?.trim()) continue;
    const count = event.text.trim().split(/\s+/).length;
    const from = speaker === 'creator' ? event.t - 1.6 - 0.3 * count : event.t;
    const to = speaker === 'creator' ? event.t - 0.2 : event.t + (event.durationSec ?? 0.3 * count);
    if (words.some((word) => word.speaker === speaker && word.startSec < to + 0.4 && word.endSec > from)) continue;
    const heard = spoke[speaker].filter((span) => span.startSec < to && span.endSec > from);
    if (!heard.length) continue;
    const line = { startSec: Math.max(from, heard[0]!.startSec), endSec: Math.min(to, heard.at(-1)!.endSec), text: event.text.trim(), speaker };
    // (The creator's line is sometimes logged twice, a moment apart.)
    const same = out.find((each) => each.speaker === speaker && each.startSec < line.endSec && line.startSec < each.endSec);
    if (same) same.endSec = Math.max(same.endSec, line.endSec);
    else if (line.endSec > line.startSec) out.push(line);
  }
  return out;
}
/** A word that closes a sentence. */
const endsSentence = (word: Timed) => /[.?!]["')\]]*$/.test(word.text ?? '');

/** One speaker's words this close together, with no stop between them, are one sentence (as sessionUnits joins them). */
export const SENTENCE_JOIN_SEC = 0.9;
/** A word cut off by the speaker ("th-") ends what they were saying. */
const breaksOff = (word: Timed) => endsSentence(word) || /-$/.test(word.text ?? '');

/** Who says a word: the cohost's track carries the reader's lines too. */
const voiceOf = (word: Timed, readerSpans: Span[]) => (word.speaker === 'cohost' && readerSpans.some((span) => (word.startSec + word.endSec) / 2 >= span.startSec && (word.startSec + word.endSec) / 2 <= span.endSec) ? 'producer' : (word.speaker ?? ''));

/**
 * The session's sentences, each a run of one speaker's words in order. The reader shares the cohost's
 * track: its words (inside `readerSpans`) are a speaker of their own, so a reader's line and a reply said
 * straight after it are never one sentence.
 */
export function sentencesOf(words: Timed[], readerSpans: Span[] = []): Timed[][] {
  const who = (word: Timed) => voiceOf(word, readerSpans);
  const by = new Map<string, Timed[]>();
  for (const word of words) if (word.endSec > word.startSec) by.set(who(word), [...(by.get(who(word)) ?? []), word]);
  const out: Timed[][] = [];
  for (const list of by.values()) {
    list.sort((a, b) => a.startSec - b.startSec);
    let run: Timed[] = [];
    for (const word of list) {
      const last = run.at(-1);
      if (last && (breaksOff(last) || word.startSec - last.endSec >= SENTENCE_JOIN_SEC)) {
        out.push(run);
        run = [];
      }
      run.push(word);
    }
    if (run.length) out.push(run);
  }
  return out.sort((a, b) => a[0]!.startSec - b[0]!.startSec);
}

/** Whether a word is heard in the cut: its middle is inside one. */
const keptIn = (cuts: Cut[], word: Timed) => cuts.some((cut) => (word.startSec + word.endSec) / 2 >= cut.startSec && (word.startSec + word.endSec) / 2 <= cut.endSec);

/** The sentences some of which a set of cuts keeps and some of which it drops. */
export function splitSentences(cuts: Cut[], sentences: Timed[][]): Timed[][] {
  return sentences.filter((sentence) => sentence.length > 1 && sentence.some((word) => keptIn(cuts, word)) && !sentence.every((word) => keptIn(cuts, word)));
}

/** A beat that opens this far into a sentence opens in the middle of it, and the sentence is finished back to its start. */
const INTO_SENTENCE_SEC = 0.5;

/** A split sentence is finished when that takes at most this much more of it (the game style's is PACING.game.finishSec, 4 s). */
const FINISH_SENTENCE_SEC = 2.5;
/** Or left out, when this little of it was kept. */
const DROP_FRAGMENT_SEC = 3;
/**
 * A fragment said under another speaker's kept line cannot be left out without cutting into their words,
 * so it is finished when that takes this much more (7506d8: Joel's "I just demolish you" under Gremlin's
 * "Doctor Strange rewrites the... Demolish.", the head of it 4.9 s back).
 */
const FINISH_UNDER_SEC = 6;

/**
 * Cuts that never keep part of a sentence and drop the rest (the 5 Dec cut audit: 103 sentences split
 * across the 82 Shorts and whole games of the 19 sessions). A sentence split by a cut edge is finished
 * (the rest of it put in) when that is short and does not reach into anything left out, or when most of
 * it was kept; otherwise what was kept of it is taken out. A sentence still split after that is one that
 * runs on for many seconds without a stop in the transcript: it is left as it is.
 */
export function wholeSentences(cutsIn: Cut[], sentences: Timed[][], out: Span[] = [], durationSec = Infinity, opts: { /** How much more of a sentence may be put in to finish it. */ finishSec?: number; /** Finish a sentence whenever it can be finished, rather than drop a short fragment (the game style). */ keep?: boolean } = {}): Cut[] {
  const finishSec = opts.finishSec ?? FINISH_SENTENCE_SEC;
  let cuts = inOrder(cutsIn);
  const all = sentences.flat();
  const sentenceOf = new Map<Timed, Timed[]>(sentences.flatMap((sentence) => sentence.map((word) => [word, sentence] as [Timed, Timed[]])));
  const removed = new Set<Timed[]>();
  const finished = new Set<Timed[]>();
  for (let pass = 0; pass < 6; pass++) {
    const split = splitSentences(cuts, sentences);
    if (!split.length) break;
    let changed = false;
    for (const sentence of split) {
      if (!splitSentences(cuts, [sentence]).length) continue;
      const kept = sentence.filter((word) => keptIn(cuts, word));
      const keptSec = kept.reduce((sum, word) => sum + (word.endSec - word.startSec), 0);
      const allSec = sentence.reduce((sum, word) => sum + (word.endSec - word.startSec), 0);
      // (Never from or to the middle of someone else's word said across its edge: the word is taken in.)
      const across = (at: number) => all.find((word) => word.startSec < at - 0.02 && word.endSec > at + 0.02);
      const from = sentence[0]!.startSec - 0.05;
      const to = sentence.at(-1)!.endSec + 0.1;
      const fill = { startSec: Math.max(0, Math.min(from, (across(from)?.startSec ?? Infinity) - 0.02)), endSec: Math.min(durationSec, Math.max(to, (across(to)?.endSec ?? -Infinity) + 0.02)) };
      const missing = fill.endSec - fill.startSec - cuts.reduce((sum, cut) => sum + Math.max(0, Math.min(cut.endSec, fill.endSec) - Math.max(cut.startSec, fill.startSec)), 0);
      // (Said under another speaker's kept words: leaving it out would cut theirs.)
      const under = kept.some((word) => all.some((other) => other.speaker !== word.speaker && keptIn(cuts, other) && other.startSec < word.endSec && word.startSec < other.endSec));
      const canFinish = !out.some((span) => span.startSec < fill.endSec && fill.startSec < span.endSec) && missing <= (under ? Math.max(FINISH_UNDER_SEC, finishSec) : finishSec);
      const span = { startSec: kept[0]!.startSec - 0.03, endSec: kept.at(-1)!.endSec + 0.03 };
      const total = cuts.reduce((sum, cut) => sum + (cut.endSec - cut.startSec), 0);
      // (Never taking out a word of a sentence that was finished: that would split it again.)
      const clashes = [...finished].some((other) => other !== sentence && other.some((word) => word.startSec < span.endSec + 0.05 && span.startSec - 0.05 < word.endSec));
      // (Nor a fragment said under another speaker's kept line that runs on past it: taking it out would cut
      // their line in two. The f9340e tight cut lost the reader's "Then a pizza delivery guy." to Joel's
      // mumble under it, and kept 0.28 s of the room in its place, 2026-12-05 review. Such a fragment is
      // left as it is. A line said wholly inside the fragment goes with it, whole.)
      const cutsInTwo = kept.some((word) => all.some((other) => other.speaker !== word.speaker && keptIn(cuts, other) && other.startSec < word.endSec && word.startSec < other.endSec && (sentenceOf.get(other) ?? [other]).some((each) => keptIn(cuts, each) && (each.endSec > span.endSec + 0.02 || each.startSec < span.startSec - 0.02))));
      const canDrop = span.endSec - span.startSec <= DROP_FRAGMENT_SEC && total - (span.endSec - span.startSec) > 1 && !clashes && !cutsInTwo;
      // (A sentence taken out once and split again by what another one put back is finished, so this ends.)
      // (In the game style a sentence that can be finished always is: its words are dialogue, and only one
      // that cannot be, reaching into something left out or too far, is taken out.)
      if (canFinish && (opts.keep || keptSec >= allSec / 2 || missing <= 1.2 || !canDrop || removed.has(sentence))) {
        cuts = inOrder([...cuts, fill]);
        finished.add(sentence);
        changed = true;
      } else if (canDrop && !removed.has(sentence)) {
        cuts = cuts.flatMap((cut) => {
          if (cut.endSec <= span.startSec || cut.startSec >= span.endSec) return [cut];
          return [{ ...cut, endSec: span.startSec }, { ...cut, startSec: span.endSec }].filter((piece) => piece.endSec - piece.startSec >= 0.1);
        });
        removed.add(sentence);
        changed = true;
      }
    }
    if (!changed) break;
    // (Each pass's edges are put back outside words before the next looks at them.)
    cuts = inOrder(wholeWords(cuts, all, durationSec));
  }
  return cuts;
}

/**
 * Where the line being said at `at` began: the first word of its sentence, no earlier than `floor`.
 * Null when no word is being said there (the sound before `at` is not a line).
 */
export function lineStart(words: Timed[], at: number, floor: number): number | null {
  const said = words.filter((word) => word.startSec < at - 0.02 && word.endSec > floor);
  if (!said.length || said.at(-1)!.endSec < at - 0.6) return null;
  // (A sentence already finished before `at` is not a line in progress: f77276's "Am I Black Widow?" Short
  // opened on Joel's "No." said 0.2 s before it, the answer to a question the Short left out, 2026-12-07
  // review.)
  if (!said.some((word) => word.endSec > at + 0.02) && endsSentence(said.at(-1)!)) return null;
  let first = said.length - 1;
  while (first > 0 && !endsSentence(said[first - 1]!) && said[first - 1]!.startSec >= floor) first--;
  return said[first]!.startSec;
}

/**
 * Where the lines being said at `at` end: for each speaker in the middle of one, the end of the word in
 * progress and of the rest of that sentence, as long as the whole of it ends by `ceiling` (otherwise
 * just the word in progress). A word that starts a new sentence is never taken in. Null when nobody is
 * in the middle of a line at `at`.
 */
export function lineEnd(words: Timed[], at: number, ceiling: number): number | null {
  let to: number | null = null;
  for (const speaker of new Set(words.map((word) => word.speaker))) {
    const theirs = words.filter((word) => word.speaker === speaker);
    const before = theirs.filter((word) => word.startSec < at - 0.02).at(-1);
    // A beat that ends after a finished sentence, or well after the last word, is not cutting them off.
    if (!before || (before.endSec <= at + 0.02 && (endsSentence(before) || at - before.endSec > 0.25))) continue;
    let end = before.endSec;
    let last = before;
    let finished = endsSentence(before);
    for (const word of theirs.filter((each) => each.startSec >= at - 0.02)) {
      if (finished || word.startSec - last.endSec > 0.6) break;
      if (word.endSec > ceiling) {
        end = before.endSec;
        break;
      }
      end = word.endSec;
      last = word;
      finished = endsSentence(word);
    }
    to = Math.max(to ?? 0, end);
  }
  return to !== null && to > at ? to : null;
}

/**
 * Cuts moved so none starts or ends inside a word. An edge inside the first word of a line moves to
 * before that word: the cut opens on it whole, or ends before it. An edge inside any other word moves
 * past it: the cut ends once the word is finished, or opens on the word after it, rather than on the
 * tail of one. No edge moves more than six tenths of a second or into the next or last cut; one that
 * cannot move that way moves the other, so the word is left out whole.
 */
export function wholeWords(cuts: Cut[], words: Timed[], durationSec: number): Cut[] {
  const out = cuts.map((cut) => ({ ...cut }));
  const inside = (at: number) => words.find((word) => word.startSec < at - 0.02 && word.endSec > at + 0.02);
  // Where the word before this one ended, and whether this one starts a line.
  const endBefore = (word: Timed) => words.filter((each) => each !== word && each.endSec <= word.startSec + 0.02).reduce((most, each) => Math.max(most, each.endSec), -Infinity);
  const beginsLine = (word: Timed) => {
    const before = words.filter((each) => each !== word && each.endSec <= word.startSec + 0.02).at(-1);
    return !before || endsSentence(before) || word.startSec - before.endSec >= 0.6;
  };
  const startAfter = (word: Timed) => Math.min(word.endSec + 0.02, words.find((each) => each !== word && each.startSec >= word.endSec - 0.02)?.startSec ?? Infinity);
  out.forEach((cut, i) => {
    const next = out[i + 1];
    const last = out[i - 1];
    // (Twice: where two people talk at once an edge can sit in a word of each.)
    for (let pass = 0; pass < 2; pass++) {
      const ending = inside(cut.endSec);
      if (ending) {
        const back = Math.max(ending.startSec - 0.02, endBefore(ending));
        const following = words.find((each) => each !== ending && each.startSec >= ending.endSec - 0.02)?.startSec ?? Infinity;
        const on = Math.min(ending.endSec + 0.06, Math.max(ending.endSec, following), next?.startSec ?? durationSec, durationSec);
        const canGoOn = on >= ending.endSec - 0.02 && ending.endSec - cut.endSec <= 0.6;
        const canGoBack = back > cut.startSec + 0.1 && cut.endSec - back <= 0.6;
        if (canGoOn && !(beginsLine(ending) && canGoBack)) cut.endSec = on;
        else if (back > cut.startSec + 0.1) cut.endSec = back;
      }
      const starting = inside(cut.startSec);
      if (starting) {
        const back = Math.max(starting.startSec - 0.04, endBefore(starting), last?.endSec ?? 0);
        const on = startAfter(starting);
        const canGoBack = back <= starting.startSec + 0.02 && cut.startSec - starting.startSec <= 0.6;
        if (canGoBack && (beginsLine(starting) || on >= cut.endSec - 0.1)) cut.startSec = back;
        else if (on < cut.endSec - 0.1) cut.startSec = on;
      }
    }
  });
  return out;
}

/**
 * Where the quietest hundredth of a second between `from` and `to` ends, all the tracks' loudness (one
 * value per WINDOW, from each track's offset on the session clock) added up: where to stop when two
 * words run into each other. (The end of it, so the dip itself is kept and the next word is not.)
 */
export function quietestAt(tracks: { offsetSec: number; loud: number[] }[], from: number, to: number, window = WINDOW): number {
  let best = to;
  let least = Infinity;
  for (let step = 0; from + step * window <= to - window + 1e-9; step++) {
    const t = from + step * window;
    const level = tracks.reduce((sum, track) => sum + (track.loud[Math.floor((t - track.offsetSec) / window + 1e-6)] ?? 0), 0);
    if (level < least - 1e-12) {
      least = level;
      best = t + window;
    }
  }
  return best;
}

/**
 * Where to look for the quiet a Short's closing cut ends in, when the next word, whoever says it, is
 * written as starting right where the cut ends: from the end of the last word before it (or 0.08 s back,
 * when that word runs straight on) to just past the end. Null when the cut ends clear of the next word.
 * A word's sound starts before the transcription says: the 41a022 whole game (25 Nov) held "...runs out."
 * up to 0.02 s before "So" as written, and the voice track's sound for "So" rose 0.12 s before that.
 */
export function closingDip(words: Timed[], at: number): [number, number] | null {
  const next = words.filter((word) => word.startSec >= at - 0.06 && word.startSec < at + 0.1 && word.endSec > at + 0.02).sort((a, b) => a.startSec - b.startSec)[0];
  if (!next) return null;
  // (A word the cut ends inside is the last word: the cut goes on to its end.)
  const inside = words.filter((word) => word !== next && word.startSec < at && word.endSec > at + 0.02 && word.endSec < next.startSec + 0.02).reduce((most, word) => Math.max(most, word.endSec), -Infinity);
  const lastEnd = Math.max(inside, words.filter((word) => word.endSec <= at + 0.02 && word.endSec > at - 1).reduce((most, word) => Math.max(most, word.endSec), -Infinity));
  if (!Number.isFinite(lastEnd)) return [at - 0.08, at + 0.02];
  // Only a last word that runs straight on into the next (no gap between them as written) is looked into:
  // where there is a gap, however short, the quiet is in it and the cut never ends inside the last word.
  // 13dad1's Jake Paul Short (5 Dec, arm C) ended at 149.91 s inside "entertainer." (to 149.94 s), with
  // "So" at 150.00 s: the dip was looked for from 0.08 s back, which reached into the word.
  if (next.startSec - lastEnd >= 0.04) return [lastEnd, Math.max(lastEnd + 0.01, Math.min(at + 0.02, next.startSec))];
  // (Nor past the start of the next: b5596f's "now. I" was cut 0.04 s into "I", which then showed as a caption.)
  return [Math.min(at - 0.08, lastEnd), Math.min(at + 0.02, next.startSec + 0.01)];
}

/** How far after the end of a kept line a game result may be logged and still ring on that line. */
export const RESULT_REACH_SEC = 1.2;
/** How soon before a kept stretch starts a result may be logged and ring as it starts. */
const RESULT_LEAD_SEC = 0.6;
/**
 * The longest stretch a cut may leave out between two kept ones and still ring a result from inside it
 * where the next one starts. A whole game drops a few seconds to half a minute between lines (Snoop Dogg,
 * f9340e: 24 s); a Short of picked moments skips minutes, and a sale from there rang over an unrelated
 * line (the 6b90ef samurai Short: three sales 85-110 s back, rung on "I might have to end the game.").
 */
export const RESULT_GAP_SEC = 30;
/** How near a kept piece of its own round a result logged in a longer left-out stretch may be and still ring there. */
export const RESULT_ROUND_REACH_SEC = 3;

/**
 * Where a game result's sound goes in the cut. The game logs a sale, a lock or a win half a second to a
 * second after the line that decided it, so it often falls in a silence the cut took out, and its bell
 * was dropped (1 of 3 sales in the 17 Nov whole game). A result logged within RESULT_REACH_SEC of the
 * end of a kept line rings at the end of that line; one up to RESULT_LEAD_SEC before a cut starts rings
 * as it starts, when something before it was kept too; one further between two kept stretches rings as
 * the next one starts, where the board shows it. Null before the first kept stretch or after the last.
 */
export function resultAt(atSec: number, cuts: Cut[], openedSec?: number): number | null {
  if (cuts.some((cut) => atSec >= cut.startSec - 0.05 && atSec <= cut.endSec)) return atSec;
  const before = cuts.filter((cut) => cut.endSec < atSec).at(-1);
  if (before && atSec - before.endSec <= RESULT_REACH_SEC) return Math.max(before.startSec, before.endSec - TAIL);
  const after = cuts.find((cut) => cut.startSec > atSec);
  // (Not before the first cut: the line that decided it is not in the Short, and the bell would ring
  // over its opening for nothing the viewer saw.)
  if (after && before && after.startSec - atSec <= RESULT_LEAD_SEC) return after.startSec + 0.02;
  // Anywhere else between two kept stretches, the result is still part of the Short (the board changes
  // where the next one starts): it rings there. The golden retriever ($1, d7678f) and the Snoop Dogg sale
  // (f9340e) fell in a gap the cut took out, and the Short showed the board change with no sound.
  // Only when the cut left out a short stretch (RESULT_GAP_SEC), and kept some of the round the result
  // decides (`openedSec`, when the item was put up): the fog machine (6b90ef) sold 4 s before a kept
  // stretch, with all of its own round cut, and rang there for nothing the viewer saw.
  if (after && before && after.startSec - before.endSec <= RESULT_GAP_SEC && (openedSec === undefined || before.endSec > openedSec)) return after.startSec + 0.02;
  // A round the cut kept the bidding of, whose sale fell in a longer stretch left out, still rings (2026-12-05
  // review: the tight cuts of 41a022 and b6e509 kept "I pass" and "Take it for five" and never rang the
  // sale): on the line that decided it when the sale was logged just after it, or else where the cut comes
  // back, when that is just after the sale and the board shows it there.
  if (before && openedSec !== undefined && before.endSec > openedSec) {
    if (atSec - before.endSec <= RESULT_ROUND_REACH_SEC) return Math.max(before.startSec, before.endSec - TAIL);
    if (after && after.startSec - atSec <= RESULT_ROUND_REACH_SEC) return after.startSec + 0.02;
  }
  return null;
}

/**
 * Whether a Short keeps some of the round a result decides: a kept stretch that has begun by the time of
 * the result and runs past when the round opened. A Short that starts after the result (f77276's "the game
 * is rigged" opened a second after Joel's winning guess) does not, and does not ring it.
 */
export function roundKept(resultSec: number, openedSec: number | undefined, cuts: Cut[]): boolean {
  return cuts.some((cut) => cut.startSec <= resultSec + 0.05 && cut.endSec > (openedSec ?? -Infinity));
}

/**
 * One speaker's words as caption cards: a card never runs over a stop or a pause of 0.8 s, and holds at most
 * WORDS_PER_CARD words. A phrase longer than one card is shared out evenly, the longer cards last, so it
 * never ends on a card of one or two words left over (6 Dec endings review: "…and I'm sticking with / it.",
 * "Yeah, this is pretty / bad", "You have a samurai / sword." were the last cards of their Shorts).
 */
export function captionCards<T extends { text: string; startSec: number; endSec: number }>(words: T[]): T[][] {
  const phrases: T[][] = [];
  let phrase: T[] = [];
  for (const word of words) {
    const last = phrase.at(-1);
    if (last && (word.startSec - last.endSec > 0.8 || /[.?!]["']?$/.test(last.text))) {
      phrases.push(phrase);
      phrase = [];
    }
    phrase.push(word);
  }
  if (phrase.length) phrases.push(phrase);
  const cards: T[][] = [];
  for (const each of phrases) {
    const count = Math.ceil(each.length / WORDS_PER_CARD);
    const small = Math.floor(each.length / count);
    const large = each.length % count;
    let at = 0;
    for (let k = 0; k < count; k++) {
      const size = small + (k >= count - large ? 1 : 0);
      cards.push(each.slice(at, at + size));
      at += size;
    }
  }
  return cards;
}

/** Turn chosen stretches of a session into a finished edit: cuts, shots, captions, graphics, sounds and poses. */
export async function buildEdit(opts: BuildOptions): Promise<BuiltEdit> {
  const { projectDir, timeline } = opts;
  const mic = timeline.tracks.find((track) => track.id === 'creator-mic');
  const voice = timeline.tracks.find((track) => track.id === 'cohost-voice');
  if (!mic || !voice) throw new Error('an edit needs the creator mic and the cohost voice');
  const events = (await fsp.readFile(path.join(projectDir, timeline.events ?? 'events/session.jsonl'), 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SessionEvent);
  const { spoke, readerSpans } = await speechIn(projectDir, timeline, events);
  const style = opts.style ?? 'tight';
  const pace = PACING[style];
  // What the creator marked or left out while recording, and the ledger of what was observed.
  const editorial = await readEditorial(projectDir, events as never, timeline.durationSec);
  const out = leftOut(editorial);
  // The stretches a pause can earn its time in: just before and after a game result, and inside a mark.
  const results = events.filter((event) => event.type === 'sound' && ['sale', 'lock', 'win', 'reveal'].includes(event.name ?? '')).map((event) => ({ startSec: event.t - ANTICIPATION_SEC, endSec: event.t + REACTION_AFTER_RESULT_SEC }));
  const sessionSaid = splitGlued(await sessionWords(projectDir, timeline));
  const endingNotes: string[] = [];
  // (The words as they are captioned: the cohost's replies carry their record's stops.)
  const said = cohostLines(sessionSaid, events, spoke.cohost);
  const planned = planCuts(opts.beats, spoke, readerSpans, timeline.durationSec, { style, earned: style !== 'tight' ? [...results, ...editorial.marks] : [], words: sessionSaid, logged: unwrittenLines(events as never, sessionSaid, spoke), out, ending: { ...endingContext(events), words: withRecordStops(said.words, events) }, onNote: (note) => endingNotes.push(note) });
  // A Short whose last word runs straight on into the next one has no room for a closing hold, and its end
  // is only as good as the transcript's timing of where one word gives way to the other: the d7678f whole
  // game (25 Nov) ended on "food." exactly where "Are" began, with the mic already rising. It ends where
  // the sound dips between the two, near there, instead.
  const closing = planned.at(-1)!;
  const dip = closingDip(sessionSaid, closing.endSec);
  if (dip) {
    const levels = await Promise.all([mic, voice].map(async (track) => ({ offsetSec: track.offsetSec, loud: await loudness(path.join(projectDir, track.file), WINDOW) })));
    closing.endSec = Math.max(closing.startSec + 0.1, quietestAt(levels, dip[0], dip[1]));
  }
  // Nothing left out goes in, however the beats were chosen or widened: the stretches are cut out of the
  // finished cuts, the closing hold included.
  // (A piece left with nobody speaking in it, the tail of a closing hold, is not a cut.)
  const speech = [...spoke.creator, ...spoke.cohost, ...readerSpans];
  const cuts = subtract(planned, out).filter((cut) => !out.length || speech.some((span) => span.startSec < cut.endSec && cut.startSec < span.endSec));
  if (!cuts.length) throw new LeftOutError('everything in it is in a stretch the creator left out or flagged as a bad take');
  // How it opens and how it ends: a little room before the first word with the board already drawn, and
  // a pause or a held board after the last (see shortEdges).
  const edges = shortEdges(cuts, {
    speech,
    // (A word of no length is no word heard: 37c146's "buddy", written at one instant, made the end look
    // as if it had no pause after it and a stretch of the room was added to a tail it already had.)
    words: sessionSaid.filter((word) => word.endSec > word.startSec),
    changes: events.filter((event) => event.type === 'game').map((event) => event.t),
    durationSec: timeline.durationSec,
    hold: holdBeat(opts.beats, speech, sessionSaid),
    out,
  });
  // (A stretch of the room put before the first cut: nothing between it and the first word is in the Short.)
  const leadPad = edges.length > 1 && edges[0]!.endSec <= cuts[0]!.startSec - 0.001 ? 1 : 0;
  cuts.splice(0, cuts.length, ...edges);
  const removed = out.filter((span) => planned.some((cut) => cut.startSec < span.endSec && span.startSec < cut.endSec));
  const kept = (at: number) => cuts.some((cut) => at >= cut.startSec && at < cut.endSec);

  // Turns: who is talking, inside the cuts.
  const turns: Turn[] = [];
  for (const speaker of ['creator', 'cohost'] as OnCameraSpeaker[]) {
    for (const span of spoke[speaker]) {
      for (const cut of cuts) {
        const part = clip(span, cut);
        if (!part) continue;
        const last = turns.filter((turn) => turn.speaker === speaker).at(-1);
        if (last && part.startSec - last.endSec < 0.6) last.endSec = part.endSec;
        else turns.push({ ...part, speaker });
      }
    }
  }
  turns.sort((a, b) => a.startSec - b.startSec);

  // Shots: the frame goes to whoever started talking most recently, and a moment before they do.
  const shots: Shot[] = [];
  const STEP = 0.05;
  for (const cut of cuts) {
    for (let t = cut.startSec; t < cut.endSec; t += STEP) {
      const active = turns.filter((turn) => t >= turn.startSec - LEAD && t < turn.endSec).at(-1);
      const on: OnCameraSpeaker = active?.speaker ?? turns.find((turn) => turn.startSec >= t)?.speaker ?? shots.at(-1)?.on ?? 'creator';
      const last = shots.at(-1);
      const end = Math.min(cut.endSec, t + STEP);
      if (last && last.on === on && Math.abs(last.endSec - t) < 0.001) last.endSec = end;
      else shots.push({ startSec: t, endSec: end, on });
    }
  }
  // Nothing shorter than a blink: a sliver joins the shot before it.
  for (let i = shots.length - 1; i > 0; i--) {
    const shot = shots[i]!;
    const before = shots[i - 1]!;
    if (shot.endSec - shot.startSec < 0.4 && Math.abs(before.endSec - shot.startSec) < 0.001) {
      before.endSec = shot.endSec;
      shots.splice(i, 1);
    }
  }
  // A long line from the cohost gets a look at how the creator is taking it.
  const withReactions: Shot[] = [];
  for (const shot of shots) {
    const length = shot.endSec - shot.startSec;
    if (shot.on === 'cohost' && length > pace.reactionAfter) {
      const at = shot.startSec + length * 0.5;
      withReactions.push({ ...shot, endSec: at }, { startSec: at, endSec: at + REACTION_SEC, on: 'creator' }, { ...shot, startSec: at + REACTION_SEC });
    } else withReactions.push(shot);
  }

  // The game's own record: what was on the board, and when a round was won.
  const game = events.filter((event) => event.type === 'game');
  const stateAt = (at: number) => game.filter((event) => event.t <= at + 0.15).at(-1);
  const outcomeEvents = events.filter((event) => event.type === 'sound' && ['sale', 'lock', 'win', 'reveal'].includes(event.name ?? ''));
  const isRealWin = (event: SessionEvent) => {
    const state = stateAt(event.t);
    const result = state?.lastResult;
    if (result && Object.prototype.hasOwnProperty.call(result, 'winner') && result.winner == null) return false;
    if (event.name === 'win') return true;
    if (event.name !== 'sale') return false;
    return state?.format === 'who-am-i' || state?.format === 'scale-battle' || state?.format === 'guess-number' || !!state?.cards || !!state?.secrets;
  };
  const wins = outcomeEvents
    .filter(isRealWin)
    .map((event) => event.t);
  const playing = (at: number) => {
    const state = stateAt(at);
    return ['asking', 'guessing'].includes(state?.phase ?? '') || wins.some((won) => at >= won - 0.5 && at - won < 6);
  };
  const items = await sessionItems(projectDir);
  const pictureOf = (name: string) => items.find((item) => formsOf(item).includes(norm(name)))?.picture || undefined;
  const boards = openOnFirstItem(gameBoardsFor(game, items, opts.names, timeline.durationSec), cuts, sessionSaid);
  const labels: Label[] = [];
  for (const event of game) {
    const score = event.score ? { creator: event.score.creator ?? 0, cohost: event.score.cohost ?? 0 } : undefined;
    const last = labels.at(-1);
    if (event.guesser) {
      // A turn at a time: one card, over the head of the one guessing it, with how many questions they
      // are in. Over the other one, the tally so far.
      const card = event.cards?.[event.guesser];
      if (!card) continue;
      const wearer = event.guesser;
      const asked = event.questions?.[wearer] ?? 0;
      const short = (who: OnCameraSpeaker) => (event.tally?.[who] ?? []).map((one) => (one.gaveUp ? 'GAVE UP' : String(one.questions))).join(', ') || '-';
      const worn = `${opts.names[wearer].toUpperCase()}'S CARD: ${asked} ASKED\n${card.toUpperCase()}`;
      const tallied = `QUESTIONS IT TOOK\n${opts.names.creator.toUpperCase()} ${short('creator')}  |  ${opts.names.cohost.toUpperCase()} ${short('cohost')}`;
      const creator = wearer === 'creator' ? worn : tallied;
      const cohost = wearer === 'cohost' ? worn : tallied;
      if (last && last.creator === creator && last.cohost === cohost) continue;
      if (last) last.endSec = event.t;
      labels.push({ startSec: event.t, endSec: timeline.durationSec, creator, cohost, ...(wearer === 'creator' ? { creatorPicture: pictureOf(card) } : { cohostPicture: pictureOf(card) }), score });
      continue;
    }
    if (!event.cards?.creator || !event.cards.cohost) continue;
    const creator = `${opts.names.creator.toUpperCase()}'S CARD\n${event.cards.creator.toUpperCase()}`;
    const cohost = `${opts.names.cohost.toUpperCase()}'S CARD\n${event.cards.cohost.toUpperCase()}`;
    if (last && last.creator === creator && last.cohost === cohost && last.score?.creator === score?.creator && last.score?.cohost === score?.cohost) continue;
    if (last) last.endSec = event.t;
    labels.push({ startSec: event.t, endSec: timeline.durationSec, creator, cohost, creatorPicture: pictureOf(event.cards.creator), cohostPicture: pictureOf(event.cards.cohost), score });
  }
  // The viewer is shown the cards from the first frame, even if the Short opens before they were dealt.
  if (labels[0] && cuts[0]!.startSec < labels[0].startSec) labels[0].startSec = 0;

  // Captions: a few words at a time. Their word timings drive the active-word highlight in the renderer.
  // (Joel's words carry his record's stops, as Gremlin's do (cohostLines). A word with no length the
  // transcript put out of place is not shown (see misplacedWord): 37c146's "buddy" at 88.65 s, six seconds
  // after the line it ends, was the last caption of two Shorts. A word is kept when its middle is: b5596f's
  // "I" was captioned from its first 0.04 s.)
  const stray = misplacedWord(said.words, events);
  const words = withRecordStops(said.words, events).filter((word) => kept((word.startSec + word.endSec) / 2) && !word.text.endsWith('-') && !stray(word));
  // The replies in this cut that are captioned from the audio, because their record says something else.
  const corrections = said.corrected.filter((line) => cuts.some((cut) => line.atSec < cut.endSec && line.atSec + line.durationSec > cut.startSec));
  const shown = oneCaptionAtATime(words, game.map((event) => event.item ?? '').filter(Boolean));
  let captions: Caption[] = [];
  for (const speaker of ['creator', 'cohost', 'producer'] as Speaker[]) {
    let card: Word[] = [];
    const flush = () => {
      if (card.length)
        captions.push({
          startSec: card[0]!.startSec,
          endSec: card.at(-1)!.endSec + 0.12,
          text: card.map((word) => word.text).join(' '),
          speaker,
          words: card.map(({ text, startSec, endSec }) => ({ text, startSec, endSec })),
        });
      card = [];
    };
    for (const phrase of captionCards(shown.filter((each) => each.speaker === speaker))) {
      card = phrase;
      flush();
    }
  }
  captions.sort((a, b) => a.startSec - b.startSec);
  // A card stays up until the same speaker's next one, if that comes straight away.
  for (const speaker of ['creator', 'cohost', 'producer'] as Speaker[]) {
    const mine = captions.filter((cap) => cap.speaker === speaker);
    mine.forEach((cap, i) => {
      const next = mine[i + 1];
      if (next && next.startSec - cap.endSec < 0.4) cap.endSec = next.startSec;
    });
  }

  // A tick or a cross, and its sound, when a turn opens with a yes or a no while the game is on.
  const stamps: Stamp[] = [];
  const sounds: SoundCue[] = opts.hook ? [{ atSec: cuts[0]!.startSec + 0.03, name: 'pop' }] : [];
  for (const turn of turns) {
    const first = words.find((word) => word.speaker === turn.speaker && word.startSec >= turn.startSec - 0.2 && word.startSec < turn.endSec);
    if (!first || !playing(first.startSec)) continue;
    // An answer only means something if the viewer heard the question.
    const asked = turns.some((other) => other.speaker !== turn.speaker && other.endSec <= first.startSec + 0.3 && first.startSec - other.endSec < 12 && turns.indexOf(other) === turns.indexOf(turn) - 1);
    if (!asked) continue;
    const kind = YES.test(first.text) ? 'yes' : NO.test(first.text) ? 'no' : null;
    if (!kind) continue;
    stamps.push({ atSec: first.startSec, kind });
    const won = kind === 'yes' && wins.some((at) => first.startSec >= at - 0.5 && first.startSec - at < 6);
    if (!won) sounds.push({ atSec: first.startSec, name: kind === 'yes' ? 'ding' : 'buzzer' });
  }

  // Every format gets its own result sound family; the old live log deliberately reuses `sale`.
  // A guess that wins rings on the "Yes" that answers it (whose own ding was left out above for this):
  // the game logs the solve between the guess and the answer, in a silence the cut takes out, and the
  // Thanos solve (15 Nov) had no sound at all.
  const solvedAt = (at: number) => stamps.find((stamp) => stamp.kind === 'yes' && stamp.atSec >= at - 0.5 && stamp.atSec - at < 6)?.atSec ?? at;
  const resultSounds = new Set<SoundCue>();
  // (When each result happened: a win rings on the "Yes" that answers it, a little after.)
  const resultTime = new Map<SoundCue, number>();
  const soundsBefore = sounds.length;
  for (const event of outcomeEvents) {
    const state = stateAt(event.t);
    const from = sounds.length;
    if (event.name === 'reveal' || (event.name === 'win' && !isRealWin(event))) sounds.push({ atSec: event.t, name: 'reveal' });
    else if (event.name === 'win') sounds.push({ atSec: solvedAt(event.t), name: 'win' });
    else if (event.name === 'lock') sounds.push({ atSec: event.t, name: 'lock' });
    else if (state?.format === 'blind-auction' || state?.budgets) sounds.push({ atSec: event.t, name: 'sale' });
    else if (state?.format === 'blind-ranking' || state?.boards) sounds.push({ atSec: event.t, name: 'lock' });
    else if (wins.includes(event.t)) sounds.push({ atSec: solvedAt(event.t), name: 'win' });
    for (const cue of sounds.slice(from)) resultTime.set(cue, event.t);
  }
  for (const cue of sounds.slice(soundsBefore)) resultSounds.add(cue);
  // A bid is a state change, not dialogue. Give it a restrained tick so it reads even with captions off.
  let priorBid = '';
  for (const event of game) {
    if (!(event.format === 'blind-auction' || event.budgets)) continue;
    const bid = event.highBid ? `${event.item ?? ''}|${event.highBid.by}|${event.highBid.amount}` : '';
    if (bid && bid !== priorBid) sounds.push({ atSec: event.t, name: 'bid' });
    priorBid = bid;
  }

  // Auction and ranking reveals are deterministic game events. Other modes still pop a named thing.
  const revealPops: PicturePop[] = [];
  let lastReveal = '';
  for (const event of game) {
    if (!event.item || event.item === lastReveal) continue;
    const picture = pictureOf(event.item);
    if (picture) revealPops.push({ atSec: event.t, picture, name: event.item });
    lastReveal = event.item;
  }
  const pops = revealPops.length ? revealPops : findPops(words, items);
  for (const pop of pops) sounds.push({ atSec: pop.atSec, name: 'pop' });

  // Punch in on the creator: on the guess that wins, and part of the way through anything long.
  const zooms: Cut[] = [];
  for (const shot of withReactions.filter((each) => each.on === 'creator')) {
    const length = shot.endSec - shot.startSec;
    const winning = wins.some((at) => at >= shot.startSec - 0.5 && at <= shot.endSec + 2.5);
    if (winning) zooms.push({ startSec: shot.startSec, endSec: shot.endSec });
    else if (length > pace.zoomAfter) zooms.push({ startSec: shot.startSec + length * 0.45, endSec: shot.endSec });
  }

  const poses = await choosePoses(turns, words, posesIn(opts.avatarDir), opts.names, await editorialCharacter(opts.avatarDir));

  // A build-off's two builds, painted after the session (see builds.ts): there only if they have been made.
  await ensureBuilds(projectDir, events, items);
  const builds = await sessionBuilds(projectDir, timeline.durationSec);
  // Every caption is a word somebody can be heard saying: one with no audio under it on its speaker's
  // track (a line in the record that was never played, a word timed into silence) is not shown.
  const heard = { creator: spoke.creator, cohost: [...spoke.cohost, ...readerSpans], producer: [...readerSpans, ...spoke.cohost] };
  // A caption word is heard, too, where the transcript heard the voice track say a word while the log says
  // a reply was being played: its quietest words, a reply's last "it." or "four.", fall under the loudness
  // the track is read by, and were dropped from the last caption of 41a022's flamethrower Short and
  // 5718f1's list (6 Dec endings review). (Only for showing captions: whether a performer can be heard at
  // all is still read from the sound.)
  const replying = events.filter((event) => event.type === 'cohost-reply' && (event.durationSec ?? 0) > 0).map((event) => ({ startSec: event.t, endSec: event.t + event.durationSec! + 0.3 }));
  const transcribed = sessionSaid.filter((word) => word.speaker === 'cohost' && word.endSec > word.startSec && replying.some((reply) => word.startSec < reply.endSec && word.endSec > reply.startSec)).map((word) => ({ startSec: word.startSec, endSec: word.endSec }));
  const unheard = unheardWords(captions, { ...heard, cohost: [...heard.cohost, ...transcribed] });
  captions = onlyHeard(captions, unheard);
  const technical = technicalFaults(captions, unheard, heard, cuts, opts.names);
  // A sound, a tick or a picture is only heard or seen inside the cut: one at a moment that was cut away
  // (a sale inside a left-out stretch) would mark something the viewer never sees happen.
  const inCut = (at: number) => cuts.some((cut) => at >= cut.startSec - 0.05 && at <= cut.endSec);
  const cues = sounds.length + pops.length + stamps.length;
  // A game result logged just after the line that decided it rings at the end of that line (see
  // resultAt), unless it happened inside a stretch the creator left out.
  // When the round a result decides began: the first record of the item on the board at the result.
  const openedAt = (at: number) => {
    const state = stateAt(at);
    const item = state?.itemNumber ?? state?.item;
    if (item === undefined || item === null) return undefined;
    return game.find((event) => (event.itemNumber ?? event.item) === item && event.t <= at + 0.15)?.t;
  };
  const played = cuts.slice(leadPad);
  for (const cue of resultSounds) {
    if (out.some((span) => cue.atSec >= span.startSec && cue.atSec <= span.endSec)) continue;
    // A result rings only when some of its round is in the Short before it: f77276's "the game is
    // rigged" Short opened a second after Joel's winning guess, and rang the win over its first "Yes".
    const t = resultTime.get(cue) ?? cue.atSec;
    const opened = openedAt(t);
    if (!roundKept(t, opened, played)) {
      cue.atSec = -1;
      continue;
    }
    const at = resultAt(cue.atSec, played, openedAt(cue.atSec));
    if (at !== null) cue.atSec = at;
    else if (leadPad && cue.atSec < cuts[1]!.startSec) cue.atSec = -1;
  }
  // Results that now ring at one moment (two sales cut out of one gap, shown on the board as it comes
  // back) ring once there, not stacked twice or three times as loud (the 6b90ef samurai Short, 5 Dec).
  const rung: SoundCue[] = [];
  for (const cue of [...resultSounds].sort((a, b) => a.atSec - b.atSec)) {
    if (rung.some((each) => each.name === cue.name && Math.abs(each.atSec - cue.atSec) < 0.1)) cue.atSec = -1;
    else rung.push(cue);
  }
  const keptSounds = sounds.filter((cue) => inCut(cue.atSec));
  // Where each of the session's results rings in this Short, or that it does not.
  const resultsRung = [...resultSounds].map((cue) => ({ t: Math.round((resultTime.get(cue) ?? 0) * 100) / 100, name: cue.name, at: inCut(cue.atSec) ? Math.round(cue.atSec * 100) / 100 : null }));
  const keptPops = pops.filter((pop) => inCut(pop.atSec));
  const keptStamps = stamps.filter((stamp) => inCut(stamp.atSec));
  const evidence: EditEvidence = {
    style,
    leftOut: removed,
    marked: markedCount(cuts, editorial.marks),
    unheard,
    technical,
    rejects: rejectsCut(technical),
    observed: ledgerIn(editorial.ledger, cuts),
    production: editorial.production ? { preset: editorial.production.preset, performance: editorial.production.performance, knowledge: editorial.production.knowledge } : null,
    cuesOutsideCut: cues - keptSounds.length - keptPops.length - keptStamps.length,
    source: editorial.source,
  };
  // When direction was off or the cohost silenced inside this cut, the record says so (the stretches stay
  // in the video: muting is not a leave-out). A cut that touches no mute, like every session recorded
  // before mutes were kept, gets no such field, so its record is as it was.
  const muted = mutedIn(editorial.muted, cuts);
  if (muted.direction.length || muted.cohost.length) evidence.muted = muted;
  return { id: opts.id, title: opts.title, layout: 'speaker', cuts, captions, labels, boards, poses, shots: withReactions, zooms, stamps: keptStamps, pops: keptPops, sounds: keptSounds, hook: opts.hook, names: opts.names, ...(builds.length ? { builds } : {}), ...(corrections.length ? { corrections } : {}), ...(resultsRung.length ? { results: resultsRung } : {}), ...(endingNotes.length ? { ending: endingNotes } : {}), evidence };
}

/** A reply whose captions go by the audio, because the session's record of it is not what was said. */
export interface CorrectedLine {
  /** The reply's number in the session's record. */
  reply?: number;
  /** When the reply began and how long it ran, on the session clock. */
  atSec: number;
  durationSec: number;
  /** What the voice service wrote down for it. Empty when it wrote nothing. */
  recorded: string;
  /** What was heard in the audio, which is what the captions show. */
  heard: string;
}

/** An edit as the editor builds it: with a note of every reply in it whose captions were corrected against the audio. */
/** `kind` is what the finished video is (a moment, a whole game), written by the producer for the publishing policy to read. */
/** `evidence` is what the cut rests on and what was wrong with it; `packaging`, its title and stake line checked against that (see editing/evidence.ts). */
/** Where one of the session's game results (a sale, a lock, a win, a reveal) rings in a Short: `at` on the session clock, or null when it does not. */
export interface ResultRung {
  t: number;
  name: string;
  at: number | null;
}

export type BuiltEdit = EditDecision & { corrections?: CorrectedLine[]; kind?: ContentKind; evidence?: EditEvidence; packaging?: PackagingCheck[]; results?: ResultRung[]; /** Why its ending was moved, or left where it was (see endingCuts). */ ending?: string[] };

const UNITS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
/** Fewer heard words than this is too little to call a different sentence: "Nine." heard as "Nein." is the same reply. */
const ENOUGH_HEARD = 4;
/** More letters of a record than this for each second of its audio is faster than the cohost speaks. */
const TOO_FAST = 21;
/** How far outside a line's own time a transcribed word may start and still be part of it. */
const SLACK = 0.3;
/** Two voices at once for longer than this is one talking over the other, not one finishing as the other starts. */
const TALKED_OVER = 0.15;

/**
 * A line as the words it is compared by: lower case, no punctuation, numbers as digits. The record
 * writes "Four." where a transcription writes "4.", and "twenty-five" where it writes "25".
 */
export function comparable(text: string): string[] {
  const out: string[] = [];
  // The word before was "twenty" to "ninety", which a unit after it adds to.
  let tens = false;
  for (const word of text.toLowerCase().normalize('NFKD').replace(/[\p{M}\p{Pi}\p{Pf}']/gu, '').split(/[^a-z0-9]+/).filter(Boolean)) {
    const unit = UNITS.indexOf(word);
    const ten = TENS.indexOf(word);
    if (tens && unit >= 1 && unit <= 9) out[out.length - 1] = String(Number(out.at(-1)) + unit);
    else out.push(unit >= 0 ? String(unit) : ten >= 0 ? String((ten + 2) * 10) : word);
    tens = ten >= 0;
  }
  return out;
}

/** How many of the heard words are in the record too, each of the record's words counting once. */
function sharedWith(heard: string[], record: string[]): number {
  const left = new Map<string, number>();
  for (const word of record) left.set(word, (left.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of heard) {
    const count = left.get(word) ?? 0;
    if (!count) continue;
    left.set(word, count - 1);
    shared += 1;
  }
  return shared;
}

/** A line's own words laid across the time it took, each given room by its length. */
function spread(said: string[], startSec: number, durationSec: number, speaker: Word['speaker']): Word[] {
  const total = said.reduce((sum, word) => sum + word.length + 1, 0);
  const span = Math.max(0.05, durationSec - 0.1);
  let at = startSec + 0.05;
  return said.map((text) => {
    const length = (span * (text.length + 1)) / total;
    const word: Word = { text, startSec: at, endSec: at + length * 0.9, speaker };
    at += length;
    return word;
  });
}

/** The longest run of words two lines share, in order: pairs of (record word, heard word) indexes. */
function matchedWords(record: string[], heard: string[]): [number, number][] {
  const n = record.length;
  const m = heard.length;
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) best[i]![j] = record[i] && record[i] === heard[j] ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (record[i] && record[i] === heard[j]) pairs.push([i++, j++]);
    else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

/**
 * Whether a word of the creator's with no length is one the transcript put out of place: alone (none of
 * their words within MISPLACED_GAP_SEC either side), and the end of a line their record logged before it,
 * right after the word before it. 37c146's "buddy" at 88.65 s ends "No one's sleeping here, buddy.", logged
 * at 82.10 s, whose "here," was heard at 80.72 s. Every other word with no length is kept: one beside its
 * speaker's words, or one no record places elsewhere, is heard where it is ("Yes, sir.", "Fourteen for
 * pizza, bro.", "Am I Wolverine?"); the cohost's words are laid from its record already (cohostLines).
 */
export function misplacedWord(words: Timed[], events: { t: number; type: string; text?: string }[]): (word: Timed) => boolean {
  const mine = words.filter((word) => word.speaker === 'creator' && word.endSec > word.startSec).sort((a, b) => a.startSec - b.startSec);
  const records = events.filter((event) => event.type === 'you-text' && event.text).map((event) => ({ t: event.t, words: comparable(event.text!) }));
  return (word) => {
    if (word.speaker !== 'creator' || word.endSec > word.startSec) return false;
    const before = mine.filter((other) => other.endSec <= word.startSec + 0.01).at(-1);
    const after = mine.find((other) => other.startSec >= word.endSec - 0.01);
    if (!before || word.startSec - before.endSec <= MISPLACED_GAP_SEC || (after && after.startSec - word.endSec <= MISPLACED_GAP_SEC)) return false;
    const prev = comparable(before.text ?? '').at(-1);
    const self = comparable(word.text ?? '')[0];
    if (!prev || !self) return false;
    return records.some((record) => record.t < word.startSec && record.t > before.startSec && record.words.some((each, i) => each === prev && record.words[i + 1] === self));
  };
}

/** A word with no length this near its speaker's others is heard where it is. */
const MISPLACED_GAP_SEC = 0.3;

/**
 * The creator's words with the stops their live record puts in. The transcript of the creator's mic often
 * has none for a minute of talk (fc1d12, 15 Nov: "god damn yes yes I was this close to eSports one more
 * question away you threw me off..."), while the record of what was said live has them ("I was this close
 * to esports. One more question away. You threw me off..."). Each record is matched word for word to the
 * transcript said since the record before it, and a transcribed word the record ends a sentence on gets
 * the record's stop. Nothing else about the words changes.
 */
export function withRecordStops<T extends Timed>(words: T[], events: { t: number; type: string; text?: string }[]): T[] {
  const records = events.filter((event) => event.type === 'you-text' && event.text).sort((a, b) => a.t - b.t);
  const stops = new Map<T, string>();
  const mine = words.filter((word) => word.speaker === 'creator' && word.endSec > word.startSec).sort((a, b) => a.startSec - b.startSec);
  records.forEach((record, k) => {
    const from = (records[k - 1]?.t ?? -Infinity) - 1;
    const heard = mine.filter((word) => word.startSec >= from && word.startSec <= record.t + 0.5);
    const tokens = record.text!.split(/\s+/).filter(Boolean);
    const pairs = matchedWords(tokens.map((token) => comparable(token).join('')), heard.map((word) => comparable(word.text ?? '').join('')));
    for (const [i, j] of pairs) {
      const stop = tokens[i]!.match(/[.?!]["')\]]*$/)?.[0];
      if (stop && !endsSentence(heard[j]!)) stops.set(heard[j]!, stop);
    }
  });
  // (The word after a stop the record puts in opens a sentence, as the record writes it: "...this close to
  // eSports. One more question away.")
  const opens = new Set<T>();
  for (const word of stops.keys()) {
    const next = mine[mine.indexOf(word) + 1];
    if (next && /^[a-z]/.test(next.text ?? '')) opens.add(next);
  }
  if (!stops.size) return words;
  return words.map((word) => {
    if (!stops.has(word) && !opens.has(word)) return word;
    let text = word.text ?? '';
    if (opens.has(word)) text = text.charAt(0).toUpperCase() + text.slice(1);
    if (stops.has(word)) text = `${text.replace(/[,;:]+$/, '')}${stops.get(word)}`;
    return { ...word, text };
  });
}

/** Words with less silence than this between them are said in one breath. */
const BREATH_GAP = 0.6;
/** How long the cohost takes over words it was not heard saying: a record runs at about 12 letters a second. */
const LETTERS_PER_SEC = 12;

/**
 * A reply's record laid on the words heard while it played. The words both have keep the record's
 * spelling and the heard timing. Between two of them, and before the first, the record's other words go
 * where the heard ones are (or, with none heard, in the gap). Heard words the record does not have stay
 * as they were heard: the record of a reply on 25 Nov was a sentence behind its sound, so its window
 * opened on the end of the reply before and its record ended on the start of the next. Record words after the last word in
 * common are said only if there is still sound on the voice track for them (`voice`), and a quiet
 * opening the transcription dropped goes just before the first word in common.
 * Null when the two have no word in common.
 */
function laidOnVoice(said: string[], mine: Word[], line: { t: number; durationSec: number }, voice: Span[] | undefined, speaker: Word['speaker'], until = line.t + line.durationSec + SLACK): Word[] | null {
  const pairs = matchedWords(
    said.map((word) => comparable(word).join(' ')),
    mine.map((word) => comparable(word.text).join(' ')),
  );
  if (!pairs.length) return null;
  const out: Word[] = [];
  const lettersIn = (words: string[]) => words.reduce((sum, word) => sum + word.length + 1, 0);
  const lineEnd = until;
  for (let k = 0; k <= pairs.length; k++) {
    const before = pairs[k - 1];
    const after = pairs[k];
    const records = said.slice(before ? before[0] + 1 : 0, after ? after[0] : said.length);
    const heardHere = mine.slice(before ? before[1] + 1 : 0, after ? after[1] : mine.length);
    if (heardHere.length && records.length && records.length === heardHere.length) heardHere.forEach((word, i) => out.push({ ...word, text: records[i]!, speaker }));
    // (Where both have words the other does not, the transcription misheard them: "It's" for "Thoughts aren't just".)
    else if (heardHere.length && records.length) out.push(...spread(records, heardHere[0]!.startSec - 0.05, heardHere.at(-1)!.endSec - heardHere[0]!.startSec + 0.1, speaker));
    else if (heardHere.length) out.push(...heardHere.map((word) => ({ ...word, speaker })));
    else if (records.length && before && after) {
      const from = mine[before[1]]!.endSec;
      out.push(...spread(records, from - 0.05, Math.max(0.1 * records.length, mine[after[1]]!.startSec - from + 0.1), speaker));
    } else if (records.length && after) {
      // An opening the transcription did not write: said just before the first word it did.
      // (Squeezed in where the reply was logged too late for it: the 37c146 "You gave away free security"
      // was heard from "free", 0.07 s after it was logged, and the record is all there is of its opening.)
      const to = mine[after[1]]!.startSec;
      const from = Math.min(Math.max(line.t - SLACK, to - lettersIn(records) / LETTERS_PER_SEC), to - 0.1 * records.length);
      out.push(...spread(records, from - 0.05, to - from + 0.1, speaker));
    } else if (records.length && before && !voice) {
      // With no voice track to go by, the rest of the record is said after the last word heard, in what
      // is left of its time (as a reply was captioned before the record was laid on its words).
      const from = mine[before[1]]!.endSec + 0.02;
      const to = Math.max(Math.min(line.t + line.durationSec, from + lettersIn(records) / LETTERS_PER_SEC), from + 0.1 * records.length);
      out.push(...spread(records, from - 0.05, to - from + 0.1, speaker));
    } else if (records.length && before && voice) {
      // The end of the record, said only if the voice goes on after the last word heard.
      const from = mine[before[1]]!.endSec + 0.02;
      const sound = voice.filter((span) => span.endSec > from + 0.05 && span.startSec < lineEnd);
      const to = Math.min(lineEnd, sound.at(-1)?.endSec ?? from);
      if (to - from >= 0.1 * records.length) out.push(...spread(records, Math.max(from, sound[0]!.startSec) - 0.05, to - Math.max(from, sound[0]!.startSec) + 0.1, speaker));
    }
    if (after) out.push({ ...mine[after[1]]!, text: said[after[0]]!, speaker });
  }
  return out;
}

/**
 * What was said on the voice track, line by line: the cohost's replies and the reader's lines, which
 * share it.
 *
 * The session's record has each line in writing, which a transcription of the audio is not: it drops a
 * quiet opening, misspells names, and where two voices overlap it hears one of them. So a line is
 * captioned from its record. Where the record and the transcription agree on how many words the line
 * has, the record's spelling is used with the transcription's timing. Where they do not, the record's
 * words are spread across the time the line took.
 *
 * The record of a reply is the voice service's own account of it, though, and that is sometimes of a
 * different sentence from the one in the audio, or missing. When most of what was heard in a reply is
 * not in its record at all, the audio is what the viewer hears, so the reply is captioned from the
 * transcription and listed in `corrected`.
 *
 * The reader's lines are its own words too. A word of the cohost's stays the cohost's while the reader
 * is speaking over it.
 */
export function cohostLines(wordsIn: Word[], events: SessionEvent[], voice?: Span[]): { words: Word[]; corrected: CorrectedLine[] } {
  const words = splitGlued(wordsIn);
  const out = words.filter((word) => word.speaker !== 'cohost');
  const heard = words.filter((word) => word.speaker === 'cohost');
  const inside = (line: { t: number; durationSec: number }, word: Word) => word.startSec >= line.t - SLACK && word.startSec < line.t + line.durationSec + SLACK;
  const replies = events
    .filter((event) => event.type === 'cohost-reply' && event.durationSec && event.durationSec > 0)
    .map((event) => ({ reply: event.reply, t: event.t, durationSec: event.durationSec!, text: unglue(event.text ?? ''), cut: event.cut === true }));
  // The reader's lines as they were laid into the track. A log from before that was recorded only says when each was sent.
  const laid = events.filter((event) => event.type === 'reader-line' && event.durationSec && event.durationSec > 0);
  const readerLines = (laid.length ? laid : events.filter((event) => event.type === 'reader' && event.ms && event.ms > 0)).map((event) => ({
    t: event.t,
    durationSec: event.durationSec ?? event.ms! / 1000,
    text: unglue(event.text ?? ''),
  }));

  // The reader first. What was heard while only the reader was speaking is the reader. Under a reply
  // of the cohost's, only the reader's own words are: the rest of what was heard there is the cohost.
  const readers = new Set<Word>();
  for (const line of readerLines) {
    const said = line.text.split(/\s+/).filter(Boolean);
    const own = new Set(comparable(line.text));
    const mine = heard.filter((word) => {
      if (!inside(line, word)) return false;
      if (!replies.some((reply) => inside(reply, word))) return true;
      const as = comparable(word.text);
      return as.length > 0 && as.every((each) => own.has(each));
    });
    mine.forEach((word) => readers.add(word));
    if (!said.length) out.push(...mine.map((word) => ({ ...word, speaker: 'producer' as const })));
    else if (mine.length === said.length) mine.forEach((word, i) => out.push({ ...word, text: said[i]!, speaker: 'producer' }));
    else out.push(...spread(said, line.t, line.durationSec, 'producer'));
  }

  // Then each reply, against what was heard while it played.
  const told = replies.map((line) => {
    const said = line.text.split(/\s+/).filter(Boolean);
    const mine = heard.filter((word) => inside(line, word) && !readers.has(word));
    const as = mine.flatMap((word) => comparable(word.text));
    // With nothing written down, whatever was heard is all there is. Otherwise the record stands
    // unless enough was heard to judge by and less than half of it is in the record.
    const record = comparable(line.text);
    const shared = sharedWith(as, record);
    // A record with a few words the audio does not have is usually right: the transcription drops a
    // quiet opening. But the opening took time to say. Where the two disagree and the record could
    // not have been said in the time there was, it was not said. Measured over 147 replies, a record
    // runs at 12 letters a second and the fastest true one at 18.4. A reply the reader talks over, or
    // one that was cut off, is left out: part of it was never heard or never written.
    const alone = !line.cut && !readerLines.some((reader) => reader.t < line.t + line.durationSec + SLACK && reader.t + reader.durationSec > line.t - SLACK);
    const sec = mine.length ? mine.at(-1)!.endSec - Math.min(line.t, mine[0]!.startSec) : 0;
    const tooFast = alone && sec > 0 && as.length - shared >= 1 && record.length - shared >= 2 && line.text.replace(/[^A-Za-z0-9]/g, '').length / sec > TOO_FAST;
    const differs = said.length ? as.length >= ENOUGH_HEARD && (shared < as.length / 2 || tooFast) : as.length > 0;
    return { line, said, mine, differs };
  });
  const asWords = (said: string[]) => said.map((word) => comparable(word).join(' '));
  const asHeard = (words: Word[]) => words.map((word) => comparable(word.text).join(' '));
  // A heard word in the window of two replies belongs to the first whose record has it.
  const ownedBy = new Map<Word, number>();
  told.forEach(({ said, mine, differs }, n) => {
    if (differs || !said.length) return;
    for (const [, j] of matchedWords(asWords(said), asHeard(mine))) if (!ownedBy.has(mine[j]!)) ownedBy.set(mine[j]!, n);
  });
  // The record of a reply on 25 Nov was a sentence behind its sound, so its last sentence was heard in
  // the next reply's time: the d7678f "I'll go seven." was logged with the reply that ends at 33.17 s and
  // heard from 33.17 to 34.67 s, and "He's guarding my door." 4 s after its own reply's time. The record's
  // words heard in order up to the end of the next reply's time are its own too: two or more in a row, or
  // following straight on from its words in its own time (a lone common word there is not), and never
  // words another record has in that reply's own time (41a022 reply 44's record ends "...is just a dead
  // signal", never said, and the next reply's own "I'm not bidding on a dead signal." keeps its words).
  const reach = told.map(({ line, said, mine, differs }, n) => {
    const next = replies[n + 1];
    const ownEnd = line.t + line.durationSec + SLACK;
    if (differs || !said.length || !next) return { pool: mine, until: ownEnd };
    const until = next.t + next.durationSec + SLACK;
    const later = heard.filter((word) => word.startSec >= ownEnd && word.startSec < until && !readers.has(word) && (ownedBy.get(word) ?? n) === n);
    const pairs = matchedWords(asWords(said), asHeard([...mine, ...later]));
    const follows = (a: [number, number] | undefined, b: [number, number] | undefined) => !!a && !!b && b[0] === a[0] + 1 && b[1] === a[1] + 1;
    const kept = pairs.filter((pair, k) => pair[1] >= mine.length && (follows(pairs[k - 1], pair) || follows(pair, pairs[k + 1])));
    if (!kept.length) return { pool: mine, until: ownEnd };
    for (const [, j] of kept) if (!ownedBy.has(later[j - mine.length]!)) ownedBy.set(later[j - mine.length]!, n);
    // (From the start of the breath its words are in: 14 Nov's "Bow's a hobby." was heard as "Bo's a hobby.")
    let from = kept[0]![1] - mine.length;
    while (from > 0 && later[from]!.startSec - later[from - 1]!.endSec < BREATH_GAP) from--;
    return { pool: [...mine, ...later.slice(from, kept.at(-1)![1] - mine.length + 1)], until };
  });
  // A word that starts between two replies is inside both. Where one of them is captioned from its
  // record, that record already has the word, so the other does not show it a second time.
  const recorded = new Set(told.flatMap((each, n) => (each.differs ? [] : reach[n]!.pool)));
  const used = new Set<Word>(readers);
  const corrected: CorrectedLine[] = [];
  told.forEach(({ line, said, mine, differs }, n) => {
    const { pool, until } = reach[n]!;
    if (differs) {
      const mineAlone = mine.filter((word) => !recorded.has(word) && !used.has(word));
      out.push(...mineAlone);
      corrected.push({ ...(line.reply === undefined ? {} : { reply: line.reply }), atSec: line.t, durationSec: line.durationSec, recorded: line.text, heard: mineAlone.map((word) => word.text).join(' ') });
      mine.forEach((word) => used.add(word));
      return;
    }
    // The record goes where its words were heard (see laidOnVoice), not over the time it was logged
    // for: the 41a022 reply logged at 373.3 s was heard from 376.7 s, behind the end of the one before.
    // (A word from the next reply's time that the next reply's record has stays the next reply's.)
    const free = pool.filter((word) => !used.has(word) && (ownedBy.get(word) ?? n) === n);
    const laid = said.length ? laidOnVoice(said, free, line, voice, 'cohost', until) : null;
    if (laid) out.push(...laid);
    else if (said.length && free.length === said.length) free.forEach((word, i) => out.push({ ...word, text: said[i]! }));
    else if (said.length) {
      // Nothing heard to lay it on: over the time it was logged for, inside the voice's sound if that is known.
      const sound = voice?.filter((span) => span.endSec > line.t && span.startSec < line.t + line.durationSec);
      const from = sound?.length ? Math.max(line.t, sound[0]!.startSec) : line.t;
      const to = sound?.length ? Math.min(line.t + line.durationSec, sound.at(-1)!.endSec) : line.t + line.durationSec;
      out.push(...spread(said, from, to > from + 0.2 ? to - from : line.durationSec, 'cohost'));
    }
    free.forEach((word) => used.add(word));
  });
  // Anything else on the voice track has no record at all, and is kept as it was heard.
  for (const word of heard) if (!used.has(word)) out.push(word);
  return { words: out.sort((a, b) => a.startSec - b.startSec), corrected };
}

/** Every word of the session with the voice track's lines put right: see `cohostLines`. */
export function withCohostLines(words: Word[], events: SessionEvent[], voice?: Span[]): Word[] {
  return cohostLines(words, events, voice).words;
}

/**
 * The cohost's replies as they were said, by when each began: the record's words, or what was heard
 * where the record is of something else. For whatever reads a session back once it is over.
 */
export function repliesAsSaid(words: Word[], events: SessionEvent[]): Map<number, string> {
  const heard = new Map(cohostLines(words, events).corrected.map((line) => [line.atSec, line.heard]));
  const said = new Map<number, string>();
  for (const event of events) {
    if (event.type !== 'cohost-reply') continue;
    const text = (heard.get(event.t) ?? event.text ?? '').trim();
    if (text) said.set(event.t, text);
  }
  return said;
}

/**
 * The words a Short captions. A Short has one place for a caption, and the reader shares the cohost's
 * track: where the cohost talks over one of the reader's lines, the two cards would be drawn on top of
 * each other. The cohost is the one on camera, so it keeps the caption and that line of the reader's
 * goes without one. What the reader named is on the board either way.
 *
 * Except the line that names the thing being played for (one of `items`): that is what the viewer has
 * to know, and the 731f3d whole game (17 Nov) opened on Gremlin's "Waiting on you to name something."
 * captioned over the reader's "First up: Time travel.", said at the same moment and shown nowhere. The
 * reader keeps that caption, and the cohost's line said over it goes without one.
 */
export function oneCaptionAtATime(words: Word[], items: string[] = []): Word[] {
  const cohost = words.filter((word) => word.speaker === 'cohost');
  const named = new Set(items.map((item) => comparable(item).join(' ')).filter(Boolean));
  const dropped = new Set<Word>();
  // The cohost's lines: its words with no pause of more than 0.8 s or full stop between them.
  const cohostLinesOf: Word[][] = [];
  for (const word of cohost) {
    const last = cohostLinesOf.at(-1)?.at(-1);
    if (last && word.startSec - last.endSec <= 0.8 && !/[.?!]["']?$/.test(last.text)) cohostLinesOf.at(-1)!.push(word);
    else cohostLinesOf.push([word]);
  }
  const overlaps = (word: Word, from: number, to: number) => Math.min(word.endSec, to) - Math.max(word.startSec, from) > TALKED_OVER;
  let line: Word[] = [];
  const close = () => {
    const from = line[0]?.startSec ?? 0;
    const to = line.at(-1)?.endSec ?? 0;
    if (cohost.some((word) => overlaps(word, from, to))) {
      const said = ` ${comparable(line.map((word) => word.text).join(' ')).join(' ')} `;
      const names = [...named].some((item) => said.includes(` ${item} `));
      if (names) for (const each of cohostLinesOf) if (each.some((word) => overlaps(word, from, to))) each.forEach((word) => dropped.add(word));
      if (!names) line.forEach((word) => dropped.add(word));
    }
    line = [];
  };
  for (const word of words.filter((each) => each.speaker === 'producer')) {
    if (line.length && word.startSec - line.at(-1)!.endSec > 0.8) close();
    line.push(word);
  }
  close();
  return words.filter((word) => !dropped.has(word));
}

/**
 * The avatar's face for every turn: how the cohost looks while it says its own lines, and how it
 * looks while it listens to the creator's. A small model reads the exchange and picks; if it cannot be
 * reached, the cohost is smug when it talks and suspicious when it listens.
 */
async function editorialCharacter(avatarDir: string): Promise<string> {
  const id = path.basename(avatarDir).replace(/-avatar$/, '');
  try {
    const persona = JSON.parse(await fsp.readFile(path.join(path.dirname(avatarDir), `${id}.json`), 'utf8')) as Persona;
    return [persona.drive, ...persona.speakingStyle.slice(0, 3), ...persona.emotions.slice(0, 4)].filter(Boolean).join('; ');
  } catch {
    return 'a competitive cartoon cohost whose face follows the exchange';
  }
}

export async function choosePoses(turns: Turn[], words: Word[], known: string[], names: { creator: string; cohost: string }, character: string): Promise<PoseChange[]> {
  const said = turns.map((turn) => words.filter((word) => word.speaker === turn.speaker && word.startSec >= turn.startSec - 0.2 && word.startSec < turn.endSec).map((word) => word.text).join(' '));
  const fallback = (turn: Turn) => (turn.speaker === 'cohost' ? 'smug' : 'suspicious');
  const picked: (string | undefined)[] = [];
  const BATCH = 10;
  // With no art there is no face to choose, and with YAPPED_EDIT_FACES=off none is asked for (faces.ts):
  // nothing is asked, and every turn takes the fallback.
  const mode = facesMode();
  for (let from = 0; known.length && mode !== 'off' && from < turns.length; from += BATCH) {
    const lines = turns.slice(from, from + BATCH).map((turn, i) => `${from + i}. ${turn.speaker === 'cohost' ? names.cohost : names.creator}: ${said[from + i] || '(inaudible)'}`);
    const reply = await askFaces(
      `${names.cohost}'s actual character is: ${character}. ${names.cohost} is playing a game against ${names.creator}. For each numbered line, choose the face ${names.cohost} is pulling: while saying its own lines, and while LISTENING to ${names.creator}'s lines. The faces: ${known.join(', ')}. Stay inside this character instead of assuming every cohost is smug or petty. Use a range of faces; the same face three lines running is dull. Reply with JSON only: an object mapping each line number to one face, like {"0":"smug","1":"shocked"}.`,
      lines.join('\n'),
      8000,
      mode,
    );
    const json = reply?.match(/\{[\s\S]*\}/)?.[0];
    try {
      const parsed = json ? (JSON.parse(json) as Record<string, string>) : {};
      for (const [index, pose] of Object.entries(parsed)) if (known.includes(pose)) picked[Number(index)] = pose;
    } catch {
      // The fallback covers it.
    }
  }
  return turns.map((turn, i) => ({ atSec: Math.max(0, turn.startSec - LEAD), pose: picked[i] ?? fallback(turn) }));
}

/** A name as it is matched against what was said: lower case, letters and digits only. "Spider-Man!" is "spiderman". */
const norm = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

/** Every way an item's name can be heard, normalised. */
function formsOf(item: GameItem): string[] {
  const names = [item.name, ...(item.aliases ?? [])];
  return [...new Set(names.flatMap((name) => [norm(name), norm(name.replace(/^the\s+/i, ''))]))].filter((form) => form.length >= 3);
}

/**
 * A Short's first frame shows the board of its first line. The game puts a new item on the board as the
 * reader starts naming it, so a Short that opens on the room just before "Next: a pet tiger." showed the
 * item before it (or the empty board) for its first 0.06 to 0.9 s (18 of 82 Shorts in the 5 Dec audit).
 * A new item put up between the Short's first frame and half a second into its first word is shown from
 * the first frame.
 */
export function openOnFirstItem(boards: GameBoardFrame[], cuts: Cut[], words: Timed[]): GameBoardFrame[] {
  const opening = cuts[0]?.startSec;
  if (opening === undefined) return boards;
  const said = words.filter((word) => word.endSec > word.startSec && cuts.some((cut) => word.startSec >= cut.startSec - 0.02 && word.startSec < cut.endSec)).map((word) => word.startSec);
  if (!said.length) return boards;
  const firstWord = Math.min(...said);
  // The board half a second into the first word, and the one at the first frame.
  const at = (t: number) => boards.findIndex((frame) => t >= frame.startSec && t < frame.endSec);
  const k = at(firstWord + 0.5);
  const was = boards[at(opening)];
  const frame = boards[k];
  if (!frame?.center?.label || frame.final || frame.startSec <= opening || frame.center.label === was?.center?.label) return boards;
  return boards.flatMap((each, i) => {
    if (i > k) return [each];
    if (i === k) return [{ ...each, startSec: opening }];
    // (The frames before it now end where the Short starts; one left with no length is gone.)
    const endSec = Math.min(each.endSec, opening);
    return endSec - each.startSec > 0.02 ? [{ ...each, endSec }] : [];
  });
}

/** Turn the deterministic game log into the persistent board the finished Short carries across cuts. */
export function gameBoardsFor(
  events: SessionEvent[],
  items: GameItem[],
  names: { creator: string; cohost: string },
  durationSec: number,
): GameBoardFrame[] {
  const pictureOf = (name: string) => items.find((item) => formsOf(item).includes(norm(name)))?.picture || undefined;
  const owned = (name: string, meta?: string): GameBoardSlot => ({ label: name, picture: pictureOf(name), ...(meta ? { meta } : {}) });
  const open = (meta?: string): GameBoardSlot => ({ label: 'OPEN', ...(meta ? { meta } : {}) });
  // Old auction logs did not record the configured slot count. Use the largest eventual lineup for
  // every frame so the board does not visibly change width as purchases arrive.
  const legacyAuctionCapacity = Math.max(
    0,
    ...events.map((event) => Math.max(event.lineups?.creator.length ?? 0, event.lineups?.cohost.length ?? 0)),
  );
  const frameFor = (event: SessionEvent): GameBoardFrame | null => {
    const format = event.format ?? (event.budgets || event.lineups ? 'blind-auction' : event.boards ? 'blind-ranking' : event.secrets && event.tries ? 'scale-battle' : '');
    if (format === 'blind-auction') {
      const lineup = (player: OnCameraSpeaker) => event.lineups?.[player] ?? [];
      const capacity = Math.min(5, Math.max(event.slots ?? 0, legacyAuctionCapacity, lineup('creator').length, lineup('cohost').length));
      const slots = (player: OnCameraSpeaker) => {
        const filled = lineup(player).slice(0, 5).map((slot) => owned(slot.item, slot.price ? `$${slot.price}` : 'FREE'));
        return [...filled, ...Array.from({ length: Math.max(0, capacity - filled.length) }, () => open())];
      };
      const result = (event.lastResult ?? null) as { item?: string; winner?: Player; price?: number } | null;
      const center: GameBoardFrame['center'] = event.item
        ? owned(
            event.item,
            event.highBid
              ? `$${event.highBid.amount} • ${names[event.highBid.by].toUpperCase()}`
              : event.phase === 'sold' && result?.winner
                ? `${result.price ? `$${result.price}` : 'FREE'} • ${names[result.winner].toUpperCase()}`
                : 'ON THE BLOCK',
          )
        : undefined;
      if (center && event.highBid) center.owner = event.highBid.by;
      const final = event.phase === 'finished';
      return {
        startSec: event.t,
        endSec: durationSec,
        mode: 'auction',
        title: event.category || event.title || 'BLIND AUCTION',
        progress: event.itemCount ? `ITEM ${Math.max(1, event.itemNumber ?? 1)} / ${event.itemCount}` : undefined,
        center: final ? undefined : center,
        sides: {
          creator: { name: names.creator, stat: event.budgets ? `$${event.budgets.creator} LEFT` : undefined, slots: slots('creator') },
          cohost: { name: names.cohost, stat: event.budgets ? `$${event.budgets.cohost} LEFT` : undefined, slots: slots('cohost') },
        },
        footer: final ? 'WHO WON? | WHICH BID THREW IT?' : undefined,
        final,
      };
    }
    if (format === 'blind-ranking') {
      const board = (player: OnCameraSpeaker) => event.boards?.[player] ?? [];
      const slots = (player: OnCameraSpeaker) => board(player).map((name, i) => (name ? owned(name, `#${i + 1}`) : open(`#${i + 1}`)));
      const filled = (player: OnCameraSpeaker) => board(player).filter(Boolean).length;
      const final = event.phase === 'finished';
      // The cohost's rank was locked when the item was read, before the creator said theirs. The viewer
      // is shown that it is in, and not where: it is the answer to "you copied me".
      const sealed = event.sealed === true && !final && event.phase === 'placing';
      return {
        startSec: event.t,
        endSec: durationSec,
        mode: 'ranking',
        ...(sealed ? { sealed: 'cohost' as const } : {}),
        title: event.topic || event.title || 'BLIND RANKING',
        progress: event.itemCount ? `PICK ${Math.max(1, event.itemNumber ?? 1)} / ${event.itemCount}` : undefined,
        center: !final && event.item ? owned(event.item, 'LOCK IT IN') : undefined,
        sides: {
          creator: { name: names.creator, stat: `${filled('creator')} / ${board('creator').length || event.itemCount || 5} LOCKED`, slots: slots('creator') },
          cohost: { name: names.cohost, stat: sealed ? 'RANK SEALED' : `${filled('cohost')} / ${board('cohost').length || event.itemCount || 5} LOCKED`, slots: slots('cohost') },
        },
        footer: final ? 'FINAL RANKINGS | WHICH LIST WINS?' : undefined,
        final,
      };
    }
    if (format === 'top-ten') {
      // Each side is that player's own list: a place shows its entry once they have found it. The one
      // guessing now has the list's name in the middle and their misses under their name.
      const size = event.size ?? 10;
      const tallied = (player: OnCameraSpeaker) => (event.tally?.[player] ?? []) as unknown as { found: number; misses: number; gaveUp: boolean }[];
      const side = (player: OnCameraSpeaker) => {
        const board = event.boards?.[player] ?? [];
        const places = Array.from({ length: size }, (_, i) => (board[i] ? owned(board[i]!, `#${i + 1}`) : open(`#${i + 1}`)));
        const guessing = event.guesser === player && event.phase === 'guessing';
        const got = board.filter(Boolean).length;
        const done = tallied(player).at(-1);
        const stat = guessing ? `${got} / ${size} • ${event.misses?.length ?? 0} WRONG` : board.length ? `${done?.found ?? got} / ${size} • ${done?.misses ?? 0} WRONG` : 'UP NEXT';
        return { name: names[player], stat, slots: places };
      };
      const final = event.phase === 'finished';
      return {
        startSec: event.t,
        endSec: durationSec,
        mode: 'ranking',
        title: `GUESS THE TOP ${size}`,
        progress: event.guesser && !final ? `${names[event.guesser].toUpperCase()} GUESSING` : undefined,
        center: !final && event.list ? { label: event.list, ...(event.misses?.length ? { meta: `NOT ON IT: ${event.misses.slice(-2).join(', ')}` } : {}) } : undefined,
        sides: { creator: side('creator'), cohost: side('cohost') },
        footer: final ? 'WHO KNEW THEIR LIST BETTER?' : undefined,
        final,
      };
    }
    if (format === 'scale-battle' || format === 'guess-number') {
      const attempts = (player: OnCameraSpeaker) => event.tries?.[player] ?? [];
      const slots = (player: OnCameraSpeaker) => {
        const secret = event.secrets?.[player];
        return [secret ? owned(secret, 'SECRET') : open('SECRET'), ...attempts(player).slice(-4).map((try_) => ({ label: try_.text, meta: try_.score === null ? 'GUESS' : `${try_.score}` }))];
      };
      const final = event.phase === 'finished';
      const score = event.score ?? { creator: 0, cohost: 0 };
      return {
        startSec: event.t,
        endSec: durationSec,
        mode: 'duel',
        title: event.title || (format === 'scale-battle' ? `GUESS THE ${event.noun ?? 'SECRET'}` : `GUESS THE ${event.noun ?? 'NUMBER'}`),
        progress: `ROUND ${Math.max(1, event.round ?? 1)}${event.rounds ? ` / ${event.rounds}` : ''}`,
        center: { label: format === 'scale-battle' ? 'CLOSER = HOTTER' : 'EXACT NUMBER WINS' },
        sides: {
          creator: { name: names.creator, stat: `${score.creator ?? 0} PT • ${attempts('creator').length} TRIES`, slots: slots('creator') },
          cohost: { name: names.cohost, stat: `${score.cohost ?? 0} PT • ${attempts('cohost').length} TRIES`, slots: slots('cohost') },
        },
        footer: final ? `FINAL SCORE ${score.creator ?? 0}–${score.cohost ?? 0}` : undefined,
        final,
      };
    }
    return null;
  };

  const frames: GameBoardFrame[] = [];
  let key = '';
  for (const event of events) {
    const frame = frameFor(event);
    if (!frame) continue;
    const nextKey = JSON.stringify({ ...frame, startSec: 0, endSec: 0 });
    if (nextKey === key) continue;
    const previous = frames.at(-1);
    if (previous) previous.endSec = event.t;
    frames.push(frame);
    key = nextKey;
  }
  if (frames[0]) frames[0].startSec = 0;
  return frames.filter((frame) => frame.endSec - frame.startSec > 0.02);
}

/**
 * The items of the deck this session played that have pictures. The deck is read as it is now, not as
 * it was saved with the session, so pictures found after the game still count.
 */
export async function sessionItems(projectDir: string): Promise<GameItem[]> {
  const files = await fsp.readdir(path.join(projectDir, 'deck')).catch(() => [] as string[]);
  const items: GameItem[] = [];
  for (const file of files.filter((name) => name.endsWith('.json'))) {
    const deck = await getDeck(file.slice(0, -5)).catch(async () => JSON.parse(await fsp.readFile(path.join(projectDir, 'deck', file), 'utf8')) as Deck);
    items.push(...deck.items.filter((item) => item.picture));
  }
  return items;
}

/** How long a picture pop is on screen, and how close two can come. */
export const POP_SEC = 1.3;
const POP_GAP = 1.0;
/** The same thing named again this soon does not pop again. */
const POP_AGAIN_AFTER = 8;

/** A picture for every item named in these words, at the moment its name starts. */
export function findPops(words: Word[], items: GameItem[]): PicturePop[] {
  const forms = items.flatMap((item) => formsOf(item).map((form) => ({ form, item })));
  const pops: PicturePop[] = [];
  const sorted = [...words].sort((a, b) => a.startSec - b.startSec);
  for (let i = 0; i < sorted.length; i++) {
    // The longest run of up to four words that is a name: "Captain America" before "Captain".
    let match: { item: GameItem; length: number } | null = null;
    let joined = '';
    for (let n = 1; n <= 4 && i + n <= sorted.length; n++) {
      const next = sorted[i + n - 1]!;
      if (next.speaker !== sorted[i]!.speaker) break;
      joined += norm(next.text);
      const hit = forms.find((entry) => entry.form === joined);
      if (hit) match = { item: hit.item, length: n };
    }
    if (!match) continue;
    const at = sorted[i]!.startSec;
    const found = match.item;
    const last = pops.at(-1);
    const sameRecently = pops.some((pop) => pop.picture === found.picture && at - pop.atSec < POP_AGAIN_AFTER);
    if ((!last || at - last.atSec >= POP_GAP) && !sameRecently) pops.push({ atSec: at, picture: found.picture!, name: found.name });
    i += match.length - 1;
  }
  return pops;
}
