import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, DeckSummary } from '@yapped/shared';
import { repoRoot } from '../config.js';
import { UserError } from '../http-util.js';

const decksDir = path.join(repoRoot, 'games', 'decks');
const DECK_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;

function check(deck: Deck, file: string): Deck {
  const whole = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n > 0;
  if (deck.format !== 'blind-auction') throw new UserError(`${file}: unknown game format "${deck.format}".`);
  if (!DECK_ID.test(deck.id ?? '') || !deck.title || !deck.goal) throw new UserError(`${file}: a deck needs an id, a title and a goal.`);
  if (!whole(deck.budget) || !whole(deck.slots)) throw new UserError(`${file}: budget and slots must be whole numbers above zero.`);
  if (!Array.isArray(deck.items) || deck.items.length < deck.slots || !deck.items.every((item) => item?.id && item?.name)) {
    throw new UserError(`${file}: a deck needs at least as many items as slots, each with an id and a name.`);
  }
  return deck;
}

export async function getDeck(id: string): Promise<Deck> {
  if (!DECK_ID.test(id)) throw new UserError('Unknown deck.', 404);
  const file = path.join(decksDir, `${id}.json`);
  try {
    return check(JSON.parse(await fsp.readFile(file, 'utf8')) as Deck, `${id}.json`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new UserError('Unknown deck.', 404);
    throw err;
  }
}

/** Decks as the studio may see them: settings only, never the items. */
export async function listDecks(): Promise<DeckSummary[]> {
  const files = (await fsp.readdir(decksDir).catch(() => [] as string[])).filter((f) => f.endsWith('.json'));
  const decks = await Promise.all(files.map((f) => getDeck(f.slice(0, -5)).catch(() => null)));
  return decks
    .filter((deck): deck is Deck => deck !== null)
    .map(({ items, ...summary }) => ({ ...summary, itemCount: items.length }));
}
