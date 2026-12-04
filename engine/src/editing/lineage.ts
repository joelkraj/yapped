import type { Span } from './evidence.js';

/**
 * Which candidates are mostly the same exchange.
 *
 * Windows overlap, so the same exchange near a window's edge is found twice; and a long show can give two
 * honest cuts of one argument, a tight one and one with its setup. Joel may want to post both, so neither
 * is thrown away: they are linked, and the review queue says plainly that they are mostly the same
 * exchange. Only two proposals of exactly the same sentences are one candidate (with both windows kept as
 * where it came from).
 */

/** How much of the shorter of two cuts is also in the other, from 0 to 1. */
export function sharedShare(a: Span[], b: Span[]): number {
  const length = (spans: Span[]) => spans.reduce((sum, s) => sum + Math.max(0, s.endSec - s.startSec), 0);
  const shorter = Math.min(length(a), length(b));
  if (shorter <= 0) return 0;
  let shared = 0;
  for (const x of a) for (const y of b) shared += Math.max(0, Math.min(x.endSec, y.endSec) - Math.max(x.startSec, y.startSec));
  return Math.min(1, shared / shorter);
}

/** Above this share of the shorter cut, two candidates are "mostly the same exchange". */
export const SAME_EXCHANGE = 0.6;

export interface Link {
  id: string;
  /** Share of the shorter of the two that both contain, rounded to hundredths. */
  share: number;
}

/** For each candidate, the others that are mostly the same exchange as it. Every link goes both ways. */
export function sameExchanges(items: { id: string; spans: Span[] }[], share = SAME_EXCHANGE): Map<string, Link[]> {
  const links = new Map<string, Link[]>(items.map((item) => [item.id, []]));
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const s = sharedShare(items[i]!.spans, items[j]!.spans);
      if (s < share) continue;
      const rounded = Math.round(s * 100) / 100;
      links.get(items[i]!.id)!.push({ id: items[j]!.id, share: rounded });
      links.get(items[j]!.id)!.push({ id: items[i]!.id, share: rounded });
    }
  }
  return links;
}

/** Everything a candidate shares with a longer piece that contains most of it: a moment inside a segment video. */
export function containedIn(spans: Span[], container: Span[], share = SAME_EXCHANGE): boolean {
  const length = spans.reduce((sum, s) => sum + Math.max(0, s.endSec - s.startSec), 0);
  if (length <= 0) return false;
  let inside = 0;
  for (const x of spans) for (const y of container) inside += Math.max(0, Math.min(x.endSec, y.endSec) - Math.max(x.startSec, y.startSec));
  return inside / length >= share;
}
