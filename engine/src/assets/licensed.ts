import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, GameItem } from '@yapped/shared';
import { picturesRoot, pictureFile } from './paths.js';

/**
 * Deck pictures downloaded from the web, only with a licence that lets Joel use them, and only when he has
 * switched it on: YAPPED_PICTURE_DOWNLOAD=licensed. Anything else (blank, "on", "yes") is off, and then no
 * picture is downloaded at all; items keep their local name cards (assets/card.ts).
 *
 * Two sources, each asked through its own API, which says what licence every picture has. No web page is
 * ever read or scraped:
 * - Wikimedia Commons (commons.wikimedia.org/w/api.php), with each file's licence metadata;
 * - Openverse (api.openverse.org), asked only for licences that allow commercial use and changes.
 *
 * A picture is used only under CC0, a public-domain mark, CC BY or CC BY-SA (any version). Anything
 * non-commercial (NC), no-derivatives (ND: the card crops it), "fair use", non-free or unknown is skipped,
 * and so is a CC BY or BY-SA picture without an author or licence link to credit. For every picture kept,
 * where it came from, who made it, its licence and the credit line to use are written next to it, in
 * `<deck>/provenance.json` (readProvenance). Pictures picked by hand or made on this computer have none.
 *
 * Billable image generation is not here: it has its own switch and budget (assets/providers.ts).
 */

export const DOWNLOAD_SWITCH = 'YAPPED_PICTURE_DOWNLOAD';

/** Whether licensed downloads are on: only when YAPPED_PICTURE_DOWNLOAD says exactly "licensed". */
export function pictureDownloadMode(env: NodeJS.ProcessEnv = process.env): 'licensed' | 'off' {
  return env[DOWNLOAD_SWITCH]?.trim().toLowerCase() === 'licensed' ? 'licensed' : 'off';
}

/** What the switch being off means, for logs and checks. */
export const DOWNLOAD_OFF_NOTE = `Picture downloads are off (set ${DOWNLOAD_SWITCH}=licensed to fetch openly licensed pictures from Wikimedia Commons and Openverse); name cards are used instead.`;

// ---------- Licences ----------

export type LicenceId = 'cc0' | 'pd' | 'cc-by' | 'cc-by-sa';

export interface Licence {
  id: LicenceId;
  /** As a credit line says it: "CC BY-SA 4.0", "CC0 1.0", "Public domain". */
  label: string;
  url: string;
}

const CANONICAL: Record<LicenceId, (version: string) => string> = {
  cc0: () => 'https://creativecommons.org/publicdomain/zero/1.0/',
  pd: () => 'https://creativecommons.org/publicdomain/mark/1.0/',
  'cc-by': (v) => `https://creativecommons.org/licenses/by/${v || '4.0'}/`,
  'cc-by-sa': (v) => `https://creativecommons.org/licenses/by-sa/${v || '4.0'}/`,
};

/**
 * The licence a source names, when it is one Joel may use: CC0, public domain, CC BY or CC BY-SA. Null for
 * anything else, and for anything unclear. `name` is Commons' LicenseShortName ("CC BY-SA 4.0", "Public
 * domain", "CC0") or Openverse's code ("by-sa", "pdm", "cc0"); `version` is Openverse's version.
 */
export function classifyLicence(name: string | undefined, url?: string, version = ''): Licence | null {
  const raw = (name ?? '').trim().toLowerCase();
  if (!raw) return null;
  // Not commercial, no changes, or not free at all: never.
  if (/(^|[^a-z])(nc|nd)([^a-z]|$)|non-?commercial|no-?deriv|fair use|non-?free|all rights reserved|copyright/.test(raw)) return null;
  const v = (version.trim() || raw.match(/(\d\.\d)/)?.[1] || '').trim();
  const given = url?.trim() && /^https?:\/\//.test(url.trim()) ? url.trim().replace(/^http:/, 'https:') : '';
  const make = (id: LicenceId, label: string): Licence => ({ id, label, url: given || CANONICAL[id](v) });
  if (/^(cc0|cc-?zero)\b/.test(raw)) return make('cc0', `CC0${v ? ` ${v}` : ''}`);
  if (/^(public domain|pdm|pd\b|pd-)/.test(raw)) return make('pd', 'Public domain');
  if (/^(cc[ -])?by[ -]sa\b/.test(raw)) return make('cc-by-sa', `CC BY-SA${v ? ` ${v}` : ''}`);
  if (/^(cc[ -])?by\b/.test(raw) && !/sa\b/.test(raw.replace(/^(cc[ -])?by/, ''))) return make('cc-by', `CC BY${v ? ` ${v}` : ''}`);
  return null;
}

