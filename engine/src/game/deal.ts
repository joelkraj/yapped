/**
 * Dealing a deck, for the studio's games: the asked-for order first and the rest shuffled, and the deck's
 * must-have items worked in. The steps are the portable core's (@yapped/game-core), so the studio and a
 * friends app deal alike. Here the luck is a plain `dice` (0 <= x < 1), Math.random unless a game is
 * handed one, and each call draws from it at the same points and as many times as the copies that were
 * in blind-auction.ts and blind-ranking.ts did: a test that fixes Math.random still deals the same game.
 */
import { dealt as dealtWith, shuffle as shuffleWith, withMust as withMustWith, type Rng } from '@yapped/game-core';

export type Dice = () => number;

// (Math.random is looked up when a deal is made, not when this file is loaded: tests swap it in and out.)
const random: Dice = () => Math.random();

/** The core deals from an Rng; the studio's games have only ever had a dice. One draw either way. */
const rngOf = (dice: Dice): Rng => ({ next: dice, int: (below) => Math.floor(dice() * below) });

export function shuffle<T>(items: readonly T[], dice: Dice = random): T[] {
  return shuffleWith(items, rngOf(dice));
}

/** The deck shuffled, or in the order asked for (a replay of a recorded game): those items first, the rest shuffled after them. */
export function dealt<T extends { id: string }>(items: readonly T[], order?: readonly string[], dice: Dice = random): T[] {
  return dealtWith(items, order, rngOf(dice));
}

/**
 * The first `count` of a dealt list, with the deck's must-have items among them: one that fell outside
 * takes the place of one that is not a must, at random (or, with `late`, near the end, where the ranks
 * already used make it hurt).
 */
export function withMust<T extends { id: string }>(list: readonly T[], count: number, must: readonly string[] = [], late = false, dice: Dice = random): T[] {
  return withMustWith(list, count, must, late, rngOf(dice));
}
