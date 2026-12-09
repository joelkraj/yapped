import { createHash, randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { projectsDir, repoRoot } from '../config.js';
import { videoIdFrom } from '../live/chat.js';
import { FRESH_FOR_MS, keptTrends, type Trend } from '../trends.js';
import { read as readBluesky } from './sources/bluesky.js';
import { read as readHackerNews } from './sources/hackernews.js';
import { read as readNews } from './sources/news-rss.js';
import { read as readTrends } from './sources/trends-rss.js';
import { LOOK_UP_AT_MOST, read as readYouTubeApi, search as searchYouTube, youtubeKey, type VideoFacts } from './sources/youtube-api.js';
import { read as readChannel } from './sources/youtube-rss.js';

/**
 * The raw material of a stream day, and of this week's games: what happened, what people are split on,
 * clips that can be embedded, posts that can be read.
 *
 * Everything here is free. The readers in sources/ ask public feeds and public pages that are made to be
 * read by programs (a publisher's RSS, a channel's feed, Google's trending searches, Hacker News,
 * Bluesky's public view) and, when there is a YOUTUBE_API_KEY, the YouTube Data API on its free quota.
 * Nothing is scraped, nothing is downloaded, no model is asked and nothing goes in the spend ledger.
 * X, TikTok, Reddit and Instagram are never read: what Joel wants from those he pastes himself (inbox.ts).
 *
 * `gather` runs the readers together, drops what is the same thing twice, groups what is left around
 * what people are searching for and this week's topics already on file, and writes the day's file,
 * projects/_stream/topics/<day>.json. A reader that is down is a line in that file saying why: the file
 * is written whatever happens. The planner turns candidates into a rundown, and `freeTrends` hands the
 * same groups to the games as this week's topics.
 *
 * (The readers use the helpers below and this file runs the readers, so the two import each other.
 * Everything they share is a function declaration, which is ready before either file has run.)
 */

export type CandidateKind = 'video' | 'post' | 'headline' | 'topic';
export type CandidateFrom = 'inbox' | 'trends' | 'youtube-rss' | 'youtube-api' | 'news-rss' | 'hackernews' | 'bluesky';
export type Embeddable = 'yes' | 'no' | 'unknown';
export type Rights = 'embed' | 'link-only' | 'own-words';
/** What a feed is mostly about, as Joel tagged it: creator drama, the internet at large, or the news. */
export type Lane = 'drama' | 'internet' | 'news';

/** One thing a stream could show or talk about. */
export interface Candidate {
  /** The first 12 hex digits of the sha1 of its address, or of its words when it has no address. */
  id: string;
  kind: CandidateKind;
  /** What it is called. Public: it may be shown to viewers. */
  title: string;
  /** Where it is from: the outlet, the channel, "Bluesky". Public. */
  source: string;
  url?: string;
  embed?: { provider: 'youtube'; videoId: string };
  /** Whether it can be played inside the watch window. "no" for anything that is not a video. */
  embeddable: Embeddable;
  /** A post's own words. Public. */
  text?: string;
  /** Who wrote the post, as a handle. Public. */
  author?: string;
  /** Where the post was written: "X", "TikTok", "Reddit", "Instagram", "Bluesky". Public. */
  via?: string;
  /** A screenshot Joel pasted with it (inbox.ts keeps the file). */
  pictureId?: string;
  /** The source's own description, cut short. Private: for Joel and the cohost, never for viewers. */
  summary?: string;
  publishedAt: string;
  durationSec?: number;
  /** Which reader found it and when, and the source's own name for it (a video id, the trending search it belongs to). */
  origin: { from: CandidateFrom; at: string; id?: string };
  /** What may be done with it: play the official embed, link to it, or read out its own words. */
  rights: Rights;
  /**
   * True when Joel put it there himself or it comes from a source he listed by name (a feed, a channel, a
   * handle, the trending searches, Hacker News). False when it was found by a search or in a chart of
   * strangers' work (a Bluesky search, a YouTube search, YouTube's most popular).
   */
  vetted: boolean;
  /** 0 to 1: how new it is and how high its own source ranks it. */
  heat: number;
  /** The lane of the feed it came from, when it came from one. */
  lane?: Lane;
  /** True when YouTube files the video under Music. */
  music?: boolean;
  /** What Joel wrote beside his own find. Private. */
  note?: string;
}

/** What a reader knows of a thing before it has an id and a heat. `rank` is the source's own order: 1 for its first, towards 0 for its last. */
export type Found = Omit<Candidate, 'id' | 'heat'> & { rank: number; idOf?: string };

/** How the web is reached: the real fetch, or a stand-in in tests. */
export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export interface ReadDeps {
  fetch?: Fetcher;
  /** The time it is (epoch ms). */
  now?: number;
  /** How long one request may take. Six seconds unless a test says otherwise. */
  timeoutMs?: number;
}

/** What every reader answers: what it found, and in a few plain words why it found less than it could have. Never a throw. */
export interface ReadResult {
  candidates: Candidate[];
  problem?: string;
}

/** How long a source is waited for. */
export const READ_LIMIT_MS = 6000;
/** Anything published longer ago than this is not this week's, and is left out. */
export const KEEP_FOR_MS = 7 * 24 * 3_600_000;
/** How fast a thing cools: after this long it is half as new. */
const HALF_LIFE_MS = 18 * 3_600_000;
const LIMIT = { title: 120, source: 60, text: 600, author: 60, via: 20, summary: 400, note: 300 } as const;
/** What the sources are told is asking: that it is a feed reader, and nothing about whose. */
const AGENT = 'feed-reader/1.0 (a private tool that reads a few public feeds a day)';

/** A value as one line of at most `max` characters. */
export function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max).trimEnd() : '';
}

/** An address as an https one, or null when it is not a web address at all. */
export function httpsAddress(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (!url.hostname.includes('.') || url.username || url.password) return null;
  url.protocol = 'https:';
  return url.href;
}

/**
 * An address as the thing it points at, so the same article with and without a tracking tail, or the same
 * video by its watch link and its short link, is one thing.
 */
export function addressKey(address: string): string {
  const video = /^https?:\/\//i.test(address.trim()) ? videoIdFrom(address) : null;
  if (video) return `youtube.com/watch?v=${video}`;
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return address.trim().toLowerCase();
  }
  const host = url.hostname.toLowerCase().replace(/^(www|m|mobile|amp)\./, '');
  const kept = [...url.searchParams].filter(([name]) => !/^(utm_|at_|fbclid$|gclid$|ref$|ref_src$|source$|si$|feature$|cmpid$|ocid$|smid$)/i.test(name)).sort(([a], [b]) => a.localeCompare(b));
  const query = kept.map(([name, value]) => `${name}=${value}`).join('&');
  return `${host}${url.pathname.replace(/\/+$/, '')}${query ? `?${query}` : ''}`;
}

/** The id of a thing: the first 12 hex digits of the sha1 of what it is. */
export function candidateId(of: string): string {
  return createHash('sha1').update(of).digest('hex').slice(0, 12);
}

/** How hot a thing is, 0 to 1: mostly how new it is, partly how high its own source put it. */
export function heatOf(publishedAt: string, rank: number, now: number): number {
  const at = Date.parse(publishedAt);
  const age = Number.isFinite(at) ? Math.max(0, now - at) : HALF_LIFE_MS;
  const newness = 0.5 ** (age / HALF_LIFE_MS);
  const ranked = Number.isFinite(rank) ? Math.min(1, Math.max(0, rank)) : 0;
  return Math.round((0.6 * newness + 0.4 * ranked) * 1000) / 1000;
}

