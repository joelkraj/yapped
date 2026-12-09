import { candidate, clean, getJson, httpsAddress, type Candidate, type ReadDeps, type ReadResult } from '../candidates.js';
import { plain } from './news-rss.js';

/**
 * The front page of Hacker News, read through its public search service in one request (no key, no
 * sign-in): each story's title, the address it points at, when it was posted and how many points it
 * has. What the internet's own people are reading today, which is often a day ahead of the outlets.
 */

export const HACKER_NEWS = 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30';

interface Hit {
  objectID?: string;
  title?: string;
  url?: string | null;
  points?: number | null;
  created_at?: string;
  story_text?: string | null;
}

/** Read the front page. (It takes no settings: Joel only says whether it is read at all.) */
export async function read(_config: Record<string, never> = {}, deps: ReadDeps = {}): Promise<ReadResult> {
  const now = deps.now ?? Date.now();
  const got = await getJson<{ hits?: Hit[] }>(deps, HACKER_NEWS);
  if (!got.ok) return { candidates: [], problem: got.why };
  if (!Array.isArray(got.body?.hits)) return { candidates: [], problem: 'answered with something that is not its front page' };
  const at = new Date(now).toISOString();
  const stories = got.body.hits
    .flatMap((hit) => {
      const id = /^\d{1,12}$/.test(String(hit?.objectID ?? '')) ? String(hit.objectID) : '';
      const title = clean(hit?.title, 200);
      const posted = Date.parse(hit?.created_at ?? '');
      if (!id || !title || !Number.isFinite(posted)) return [];
      // A story with no address of its own (an "Ask HN") points at its discussion.
      const url = httpsAddress(hit.url) ?? `https://news.ycombinator.com/item?id=${id}`;
      return [{ id, title, url, posted, points: typeof hit.points === 'number' ? hit.points : 0, text: plain(hit.story_text, 300) }];
    })
    // The most points first: that is this source's own ranking.
    .sort((a, b) => b.points - a.points);
  const candidates: Candidate[] = stories.map((story, i) =>
    candidate(
      {
        kind: 'headline',
        title: story.title,
        source: 'Hacker News',
        url: story.url,
        embeddable: 'no',
        ...(story.text ? { summary: story.text } : {}),
        publishedAt: new Date(story.posted).toISOString(),
        origin: { from: 'hackernews', at, id: story.id },
        rights: 'link-only',
        vetted: true,
        lane: 'internet',
        rank: 1 - i / stories.length,
      },
      now,
    ),
  );
  return { candidates };
}
