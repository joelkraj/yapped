/**
 * What a game's rules are made of. Each format is a set of pure functions over plain data:
 *
 * - `create` deals the game from its deck, seats and seed, as the log's first event;
 * - `decide` takes the state and one command, and either refuses it with a reason or returns the
 *   events it causes (nothing changes until they are applied);
 * - `evolve` applies one event to the state (replaying a log is evolving through it);
 * - the three views say what the public, one seat, and the privileged authority may see.
 *
 * None of them reads a clock, a random number, a file or the network. The time and any luck a move
 * needs come in through the context, from the session's clock and the game's seed.
 */
import type { DeckIssue } from './deck.js';
import type { Stamped } from './events.js';
import type { Rng } from './rng.js';
import type { ParticipantId, PlayerLimits, Refusal, Seat, SeatId } from './seats.js';

/** Every command names its type, and who made it: a participant, or nobody for the table itself (see `acting`). */
export interface Command {
  type: string;
  by?: ParticipantId;
  /** The seat the table or a host is acting for. A participant always acts for their own. */
  seat?: SeatId;
}

/**
 * An order of play asked for instead of the seed's shuffle: committed before the game by a producer,
 * taken from a recorded game, or dealt by the host's own shuffle (the studio deals with Math.random, as
 * it always has). With 'shuffle' the seed did not choose the order and cannot deal it again: the ids are
 * the record of it.
 */
export interface OrderRequest {
  source: 'curated' | 'replay' | 'shuffle';
  /** Item ids, first played first. Ids the deck does not have are dropped, and items left out are shuffled in after. */
  ids: string[];
  /** When a curated order was committed (ISO). */
  committedAt?: string;
}

/** The order a game was dealt in and where it came from. Written into the log's first event. */
export interface OrderProvenance {
  source: 'seeded' | 'curated' | 'replay' | 'shuffle';
  ids: string[];
  seed: string;
  committedAt?: string;
}

export interface Setup<Deck, Options> {
  deck: Deck;
  seats: Seat[];
  /** Where all of the game's luck comes from. The caller makes one up and keeps it with the recording. */
  seed: string;
  /** Participants who may act for the table: move the game on, put a misheard move right. */
  hosts?: ParticipantId[];
  order?: OrderRequest;
  options?: Options;
}

/** What every game's first event holds, besides its own setup. */
export interface CreatedBase {
  type: 'created';
  format: string;
  seed: string;
  seats: Seat[];
  hosts: ParticipantId[];
  order: OrderProvenance;
}

export type Decision<E> = { ok: true; events: E[] } | Refusal;

export interface Context {
  /** The session clock's time for this command, epoch ms. */
  now: number;
  /** A stream of luck for this command, by label: the same game, at the same point, with the same label, always gets the same numbers. */
  rng(label: string): Rng;
}

/** The types one format plays with. */
export interface GameTypes {
  deck: unknown;
  options: unknown;
  state: { seq: number };
  command: Command;
  event: { type: string };
  public: unknown;
  seat: unknown;
  privileged: unknown;
}

/**
 * The state some events would leave, without keeping them: for a rule that depends on what a move does
 * (a bid nobody can beat sells at once). They are stamped as the session will stamp them.
 */
export function wouldLeave<S extends { seq: number }, E extends { type: string }>(evolve: (state: S, event: Stamped<E>) => S, state: S, events: readonly E[], now: number): S {
  let next = state;
  events.forEach((event, i) => {
    next = evolve(next, { ...event, v: 1, seq: state.seq + 1 + i, at: now });
  });
  return next;
}

export interface Rules<T extends GameTypes> {
  format: string;
  players: PlayerLimits;
  checkDeck(deck: unknown): DeckIssue[];
  /** The first event of the log: the deal. The deck and seats have already passed their checks. */
  create(setup: Setup<T['deck'], T['options']>, rng: Rng): T['event'] & CreatedBase;
  decide(state: T['state'], command: T['command'], context: Context): Decision<T['event']>;
  evolve(state: T['state'] | undefined, event: Stamped<T['event']>): T['state'];
  publicView(state: T['state']): T['public'];
  seatView(state: T['state'], seat: SeatId): T['seat'];
  privilegedView(state: T['state']): T['privileged'];
}
