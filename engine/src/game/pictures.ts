import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, GameItem } from '@yapped/shared';
import os from 'node:os';
import { ffmpeg, probe } from '../ffmpeg.js';
import { geminiKey } from '../live/gemini-live.js';
import { isFallbackPicture, pictureFile } from '../assets/paths.js';
import { decksDir } from './decks.js';

/**
 * A picture for every item in a deck, the way the big game channels do it: say "Iron Man" and Iron Man
 * is on screen a fifth of a second later.
 *
 * Candidates come from the fan wiki for the deck's subject (official art for characters, which
 * Wikipedia's API hides) and from Wikipedia (foods, places, real people). A vision model then picks the
 * one a viewer would recognise at a glance, or none. The pick is cropped to a square card on white and
 * saved beside the deck, so a game never waits on the web.
 */

export const picturesDir = path.join(decksDir, 'pictures');
const VISION_MODEL = 'gemini-3.8-flash';
const SIZE = 512;
// Wikimedia and Fandom ask automated clients to say what they are, and slow down generic ones.
const AGENT = 'YappedDeckPictures/0.2 (private tool that fetches a few pictures for party-game cards)';
const WIKI = /^[a-z0-9-]{2,60}$/;
/** Requests to the wikis go out one at a time with this gap, so a deck of twenty never trips a rate limit. */
const WIKI_GAP_MS = 250;
let wikiQueue: Promise<unknown> = Promise.resolve();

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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One wiki API call, queued behind the others, tried again after a pause if the wiki says slow down. */
function getJson<T>(url: string): Promise<T | null> {
  const run = async (): Promise<T | null> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      await sleep(WIKI_GAP_MS * (attempt ? 8 * attempt : 1));
      try {
        const res = await fetch(url, { headers: { 'user-agent': AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
        if (res.status === 429 || res.status >= 500) continue;
        if (!res.ok) return null;
        return (await res.json()) as T;
      } catch {
        // A rate-limit page that is not JSON, or a timeout: wait and try again.
      }
    }
    return null;
  };
  const result = wikiQueue.then(run, run);
  wikiQueue = result.catch(() => null);
  return result;
}

interface CommonsPages {
  query?: { pages?: Record<string, { index?: number; imageinfo?: { thumburl?: string; mime?: string }[] }> };
}

/** Free pictures of everyday things from Wikimedia Commons: "a hot tub", "a golden retriever". */
async function commonsPictures(search: string, limit: number): Promise<string[]> {
  const params = new URLSearchParams({ action: 'query', generator: 'search', gsrnamespace: '6', gsrsearch: `${search} filetype:bitmap`, gsrlimit: String(limit), prop: 'imageinfo', iiprop: 'url|mime', iiurlwidth: '600', format: 'json' });
  const found = await getJson<CommonsPages>(`https://commons.wikimedia.org/w/api.php?${params}`);
  return Object.values(found?.query?.pages ?? {})
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map((page) => page.imageinfo?.[0]?.thumburl)
    .filter((src): src is string => !!src);
}

/** "A golden retriever" is searched for as "golden retriever". */
const bare = (name: string) => name.replace(/^(a|an|the|your|my)\s+/i, '');

interface WikiPages {
  query?: { pages?: Record<string, { title?: string; index?: number; thumbnail?: { source?: string } }> };
}

/** Pictures from a MediaWiki site: the exact page if one is named, then the pages a search finds, in rank order. */
async function wikiPictures(api: string, opts: { title?: string; search?: string; limit?: number }): Promise<string[]> {
  const base = { prop: 'pageimages', piprop: 'thumbnail', pithumbsize: '600', format: 'json', redirects: '1' };
  const params = opts.title
    ? new URLSearchParams({ action: 'query', titles: opts.title, ...base })
    : new URLSearchParams({ action: 'query', generator: 'search', gsrsearch: opts.search ?? '', gsrlimit: String(opts.limit ?? 3), ...base });
  const found = await getJson<WikiPages>(`${api}?${params}`);
  return Object.values(found?.query?.pages ?? {})
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map((page) => page.thumbnail?.source)
    .filter((src): src is string => !!src);
}

interface PicturePlan {
  /** The Fandom wiki for the deck's subject, checked to exist. */
  wiki: string | null;
  /** Per item id: the exact page on that wiki and on Wikipedia that shows it best. */
  pages: Record<string, { wiki?: string; wikipedia?: string }>;
}

/**
 * Ask which wiki covers the deck and which page shows each item. Search alone is not enough: "Iron Man"
 * finds the films first, and "Lasagna" finds a singer called Baby Lasagna.
 */
async function plan(deck: Deck, items: GameItem[]): Promise<PicturePlan> {
  const subject = 'noun' in deck ? `${deck.title} (each one is a ${deck.noun})` : 'topic' in deck ? deck.topic : deck.title;
  const reply = await gemini(
    [
      {
        text: [
          `A party game deck: ${subject}. Its items:`,
          ...items.map((item) => `- ${item.id}: ${item.name}${item.blurb ? ` (${item.blurb})` : ''}`),
          'I need a picture of each item that a viewer recognises at a glance. Name where to find one:',
          '- "wiki": the Fandom wiki (subdomain of fandom.com, e.g. "marvelcinematicuniverse", "pokemon", "disney", "nba") with the standard picture of most items, or null for everyday things (foods, objects, places, real people) that Wikipedia covers well.',
          '- For each item, the exact title of its own page on a Fandom wiki (for a character, the character page, not a film or a variant: "Tony Stark", not "Iron Man (film)"), and its exact English Wikipedia article title. Copyrighted art (characters, game covers, logos) is only on Fandom, so give a Fandom page for every brand, game, show or character. If an item belongs on a different Fandom wiki from the deck\'s one (each video game has its own), write it as "subdomain:Page title".',
          'Reply with JSON only: {"wiki": "subdomain" | null, "pages": {"<item id>": {"wiki": "Page title" | "subdomain:Page title" | null, "wikipedia": "Article title" | null}}}',
        ].join('\n'),
      },
    ],
    4000,
    true,
  );
  let raw: { wiki?: unknown; pages?: Record<string, { wiki?: unknown; wikipedia?: unknown }> } = {};
  try {
    raw = JSON.parse((reply ?? '').replace(/^```(?:json)?|```$/gm, '').trim()) as typeof raw;
  } catch {
    // No plan: fall back to searching by name.
  }
  const pages: PicturePlan['pages'] = {};
  for (const [id, page] of Object.entries(raw.pages ?? {})) {
    pages[id] = { wiki: typeof page?.wiki === 'string' ? page.wiki : undefined, wikipedia: typeof page?.wikipedia === 'string' ? page.wikipedia : undefined };
  }
  const wiki = typeof raw.wiki === 'string' ? await checkWiki(raw.wiki) : null;
  return { wiki, pages };
}

const wikisSeen = new Map<string, Promise<string | null>>();

/** A Fandom subdomain, cleaned and checked to exist, or null. */
function checkWiki(given: string): Promise<string | null> {
  const name = given.toLowerCase().replace(/\.fandom\.com.*$/, '').replace(/[^a-z0-9-]/g, '');
  if (!WIKI.test(name)) return Promise.resolve(null);
  let seen = wikisSeen.get(name);
  if (!seen) {
    seen = getJson<{ query?: { general?: { sitename?: string } } }>(`https://${name}.fandom.com/api.php?action=query&meta=siteinfo&format=json`).then((site) => (site?.query?.general ? name : null));
    wikisSeen.set(name, seen);
  }
  return seen;
}

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

async function gemini(parts: Part[], maxTokens = 60, json = false): Promise<string | null> {
  const key = geminiKey();
  if (!key) return null;
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${VISION_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { maxOutputTokens: maxTokens, temperature: 0, ...(json ? { responseMimeType: 'application/json' } : { thinkingConfig: { thinkingBudget: 0 } }) } }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    return body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? null;
  } catch {
    return null;
  }
}