/** A reader's find as a candidate: its words cut to what a show item may carry, its id and its heat worked out in one place. */
export function candidate(found: Found, now: number): Candidate {
  const url = found.url ? (httpsAddress(found.url) ?? undefined) : undefined;
  const title = clean(found.title, LIMIT.title);
  const text = clean(found.text, LIMIT.text);
  const author = clean(found.author, LIMIT.author);
  const via = clean(found.via, LIMIT.via);
  const summary = clean(found.summary, LIMIT.summary);
  const note = clean(found.note, LIMIT.note);
  const seconds = typeof found.durationSec === 'number' && found.durationSec > 0 ? Math.round(found.durationSec) : 0;
  return {
    id: candidateId(found.idOf ?? (url ? addressKey(url) : text || title)),
    kind: found.kind,
    title,
    source: clean(found.source, LIMIT.source),
    ...(url ? { url } : {}),
    ...(found.embed ? { embed: { provider: 'youtube', videoId: found.embed.videoId } } : {}),
    embeddable: found.embeddable,
    ...(text ? { text } : {}),
    ...(author ? { author } : {}),
    ...(via ? { via } : {}),
    ...(found.pictureId ? { pictureId: found.pictureId } : {}),
    ...(summary ? { summary } : {}),
    publishedAt: found.publishedAt,
    ...(seconds ? { durationSec: seconds } : {}),
    origin: { from: found.origin.from, at: found.origin.at, ...(found.origin.id ? { id: found.origin.id } : {}) },
    rights: found.rights,
    vetted: found.vetted,
    heat: heatOf(found.publishedAt, found.rank, now),
    ...(found.lane ? { lane: found.lane } : {}),
    ...(found.music ? { music: true } : {}),
    ...(note ? { note } : {}),
  };
}

/**
 * Why a request did not bring anything back. Written to follow the source's name ("Bluesky ..."): what
 * happened in plain words, what to do where there is something to do, and the system's own code last,
 * in brackets, for whoever wants to look it up.
 */
function whyNot(err: unknown, limitMs: number): string {
  const late = `did not answer within ${Math.round(limitMs / 100) / 10} seconds`;
  if (!(err instanceof Error)) return `could not be reached (${String(err)})`;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return late;
  const code = (err as { cause?: { code?: string } }).cause?.code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `could not be found from this computer: check the internet connection (${code})`;
  if (code === 'ECONNREFUSED') return `refused the connection: try again later (${code})`;
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') return `cut the connection: try again later (${code})`;
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return `did not answer: try again later (${code})`;
  return `could not be reached (${code ?? err.message})`;
}

/** A refusal, the same way: what the site did, what to do, and its own number and reason last. */
function refusal(status: number, reason: string): string {
  const said = `(answered ${status}${reason ? `, ${reason}` : ''})`;
  if (status === 401 || status === 403) return `turned the request away ${said}`;
  if (status === 404 || status === 410) return `has nothing at that address ${said}`;
  if (status === 429) return `says it is being asked too often: try again later ${said}`;
  if (status >= 500) return `is having trouble: try again later ${said}`;
  return `did not accept the request ${said}`;
}

/** What a request brought back. A failure says why in words (`why`) and, when the site gave one, carries the site's own reason code (`reason`). */
export type Got = { ok: true; status: number; text: string } | { ok: false; status: number | null; why: string; reason?: string };

/**
 * One request to a public source, waited for six seconds and never longer, whatever the other end does.
 * It never throws: a refusal, a silence or a broken line comes back as the reason, in a few plain words.
 */
export async function getText(deps: ReadDeps, url: string, init: RequestInit = {}): Promise<Got> {
  // (A whole number of milliseconds, at least one: a timer takes nothing else.)
  const limit = typeof deps.timeoutMs === 'number' && Number.isFinite(deps.timeoutMs) ? Math.max(1, Math.round(deps.timeoutMs)) : READ_LIMIT_MS;
  const get = deps.fetch ?? (fetch as Fetcher);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), limit);
  });
  try {
    const asked = (async () => {
      const res = await get(url, { ...init, headers: { 'user-agent': AGENT, ...(init.headers as Record<string, string> | undefined) }, signal: AbortSignal.timeout(limit) });
      // A refusal's own words are kept: some say why (a spent quota, a key turned away).
      return { status: res.status, good: res.ok, text: (await res.text()).slice(0, 3_000_000) };
    })();
    asked.catch(() => undefined); // (an answer that fails after the wait is over is nobody's any more)
    const answer = await Promise.race([asked, late]);
    if (!answer) return { ok: false, status: null, why: whyNot(Object.assign(new Error('late'), { name: 'TimeoutError' }), limit) };
    if (!answer.good) {
      const reason = refusalReason(answer.text);
      return { ok: false, status: answer.status, why: refusal(answer.status, reason), ...(reason ? { reason } : {}) };
    }
    return { ok: true, status: answer.status, text: answer.text };
  } catch (err) {
    return { ok: false, status: null, why: whyNot(err, limit) };
  } finally {
    clearTimeout(timer);
  }
}

/** What a JSON refusal says is wrong, when it says so ("quotaExceeded"). Empty when it does not say. */
function refusalReason(body: string): string {
  try {
    const error = (JSON.parse(body) as { error?: unknown }).error;
    return clean(typeof error === 'string' ? error : ((error as { errors?: { reason?: string }[] })?.errors?.[0]?.reason ?? ''), 60);
  } catch {
    return '';
  }
}

/** The same, for a source that answers in JSON. */
export async function getJson<T>(deps: ReadDeps, url: string, init: RequestInit = {}): Promise<{ ok: true; body: T } | { ok: false; status: number | null; why: string; reason?: string }> {
  const got = await getText(deps, url, { ...init, headers: { accept: 'application/json', ...(init.headers as Record<string, string> | undefined) } });
  if (!got.ok) return got;
  try {
    return { ok: true, body: JSON.parse(got.text) as T };
  } catch {
    return { ok: false, status: got.status, why: 'answered with something that could not be read' };
  }
}

// ---------- The list of sources ----------

export interface FeedSource {
  name: string;
  url: string;
  lane: Lane;
}

export interface ChannelSource {
  /** The channel's id (it starts with UC): on YouTube open the channel, About, Share, Copy channel ID. */
  id: string;
  name: string;
}

/** config/stream-sources.json: what is read each day. Joel's to edit. */
export interface StreamSources {
  v: 1;
  youtubeChannels: ChannelSource[];
  feeds: FeedSource[];
  bluesky: { queries: string[]; handles: string[] };
  /** The country whose trending searches and most popular videos are read. */
  trendsGeo: string;
  hackerNews: boolean;
  /**
   * Whether YouTube is searched for the day's top three topics. Each search costs 100 quota units, out of
   * the same 10,000 a day the YouTube chat reader lives on (live/chat.ts: a day's units are about four and
   * a half hours of chat), so it is off unless Joel turns it on, and a topic is searched once a day.
   */
  youtubeSearch: boolean;
  /**
   * Why the list is not what the file says: the file is missing or cannot be read, or something written
   * in it could not be used (each such entry is named, with what is wrong with it).
   */
  problem?: string;
}

export const sourcesFile = (repo = repoRoot) => path.join(repo, 'config', 'stream-sources.json');

/** A channel's id as YouTube writes it. */
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
/** How many misspelt entries are named one by one before the rest are only counted. */
const NAMED_AT_MOST = 6;

/**
 * The list as it is used. Anything missing or misspelt in the file is left out rather than guessed at,
 * and `problem` names each entry that was, with what is wrong with it, so it never goes without a word.
 */
