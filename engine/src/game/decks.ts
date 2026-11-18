import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, DeckSummary } from '@yapped/shared';
import { repoRoot } from '../config.js';
import { UserError } from '../http-util.js';

export const decksDir = path.join(repoRoot, 'games', 'decks');
const DECK_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** Throws a UserError naming what is wrong with a deck; returns it when nothing is. */
export function check(deck: Deck, file: string): Deck {
  const whole = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n > 0;
  const items = (least: number) => Array.isArray(deck.items) && deck.items.length >= least && deck.items.every((item) => item?.id && item?.name);
  if (!DECK_ID.test(deck.id ?? '') || !deck.title) throw new UserError(`${file}: a deck needs an id (lower-case letters, digits and dashes) and a title.`);
  switch (deck.format) {
    case 'who-am-i':
      if (!deck.noun) throw new UserError(`${file}: a Who Am I deck needs a noun ("Marvel character").`);
      if (deck.rounds !== undefined && !whole(deck.rounds)) throw new UserError(`${file}: rounds must be a whole number above zero.`);
      if (!items(2)) throw new UserError(`${file}: a Who Am I deck needs at least two cards, each with an id and a name.`);
      return deck;
    case 'scale-battle':
    case 'guess-number':
      if (!deck.noun) throw new UserError(`${file}: this deck needs a noun for what the secrets are ("food", "age").`);
      if (deck.rounds !== undefined && !whole(deck.rounds)) throw new UserError(`${file}: rounds must be a whole number above zero.`);
      if (!items(2)) throw new UserError(`${file}: this deck needs at least two secrets, each with an id and a name.`);
      if (deck.format === 'guess-number') {
        if (!deck.items.every((item) => typeof item.value === 'number' && Number.isFinite(item.value))) throw new UserError(`${file}: every secret in a Guess the Number deck needs a value (the number itself).`);
        if (new Set(deck.items.map((item) => item.value)).size !== deck.items.length) throw new UserError(`${file}: two secrets have the same value.`);
      }
      return deck;
    case 'blind-ranking':
      if (!deck.topic) throw new UserError(`${file}: a blind ranking needs a topic ("fast food chains, best to worst").`);
      if (deck.slots !== undefined && (!whole(deck.slots) || deck.slots < 2 || deck.slots > 10)) throw new UserError(`${file}: slots must be a whole number from 2 to 10.`);
      if (!items(deck.slots ?? 5)) throw new UserError(`${file}: a blind ranking needs at least as many items as ranks, each with an id and a name.`);
      return deck;
    case 'top-ten': {
      const size = deck.size ?? 10;
      if (!whole(size) || size < 3 || size > 10) throw new UserError(`${file}: size must be a whole number from 3 to 10.`);
      if (!Array.isArray(deck.lists) || deck.lists.length < 2 || !deck.lists.every((title) => typeof title === 'string' && title.trim())) throw new UserError(`${file}: a top ten deck needs at least two lists, each with what it is a list of.`);
      if (!items(deck.lists.length * size)) throw new UserError(`${file}: a top ten deck needs ${size} entries for each of its lists, in order, each with an id and a name.`);
      return deck;
    }
    case 'blind-auction':
      if (!deck.goal) throw new UserError(`${file}: an auction deck needs a goal.`);
      if (!whole(deck.budget) || !whole(deck.slots)) throw new UserError(`${file}: budget and slots must be whole numbers above zero.`);
      if (deck.style !== undefined && deck.style !== 'lineup' && deck.style !== 'draft') throw new UserError(`${file}: style is "lineup" or "draft".`);
      if (!items(deck.slots)) throw new UserError(`${file}: a deck needs at least as many items as slots, each with an id and a name.`);
      return deck;
    default:
      throw new UserError(`${file}: unknown game format "${(deck as { format?: string }).format}".`);
  }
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

/**
 * A deck as the studio may see it: settings only, never the items. A deck whose category is a secret
 * also loses its title and goal, because the creator is one of the two people it is being kept from.
 */
export function summarise(deck: Deck): DeckSummary {
  const { items, ...summary } = deck;
  const shown = deck.format === 'blind-auction' && deck.secret ? { ...summary, title: `Mystery draft ${deck.id.split('-').at(-1)}`, goal: '' } : summary;
  return { ...shown, itemCount: items.length } as DeckSummary;
}

export async function listDecks(): Promise<DeckSummary[]> {
  const files = (await fsp.readdir(decksDir).catch(() => [] as string[])).filter((f) => f.endsWith('.json'));
  const decks = await Promise.all(files.map((f) => getDeck(f.slice(0, -5)).catch(() => null)));
  return decks.filter((deck): deck is Deck => deck !== null).map(summarise);
}
