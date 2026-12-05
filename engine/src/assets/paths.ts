import path from 'node:path';
import { repoRoot } from '../config.js';

/**
 * Where deck pictures live, and the one rule for which paths are ours.
 *
 * A picture is named relative to games/decks/pictures:
 *   `<deck>/<item>.jpg`            a real picture (found on the web, painted, or put there by hand);
 *   `<deck>/_fallback/<item>.jpg`  a name card made on this computer when no real picture exists.
 * The `_fallback` folder is how a fallback card is recognised everywhere, with no extra field on the item:
 * the deck checks warn about it, and the picture search (game/pictures.ts) still looks for a real one.
 */

export const picturesRoot = path.join(repoRoot, 'games', 'decks', 'pictures');
export const FALLBACK_DIR = '_fallback';

const PART = /^[a-z0-9][a-z0-9-]{0,60}$/;
const FILE = /^[a-z0-9][a-z0-9-]{0,60}\.jpg$/;

/** Whether a picture path is one of the two shapes above (never `..`, never another extension). */
export function validPicture(rel: string): boolean {
  const parts = rel.split('/');
  if (parts.length === 2) return PART.test(parts[0]!) && FILE.test(parts[1]!);
  if (parts.length === 3) return PART.test(parts[0]!) && parts[1] === FALLBACK_DIR && FILE.test(parts[2]!);
  return false;
}

/** The file behind a picture path, or null for a path that is not one of ours. */
export function pictureFile(rel: string, root: string = picturesRoot): string | null {
  return validPicture(rel) ? path.join(root, ...rel.split('/')) : null;
}

/** Whether a picture path names a fallback name card rather than a real picture. */
export const isFallbackPicture = (rel: string | undefined): boolean => !!rel && validPicture(rel) && rel.split('/')[1] === FALLBACK_DIR;

/** The path a deck item's fallback card has (whether or not it has been made yet). */
export const fallbackPicture = (deckId: string, itemId: string): string => `${deckId}/${FALLBACK_DIR}/${itemId}.jpg`;
