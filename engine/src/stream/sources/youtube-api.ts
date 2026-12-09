import { env } from '../../env.js';
import { candidate, clean, getJson, READ_LIMIT_MS, type Candidate, type ReadDeps, type ReadResult } from '../candidates.js';
import { unescapeXml } from './news-rss.js';

/**
 * What only YouTube itself can say about a video: how long it is, whether it may be played on another
 * site, and what is most watched in a country right now. Asked of the YouTube Data API, and only when
 * there is a YOUTUBE_API_KEY in .env (the same key the chat reader uses, see live/chat.ts). Without one
 * nothing is asked, and lengths and embedding stay unknown.
 *
 * It costs quota, not money: a key has 10,000 units a day for free, and they are the same units the
 * YouTube chat reader uses while a stream is on (live/chat.ts). A look-up of up to fifty videos is 1 unit
 * and the most-popular chart is 1. A search is 100, so the search for the day's three biggest topics (300,
 * plus 1 to look the results up) happens only when Joel turns youtubeSearch on in
 * config/stream-sources.json. A day is about 3 units without the search and about 305 with it.
 *
 * Each reading has one time limit for all of it (six seconds), however many requests it takes: the
 * requests that do not depend on each other go out together, and one that has to wait for another gets
 * only the time that is left.
 *
 * The key goes in a header, never in the address, so it cannot end up in a log line or an error.
 */

const API = 'https://www.googleapis.com/youtube/v3';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const POPULAR = 25;
const PER_SEARCH = 5;
/** How many videos YouTube is asked about in one reading: four requests of fifty. The caller sends the newest first. */
export const LOOK_UP_AT_MOST = 200;
/** With less time than this left, a request would not get its answer back, so it is not made. */
const LEAST_MS = 250;
/** YouTube's own category for music. */
const MUSIC = '10';

/** The key in .env, or undefined when there is none. */
export const youtubeKey = () => env('YOUTUBE_API_KEY');

/** What YouTube says about one video. */
export interface VideoFacts {
  durationSec?: number;
  embeddable?: boolean;
  /** Filed under Music by its uploader. */
  music?: boolean;
}

export interface ApiDeps extends ReadDeps {
  /** The key. Left out, it is read from YOUTUBE_API_KEY; null means there is none. */
  key?: string | null;
}

interface Video {
  id?: string | { videoId?: string };
  snippet?: { title?: string; channelTitle?: string; publishedAt?: string; description?: string; categoryId?: string; liveBroadcastContent?: string };
  contentDetails?: { duration?: string };
  status?: { embeddable?: boolean; privacyStatus?: string };
}

/** "PT4M13S" as seconds. 0 when it is not a length (a live stream has none yet). */
export function secondsOf(duration: string | undefined): number {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(duration ?? '');
  if (!match) return 0;
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
  return days! * 86_400 + hours! * 3600 + minutes! * 60 + seconds!;
}

/** Why YouTube turned a request away, in plain words: what to do first, YouTube's own number and reason last. */
function refused(got: { status: number | null; why: string; reason?: string }): string {
  const reason = got.reason ?? '';
  if (/quotaExceeded|dailyLimitExceeded|rateLimitExceeded/.test(reason)) return 'has no quota left for today (it comes back at midnight Pacific time)';
  // A refusal that names the key, or a plain 400 or 403 that names nothing: the key is the likely cause.
  if (/keyInvalid|API_KEY_INVALID|forbidden|accessNotConfigured/i.test(reason) || ((got.status === 400 || got.status === 403) && !reason))
    return `turned the YOUTUBE_API_KEY away: check the key, and that the YouTube Data API v3 is switched on for it (answered ${got.status}${reason ? `, ${reason}` : ''})`;
  return got.why;
}

const factsOf = (video: Video): VideoFacts => {
  const seconds = secondsOf(video.contentDetails?.duration);
  return {
    ...(seconds ? { durationSec: seconds } : {}),
    ...(typeof video.status?.embeddable === 'boolean' ? { embeddable: video.status.embeddable } : {}),
    ...(video.snippet?.categoryId === MUSIC ? { music: true } : {}),
  };
};

