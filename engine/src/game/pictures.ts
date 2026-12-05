import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, GameItem } from '@yapped/shared';
import os from 'node:os';
import { ffmpeg, probe } from '../ffmpeg.js';
import { geminiKey } from '../live/gemini-live.js';
import { isFallbackPicture, pictureFile } from '../assets/paths.js';
import { DOWNLOAD_OFF_NOTE, findLicensedPicture, pictureDownloadMode } from '../assets/licensed.js';
import { budgetBlock, checkModels, noteGeminiCall } from '../budget/budget.js';
import { decksDir } from './decks.js';

/**
 * A picture for every item in a deck, the way the big game channels do it: say "Iron Man" and Iron Man
 * is on screen a fifth of a second later.
 *
 * Pictures are downloaded only when Joel has switched it on (YAPPED_PICTURE_DOWNLOAD=licensed), and only
 * openly licensed ones, from Wikimedia Commons and Openverse through their APIs, with each picture's
 * source, author, licence and credit line kept beside it (assets/licensed.ts). A vision model then picks
 * the one a viewer would recognise at a glance, or none. The pick is cropped to a square card on white and
 * saved beside the deck, so a game never waits on the web. Switched off (the default), nothing is
 * downloaded and every item without a picture gets a name card made on this computer.
 */

export const picturesDir = path.join(decksDir, 'pictures');
const VISION_MODEL = 'gemini-3.8-flash';
const SIZE = 512;

/** Formats whose items are things that can be pictured. Guess the Number's are numbers. */
// (Nor a top ten: forty names that are only ever read, never dealt as cards.)
const pictured = (deck: Deck) => deck.format !== 'guess-number' && deck.format !== 'top-ten';

/**
 * The file a picture is stored in, from its path relative to the pictures folder: `<deck>/<item>.jpg`, or
 * `<deck>/_fallback/<item>.jpg` for a fallback name card (assets/paths.ts). Null for anything else.
 */
export function picturePath(rel: string): string | null {
  return pictureFile(rel, picturesDir);
}

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

/**
 * The vision check could not be made: no answer from the model (the model budget is spent, the call failed
 * or timed out). Not the same as "none of these": the item is left unsearched, so a later run tries it again.
 */
export class PictureUnchecked extends Error {}

/** One call to the vision model. Counted under the model budget, and not made once that is spent (budget/budget.ts). */
async function gemini(parts: Part[], maxTokens = 60, json = false): Promise<string | null> {
  const key = geminiKey();
  if (!key) return null;
  try {
    checkModels();
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${VISION_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { maxOutputTokens: maxTokens, temperature: 0, ...(json ? { responseMimeType: 'application/json' } : { thinkingConfig: { thinkingBudget: 0 } }) } }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    noteGeminiCall(body, 'picture check');
    return body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? null;
  } catch {
    return null;
  }
}

let cardCount = 0;

/**
 * A square 512-pixel card on white. A tall or square picture is cropped, keeping the top where a face is;
 * a wide one (a logo, a box) is fitted whole, so its ends are not cut off.
 */
async function toCard(data: Buffer): Promise<Buffer> {
  const base = path.join(os.tmpdir(), `yapped-card-${process.pid}-${++cardCount}`);
  await fsp.writeFile(`${base}.src`, data);
  try {
    const crop = "crop='min(iw,ih)':'min(iw,ih)':'(iw-min(iw,ih))/2':'(ih-min(iw,ih))*0.12',scale=" + `${SIZE}:${SIZE}`;
    const fit = `scale=${SIZE - 40}:${SIZE - 40}:force_original_aspect_ratio=decrease`;
    const shape = (await probe(`${base}.src`)).streams.find((s) => s.codec_type === 'video');
    const wide = !!shape?.width && !!shape.height && shape.width > shape.height * 1.25;
    const filter = wide
      ? `color=white:s=${SIZE}x${SIZE}[bg];[0:v]format=rgba,${fit}[p];[bg][p]overlay=(W-w)/2:(H-h)/2:shortest=1`
      : `color=white:s=${SIZE}x${SIZE}[bg];[0:v]format=rgba,${crop}[p];[bg][p]overlay=shortest=1`;
    await ffmpeg(['-y', '-i', `${base}.src`, '-filter_complex', filter, '-frames:v', '1', '-q:v', '3', `${base}.jpg`]);
    return await fsp.readFile(`${base}.jpg`);
  } finally {
    await fsp.rm(`${base}.src`, { force: true });
    await fsp.rm(`${base}.jpg`, { force: true });
  }
}

