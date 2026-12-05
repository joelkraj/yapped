import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { PoseChange, Timeline } from '@yapped/shared';
import { getChannel, sessionInfo } from './channels.js';
import { projectsDir, repoRoot } from './config.js';
import { LeftOutError, leftOut, ledgerLines, readEditorial, unsupportedClaims, type ClaimContext, type PackagingCheck, type Span } from './editing/evidence.js';
import { graphFromFile } from './editing/graph.js';
import { ffmpeg } from './ffmpeg.js';
import { UserError } from './http-util.js';
import { getLlm } from './llm/llm.js';
import { withCohostLines, type SessionEvent } from './render/autoedit.js';
import { posesIn, writeAvatarFrames } from './render/avatar.js';
import { finishLoudness, MIX_AUDIO } from './render/render.js';
import { sessionUnits, type Unit } from './render/moments.js';
import { captionWord } from './render/speaker.js';
import { OFF_GAME, shortSpan } from './render/whole-game.js';
import { sessionWords, type Word } from './render/words.js';
import { SESSION } from './shorts.js';

/**
 * A session as one full-length video for YouTube: the whole game, wide, with the cohost on screen in
 * its room, both voices, captions, the score, chapters and a thumbnail.
 *
 * Nothing is cut except the dead air before the first word and after the last. The Shorts are the
 * highlights; this is the game.
 *
 * It is one piece, so it honours what the creator left out only at its two ends: a leave-out or a bad take
 * at the start or the end is trimmed off, and one in the middle means no episode is made (it would show
 * it). Its title, description and thumbnail words are checked against the ledger and the production mode
 * like a Short's title (see editing/evidence.ts).
 */

export interface Chapter {
  atSec: number;
  title: string;
}

export interface Episode {
  title: string;
  description: string;
  chapters: Chapter[];
  durationSec: number;
  /** Words for the thumbnail, three or four at most. */
  thumbnailText: string;
  madeAt: string;
  /** What it is, for the publishing policy: always a full-length episode. (Unset on ones made before it was written.) */
  kind?: 'episode';
  /** Packaging the writer produced that the evidence did not back, and what replaced it. */
  packaging?: PackagingCheck[];
  /** What is wrong with it that a person should know before posting it (the camera was off, say). */
  warnings?: string[];
}

/** One look at the camera: when (seconds into what was looked at), how spread its brightness is (10th to 90th percentile), and how much it changed since the look before. */
export interface CameraLook {
  t: number;
  low: number;
  high: number;
  dif: number;
  /** Mean brightness. */
  avg?: number;
  /** How much of the picture is edges (the mean of an edge-detected frame, 0 to 255). */
  edges?: number;
}

/**
 * Whether a look shows nothing: one flat colour (black: a spread of 0), or a blank wall, out of focus and
 * nearly one shade (37c146: a spread of 21 to 26 and edges of 0.3 to 0.5). A dark room with someone in it is
 * not: 6b90ef's opening has a spread of 36 and edges of 5, b6e509's a spread of 31 and edges of 0.6 to 2.4.
 */
export function emptyLook(look: CameraLook): boolean {
  const spread = look.high - look.low;
  return spread < 10 || (spread < 28 && (look.edges ?? 0) < 0.6);
}
/** The most of an episode's opening that is trimmed for an empty picture. */
const MOST_EMPTY_OPENING_SEC = 15;

/**
 * Where the camera's picture starts, in seconds from the start of the looks: the first look that is not
 * empty (`emptyLook`), if the looks before it are (37c146 opened on 1.2 s of black and 3 s of blank wall;
 * b7c11c on 1 s of black). Zero if the first look already shows something, and never more than MOST_EMPTY_OPENING_SEC.
 */
export function emptyOpeningSec(looks: CameraLook[], most = MOST_EMPTY_OPENING_SEC): number {
  const shown = looks.find((look) => !emptyLook(look));
  if (!shown) return 0;
  return Math.min(most, Math.max(0, shown.t));
}

/**
 * The camera recorded only a still picture the whole time: the "camera off" card 7506d8 was packaged with
 * for all 192 s. Its looks are its keyframes, seconds apart: at least nine in ten of the card's are unchanged
 * from the one before (51 of 52; the one after the first faded in) and its mean brightness does not move
 * at all, where a real room, even a dark and still one, changes in most (6b90ef: 86 of 93 changed; its
 * brightness moved 4.7, b6e509's 9.9).
 */
export function cameraWasOff(looks: CameraLook[]): boolean {
  const after = looks.slice(1);
  if (after.length < 5) return false;
  const still = after.filter((look) => look.dif < 1).length / after.length;
  const avgs = after.map((look) => look.avg).filter((avg): avg is number => avg !== undefined);
  const steady = !avgs.length || Math.max(...avgs) - Math.min(...avgs) < 1;
  return still >= 0.9 && steady;
}