function asCandidate(video: Video, videoId: string, rank: number, now: number, at: string, known: VideoFacts): Candidate | null {
  const title = clean(unescapeXml(video.snippet?.title ?? ''), 200);
  const published = Date.parse(video.snippet?.publishedAt ?? '');
  // A stream that is live or has not started is not a clip to react to.
  if (!title || !Number.isFinite(published) || (video.snippet?.liveBroadcastContent ?? 'none') !== 'none') return null;
  const embeddable = known.embeddable === undefined ? 'unknown' : known.embeddable ? 'yes' : 'no';
  return candidate(
    {
      kind: 'video',
      title,
      source: clean(unescapeXml(video.snippet?.channelTitle ?? ''), 60) || 'YouTube',
      url: `https://www.youtube.com/watch?v=${videoId}`,
      embed: { provider: 'youtube', videoId },
      embeddable,
      summary: clean(unescapeXml(video.snippet?.description ?? ''), 400),
      publishedAt: new Date(published).toISOString(),
      ...(known.durationSec ? { durationSec: known.durationSec } : {}),
      origin: { from: 'youtube-api', at, id: videoId },
      rights: embeddable === 'no' ? 'link-only' : 'embed',
      // Found in a chart or by a search, not on a channel Joel listed.
      vetted: false,
      ...(known.music ? { music: true } : {}),
      rank,
    },
    now,
  );
}

/**
 * Look up the videos the channel feeds gave (their length, whether they can be embedded, whether they are
 * music) and read the country's most popular videos as more to choose from. `facts` is keyed by video id;
 * `units` is the quota it cost. At most LOOK_UP_AT_MOST videos are asked about, the first ones given.
 */
export async function read(config: { videoIds: string[]; geo: string }, deps: ApiDeps = {}): Promise<ReadResult & { facts: Record<string, VideoFacts>; units: number }> {
  const key = deps.key === undefined ? (youtubeKey() ?? null) : deps.key;
  const facts: Record<string, VideoFacts> = {};
  if (!key) return { candidates: [], facts, units: 0, problem: 'was not asked: there is no YOUTUBE_API_KEY in .env' };
  const now = deps.now ?? Date.now();
  const at = new Date(now).toISOString();
  const headers = { 'x-goog-api-key': key };
  const problems: string[] = [];

  const ids = [...new Set(config.videoIds.filter((id) => VIDEO_ID.test(id)))].slice(0, LOOK_UP_AT_MOST);
  const fifties: string[][] = [];
  for (let from = 0; from < ids.length; from += 50) fifties.push(ids.slice(from, from + 50));
  // Every request at once: none needs another's answer, so the whole reading takes as long as its slowest
  // answer and never longer than the one time limit.
  const [lookedUp, chart] = await Promise.all([
    Promise.all(fifties.map((fifty) => getJson<{ items?: Video[] }>(deps, `${API}/videos?${new URLSearchParams({ part: 'contentDetails,status,snippet', id: fifty.join(','), maxResults: '50' })}`, { headers }))),
    getJson<{ items?: Video[] }>(deps, `${API}/videos?${new URLSearchParams({ part: 'snippet,contentDetails,status', chart: 'mostPopular', regionCode: config.geo, maxResults: String(POPULAR) })}`, { headers }),
  ]);
  const units = fifties.length + 1;
  for (const got of lookedUp) {
    if (!got.ok) problems.push(refused(got));
    else for (const video of got.body.items ?? []) if (typeof video.id === 'string') facts[video.id] = factsOf(video);
  }

  const candidates: Candidate[] = [];
  if (!chart.ok) problems.push(refused(chart));
  else {
    const items = (chart.body.items ?? []).filter((video) => typeof video.id === 'string' && VIDEO_ID.test(video.id));
    items.forEach((video, i) => {
      const found = asCandidate(video, video.id as string, 1 - i / items.length, now, at, factsOf(video));
      if (found) candidates.push(found);
    });
  }
  return { candidates, facts, units, ...(problems.length ? { problem: [...new Set(problems)].join('; ') } : {}) };
}

