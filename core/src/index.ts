/**
 * @yapped/game-core: the games themselves, with nothing of the studio in them.
 *
 * What is here is what a friends app needs to run a game between people, with or without a bot in a
 * seat: neutral participant and seat ids, deck checks, legal moves with authoritative state, seeded
 * luck and an injected clock, a versioned event log that can be replayed, and views cut to what each
 * viewer may see. A move is the same command whether it was tapped, said or chosen by a model.
 *
 * What is not here, on purpose: the cohost (its memory, feelings and voice), speech, providers, OBS,
 * publishing, prompts, the studio's look and anything that reads the environment. This package imports
 * nothing at all, which a test checks.
 */
export type { Item, DeckIssue } from './deck.js';
export { blocking, checkDeckShape, DECK_SCHEMA } from './deck.js';
export { createRng, type Rng } from './rng.js';
export { dealt, shuffle, withMust } from './deal.js';
export { checkSeats, acting, refuse, type ParticipantId, type SeatId, type Seat, type PlayerLimits, type Viewer, type Refusal, type Acting } from './seats.js';
export { EVENT_VERSION, EventLogError, checkEvent, fromJsonl, toJsonl, type Envelope, type Stamped } from './events.js';
export { wouldLeave, type Command, type Context, type CreatedBase, type Decision, type GameTypes, type OrderProvenance, type OrderRequest, type Rules, type Setup } from './rules.js';
export { replay, resumeGame, startGame, type Clock, type Outcome, type Session, type Started } from './session.js';
export * from './games/blind-ranking.js';
export * from './games/auction.js';
