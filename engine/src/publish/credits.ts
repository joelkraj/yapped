import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Cut, EditDecision } from '@yapped/shared';
import { readProvenance } from '../assets/licensed.js';
import { picturesRoot, validPicture } from '../assets/paths.js';

/**
 * The credit lines a Short owes for the deck pictures it shows.
 *
 * A picture fetched under CC BY or CC BY-SA (assets/licensed.ts) has to be credited wherever it is used:
 * its credit line is kept in its deck's provenance.json. A Short shows deck pictures on its game board
 * (the item in the middle and each player's slots), on its cards (labels) and in its picture pops; only those on screen inside
 * the Short's kept cuts count. CC0 and public-domain pictures, painted ones and name cards owe nothing.
 */

const overlaps = (cuts: Cut[], start: number, end: number) => cuts.some((cut) => start < cut.endSec && end > cut.startSec);
const inside = (cuts: Cut[], at: number) => cuts.some((cut) => at >= cut.startSec && at < cut.endSec);

/** The deck pictures (`<deck>/<item>.jpg`) a Short shows inside its kept cuts, in the order first shown. */
export function picturesShown(edit: Pick<EditDecision, 'cuts' | 'boards' | 'pops' | 'labels'>): string[] {
  const cuts = edit.cuts ?? [];
  const seen: { at: number; picture: string }[] = [];
  for (const frame of edit.boards ?? []) {
    if (!overlaps(cuts, frame.startSec, frame.endSec)) continue;
    const slots = [frame.center, ...Object.values(frame.sides ?? {}).flatMap((side) => side?.slots ?? [])];
    for (const slot of slots) if (slot?.picture) seen.push({ at: frame.startSec, picture: slot.picture });
  }
  // The cards held up in a Who Am I (or any labelled card) carry their item's picture too.
  for (const label of edit.labels ?? []) {
    if (!overlaps(cuts, label.startSec, label.endSec)) continue;
    for (const picture of [label.creatorPicture, label.cohostPicture]) if (picture) seen.push({ at: label.startSec, picture });
  }
  for (const pop of edit.pops ?? []) if (inside(cuts, pop.atSec)) seen.push({ at: pop.atSec, picture: pop.picture });
  seen.sort((a, b) => a.at - b.at);
  return [...new Set(seen.map((s) => s.picture).filter(validPicture))];
}

/** The credit lines owed for these pictures: one per CC BY or BY-SA picture, from its deck's provenance.json. */
export async function creditsFor(pictures: string[], root: string = picturesRoot): Promise<string[]> {
  const byDeck = new Map<string, Promise<Awaited<ReturnType<typeof readProvenance>>>>();
  const lines: string[] = [];
  for (const picture of pictures) {
    const [deck, name] = picture.split('/');
    if (!deck || !name || picture.split('/').length !== 2) continue; // a name card (`_fallback`) owes nothing
    if (!byDeck.has(deck)) byDeck.set(deck, readProvenance(deck, root));
    const record = (await byDeck.get(deck)!)[name];
    if (!record || (record.licenceId !== 'cc-by' && record.licenceId !== 'cc-by-sa')) continue;
    if (record.attribution && !lines.includes(record.attribution)) lines.push(record.attribution);
  }
  return lines;
}

/** The credit lines a Short in a session folder owes, read from its edit. None when the edit cannot be read. */
export async function shortCredits(sessionDir: string, editId: string, root: string = picturesRoot): Promise<string[]> {
  try {
    const edit = JSON.parse(await fsp.readFile(path.join(sessionDir, 'edits', `${editId}.json`), 'utf8')) as EditDecision;
    return await creditsFor(picturesShown(edit), root);
  } catch {
    return [];
  }
}

/**
 * The credit lines a long video (a full episode or a segment) of a session owes. A long video shows the
 * game's board, cards and pops over its whole run, and has no edit of its own that says which pictures
 * are on screen: so every CC BY / BY-SA picture of the decks the session played (its deck/ folder) is
 * credited. That can credit a picture of an item that was never dealt, which costs nothing; it never
 * leaves one shown out. None when the session's decks cannot be read.
 */
export async function sessionCredits(sessionDir: string, root: string = picturesRoot): Promise<string[]> {
  const files = await fsp.readdir(path.join(sessionDir, 'deck')).catch(() => [] as string[]);
  const pictures: string[] = [];
  for (const file of files.filter((f) => f.endsWith('.json')).sort()) {
    try {
      const deck = JSON.parse(await fsp.readFile(path.join(sessionDir, 'deck', file), 'utf8')) as { id?: unknown; items?: { id?: unknown; picture?: unknown }[] };
      if (typeof deck.id !== 'string') continue;
      for (const item of deck.items ?? []) {
        if (typeof item.picture === 'string' && validPicture(item.picture)) pictures.push(item.picture);
        else if (typeof item.id === 'string') pictures.push(`${deck.id}/${item.id}.jpg`);
      }
    } catch {
      // A deck file that cannot be read owes nothing it can name.
    }
  }
  return creditsFor([...new Set(pictures.filter(validPicture))], root);
}

/** The heading the credits go under in a description. */
export const CREDITS_HEADING = 'Pictures:';

/** A description with the credit lines it does not carry yet added at its end, under one heading. */
export function withCredits(description: string, credits: string[]): string {
  const missing = credits.filter((line) => !description.includes(line));
  if (!missing.length) return description;
  const body = description.trimEnd();
  // Under the heading already there, or under a new one after a blank line.
  if (body.includes(CREDITS_HEADING)) return `${body}\n${missing.join('\n')}`;
  return `${body}${body ? '\n\n' : ''}${CREDITS_HEADING}\n${missing.join('\n')}`;
}

/** The credit lines a description is missing. */
export const missingCredits = (description: string, credits: string[]) => credits.filter((line) => !description.includes(line));

/** How the Publish tab says a description is missing credit lines (followed by the lines). */
export const CREDITS_NOTE = 'The description does not credit a CC BY / BY-SA picture this video shows. Add:';