async function lookAtCamera(file: string, fromSec: number, forSec: number, keyframesOnly: boolean): Promise<CameraLook[]> {
  const args = [
    ...(keyframesOnly ? ['-skip_frame', 'nokey'] : []),
    '-ss', fromSec.toFixed(3), '-t', forSec.toFixed(3), '-i', file, '-an',
    '-vf', `${keyframesOnly ? '' : 'fps=4,'}scale=160:-2,signalstats,metadata=print:file=-`, '-f', 'null', '-',
  ];
  try {
    const { stdout } = await ffmpeg(args);
    const looks: CameraLook[] = [];
    for (const block of stdout.toString().split(/(?=frame:)/)) {
      const t = Number(/pts_time:([\d.]+)/.exec(block)?.[1]);
      const low = Number(/YLOW=([\d.]+)/.exec(block)?.[1]);
      const high = Number(/YHIGH=([\d.]+)/.exec(block)?.[1]);
      const dif = Number(/YDIF=([\d.]+)/.exec(block)?.[1]);
      const avg = Number(/YAVG=([\d.]+)/.exec(block)?.[1]);
      if ([t, low, high, dif].every(Number.isFinite)) looks.push({ t, low, high, dif, ...(Number.isFinite(avg) ? { avg } : {}) });
    }
    if (keyframesOnly) return looks;
    // And the edges in each, from a second pass over the same frames.
    const { stdout: edged } = await ffmpeg([
      '-ss', fromSec.toFixed(3), '-t', forSec.toFixed(3), '-i', file, '-an',
      '-vf', 'fps=4,scale=320:-2,format=gray,edgedetect=low=0.05:high=0.15,signalstats,metadata=print:file=-', '-f', 'null', '-',
    ]);
    const edges = edged
      .toString()
      .split(/(?=frame:)/)
      .map((block) => Number(/YAVG=([\d.]+)/.exec(block)?.[1]))
      .filter(Number.isFinite);
    return looks.map((look, i) => ({ ...look, edges: edges[i] ?? 255 }));
  } catch {
    return [];
  }
}

/**
 * Talk about the set that ends an episode: the whole game's own (`OFF_GAME`), and the game itself called
 * broken or not working (ecd0db ended on Joel's "Alright, this this game mode is broken.", which no word
 * of OFF_GAME caught).
 */
export const SET_TALK = new RegExp(`${OFF_GAME.source}|${/\b(?:game mode|(?:is|it's|game's|app's|this) (?:so |kind of |totally |just )?broken|not working|doesn't work)\b/.source}`, 'i');
/** A cut lands in a pause at least this long, so it never falls between two words of one breath. */
export const MIN_CUT_PAUSE_SEC = 0.35;
/** How much of a pause is left before the next word, when a cut is placed in it. */
const BEFORE_NEXT_WORD_SEC = 0.25;

/** The pauses in what was said: stretches of at least MIN_CUT_PAUSE_SEC where nobody is speaking, before `untilSec`. */
export function pausesBefore(units: { startSec: number; endSec: number }[], untilSec: number): { from: number; to: number }[] {
  const spans = units
    .filter((unit) => unit.startSec < untilSec)
    .map((unit) => ({ startSec: unit.startSec, endSec: Math.min(unit.endSec, untilSec) }))
    .sort((a, b) => a.startSec - b.startSec);
  const pauses: { from: number; to: number }[] = [];
  let end = -Infinity;
  for (const span of spans) {
    if (Number.isFinite(end) && span.startSec - end >= MIN_CUT_PAUSE_SEC) pauses.push({ from: end, to: span.startSec });
    end = Math.max(end, span.endSec);
  }
  if (Number.isFinite(end) && untilSec - end >= MIN_CUT_PAUSE_SEC) pauses.push({ from: end, to: untilSec });
  return pauses;
}

/**
 * Where the episode ends: the game's end and its closing exchange, as the whole game's Short ends
 * (`shortSpan`), and then the talk after it for as long as it is about the game. It stops at the first
 * line about the set (`SET_TALK`: f9340e ended on Joel's "It's kind of sluggish", ecd0db on "this game mode
 * is broken"), in the last pause before that line: f9340e's "All right." runs straight on into "We need to
 * fix this" in one breath, and the episode cut between the two words, so it now ends in the pause after
 * "Okay, the Rock's good." A pause counts only when nobody is speaking: a line of the other player's said
 * over the cut keeps it out. With no game record, or no such line, the end is left where it was.
 */
