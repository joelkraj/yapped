/**
 * Dealing a deck: the same three steps the studio's games have always used (an asked-for order first,
 * the rest shuffled, and the deck's must-have items worked in), with the randomness handed in instead of
 * taken from Math.random, so a deal can be made again from its seed.
 */
import type { Rng } from './rng.js';

export function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** The deck shuffled, or in the order asked for: those items first (each once, unknown ids dropped), the rest shuffled after them. */
export function dealt<T extends { id: string }>(items: readonly T[], order: readonly string[] | undefined, rng: Rng): T[] {
  const first = (order ?? [])
    .filter((id, at, all) => all.indexOf(id) === at)
    .map((id) => items.find((item) => item.id === id))
    .filter((item): item is T => !!item);
  return [...first, ...shuffle(items.filter((item) => !first.includes(item)), rng)];
}

/**
 * The first `count` of a dealt list, with the must-have items among them: one that fell outside takes
 * the place of one that is not a must, at random (or, with `late`, near the end, where the ranks already
 * used make it hurt).
 */
export function withMust<T extends { id: string }>(list: readonly T[], count: number, must: readonly string[], late: boolean, rng: Rng): T[] {
  const head = list.slice(0, count);
  for (const id of must) {
    const item = list.find((entry) => entry.id === id);
    if (!item) continue;
    const at = head.indexOf(item);
    const free = head.map((entry, i) => (must.includes(entry.id) ? -1 : i)).filter((i) => i >= 0 && (!late || i >= count - 2));
    if (at >= 0 && (!late || at >= count - 2)) continue;
    if (!free.length) continue;
    const spot = free[rng.int(free.length)]!;
    if (at >= 0) [head[at], head[spot]] = [head[spot]!, head[at]!];
    else head[spot] = item;
  }
  return head;
}