async function download(url: string): Promise<{ data: Buffer; type: string } | null> {
  try {
    const res = await fetch(url, { headers: { 'user-agent': AGENT }, signal: AbortSignal.timeout(15_000) });
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!;
    if (!res.ok || !/^image\/(jpeg|png|webp|gif)$/.test(type)) return null;
    const data = Buffer.from(await res.arrayBuffer());
    return data.length > 2000 && data.length < 8_000_000 ? { data, type } : null;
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
 * Find, check and save a picture for one item. Returns its path under the pictures folder, or null when
 * nothing found is good enough: a text card is better than the wrong face.
 */
export async function findPicture(item: GameItem, deck: Deck, where: { wiki: string | null; wikiPage?: string; wikipedia?: string }): Promise<string | null> {
  const kind = 'noun' in deck ? deck.noun : '';
  // "subdomain:Page" names a wiki of its own for this item; a bare title is on the deck's wiki.
  const own = where.wikiPage?.match(/^([a-z0-9-]{2,60}):(.+)$/);
  const itemWiki = own ? await checkWiki(own[1]!) : where.wiki;
  const page = own ? own[2] : where.wikiPage;
  const fandom = itemWiki ? `https://${itemWiki}.fandom.com/api.php` : null;
  const wikipedia = 'https://en.wikipedia.org/w/api.php';
  const lists = await Promise.all([
    fandom && page ? wikiPictures(fandom, { title: page }) : [],
    where.wikipedia ? wikiPictures(wikipedia, { title: where.wikipedia }) : [],
    fandom ? wikiPictures(fandom, { search: item.name, limit: 3 }) : [],
    wikiPictures(wikipedia, { search: `${bare(item.name)} ${kind}`.trim(), limit: 2 }),
    // Free photos of everyday things, for items no wiki has a page about.
    commonsPictures(bare(item.name), 3),
  ]);
  const urls = lists.flat();
  const unique = [...new Set(urls)].slice(0, 8);
  const downloaded = (await Promise.all(unique.map(download))).filter((img): img is { data: Buffer; type: string } => img !== null);
  // The picker judges each picture as it will be shown, already made into a card, so a logo that came
  // out blank or a wide one that lost its ends is turned down like any other bad picture.
  const cards = (await Promise.all(downloaded.map((img) => toCard(img.data).catch(() => null)))).filter((card): card is Buffer => card !== null);
  if (!cards.length) return null;

  const parts: Part[] = [
    {
      text: [
        `These are ${cards.length} candidate picture cards for ${describe(item, deck)}, numbered from 0 in the order given.`,
        'The card will pop up on screen in a YouTube Short the moment the name is said, so a viewer must recognise it in half a second.',
        'Pick the one where this thing is most instantly recognisable: it is clearly the subject and fills a good part of the card. Official art, film stills, posters, box art and logos are all fine (a character shown with their face visible is fine; for a brand or a game, its logo or cover is often the most recognisable).',
        'Reject a card that shows something else (a different character, a version most people would not recognise, an obscure comic look when a famous film or cartoon look exists), is mostly blank, has its name or logo cut off at the edges, is a crowd where the subject is small, or is blurry or tiny. Prefer a card over none: answer -1 only when every candidate is wrong.',
        'Reply with JSON: {"pick": number, "why": "a few words"}',
      ].join('\n'),
    },
    ...cards.map((card) => ({ inlineData: { mimeType: 'image/jpeg', data: card.toString('base64') } })),
  ];
  const said = await gemini(parts, 2000, true);
  let pick = -1;
  try {
    pick = Number((JSON.parse(said ?? '{}') as { pick?: unknown }).pick);
  } catch {
    pick = Number.parseInt(said ?? '', 10);
  }
  const chosen = Number.isInteger(pick) && pick >= 0 ? cards[pick] : undefined;
  if (!chosen) return null;

  const rel = `${deck.id}/${item.id}.jpg`;
  const out = picturePath(rel);
  if (!out) return null;
  await fsp.mkdir(path.dirname(out), { recursive: true });
  await fsp.writeFile(out, chosen);
  return rel;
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
const makeCards: CardMaker = (deck) => import('../assets/resolve.js').then(({ makeFallbackCards }) => makeFallbackCards(deck));

/**
 * Give every item in the deck a picture it does not have yet, and save the deck. Items already tried and
 * left without one are not tried again unless `retry` is set. Every item still without a picture then
 * gets a name card made on this computer, also when there is no Gemini key to search with (`cards` is
 * for tests). Returns how many have real pictures now.
 */
export async function addPictures(deck: Deck, opts: { retry?: boolean; redo?: boolean; log?: (line: string) => void; cards?: CardMaker } = {}): Promise<number> {
  if (opts.redo) for (const item of deck.items) delete item.picture;
  // A fallback name card a loaded deck shows is not a picture that was found: never save it, and search
  // for a real one exactly as the deck file says to.
  if (deck.items.some((item) => isFallbackPicture(item.picture))) forgetCards(deck, await savedItems(deck.id));
  if (!pictured(deck)) return 0;
  const real = () => deck.items.filter((item) => item.picture && fs.existsSync(picturePath(item.picture) ?? '')).length;
  const cards = async () => {
    await (opts.cards ?? makeCards)(deck).catch((err: Error) => opts.log?.(`  name cards not made: ${err.message.split('\n')[0]}`));
  };
  if (!geminiKey()) {
    opts.log?.('No GEMINI_API_KEY or GOOGLE_API_KEY, so pictures cannot be checked. Skipped; name cards made instead.');
    await cards();
    return real();
  }
  const todo = deck.items.filter((item) => (opts.retry ? !item.picture : item.picture === undefined) || (item.picture && !fs.existsSync(picturePath(item.picture) ?? '')));
  if (!todo.length) {
    await cards();
    return real();
  }
  const where = await plan(deck, todo);
  // The wiki is remembered with the deck, so a later run that gets a vaguer answer does not lose it.
  const kept = deck as Deck & { pictureWiki?: string | null };
  if (!where.wiki && kept.pictureWiki) where.wiki = await checkWiki(kept.pictureWiki);
  kept.pictureWiki = where.wiki;
  opts.log?.(`${deck.id}: looking on ${where.wiki ? `${where.wiki}.fandom.com, ` : ''}Wikipedia and Commons`);

  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const item = todo[next++]!;
      // An empty string records "tried, nothing good", so a deck is not searched again on every start.
      const page = where.pages[item.id] ?? {};
      item.picture = (await findPicture(item, deck, { wiki: where.wiki, wikiPage: page.wiki, wikipedia: page.wikipedia }).catch(() => null)) ?? '';
      opts.log?.(`  ${item.picture ? 'found' : 'none '} ${item.name}`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  await fsp.writeFile(path.join(decksDir, `${deck.id}.json`), `${JSON.stringify(deck, null, 2)}\n`);
  // A name card, made on this computer, for every item the search left without a picture.
  await cards();
  return deck.items.filter((item) => item.picture).length;
}