export function readSources(raw: unknown): StreamSources {
  const from = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = (value: unknown) => (Array.isArray(value) ? (value as unknown[]) : []);
  /** What Joel wrote, short enough to show him back. */
  const written = (value: unknown) => clean(typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value), 70);
  const wrong: string[] = [];

  const feeds: FeedSource[] = [];
  for (const entry of list(from.feeds) as Record<string, unknown>[]) {
    const url = httpsAddress(entry?.url);
    const name = clean(entry?.name, LIMIT.source);
    const known = entry?.lane === 'drama' || entry?.lane === 'internet' || entry?.lane === 'news';
    if (!url || !name) {
      if (name) wrong.push(`the feed "${name}" is not read: ${written(entry?.url) ? `"${written(entry?.url)}" is not a web address` : 'it has no web address (a "url")'}`);
      else if (url) wrong.push(`the feed at ${url} is not read: it has no name (a "name")`);
      else wrong.push(`the feed ${written(entry) || 'with nothing in it'} is not read: it needs a "name" and a web address (a "url")`);
      continue;
    }
    if (feeds.some((feed) => feed.url === url)) continue; // (the same feed twice is read once)
    // A lane that is not one of the three is read as plain news, which never reaches the games on its own.
    if (!known && entry?.lane !== undefined) wrong.push(`the feed "${name}" is read as news: its lane "${written(entry.lane)}" is not drama, internet or news`);
    feeds.push({ name, url, lane: known ? (entry.lane as Lane) : 'news' });
  }

  const youtubeChannels: ChannelSource[] = [];
  for (const entry of list(from.youtubeChannels) as Record<string, unknown>[]) {
    const given = typeof entry?.id === 'string' ? entry.id.trim() : '';
    // The id itself, or the channel's own address with the id in it. A handle (@name) is not an id, and nothing is looked up to turn it into one.
    const id = CHANNEL_ID.test(given) ? given : (/^https?:\/\/(?:www\.|m\.)?youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})(?:[/?#]|$)/i.exec(given)?.[1] ?? '');
    if (!id) {
      const what = written(given) || clean(entry?.name, LIMIT.source) || written(entry);
      wrong.push(`the channel ${what ? `"${what}"` : 'with nothing in it'} is not read: a channel is listed by its id, which starts with UC and is 24 characters long (on YouTube open the channel, About, Share, Copy channel ID)`);
      continue;
    }
    if (!youtubeChannels.some((channel) => channel.id === id)) youtubeChannels.push({ id, name: clean(entry?.name, LIMIT.source) });
  }

  const bluesky = (from.bluesky && typeof from.bluesky === 'object' ? from.bluesky : {}) as Record<string, unknown>;
  const handles: string[] = [];
  for (const entry of list(bluesky.handles)) {
    const handle = clean(entry, 80).replace(/^@/, '').toLowerCase();
    if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(handle)) {
      if (!handles.includes(handle)) handles.push(handle);
    } else if (written(entry)) wrong.push(`the Bluesky handle "${written(entry)}" is not read: a handle is written like name.bsky.social`);
  }
  const queries = [...new Set(list(bluesky.queries).map((query) => clean(query, 80)).filter(Boolean))].slice(0, 5);
  const geo = clean(from.trendsGeo, 4).toUpperCase();
  const named = wrong.slice(0, NAMED_AT_MOST);
  if (wrong.length > named.length) named.push(`and ${wrong.length - named.length} more like these`);
  return {
    v: 1,
    youtubeChannels: youtubeChannels.slice(0, 40),
    feeds: feeds.slice(0, 40),
    bluesky: { queries, handles: handles.slice(0, 30) },
    trendsGeo: /^[A-Z]{2}$/.test(geo) ? geo : 'US',
    hackerNews: from.hackerNews !== false,
    youtubeSearch: from.youtubeSearch === true,
    ...(named.length ? { problem: `Check config/stream-sources.json: ${named.join('; ')}.` } : {}),
  };
}

/** The list on file. A missing or broken file is an empty list that says so, never a throw. */
export async function loadSources(repo = repoRoot): Promise<StreamSources> {
  const text = await fsp.readFile(sourcesFile(repo), 'utf8').catch(() => null);
  if (text === null) return { ...readSources({ hackerNews: false }), problem: 'config/stream-sources.json is missing, so only the trending searches are read. Bring it back from git.' };
  try {
    return readSources(JSON.parse(text));
  } catch {
    return { ...readSources({ hackerNews: false }), problem: 'config/stream-sources.json cannot be read (it is not valid JSON), so only the trending searches are read. Fix the file, or bring it back from git.' };
  }
}

// ---------- The same thing twice ----------

/** Words that carry no meaning of their own: never part of a name, never what makes two titles the same. */
const SMALL = new Set(
  `a an the and or but nor so yet of in on at by for with without to from into onto over under about after before during between against through as than then is are was were be been being am do does did has have had will would can could should may might must not no yes it its he she they we you i his her their our your my me him them us this that these those there here what why how when where who whom which whose vs v via out up down off if all just now more most very too also only still ever never again amid per while until since because though although`.split(
    ' ',
  ),
);

/** Words a headline capitalises that are not names: they may sit inside a name ("New York"), never be one. */
const WEAK = new Set(
  `new first last next best worst top big bigger biggest breaking live update updated updates official exclusive watch review reviews report reports says said say gets get got makes made make here today tonight yesterday tomorrow week weeks year years day days one two three four five six seven eight nine ten mr mrs ms dr sir president king queen prince princess monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december everything nothing something someone everyone people fans video videos trailer season episode part news opinion analysis explained inside meet meet's how's why's what's ceo cfo coo cto vp ai tv pc vr ev dlc rpg fps mmo gpu cpu api faq diy ipo pr hq ok`.split(
    ' ',
  ),
);

/** Names so wide that two outlets sharing one is not a story. */
const TOO_WIDE = new Set(
  `youtube youtuber youtubers tiktok twitch kick instagram twitter x reddit facebook meta google apple amazon microsoft netflix disney spotify ai openai chatgpt internet us uk usa u.s u.k america american americans britain british england english europe european china chinese russia russian india indian canada canadian australia australian christmas`.split(
    ' ',
  ),
);

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’.&-]*/gu;

/** A text as its words, without possessives or the punctuation that trails them. */
function wordsOf(text: string): string[] {
  return (text.match(WORD) ?? []).map((word) => word.replace(/['’]s$/i, '').replace(/[.'’&-]+$/, '')).filter(Boolean);
}

/** The words of a text that mean something, in lower case. */
function meaningful(text: string): string[] {
  return wordsOf(text)
    .map((word) => word.toLowerCase())
    .filter((word) => !SMALL.has(word));
}

/** What a candidate says in public: its title, and for a post its words. */
const saidBy = (c: Candidate) => (c.kind === 'post' ? (c.text ?? '') : c.title);

function sameWords(a: Set<string>, b: Set<string>): boolean {
  if (a.size < 4 || b.size < 4) return false;
  let both = 0;
  for (const word of a) if (b.has(word)) both += 1;
  return both / (a.size + b.size - both) >= 0.8;
}

/** What the one that stays learns from the one that goes. */
function take(stays: Candidate, goes: Candidate): void {
  if (!stays.summary && goes.summary) stays.summary = goes.summary;
  if (!stays.lane && goes.lane) stays.lane = goes.lane;
  if (goes.vetted) stays.vetted = true;
  // What only a video has is learnt only from another copy of the video: an article at the same address
  // says "no" to being embedded because it is an article, not because the video will not play.
  if (stays.kind === 'video' && goes.kind === 'video') {
    if (!stays.durationSec && goes.durationSec) stays.durationSec = goes.durationSec;
    if (stays.embeddable === 'unknown' && goes.embeddable !== 'unknown') stays.embeddable = goes.embeddable;
    if (goes.music) stays.music = true;
  }
  // A video that may not be played elsewhere can only be linked to, whichever copy said so.
  if (stays.kind === 'video' && stays.embeddable === 'no') stays.rights = 'link-only';
}