/** CC BY and BY-SA ask for credit: who made it, and the licence. */
const needsCredit = (id: LicenceId) => id === 'cc-by' || id === 'cc-by-sa';

// ---------- Candidates and provenance ----------

export type LicensedSource = 'wikimedia-commons' | 'openverse';

export interface Candidate {
  source: LicensedSource;
  /** The page that describes the picture and its licence. */
  sourceUrl: string;
  /** The file itself, as the API gave it. */
  imageUrl: string;
  title: string;
  /** Who made it, as the source says; '' when it does not (allowed only for CC0 and public domain). */
  author: string;
  licence: Licence;
  /** Where the source got it, for Openverse (flickr, wikimedia, ...). */
  provider?: string;
  /** What Commons says limits its use beyond copyright (trademarked, personality rights), kept to be seen. */
  restrictions?: string;
}

export interface Provenance {
  /** The picture path it was saved as, `<deck>/<item>.jpg`. */
  file: string;
  itemId: string;
  source: LicensedSource;
  sourceUrl: string;
  imageUrl: string;
  title: string;
  author: string;
  licence: string;
  licenceId: LicenceId;
  licenceUrl: string;
  retrievedAt: string;
  /** The credit line to give wherever the picture is shown. */
  attribution: string;
  /** What was changed, which CC BY and BY-SA ask to be said. */
  changes: string;
  restrictions?: string;
}

const SOURCE_NAME: Record<LicensedSource, string> = { 'wikimedia-commons': 'Wikimedia Commons', openverse: 'Openverse' };
export const CARD_CHANGES = 'cropped and scaled to a 512-pixel square card on white';

/** The credit line: title, author, licence and its link, where it came from, and what was changed. */
export function attributionText(c: Candidate): string {
  const by = c.author ? ` by ${c.author}` : '';
  const via = c.source === 'openverse' && c.provider ? `${SOURCE_NAME.openverse} (${c.provider})` : SOURCE_NAME[c.source];
  return `"${c.title || 'Untitled'}"${by}, ${c.licence.label} (${c.licence.url}), via ${via}; ${CARD_CHANGES}.`;
}

export function provenanceOf(c: Candidate, file: string, itemId: string, at: Date): Provenance {
  return {
    file,
    itemId,
    source: c.source,
    sourceUrl: c.sourceUrl,
    imageUrl: c.imageUrl,
    title: c.title,
    author: c.author,
    licence: c.licence.label,
    licenceId: c.licence.id,
    licenceUrl: c.licence.url,
    retrievedAt: at.toISOString(),
    attribution: attributionText(c),
    changes: CARD_CHANGES,
    ...(c.restrictions ? { restrictions: c.restrictions } : {}),
  };
}

interface ProvenanceIndex {
  about: string;
  pictures: Record<string, Provenance>;
}

const provenanceFile = (deckId: string, root: string) => path.join(root, deckId, 'provenance.json');

/** The provenance of a deck's downloaded pictures, by file name (`<item>.jpg`). Empty when there is none. */
export async function readProvenance(deckId: string, root: string = picturesRoot): Promise<Record<string, Provenance>> {
  try {
    const raw = JSON.parse(await fsp.readFile(provenanceFile(deckId, root), 'utf8')) as Partial<ProvenanceIndex>;
    return raw && typeof raw.pictures === 'object' && raw.pictures ? raw.pictures : {};
  } catch {
    return {};
  }
}

/** Writes to one index go one at a time: three searches run side by side. */
const writing = new Map<string, Promise<unknown>>();

