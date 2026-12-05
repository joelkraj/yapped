import type { Span } from './editing/evidence.js';

/**
 * The full episode as an edit, not a recording with its ends trimmed.
 *
 * Joel (2026-12-05): "Retain raw recordings, but make public long-form episodes properly edited rather than
 * automatically preserving technical dead time and housekeeping." So the public episode takes out:
 *
 * - what comes before the game's first word and after its end (`before-start`, `after-end`), as it always did;
 * - what the creator left out or flagged as a bad take (`left-out`): it used to stop the episode altogether;
 * - a game started over (`restart`): the abandoned attempt, from its opening to the new one's;
 * - housekeeping (`housekeeping`): a mic check, waiting on the app, talk about the app or the set, said as
 *   lines of their own ("Yo, can you hear me?" / "Yeah, I hear you.", "The producer is stuck." / "Let's just
 *   wait a second.", ecd0db's twenty seconds on how the edit will pace it). A line that also carries the game
 *   ("You lost this one buddy and note for the developer...") is long and stays;
 * - dead air (`dead-air`): every silence longer than TIGHTEN_FROM_SEC is tightened to a natural beat, not
 *   removed. The game's waits for the cohost's reply (2 to 4 s each in every session) and the app stalling
 *   (6b90ef sat 21 s and 50 s waiting on the producer) are the bulk of it.
 *
 * What is never taken: a word (cuts fall only where nobody is speaking, never inside a line), a sound that
 * is not a word (a laugh, a groan, a bell: the mic or the cohost's track louder than the room in a silence),
 * and the moment a result lands (a sale, a lock, a solve, the reader's line, a game sound, and a second after it).
 *
 * The raw recording stays in the project, and the episode is also rendered uncut beside the edit
 * (`episode.uncut.mp4`), from just before the first word to just after the last, nothing taken out.
 */

export type RemovalReason = 'before-start' | 'after-end' | 'left-out' | 'restart' | 'housekeeping' | 'dead-air';

export const REMOVAL_REASONS: RemovalReason[] = ['before-start', 'after-end', 'left-out', 'restart', 'housekeeping', 'dead-air'];

/** What each reason means, in the words the review shows. */
export const REASON_WORDS: Record<RemovalReason, string> = {
  'before-start': 'before the game starts (nothing said yet, or the camera showing nothing)',
  'after-end': 'after the game and its closing exchange (talk about the set, the recording running on)',
  'left-out': 'left out by the creator or flagged as a bad take',
  restart: 'a game that was started over',
  housekeeping: 'mic checks, waiting on the app, talk about the app or the set',
  'dead-air': 'long silences, tightened to a beat',
};

export interface Removal extends Span {
  reason: RemovalReason;
  /** What it was, in plain words (the line said, how long the silence was). */
  why: string;
}

export interface EditUnit {
  speaker: 'creator' | 'cohost' | 'producer';
  startSec: number;
  endSec: number;
  text: string;
}

export interface EditEvent {
  t: number;
  type: string;
  phase?: string;
  /** The game's format and title, on its records: a restart is the same game opened again. */
  format?: string;
  title?: string;
}

/** A silence at least this long is tightened. */
export const TIGHTEN_FROM_SEC = 1.2;
/** How much of a silence is kept after the last word before it, and before the next word. */
export const KEEP_AFTER_SEC = 0.45;
export const KEEP_BEFORE_SEC = 0.35;
/** A piece taken out shorter than this is not worth the cut. */
export const MIN_REMOVAL_SEC = 0.3;
/** A gap between two lines narrower than this has no room for a cut: they run on. */
export const MIN_SEAM_SEC = 0.2;
/** A result is kept from a little before it to this long after it, even in a silence. */
export const RESULT_HOLD_SEC = 1.0;
/** The longest silence inside one run of housekeeping (the cohost's answers take up to five seconds). */
export const RUN_GAP_SEC = 6;
/** The longest a line can be and still be taken out whole as housekeeping when it starts a run. */
export const HOUSEKEEPING_MOST_WORDS = 12;
/** The frame rate pieces are cut on, so the picture and the sound are cut at the same instants. */
export const EDIT_FPS = 30;

