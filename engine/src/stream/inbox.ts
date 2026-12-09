import { createHash, randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { projectsDir } from '../config.js';
import { UserError } from '../http-util.js';
import { videoIdFrom } from '../live/chat.js';
import { addressKey, candidate, candidateId, clean, httpsAddress, isDay, type Candidate, type Embeddable, type ReadDeps } from './candidates.js';
import { read as readOembed } from './sources/oembed.js';

/**
 * Joel's own finds: the links, posts and screenshots he wants on the stream, kept until they are used.
 *
 * One line per find in projects/_stream/inbox.jsonl. A find is whatever he pasted: a link, the words of
 * a post with who wrote it and where, a screenshot, or any of those together with a note to himself.
 *
 * A YouTube address is looked up once, through YouTube's own oEmbed address, for the video's title and
 * channel. Nothing else is ever fetched. A post from X, TikTok, Reddit or Instagram is exactly what was
 * pasted: the studio reads nothing from those sites, so a link to one with no words and no screenshot
 * is turned away with the reason rather than kept as something that cannot be shown.
 *
 * A screenshot is stored as a file (projects/_stream/inbox-pictures/<id>.<ext>) and named by its id
 * everywhere else: a show item carries the id, never an address. Pictures are never deleted here, since
 * a show already made may still point at one.
 */

export interface Find {
  /** The first 12 hex digits of the sha1 of its address, or of its words when it has no address. The id its candidate has too. */
  id: string;
  /** When it was pasted. */
  at: string;
  url?: string;
  /** The post's own words, or Joel's. */
  text?: string;
  /** Who wrote it, as a handle. */
  author?: string;
  /** Where it was written: "X", "TikTok", "Reddit", "Instagram", "Bluesky". */
  via?: string;
  /** What Joel wrote to himself about it. */
  note?: string;
  pictureId?: string;
  /** The day (YYYY-MM-DD) of the plan that used it. */
  used?: string;
  /** For a YouTube address: what YouTube said it is. */
  title?: string;
  source?: string;
  videoId?: string;
  embeddable?: Embeddable;
  /** For a YouTube address YouTube gave no name for: why, in a few plain words ("YouTube has no video at that address"), to show beside the find. */
  problem?: string;
}

/** What may be pasted. Everything is optional, but there must be a link, some words or a picture. */
export interface FindInput {
  url?: unknown;
  text?: unknown;
  author?: unknown;
  via?: unknown;
  note?: unknown;
  /** A screenshot as a data address (data:image/png;base64,…): PNG, JPEG or WebP, at most 2 MB. */
  pictureDataUrl?: unknown;
}

export interface InboxDeps extends ReadDeps {
  projects?: string;
}

/** The id a stored picture has: 12 hex digits (of the sha1 of the file). */
export const PICTURE_ID = /^[a-f0-9]{12}$/;
export const PICTURE_MAX_BYTES = 2 * 1024 * 1024;
const FIND_ID = /^[a-f0-9]{12}$/;

export const inboxFile = (projects = projectsDir) => path.join(projects, '_stream', 'inbox.jsonl');
export const picturesDir = (projects = projectsDir) => path.join(projects, '_stream', 'inbox-pictures');

// ---------- Pictures ----------

const KINDS: Record<string, { ext: string; is: (bytes: Buffer) => boolean }> = {
  'image/png': { ext: 'png', is: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/jpeg': { ext: 'jpg', is: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': { ext: 'webp', is: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
};

/** A size over the limit as megabytes to one place, never shown as the limit itself. */
const megabytes = (bytes: number) => Math.max(2.1, Math.round((bytes / 1024 / 1024) * 10) / 10).toFixed(1);

/** A pasted picture, checked: the kind it says it is, really that kind, and small enough. Throws a sentence Joel can act on. */
function checkPicture(dataUrl: unknown): { id: string; mime: string; ext: string; bytes: Buffer } {
  const text = typeof dataUrl === 'string' ? dataUrl.trim() : '';
  const head = /^data:([a-z0-9.+/-]+)(;[^,]*)?,/i.exec(text.slice(0, 200));
  const kind = head ? KINDS[head[1]!.toLowerCase()] : undefined;
  if (!head || !kind || !/;base64$/i.test(head[2] ?? '')) throw new UserError('A screenshot must be a PNG, JPEG or WebP picture. That is something else, so it was not kept.');
  // Line breaks and spaces inside it mean nothing, so they are taken out first. Then the size is checked
  // before anything is decoded (four characters are three bytes), and what is left must be base64 and
  // nothing else. (One pass each: a long run of spaces never makes the check slow.)
  const encoded = text.slice(head[0].length).replace(/\s+/g, '');
  if (encoded.length > Math.ceil(PICTURE_MAX_BYTES / 3) * 4 + 16) throw new UserError(`That picture is about ${megabytes(encoded.length * 0.75)} MB. A screenshot can be at most 2 MB: crop it or save it smaller.`);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new UserError('That picture did not arrive whole. Try adding it again.');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.byteLength > PICTURE_MAX_BYTES) throw new UserError(`That picture is about ${megabytes(bytes.byteLength)} MB. A screenshot can be at most 2 MB: crop it or save it smaller.`);
  if (bytes.byteLength < 16 || !kind.is(bytes)) throw new UserError(`That file says it is a ${kind.ext.toUpperCase()} picture and is not one, so it was not kept.`);
  return { id: createHash('sha1').update(bytes).digest('hex').slice(0, 12), mime: head[1]!.toLowerCase(), ext: kind.ext, bytes };
}

/** Keep a pasted screenshot and give back its id. The same picture pasted twice is one file. */
export async function savePicture(dataUrl: unknown, deps: { projects?: string } = {}): Promise<string> {
  return store(checkPicture(dataUrl), deps.projects);
}

async function store(picture: { id: string; ext: string; bytes: Buffer }, projects?: string): Promise<string> {
  const dir = picturesDir(projects);
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${picture.id}.${picture.ext}`);
  const part = `${file}.${randomBytes(3).toString('hex')}.part`;
  await fsp.writeFile(part, picture.bytes);
  await fsp.rename(part, file);
  return picture.id;
}

/** A stored screenshot by its id, or null when there is none (or the id is not one a picture can have). */
export async function readPicture(id: string, deps: { projects?: string } = {}): Promise<{ mime: string; bytes: Buffer } | null> {
  if (typeof id !== 'string' || !PICTURE_ID.test(id)) return null;
  for (const [mime, kind] of Object.entries(KINDS)) {
    const bytes = await fsp.readFile(path.join(picturesDir(deps.projects), `${id}.${kind.ext}`)).catch(() => null);
    if (bytes) return { mime, bytes };
  }
  return null;
}

// ---------- The file ----------

/** One stored line as a find, or null when the line is not one. */
function readFind(raw: unknown): Find | null {
  const line = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = clean(line.id, 20);
  const at = clean(line.at, 40);
  if (!FIND_ID.test(id) || !Number.isFinite(Date.parse(at))) return null;
  const url = line.url ? httpsAddress(line.url) : null;
  const videoId = clean(line.videoId, 20);
  const pictureId = clean(line.pictureId, 20);
  const used = clean(line.used, 12);
  const text = clean(line.text, 600);
  const author = clean(line.author, 60);
  const via = clean(line.via, 20);
  const note = clean(line.note, 300);
  const title = clean(line.title, 120);
  const source = clean(line.source, 60);
  const problem = clean(line.problem, 200);
  return {
    id,
    at,
    ...(url ? { url } : {}),
    ...(text ? { text } : {}),
    ...(author ? { author } : {}),
    ...(via ? { via } : {}),
    ...(note ? { note } : {}),
    ...(PICTURE_ID.test(pictureId) ? { pictureId } : {}),
    ...(isDay(used) ? { used } : {}),
    ...(title ? { title } : {}),
    ...(source ? { source } : {}),
    ...(/^[A-Za-z0-9_-]{11}$/.test(videoId) ? { videoId } : {}),
    ...(line.embeddable === 'yes' || line.embeddable === 'no' || line.embeddable === 'unknown' ? { embeddable: line.embeddable } : {}),
    ...(problem ? { problem } : {}),
  };
}

async function load(projects?: string): Promise<Find[]> {
  const text = await fsp.readFile(inboxFile(projects), 'utf8').catch(() => '');
  const finds: Find[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const find = readFind(JSON.parse(line));
      if (find && !finds.some((have) => have.id === find.id)) finds.push(find);
    } catch {
      // (A line that is not JSON is left out; the next save drops it.)
    }
  }
  return finds;
}

/** One change to the file at a time, each written whole through a temporary file. */
const writing = new Map<string, Promise<unknown>>();
function change<T>(projects: string | undefined, edit: (finds: Find[]) => { finds: Find[]; answer: T } | Promise<{ finds: Find[]; answer: T }>): Promise<T> {
  const file = inboxFile(projects);
  const next = (writing.get(file) ?? Promise.resolve()).then(async () => {
    const { finds, answer } = await edit(await load(projects));
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const part = `${file}.${randomBytes(3).toString('hex')}.part`;
    await fsp.writeFile(part, finds.map((find) => `${JSON.stringify(find)}\n`).join(''));
    await fsp.rename(part, file);
    return answer;
  });
  writing.set(
    file,
    next.catch(() => undefined),
  );
  return next;
}

// ---------- Pasting ----------

/** The sites a post is pasted from, by the address it has there. */
const SITES: [RegExp, string][] = [
  [/(^|\.)(x|twitter)\.com$/, 'X'],
  [/(^|\.)tiktok\.com$/, 'TikTok'],
  [/(^|\.)(reddit\.com|redd\.it)$/, 'Reddit'],
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)bsky\.app$/, 'Bluesky'],
  [/(^|\.)threads\.(net|com)$/, 'Threads'],
];

/** Where a post is from as Joel may type it, in the one spelling used on screen. */
const SPELT: Record<string, string> = { x: 'X', 'x.com': 'X', twitter: 'X', tiktok: 'TikTok', 'tik tok': 'TikTok', reddit: 'Reddit', instagram: 'Instagram', insta: 'Instagram', ig: 'Instagram', bluesky: 'Bluesky', bsky: 'Bluesky', threads: 'Threads', youtube: 'YouTube', facebook: 'Facebook', twitch: 'Twitch', kick: 'Kick' };

function siteOf(url: string): string | null {
  const host = new URL(url).hostname.toLowerCase();
  return SITES.find(([pattern]) => pattern.test(host))?.[1] ?? null;
}

/** What a find is hashed from: its address when it has one, else its words, else its picture. */
const keyOf = (find: Pick<Find, 'url' | 'text' | 'pictureId'>) => (find.url ? addressKey(find.url) : find.text || `picture:${find.pictureId ?? ''}`);

/** What an address with no title is called: the words in its last part, or the site it is on. */
function nameFromAddress(url: string): string {
  const { hostname, pathname } = new URL(url);
  const part = pathname.split('/').filter(Boolean).at(-1) ?? '';
  let read = part;
  try {
    read = decodeURIComponent(part);
  } catch {
    // (A stray percent sign, as in "50%-off": the part is read as it is written.)
  }
  const last = read.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[-_+]+/g, ' ');
  const words = clean(last, 100);
  return words.split(' ').filter((word) => /[a-z]{2}/i.test(word)).length >= 3 ? words : `A link to ${hostname.replace(/^www\./, '')}`;
}

/**
 * Keep something Joel pasted. Throws a UserError, in words he can act on, when there is nothing to keep
 * or nothing that could be shown. The same link or the same words pasted again is the same find, with
 * whatever is new this time added to it.
 */
export async function addToInbox(input: FindInput, deps: InboxDeps = {}): Promise<Find> {
  const now = deps.now ?? Date.now();
  const typed = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
  const url = typed(input.url) ? httpsAddress(input.url) : null;
  if (typed(input.url) && !url) throw new UserError('That is not a web address. Paste the whole link, starting with https://.');
  const text = clean(input.text, 600);
  const note = clean(input.note, 300);
  // (Anything sent as a picture is checked, so one that is not a picture is said, never quietly dropped.)
  const picture = input.pictureDataUrl === undefined || input.pictureDataUrl === null || input.pictureDataUrl === '' ? null : checkPicture(input.pictureDataUrl);
  if (!url && !text && !picture) throw new UserError('There is nothing to keep: paste a link, the words of a post, or a screenshot.');

  const site = url ? siteOf(url) : null;
  const videoId = url && !site ? videoIdFrom(url) : null;
  // A post's site is never read, so the post is what was pasted: with no words and no picture there is nothing to show.
  if (site && !text && !picture) throw new UserError(`The studio never reads ${site} itself, so a link alone gives it nothing to show. Paste what the post says and who wrote it, or add a screenshot of it.`);

  const handle = clean(input.author, 60);
  const author = handle && !/[\s@]/.test(handle) ? `@${handle}` : handle;
  const where = clean(input.via, 20);
  const via = SPELT[where.toLowerCase()] ?? (where || site || '');

  // A YouTube address: ask YouTube what it is. The only request this file ever makes.
  let video: Pick<Find, 'title' | 'source' | 'videoId' | 'embeddable' | 'problem'> = {};
  if (videoId && url) {
    const looked = await readOembed({ url }, deps);
    const named = looked.candidates[0];
    // With no name, why there is none is kept with the find, so Joel is told when a pasted link is dead.
    const why = named ? '' : clean(looked.problem, 200);
    video = { videoId, embeddable: looked.embeddable, ...(named ? { title: named.title, source: named.source } : {}), ...(why ? { problem: why } : {}) };
  }

  const pictureId = picture ? await store(picture, deps.projects) : undefined;
  const fresh: Find = {
    id: candidateId(keyOf({ url: url ?? undefined, text, pictureId })),
    at: new Date(now).toISOString(),
    ...(url ? { url } : {}),
    ...(text ? { text } : {}),
    ...(author ? { author } : {}),
    ...(via ? { via } : {}),
    ...(note ? { note } : {}),
    ...(pictureId ? { pictureId } : {}),
    ...video,
  };
  return change(deps.projects, (finds) => {
    const have = finds.find((find) => find.id === fresh.id);
    if (!have) return { finds: [...finds, fresh], answer: fresh };
    // Pasted before: the same find, with what is new now. When it was first pasted and whether it was used stay.
    // (What went wrong asking YouTube is this time's news only: an old reason does not outlive a good answer.)
    const { problem: _before, ...had } = have;
    const merged: Find = { ...had, ...fresh, at: have.at, ...(have.used ? { used: have.used } : {}) };
    return { finds: finds.map((find) => (find.id === have.id ? merged : find)), answer: merged };
  });
}

/** Everything in the inbox, the newest find first. */
export async function listInbox(deps: { projects?: string } = {}): Promise<Find[]> {
  return (await load(deps.projects)).sort((a, b) => b.at.localeCompare(a.at));
}

/** Take a find out of the inbox. False when there is no such find. (Its screenshot stays on disk: a show may still use it.) */
export async function dropFromInbox(id: string, deps: { projects?: string } = {}): Promise<boolean> {
  if (typeof id !== 'string' || !FIND_ID.test(id)) return false;
  return change(deps.projects, (finds) => ({ finds: finds.filter((find) => find.id !== id), answer: finds.some((find) => find.id === id) }));
}

/** Note that a day's plan used a find, so it is not offered as new again. False when there is no such find or the day is not a day. */
export async function markUsed(id: string, day: string, deps: { projects?: string } = {}): Promise<boolean> {
  if (typeof id !== 'string' || !FIND_ID.test(id) || !isDay(day)) return false;
  return change(deps.projects, (finds) => ({ finds: finds.map((find) => (find.id === id ? { ...find, used: day } : find)), answer: finds.some((find) => find.id === id) }));
}

// ---------- As something a stream can show ----------

/**
 * A find as a candidate, the same shape the readers give (candidates.ts), with the same id as the find.
 * It is Joel's own, so it is vetted and as hot as anything can be. A YouTube address is a video, words
 * or a screenshot are a post, and a bare link is a headline.
 *
 * A title may be shown to viewers and his note is his own, so the note is never used as the title: a
 * video YouTube gave no name for is "A YouTube video", and the note stays in `note`.
 */
export function asCandidate(find: Find, now = Date.now()): Candidate {
  const site = find.url ? siteOf(find.url) : null;
  const where = find.via ?? site ?? '';
  const origin = { from: 'inbox' as const, at: find.at, id: find.id };
  const shared = { ...(find.url ? { url: find.url } : {}), ...(find.note ? { note: find.note } : {}), publishedAt: find.at, origin, vetted: true, rank: 1, idOf: keyOf(find) };
  if (find.videoId) {
    const embeddable = find.embeddable ?? 'unknown';
    return heated(
      candidate({ kind: 'video', title: find.title ?? 'A YouTube video', source: find.source ?? 'YouTube', embed: { provider: 'youtube', videoId: find.videoId }, embeddable, rights: embeddable === 'no' ? 'link-only' : 'embed', ...shared }, now),
    );
  }
  if (find.text || find.pictureId) {
    const who = find.author ?? (where ? 'A post' : 'A note');
    return heated(
      candidate(
        {
          kind: 'post',
          title: `${who}${where ? ` on ${where}` : ''}`,
          source: where || 'Own note',
          embeddable: 'no',
          ...(find.text ? { text: find.text } : {}),
          ...(find.author ? { author: find.author } : {}),
          ...(where ? { via: where } : {}),
          ...(find.pictureId ? { pictureId: find.pictureId } : {}),
          rights: 'own-words',
          ...shared,
        },
        now,
      ),
    );
  }
  const host = find.url ? new URL(find.url).hostname.replace(/^www\./, '') : 'a link';
  return heated(candidate({ kind: 'headline', title: find.title ?? (find.url ? nameFromAddress(find.url) : 'A link'), source: host, embeddable: 'no', rights: 'link-only', ...shared }, now));
}

/** Joel's own find is never cooler than anything a feed gave, however long ago he pasted it. */
const heated = (c: Candidate): Candidate => ({ ...c, heat: 1 });
