import type { Want } from '../cohost/character.js';
import type { Deck, GameAction, GameState, OrderProvenance, Player, ProductionPolicy } from '@yapped/shared';
import type { CohostTool } from '../live/grok-voice.js';
import { createBlindAuction } from './blind-auction.js';
import { createBlindRanking } from './blind-ranking.js';
import { createDuel } from './secret-duel.js';
import { createWhoAmI } from './who-am-i.js';
import { createWhoAmITurns } from './who-am-i-turns.js';
import { createTopTen } from './top-ten.js';

/** When a cue that asks the cohost for a line may go (see Set.cue). */
export interface CueWhen {
  /** Asked at the moment the cue finally leaves: a cue that is no longer true is dropped unsent. Called once. */
  stillTrue?: () => boolean;
  /** The line is only a reaction to what the creator just did: not asked for once the cohost has answered them in words of its own. */
  ifSilent?: boolean;
  /**
   * A line the cohost starts by itself (a gap in the game that is its to fill): sent only when the
   * microphone has been quiet 4 s (or this many ms), the ears are not on a line, and on a live voice
   * never while the game waits on the creator's move; dropped when it cannot go.
   */
  unasked?: boolean | number;
  /**
   * The game's revision (Game.revision) when the cue was made. The cue is dropped unsent if the board has
   * moved on since: a cue for one round never becomes valid again because a later round reached the same phase.
   */
  revision?: number;
  /** Epoch ms after which the cue is stale and dropped unsent. */
  expiresAt?: number;
  /** The show segment it was made in: dropped if the show has moved to another segment. */
  segmentId?: string;
}

/**
 * The answer to a question put to a judge (the referee, a quick model): a yes with its value, a plain no,
 * or unknown, which is never the same as no. A timeout, an error or a missing model is unknown.
 */
export type Judgement<T> =
  | { kind: 'yes'; value: T; ms: number; model?: string }
  | { kind: 'no'; ms: number; model?: string }
  | { kind: 'unknown'; why: 'timeout' | 'error' | 'no-model' | 'unparsed'; ms: number; model?: string };

/**
 * How long an unanswered bid waits before it sells, and how long the sale may be held for speech still
 * being written down or a bid still being checked. Defaults are the timings the game has always used.
 */
export interface CloseWindow {
  /** A bid of the cohost's that the creator may be weighing (the old fixed 8 s). */
  afterItsBidMs?: number;
  /** Any other standing bid (the old 5 s). */
  afterMs?: number;
  /** Extra time a sale waits while the creator's words are still being written down or a bid is being checked. */
  listenGraceMs?: number;
  /** The most a sale is ever held past its time, whatever is pending: the game never stalls. */
  maxGraceMs?: number;
  /** Opt-in: sell after a short quiet when nothing is going on, longer while the talk is live (see close-window.ts). Off when left out. */
  adaptive?: { quietMs: number; liveMs: number };
}

/**
 * What the producer can do on the set while it runs a game. The game never
 * touches the voice service or the studio directly, so the same game runs
 * unchanged whatever the cohost is built on.
 */
