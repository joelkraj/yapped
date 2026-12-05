/**
 * When a reply should start: timing that means something (research/personality.md, "How fast it answers
 * should mean something"; Persona proposal 6 of research/gremlin-review.md, approved 2026-12-05).
 *
 * People agree and react fast and are slow to give a point away: a slow "fine" is heard as reluctant.
 * Every reply of Gremlin's came after the same wait (median gap 1.8 s on every kind of reply). So the
 * opening words of a reply carry a hint: a move or a reaction goes out as soon as it can, a hesitation
 * waits a little and a reluctant concession a little longer. The engine never makes a reply faster than
 * the voice makes it; it can only hold one back, and it never holds back a move, or anything while a
 * move is open on the board (a bid held back could miss the close).
 *
 * Which voices carry it: the chain voice (a writer, then a voice) knows its first sentence before its
 * first sound, so its start carries the hint. Gemini Live and Grok speak first and write their words
 * down after, so their start carries none and is never held for this.
 */

export type Opening = 'quick' | 'hesitant' | 'reluctant';

/** How long each kind of opening is held, at most, before it is heard. */
export const OPENING_PAUSE_MS: Record<Opening, number> = { quick: 0, hesitant: 600, reluctant: 1000 };
/** A reply is never held past this much quiet since the creator last spoke: past it, a pause is a dropout. */
export const MAX_QUIET_BEFORE_REPLY_MS = 3500;

const NUMBER = /\$?\b\d+\b|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)\b(?! of)/i;
/** The words a move is made with: a bid, a give-up, taking a thing, a rank, a guess. */
const MOVE = /\b(?:i'?ll go|i'?m going|take it|take him|take her|have it|it'?s yours|all yours|you got it|i pass|i'?ll take|mine\b|sold|bid|dead last|first\b|last\b|am i\b|is it\b)/i;
/** Giving them the point, the move or the game: the credit it hates giving, and the owning-up. */
const CONCEDES = /\b(?:good (?:pass|buy|call|pick|move|price|one)|that was (?:smart|right|good|fair|a steal)|that'?s (?:a steal|fair|smart)|i hate (?:that|it|you)|fair enough|you got me|i'?ll give you that|you win|you won|you earned|you'?re right|okay,? you'?re right|deserved)\b/i;
/** Opening on the reluctant word: "...", "Fine.", "Ugh." */
const RELUCTANT_START = /^(?:\.\.\.|…|fine\b|ugh\b|okay\.\.\.|ok\.\.\.)/i;
/** Opening on a hesitation: thinking before it commits. */
const HESITANT_START = /^(?:h+m+|u+h+|u+m+|well\b|i mean\b|i don'?t know\b|i dunno\b|let me think\b|i guess\b|eh\b|hold on\b)/i;

/** What kind of opening the first sentence of a reply is. A move, a number or anything else is quick. */
export function openingOf(sentence: string): Opening {
  const text = sentence.trim().replace(/[‘’]/g, "'");
  if (!text || NUMBER.test(text) || MOVE.test(text)) return 'quick';
  if (RELUCTANT_START.test(text) || CONCEDES.test(text)) return 'reluctant';
  if (HESITANT_START.test(text)) return 'hesitant';
  return 'quick';
}

/** The hint a reply's start carries, in ms: how long its first sentence may be held. 0 for quick. */
export const openingPauseMs = (sentence: string): number => OPENING_PAUSE_MS[openingOf(sentence)];

/** The phases in which a move of its own may be owed or open: nothing is held for timing then. */
const MOVE_PHASES = new Set(['bidding', 'choosing', 'placing', 'guessing', 'asking']);

/**
 * How long the session holds a reply that is about to start, honouring its hint. Nothing when the session
 * does not keep expressive timing, for a move or a move owed, while a move is open on the board, or when
 * the creator has been quiet long enough already (an opening line of its own, or a slow voice).
 */
export function pauseBeforeReply(options: {
  hintMs?: number;
  on: boolean;
  gameMove: boolean;
  phase?: string;
  /** How long the creator's mic has been quiet, in ms; Infinity when they have not spoken. */
  quietMs: number;
}): number {
  const hint = Math.max(0, Math.min(options.hintMs ?? 0, OPENING_PAUSE_MS.reluctant));
  if (!options.on || !hint || options.gameMove || (options.phase && MOVE_PHASES.has(options.phase))) return 0;
  return Math.max(0, Math.min(hint, MAX_QUIET_BEFORE_REPLY_MS - options.quietMs));
}