/**
 * Lines about the set, the app or the recording rather than the game: mic checks, waiting on the app or
 * the producer, a glitch or a bug, the developer, the pace and the edit, the game called broken. A line
 * like this is housekeeping only when it is a line of its own (see `housekeepingRuns`).
 *
 * Every phrase names the set, the app or the recording, never a word a game also uses on its own: "Hold on,
 * let me think.", "Is it a bug?", "I'm stuck, give me another clue.", "I hear you, but no", "Wait a second, is
 * it Taylor Swift?", "Just waiting for your answer" and "Pick up the pace" are game talk and stay.
 */
export const HOUSEKEEPING =
  /\b(?:(?:my|the|your) mic(?:rophone)?\b|mic check|can you hear|(?:i|we) (?:can )?hear you(?: now| fine| loud and clear)?[.!]?\s*$|testing,? (?:one|1|testing)|glitch(?:es)?|bugg(?:y|ed)|look into a bug|a bug (?:in|with)|developer|coder|(?:it's|is|so|really) lag(?:gy|ging)|laggy|sluggish|(?:internet|wifi|bad|my) connection|connection (?:is|dropped|died)|fix this|screenshot|(?:is|it's|game's|app's|this) (?:so |kind of |totally |just )?broken|(?:mic|app|game|producer|screen|sound|camera|it)(?: is| was|'s)?(?:n't| not) working|(?:app|game|it|this) doesn't work|(?:producer|app|game|screen|reader|it)(?: is|'s) (?:stuck|frozen|loading)|still loading|waiting (?:on|for) (?:the )?(?:producer|app|game|reader|screen|it to load)|what are we waiting|wait(?:ing)? here|(?:let's|let us|we'll|just) (?:just )?wait a (?:sec|second|minute)|hold on for a (?:sec|second|minute)|can you hold on|going on with the (?:producer|app|game)|have to end the game|keep the pace|edit (?:it|things|together)|reference (?:short|video|clip)s?)/i;

/**
 * What a run of housekeeping is about, as word stems. A later line of someone else's that comes back to one
 * of them answers the run (ecd0db: Joel's twenty seconds on how the edit will pace it, then, a few lines on,
 * Gremlin's "Editing doesn't fix a bad score."), and the run stays, so the answer is not left about nothing.
 */
export const TOPIC = /\b(mic|hear|glitch|bug|develop|coder|lag|sluggish|connect|broken|working|stuck|frozen|load|wait|producer|pace|edit|reference)/gi;
/** How long after a run a line can still come back to what it was about. */
export const CALLBACK_WITHIN_SEC = 20;
const topicsOf = (text: string) => new Set([...text.matchAll(TOPIC)].map((m) => m[1]!.toLowerCase()));

/**
 * A line that answers the one before it. A housekeeping run whose last line is the creator's, followed by
 * the cohost answering ("I know, just stop making excuses."), would leave the answer hanging: it stays.
 */
export const ANSWER = /^\s*(?:yes|yeah|yep|yup|no|nope|i know|sure|okay|ok|what|huh|sorry|right|fine|loud and clear|i can|i do)\b/i;
/** How soon after a line the cohost's answer to it comes (its replies take 2 to 4 s). */
export const ANSWER_WITHIN_SEC = 5;

/** Game happenings a cut never takes: a result, a reader's line, a game sound. */
const RESULT_TYPES = new Set(['reader-line', 'sound', 'referee']);
const RESULT_PHASES = new Set(['sold', 'placed', 'solved', 'finished', 'locked', 'revealed', 'guessed', 'scored']);
export const isResult = (event: EditEvent) => RESULT_TYPES.has(event.type) || (event.type === 'game' && !!event.phase && RESULT_PHASES.has(event.phase));

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;
const round3 = (sec: number) => Math.round(sec * 1000) / 1000;
/** A time on the frame grid. */
export const onFrame = (sec: number, fps = EDIT_FPS) => Math.round(sec * fps) / fps;

const overlapsSpan = (a: Span, b: Span) => a.startSec < b.endSec && b.startSec < a.endSec;