export interface Set {
  /** Put a producer note on screen for the creator: a correction, or why a bid did not count. Never spoken. */
  announce(text: string): void;
  /**
   * Have the reader say a line out loud, now. It has to be one of the game's `lines`, which are
   * recorded before the game starts. Returns how long it takes to say, in ms (0 if it could only be shown).
   */
  read(text: string): number;
  /** Play a sound effect in the studio. */
  sound(name: 'sale' | 'lock' | 'win' | 'reveal'): void;
  /**
   * Tell the cohost something privately. With `respond`, cue it to speak. `when` narrows a cue that asks
   * for a line. `stillTrue` is asked at the moment the cue finally leaves (it may have waited out the
   * creator's sentence), and a cue that is no longer true is dropped unsent. `ifSilent` marks a line that
   * is only a reaction to what the creator just did: it is not asked for when the cohost has already
   * answered them in words of its own.
   */
  cue(text: string, respond?: boolean, delayMs?: number, when?: CueWhen): void;
  /**
   * On a cohost whose voice can be handed words (`GameOptions.chain`): say exactly this, now, with no
   * writer in between. `then` is put in front of its writer for the line after. False when it cannot
   * (a voice that writes its own words, or one in the middle of a line), and missing on such a set.
   */
  say?(line: string, then?: string): boolean;
  /** How long the creator's microphone has carried no voice, in ms. The microphone knows sooner than the ears or the voice service. */
  micQuietFor?(): number;
  /** The creator's voiced time at the microphone, in ms, since the cohost last started a reply: talk it has not answered yet. */
  creatorVoicedSinceItsLine?(): number;
  /** Whether the producer's ears are in the middle of a line of the creator's: a voice heard and not yet written down. */
  earsBusy?(): boolean;
  /** Whether the producer has ears at all: without them (switched off, or no transcriber here) earsBusy is always false, and says nothing. */
  earsOn?(): boolean;
  /**
   * Whether the reader or the cohost can still be heard: a line being made, held behind the reader, or
   * still playing (its sound arrives faster than it plays). What quietFor folds in besides the creator's microphone.
   */
  voicesSounding?(): boolean;
  /** Give the cohost context for an ongoing conversation without asking it to take a turn. */
  inform?(text: string): void;
  /**
   * Something for the cohost to have in front of it while it answers what was just said to it, and
   * worth nothing once it has answered: how to take an argument, say. Missing on a set that has no
   * such thing, where it is an ordinary private note. With a name it is the game's to take back
   * instead: it waits until it is delivered, a new one with the same name takes its place, and one
   * with no text only removes it. (There is one bid to answer, not two, and none once it is answered.)
   */
  aside?(text: string, name?: string): void;
  /** Have the cohost cut in right now, over the creator if they are talking. */
  interject(text: string): void;
  /** How long the creator has been talking without a break, in ms. */
  creatorTalkingFor(): number;
  /** Send the current board to the studio. */
  publish(): void;
  /**
   * Keep an entry in the session's log and recording beside the board's snapshots. A game whose rules
   * run in the portable core keeps its rules' versioned events this way, so it can be replayed from the
   * recording (see game-record.ts). Missing on a set that keeps nothing: the game plays the same.
   */
  record?(entry: Record<string, unknown>): void;
  /** The cohost's last few spoken lines, oldest first, so the producer can steer it off repeating itself. */
  recentLines(): string[];
  /** When the cohost last finished saying a line (epoch ms, 0 if it has not spoken), on a set that can tell. */
  spokeAt?(): number;
  /** How long nobody has been talking, in ms. 0 while anyone is. */
  quietFor(): number;
  /** The creator's pace setting as a multiplier on every wait: 1 is normal, above 1 is slower. */
  pace(): number;
  /**
   * Take a second look at a line that mentions an amount but is not plainly a
   * bid. Resolves to the amount if the creator really is bidding, else null.
   */
  judgeBid(line: string, situation: string): Promise<number | null>;
  /** The same check, telling a timeout or failure (unknown) apart from a no. Missing on a set that cannot. */
  judgeBidOutcome?(line: string, situation: string): Promise<Judgement<number>>;
  /**
   * A private thought: one question to a small language model that is not the cohost and shares nothing
   * with it. Resolves to its reply, or null if there is none. Missing on a set with no model.
   */
  think?(system: string, user: string): Promise<string | null>;
  /** The same, asked of the careful model: for a judgement made once a game that the rest of it hangs on. */
  thinkWell?(system: string, user: string): Promise<string | null>;
  /** `think`, telling a timeout or failure (unknown) apart from an answer. Missing on a set that cannot. */
  thinkOutcome?(system: string, user: string): Promise<Judgement<string>>;
}

/**
 * A game the producer conducts. The rules and all arithmetic live here in
 * plain code; the cohost's model only ever reacts and chooses moves.
 */