/**
 * The candidates with each thing once. Two are the same thing when they have the same address. Two
 * headlines are also the same when they say the same thing in nearly the same words (a wire story two
 * outlets both ran), and two posts when one person wrote the same words twice. Two videos are one only by
 * their address: two channels can each call a video "My Response".
 *
 * The hotter one stays and takes from the other whatever it did not know itself. When a headline and a
 * video share an address (a story that links the video itself), the video is the one that stays, as hot
 * as the hotter of the two, so it can still be offered as a clip. `merged` says which kept candidate each
 * dropped one became.
 */
export function withoutDuplicates(candidates: Candidate[]): { kept: Candidate[]; merged: Map<string, string> } {
  const order = [...candidates].sort((a, b) => b.heat - a.heat || Number(b.vetted) - Number(a.vetted));
  const kept: Candidate[] = [];
  const byAddress = new Map<string, Candidate>();
  const words = new Map<Candidate, Set<string>>();
  const merged = new Map<string, string>();
  const flat = (c: Candidate) => saidBy(c).toLowerCase().replace(/\s+/g, ' ').trim();
  for (const next of order) {
    const address = next.url ? addressKey(next.url) : '';
    const said = new Set(meaningful(saidBy(next)));
    const plain = flat(next);
    const sameSaid = (have: Candidate) =>
      have.kind === next.kind &&
      (next.kind === 'headline' || (next.kind === 'post' && !!next.author && have.author === next.author)) &&
      ((plain !== '' && flat(have) === plain) || sameWords(words.get(have)!, said));
    const twin = kept.find((have) => have.id === next.id) ?? (address ? byAddress.get(address) : undefined) ?? kept.find(sameSaid);
    if (!twin) {
      // (A copy: what a twin adds below must not change the caller's own objects.)
      const mine = { ...next };
      kept.push(mine);
      words.set(mine, said);
      if (address) byAddress.set(address, mine);
      continue;
    }
    if (next.kind === 'video' && twin.kind !== 'video') {
      // The video takes the place of the article that links it, and learns what the article knew.
      const was = { ...twin };
      for (const key of Object.keys(twin)) delete (twin as unknown as Record<string, unknown>)[key];
      Object.assign(twin, next, { heat: Math.max(was.heat, next.heat) });
      words.set(twin, said);
      if (was.id !== twin.id) {
        for (const [from, to] of merged) if (to === was.id) merged.set(from, twin.id);
        merged.set(was.id, twin.id);
      }
      take(twin, was);
    } else take(twin, next);
    merged.set(next.id, twin.id);
  }
  return { kept, merged };
}

// ---------- Names, and what belongs together ----------

interface Name {
  /** The name as it is written. */
  name: string;
  /** Seen written the way only a name is: capitalised in the middle of a plain sentence, or shaped like one ("MrBeast", "GTA 6"). */
  sure: boolean;
  /** The candidates whose public words carry it. */
  ids: Set<string>;
  /** The sources those candidates are from. */
  sources: Set<string>;
  size: number;
}

