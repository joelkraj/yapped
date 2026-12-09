import { candidate, getText, type Candidate, type ReadDeps, type ReadResult } from '../candidates.js';
import { blocks, feedTime, inner, isFeed, plain } from './news-rss.js';

/**
 * What a country is searching for today: Google Trends' public daily feed. Each entry is a search term,
 * roughly how many searches it had, and the news stories Google linked to it. The term becomes a topic
 * and each linked story a headline that belongs to it.
 *
 * This is what "what happened today" is built around when nothing else says: a term people are
 * searching for with two outlets writing about it is a story.
 */

export const trendsFeed = (geo: string) => `https://trends.google.com/trending/rss?geo=${encodeURIComponent(geo)}`;

/** "200+", "20K+", "1M+", "2,000+" as a number of searches. 0 when it does not say. */
export function trafficOf(text: string): number {
  const match = /([\d.,]+)\s*([KMB])?/i.exec(text);
  if (!match) return 0;
  const figure = Number(match[1]!.replace(/,/g, ''));
  const times = { K: 1e3, M: 1e6, B: 1e9 }[(match[2] ?? '').toUpperCase()] ?? 1;
  return Number.isFinite(figure) ? Math.round(figure * times) : 0;
}

/** Read the trending searches of one country ("US"). */
export async function read(config: { geo: string }, deps: ReadDeps = {}): Promise<ReadResult> {
  const now = deps.now ?? Date.now();
  const got = await getText(deps, trendsFeed(config.geo), { headers: { accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.5' } });
  if (!got.ok) return { candidates: [], problem: got.why };
  if (!isFeed(got.text)) return { candidates: [], problem: 'answered with something that is not a feed' };
  const items = blocks(got.text, 'item');
  const at = new Date(now).toISOString();
  const terms = items
    .flatMap((item) => {
      const term = plain(inner(item, 'title'), 120);
      const published = feedTime(inner(item, 'pubDate'));
      if (!term || !published) return [];
      const traffic = plain(inner(item, 'ht:approx_traffic'), 20);
      const news = blocks(item, 'ht:news_item').flatMap((story) => {
        const title = plain(inner(story, 'ht:news_item_title'), 200);
        const url = plain(inner(story, 'ht:news_item_url'), 600);
        return title && /^https?:\/\//i.test(url) ? [{ title, url, source: plain(inner(story, 'ht:news_item_source'), 60) || 'Google Trends', snippet: plain(inner(story, 'ht:news_item_snippet'), 300) }] : [];
      });
      return [{ term, published, traffic, searches: trafficOf(traffic), news }];
    })
    // The most searched first: that is this source's own ranking.
    .sort((a, b) => b.searches - a.searches);
  if (!terms.length && (items.length || /<item[\s>]/i.test(got.text))) return { candidates: [], problem: 'answered with a feed that is cut off or broken' };
  const candidates: Candidate[] = [];
  terms.forEach((found, i) => {
    const rank = 1 - i / terms.length;
    candidates.push(
      candidate(
        {
          kind: 'topic',
          title: found.term,
          source: 'Google Trends',
          url: `https://trends.google.com/trends/explore?geo=${encodeURIComponent(config.geo)}&q=${encodeURIComponent(found.term)}`,
          embeddable: 'no',
          summary: `One of the most searched things in ${config.geo} today${found.traffic ? ` (${found.traffic} searches)` : ''}.`,
          publishedAt: found.published,
          origin: { from: 'trends', at, id: found.term },
          rights: 'link-only',
          vetted: true,
          rank,
        },
        now,
      ),
    );
    found.news.forEach((story, n) =>
      candidates.push(
        candidate(
          {
            kind: 'headline',
            title: story.title,
            source: story.source,
            url: story.url,
            embeddable: 'no',
            ...(story.snippet ? { summary: story.snippet } : {}),
            publishedAt: found.published,
            // (The term it was linked to, so the headline stays with its topic.)
            origin: { from: 'trends', at, id: found.term },
            rights: 'link-only',
            vetted: true,
            rank: rank * (0.9 - 0.05 * Math.min(n, 4)),
          },
          now,
        ),
      ),
    );
  });
  return { candidates };
}