export interface Game {
  /** Explained to the cohost before the game starts. */
  rules: string;
  /** Moves the cohost makes by calling them, so they are exact. */
  tools: CohostTool[];
  /** Every line the reader may say during the game, so they can be recorded in the reader's voice beforehand. */
  lines: string[];
  start(): void;
  /** The creator said something (in a line they began at `startedAt`); it may contain a move. */
  onCreatorSaid(text: string, startedAt: number): void;
  /**
   * Whether a line of theirs, said now, is a request the game would move on for ("Hurry up.", "Why is
   * the game so slow?"): said to the producer, so the cohost is not asked to answer it. Missing where no
   * producer acts on one, and then only a plain call for the next one is (see asksForNext).
   */
  takesRequest?(text: string): boolean;
  /** A complete spoken turn. Unlike onCreatorSaid, this excludes provisional transcript fragments. */
  onSpokenTurn?(by: Player, text: string, startedAt: number): void;
  /** The cohost made a move. The return value is what it is told happened. */
  onCohostMove(name: string, args: Record<string, unknown>): unknown;
  /** The creator took the controls by hand. */
  onAction(action: GameAction): void;
  /** Called a few times a second so the producer can keep the pace. */
  tick(): void;
  state(): GameState;
  /**
   * The board as it goes into the session log and the recording. Unlike `state`, it may hold what the
   * creator must not see in the studio, because the edit needs it.
   */
  logEntry(): Record<string, unknown>;
  /** What the cohost should remember about this game next time, as short plain phrases. */
  memories(): string[];
  /**
   * A number that goes up every time the board changes (a move, a reveal, a sale, the end). Queued
   * direction made at an older revision is stale. Missing on a game that does not count.
   */
  revision?(): number;
  /** What the cohost decided it wants of the things in this game, and the mood it is left in: kept for the next game. */
  character?(): { wants: Record<string, Want>; mood: { anger: number; glee: number; about: string } };
  /**
   * Take back the cohost's last move, because the line that went with it was never said: a bid is made
   * by saying it. Returns what to tell the cohost about it, or null when the move cannot be taken back
   * (it settled something, or the game has moved on). The move is made again if the cohost says it.
   */
  retract?(): string | null;
  /** The cohost has started to say the line for its last move: the move was heard, and can no longer be taken back. */
  settle?(): void;
  /**
   * The cohost finished a line in which it made no move. If the line plainly is one (it gave the item
   * up out loud), the game takes it as one: the creator heard it, so the board has to follow.
   */
  onCohostSaid?(line: string): void;
  /**
   * The cohost has said this sentence. In a game where it moves by speaking, a sentence that is a move
   * makes it: `moved` holds the word that commits to it (the number), so the board can go up as the
   * voice reaches that word. `refused` says why a move it said out loud did not count. Null for talk.
   */
  onCohostSentence?(sentence: string): { moved: string } | { refused: string } | null;
  /** In a game where the cohost moves by speaking: whether its next line is expected to be a move (it has a bid to answer, or was told to open). Such a line is not cut off by the creator's voice. */
  expectsCohostMove?(): boolean;
  /**
   * The bid the cohost would make over the creator's standing one if it answered with a number and
   * nothing else, or null when it would rather not (the item is not worth that to it, or it cannot pay).
   * For a cohost whose voice can be handed words directly: in the Shorts this is measured against, a
   * contested item is a volley of bare numbers half a second apart, and no writer answers that fast.
   */
  quickRaise?(): { over: number; to: number } | null;
  /**
   * Whether the cohost would give the item up at once to the creator's standing bid, with the two words
   * and nothing else. For a cohost whose voice can be handed words, like `quickRaise`.
   */
  quickGiveUp?(): boolean;
  /**
   * For a cohost whose voice can be handed words: the fixed words to say at once in answer to what the
   * creator just said (its next question, the loud yes to a right guess), or null when its writer should
   * answer. `then` goes in front of the writer for the line after.
   */
  quickLine?(heard: string): { line: string; then?: string } | null;
  /**
   * A sentence the cohost's writer is about to have said contradicts the board (it gives up a thing it
   * holds the bid on, or says as a bid a number that does not beat the standing one). Returns the true
   * state, as a note to write the line again from; null when the sentence is fine.
   */
  vetLine?(sentence: string): string | null;
  /** The true state of play in one clause ("you hold the bid at $6 on the generator"), for when the cohost has lost track or is asked. '' when there is nothing to say. */
  whereItStands?(): string;
  /**
   * Hold the game still for up to `ms`: the creator has brought their own life in, and the game waits.
   * Nothing is read, dealt or cued meanwhile (the backstops that end an item or a card still run), and
   * the hold ends early at four seconds of quiet.
   */
  pause?(ms: number): void;
  /**
   * The quick model has called a line of the creator's a boast about how this game will go, or a
   * finished funny line. Return true for a boast the game will hand back itself when it fails: the
   * session then tells the cohost nothing about it.
   */
  onJudged?(said: string, as: 'boast' | 'punchline', at: number): boolean | void;
}

