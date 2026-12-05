import type { Deck, GameItem } from '@yapped/shared';

/**
 * Step one of resolving a picture: a picture file already on this computer that is the item, found by
 * name. A picture search can save a file and a later run leave the item pointing at nothing (draft-bunker's
 * hot tub), and another deck may already hold the same thing.
 *
 * Matching is by the whole name, normalised ("A hot tub", "hot-tub", "Hot Tub" are one), against the item's
 * id, name and aliases. In the deck's own folder that is enough. In another deck's folder the name has to
 * be long enough to mean one thing ("Ren" in one deck is not "ren" in another). A file another item of the
 * same deck already shows is never matched again.
 */

export interface PictureFile {
  /** Its picture path, `<deck>/<file>.jpg`. */
  rel: string;
  deckId: string;
}

const ARTICLE = /^(?:a|an|the|your|my)\s+/;

/** A name or a file name as plain words: lower case, no punctuation, no leading article. */
export function plainName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\.jpg$/, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(ARTICLE, '');
}

/** The forms an item answers to, as plain words. */
export const itemForms = (item: GameItem): string[] => [...new Set([item.id, item.name, ...(item.aliases ?? [])].map(plainName).filter(Boolean))];

/** Shorter than this, a name found in another deck's folder is too likely to be something else. */
const CROSS_DECK_MIN = 6;

export interface FileMatch {
  rel: string;
  /** Whether the file is in the item's own deck folder. */
  own: boolean;
  /** Which of the item's forms matched. */
  form: string;
}

/**
 * The picture file for an item, or null. `rejected` names files a person has looked at and turned down
 * (games/decks/pictures/rejected.json): they are never matched.
 */
export function matchFile(item: GameItem, deck: Deck, files: PictureFile[], rejected: ReadonlySet<string> = new Set()): FileMatch | null {
  const forms = itemForms(item);
  const taken = new Set(deck.items.filter((other) => other !== item && other.picture).map((other) => other.picture));
  const usable = files.filter((file) => !rejected.has(file.rel) && !taken.has(file.rel));
  const named = (file: PictureFile) => plainName(file.rel.split('/').at(-1)!);
  for (const form of forms) {
    const own = usable.find((file) => file.deckId === deck.id && named(file) === form);
    if (own) return { rel: own.rel, own: true, form };
  }
  for (const form of forms.filter((f) => f.replace(/ /g, '').length >= CROSS_DECK_MIN)) {
    const elsewhere = usable.filter((file) => file.deckId !== deck.id && named(file) === form);
    // (The same thing pictured in two other decks is still one thing: take the first, in name order.)
    if (elsewhere.length) return { rel: elsewhere.sort((a, b) => a.rel.localeCompare(b.rel))[0]!.rel, own: false, form };
  }
  return null;
}
