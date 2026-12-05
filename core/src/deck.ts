/**
 * Decks: the things a game is played with, and the checks a deck passes before anyone plays it.
 *
 * The shapes match the studio's decks field for field, so a deck file written for the studio is a deck
 * here too. A check never throws: it lists what is wrong, and anything marked 'block' stops a game from
 * being set up with it.
 */

export interface Item {
  id: string;
  name: string;
  /** One line read out with it. */
  blurb?: string;
  /** Other ways its name is said. */
  aliases?: string[];
  /** The number itself, where the item is a number. */
  value?: number;
  /** Its picture, as a path the client knows how to find. Empty when none was good enough. */
  picture?: string;
  /** True things about it. */
  facts?: string[];
}

export interface DeckIssue {
  severity: 'block' | 'warn' | 'info';
  code: string;
  message: string;
  itemIds?: string[];
}

export const blocking = (issues: readonly DeckIssue[]) => issues.filter((issue) => issue.severity === 'block');

/**
 * The version of the deck format these checks read. A deck may say which it was written for with
 * `schema`; one that does not was written for version 1 (every deck before the field existed). A deck
 * of a version these checks do not know is refused, never guessed at: a new version means a new reader
 * beside this one, and the old decks keep theirs.
 */
export const DECK_SCHEMA = 1;

const DECK_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
export const whole = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
/** How names are compared for duplicates: "The Rock" and "the  rock." are the same thing on a board. */
const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * The checks every deck shares: its id and title, its format, its items (each with an id and a name,
 * no two ids alike, no two names alike) and its must-have ids, which have to be items of the deck.
 * `least` is how many items the game needs; `room` is how many are dealt into one game, which the
 * must-haves cannot outnumber.
 */
export function checkCommon(deck: unknown, format: string, least: number, room: number): { deck: Record<string, unknown> | null; issues: DeckIssue[] } {
  const issues: DeckIssue[] = [];
  const block = (code: string, message: string, itemIds?: string[]) => issues.push({ severity: 'block', code, message, ...(itemIds ? { itemIds } : {}) });
  const warn = (code: string, message: string, itemIds?: string[]) => issues.push({ severity: 'warn', code, message, ...(itemIds ? { itemIds } : {}) });
  if (!deck || typeof deck !== 'object' || Array.isArray(deck)) {
    block('not-a-deck', 'A deck is an object with an id, a title and items.');
    return { deck: null, issues };
  }
  const d = deck as Record<string, unknown>;
  if (!text(d.id) || !DECK_ID.test(d.id)) block('id', 'A deck needs an id (lower-case letters, digits and dashes).');
  if (d.schema !== undefined && d.schema !== DECK_SCHEMA) block('schema', `This deck is written for deck format ${String(d.schema)}; these checks read format ${DECK_SCHEMA}.`);
  if (!text(d.title)) block('title', 'A deck needs a title.');
  if (d.format !== format) block('format', `This is not a ${format} deck.`);
  if (!Array.isArray(d.items)) {
    block('items', 'A deck needs a list of items.');
    return { deck: d, issues };
  }
  const items = d.items as unknown[];
  const bad = items.filter((item) => !item || typeof item !== 'object' || !text((item as Item).id) || !text((item as Item).name));
  if (bad.length) block('item', 'Every item needs an id and a name.');
  const good = items.filter((item): item is Item => !bad.includes(item));
  if (items.length < least) block('too-few-items', `This deck needs at least ${least} items; it has ${items.length}.`);
  const seen = new Map<string, number>();
  for (const item of good) seen.set(item.id, (seen.get(item.id) ?? 0) + 1);
  const twice = [...seen].filter(([, n]) => n > 1).map(([id]) => id);
  // Two items with one id cannot be told apart in a move, a replay or a recording.
  if (twice.length) block('duplicate-id', `Two items share the id ${twice.join(', ')}.`, twice);
  const byName = new Map<string, string[]>();
  for (const item of good) byName.set(plain(item.name), [...(byName.get(plain(item.name)) ?? []), item.id]);
  for (const ids of byName.values()) if (ids.length > 1) warn('duplicate-name', `${ids.length} items have the same name.`, ids);
  for (const item of good) {
    if (item.aliases !== undefined && !(Array.isArray(item.aliases) && item.aliases.every((alias) => typeof alias === 'string'))) warn('aliases', `${item.id}'s aliases should be a list of words.`, [item.id]);
    if (item.blurb !== undefined && typeof item.blurb !== 'string') warn('blurb', `${item.id}'s blurb should be text.`, [item.id]);
  }
  if (d.must !== undefined) {
    if (!Array.isArray(d.must) || !d.must.every(text)) block('must', 'must is a list of item ids.');
    else {
      const unknown = (d.must as string[]).filter((id) => !seen.has(id));
      if (unknown.length) block('unknown-must', `must names items the deck does not have: ${unknown.join(', ')}.`, unknown);
      const distinct = new Set(d.must as string[]);
      if (distinct.size > room) block('too-many-must', `must names ${distinct.size} items, and a game only deals ${room}.`);
      if (distinct.size < (d.must as string[]).length) warn('must-twice', 'must names an item more than once.');
    }
  }
  return { deck: d, issues };
}

/**
 * The checks every deck passes whatever its game, for a format whose rules are not in this package yet:
 * its schema, id, title and items. What the format itself needs is its rules' own check.
 */
export function checkDeckShape(deck: unknown): DeckIssue[] {
  const format = deck && typeof deck === 'object' && typeof (deck as { format?: unknown }).format === 'string' ? (deck as { format: string }).format : '';
  const issues = checkCommon(deck, format, 1, Number.POSITIVE_INFINITY).issues;
  return format ? issues : [{ severity: 'block', code: 'format', message: 'A deck says which game it is for.' }, ...issues.filter((issue) => issue.code !== 'format')];
}
