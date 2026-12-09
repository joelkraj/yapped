import { videoIdFrom } from '../../live/chat.js';
import { candidate, clean, getText, type Candidate, type Embeddable, type ReadDeps, type ReadResult } from '../candidates.js';

/**
 * What a pasted YouTube address is: its title and its channel, asked of YouTube's oEmbed address (the one
 * made for sites that want to show a link's name; no key, no sign-in).
 *
 * It is also half an answer to "can this be played in the watch window": YouTube answering 401 or 403
 * means the video may not be embedded. Any other answer, a good one included, leaves that unknown: a
 * video can answer here and still refuse to play on another site, so only the YouTube Data API
 * (youtube-api.ts) or trying it in the watch window says yes.
 */

export const oembedAddress = (videoId: string) => `https://www.youtube.com/oembed?${new URLSearchParams({ url: `https://www.youtube.com/watch?v=${videoId}`, format: 'json' })}`;

/**
 * Look up one pasted YouTube address. `candidates` holds the video when YouTube named it; `embeddable`
 * is "no" when YouTube refused and "unknown" otherwise; `problem` says why there is no name.
 */
export async function read(config: { url: string }, deps: ReadDeps = {}): Promise<ReadResult & { embeddable: Embeddable }> {
  const now = deps.now ?? Date.now();
  const videoId = /^https?:\/\//i.test(config.url.trim()) ? videoIdFrom(config.url) : null;
  if (!videoId) return { candidates: [], embeddable: 'unknown', problem: 'that is not the address of a YouTube video' };
  const got = await getText(deps, oembedAddress(videoId), { headers: { accept: 'application/json' } });
  if (!got.ok) {
    if (got.status === 401 || got.status === 403) return { candidates: [], embeddable: 'no', problem: 'YouTube says this video may not be played on other sites' };
    return { candidates: [], embeddable: 'unknown', problem: got.status === 404 || got.status === 400 ? 'YouTube has no video at that address' : `YouTube ${got.why}` };
  }
  let named: { title?: unknown; author_name?: unknown };
  try {
    named = JSON.parse(got.text) as typeof named;
  } catch {
    return { candidates: [], embeddable: 'unknown', problem: 'YouTube answered with something that could not be read' };
  }
  const title = clean(named?.title, 200);
  if (!title) return { candidates: [], embeddable: 'unknown', problem: 'YouTube answered without the video\'s title' };
  const at = new Date(now).toISOString();
  const found: Candidate = candidate(
    {
      kind: 'video',
      title,
      source: clean(named.author_name, 60) || 'YouTube',
      url: `https://www.youtube.com/watch?v=${videoId}`,
      embed: { provider: 'youtube', videoId },
      embeddable: 'unknown',
      // (oEmbed does not say when a video went up: what is known is when Joel brought it.)
      publishedAt: at,
      origin: { from: 'inbox', at, id: videoId },
      rights: 'embed',
      vetted: true,
      rank: 1,
    },
    now,
  );
  return { candidates: [found], embeddable: 'unknown' };
}