/** Spans merged where they touch or overlap. */
export function mergeSpans(spans: Span[], joinWithinSec = 0): Span[] {
  const out: Span[] = [];
  for (const span of [...spans].filter((one) => one.endSec > one.startSec).sort((a, b) => a.startSec - b.startSec)) {
    const last = out.at(-1);
    if (last && span.startSec <= last.endSec + joinWithinSec) last.endSec = Math.max(last.endSec, span.endSec);
    else out.push({ startSec: span.startSec, endSec: span.endSec });
  }
  return out;
}

/** `from` with every span of `out` taken out of it. */
export function without(from: Span[], out: Span[]): Span[] {
  let left = mergeSpans(from);
  for (const cut of mergeSpans(out)) {
    const next: Span[] = [];
    for (const piece of left) {
      if (!overlapsSpan(piece, cut)) next.push(piece);
      else {
        if (cut.startSec > piece.startSec) next.push({ startSec: piece.startSec, endSec: cut.startSec });
        if (cut.endSec < piece.endSec) next.push({ startSec: cut.endSec, endSec: piece.endSec });
      }
    }
    left = next;
  }
  return left;
}

/** The stretches where somebody is speaking: every line, merged. */
export const speechOf = (units: EditUnit[]) => mergeSpans(units.map((unit) => ({ startSec: unit.startSec, endSec: unit.endSec })));

/**
 * Sound that is not a word: stretches where a track is louder than its threshold and nobody's line is
 * being said (with `marginSec` either side of a line, since a transcriber's word edges are rough). From
 * RMS levels in windows of `windowSec` from the track's own start, placed on the session clock by `offsetSec`.
 * Shorter than `minSec` is a click, not a sound; what is kept is padded by `padSec`.
 */
export function soundsBetweenWords(levels: number[], windowSec: number, offsetSec: number, threshold: number, speech: Span[], opts: { marginSec?: number; minSec?: number; padSec?: number } = {}): Span[] {
  const margin = opts.marginSec ?? 0.25;
  const loud: Span[] = [];
  levels.forEach((level, i) => {
    if (level >= threshold) loud.push({ startSec: offsetSec + i * windowSec, endSec: offsetSec + (i + 1) * windowSec });
  });
  const near = speech.map((span) => ({ startSec: span.startSec - margin, endSec: span.endSec + margin }));
  const pad = opts.padSec ?? 0.15;
  return mergeSpans(without(mergeSpans(loud), near).filter((span) => span.endSec - span.startSec >= (opts.minSec ?? 0.15)).map((span) => ({ startSec: span.startSec - pad, endSec: span.endSec + pad })));
}

/**
 * The level a track sits at when nobody is speaking: the median of its windows away from every line. The
 * room, the hiss and the hum, which a laugh rises well above.
 */
export function roomLevel(levels: number[], windowSec: number, offsetSec: number, speech: Span[], within: Span, marginSec = 0.3): number {
  const quiet: number[] = [];
  levels.forEach((level, i) => {
    const t = offsetSec + (i + 0.5) * windowSec;
    if (t < within.startSec || t > within.endSec) return;
    if (speech.some((span) => t > span.startSec - marginSec && t < span.endSec + marginSec)) return;
    quiet.push(level);
  });
  if (!quiet.length) return 0;
  quiet.sort((a, b) => a - b);
  return quiet[Math.floor(quiet.length / 2)]!;
}

/** dB above the room a sound has to be to count (a laugh is 15 to 25 dB over a quiet room). */
export const SOUND_OVER_ROOM_DB = 12;
/** And never quieter than this, so a dead-silent track does not count its own hiss. */
export const SOUND_FLOOR_DBFS = -50;
export const soundThreshold = (room: number) => Math.max(room * 10 ** (SOUND_OVER_ROOM_DB / 20), 10 ** (SOUND_FLOOR_DBFS / 20));

/**
 * Runs of housekeeping lines: a creator's line that is all housekeeping (`HOUSEKEEPING`, at most
 * HOUSEKEEPING_MOST_WORDS words) starts one; it runs on through the next lines while each is housekeeping
 * too, from either player (the cohost's "Yeah, I hear you."), and through a short line of the creator's
 * between two of them ("Let me get a point across."). The reader's lines are the game: they end a run.
 * Returns the first and last line of each run, by index into `units` (sorted by start).
 */