export function gameEndSec(units: Unit[], events: SessionEvent[], endSec: number, holdSec = 1.5): number {
  const span = shortSpan(units, events);
  let kept: number;
  if (span) kept = span.coda ?? span.last;
  else {
    // A format the whole-game rules do not cut (ecd0db's scale battle, stopped mid-round): the game's last
    // record is its end, and the line being said then.
    const lastGame = Math.max(-Infinity, ...events.filter((event) => event.type === 'game').map((event) => event.t));
    kept = -1;
    units.forEach((unit, i) => {
      if (unit.startSec <= lastGame) kept = i;
    });
    if (kept < 0) return endSec;
  }
  const gameOver = units[kept]!.endSec;
  const offGame = units.findIndex((unit, i) => i > kept && unit.startSec >= gameOver && unit.speaker !== 'producer' && SET_TALK.test(unit.text));
  if (offGame < 0) return endSec;
  const turn = units[offGame]!.startSec;
  // The last pause after the game's end, or failing that the last before it: never between two words.
  const pauses = pausesBefore(units, turn);
  const pause = [...pauses].reverse().find((one) => one.from >= gameOver - 0.01) ?? pauses.at(-1);
  if (!pause) return endSec;
  const end = pause.from + Math.min(holdSec, Math.max(0.15, pause.to - pause.from - BEFORE_NEXT_WORD_SEC));
  return Math.min(endSec, end);
}

/**
 * Where an episode starts once an empty picture is trimmed off its opening (`emptyOpeningSec`): never on a
 * word. The trim moved b7c11c's and 41a022's start to the very onset of the first word, where there had been
 * a second of quiet. A start inside a pause is kept, moved back to leave `leadSec` before the next word (but
 * not before `fromSec`); a start inside speech moves on to the pause after it.
 */
export function openingStartSec(fromSec: number, shownSec: number, units: { startSec: number; endSec: number }[], leadSec = 0.25): number {
  if (shownSec <= fromSec) return fromSec;
  const spans = [...units].sort((a, b) => a.startSec - b.startSec);
  let at = shownSec;
  // Inside speech: on to the end of it (lines that overlap or follow within a short pause are one stretch).
  for (;;) {
    const inside = spans.find((span) => span.startSec < at && span.endSec > at);
    if (!inside) break;
    at = inside.endSec;
    const next = spans.find((span) => span.startSec >= at);
    if (next && next.startSec - at < MIN_CUT_PAUSE_SEC) at = next.startSec + 0.001;
  }
  const next = spans.find((span) => span.startSec >= at);
  if (!next) return at;
  // Back from the next word by the lead, but not into the word before it.
  const before = Math.max(fromSec, ...spans.filter((span) => span.endSec <= at).map((span) => span.endSec));
  return Math.max(before, Math.min(at, next.startSec - leadSec));
}

/**
 * The episode's stretch with anything left out trimmed off its ends, or the reason it cannot be made in
 * one piece. `null` span means nothing is left.
 */
export function episodeSpan(span: Span, out: Span[]): { span: Span | null; inside: Span[] } {
  let { startSec, endSec } = span;
  const sorted = [...out].sort((a, b) => a.startSec - b.startSec);
  // Trimmed from the front while one covers the start, and from the back while one covers the end.
  for (const one of sorted) if (one.startSec <= startSec + 0.5 && one.endSec > startSec) startSec = one.endSec;
  for (const one of [...sorted].reverse()) if (one.endSec >= endSec - 0.5 && one.startSec < endSec) endSec = one.startSec;
  if (endSec - startSec < 1) return { span: null, inside: [] };
  return { span: { startSec, endSec }, inside: sorted.filter((one) => one.startSec < endSec && one.endSec > startSec) };
}

interface GameEvent {
  t: number;
  type: string;
  phase?: string;
  round?: number;
  /** An auction's lot: which one is up (counted from 1; 0 before the first), and what it is. */
  itemNumber?: number | string;
  item?: string;
  score?: { creator: number; cohost: number };
}

const W = 1920;
const H = 1080;
const FPS = 30;
/** The cohost's window: a square of its room in the bottom right corner. */
const PANEL = 400;
const MARGIN = 36;
/** How long a win or a loss shows on the cohost's face. */
const REACTION_SEC = 7;

export const episodeDir = (sessionId: string) => path.join(projectsDir, sessionId, 'episode');

export async function episodeOf(sessionId: string): Promise<Episode | null> {
  try {
    const episode = JSON.parse(await fsp.readFile(path.join(episodeDir(sessionId), 'episode.json'), 'utf8')) as Episode;
    return fs.existsSync(path.join(episodeDir(sessionId), 'episode.mp4')) ? episode : null;
  } catch {
    return null;
  }
}

const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * Chapters YouTube will accept: the first at 0:00, at least three, none shorter than ten seconds.
 * One per round of the game, or, in a game played lot by lot (an auction keeps no rounds), one per lot,
 * named for what was up. Returns none when the session does not have enough of them.
 */