/** Where a sentence ends: at a full stop (not the one in "St." or "Dr."), and in a headline at a colon, a dash or a bar. */
const SENTENCE = /(?<=[.!?])(?<!\b(?:St|Mr|Mrs|Ms|Dr|Jr|Sr|Mt|Ft|vs|No)\.)\s+|\s+[-–—|]\s+|:\s+/;
/** Where a name cannot run on inside a sentence. */
const PAUSE = /[,;()[\]"“”«»]+/;
/** The small words that sit inside a name between two of its capitals. */
const JOINS = new Set(['of', 'the', 'de', 'del', 'la']);

const isUpper = (word: string) => /^\p{Lu}/u.test(word);
const isNumber = (word: string) => /^\d[\d.,]*$/.test(word);
/** Written the way only a name is: a capital inside it, or letters and digits together. */
const isShaped = (word: string) => /.\p{Lu}/u.test(word) || (/\d/.test(word) && /\p{L}/u.test(word));

/**
 * The names in a set of candidates: runs of up to three capitalised words, with which candidates say each.
 *
 * A headline may capitalise every word, so a capital alone proves nothing. A name is taken as sure only
 * where the writing shows it: capitalised in the middle of a sentence written in plain case (a title, a
 * post or a feed's own description), or shaped like a name. A capitalised word seen only in headline case
 * is counted but never trusted on its own. One word is trusted only where it stood by itself, so part of
 * a longer name ("Virginia" in "West Virginia", "Game" in "The Game Awards") is not taken for a name.
 */
function namesIn(candidates: Candidate[]): Map<string, Name> {
  const names = new Map<string, Name>();
  /** One word of a run: `first` when it opens its sentence, `joins` when it is the small word inside a name. */
  type Part = { word: string; first: boolean; joins: boolean };
  const note = (run: Part[], plainCase: boolean, shouting: boolean, from: Candidate | null) => {
    const lettered = run.filter((p) => !p.joins && !isNumber(p.word)).length;
    for (let start = 0; start < run.length; start++) {
      for (let size = 1; size <= 5 && start + size <= run.length; size++) {
        const part = run.slice(start, start + size);
        if (part[0]!.joins || part[size - 1]!.joins) continue;
        const named = part.filter((p) => !p.joins);
        if (named.length > 3) break;
        const words = part.map((p) => p.word);
        const lower = words.map((word) => word.toLowerCase());
        // A name neither starts on a number nor ends on a headline word, and is not made of them alone.
        if (isNumber(words[0]!) || WEAK.has(lower[size - 1]!) || named.every((p) => WEAK.has(p.word.toLowerCase()) || isNumber(p.word))) continue;
        // ("President of France" is a post, not a name.)
        if (named.length < size && WEAK.has(lower[0]!)) continue;
        if (size === 1 && words[0]!.length < 2) continue;
        const shaped = !shouting && named.every((p) => isShaped(p.word) || isNumber(p.word)) && named.some((p) => isShaped(p.word));
        // One word is a name only where it stood alone: "Virginia" inside "West Virginia" is not one.
        const alone = named.length > 1 || lettered === 1;
        const sure = shaped || (plainCase && alone && (!part[0]!.first || named.length >= 2));
        const key = lower.join(' ');
        const have = names.get(key) ?? { name: words.join(' '), sure: false, ids: new Set<string>(), sources: new Set<string>(), size: named.length };
        if (sure && !have.sure) {
          have.sure = true;
          have.name = words.join(' ');
        }
        if (from) {
          have.ids.add(from.id);
          have.sources.add(from.source);
        }
        names.set(key, have);
      }
    }
  };
  const read = (text: string, from: Candidate | null) => {
    // Each sentence, and each part of a headline either side of a colon or a dash, starts with a capital whatever it is.
    for (const sentence of text.split(SENTENCE)) {
      const words = wordsOf(sentence);
      const letters = words.filter((word, at) => at > 0 && /^\p{L}/u.test(word) && !SMALL.has(word.toLowerCase()));
      const capital = letters.filter((word) => isUpper(word) || isShaped(word)).length;
      const plainCase = letters.length >= 2 && capital / letters.length < 0.7;
      const all = words.filter((word) => /\p{L}{2}/u.test(word));
      const shouting = all.length >= 2 && all.filter((word) => word === word.toUpperCase()).length / all.length >= 0.6;
      let seen = 0;
      // A name does not run across a comma, a bracket or a quotation mark ("Barcelona, Madrid and Chelsea" is three).
      for (const stretch of sentence.split(PAUSE)) {
        const tokens = (stretch.match(WORD) ?? []).map((raw) => ({ word: raw.replace(/['’]s$/i, '').replace(/[.'’&-]+$/, ''), owns: /['’]s?$/i.test(raw) })).filter((token) => token.word);
        const isName = (token: { word: string } | undefined) => !!token && (isUpper(token.word) || isShaped(token.word)) && !SMALL.has(token.word.toLowerCase());
        const isJoin = (token: { word: string } | undefined) => !!token && JOINS.has(token.word.toLowerCase());
        let run: Part[] = [];
        const end = () => {
          if (run.length) note(run, plainCase, shouting, from);
          run = [];
        };
        tokens.forEach((token, at) => {
          if (isName(token) || (isNumber(token.word) && run.length > 0)) run.push({ word: token.word, first: seen + at === 0, joins: false });
          // "Sonic the Hedgehog", "Lord of the Rings": a small word between two capitals is inside the name.
          else if (run.length > 0 && isJoin(token) && (isName(tokens[at + 1]) || (isJoin(tokens[at + 1]) && isName(tokens[at + 2])))) run.push({ word: token.word.toLowerCase(), first: false, joins: true });
          else end();
          // "Trump's Nvidia stock" is two names, and a headline in capitals is not one long one.
          if ((token.owns && !run.at(-1)?.joins) || run.filter((p) => !p.joins).length >= 5) end();
        });
        end();
        seen += tokens.length;
      }
    }
  };
  for (const c of candidates) {
    if (c.kind === 'topic') continue; // (a search term is written in no case at all)
    read(saidBy(c), c);
    // A description proves a name is a name; it is not counted as the candidate saying it.
    if (c.summary) read(c.summary, null);
  }
  return names;
}

/** Whether a text speaks of a search term or a topic: every word of it that means something is there. */
function speaksOf(text: string, term: string): boolean {
  const wanted = meaningful(term);
  if (!wanted.length || wanted.join('').length < 3) return false;
  const have = new Set(meaningful(text));
  return wanted.every((word) => have.has(word));
}

/** Whether a text carries a name, word for word and in order. */
function carries(text: string, name: string): boolean {
  const wanted = wordsOf(name).map((word) => word.toLowerCase());
  const have = wordsOf(text).map((word) => word.toLowerCase());
  if (!wanted.length) return false;
  for (let at = 0; at + wanted.length <= have.length; at++) if (wanted.every((word, i) => have[at + i] === word)) return true;
  return false;
}

/** Whether a candidate is about one of the topics on file: it names the topic, two of its names, or one name of several words. */
function about(c: Candidate, trend: Trend): boolean {
  const said = saidBy(c);
  if (speaksOf(said, trend.topic)) return true;
  const named = trend.things.filter((thing) => carries(said, thing));
  return named.length >= 2 || named.some((thing) => wordsOf(thing).length >= 2);
}

/** Up to `most` names that at least two of these candidates say, the most said first, a longer name before the part of it. */
function sharedNames(names: Map<string, Name>, ids: Set<string>, most: number): string[] {
  const shared = [...names.entries()]
    .map(([key, name]) => ({ key, name, said: [...name.ids].filter((id) => ids.has(id)).length }))
    .filter((entry) => entry.name.sure && entry.said >= 2)
    .sort((a, b) => b.name.size - a.name.size || b.said - a.said || a.key.localeCompare(b.key));
  const picked: typeof shared = [];
  for (const entry of shared) {
    // "Swift" where "Taylor Swift" is already in, said no more often than it: the same name, shorter.
    if (picked.some((have) => ` ${have.key} `.includes(` ${entry.key} `) && entry.said <= have.said + 1)) continue;
    picked.push(entry);
  }
  return picked
    .sort((a, b) => b.said - a.said || b.name.size - a.name.size || a.key.localeCompare(b.key))
    .slice(0, most)
    .map((entry) => entry.name.name);
}

/** A topic of the day: what it is, what happened, the names in it, and the candidates that are about it, hottest first. */
export interface TopicGroup {
  topic: string;
  what: string;
  things: string[];
  ids: string[];
}

const GROUPS_AT_MOST = 24;
const SHARED_GROUPS_AT_MOST = 12;
const IDS_AT_MOST = 12;

/**
 * What belongs together. A group is made around each of this week's topics already on file that today's
 * candidates speak of, around each trending search (with the headlines Google linked to it and anything
 * else that names it), and around a name two different sources both carry in their headlines. A group's
 * `what` is its first linked headline, and its `things` are the term and up to six names its titles repeat.
 * The hottest groups come first, those two sources agree on before those only one has.
 */
export function groupCandidates(candidates: Candidate[], kept: Trend[] = [], linked: Map<string, string[]> = new Map()): TopicGroup[] {
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const names = namesIn(candidates);
  const unique = (list: string[]) => list.filter((thing, at) => thing && list.findIndex((other) => other.toLowerCase() === thing.toLowerCase()) === at);
  interface Draft {
    topic: string;
    ids: Set<string>;
    /** The headlines the source itself linked, in its order: the first is what happened. */
    first: string[];
    things: string[];
    what: string;
  }
  const drafts: Draft[] = [];

  // This week's topics on file that today's feeds are still speaking of.
  for (const trend of kept) {
    const ids = new Set(candidates.filter((c) => c.kind !== 'topic' && about(c, trend)).map((c) => c.id));
    if (ids.size) drafts.push({ topic: clean(trend.topic, 60), ids, first: [], things: trend.things.map((thing) => clean(thing, 50)), what: clean(trend.what, 220) });
  }

  // What people are searching for today.
  for (const topic of candidates.filter((c) => c.kind === 'topic' && c.origin.from === 'trends')) {
    const term = topic.title;
    const own = (linked.get(term.toLowerCase()) ?? []).filter((id) => byId.has(id));
    const ids = new Set([topic.id, ...own, ...candidates.filter((c) => c.kind !== 'topic' && speaksOf(saidBy(c), term)).map((c) => c.id)]);
    // The term as its headlines write it ("Taylor Swift" for "taylor swift"), when they do.
    const written = names.get(wordsOf(term).join(' ').toLowerCase());
    const shown = written?.sure ? written.name : term;
    // The same story as a topic on file: one group, not two.
    const same = drafts.find((draft) => speaksOf(`${draft.topic} ${draft.things.join(' ')}`, term));
    if (same) {
      for (const id of ids) same.ids.add(id);
      same.first.push(...own);
      same.things.push(shown);
      continue;
    }
    drafts.push({ topic: clean(shown, 60), ids, first: own, things: [shown], what: clean(topic.summary, 220) });
  }

  // A name two sources both carry, that no group above already covers.
  const grouped = new Set(drafts.flatMap((draft) => [...draft.ids]));
  const carried = [...names.entries()].filter(([key, name]) => name.sure && name.sources.size >= 2 && !TOO_WIDE.has(key) && name.ids.size <= 15);
  const shared = carried
    // "Swift" where "Taylor Swift" is carried by most of the same headlines: the longer one is the name.
    .filter(([key, name]) => !carried.some(([longer, other]) => other.size > name.size && ` ${longer} `.includes(` ${key} `) && other.ids.size >= name.ids.size * 0.6))
    .map(([key, name]) => ({ key, name, heat: Math.max(...[...name.ids].map((id) => byId.get(id)?.heat ?? 0)) }))
    // The name the most sources carry first.
    .sort((a, b) => b.name.sources.size - a.name.sources.size || b.name.ids.size - a.name.ids.size || b.name.size - a.name.size || b.heat - a.heat || a.key.localeCompare(b.key));
  let made = 0;
  for (const { name } of shared) {
    if (made >= SHARED_GROUPS_AT_MOST) break;
    const fresh = [...name.ids].filter((id) => !grouped.has(id));
    const sources = new Set(fresh.map((id) => byId.get(id)!.source));
    // Mostly covered already (by a topic, or by the longer name this one is part of): nothing new to say.
    if (fresh.length < 2 || sources.size < 2 || fresh.length < name.ids.size * 0.6) continue;
    drafts.push({ topic: clean(name.name, 60), ids: new Set(name.ids), first: [], things: [name.name], what: '' });
    for (const id of name.ids) grouped.add(id);
    made += 1;
  }

  const groups = drafts.map((draft) => {
    const members = [...draft.ids].map((id) => byId.get(id)!).sort((a, b) => b.heat - a.heat);
    const happened = [...draft.first.map((id) => byId.get(id)!), ...members].find((c) => c.kind === 'headline') ?? members.find((c) => c.kind !== 'topic');
    const sources = new Set(members.filter((c) => c.kind !== 'topic').map((c) => c.source)).size;
    return {
      group: {
        topic: draft.topic,
        what: happened ? happened.title : draft.what,
        things: unique([...draft.things, ...sharedNames(names, draft.ids, 6)]).slice(0, 14),
        ids: members.slice(0, IDS_AT_MOST).map((c) => c.id),
      },
      agreed: sources >= 2 ? 1 : 0,
      heat: members[0]?.heat ?? 0,
    };
  });
  return groups
    .sort((a, b) => b.agreed - a.agreed || b.heat - a.heat || a.group.topic.localeCompare(b.group.topic))
    .slice(0, GROUPS_AT_MOST)
    .map((entry) => entry.group);
}

// ---------- The day's file ----------

export interface SourceReport {
  /**
   * Which reader: "trends", "news-rss", "youtube-rss", "youtube-api", "hackernews", "bluesky", "kept-topics"
   * for the topics already on file, and "config" when something in the list of sources could not be used.
   */
  name: string;
  /** used: it gave something. unavailable: it gave nothing, and `detail` says why. stale: it answered, with nothing from this week. */
  state: 'used' | 'unavailable' | 'stale';
  detail: string;
  at: string;
}

/** A YouTube search already made for a day: the topic searched, when, and the ids of the candidates it found. */
export interface SearchMade {
  topic: string;
  at: string;
  ids: string[];
}

export interface TopicsFile {
  v: 1;
  /** The day it is for (YYYY-MM-DD, Joel's own day). */
  day: string;
  /** When it was gathered. */
  at: string;
  sources: SourceReport[];
  groups: TopicGroup[];
  /** Everything found, hottest first. */
  candidates: Candidate[];
  /**
   * The YouTube searches made for this day, when Joel has them turned on. A search costs 100 quota units,
   * so a later gathering the same day uses what an earlier one found for a topic and does not ask again.
   */
  searched?: SearchMade[];
}

const CANDIDATES_AT_MOST = 400;

/** Whether a text names a day (YYYY-MM-DD) the calendar has: "2026-13-45" is shaped like a day and is not one. */
export function isDay(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day)) return false;
  const at = Date.parse(`${day}T12:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === day;
}

/** The day it is for Joel (YYYY-MM-DD). The same day the producer's batches use (dayOf in production/showrunner.ts), worked out here so the games can read this file without the producer reading itself. */
export function localDay(now: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export const topicsFile = (day: string, projects = projectsDir) => path.join(projects, '_stream', 'topics', `${day}.json`);

/** A day's file, or null when there is none, it cannot be read, or the day is not a day. */
export async function readTopics(day: string, projects = projectsDir): Promise<TopicsFile | null> {
  if (!isDay(day)) return null;
  try {
    const raw = JSON.parse(await fsp.readFile(topicsFile(day, projects), 'utf8')) as TopicsFile;
    if (raw?.v !== 1 || !Array.isArray(raw.candidates) || !Array.isArray(raw.groups) || !Array.isArray(raw.sources) || typeof raw.at !== 'string') return null;
    return raw;
  } catch {
    return null;
  }
}

/** Whether something read back from a day's file is a candidate, whole enough to be used again. */
function isCandidate(raw: unknown): raw is Candidate {
  const c = raw as Candidate | null;
  return (
    !!c &&
    typeof c === 'object' &&
    typeof c.id === 'string' &&
    ['video', 'post', 'headline', 'topic'].includes(c.kind) &&
    typeof c.title === 'string' &&
    typeof c.source === 'string' &&
    typeof c.publishedAt === 'string' &&
    typeof c.heat === 'number' &&
    !!c.origin &&
    typeof c.origin.from === 'string'
  );
}

/** The searches a day's file says were made, with anything not shaped like one left out. */
function searchesIn(file: TopicsFile | null): SearchMade[] {
  const made: SearchMade[] = [];
  for (const entry of Array.isArray(file?.searched) ? file.searched : []) {
    const topic = clean(entry?.topic, 80);
    if (topic && Array.isArray(entry?.ids)) made.push({ topic, at: clean(entry.at, 40), ids: entry.ids.filter((id) => typeof id === 'string') });
  }
  return made;
}

/**
 * The topics on file as they can be used: each with its name and its list of names. Whatever is on file
 * that is not shaped like a topic is left out and counted, so one bad entry never stops the day's file.
 */
function usableTopics(raw: unknown): { topics: Trend[]; dropped: number } {
  if (!Array.isArray(raw)) return { topics: [], dropped: raw === undefined || raw === null ? 0 : 1 };
  const topics: Trend[] = [];
  for (const entry of raw as (Partial<Trend> | null)[]) {
    const topic = clean(entry?.topic, 60);
    if (!topic || !Array.isArray(entry?.things)) continue;
    topics.push({ topic, what: clean(entry.what, 220), argued: clean(entry.argued, 220), things: entry.things.map((thing) => clean(thing, 50)).filter(Boolean) });
  }
  return { topics, dropped: raw.length - topics.length };
}

export interface GatherDeps extends ReadDeps {
  projects?: string;
  /** The day the file is for: today unless the night before is preparing tomorrow. */
  day?: string;
  /** The YouTube Data API key. Left out, it is read from YOUTUBE_API_KEY; null means there is none. */
  youtubeKey?: string | null;
  /** This week's topics already on file (trends.ts keeps them). Reading them costs nothing. */
  kept?: (now: number) => Promise<Trend[]>;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** A reader's run, with a throw inside it turned into the reason it gave nothing. */
async function safely<T extends ReadResult>(run: () => Promise<T>, empty: T): Promise<T> {
  try {
    return await run();
  } catch (err) {
    return { ...empty, candidates: [], problem: `stopped on an error (${err instanceof Error ? err.message : String(err)})` };
  }
}

/**
 * Read every source for a day and write projects/_stream/topics/<day>.json.
 *
 * Free: public feeds only, and the YouTube Data API on its free quota when there is a key. Every source
 * can be down and the file is still written, with no candidates and each source's reason. Run again the
 * same day it writes the file again from what the sources say now.
 */
export async function gather(config: StreamSources, deps: GatherDeps = {}): Promise<TopicsFile> {
  const now = deps.now ?? Date.now();
  const at = new Date(now).toISOString();
  const day = isDay(deps.day) ? deps.day : localDay(now);
  const projects = deps.projects ?? projectsDir;
  const reading: ReadDeps = { fetch: deps.fetch, now, timeoutMs: deps.timeoutMs };
  const key = deps.youtubeKey === undefined ? (youtubeKey() ?? null) : deps.youtubeKey;
  const nothing: ReadResult = { candidates: [] };
  const sources: SourceReport[] = [];
  const report = (name: string, state: SourceReport['state'], detail: string) => sources.push({ name, state, detail, at });
  /** used when it gave something from this week, stale when all it gave is older, unavailable (with the reason) when it gave nothing. */
  const recent = (found: Candidate[]) => found.filter((c) => now - Date.parse(c.publishedAt) < KEEP_FOR_MS);
  const newest = (found: Candidate[]) => found.map((c) => c.publishedAt).sort().at(-1)?.slice(0, 10) ?? '';

  const [trends, feeds, channels, hackerNews, bluesky, onFile] = await Promise.all([
    safely(() => readTrends({ geo: config.trendsGeo }, reading), nothing),
    Promise.all(config.feeds.map((feed) => safely(() => readNews(feed, reading), nothing))),
    Promise.all(config.youtubeChannels.map((channel) => safely(() => readChannel(channel, reading), nothing))),
    config.hackerNews ? safely(() => readHackerNews({}, reading), nothing) : Promise.resolve(null),
    safely(() => readBluesky(config.bluesky, reading), nothing),
    // (Whatever is on file, and whatever goes wrong reading it, is one line in the day's file and never a throw.)
    (async (): Promise<unknown> => (deps.kept ?? keptTrends)(now))().catch(() => 'could not be read'),
  ]);
  const { topics: kept, dropped } = usableTopics(onFile);

  if (config.problem) report('config', 'unavailable', config.problem);

  // What people are searching for.
  const trendTopics = recent(trends.candidates).filter((c) => c.kind === 'topic').length;
  if (trendTopics) report('trends', 'used', `${plural(trendTopics, 'trending search', 'trending searches')} in ${config.trendsGeo} with ${plural(recent(trends.candidates).length - trendTopics, 'linked headline')}.`);
  else if (trends.candidates.length) report('trends', 'stale', `Google Trends answered, but its newest search is from ${newest(trends.candidates)}.`);
  else report('trends', 'unavailable', `Google Trends ${trends.problem ?? 'answered with no trending searches'}.`);

  // The publishers' feeds, each its own request: one down leaves the others.
  const several = (what: string, listed: { name: string }[], results: ReadResult[], none: string) => {
    const name = what === 'feed' ? 'news-rss' : 'youtube-rss';
    if (!listed.length) return report(name, 'unavailable', none);
    const down = results.flatMap((result, i) => (result.problem ? [`${listed[i]!.name || 'one with no name'} (${result.problem})`] : []));
    const found = results.flatMap((result) => result.candidates);
    const fresh = recent(found).length;
    const answered = results.filter((result) => !result.problem).length;
    const things = what === 'feed' ? 'headline' : 'video';
    const inThem = listed.length === 1 ? 'in it' : 'in them';
    if (fresh) report(name, 'used', `${answered} of ${plural(listed.length, what)} answered with ${plural(fresh, things)} from this week.${down.length ? ` Not read: ${down.join('; ')}.` : ''}`);
    else if (found.length) report(name, 'stale', `${answered} of ${plural(listed.length, what)} answered, but nothing ${inThem} is from this week (the newest is from ${newest(found)}).${down.length ? ` Not read: ${down.join('; ')}.` : ''}`);
    else report(name, 'unavailable', answered ? `${answered} of ${plural(listed.length, what)} answered, with nothing ${inThem}.${down.length ? ` Not read: ${down.join('; ')}.` : ''}` : `None of the ${plural(listed.length, what)} could be read: ${down.join('; ')}.`);
  };
  several('feed', config.feeds, feeds, 'No feed is being read: config/stream-sources.json lists none that can be used. Each needs a name and a web address.');
  several('channel', config.youtubeChannels, channels, 'No YouTube channel is being read: config/stream-sources.json lists none that can be used. Add the ones you react to, each by its channel id: on YouTube open the channel, About, Share, Copy channel ID.');

  // Lengths, whether each video can be embedded, and what is most watched: only with a key, and only quota.
  // Only this week's videos are asked about (an older one is not kept), the newest first, because YouTube
  // is asked about a couple of hundred at most.
  const channelVideos = recent(channels.flatMap((result) => result.candidates));
  const wanted = [...new Set([...channelVideos].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).flatMap((c) => (c.embed ? [c.embed.videoId] : [])))];
  const looked = await safely(() => readYouTubeApi({ videoIds: wanted.slice(0, LOOK_UP_AT_MOST), geo: config.trendsGeo }, { ...reading, key }), { candidates: [], facts: {} as Record<string, VideoFacts>, units: 0 });

  if (hackerNews === null) report('hackernews', 'unavailable', 'Turned off in config/stream-sources.json (hackerNews).');
  else if (recent(hackerNews.candidates).length) report('hackernews', 'used', `${plural(recent(hackerNews.candidates).length, 'story', 'stories')} from the front page of Hacker News.`);
  else report('hackernews', 'unavailable', `Hacker News ${hackerNews.problem ?? 'answered with no stories'}.`);

  if (recent(bluesky.candidates).length) report('bluesky', 'used', `${plural(recent(bluesky.candidates).length, 'post')} from Bluesky.${bluesky.problem ? ` Not read: ${bluesky.problem}.` : ''}`);
  else if (bluesky.candidates.length) report('bluesky', 'stale', `Bluesky answered, but nothing in it is from this week (the newest post is from ${newest(bluesky.candidates)}).`);
  else report('bluesky', 'unavailable', `Bluesky: ${bluesky.problem ?? 'nothing was found'}.`);

  // Everything found, with what YouTube said about each video written onto it.
  const withFacts = (found: Candidate[], facts: Record<string, VideoFacts>) =>
    found.map((c) => {
      const known = c.embed ? facts[c.embed.videoId] : undefined;
      if (!known) return c;
      const embeddable: Embeddable = known.embeddable === undefined ? c.embeddable : known.embeddable ? 'yes' : 'no';
      return { ...c, embeddable, rights: embeddable === 'no' ? ('link-only' as const) : c.rights, ...(known.durationSec ? { durationSec: known.durationSec } : {}), ...(known.music ? { music: true } : {}) };
    });
  const all = recent(withFacts([...trends.candidates, ...feeds.flatMap((result) => result.candidates), ...channelVideos, ...looked.candidates, ...(hackerNews?.candidates ?? []), ...bluesky.candidates], looked.facts));

  /** Which candidates each trending search came with, by the kept candidate each has become. */
  const group = (found: Candidate[]) => {
    const { kept: once, merged } = withoutDuplicates(found);
    const linked = new Map<string, string[]>();
    for (const c of found) {
      if (c.origin.from !== 'trends' || c.kind === 'topic' || !c.origin.id) continue;
      const term = c.origin.id.toLowerCase();
      linked.set(term, [...(linked.get(term) ?? []), merged.get(c.id) ?? c.id]);
    }
    const sorted = once.sort((a, b) => b.heat - a.heat || a.id.localeCompare(b.id)).slice(0, CANDIDATES_AT_MOST);
    return { candidates: sorted, groups: groupCandidates(sorted, kept, linked) };
  };
  let made = group(all);

  // A YouTube search for the day's three biggest topics. Each search is 100 quota units out of the same
  // 10,000 a day the YouTube chat reader lives on, so it is made only when Joel turned it on, and a topic
  // is searched once a day: what an earlier gathering today found for it is used again.
  let searched: Awaited<ReturnType<typeof searchYouTube>> | null = null;
  const searchFor = made.groups.slice(0, 3).map((g) => g.topic);
  const searches: SearchMade[] = [];
  let again = 0;
  if (config.youtubeSearch && key && searchFor.length) {
    const earlier = await readTopics(day, projects);
    const before = searchesIn(earlier);
    const had = (topic: string) => before.find((search) => search.topic.toLowerCase() === topic.toLowerCase());
    const found: Candidate[] = [];
    for (const topic of searchFor) {
      const search = had(topic);
      if (!search) continue;
      searches.push(search);
      found.push(...earlier!.candidates.filter((c) => isCandidate(c) && search.ids.includes(c.id)));
      again += 1;
    }
    const fresh = searchFor.filter((topic) => !had(topic));
    if (fresh.length) {
      const got = (searched = await safely(() => searchYouTube({ topics: fresh, geo: config.trendsGeo }, { ...reading, key }), { candidates: [], units: 0, found: [] }));
      found.push(...got.candidates);
      // (A topic whose search failed is not noted, so the next gathering asks again.)
      for (const hit of got.found) searches.push({ topic: hit.topic, at, ids: [...new Set(got.candidates.filter((c) => c.embed && hit.videoIds.includes(c.embed.videoId)).map((c) => c.id))] });
    }
    if (recent(found).length) made = group([...all, ...recent(found)]);
  }

  const units = looked.units + (searched?.units ?? 0);
  const fromApi = made.candidates.filter((c) => c.origin.from === 'youtube-api').length;
  // Counted from what is in the file: the listed channels' videos YouTube said something about, and those it did not.
  const ours = made.candidates.filter((c) => c.origin.from === 'youtube-rss' && c.embed);
  const knownOf = ours.filter((c) => looked.facts[c.embed!.videoId]).length;
  const unknown = ours.length - knownOf;
  if (!key) report('youtube-api', 'unavailable', 'There is no YOUTUBE_API_KEY in .env, so the length of a video and whether it can be embedded are not known, and YouTube\'s most popular videos are not read. The key is free.');
  else if (looked.problem && !knownOf && !fromApi) report('youtube-api', 'unavailable', `YouTube ${looked.problem}.`);
  else {
    const said = [`YouTube gave the length and embedding of ${plural(knownOf, 'video')} and ${plural(fromApi, 'more video')} to choose from`];
    if (config.youtubeSearch) {
      if (searched) said.push(`searched for ${plural(searchFor.length - again, 'topic')}`);
      if (again) said.push(`used today's earlier search for ${plural(again, 'topic')} again`);
      if (!searched && !again) said.push('searched for nothing (there was no topic to search for)');
    }
    const missing = unknown ? ` The length and embedding of ${plural(unknown, 'video')} from your channels ${unknown === 1 ? 'is' : 'are'} not known${wanted.length > LOOK_UP_AT_MOST ? `: YouTube is asked about the ${LOOK_UP_AT_MOST} newest only` : ''}.` : '';
    const wrong = [looked.problem, searched?.problem].filter(Boolean).join('; ');
    report('youtube-api', 'used', `${said.join(', and ')}.${missing} It costs quota, not money: about ${units} of the 10,000 units a day that the YouTube chat reader also uses.${wrong ? ` Not read: ${wrong}.` : ''}`);
  }

  const riding = kept.filter((trend) => made.groups.some((g) => g.topic === clean(trend.topic, 60))).length;
  const leftOut = dropped ? ` ${plural(dropped, 'more entry', 'more entries')} on file ${dropped === 1 ? 'is' : 'are'} not written as a topic with its names, and ${dropped === 1 ? 'was' : 'were'} left out.` : '';
  if (kept.length) report('kept-topics', 'used', `${plural(kept.length, 'topic')} on file from the last search for this week's topics; today's feeds speak of ${riding} of them.${leftOut}`);
  else if (dropped) report('kept-topics', 'unavailable', 'What is on file from the last search for this week\'s topics (projects/_plan/trends.json) cannot be used: it is not a list of topics with their names. Nothing else is affected, and the next search for this week\'s topics writes that file again.');
  else report('kept-topics', 'unavailable', 'No topics from a search are on file from the last week.');

  const file: TopicsFile = { v: 1, day, at, sources, groups: made.groups, candidates: made.candidates, ...(searches.length ? { searched: searches } : {}) };
  const target = topicsFile(day, projects);
  await fsp.mkdir(path.dirname(target), { recursive: true });
  // Written whole, through a temporary file, so a crash mid-write leaves the last good file.
  const part = `${target}.${randomBytes(3).toString('hex')}.part`;
  await fsp.writeFile(part, JSON.stringify(file, null, 2));
  await fsp.rename(part, target);
  return file;
}

// ---------- The same topics, for the games ----------

/**
 * Things a game is not made of, whatever the feeds are full of. The rule is the one the searched topics
 * follow (trends.ts tells the search model to leave out "deaths, disasters, wars, crimes and trials, abuse,
 * illness, elections and party politics"). The search model judges that for itself; here there is no
 * model, so the words are spelt out, one line per kind.
 */
const NOT_A_GAME = new RegExp(
  `\\b(${[
    'dead|dies|died|deaths?|killed|kills|killing|murder\\w*|suicide|overdose\\w*|funeral|obituary|victims?',
    'earthquake|hurricane|tornado|tsunami|wildfires?|famine|crash',
    'war|airstrikes?|missiles?|troops|ceasefire|invasion|hostages?|bombing|shooting|stabbing|stabbed|terror\\w*',
    'rape|assault|abuse|trial|convict\\w*|sentenc\\w*|lawsuit|sues|sued|arrest\\w*|charged (?:with|in|over)|indict\\w*|guilty|sexual\\w*|trafficking|kidnap\\w*|police',
    'cancer|hospitali[sz]ed|diagnosed',
    'election\\w*|senate|congress|parliament|republicans?|democrats?|supreme court|white house|tariffs?|impeach\\w*|lawmakers?',
  ].join('|')})\\b`,
  'i',
);

/**
 * Whether a topic is hard news and nothing else: a feed Joel tagged as news carries it, and nothing of
 * the kind friends argue about for fun does (no feed tagged drama or internet, no video from a channel
 * he listed, no post by a handle he listed).
 */
function newsOnly(members: Candidate[]): boolean {
  const fun = members.some((c) => c.lane === 'drama' || c.lane === 'internet' || (c.vetted === true && (c.origin.from === 'youtube-rss' || c.origin.from === 'bluesky')));
  return !fun && members.some((c) => c.lane === 'news');
}

/**
 * The day's topic groups as this week's topics for the games, free: each group a Trend with nothing said
 * about what people are split on (no feed says that). Null when nothing was gathered for the day, what
 * was gathered is more than a day and a half old, or the day is not a day. A day with no file of its own
 * uses the day before's while that is still fresh, so topics gathered the evening before serve the
 * morning's games.
 *
 * Not every group is given to the games. One is left out when its name, what happened, or the headline
 * or description of anything in it speaks of a death, a disaster, a war, a crime, an illness or party
 * politics, and when only the news carries it (see newsOnly). The day's file itself hides nothing: the
 * stream's planner reads all of it and leaves out what it leaves out by its own list.
 */
export async function freeTrends(day: string, opts: { projects?: string; now?: number } = {}): Promise<{ at: string; trends: Trend[]; from: 'free feeds' } | null> {
  if (!isDay(day)) return null;
  const now = opts.now ?? Date.now();
  const projects = opts.projects ?? projectsDir;
  const dayBefore = new Date(Date.parse(`${day}T12:00:00Z`) - 24 * 3_600_000).toISOString().slice(0, 10);
  const file = (await readTopics(day, projects)) ?? (await readTopics(dayBefore, projects));
  if (!file) return null;
  const age = now - Date.parse(file.at);
  if (!Number.isFinite(age) || age >= FRESH_FOR_MS) return null;
  const byId = new Map(file.candidates.filter(isCandidate).map((c) => [c.id, c]));
  const trends: Trend[] = [];
  for (const group of file.groups) {
    const topic = clean(group?.topic, 60);
    const what = clean(group?.what, 220);
    const things = (Array.isArray(group?.things) ? group.things : []).map((thing) => clean(thing, 50)).filter(Boolean).slice(0, 14);
    if (!topic || !things.length) continue;
    const members = (Array.isArray(group?.ids) ? group.ids : []).flatMap((id) => byId.get(id) ?? []);
    // (Each text on its own: two words of the rule never meet across two headlines.)
    if ([topic, what, ...members.flatMap((c) => [c.title, clean(c.summary, LIMIT.summary)])].some((text) => NOT_A_GAME.test(text))) continue;
    if (newsOnly(members)) continue;
    trends.push({ topic, what, argued: '', things });
  }
  return { at: file.at, trends, from: 'free feeds' };
}