/** What an item is, for the model that picks its picture. */
function describe(item: GameItem, deck: Deck): string {
  const kind = 'noun' in deck ? deck.noun : 'topic' in deck ? deck.topic : deck.title;
  return `"${item.name}" (${kind}${item.blurb ? `: ${item.blurb}` : ''})`;
}

/**
 * Ask the vision model which card a viewer would recognise: its index, or -1 for none. Throws
 * PictureUnchecked when the model gave no answer at all, so nothing is recorded as checked.
 */
export async function pickCard(cards: Buffer[], item: GameItem, deck: Deck): Promise<number> {
  const parts: Part[] = [
    {
      text: [
        `These are ${cards.length} candidate picture cards for ${describe(item, deck)}, numbered from 0 in the order given.`,
        'The card will pop up on screen in a YouTube Short the moment the name is said, so a viewer must recognise it in half a second.',
        'Pick the one where this thing is most instantly recognisable: it is clearly the subject and fills a good part of the card.',
        'Reject a card that shows something else (a different thing or person, a version most people would not recognise), is mostly blank, is a crowd where the subject is small, or is blurry or tiny. Answer -1 when every candidate is wrong.',
        'Reply with JSON: {"pick": number, "why": "a few words"}',
      ].join('\n'),
    },
    ...cards.map((card) => ({ inlineData: { mimeType: 'image/jpeg', data: card.toString('base64') } })),
  ];
  const said = await gemini(parts, 2000, true);
  if (said === null) throw new PictureUnchecked('the vision check got no answer');
  let pick = -1;
  try {
    pick = Number((JSON.parse(said ?? '{}') as { pick?: unknown }).pick);
  } catch {
    pick = Number.parseInt(said ?? '', 10);
  }
  return Number.isInteger(pick) ? pick : -1;
}

/**
 * Find, check and save an openly licensed picture for one item, with its provenance (assets/licensed.ts).
 * Returns its path under the pictures folder, or null when downloads are off, there is no vision model to
 * check with, or nothing allowed is good enough: a name card is better than the wrong face. Throws
 * (PictureUnchecked, or a failed search) when the item could not be checked: try it again later.
 */
export async function findPicture(item: GameItem, deck: Deck): Promise<string | null> {
  if (pictureDownloadMode() !== 'licensed' || !geminiKey()) return null;
  const found = await findLicensedPicture(item, deck, { get: (url, init) => fetch(url, init), toCard, pick: pickCard, root: picturesDir });
  return found?.rel ?? null;
}

/**
 * Take back the fallback name cards a loaded deck shows (getDeck fills them in), so they are never saved
 * into the deck file. Each carded item gets back what its deck file says: no picture field (never
 * searched, so it is searched now) or "" (searched, nothing good). `saved` is the deck file's items, or
 * null when there is no file yet, in which case the item counts as never searched.
 */
export function forgetCards(deck: Deck, saved: { id: string; picture?: string }[] | null): void {
  const was = new Map((saved ?? []).map((item) => [item.id, item]));
  for (const item of deck.items) {
    if (!isFallbackPicture(item.picture)) continue;
    const before = was.get(item.id)?.picture;
    if (before === undefined || isFallbackPicture(before)) delete item.picture;
    else item.picture = before;
  }
}

/** The items the deck file lists, or null when there is no file or it cannot be read. */
async function savedItems(id: string): Promise<{ id: string; picture?: string }[] | null> {
  try {
    const items = (JSON.parse(await fsp.readFile(path.join(decksDir, `${id}.json`), 'utf8')) as { items?: unknown }).items;
    return Array.isArray(items) ? (items as { id: string; picture?: string }[]) : null;
  } catch {
    return null;
  }
}