/** Keep a picture's provenance in its deck's index, beside the picture. */
export function recordProvenance(record: Provenance, root: string = picturesRoot): Promise<void> {
  const [deckId, name] = record.file.split('/');
  const file = provenanceFile(deckId!, root);
  const run = async () => {
    const pictures = await readProvenance(deckId!, root);
    pictures[name!] = record;
    const index: ProvenanceIndex = { about: 'Where each downloaded picture in this folder came from, its licence and the credit to give (engine/src/assets/licensed.ts).', pictures };
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, `${JSON.stringify(index, null, 2)}\n`);
    await fsp.rename(tmp, file);
  };
  const next = (writing.get(file) ?? Promise.resolve()).then(run, run);
  writing.set(
    file,
    next.catch(() => undefined),
  );
  return next;
}

// ---------- The two sources ----------

/** How the web is reached: the real fetch, or a stand-in in tests. */
export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

// Wikimedia asks automated clients to say what they are.
const AGENT = 'YappedDeckPictures/0.3 (private tool; fetches a few openly licensed pictures for party-game cards)';

async function getJson<T>(get: Fetcher, url: string): Promise<T | null> {
  try {
    const res = await get(url, { headers: { 'user-agent': AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Plain text from Commons' HTML fields ("<a href=...>Jane Doe</a>" is "Jane Doe"). */
export function plainText(html: string | undefined): string {
  return (html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

interface CommonsMeta {
  [key: string]: { value?: string } | undefined;
}
interface CommonsPages {
  query?: { pages?: Record<string, { title?: string; index?: number; imageinfo?: { thumburl?: string; url?: string; descriptionurl?: string; mime?: string; extmetadata?: CommonsMeta }[] }> };
}

/** Keep a candidate only when its licence is allowed and, where credit is due, there is someone to credit. */
function usable(c: Candidate | null): c is Candidate {
  if (!c || !c.imageUrl.startsWith('https://') || !c.sourceUrl.startsWith('https://')) return false;
  if (needsCredit(c.licence.id) && (!c.author || !c.licence.url)) return false;
  return true;
}

/** Pictures on Wikimedia Commons, each with the licence Commons records for it. */
export async function commonsCandidates(get: Fetcher, search: string, limit = 4): Promise<Candidate[]> {
  const params = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrnamespace: '6',
    gsrsearch: `${search} filetype:bitmap`,
    gsrlimit: String(limit),
    prop: 'imageinfo',
    iiprop: 'url|mime|extmetadata',
    iiurlwidth: '600',
    iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist|ObjectName|Restrictions|NonFree',
    format: 'json',
  });
  const found = await getJson<CommonsPages>(get, `https://commons.wikimedia.org/w/api.php?${params}`);
  return Object.values(found?.query?.pages ?? {})
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map((page): Candidate | null => {
      const info = page.imageinfo?.[0];
      const meta = info?.extmetadata ?? {};
      if (!info || /^true$/i.test(meta.NonFree?.value ?? '')) return null;
      const licence = classifyLicence(meta.LicenseShortName?.value, meta.LicenseUrl?.value);
      const imageUrl = info.thumburl ?? info.url ?? '';
      // Only the file Commons serves: never a picture hosted somewhere else.
      if (!licence || !/^https:\/\/upload\.wikimedia\.org\//.test(imageUrl)) return null;
      const restrictions = plainText(meta.Restrictions?.value);
      return {
        source: 'wikimedia-commons',
        sourceUrl: info.descriptionurl ?? '',
        imageUrl,
        title: plainText(meta.ObjectName?.value) || (page.title ?? '').replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, ''),
        author: plainText(meta.Artist?.value),
        licence,
        ...(restrictions ? { restrictions } : {}),
      };
    })
    .filter(usable);
}

interface OpenverseResults {
  results?: { title?: string; foreign_landing_url?: string; url?: string; creator?: string | null; license?: string; license_version?: string | null; license_url?: string | null; provider?: string; source?: string; mature?: boolean }[];
}

/** Openverse's codes for the licences allowed here (it also has by-nc, by-nd and the rest, never asked for). */
const OPENVERSE_LICENCES = 'cc0,pdm,by,by-sa';

/** Pictures found through Openverse, asked only for the allowed licences, each checked again here. */
export async function openverseCandidates(get: Fetcher, search: string, limit = 4): Promise<Candidate[]> {
  const params = new URLSearchParams({ q: search, license: OPENVERSE_LICENCES, page_size: String(limit), mature: 'false' });
  const found = await getJson<OpenverseResults>(get, `https://api.openverse.org/v1/images/?${params}`);
  return (found?.results ?? [])
    .map((r): Candidate | null => {
      if (r.mature) return null;
      const licence = classifyLicence(r.license, r.license_url ?? undefined, r.license_version ?? '');
      if (!licence) return null;
      return {
        source: 'openverse',
        sourceUrl: r.foreign_landing_url ?? '',
        imageUrl: r.url ?? '',
        title: plainText(r.title),
        author: plainText(r.creator ?? ''),
        licence,
        ...(r.source || r.provider ? { provider: r.source ?? r.provider } : {}),
      };
    })
    .filter(usable);
}

/** "A golden retriever" is searched for as "golden retriever". */
const bare = (name: string) => name.replace(/^(a|an|the|your|my)\s+/i, '');

/** Every allowed candidate for an item, Commons first, at most eight, each file once. */
export async function licensedCandidates(get: Fetcher, item: GameItem, deck: Deck): Promise<Candidate[]> {
  const kind = 'noun' in deck && deck.noun ? deck.noun : '';
  const search = bare(item.name);
  const [commons, openverse] = await Promise.all([commonsCandidates(get, kind ? `${search} ${kind}` : search, 4).then(async (got) => (got.length ? got : commonsCandidates(get, search, 4))), openverseCandidates(get, search, 4)]);
  const seen = new Set<string>();
  return [...commons, ...openverse].filter((c) => !seen.has(c.imageUrl) && seen.add(c.imageUrl)).slice(0, 8);
}

/** The picture file itself: an image, of a sensible size, from the address the API gave. */
export async function downloadImage(get: Fetcher, url: string): Promise<Buffer | null> {
  if (!url.startsWith('https://')) return null;
  try {
    const res = await get(url, { headers: { 'user-agent': AGENT }, signal: AbortSignal.timeout(20_000) });
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim();
    if (!res.ok || !/^image\/(jpeg|png|webp|gif)$/.test(type)) return null;
    const data = Buffer.from(await res.arrayBuffer());
    return data.length > 2000 && data.length < 8_000_000 ? data : null;
  } catch {
    return null;
  }
}

// ---------- Finding one item's picture ----------

export interface LicensedDeps {
  get: Fetcher;
  /** Make a downloaded picture into a square card (game/pictures.ts toCard, with ffmpeg). */
  toCard: (data: Buffer) => Promise<Buffer>;
  /** Pick the card a viewer would recognise, by index, or -1 for none (the vision check). */
  pick: (cards: Buffer[], item: GameItem, deck: Deck) => Promise<number>;
  /** The pictures folder (a temporary one in tests). */
  root?: string;
  now?: () => Date;
}

/**
 * Find, check and save an openly licensed picture for one item, with its provenance beside it. Null when
 * nothing allowed is good enough: a name card is better than the wrong picture. Never writes over a file
 * already there.
 */
export async function findLicensedPicture(item: GameItem, deck: Deck, deps: LicensedDeps): Promise<{ rel: string; provenance: Provenance } | null> {
  const root = deps.root ?? picturesRoot;
  const candidates = await licensedCandidates(deps.get, item, deck);
  const cards: { card: Buffer; from: Candidate }[] = [];
  for (const from of candidates) {
    const data = await downloadImage(deps.get, from.imageUrl);
    if (!data) continue;
    const card = await deps.toCard(data).catch(() => null);
    if (card) cards.push({ card, from });
  }
  if (!cards.length) return null;
  const pick = await deps.pick(
    cards.map((c) => c.card),
    item,
    deck,
  );
  const chosen = Number.isInteger(pick) && pick >= 0 ? cards[pick] : undefined;
  if (!chosen) return null;
  let rel: string | null = null;
  for (let n = 1; n <= 20 && !rel; n++) {
    const candidate = `${deck.id}/${n === 1 ? item.id : `${item.id}-${n}`}.jpg`;
    const file = pictureFile(candidate, root);
    if (!file) return null;
    if (!fs.existsSync(file)) rel = candidate;
  }
  if (!rel) return null;
  const out = pictureFile(rel, root)!;
  await fsp.mkdir(path.dirname(out), { recursive: true });
  await fsp.writeFile(out, chosen.card);
  const provenance = provenanceOf(chosen.from, rel, item.id, (deps.now ?? (() => new Date()))());
  await recordProvenance(provenance, root);
  return { rel, provenance };
}
