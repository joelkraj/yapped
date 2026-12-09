import { env } from '../../env.js';
import { candidate, clean, getJson, type Candidate, type ReadDeps, type ReadResult } from '../candidates.js';
import { unescapeXml } from './news-rss.js';

/**
 * What only YouTube itself can say about a video: how long it is, whether it may be played on another
 * site, and what is most watched in a country right now. Asked of the YouTube Data API, and only when
 * there is a YOUTUBE_API_KEY in .env (the same key the chat reader uses, see live/chat.ts). Without one
 * nothing is asked, and lengths and embedding stay unknown.
 *
 * It costs quota, not money: a key has 10,000 units a day for free. A look-up of up to fifty videos is
 * 1 unit and the most-popular chart is 1. A search is 100, so the search for the day's three biggest
 * topics (300, plus 1 to look the results up) happens only when Joel turns youtubeSearch on in
 * config/stream-sources.json. A day is about 3 units without the search and about 305 with it.
 *
 * The key goes in a header, never in the address, so it cannot end up in a log line or an error.
 */

const API = 'https://www.googleapis.com/youtube/v3';
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const POPULAR = 25;
const PER_SEARCH = 5;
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

/** Why YouTube turned a request away, in plain words. */
function refused(why: string): string {
  if (/quotaExceeded|dailyLimitExceeded|rateLimitExceeded/.test(why)) return 'has no quota left for today (it comes back at midnight Pacific time)';
  // A refusal that names the key, or a plain 400 or 403 that names nothing: the key is the likely cause.
  if (/keyInvalid|API_KEY_INVALID|forbidden|accessNotConfigured/i.test(why) || /^answered 40[03]$/.test(why)) return `turned the YOUTUBE_API_KEY away (${why}). Check the key, and that the YouTube Data API v3 is switched on for it`;
  return why;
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
 * `units` is the quota it cost.
 */
export async function read(config: { videoIds: string[]; geo: string }, deps: ApiDeps = {}): Promise<ReadResult & { facts: Record<string, VideoFacts>; units: number }> {
  const key = deps.key === undefined ? (youtubeKey() ?? null) : deps.key;
  const facts: Record<string, VideoFacts> = {};
  if (!key) return { candidates: [], facts, units: 0, problem: 'was not asked: there is no YOUTUBE_API_KEY in .env' };
  const now = deps.now ?? Date.now();
  const at = new Date(now).toISOString();
  const headers = { 'x-goog-api-key': key };
  const problems: string[] = [];
  let units = 0;

  const ids = [...new Set(config.videoIds.filter((id) => VIDEO_ID.test(id)))].slice(0, 200);
  for (let from = 0; from < ids.length; from += 50) {
    const got = await getJson<{ items?: Video[] }>(deps, `${API}/videos?${new URLSearchParams({ part: 'contentDetails,status,snippet', id: ids.slice(from, from + 50).join(','), maxResults: '50' })}`, { headers });
    units += 1;
    if (!got.ok) {
      problems.push(refused(got.why));
      break;
    }
    for (const video of got.body.items ?? []) if (typeof video.id === 'string') facts[video.id] = factsOf(video);
  }

  const candidates: Candidate[] = [];
  if (!problems.length) {
    const got = await getJson<{ items?: Video[] }>(deps, `${API}/videos?${new URLSearchParams({ part: 'snippet,contentDetails,status', chart: 'mostPopular', regionCode: config.geo, maxResults: String(POPULAR) })}`, { headers });
    units += 1;
    if (!got.ok) problems.push(refused(got.why));
    else {
      const items = (got.body.items ?? []).filter((video) => typeof video.id === 'string' && VIDEO_ID.test(video.id));
      items.forEach((video, i) => {
        const found = asCandidate(video, video.id as string, 1 - i / items.length, now, at, factsOf(video));
        if (found) candidates.push(found);
      });
    }
  }
  return { candidates, facts, units, ...(problems.length ? { problem: [...new Set(problems)].join('; ') } : {}) };
}

/**
 * Search YouTube for videos about each topic: this week's, embeddable ones only. 100 quota units a topic,
 * and 1 more to look up how long the videos found are.
 */
export async function search(config: { topics: string[]; geo: string }, deps: ApiDeps = {}): Promise<ReadResult & { units: number }> {
  const key = deps.key === undefined ? (youtubeKey() ?? null) : deps.key;
  if (!key) return { candidates: [], units: 0, problem: 'was not searched: there is no YOUTUBE_API_KEY in .env' };
  const now = deps.now ?? Date.now();
  const at = new Date(now).toISOString();
  const headers = { 'x-goog-api-key': key };
  const problems: string[] = [];
  let units = 0;
  const found: { video: Video; videoId: string; rank: number }[] = [];
  for (const topic of config.topics.map((t) => clean(t, 80)).filter(Boolean).slice(0, 3)) {
    const got = await getJson<{ items?: Video[] }>(
      deps,
      `${API}/search?${new URLSearchParams({ part: 'snippet', type: 'video', q: topic, maxResults: String(PER_SEARCH), order: 'relevance', videoEmbeddable: 'true', safeSearch: 'moderate', regionCode: config.geo, publishedAfter: new Date(now - 7 * 24 * 3_600_000).toISOString() })}`,
      { headers },
    );
    units += 100;
    if (!got.ok) {
      problems.push(refused(got.why));
      break;
    }
    const items = (got.body.items ?? []).flatMap((video) => (typeof video.id === 'object' && VIDEO_ID.test(video.id?.videoId ?? '') ? [{ video, videoId: video.id.videoId! }] : []));
    items.forEach((item, i) => found.push({ ...item, rank: 0.8 * (1 - i / items.length) }));
  }
  // How long each one is, and whether it is music: one more look-up for them all.
  const facts: Record<string, VideoFacts> = {};
  if (found.length) {
    const got = await getJson<{ items?: Video[] }>(deps, `${API}/videos?${new URLSearchParams({ part: 'contentDetails,status,snippet', id: [...new Set(found.map((f) => f.videoId))].slice(0, 50).join(','), maxResults: '50' })}`, { headers });
    units += 1;
    if (got.ok) {
      for (const video of got.body.items ?? []) if (typeof video.id === 'string') facts[video.id] = factsOf(video);
    } else problems.push(refused(got.why));
  }
  const candidates = found.flatMap(({ video, videoId, rank }) => asCandidate(video, videoId, rank, now, at, { embeddable: true, ...facts[videoId] }) ?? []);
  return { candidates, units, ...(problems.length ? { problem: [...new Set(problems)].join('; ') } : {}) };
}
