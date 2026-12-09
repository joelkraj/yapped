import { candidate, getText, type Candidate, type ChannelSource, type ReadDeps, type ReadResult } from '../candidates.js';
import { blocks, feedTime, inner, isFeed, plain } from './news-rss.js';

/**
 * A YouTube channel's public feed: its newest videos, each with its id, title, channel, when it went up
 * and the description the feed carries, cut to 400 characters. The feed is the one YouTube publishes for
 * feed readers (no key, no sign-in), found by the channel's id. It does not say how long a video is or
 * whether it can be played on another site: those come from the YouTube Data API when there is a key
 * (youtube-api.ts), and are "unknown" until then.
 */

export const VIDEO_SUMMARY_MAX = 400;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export const channelFeed = (channelId: string) => `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;

/** Read one channel's feed. */
export async function read(channel: ChannelSource, deps: ReadDeps = {}): Promise<ReadResult> {
  const now = deps.now ?? Date.now();
  const got = await getText(deps, channelFeed(channel.id), { headers: { accept: 'application/atom+xml, application/xml;q=0.9, */*;q=0.5' } });
  if (!got.ok) return { candidates: [], problem: got.status === 404 ? 'YouTube has no channel with that id' : got.why };
  // (A channel's feed is always Atom: anything else is not one.)
  if (!isFeed(got.text) || !/<feed[\s>]/i.test(got.text)) return { candidates: [], problem: 'answered with something that is not a feed' };
  const entries = blocks(got.text, 'entry');
  const at = new Date(now).toISOString();
  const videos = entries.flatMap((entry) => {
    const videoId = plain(inner(entry, 'yt:videoId'), 20);
    const title = plain(inner(entry, 'title'), 200);
    const published = feedTime(inner(entry, 'published')) ?? feedTime(inner(entry, 'updated'));
    if (!VIDEO_ID.test(videoId) || !title || !published) return [];
    return [{ videoId, title, published, channel: channel.name || plain(inner(inner(entry, 'author') ?? '', 'name'), 60) || 'YouTube', summary: plain(inner(entry, 'media:description'), VIDEO_SUMMARY_MAX) }];
  });
  if (!videos.length && (entries.length || /<entry[\s>]/i.test(got.text))) return { candidates: [], problem: 'answered with a feed that is cut off or broken' };
  const candidates: Candidate[] = videos.map((video, i) =>
    candidate(
      {
        kind: 'video',
        title: video.title,
        source: video.channel,
        url: `https://www.youtube.com/watch?v=${video.videoId}`,
        embed: { provider: 'youtube', videoId: video.videoId },
        embeddable: 'unknown',
        ...(video.summary ? { summary: video.summary } : {}),
        publishedAt: video.published,
        origin: { from: 'youtube-rss', at, id: video.videoId },
        rights: 'embed',
        vetted: true,
        rank: 1 - i / videos.length,
      },
      now,
    ),
  );
  return { candidates };
}