export function housekeepingRuns(units: EditUnit[]): { first: number; last: number }[] {
  const runs: { first: number; last: number }[] = [];
  const is = (unit: EditUnit) => unit.speaker !== 'producer' && HOUSEKEEPING.test(unit.text);
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]!;
    if (unit.speaker !== 'creator' || !is(unit) || words(unit.text) > HOUSEKEEPING_MOST_WORDS) continue;
    let last = i;
    for (let j = i + 1; j < units.length; j++) {
      const next = units[j]!;
      // A run is one stretch of talk: a line after a long silence starts something else.
      const end = Math.max(...units.slice(i, j).map((one) => one.endSec));
      if (next.startSec - end > RUN_GAP_SEC) break;
      if (is(next)) {
        last = j;
        continue;
      }
      // A short line of the creator's between two housekeeping lines goes with them.
      const after = units[j + 1];
      if (next.speaker === 'creator' && words(next.text) <= 8 && after && is(after) && after.startSec - next.endSec <= RUN_GAP_SEC) continue;
      break;
    }
    runs.push({ first: i, last });
    i = last;
  }
  return runs;
}

/**
 * The games started over: the same game (its format and title) opened again (`intro`) after it had moved on,
 * with no finish and no result between. The abandoned attempt runs from its own opening to the new one. A
 * different game opened after one left unfinished is not a restart: both are the session's, and both stay.
 */
export function restarts(events: EditEvent[]): Span[] {
  const sorted = [...events].sort((a, b) => a.t - b.t);
  const out: Span[] = [];
  let opened: EditEvent | null = null;
  let moved = false;
  let resulted = false;
  for (const event of sorted) {
    if (event.type !== 'game') {
      if (opened && isResult(event)) resulted = true;
      continue;
    }
    if (event.phase === 'intro') {
      const same = opened && (opened.format ?? '') === (event.format ?? '') && (opened.title ?? '') === (event.title ?? '');
      if (opened && same && moved && !resulted) out.push({ startSec: opened.t, endSec: event.t });
      opened = event;
      moved = false;
      resulted = false;
    } else if (event.phase === 'finished') {
      opened = null;
      moved = false;
      resulted = false;
    } else if (opened) {
      moved = true;
      if (isResult(event)) resulted = true;
    }
  }
  return out;
}

export interface EditPlanInput {
  /** The whole recording, and the stretch the edit plays (after its ends are trimmed). */
  recordingSec: number;
  startSec: number;
  endSec: number;
  /** What was taken off before `startSec` and after `endSec`, with why. */
  outer: Removal[];
  /** Every line said, by anyone, on the session clock. */
  units: EditUnit[];
  events: EditEvent[];
  /** What the creator left out or flagged as a bad take. */
  leftOut: Span[];
  /** Every word heard, if the lines leave any out (a word cut off by the next speaker): never taken. */
  heard?: Span[];
  /** Sounds that are not words (`soundsBetweenWords`): never taken. */
  sounds?: Span[];
  tightenFromSec?: number;
}

export interface EditPlan {
  /** What the episode plays, in order, on the session clock, on the frame grid. */
  pieces: Span[];
  /** What was taken out and why, the outer trims included. */
  removed: Removal[];
  /** Seconds taken out per reason. */
  removedSec: Record<RemovalReason, number>;
  recordingSec: number;
  editedSec: number;
}

/** A cut placed in the gap between two lines: `keep` of the gap stays on its side (at most half of it). */
const seam = (gapFrom: number, gapTo: number, keep: number, side: 'after' | 'before') => {
  const room = Math.max(0, gapTo - gapFrom);
  return side === 'after' ? gapFrom + Math.min(keep, room / 2) : gapTo - Math.min(keep, room / 2);
};