/** How this session wants a game played. */
export interface GameOptions {
  /** The cohost reads the items out itself, instead of a separate reader's voice. */
  cohostReads?: boolean;
  /**
   * The cohost makes its move first and says its line after, instead of the other way round.
   * Gemini Live answers every move with one more reply, whatever it is told: with the words first,
   * that reply is a second line nobody asked for; with the move first, it is the line.
   */
  moveFirst?: boolean;
  /**
   * The cohost bids by saying the bid, and calls nothing: the producer takes the move from its words.
   * A move made by calling something first costs about half a second before every answer to a bid
   * (the call, its result, and only then the voice).
   */
  spokenMoves?: boolean;
  /**
   * The ids of the items to play, in order, instead of a shuffle. For replaying a recorded session:
   * the creator on the recording is arguing about the items of that game, in that order.
   */
  order?: string[];
  /**
   * Who the cohost is between games (see cohost/character.ts): its character in words, for a writer
   * that decides what it wants; what it decided about things in earlier games; and the mood it left
   * its last game in, if that has not worn off.
   */
  character?: { who: string; wants: Record<string, Want>; mood: { anger: number; glee: number } | null };
  /**
   * How Who Am I is played: a turn at a time (one card, one of them guessing), or together (a card on
   * each head at once, taking a question each). Both are kept, to see which the viewers watch more of.
   */
  whoStyle?: 'turns' | 'together';
  /** The creator's name as the reader says it ("Joel, you got the generator."), or '' when the channel has none set. */
  creatorName?: string;
  /**
   * The cohost is a writer and a voice in a chain, not a voice that hears the room: every word it says
   * passes through the engine first, a note reaches its writer silently with the creator's next
   * sentence, and its voice can be handed fixed words (`Set.say`). A live voice (Gemini Live) can only
   * be told something by being asked for a line.
   */
  chain?: boolean;
  /**
   * The production this game is part of: who may know what, how the order was chosen (with its
   * provenance, which the game logs once), and how it is meant to be performed. Missing for an
   * ordinary session, which plays exactly as before.
   */
  production?: { policy: ProductionPolicy; order?: OrderProvenance };
  /** A source of randomness for dealing (0 <= x < 1). Math.random when left out. */
  dice?: () => number;
  /** The clock, epoch ms. Date.now when left out. */
  now?: () => number;
  /** How bidding closes in an auction (see CloseWindow). The long-standing timings when left out. */
  close?: CloseWindow;
}

export function createGame(deck: Deck, set: Set, cohostName: string, remembered: string[] = [], options: GameOptions = {}): Game {
  switch (deck.format) {
    case 'blind-auction':
      return createBlindAuction(deck, set, cohostName, remembered, options);
    case 'who-am-i':
      // A turn at a time unless the session asks otherwise: one card, one of them guessing, the other
      // only answering, and a tally of how many questions each card took. Together is a card on each
      // head at once, where every line is an answer and a question. Both are kept, chosen for each game
      // in the studio, and which one was played is in the record (`style`).
      return options.whoStyle === 'together' || (!options.whoStyle && process.env.YAPPED_WHO_TOGETHER?.trim() === 'on')
        ? createWhoAmI(deck, set, remembered, options)
        : createWhoAmITurns(deck, set, cohostName, remembered, options);
    case 'scale-battle':
    case 'guess-number':
      return createDuel(deck, set, remembered, options);
    case 'blind-ranking':
      return createBlindRanking(deck, set, remembered, options);
    case 'top-ten':
      return createTopTen(deck, set, cohostName, remembered, options);
  }
}