type CardMaker = (deck: Deck) => Promise<unknown>;
type Finder = (item: GameItem, deck: Deck) => Promise<string | null>;
const makeCards: CardMaker = (deck) => import('../assets/resolve.js').then(({ makeFallbackCards }) => makeFallbackCards(deck));

/**
 * Give every item in the deck a picture it does not have yet, and save the deck. Items already tried and
 * left without one are not tried again unless `retry` is set. Every item still without a picture then
 * gets a name card made on this computer, also when there is no Gemini key to search with. An item that
 * could not be checked (the model budget ran out partway, a vision call or a search failed) is left
 * unsearched, never marked "tried, nothing good", so the next run tries it again. `cards`, `find` and
 * `decks` (the folder the deck file is saved in) are for tests. Returns how many have real pictures now.
 */
export async function addPictures(
  deck: Deck,
  opts: { retry?: boolean; redo?: boolean; log?: (line: string) => void; cards?: CardMaker; find?: Finder; decks?: string } = {},
): Promise<number> {
  if (opts.redo) for (const item of deck.items) delete item.picture;
  // A fallback name card a loaded deck shows is not a picture that was found: never save it, and search
  // for a real one exactly as the deck file says to.
  if (deck.items.some((item) => isFallbackPicture(item.picture))) forgetCards(deck, await savedItems(deck.id));
  if (!pictured(deck)) return 0;
  const real = () => deck.items.filter((item) => item.picture && fs.existsSync(picturePath(item.picture) ?? '')).length;
  const cards = async () => {
    await (opts.cards ?? makeCards)(deck).catch((err: Error) => opts.log?.(`  name cards not made: ${err.message.split('\n')[0]}`));
  };
  // Nothing is downloaded unless Joel switched licensed downloads on (assets/licensed.ts).
  if (pictureDownloadMode() !== 'licensed') {
    opts.log?.(`${deck.id}: ${DOWNLOAD_OFF_NOTE}`);
    await cards();
    return real();
  }
  if (!geminiKey()) {
    opts.log?.('No GEMINI_API_KEY or GOOGLE_API_KEY, so pictures cannot be checked. Skipped; name cards made instead.');
    await cards();
    return real();
  }
  // A spent model budget would turn every item down unchecked and mark it tried: wait for the budget instead.
  const spent = budgetBlock('models');
  if (spent) {
    opts.log?.(`${deck.id}: pictures not searched. ${spent}`);
    await cards();
    return real();
  }
  const todo = deck.items.filter((item) => (opts.retry ? !item.picture : item.picture === undefined) || (item.picture && !fs.existsSync(picturePath(item.picture) ?? '')));
  if (!todo.length) {
    await cards();
    return real();
  }
  opts.log?.(`${deck.id}: looking for openly licensed pictures on Wikimedia Commons and Openverse`);

  const find = opts.find ?? findPicture;
  let next = 0;
  let stopped: string | null = null;
  let unchecked = 0;
  const worker = async () => {
    while (next < todo.length && !stopped) {
      // The budget can run out partway through a deck: stop there and leave the rest for a later run.
      const spentNow = budgetBlock('models');
      if (spentNow) {
        stopped = spentNow;
        break;
      }
      const item = todo[next++]!;
      try {
        // An empty string records "tried, nothing good", so a deck is not searched again on every start.
        item.picture = (await find(item, deck)) ?? '';
        opts.log?.(`  ${item.picture ? 'found' : 'none '} ${item.name}`);
      } catch (err) {
        // Not checked, so not "tried": the item is searched again next run.
        delete item.picture;
        unchecked += 1;
        opts.log?.(`  later ${item.name}: ${err instanceof Error ? (err.message.split('\n')[0] ?? '') : String(err)}`);
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (stopped) opts.log?.(`${deck.id}: stopped before the end; the rest are searched next time. ${stopped}`);
  if (unchecked) opts.log?.(`${deck.id}: ${unchecked} item${unchecked === 1 ? '' : 's'} could not be checked and will be tried again next time.`);
  await fsp.writeFile(path.join(opts.decks ?? decksDir, `${deck.id}.json`), `${JSON.stringify(deck, null, 2)}\n`);
  // A name card, made on this computer, for every item the search left without a picture.
  await cards();
  return deck.items.filter((item) => item.picture).length;
}
