import type { Deck, GameAction, GameState } from '@yapped/shared';
import type { CohostTool } from '../live/grok-voice.js';
import { createBlindAuction } from './blind-auction.js';

/**
 * What the producer can do on the set while it runs a game. The game never
 * touches the voice service or the studio directly, so the same game runs
 * unchanged whatever the cohost is built on.
 */
export interface Set {
  /** Put a producer line on screen for the creator and viewers. */
  announce(text: string): void;
  /** Tell the cohost something privately. With `respond`, cue it to speak. */
  cue(text: string, respond?: boolean): void;
  /** Send the current board to the studio. */
  publish(): void;
  /** How long nobody has been talking, in ms. 0 while anyone is. */
  quietFor(): number;
  /** The creator's pace setting as a multiplier on every wait: 1 is normal, above 1 is slower. */
  pace(): number;
  /**
   * Take a second look at a line that mentions an amount but is not plainly a
   * bid. Resolves to the amount if the creator really is bidding, else null.
   */
  judgeBid(line: string, situation: string): Promise<number | null>;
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
  start(): void;
  /** The creator said something (in a line they began at `startedAt`); it may contain a move. */
  onCreatorSaid(text: string, startedAt: number): void;
  /** The cohost made a move. The return value is what it is told happened. */
  onCohostMove(name: string, args: Record<string, unknown>): unknown;
  /** The creator took the controls by hand. */
  onAction(action: GameAction): void;
  /** Called a few times a second so the producer can keep the pace. */
  tick(): void;
  state(): GameState;
}

export function createGame(deck: Deck, set: Set, cohostName: string): Game {
  switch (deck.format) {
    case 'blind-auction':
      return createBlindAuction(deck, set, cohostName);
  }
}
