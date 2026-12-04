import { createHash, randomBytes } from 'node:crypto';
import type { Deck, OrderProvenance, ProductionPolicy } from '@yapped/shared';
import type { GameOptions } from '../game/game.js';
import { dealCount, hasPicture, showsPictures } from '../game/decks.js';
import { UserError } from '../http-util.js';

/**
 * The order a production reveals a deck in, and where it came from.
 *
 * - seeded: dealt from a recorded seed, so the same seed deals the same game again. The seed also drives
 *   the game's own dice (GameOptions.dice).
 * - curated: an order the producer committed before recording, stamped with when.
 *
 * Either way the whole order is handed to the game (GameOptions.order), every item of the deck in it, so
 * the game has nothing left to shuffle and the record says exactly what was dealt. An ordinary session
 * (no production) deals as it always has.
 */

/** A fresh seed for a deal nobody has seen. */
export const newSeed = () => randomBytes(6).toString('hex');

/** Numbers 0 <= x < 1, the same run every time for the same seed (mulberry32 over a hash of it). */
export function diceFrom(seed: string): () => number {
  let state = createHash('sha256').update(seed).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * What a deck's order is an order of: its items, except in a top ten, whose game asks for its lists by
 * the id of each list's first entry (game/top-ten.ts).
 */
export function orderUnits(deck: Deck): { id: string; name: string }[] {
  if (deck.format === 'top-ten') {
    const size = deck.size ?? 10;
    return deck.lists.map((title, i) => ({ id: deck.items[i * size]?.id ?? '', name: title })).filter((unit) => unit.id);
  }
  return deck.items.map((item) => ({ id: item.id, name: item.name }));
}

/** How many units of the order one game plays: two lists of a top ten, otherwise the items dealt. */
const unitsPlayed = (deck: Deck) => (deck.format === 'top-ten' ? 2 : dealCount(deck));

/** The items an order deals, for the deck checks: the dealt prefix, or every entry of the lists played. */
export function dealtItems(deck: Deck, ids: string[]): string[] {
  if (deck.format !== 'top-ten') return ids.slice(0, dealCount(deck));
  const size = deck.size ?? 10;
  return ids.slice(0, 2).flatMap((first) => {
    const at = deck.items.findIndex((item) => item.id === first);
    return at < 0 ? [] : deck.items.slice(at, at + size).map((item) => item.id);
  });
}

function shuffle<T>(items: T[], dice: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(dice() * (i + 1)));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * A whole order dealt with these dice: items that have a picture first where the format shows pictures
 * (an empty card on a reveal is a weaker shot), and the deck's must-haves always among those played. In
 * a ranking a must-have goes near the end, as the game itself deals one, where the ranks already used
 * make it hurt (game/blind-ranking.ts).
 */
export function dealOrder(deck: Deck, dice: () => number, pictureExists?: (rel: string) => boolean): string[] {
  const units = orderUnits(deck);
  let order = shuffle(units, dice);
  if (showsPictures(deck)) {
    const pictured = new Set(deck.items.filter((item) => hasPicture(item, pictureExists)).map((item) => item.id));
    order = [...order.filter((unit) => pictured.has(unit.id)), ...order.filter((unit) => !pictured.has(unit.id))];
  }
  const ids = order.map((unit) => unit.id);
  const count = unitsPlayed(deck);
  const must = deck.format === 'blind-auction' || deck.format === 'blind-ranking' ? (deck.must ?? []).filter((id) => ids.includes(id)) : [];
  const late = deck.format === 'blind-ranking';
  for (const id of must.slice(0, count)) {
    const at = ids.indexOf(id);
    const free = ids.slice(0, count).map((other, i) => (must.includes(other) ? -1 : i)).filter((i) => i >= 0 && (!late || i >= count - 2));
    if ((at < count && (!late || at >= count - 2)) || !free.length) continue;
    const spot = free[Math.min(free.length - 1, Math.floor(dice() * free.length))]!;
    [ids[at], ids[spot]] = [ids[spot]!, ids[at]!];
  }
  return ids;
}

/** A seeded order: the deal is drawn from the seed and recorded with it. */
export function seededOrder(deck: Deck, seed: string, pictureExists?: (rel: string) => boolean): OrderProvenance {
  return { source: 'seeded', seed, ids: dealOrder(deck, diceFrom(`${seed}:deal`), pictureExists) };
}

/**
 * An order a producer asked for, made whole: every id known and used once, at least a game's worth of
 * them, and the rest of the deck after them in its own order, so the game deals exactly this.
 */
export function wholeOrder(deck: Deck, asked: unknown): string[] {
  const units = orderUnits(deck).map((unit) => unit.id);
  if (!Array.isArray(asked) || !asked.every((id) => typeof id === 'string')) throw new UserError('An order is a list of item ids.');
  const unknown = asked.filter((id) => !units.includes(id));
  if (unknown.length) throw new UserError(`The order names ${unknown.length === 1 ? 'an item' : `${unknown.length} items`} this deck does not have.`);
  if (new Set(asked).size !== asked.length) throw new UserError('The order names an item twice.');
  const count = unitsPlayed(deck);
  if (asked.length < count) throw new UserError(`A game of this deck deals ${count}; the order names only ${asked.length}.`);
  return [...asked, ...units.filter((id) => !asked.includes(id))];
}

/** A curated order committed now: from here it is fixed, and the recording can show it was set before it began. */
export function commitOrder(policy: ProductionPolicy, deck: Deck, ids: unknown, now = Date.now()): OrderProvenance {
  if (policy.reveal !== 'curated') throw new UserError(`This production deals its order ${policy.reveal === 'seeded' ? 'from a seed' : 'during the round'}: there is no order to commit.`);
  return { source: 'curated', ids: wholeOrder(deck, ids), committedAt: new Date(now).toISOString() };
}

/**
 * What a production adds to the game's options: the order to deal, the dice a seeded order drives, and
 * the production itself. Nothing for an order with no ids (a seeded deal not yet drawn).
 */
export function orderOptions(policy: ProductionPolicy, order: OrderProvenance): Pick<GameOptions, 'production' | 'order' | 'dice'> {
  return {
    production: { policy, order },
    ...(order.ids.length ? { order: order.ids } : {}),
    ...(order.source === 'seeded' && order.seed ? { dice: diceFrom(order.seed) } : {}),
  };
}