/** The edit: what the episode keeps, and everything it takes out with the reason. */
export function planEdit(input: EditPlanInput): EditPlan {
  const { startSec, endSec } = input;
  const units = input.units.filter((unit) => unit.endSec > startSec && unit.startSec < endSec).sort((a, b) => a.startSec - b.startSec);
  const speech = mergeSpans([...speechOf(units), ...(input.heard ?? []).filter((span) => span.endSec > startSec && span.startSec < endSec)]);
  const protect = mergeSpans([...(input.sounds ?? []), ...input.events.filter(isResult).map((event) => ({ startSec: event.t - 0.2, endSec: event.t + RESULT_HOLD_SEC }))]);
  const inner: Removal[] = [];
  const taken = () => inner.map(({ startSec: s, endSec: e }) => ({ startSec: s, endSec: e }));
  /** The silence around `t`: from the end of the speech before it to the start of the speech after it. */
  const gapAround = (t: number) => {
    const before = Math.max(startSec, ...speech.filter((span) => span.endSec <= t + 1e-6).map((span) => span.endSec));
    const after = Math.min(endSec, ...speech.filter((span) => span.startSec >= t - 1e-6).map((span) => span.startSec));
    return { before, after };
  };
  /** The start of the stretch of speech `t` is in (lines run on without a pause are one stretch), or `t`. */
  const breathStart = (t: number) => speech.find((span) => span.startSec <= t + 1e-6 && span.endSec > t)?.startSec ?? t;
  const add = (span: Span, reason: RemovalReason, why: string, keepClear: Span[] = protect) => {
    for (const piece of without([span], [...keepClear, ...taken()])) {
      const from = Math.max(startSec, piece.startSec);
      const to = Math.min(endSec, piece.endSec);
      if (to - from >= MIN_REMOVAL_SEC) inner.push({ startSec: from, endSec: to, reason, why });
    }
  };

  // What the creator left out: widened to whole lines, so no line is cut part way, with the cut in the
  // silence either side.
  for (const out of mergeSpans(input.leftOut)) {
    if (out.endSec <= startSec || out.startSec >= endSec) continue;
    let from = out.startSec;
    let to = out.endSec;
    for (let changed = true; changed; ) {
      changed = false;
      for (const span of speech) {
        if (span.startSec < from && span.endSec > from) (from = span.startSec), (changed = true);
        if (span.startSec < to && span.endSec > to) (to = span.endSec), (changed = true);
      }
    }
    const lead = gapAround(from);
    const tail = gapAround(to);
    add({ startSec: seam(lead.before, from, KEEP_AFTER_SEC, 'after'), endSec: seam(to, tail.after, KEEP_BEFORE_SEC, 'before') }, 'left-out', `left out by the creator at ${out.startSec.toFixed(1)}-${out.endSec.toFixed(1)} s`, []);
  }

  // A game started over: the abandoned attempt, from the silence before its first line to the silence before the new one's.
  for (const span of restarts(input.events)) {
    if (span.endSec <= startSec || span.startSec >= endSec) continue;
    const firstLine = units.find((unit) => unit.startSec >= span.startSec);
    const newLine = units.find((unit) => unit.startSec >= span.endSec);
    if (!firstLine || !newLine || newLine === firstLine) continue;
    // Cut where a breath starts, never inside one: a line run on from the one before it starts with it.
    const from = breathStart(firstLine.startSec);
    const to = breathStart(newLine.startSec);
    const a = gapAround(from);
    const b = gapAround(to);
    add({ startSec: seam(a.before, from, KEEP_AFTER_SEC, 'after'), endSec: seam(b.before, to, KEEP_BEFORE_SEC, 'before') }, 'restart', `the game was started again at ${span.endSec.toFixed(1)} s`);
  }

  // Housekeeping: each run of lines of its own, with the silence round it tightened to one beat. A run that
  // has a result inside it, or a line of someone else's said over it, or no room for a cut at either end, stays.
  for (const run of housekeepingRuns(units)) {
    const first = units[run.first]!;
    const last = units[run.last]!;
    const lines = { startSec: first.startSec, endSec: Math.max(...units.slice(run.first, run.last + 1).map((unit) => unit.endSec)) };
    // The run's stretch of speech: its lines and every word heard run on to them without a pause. A cut
    // falls only outside it. (6b90ef's "What are we waiting on?" runs straight on from "What do we wait?":
    // its cut fell in the gap the lines' own times leave and played "What d-".)
    const breath = speech.filter((span) => overlapsSpan(span, lines) || (span.startSec <= lines.startSec && span.endSec >= lines.startSec) || (span.startSec <= lines.endSec && span.endSec >= lines.endSec));
    const block = { startSec: Math.min(lines.startSec, ...breath.map((span) => span.startSec)), endSec: Math.max(lines.endSec, ...breath.map((span) => span.endSec)) };
    // A line of someone else's in it, said over it or run on to it, keeps the run.
    const over = units.some((unit, i) => (i < run.first || i > run.last) && overlapsSpan(unit, block));
    const result = input.events.some((event) => isResult(event) && event.t >= block.startSec - 0.2 && event.t <= block.endSec);
    const lead = gapAround(block.startSec);
    const tail = gapAround(block.endSec);
    const answer = units[run.last + 1];
    const hanging = last.speaker === 'creator' && answer && answer.speaker === 'cohost' && answer.startSec - block.endSec <= ANSWER_WITHIN_SEC && ANSWER.test(answer.text);
    // A line a little later that comes back to what the run was about answers it too.
    const topics = topicsOf(units.slice(run.first, run.last + 1).map((unit) => unit.text).join(' '));
    const calledBack = units.slice(run.last + 1).some((unit) => unit.speaker !== 'producer' && unit.startSec - block.endSec <= CALLBACK_WITHIN_SEC && [...topicsOf(unit.text)].some((topic) => topics.has(topic)));
    if (over || result || hanging || calledBack || block.startSec - lead.before < MIN_SEAM_SEC || tail.after - block.endSec < MIN_SEAM_SEC) continue;
    if (block.startSec <= startSec + 0.01 || block.endSec >= endSec - 0.01) continue;
    const said = units.slice(run.first, run.last + 1).map((unit) => `"${unit.text.trim()}"`).join(' ');
    // The lines themselves are taken whole; the silence round them keeps its sounds and results.
    const cutFrom = seam(lead.before, block.startSec, KEEP_AFTER_SEC, 'after');
    const cutTo = seam(block.endSec, tail.after, KEEP_BEFORE_SEC, 'before');
    const clear = protect.filter((span) => !overlapsSpan(span, block));
    // Nothing kept between the lines and a protected sound would leave a sliver: the cut stops at the sound.
    const lastClearBefore = Math.max(cutFrom, ...clear.filter((span) => span.endSec <= block.startSec && span.endSec > cutFrom).map((span) => span.endSec));
    const firstClearAfter = Math.min(cutTo, ...clear.filter((span) => span.startSec >= block.endSec && span.startSec < cutTo).map((span) => span.startSec));
    add({ startSec: lastClearBefore, endSec: firstClearAfter }, 'housekeeping', said.slice(0, 300), []);
  }

  // Dead air: every silence of TIGHTEN_FROM_SEC or more inside the edit, tightened to a beat.
  const tighten = input.tightenFromSec ?? TIGHTEN_FROM_SEC;
  const silences: Span[] = [];
  for (let i = 1; i < speech.length; i++) silences.push({ startSec: speech[i - 1]!.endSec, endSec: speech[i]!.startSec });
  for (const silence of silences) {
    const length = silence.endSec - silence.startSec;
    if (length < tighten) continue;
    add({ startSec: silence.startSec + KEEP_AFTER_SEC, endSec: silence.endSec - KEEP_BEFORE_SEC }, 'dead-air', `a silence of ${length.toFixed(1)} s`);
  }

  // On the frame grid; pieces too short to be worth showing go with what is round them.
  const removed = [...input.outer, ...inner.map((one) => ({ ...one, startSec: onFrame(one.startSec), endSec: onFrame(one.endSec) }))].filter((one) => one.endSec > one.startSec).sort((a, b) => a.startSec - b.startSec);
  // The edit's ends on the frame grid inside what it may play: its last frame never past the render it is cut from.
  let pieces = without([{ startSec: Math.ceil(startSec * EDIT_FPS - 1e-6) / EDIT_FPS, endSec: Math.floor(endSec * EDIT_FPS + 1e-6) / EDIT_FPS }], removed.filter((one) => !input.outer.includes(one))).filter((piece) => piece.endSec - piece.startSec >= 2 / EDIT_FPS - 1e-6);
  // A piece at either end with nobody speaking in it is a moment of silence and a jump: 13dad1 opened on half a
  // second of Joel looking down, then cut to after the mic check. The edit starts and ends with what is said.
  const said = (piece: Span) => speech.some((span) => overlapsSpan(span, piece));
  while (pieces.length > 1 && !said(pieces[0]!)) removed.push({ ...pieces.shift()!, reason: 'before-start', why: 'a moment of silence before what was taken out at the start' });
  while (pieces.length > 1 && !said(pieces.at(-1)!)) removed.push({ ...pieces.pop()!, reason: 'after-end', why: 'a moment of silence after what was taken out at the end' });
  removed.sort((a, b) => a.startSec - b.startSec);
  const removedSec = Object.fromEntries(REMOVAL_REASONS.map((reason) => [reason, 0])) as Record<RemovalReason, number>;
  for (const one of removed) removedSec[one.reason] += one.endSec - one.startSec;
  const editedSec = pieces.reduce((sum, piece) => sum + piece.endSec - piece.startSec, 0);
  // Slivers dropped above count as dead air, so the reasons add up to the recording.
  const sliver = input.recordingSec - editedSec - Object.values(removedSec).reduce((a, b) => a + b, 0);
  if (sliver > 0.001) removedSec['dead-air'] += sliver;
  for (const reason of REMOVAL_REASONS) removedSec[reason] = Math.round(removedSec[reason] * 100) / 100;
  return { pieces, removed: removed.map((one) => ({ ...one, startSec: round3(one.startSec), endSec: round3(one.endSec) })), removedSec, recordingSec: input.recordingSec, editedSec: Math.round(editedSec * 1000) / 1000 };
}

