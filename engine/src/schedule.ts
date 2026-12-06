import fsp from 'node:fs/promises';
import path from 'node:path';
import { listChannels, type Channel } from './channels.js';
import { projectsDir } from './config.js';
import { env } from './env.js';
import { cancelScheduled, listPosts, viewsByPlatform, type Platform, type Post, type PostDestination } from './posting.js';
import { defaultTimezone } from './publish/profiles.js';
import { localLabel, wallClock } from './publish/slots.js';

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
/** Where the last answer is kept. */
const cacheFile = path.join(projectsDir, '_posting', 'best-times.json');

async function fetchBestTimes(profile: string, platform: string, timezone: string, doFetch: typeof fetch): Promise<BestTimes> {
  const query = new URLSearchParams({ platform, profile_username: profile, timezone, top: '5' });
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

/**
 * What each platform says about when this channel's audience is around, and when that was asked. Upload-Post
 * is asked only when `ask` is set, which only an explicit press in the studio does (nothing leaves the
 * machine without being asked for); otherwise the last answer kept on this computer is given, whatever its
 * age, with its time so the studio can show how old it is. None kept: nothing, and `at` is null.
 */
export async function bestTimes(
  channel: Channel,
  doFetch: typeof fetch = fetch,
  now = Date.now(),
  timezone = defaultTimezone(env('YAPPED_TIMEZONE')),
  opts: { ask?: boolean } = {},
): Promise<{ times: BestTimes[]; at: string | null }> {
  let cache: Record<string, { at: number; times: BestTimes[] }> = {};
  try {
    cache = JSON.parse(await fsp.readFile(cacheFile, 'utf8')) as typeof cache;
  } catch {
    // Not asked yet.
  }
  const kept = cache[channel.id];
  const keptAnswer = { times: kept?.times ?? [], at: kept ? new Date(kept.at).toISOString() : null };
  if (!opts.ask || !channel.posting.profile || !env('UPLOAD_POST_API_KEY')) return keptAnswer;
  const times = await Promise.all(channel.posting.platforms.map((platform) => fetchBestTimes(channel.posting.profile!, platform, timezone, doFetch).catch((): BestTimes => ({ platform, source: 'none', byHour: [] }))));
  cache[channel.id] = { at: now, times };
  await fsp.mkdir(path.dirname(cacheFile), { recursive: true });
  await fsp.writeFile(cacheFile, JSON.stringify(cache, null, 2)).catch(() => undefined);
  return { times, at: new Date(now).toISOString() };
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
  /** The time of day, on the profile's clock. */
  time: string;
  /** Each platform is averaged on its own: a view on one is not a view on another. */
  platform: Platform;
  posts: number;
  /** Views per post on that platform. */
  averageViews: number;
}

/**
 * How the channel's own posts did by the time of day they went out, read on the profile's clock (this
 * computer's when none is given), one platform at a time. Only posts a day old or more, so new ones do not
 * drag a time down.
 */
export function slotResults(posts: Post[], now = Date.now(), timezone?: string, channelId?: string): SlotResult[] {
  const byTime = new Map<string, { time: string; platform: Platform; posts: number; views: number }>();
  const add = (when: string, platform: Platform, n: number) => {
    const at = new Date(when);
    if (now - at.getTime() < 86_400_000) return;
    const clock = timezone ? wallClock(at.getTime(), timezone) : { h: at.getHours(), mi: at.getMinutes() };
    const time = `${String(clock.h).padStart(2, '0')}:${String(clock.mi < 30 ? 0 : 30).padStart(2, '0')}`;
    const slot = byTime.get(`${time}|${platform}`) ?? { time, platform, posts: 0, views: 0 };
    slot.posts += 1;
    slot.views += n;
    byTime.set(`${time}|${platform}`, slot);
  };
  for (const post of posts) {
    if (post.test || post.episode) continue;
    // Named for one channel: a Short sent through several profiles counts, for each, only that profile's own
    // published accounts, at their own times and with their own numbers (never another account's).
    if (channelId && post.destinations?.length) {
      for (const d of post.destinations) {
        if (d.profileId !== channelId || d.state !== 'published' || typeof d.metrics?.views !== 'number') continue;
        add(d.scheduledAt ?? post.postedAt ?? post.at ?? post.updatedAt, d.platform as Platform, d.metrics.views);
      }
      continue;
    }
    if (channelId && (post.channel ?? 'main') !== channelId) continue;
    if (post.status !== 'posted') continue;
    // A post whose views were never measured says nothing about its time: it is not averaged in as a zero.
    const views = viewsByPlatform(post);
    if (views === undefined) continue;
    for (const [platform, n] of Object.entries(views) as [Platform, number][]) add(post.at ?? post.postedAt ?? post.updatedAt, platform, n);
  }
  return [...byTime.values()]
    .map((slot) => ({ time: slot.time, platform: slot.platform, posts: slot.posts, averageViews: Math.round(slot.views / slot.posts) }))
    .sort((a, b) => a.time.localeCompare(b.time) || a.platform.localeCompare(b.platform));
}

/** Where a waiting post is: still on this computer, or handed to Upload-Post, which now owns its timer. */
const LOCAL = ['draft', 'ready', 'submitting'];
const REMOTE = ['remotely-scheduled', 'processing', 'cancel-requested'];

export interface ChannelSchedule {
  id: string;
  name: string;
  /** The posting times in use, each with how busy the audience is then (0 to 1), when that is known. */
  times: { time: string; busy: number | null }[];
  /** Better times, if the platforms' reports point to different ones. Empty when they agree or nothing is known. */
  suggested: string[];
  /** Which platforms the suggestion rests on. */
  basedOn: string[];
  /** When Upload-Post was last asked for the audience's busy hours (only on a press), or null: never. */
  bestTimesAt: string | null;
  /** The timezone the times are read in. */
  timezone: string;
  /**
   * What is waiting to go out, soonest first, and on which platforms it is still here (`local`, stopped by a
   * pause) or already with Upload-Post (`remote`, which a pause does not stop; only a cancel there does).
   */
  scheduled: { key: string; title: string; at: string; localTime?: string; platforms: Platform[]; local: Platform[]; remote: Platform[]; auto: boolean; episode: boolean }[];
  /** Times that passed before the post could be handed over: held, never posted late. */
  missed: { key: string; title: string; at: string; platforms: Platform[] }[];
  results: SlotResult[];
}

/**
 * What is waiting to go out on one channel's own accounts. A Short can go to accounts of several profiles
 * (one video on two YouTube accounts): each waiting destination is listed under the profile it goes out
 * through, at its own time, never under the session's channel at another profile's time. A post with no
 * waiting destination (an old record carried over, or one the provider holds) is the session's channel's.
 */
export function scheduledFor(channelId: string, posts: Post[], now: number, timezone: string): ChannelSchedule['scheduled'] {
  const waiting = (states: string[], of: PostDestination[]) => of.filter((d) => states.includes(d.state)).map((d) => d.platform as Platform);
  const out: ChannelSchedule['scheduled'] = [];
  for (const post of posts) {
    const live = (post.destinations ?? []).filter((d) => [...LOCAL, ...REMOTE].includes(d.state));
    const base = { key: post.key, title: post.title, auto: !!post.auto, episode: !!post.episode };
    if (!live.length) {
      if ((post.channel ?? 'main') !== channelId || post.status !== 'scheduled' || !post.at || Date.parse(post.at) <= now - 3_600_000) continue;
      // An old record carried over has no per-platform state: what Upload-Post said is all there is.
      const remote = post.destinations ? [] : post.platforms;
      out.push({ ...base, at: post.at, ...(post.localTime ? { localTime: post.localTime } : {}), platforms: post.platforms, local: [], remote });
      continue;
    }
    const mine = live.filter((d) => d.profileId === channelId);
    const at = mine.map((d) => d.scheduledAt).filter((t): t is string => !!t).sort()[0] ?? post.at;
    if (!mine.length || !at || Date.parse(at) <= now - 3_600_000) continue;
    const localTime = at === post.at && post.localTime ? post.localTime : localLabel(Date.parse(at), timezone);
    out.push({ ...base, at, localTime, platforms: [...new Set(mine.map((d) => d.platform as Platform))], local: waiting(LOCAL, mine), remote: waiting(REMOTE, mine) });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * Each channel's times, what is waiting and how each time did. Reading it sends nothing anywhere for the
 * busy hours: `askBestTimes` (an explicit press in the studio) is the only thing that asks Upload-Post.
 */
export async function schedule(doFetch: typeof fetch = fetch, opts: { askBestTimes?: boolean } = {}): Promise<{ channels: ChannelSchedule[] }> {
  const [channels, posting] = await Promise.all([listChannels(), listPosts(doFetch)]);
  return {
    channels: await Promise.all(
      channels.map(async (channel) => {
        const timezone = posting.channels.find((c) => c.id === channel.id)?.timezone ?? defaultTimezone(env('YAPPED_TIMEZONE'));
        const answer = await bestTimes(channel, doFetch, Date.now(), timezone, { ask: !!opts.askBestTimes }).catch(() => ({ times: [] as BestTimes[], at: null }));
        const best = answer.times;
        const suggested = suggestTimes(best, Math.max(1, channel.posting.times.length || 3));
        const same = suggested.length === channel.posting.times.length && suggested.every((t) => channel.posting.times.map((time) => time.padStart(5, '0')).includes(t));
        return {
          id: channel.id,
          name: channel.name,
          times: channel.posting.times.map((time) => ({ time, busy: busyAt(best, time) })),
          suggested: same ? [] : suggested,
          basedOn: best.filter((t) => t.byHour.length === 24).map((t) => t.platform),
          bestTimesAt: answer.at,
          timezone,
          scheduled: scheduledFor(channel.id, posting.posts, Date.now(), timezone),
          // A missed time is the profile's whose account it was for, whichever show the session was recorded for.
          missed: posting.posts
            .map((post) => ({ post, missed: (post.destinations ?? []).filter((d) => d.reason === 'missed-schedule' && d.profileId === channel.id) }))
            .filter(({ missed }) => missed.length)
            .map(({ post, missed }) => ({ key: post.key, title: post.title, at: missed.map((d) => d.scheduledAt).filter((t): t is string => !!t).sort()[0] ?? post.at ?? post.updatedAt, platforms: missed.map((d) => d.platform as Platform) })),
          results: slotResults(posting.posts, Date.now(), timezone, channel.id),
        };
      }),
    ),
  };
}

export { cancelScheduled };