export function chaptersFor(events: GameEvent[], startSec: number, endSec: number): Chapter[] {
  const chapters: Chapter[] = [{ atSec: 0, title: 'The setup' }];
  const byRound = events.some((event) => event.type === 'game' && !!event.round);
  let last = 0;
  for (const event of events) {
    if (event.type !== 'game' || event.t <= startSec || event.t >= endSec - 10) continue;
    const lot = Number(event.itemNumber);
    const unit = byRound ? (event.round ?? 0) : Number.isFinite(lot) ? lot : 0;
    if (!unit || unit <= last) continue;
    last = unit;
    // (The game's end counts on as a lot with nothing on the block: 7506d8's last chapter was "Item 11".)
    const title = byRound ? `Round ${unit}` : event.item?.trim() ? event.item.trim().replace(/^./, (c) => c.toUpperCase()).slice(0, 60) : event.phase === 'finished' ? 'The result' : null;
    if (!title) continue;
    const atSec = event.t - startSec;
    if (atSec - chapters.at(-1)!.atSec < 10) {
      // Too close to the one before: this one takes over that chapter, unless it is the opening.
      if (chapters.length > 1) chapters[chapters.length - 1] = { atSec: chapters.at(-1)!.atSec, title };
      continue;
    }
    chapters.push({ atSec, title });
  }
  return chapters.length >= 3 ? chapters : [];
}

/** The cohost's face through the game: pleased after it wins a round, furious after it loses one. */
export function reactionsFor(events: GameEvent[], known: string[]): PoseChange[] {
  const poses: PoseChange[] = [];
  let score = { creator: 0, cohost: 0 };
  const calm = known.includes('smug') ? 'smug' : known[0];
  if (!calm) return poses;
  for (const event of events) {
    if (event.type !== 'game' || !event.score) continue;
    const won = event.score.cohost > score.cohost;
    const lost = event.score.creator > score.creator;
    score = event.score;
    const pose = won ? 'gleeful' : lost ? 'outraged' : '';
    if (!pose || !known.includes(pose)) continue;
    poses.push({ atSec: event.t, pose }, { atSec: event.t + REACTION_SEC, pose: calm });
  }
  return poses;
}

interface Line {
  speaker: Word['speaker'];
  startSec: number;
  endSec: number;
  text: string;
}