/** Where a moment of the session clock lands in the edit; a moment taken out lands where the edit goes on. Null after the end. */
export function toEditClock(t: number, pieces: Span[]): number | null {
  let before = 0;
  for (const piece of pieces) {
    if (t < piece.startSec) return before;
    if (t <= piece.endSec) return before + (t - piece.startSec);
    before += piece.endSec - piece.startSec;
  }
  return null;
}

/** Where a moment of the edit was on the session clock. */
export function toSessionClock(at: number, pieces: Span[]): number {
  let before = 0;
  for (const piece of pieces) {
    const length = piece.endSec - piece.startSec;
    if (at <= before + length) return piece.startSec + (at - before);
    before += length;
  }
  return pieces.at(-1)?.endSec ?? 0;
}

/**
 * The ffmpeg expression that is true inside the pieces, with `t` on the clock of a render that starts at
 * `originSec`. A frame at a piece's start is in; one at its end is out (the next piece's first frame).
 */
export function insideExpr(pieces: Span[], originSec: number): string {
  const eps = 0.0005;
  return pieces.map((piece) => `between(t,${(piece.startSec - originSec - eps).toFixed(4)},${(piece.endSec - originSec - eps * 2).toFixed(4)})`).join('+');
}

/**
 * The edit's sound, as filter graph lines: the sound labelled `input` (on a render's clock that starts at
 * `originSec`) split into its pieces, each faded in and out so a join never clicks (the room on either side
 * of a cut is not the same level), a longer fade at the edit's two ends, and joined into `output`.
 * (`aselect` cannot do this: the ffmpeg 8.0.1 here passes every frame through it, even with `e=0`.)
 */
