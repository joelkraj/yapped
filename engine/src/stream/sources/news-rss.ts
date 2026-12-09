import { candidate, clean, getText, httpsAddress, type Candidate, type FeedSource, type ReadDeps, type ReadResult } from '../candidates.js';

/**
 * A publisher's own feed (RSS or Atom): each story's headline, its link, when it went up, the outlet's
 * name, and at most 300 characters of the description the feed itself gives. Never the article: a feed
 * that carries the whole text (content:encoded, an Atom content) has that part left unread, and the page
 * a link points at is never fetched.
 *
 * The small XML reading here is also what the other feeds are read with (a YouTube channel's feed,
 * Google's trending searches). Feeds are written by many hands, so it reads loosely: it looks for the
 * tags it wants and ignores the rest, and a feed it cannot make sense of is a reason, never a throw.
 */

/** The newest stories kept from one feed. */
const PER_FEED = 25;
export const NEWS_SUMMARY_MAX = 300;

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', eacute: 'é', pound: '£', euro: '€' };

/** Text with its XML and HTML escapes written out ("&amp;" is "&", "&#8217;" is "’"). */
export function unescapeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, name: string) => {
    if (name[0] !== '#') return NAMED[name.toLowerCase()] ?? whole;
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
  });
}

/** What a tag holds as plain words on one line: CDATA opened, escapes written out, any markup inside dropped, cut to `max`. */
export function plain(markup: string | null | undefined, max: number): string {
  const opened = unescapeXml((markup ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'));
  const bare = opened.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<\/?[a-z!][^>]*>/gi, ' ');
  // (Once more: a description is often markup escaped inside markup.)
  return clean(unescapeXml(bare), max);
}

const escaped = (tag: string) => tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What is inside every <tag>…</tag> of a piece of XML, in order. */
export function blocks(xml: string, tag: string): string[] {
  const find = new RegExp(`<${escaped(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped(tag)}\\s*>`, 'g');
  return [...xml.matchAll(find)].map((match) => match[1] ?? '');
}

/** What is inside the first <tag>…</tag>, or null when there is none. */
export function inner(xml: string, tag: string): string | null {
  return new RegExp(`<${escaped(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped(tag)}\\s*>`).exec(xml)?.[1] ?? null;
}

/** The attributes of every <tag …> in a piece of XML, in order (an Atom link carries its address in one). */
export function attributes(xml: string, tag: string): Record<string, string>[] {
  const find = new RegExp(`<${escaped(tag)}(\\s[^>]*?)?/?>`, 'g');
  return [...xml.matchAll(find)].map((match) => {
    const out: Record<string, string> = {};
    for (const pair of (match[1] ?? '').matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[pair[1]!.toLowerCase()] = unescapeXml(pair[2] ?? pair[3] ?? '');
    return out;
  });
}

/** Whether a text is a feed at all, and not an error page or a login wall. */
export const isFeed = (xml: string) => /<(rss|feed|rdf:RDF)[\s>]/i.test(xml);

/** When a feed says something went up, as an ISO time, or null when it does not say or says nonsense. */
export function feedTime(text: string | null | undefined): string | null {
  const at = Date.parse(plain(text, 80));
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/** A feed's link as an https address: only what is written out as a web address, never a bare id that happens to have a dot in it. */
const linked = (text: string | null | undefined) => (text && /^\s*https?:\/\//i.test(text) ? httpsAddress(text) : null);

/** One story of a feed, whichever of the two grammars the feed is written in. `at` is null when the feed gives the story no date. */
function story(entry: string): { title: string; url: string; at: string | null; summary: string } | null {
  const title = plain(inner(entry, 'title'), 200);
  const links = attributes(entry, 'link');
  const address = linked(plain(inner(entry, 'link'), 600)) ?? linked((links.find((link) => link.rel === 'alternate' || !link.rel) ?? links[0])?.href) ?? linked(plain(inner(entry, 'guid'), 600));
  const at = feedTime(inner(entry, 'pubDate')) ?? feedTime(inner(entry, 'published')) ?? feedTime(inner(entry, 'dc:date')) ?? feedTime(inner(entry, 'updated'));
  if (!title || !address) return null;
  // The feed's own description only: content:encoded and an Atom <content> are the article, and stay unread.
  return { title, url: address, at, summary: plain(inner(entry, 'description') ?? inner(entry, 'summary'), NEWS_SUMMARY_MAX) };
}

/** Read one publisher's feed. */
export async function read(feed: FeedSource, deps: ReadDeps = {}): Promise<ReadResult> {
  const now = deps.now ?? Date.now();
  const got = await getText(deps, feed.url, { headers: { accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5' } });
  if (!got.ok) return { candidates: [], problem: got.why };
  if (!isFeed(got.text)) return { candidates: [], problem: 'answered with something that is not a feed' };
  const entries = [...blocks(got.text, 'item'), ...blocks(got.text, 'entry')];
  const told = entries.flatMap((entry) => story(entry) ?? []);
  // A story with no date cannot be placed in this week or out of it, so it is not offered.
  const stories = told.flatMap((found) => (found.at ? [{ ...found, at: found.at }] : []));
  if (!stories.length && told.length) return { candidates: [], problem: 'gives its stories no dates, so none could be placed in this week' };
  // Stories opened and never closed, or none that can be read: the feed was cut off or is broken.
  if (!stories.length && (entries.length || /<(item|entry)[\s>]/i.test(got.text))) return { candidates: [], problem: 'answered with a feed that is cut off or broken' };
  // In the feed's own order, which is its own ranking: the first story is the one it leads with.
  const newest = stories.slice(0, PER_FEED);
  const at = new Date(now).toISOString();
  const candidates: Candidate[] = newest.map((found, i) =>
    candidate(
      {
        kind: 'headline',
        title: found.title,
        source: feed.name,
        url: found.url,
        embeddable: 'no',
        ...(found.summary ? { summary: found.summary } : {}),
        publishedAt: found.at,
        origin: { from: 'news-rss', at },
        rights: 'link-only',
        vetted: true,
        lane: feed.lane,
        rank: 1 - i / newest.length,
      },
      now,
    ),
  );
  return { candidates };
}