/** A sentence's end run into the next one's start: a lower-case letter or digit, its stop, a capital. */
const GLUED = /([a-z0-9][.!?]+)(?=["“]?[A-Z])/;
export const unglue = (text: string) => text.replace(new RegExp(GLUED.source, 'g'), '$1 ');

/**
 * Words gathered into caption lines: a new line at each change of speaker, each pause, and every few words.
 *
 * The reader's words are gathered apart from the two players'. The reader is nobody's turn: its voice
 * can run under one of theirs, and taken as one sequence the two lines would chop each other into
 * single words. Two lines that are up at once are drawn one above the other.
 */
export function captionLines(words: Word[], maxWords = 7, maxChars = 42): Line[] {
  const isReader = (each: { speaker: Word['speaker'] }) => each.speaker === 'producer';
  const lines: Line[] = [];
  // The record of a cohost reply made of two sentences can have them joined with no space ("door.One
  // dollar?"), and a word taken from it carries that: the space goes back in.
  words = words.map((word) => (GLUED.test(word.text) ? { ...word, text: unglue(word.text) } : word));
  // Nothing that is not a word: a separator from the reply's text ("•", 5718f1), or a reply in another
  // script (cae512's Gremlin said "不客气。" live; the captions are English).
  words = words.map((word) => ({ ...word, text: captionWord(word.text) })).filter((word) => word.text);
  // A number heard in pieces is one word again: "200" ",000?" was drawn "200 ,000?" and, at a line's
  // start, ",000?" alone (b7c11c).
  words = words.reduce<Word[]>((out, word) => {
    const before = out.at(-1);
    if (before && before.speaker === word.speaker && /\d$/.test(before.text) && /^,\d{3}/.test(word.text)) out[out.length - 1] = { ...before, text: before.text + word.text, endSec: word.endSec };
    else out.push(word);
    return out;
  }, []);
  for (const lane of [words.filter((word) => !isReader(word)), words.filter(isReader)]) {
    let last: Line | undefined;
    for (const word of lane) {
      const fits = last && last.speaker === word.speaker && word.startSec - last.endSec < 0.7 && last.text.split(' ').length < maxWords && last.text.length + word.text.length < maxChars;
      if (fits) {
        last!.text += ` ${word.text}`;
        last!.endSec = word.endSec;
      } else lines.push((last = { speaker: word.speaker, startSec: word.startSec, endSec: word.endSec, text: word.text }));
    }
  }
  lines.sort((a, b) => a.startSec - b.startSec);
  // A line stays up until the next one, but not through a long silence. A line of the reader's that
  // starts while a player's is still being said (or the other way round) does not take it down.
  lines.forEach((line, i) => {
    const next = lines.slice(i + 1).find((other) => isReader(other) === isReader(line) || other.startSec >= line.endSec);
    line.endSec = Math.min(next ? next.startSec : line.endSec + 1, line.endSec + 1.2);
  });
  return lines;
}

const assTime = (sec: number) => {
  const cs = Math.max(0, Math.round(sec * 100));
  return `${Math.floor(cs / 360000)}:${String(Math.floor((cs % 360000) / 6000)).padStart(2, '0')}:${String(Math.floor((cs % 6000) / 100)).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
const assText = (text: string) => text.replace(/[{}\\]/g, '').replace(/\r?\n/g, ' ');

function buildAss(lines: Line[], events: GameEvent[], startSec: number, endSec: number, names: { creator: string; cohost: string }): string {
  const head = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    'WrapStyle: 0',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    // Captions sit bottom centre, kept clear of the cohost's window on the right.
    `Style: Me,Arial,58,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,4,1,2,${MARGIN},${PANEL + MARGIN * 2},70,1`,
    `Style: Cohost,Arial,58,&H001F8AFF,&H001F8AFF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,4,1,2,${MARGIN},${PANEL + MARGIN * 2},70,1`,
    // The reader, who names each item, is nobody on screen: smaller, grey and slanted.
    `Style: Reader,Arial,48,&H00D0D0D0,&H00D0D0D0,&H00000000,&H80000000,0,1,0,0,100,100,0,0,1,4,1,2,${MARGIN},${PANEL + MARGIN * 2},70,1`,
    `Style: Score,Arial,44,&H00FFFFFF,&H00FFFFFF,&H00000000,&HA0000000,1,0,0,0,100,100,0,0,3,10,0,7,${MARGIN},${MARGIN},${MARGIN},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const out: string[] = [];
  for (const line of lines) {
    if (line.endSec <= startSec || line.startSec >= endSec) continue;
    out.push(`Dialogue: 1,${assTime(line.startSec - startSec)},${assTime(line.endSec - startSec)},${line.speaker === 'cohost' ? 'Cohost' : line.speaker === 'producer' ? 'Reader' : 'Me'},,0,0,0,,${assText(line.text)}`);
  }
  // The score, top left, from the moment the first round starts.
  const scores = events.filter((event) => event.type === 'game' && event.score && event.round);
  scores.forEach((event, i) => {
    const from = Math.max(startSec, event.t);
    const to = Math.min(endSec, scores[i + 1]?.t ?? endSec);
    if (to - from < 0.05) return;
    out.push(`Dialogue: 0,${assTime(from - startSec)},${assTime(to - startSec)},Score,,0,0,0,,${assText(names.creator.toUpperCase())}  ${event.score!.creator} - ${event.score!.cohost}  ${assText(names.cohost.toUpperCase())}`);
  });
  return [...head, ...out, ''].join('\n');
}

const WRITE = `You title a full-length YouTube video: one whole party game between a creator and their smug AI cohost, who argue the entire time.
Write like a person naming their own video. No clickbait words ("insane", "you won't believe"), no all caps, no emojis.
Reply with JSON only:
{"title":"under 70 characters: what happened, as a plain statement or question",
 "description":"two or three sentences on what the game is and what goes wrong in it. No hashtags, no timestamps.",
 "thumbnail":"2 to 4 words for the thumbnail, the sharpest thing said or the stakes"}`;

/** Words that cannot end a thumbnail: it would stop mid-phrase ("GUESS THE TOP"). */
const DANGLING = new Set(['a', 'an', 'the', 'your', 'my', 'his', 'her', 'their', 'our', 'its', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'and', 'or', 'but', 'vs', 'versus', 'is', 'are', 'who', 'what', 'which', 'that', 'this', 'top', 'best', 'worst']);

/**
 * Thumbnail words from a title: whole words up to its first natural break (a colon, a dash, a bracket,
 * a sentence's end), four at most, never ending on a word that leaves the phrase hanging, and never on
 * the break's own punctuation. "Guess the top 10" keeps its number; "Guessing scale battle: gas station
 * snack" is "Guessing scale battle".
 */
export function thumbnailWords(title: string, most = 4): string {
  const head = title.split(/\s*(?:[:;|–—(\[]|\s-\s|[.?!](?:\s|$))\s*/)[0]?.trim() || title.trim();
  const words = head.split(/\s+/).filter(Boolean);
  let kept = words.slice(0, most);
  while (kept.length > 1 && DANGLING.has(kept.at(-1)!.toLowerCase().replace(/[^a-z]/g, ''))) kept = kept.slice(0, -1);
  return kept.join(' ').replace(/[\s,:;.\-–—]+$/, '');
}

/** The packaging used when nothing better is written, or what was written cannot be backed. */
export function plainPackaging(fallback: string, names: { creator: string; cohost: string }): { title: string; description: string; thumbnail: string } {
  const versus = `${names.creator} vs ${names.cohost}`;
  const game = fallback === versus ? 'one whole game' : `"${fallback}"`;
  return {
    title: fallback,
    description: `${names.creator} and ${names.cohost}, the AI cohost, play ${game} from start to finish.`,
    thumbnail: thumbnailWords(fallback),
  };
}

async function describe(script: string, fallback: string, happened: string[], names: { creator: string; cohost: string }): Promise<{ title: string; description: string; thumbnail: string }> {
  const plain = plainPackaging(fallback, names);
  const llm = getLlm();
  if (!llm) return plain;
  try {
    const reply = await llm.complete(process.env.YAPPED_CAPTION_MODEL ?? 'anthropic/claude-sonnet-5.5', [
      { role: 'system', content: WRITE },
      { role: 'user', content: `The game: ${fallback}\n\nWhat is said:\n${script}${happened.length ? `\n\nWhat the game observed (the only evidence of what happened; an interpretation is not a fact):\n${happened.join('\n')}` : ''}` },
    ]);
    const got = JSON.parse(reply.text.match(/\{[\s\S]*\}/)?.[0] ?? '') as { title?: string; description?: string; thumbnail?: string };
    return {
      title: (got.title?.trim() || plain.title).replace(/[<>]/g, '').slice(0, 100),
      description: got.description?.trim() || plain.description,
      thumbnail: (got.thumbnail?.trim() || plain.thumbnail).replace(/[{}\\<>]/g, '').slice(0, 40),
    };
  } catch {
    return plain;
  }
}

/** The written packaging with each field the evidence does not back put back to the plain words. */
export function checkedPackaging(written: { title: string; description: string; thumbnail: string }, fallback: string, ctx: ClaimContext): { title: string; description: string; thumbnail: string; checks: PackagingCheck[] } {
  const plain = plainPackaging(fallback, ctx.names);
  const checks: PackagingCheck[] = [];
  const out = { ...written };
  for (const field of ['title', 'description', 'thumbnail'] as const) {
    const unsupported = unsupportedClaims(written[field], ctx);
    if (!unsupported.length) continue;
    checks.push({ field, said: written[field], unsupported, now: plain[field] });
    out[field] = plain[field];
  }
  return { ...out, checks };
}

/** The description as YouTube reads it: the words, then the chapters as timestamps. */
export const withChapters = (description: string, chapters: Chapter[]) => (chapters.length ? `${description}\n\n${chapters.map((c) => `${clock(c.atSec)} ${c.title}`).join('\n')}` : description);

export async function makeEpisode(sessionId: string, log: (line: string) => void = () => undefined): Promise<Episode> {
  if (!SESSION.test(sessionId) || sessionId.startsWith('_')) throw new UserError('That is not a session.');
  const projectDir = path.join(projectsDir, sessionId);
  let timeline: Timeline;
  try {
    timeline = JSON.parse(await fsp.readFile(path.join(projectDir, 'timeline.json'), 'utf8')) as Timeline;
  } catch {
    throw new UserError('That session has no recording.', 404);
  }
  const cam = timeline.tracks.find((t) => t.id === 'creator-cam');
  const mic = timeline.tracks.find((t) => t.id === 'creator-mic');
  const voice = timeline.tracks.find((t) => t.id === 'cohost-voice');
  if (!cam || !mic || !voice) throw new UserError('A full episode needs the camera, the mic and the cohost’s voice.');

  const info = await sessionInfo(projectDir);
  const channel = await getChannel(info.channel);
  const persona = info.persona ?? channel.persona;
  const names = { creator: info.creator ?? channel.creator, cohost: persona[0]!.toUpperCase() + persona.slice(1) };
  const avatarDir = path.join(repoRoot, 'personas', `${persona}-avatar`);
  const den = path.join(repoRoot, 'personas', `${persona}-den`, 'den.png');
  const known = posesIn(avatarDir);
  if (!known.length) throw new UserError('This cohost has no art yet, so it cannot be put on screen.');

  log('Reading what was said');
  const heard = await sessionWords(projectDir, timeline);
  if (!heard.length) throw new UserError('Nobody says anything in this session.');
  const events = timeline.events
    ? (await fsp.readFile(path.join(projectDir, timeline.events), 'utf8'))
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as GameEvent)
    : [];
  // The reader's voice shares the cohost's track: told apart here, so its lines are not drawn as the cohost's.
  const allWords = withCohostLines(heard, events as SessionEvent[]);
  // What the creator left out: trimmed off the ends, or no episode if it is in the middle.
  const editorial = await readEditorial(projectDir, events as never, timeline.durationSec);
  const whole = episodeSpan({ startSec: Math.max(0, allWords[0]!.startSec - 1), endSec: Math.min(timeline.durationSec, allWords.at(-1)!.endSec + 1.5) }, leftOut(editorial));
  if (!whole.span) throw new LeftOutError('Everything said in this session is in a stretch the creator left out.');
  if (whole.inside.length) {
    const at = whole.inside.map((one) => `${clock(one.startSec)}-${clock(one.endSec)}`).join(', ');
    throw new LeftOutError(`The creator left out ${at}, in the middle of the game; a full episode in one piece would show it, so none is made.`);
  }
  let { startSec, endSec } = whole.span;
  const warnings: string[] = [];
  // Whatever the camera showed: nothing but a still card the whole time, or an empty picture at the start.
  const camFile = path.join(projectDir, cam.file);
  if (cameraWasOff(await lookAtCamera(camFile, 0, timeline.durationSec, true))) {
    const note = 'The camera was off for the whole session: the episode shows the "camera off" picture throughout, and so does its thumbnail.';
    warnings.push(note);
    log(note);
  } else {
    const empty = emptyOpeningSec(await lookAtCamera(camFile, startSec, MOST_EMPTY_OPENING_SEC + 1, false));
    if (empty > 0.2) {
      const from = openingStartSec(startSec, startSec + empty, allWords);
      log(`The camera shows nothing for the first ${empty.toFixed(1)} s; the episode starts ${(from - startSec).toFixed(1)} s in, in a pause before the first word`);
      startSec = from;
    }
  }
  // The end: the game's end and its closing exchange, before the talk turns to the set.
  const gameEnd = gameEndSec((await sessionUnits(projectDir, timeline)).units, events as SessionEvent[], endSec);
  if (gameEnd < endSec - 0.5 && gameEnd > startSec + 10) {
    log(`The talk after the game turns to the set at ${clock(gameEnd)}; the episode ends there`);
    endSec = gameEnd;
  }
  const words = allWords.filter((word) => word.startSec >= startSec && word.endSec <= endSec);
  if (!words.length) throw new UserError('Nobody says anything in what is left of this session.');
  const durationSec = endSec - startSec;

  const out = episodeDir(sessionId);
  await fsp.mkdir(out, { recursive: true });
  const lines = captionLines(words);
  await fsp.writeFile(path.join(out, 'episode.ass'), buildAss(lines, events, startSec, endSec, names));
  await writeAvatarFrames({
    dir: avatarDir,
    voiceFile: path.join(projectDir, voice.file),
    voiceOffsetSec: voice.offsetSec,
    cuts: [{ startSec, endSec }],
    poses: reactionsFor(events, known),
    fps: FPS,
    listFile: path.join(out, 'episode.avatar.txt'),
  });

  // The deck's own name is what the game is called.
  const deckDir = path.join(projectDir, 'deck');
  const deckFile = fs.existsSync(deckDir) ? fs.readdirSync(deckDir).find((name) => name.endsWith('.json')) : undefined;
  const deckTitle = deckFile ? ((JSON.parse(await fsp.readFile(path.join(deckDir, deckFile), 'utf8')) as { title?: string }).title ?? '') : '';
  log('Writing the title');
  const script = lines
    .slice(0, 260)
    .map((line) => `${(line.speaker === 'cohost' ? names.cohost : line.speaker === 'producer' ? 'Reader' : names.creator).toUpperCase()}: ${line.text}`)
    .join('\n');
  const fallback = deckTitle || `${names.creator} vs ${names.cohost}`;
  const observed = editorial.ledger.filter((entry) => entry.atSec >= startSec && entry.atSec <= endSec);
  const written = checkedPackaging(await describe(script, fallback, ledgerLines(observed, (sec) => clock(sec - startSec)), names), fallback, { ledger: editorial.ledger, production: editorial.production, names, events: events as never, within: [{ startSec, endSec }] });
  for (const check of written.checks) log(`The ${check.field} said what the evidence does not show (${check.unsupported.join('; ')}); the plain one is used`);
  const chapters = chaptersFor(events, startSec, endSec);

  log(`Rendering the full episode (${clock(durationSec)})`);
  // A track's own clock is the session's minus its offset.
  const seek = (offsetSec: number) => Math.max(0, startSec - offsetSec).toFixed(3);
  const hasDen = fs.existsSync(den);
  const inputs = [
    '-ss', startSec.toFixed(3), '-t', durationSec.toFixed(3), '-i', path.join(projectDir, cam.file),
    '-ss', seek(mic.offsetSec), '-t', durationSec.toFixed(3), '-i', path.join(projectDir, mic.file),
    '-ss', seek(voice.offsetSec), '-t', durationSec.toFixed(3), '-i', path.join(projectDir, voice.file),
    '-f', 'concat', '-safe', '0', '-i', 'episode.avatar.txt',
    ...(hasDen ? ['-loop', '1', '-framerate', String(FPS), '-i', den] : []),
  ];
  const inner = PANEL - 12;
  const graph = [
    `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${FPS},setsar=1[cam]`,
    // The cohost's window: the middle of its room, with it sitting in front, in a white frame.
    hasDen ? `[4:v]crop=iw:iw:0:ih*0.2,scale=${inner}:${inner},fps=${FPS}[room]` : `color=c=0x241a3f:s=${inner}x${inner}:r=${FPS}[room]`,
    `[3:v]fps=${FPS},scale=${Math.round(inner * 0.92)}:-1[body]`,
    `[room][body]overlay=(W-w)/2:H-h+${Math.round(inner * 0.06)}:shortest=1,pad=${PANEL}:${PANEL}:6:6:white[panel]`,
    `[cam][panel]overlay=${W - PANEL - MARGIN}:${H - PANEL - MARGIN}:shortest=1[framed]`,
    '[framed]subtitles=episode.ass[v]',
    '[1:a]aresample=48000[me]',
    '[2:a]aresample=48000[them]',
    // The mix at full level, unlimited; the second pass sets its loudness with one fixed gain and limits it.
    // (ffmpeg's one-pass loudnorm rode the level up and down and let the 5718f1 episode out at +0.5 dBTP.)
    // A short fade at each end, so a cut in a pause never starts or stops on a click of room noise.
    `[me][them]amix=inputs=2:duration=longest:normalize=0,afade=t=in:d=0.05,afade=t=out:st=${Math.max(0, durationSec - 0.12).toFixed(3)}:d=0.12[a]`,
  ];
  await ffmpeg(
    [...inputs, ...(await graphFromFile(graph, path.join(out, 'episode.graph.txt'))), '-map', '[v]', '-map', '[a]', '-t', durationSec.toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', ...MIX_AUDIO, '-ar', '48000', 'episode.mix.mkv'],
    { cwd: out },
  );
  await finishLoudness(path.join(out, 'episode.mix.mkv'), path.join(out, 'episode.part.mp4'), { cwd: out });
  await fsp.unlink(path.join(out, 'episode.mix.mkv')).catch(() => undefined);
  // Written under another name and renamed when whole: a render killed part way left a half episode.mp4
  // behind, which the phone lists as the finished episode.
  await fsp.rename(path.join(out, 'episode.part.mp4'), path.join(out, 'episode.mp4'));

  // The thumbnail: a frame from a third of the way in, darkened, with the cohost gloating and a few big words.
  log('Making the thumbnail');
  const face = ['gleeful', 'smug', known[0]!].find((pose) => known.includes(pose))!;
  await fsp.writeFile(
    path.join(out, 'thumb.ass'),
    [
      '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1280', 'PlayResY: 720', 'WrapStyle: 0', '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Big,Impact,120,&H0000E5FF,&H0000E5FF,&H00000000,&H00000000,0,0,0,0,100,100,1,0,1,9,3,7,50,560,40,1',
      '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      `Dialogue: 0,0:00:00.00,0:00:10.00,Big,,0,0,0,,${assText(written.thumbnail.toUpperCase())}`,
      '',
    ].join('\n'),
  );
  await ffmpeg(
    [
      // From the camera itself, so the thumbnail has no captions or score burned into it.
      '-ss', (startSec + durationSec / 3).toFixed(2), '-i', path.join(projectDir, cam.file), '-i', path.join(avatarDir, `${face}-open.png`),
      '-filter_complex', `[0:v]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,eq=brightness=-0.12:saturation=1.15[bg];[1:v]scale=620:620[face];[bg][face]overlay=660:110,subtitles=thumb.ass[v]`,
      '-map', '[v]', '-frames:v', '1', '-update', '1', '-q:v', '3', 'thumb.jpg',
    ],
    { cwd: out },
  ).catch(() => undefined);

  const episode: Episode = { kind: 'episode', title: written.title, description: written.description, chapters, durationSec, thumbnailText: written.thumbnail, madeAt: new Date().toISOString(), ...(written.checks.length ? { packaging: written.checks } : {}), ...(warnings.length ? { warnings } : {}) };
  await fsp.writeFile(path.join(out, 'episode.json'), JSON.stringify(episode, null, 2));
  return episode;
}