/**
 * Search YouTube for videos about each topic: this week's, embeddable ones only. 100 quota units a topic,
 * and 1 more to look up how long the videos found are. `found` says which videos each topic's search
 * gave, for the topics whose search was answered, so a caller can remember a search and not pay twice.
 */
export async function search(config: { topics: string[]; geo: string }, deps: ApiDeps = {}): Promise<ReadResult & { units: number; found: { topic: string; videoIds: string[] }[] }> {
  const key = deps.key === undefined ? (youtubeKey() ?? null) : deps.key;
  if (!key) return { candidates: [], units: 0, found: [], problem: 'was not searched: there is no YOUTUBE_API_KEY in .env' };
  const now = deps.now ?? Date.now();
  const at = new Date(now).toISOString();
  const headers = { 'x-goog-api-key': key };
  const problems: string[] = [];
  // One time limit for the searches and the look-up after them together.
  const limit = deps.timeoutMs ?? READ_LIMIT_MS;
  const started = performance.now();
  const topics = config.topics.map((t) => clean(t, 80)).filter(Boolean).slice(0, 3);
  // The searches at once: none needs another's answer.
  const answers = await Promise.all(
    topics.map((topic) =>
      getJson<{ items?: Video[] }>(
        deps,
        `${API}/search?${new URLSearchParams({ part: 'snippet', type: 'video', q: topic, maxResults: String(PER_SEARCH), order: 'relevance', videoEmbeddable: 'true', safeSearch: 'moderate', regionCode: config.geo, publishedAfter: new Date(now - 7 * 24 * 3_600_000).toISOString() })}`,
        { headers },
      ),
    ),
  );
  let units = 100 * topics.length;
  const hits: { video: Video; videoId: string; rank: number }[] = [];
  const found: { topic: string; videoIds: string[] }[] = [];
  answers.forEach((got, n) => {
    if (!got.ok) return void problems.push(refused(got));
    const items = (got.body.items ?? []).flatMap((video) => (typeof video.id === 'object' && VIDEO_ID.test(video.id?.videoId ?? '') ? [{ video, videoId: video.id.videoId! }] : []));
    items.forEach((item, i) => hits.push({ ...item, rank: 0.8 * (1 - i / items.length) }));
    found.push({ topic: topics[n]!, videoIds: items.map((item) => item.videoId) });
  });
  // How long each one is, and whether it is music: one more look-up for them all, in the time that is left.
  const facts: Record<string, VideoFacts> = {};
  if (hits.length) {
    const left = Math.floor(limit - (performance.now() - started));
    const got = left >= LEAST_MS ? await getJson<{ items?: Video[] }>({ ...deps, timeoutMs: left }, `${API}/videos?${new URLSearchParams({ part: 'contentDetails,status,snippet', id: [...new Set(hits.map((f) => f.videoId))].slice(0, 50).join(','), maxResults: '50' })}`, { headers }) : null;
    if (got) units += 1;
    if (got?.ok) {
      for (const video of got.body.items ?? []) if (typeof video.id === 'string') facts[video.id] = factsOf(video);
    } else if (!got || (got.status === null && got.why.startsWith('did not answer within'))) problems.push(`ran out of its ${Math.round(limit / 100) / 10} seconds before it said how long the videos it found are`);
    else problems.push(refused(got));
  }
  const candidates = hits.flatMap(({ video, videoId, rank }) => asCandidate(video, videoId, rank, now, at, { embeddable: true, ...facts[videoId] }) ?? []);
  return { candidates, units, found, ...(problems.length ? { problem: [...new Set(problems)].join('; ') } : {}) };
}
