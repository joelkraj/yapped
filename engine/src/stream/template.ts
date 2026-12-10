import type { Participation, ProgramScene, SegmentKind, SegmentPlan } from '@yapped/shared';

/**
 * The shape of a planned stream, as data: which parts it has, in which order, and how long each is.
 *
 * Joel asked for a daily stream in a mixed Asmongold and Joe Bartolozzi shape (9 December 2026): an
 * opening chat and catch-up, the news and what is trending, creator and internet drama, a react block of
 * clips and posts, a challenge game with Gremlin, chat time, and a close on a callback. The 150 minute
 * plan below is that shape, with one top story pulled out of the news and a short break before the game.
 *
 * Every part becomes a show segment of a kind the show store already knows (shows.ts KINDS): the talking
 * parts are conversations, the game is a challenge, the break is a break (offstage, holding no live
 * connection) and chat time is a chat. No part asks for the react scene: the show store puts it on
 * whenever an item is on.
 */

/** Which part of the stream a segment is. Also its segment id in the show. */
export type PartKey = 'open' | 'news' | 'story' | 'drama' | 'react' | 'posts' | 'reset' | 'bit' | 'chat' | 'close';

export interface PartShape {
  key: PartKey;
  /** What the part is called on the rundown, the desk and the run sheet. */
  title: string;
  /** The plan type the show store knows it by (items.ts PLAN_TYPES). */
  type: SegmentPlan['type'];
  kind: SegmentKind;
  scene: ProgramScene;
  participation: Participation;
  /** Its length in the 150 minute plan. */
  minutes: number;
  /** Whether it is filled with things to react to. A part that is not is never "nothing found". */
  carries: boolean;
}

/** The plan's own length, in minutes, when nothing else is asked for. */
export const BASE_MINUTES = 150;
/** The shortest and longest stream that is planned. */
export const MIN_MINUTES = 60;
export const MAX_MINUTES = 300;

export const TEMPLATE: readonly PartShape[] = [
  { key: 'open', title: 'Opening chat and catch-up', type: 'open', kind: 'conversation', scene: 'conversation', participation: 'active', minutes: 10, carries: false },
  { key: 'news', title: 'News and trends', type: 'hits', kind: 'conversation', scene: 'conversation', participation: 'active', minutes: 20, carries: true },
  { key: 'story', title: 'Top story', type: 'story', kind: 'conversation', scene: 'conversation', participation: 'active', minutes: 18, carries: true },
  { key: 'drama', title: 'Creator and internet drama', type: 'story', kind: 'conversation', scene: 'conversation', participation: 'active', minutes: 20, carries: true },
  { key: 'react', title: 'React: clips', type: 'react', kind: 'conversation', scene: 'conversation', participation: 'active', minutes: 25, carries: true },
  { key: 'posts', title: 'React: posts', type: 'posts', kind: 'conversation', scene: 'conversation', participation: 'active', minutes: 15, carries: true },
  { key: 'reset', title: 'Break', type: 'reset', kind: 'break', scene: 'break', participation: 'offstage', minutes: 5, carries: false },
  { key: 'bit', title: 'Challenge game with Gremlin', type: 'bit', kind: 'challenge', scene: 'challenge', participation: 'active', minutes: 20, carries: false },
  { key: 'chat', title: 'Chat time', type: 'open', kind: 'chat', scene: 'chat', participation: 'active', minutes: 10, carries: false },
  { key: 'close', title: 'Close on a callback', type: 'close', kind: 'conversation', scene: 'ending', participation: 'active', minutes: 7, carries: false },
];

export const PART_KEYS: readonly PartKey[] = TEMPLATE.map((part) => part.key);
export const isPartKey = (value: unknown): value is PartKey => typeof value === 'string' && (PART_KEYS as readonly string[]).includes(value);
export const shapeOf = (key: PartKey): PartShape => TEMPLATE.find((part) => part.key === key)!;

/** A length asked for, as a whole number of minutes inside the planned range, or the default. */
export function minutesOf(value: unknown, fallback = BASE_MINUTES): number {
  const asked = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(asked)) return fallback;
  return Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, Math.round(asked)));
}

/**
 * The template at another length, 60 to 300 minutes: the same parts in the same order, each the same
 * share of the whole, at least a minute each, and adding up to exactly the length asked for (the
 * minutes lost to rounding go to the parts that lost the most).
 */
export function scaleTo(minutes: number): (PartShape & { minutes: number })[] {
  const total = minutesOf(minutes);
  const exact = TEMPLATE.map((part) => (part.minutes * total) / BASE_MINUTES);
  const whole = exact.map((m) => Math.max(1, Math.floor(m)));
  let left = total - whole.reduce((sum, m) => sum + m, 0);
  const order = exact.map((m, i) => ({ i, rest: m - Math.floor(m) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (let k = 0; left > 0; k++, left--) whole[order[k % order.length]!.i]! += 1;
  // (Only when every part was raised to its one minute can the sum be over: the longest gives it back.)
  while (left < 0) {
    const longest = whole.indexOf(Math.max(...whole));
    whole[longest]! -= 1;
    left++;
  }
  return TEMPLATE.map((part, i) => ({ ...part, minutes: whole[i]! }));
}
