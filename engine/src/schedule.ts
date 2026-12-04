import fsp from 'node:fs/promises';
import path from 'node:path';
import { listChannels, type Channel } from './channels.js';
import { projectsDir } from './config.js';
import { env } from './env.js';
import { cancelScheduled, listPosts, viewsOf, type Platform, type Post } from './posting.js';

/**
 * What is going out and when, and whether the times are good ones.
 *
 * A channel posts at fixed times of day. Two things say whether those are the right times: what each
 * platform reports about when the channel's audience is around (through Upload-Post), and how the
 * channel's own posts did at each time. Neither is acted on by itself: the creator is shown them and
 * can take the suggestion.
 */

export interface BestTimes {
  platform: string;
  /** Where the answer comes from: the platform's own count of followers online, the account's past posts, or nothing yet. */
  source: 'audience_activity' | 'account_posts' | 'upload_post_history' | 'none';
  /** How busy each hour of the day is, 0 to 1 against the busiest. Empty when there is no data. */
  byHour: number[];
}

const API = 'https://api.upload-post.com/api';
const cacheFile = path.join(projectsDir, '_posting', 'best-times.json');
const CACHE_MS = 12 * 3_600_000;

/** The computer's own time zone, which is the one the channel's posting times are written in. */
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

async function fetchBestTimes(profile: string, platform: string, doFetch: typeof fetch): Promise<BestTimes> {
  const query = new URLSearchParams({ platform, profile_username: profile, timezone: zone(), top: '5' });
  const res = await doFetch(`${API}/uploadposts/best-times?${query}`, { headers: { Authorization: `Apikey ${env('UPLOAD_POST_API_KEY')}` }, signal: AbortSignal.timeout(20_000) });
  const body = (await res.json().catch(() => ({}))) as { source?: BestTimes['source']; by_hour?: { hour?: number; score?: number; followers_online?: number; relative_engagement?: number }[] };
  const byHour = new Array<number>(24).fill(0);
  for (const entry of body.by_hour ?? []) {
    if (typeof entry.hour === 'number' && entry.hour >= 0 && entry.hour < 24) byHour[entry.hour] = entry.followers_online ?? entry.score ?? entry.relative_engagement ?? 0;
  }
  const top = Math.max(...byHour);
  const known = res.ok && top > 0 && body.source && body.source !== 'none';
  return { platform, source: known ? body.source! : 'none', byHour: known ? byHour.map((v) => Math.round((v / top) * 100) / 100) : [] };
}

/** What each platform says about when this channel's audience is around. Asked at most twice a day. */
export async function bestTimes(channel: Channel, doFetch: typeof fetch = fetch, now = Date.now()): Promise<BestTimes[]> {
  if (!channel.posting.profile || !env('UPLOAD_POST_API_KEY')) return [];
  let cache: Record<string, { at: number; times: BestTimes[] }> = {};
  try {
    cache = JSON.parse(await fsp.readFile(cacheFile, 'utf8')) as typeof cache;
  } catch {
    // Not asked yet.
  }
  const kept = cache[channel.id];
  if (kept && now - kept.at < CACHE_MS) return kept.times;
  const times = await Promise.all(channel.posting.platforms.map((platform) => fetchBestTimes(channel.posting.profile!, platform, doFetch).catch((): BestTimes => ({ platform, source: 'none', byHour: [] }))));
  cache[channel.id] = { at: now, times };
  await fsp.mkdir(path.dirname(cacheFile), { recursive: true });
  await fsp.writeFile(cacheFile, JSON.stringify(cache, null, 2)).catch(() => undefined);
  return times;
}

/**
 * Posting times from what the platforms report: the busiest hours across the platforms that have data,
 * at least `apart` hours from each other so the day's posts are spread out. None when nothing is known.
 */