export function audioPiecesGraph(input: string, pieces: Span[], originSec: number, output: string, fade = { joinSec: 0.02, firstInSec: 0.05, lastOutSec: 0.12 }): string[] {
  const n = pieces.length;
  const lines = [`[${input}]asplit=${n}${pieces.map((_, i) => `[ep${i}]`).join('')}`];
  pieces.forEach((piece, i) => {
    const len = piece.endSec - piece.startSec;
    const fadeIn = Math.min(i === 0 ? fade.firstInSec : fade.joinSec, len / 3);
    const fadeOut = Math.min(i === n - 1 ? fade.lastOutSec : fade.joinSec, len / 3);
    lines.push(`[ep${i}]atrim=start=${(piece.startSec - originSec).toFixed(6)}:end=${(piece.endSec - originSec).toFixed(6)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=${fadeIn.toFixed(4)},afade=t=out:st=${(len - fadeOut).toFixed(4)}:d=${fadeOut.toFixed(4)}[eq${i}]`);
  });
  lines.push(`${pieces.map((_, i) => `[eq${i}]`).join('')}concat=n=${n}:v=0:a=1[${output}]`);
  return lines;
}

/** One look at the camera, about a second apart: when (session clock), its spread of brightness, how much it changed since the look before, and its mean. */
export interface Look {
  t: number;
  low: number;
  high: number;
  dif: number;
  avg?: number;
}

/** A stretch where the camera showed nothing: black, or one picture that never changed (the off card, a frozen frame). */
export interface CameraOffSpan extends Span {
  kind: 'black' | 'still';
}

/** Looks in a row a still or black stretch needs to count: five seconds at one look a second (as publish/camera.ts). */
export const OFF_RUN = 5;
/**
 * How little a look may change from the one a second before and still be the same picture. Measured at one
 * look a second over whole recordings (2026-12-05): 7506d8's off card changes by at most 0.1 in 116 of 191
 * looks and under 0.3 in all of them; real rooms change by under 0.3 in 3 of 355 looks (6b90ef, dark and
 * still), 2 of 467 (b6e509) and 3 of 132 (37c146, its black opening). Under 1, the threshold publish/camera.ts
 * uses on a Short's few looks, 105 of 6b90ef's 355 looks counted, and five of its runs passed for the card.
 */
export const STILL_DIF = 0.3;

/**
 * The stretches where the camera shows nothing, from looks about a second apart: a run of OFF_RUN or more
 * that are black (one flat shade: a spread under 10) or unchanged from the look before (by under STILL_DIF)
 * at one brightness (the off card, a frozen frame). A real room, even a dark still one, has sensor noise
 * from second to second.
 */
export function cameraOffSpans(looks: Look[], stepSec = 1, run = OFF_RUN): CameraOffSpan[] {
  const out: CameraOffSpan[] = [];
  const black = (look: Look) => look.high - look.low < 10;
  let i = 0;
  while (i < looks.length) {
    const look = looks[i]!;
    const isBlack = black(look);
    const isStill = i > 0 && look.dif < STILL_DIF;
    if (!isBlack && !isStill) {
      i++;
      continue;
    }
    // A still look is the same picture as the one before it: the run starts there.
    const from = isBlack ? i : i - 1;
    const ref = look.avg;
    let j = i;
    while (j + 1 < looks.length) {
      const next = looks[j + 1]!;
      const still = next.dif < STILL_DIF && (ref === undefined || next.avg === undefined || Math.abs(next.avg - ref) < 1);
      if (!black(next) && !still) break;
      j++;
    }
    const kept = looks.slice(from, j + 1);
    if (kept.length >= run) out.push({ startSec: Math.max(0, looks[from]!.t - stepSec / 2), endSec: looks[j]!.t + stepSec / 2, kind: kept.every(black) ? 'black' : 'still' });
    i = j + 1;
  }
  return out;
}

/**
 * The camera-off stretches on the edit's own clock: the parts of them the edit plays. The parts a span is
 * cut into (a long stall tightened to a few beats) are joined where they meet on the edit's clock before a
 * part too short to count (under half a second) is dropped, so a span the edit plays in slivers still counts.
 */
export function cameraOffInEdit(spans: CameraOffSpan[], pieces: Span[]): (CameraOffSpan & { atSec: number; untilSec: number })[] {
  const out: (CameraOffSpan & { atSec: number; untilSec: number })[] = [];
  let before = 0;
  for (const piece of pieces) {
    for (const span of spans) {
      const from = Math.max(piece.startSec, span.startSec);
      const to = Math.min(piece.endSec, span.endSec);
      if (to - from <= 0) continue;
      const atSec = before + (from - piece.startSec);
      const untilSec = before + (to - piece.startSec);
      const last = out.at(-1);
      if (last && last.kind === span.kind && atSec - last.untilSec < 0.05) {
        last.untilSec = untilSec;
        last.endSec = to;
      } else out.push({ startSec: from, endSec: to, kind: span.kind, atSec, untilSec });
    }
    before += piece.endSec - piece.startSec;
  }
  return out.filter((one) => one.untilSec - one.atSec >= 0.5).map((one) => ({ ...one, atSec: round3(one.atSec), untilSec: round3(one.untilSec), startSec: round3(one.startSec), endSec: round3(one.endSec) }));
}