export function suggestTimes(all: BestTimes[], count: number, apart = 3): string[] {
  const known = all.filter((t) => t.byHour.length === 24);
  if (!known.length) return [];
  const total = Array.from({ length: 24 }, (_, hour) => known.reduce((sum, t) => sum + t.byHour[hour]!, 0) / known.length);
  const picked: number[] = [];
  for (const hour of [...total.keys()].sort((a, b) => total[b]! - total[a]!)) {
    if (picked.length >= count) break;
    // Hours wrap around midnight: 23:00 and 01:00 are two apart.
    if (picked.every((p) => Math.min(Math.abs(p - hour), 24 - Math.abs(p - hour)) >= apart)) picked.push(hour);
  }
  return picked.sort((a, b) => a - b).map((hour) => `${String(hour).padStart(2, '0')}:00`);
}

/** How busy the channel's own audience is at a time of day, 0 to 1, or null when nothing is known. */
export function busyAt(all: BestTimes[], time: string): number | null {
  const known = all.filter((t) => t.byHour.length === 24);
  const hour = Number(time.split(':')[0]);
  if (!known.length || !(hour >= 0 && hour < 24)) return null;
  return Math.round((known.reduce((sum, t) => sum + t.byHour[hour]!, 0) / known.length) * 100) / 100;
}

export interface SlotResult {
  time: string;
  posts: number;
  /** Views per post, across the platforms it went to. */
  averageViews: number;
}

/** How the channel's own posts did by the time of day they went out. Only posts a day old or more, so new ones do not drag a time down. */
export function slotResults(posts: Post[], now = Date.now()): SlotResult[] {
  const byTime = new Map<string, { posts: number; views: number }>();
  for (const post of posts) {
    if (post.status !== 'posted' || post.test || post.episode) continue;
    const at = new Date(post.at ?? post.postedAt ?? post.updatedAt);
    if (now - at.getTime() < 86_400_000) continue;
    // A post whose views were never measured says nothing about its time: it is not averaged in as a zero.
    const views = viewsOf(post);
    if (views === undefined) continue;
    const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes() < 30 ? 0 : 30).padStart(2, '0')}`;
    const slot = byTime.get(time) ?? { posts: 0, views: 0 };
    slot.posts += 1;
    slot.views += views;
    byTime.set(time, slot);
  }
  return [...byTime]
    .map(([time, slot]) => ({ time, posts: slot.posts, averageViews: Math.round(slot.views / slot.posts) }))
    .sort((a, b) => a.time.localeCompare(b.time));
}

export interface ChannelSchedule {
  id: string;
  name: string;
  /** The posting times in use, each with how busy the audience is then (0 to 1), when that is known. */
  times: { time: string; busy: number | null }[];
  /** Better times, if the platforms' reports point to different ones. Empty when they agree or nothing is known. */
  suggested: string[];
  /** Which platforms the suggestion rests on. */
  basedOn: string[];
  /** What is waiting to go out, soonest first. */
  scheduled: { key: string; title: string; at: string; platforms: Platform[]; auto: boolean; episode: boolean }[];
  results: SlotResult[];
}

export async function schedule(doFetch: typeof fetch = fetch): Promise<{ channels: ChannelSchedule[] }> {
  const [channels, posting] = await Promise.all([listChannels(), listPosts(doFetch)]);
  return {
    channels: await Promise.all(
      channels.map(async (channel) => {
        const mine = posting.posts.filter((post) => (post.channel ?? 'main') === channel.id);
        const best = await bestTimes(channel, doFetch).catch(() => [] as BestTimes[]);
        const suggested = suggestTimes(best, Math.max(1, channel.posting.times.length || 3));
        const same = suggested.length === channel.posting.times.length && suggested.every((t) => channel.posting.times.map((time) => time.padStart(5, '0')).includes(t));
        return {
          id: channel.id,
          name: channel.name,
          times: channel.posting.times.map((time) => ({ time, busy: busyAt(best, time) })),
          suggested: same ? [] : suggested,
          basedOn: best.filter((t) => t.byHour.length === 24).map((t) => t.platform),
          scheduled: mine
            .filter((post) => post.status === 'scheduled' && post.at)
            .sort((a, b) => a.at!.localeCompare(b.at!))
            .map((post) => ({ key: post.key, title: post.title, at: post.at!, platforms: post.platforms, auto: !!post.auto, episode: !!post.episode })),
          results: slotResults(mine),
        };
      }),
    ),
  };
}

export { cancelScheduled };
