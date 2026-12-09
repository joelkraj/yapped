import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * The readers of the free sources, each against a hand-written reply in test/fixtures/stream (every
 * outlet, person, show and video in them is invented) through an injected fetch. Nothing here reaches
 * the network: the real fetch is replaced by one that fails the test, and the projects folder is a
 * temporary one.
 */
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-stream-sources-'));
process.env.YAPPED_PROJECTS = projects;
after(() => fs.rmSync(projects, { recursive: true, force: true }));
globalThis.fetch = (async () => {
  throw new Error('no network in a test');
}) as typeof fetch;

const { clean, getText, heatOf } = await import('../src/stream/candidates.js');
type Fetcher = import('../src/stream/candidates.js').Fetcher;
const news = await import('../src/stream/sources/news-rss.js');
const channel = await import('../src/stream/sources/youtube-rss.js');
const api = await import('../src/stream/sources/youtube-api.js');
const oembed = await import('../src/stream/sources/oembed.js');
const trends = await import('../src/stream/sources/trends-rss.js');
const hackerNews = await import('../src/stream/sources/hackernews.js');
const bluesky = await import('../src/stream/sources/bluesky.js');

const NOW = Date.parse('2026-12-09T18:00:00Z');
const fixture = (name: string) => fs.readFileSync(fileURLToPath(new URL(`./fixtures/stream/${name}`, import.meta.url)), 'utf8');
const json = (name: string) => JSON.parse(fixture(name)) as Record<string, unknown>;

/** A stand-in for the web: answers every request with one reply, and keeps what was asked. */
function web(reply: (url: URL, init?: RequestInit) => { status?: number; body: unknown } | Promise<never>) {
  const asked: { url: URL; headers: Record<string, string> }[] = [];
  const fetch: Fetcher = async (address, init) => {
    const url = new URL(address);
    asked.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const answer = await reply(url, init);
    return new Response(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body), { status: answer.status ?? 200 });
  };
  return { fetch, asked };
}
const says = (body: unknown, status = 200) => web(() => ({ status, body }));
/** A source that never answers. */
const silent = () => web(() => new Promise<never>(() => undefined));
/** A line that is down. */
const down = () =>
  web(() => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
  });

const FEED = { name: 'The Daily Example', url: 'https://news.example.com/feed.xml', lane: 'news' as const };
const CHANNEL = { id: 'UCfixturefixturefixtur01', name: '' };

test('a publisher\'s feed gives each story\'s headline, link, time and outlet, and the feed\'s own description cut at 300 characters', async () => {
  const { fetch, asked } = says(fixture('news.xml'));
  const { candidates, problem } = await news.read(FEED, { fetch, now: NOW });
  assert.equal(problem, undefined);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.url.href, FEED.url);
  // The story with no link is left out; the rest are in the feed's own order.
  assert.deepEqual(
    candidates.map((c) => c.title),
    ['Nova Quill announces Starfall Odyssey tour dates', 'Starfall Odyssey review: the sequel nobody expected', 'Veteran actor Corin Vale dies at 91', 'Why everyone is arguing about the Lantern Hollow finale', 'Harbor City council approves the new tram line'],
  );
  const tour = candidates[0]!;
  // The description as plain words: the markup, the CDATA wrapper and the escapes are gone.
  const whole =
    'The singer Nova Quill said on Wednesday that the Starfall Odyssey tour will open in Harbor City in March and run for forty nights across three continents, with tickets on sale next week & a second leg promised for the autumn. Fans who bought the game’s deluxe edition are being offered the first pick of the seats, which has already started an argument about whether that is fair to everyone else. The post Nova Quill announces Starfall Odyssey tour dates appeared first on The Daily Example.';
  assert.ok(whole.length > 300);
  assert.equal(tour.summary, clean(whole, 300));
  assert.equal(tour.summary!.length, 300);
  assert.equal(tour.summary, whole.slice(0, 300));
  // Never the article itself.
  assert.ok(!JSON.stringify(candidates).includes('NEVER READ'));
  assert.deepEqual(
    { kind: tour.kind, source: tour.source, url: tour.url, publishedAt: tour.publishedAt, embeddable: tour.embeddable, rights: tour.rights, vetted: tour.vetted, lane: tour.lane, origin: tour.origin },
    {
      kind: 'headline',
      source: 'The Daily Example',
      url: 'https://news.example.com/culture/nova-quill-tour?utm_source=rss&utm_medium=feed',
      publishedAt: '2026-12-09T15:00:00.000Z',
      embeddable: 'no',
      rights: 'link-only',
      vetted: true,
      lane: 'news',
      origin: { from: 'news-rss', at: '2026-12-09T18:00:00.000Z' },
    },
  );
  assert.match(tour.id, /^[a-f0-9]{12}$/);
  // A description escaped twice over reads as words, and an http link is kept as an https one.
  assert.equal(candidates[1]!.summary, 'It shouldn’t work & yet it does. Nine out of ten.');
  assert.equal(candidates[3]!.url, 'https://news.example.com/tv/lantern-hollow-finale-argument/');
  // Hotter the newer it is and the higher the feed puts it.
  assert.ok(candidates[0]!.heat > candidates[2]!.heat && candidates[2]!.heat > candidates[4]!.heat);
});

test('an Atom feed is read the same way, from its summary and never its content', async () => {
  const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Creator Example</title>
  <entry>
    <title type="html">Nova Quill responds after Starfall Odyssey tour backlash</title>
    <link rel="alternate" type="text/html" href="https://creators.example.net/nova-quill-responds"/>
    <link rel="replies" href="https://creators.example.net/nova-quill-responds#comments"/>
    <id>https://creators.example.net/?p=77</id>
    <published>2026-12-09T16:30:00-05:00</published>
    <updated>2026-12-09T17:00:00-05:00</updated>
    <summary type="html">&lt;p&gt;The singer says the seats were always going to be shared out.&lt;/p&gt;</summary>
    <content type="html">&lt;p&gt;THE WHOLE ARTICLE, WHICH IS NEVER READ.&lt;/p&gt;</content>
  </entry>
</feed>`;
  const { candidates, problem } = await news.read({ name: 'Creator Example', url: 'https://creators.example.net/atom.xml', lane: 'drama' }, { fetch: says(atom).fetch, now: NOW });
  assert.equal(problem, undefined);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]!.url, 'https://creators.example.net/nova-quill-responds');
  assert.equal(candidates[0]!.publishedAt, '2026-12-09T21:30:00.000Z');
  assert.equal(candidates[0]!.summary, 'The singer says the seats were always going to be shared out.');
  assert.equal(candidates[0]!.lane, 'drama');
});

test('a channel\'s feed gives each video\'s id, title, channel and time, with its description cut to 400 characters', async () => {
  const { fetch, asked } = says(fixture('youtube.xml'));
  const { candidates, problem } = await channel.read(CHANNEL, { fetch, now: NOW });
  assert.equal(problem, undefined);
  assert.equal(asked[0]!.url.href, 'https://www.youtube.com/feeds/videos.xml?channel_id=UCfixturefixturefixtur01');
  assert.equal(candidates.length, 2); // (the entry with no video id is left out)
  const [ranked, reaction] = candidates as [(typeof candidates)[number], (typeof candidates)[number]];
  assert.deepEqual(
    { kind: ranked.kind, title: ranked.title, source: ranked.source, url: ranked.url, embed: ranked.embed, embeddable: ranked.embeddable, publishedAt: ranked.publishedAt, origin: ranked.origin, rights: ranked.rights, vetted: ranked.vetted },
    {
      kind: 'video',
      title: 'I ranked every Starfall Odyssey boss',
      source: 'Pixel Parlor',
      url: 'https://www.youtube.com/watch?v=vid00000001',
      embed: { provider: 'youtube', videoId: 'vid00000001' },
      // The feed does not say whether a video may be played elsewhere, or how long it is.
      embeddable: 'unknown',
      publishedAt: '2026-12-09T12:00:00.000Z',
      origin: { from: 'youtube-rss', at: '2026-12-09T18:00:00.000Z', id: 'vid00000001' },
      rights: 'embed',
      vetted: true,
    },
  );
  assert.equal(ranked.durationSec, undefined);
  assert.equal(ranked.summary!.length, 400);
  assert.ok(ranked.summary!.startsWith('All fourteen bosses of Starfall Odyssey, ranked from the one that took me four tries'));
  assert.equal(reaction.title, 'Lantern Hollow finale reaction & rant');
  assert.equal(reaction.summary, 'I have thoughts.');
  // The name Joel gave the channel wins over the feed's.
  assert.equal((await channel.read({ ...CHANNEL, name: 'My name for it' }, { fetch, now: NOW })).candidates[0]!.source, 'My name for it');
  assert.equal((await channel.read(CHANNEL, { fetch: says('gone', 404).fetch, now: NOW })).problem, 'YouTube has no channel with that id');
});

test('the trending searches give each term with its searches and the headlines linked to it', async () => {
  const { fetch, asked } = says(fixture('trends.xml'));
  const { candidates, problem } = await trends.read({ geo: 'US' }, { fetch, now: NOW });
  assert.equal(problem, undefined);
  assert.equal(asked[0]!.url.href, 'https://trends.google.com/trending/rss?geo=US');
  const topics = candidates.filter((c) => c.kind === 'topic');
  // The most searched first, whatever order the feed had them in.
  assert.deepEqual(topics.map((c) => c.title), ['lantern hollow', 'nova quill', 'harbor city marathon']);
  assert.ok(topics[0]!.heat > topics[1]!.heat && topics[1]!.heat > topics[2]!.heat);
  assert.equal(topics[0]!.summary, 'One of the most searched things in US today (200K+ searches).');
  assert.equal(topics[0]!.source, 'Google Trends');
  assert.equal(topics[0]!.publishedAt, '2026-12-09T14:00:00.000Z');
  assert.deepEqual(topics[0]!.origin, { from: 'trends', at: '2026-12-09T18:00:00.000Z', id: 'lantern hollow' });
  const linked = candidates.filter((c) => c.kind === 'headline');
  assert.deepEqual(
    linked.map((c) => [c.origin.id, c.source, c.title, c.url]),
    [
      ['lantern hollow', 'Screen Example', 'Lantern Hollow finale leaves fans split', 'https://screen.example.com/lantern-hollow-finale'],
      ['lantern hollow', 'The Daily Example', 'Lantern Hollow creator defends the ending', 'https://news.example.com/tv/lantern-hollow-creator'],
      ['nova quill', 'The Daily Example', 'Nova Quill announces Starfall Odyssey tour dates', 'https://news.example.com/culture/nova-quill-tour'],
    ],
  );
  assert.equal(linked[0]!.summary, 'The last episode aired on Tuesday night.');
  assert.deepEqual([trends.trafficOf('200+'), trends.trafficOf('2,000+'), trends.trafficOf('50K+'), trends.trafficOf('1.5M+'), trends.trafficOf('')], [200, 2000, 50_000, 1_500_000, 0]);
});

test('Hacker News gives its front page, the most points first, and a story with no address points at its discussion', async () => {
  const { fetch, asked } = says(json('hackernews.json'));
  const { candidates, problem } = await hackerNews.read({}, { fetch, now: NOW });
  assert.equal(problem, undefined);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.url.host, 'hn.algolia.com');
  assert.deepEqual(
    candidates.map((c) => [c.title, c.url, c.origin.id]),
    [
      ['Show HN: A tiny feed reader in 200 lines', 'https://tools.example.org/tiny-reader', '90000001'],
      ['Lantern Hollow finale and the economics of streaming', 'https://essays.example.org/lantern-hollow', '90000003'],
      ['Ask HN: What did you build this week?', 'https://news.ycombinator.com/item?id=90000002', '90000002'],
    ],
  );
  assert.equal(candidates[2]!.summary, 'I\'ll start: a clock that runs backwards.');
  assert.ok(candidates.every((c) => c.kind === 'headline' && c.source === 'Hacker News' && c.vetted && c.rights === 'link-only' && c.lane === 'internet'));
});

test('Bluesky gives a listed handle\'s own posts as vetted and a search\'s as not, and with nothing listed asks nothing', async () => {
  const replies = json('bluesky.json');
  const { fetch, asked } = web((url) => ({ body: url.pathname.endsWith('getAuthorFeed') ? replies.author : replies.search }));
  const { candidates, problem } = await bluesky.read({ handles: ['@PixelParlor.example.social'], queries: ['starfall odyssey'] }, { fetch, now: NOW });
  assert.equal(problem, undefined);
  assert.deepEqual(asked.map((a) => `${a.url.host}${a.url.pathname}`).sort(), ['public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed', 'public.api.bsky.app/xrpc/app.bsky.feed.searchPosts']);
  assert.equal(asked.find((a) => a.url.pathname.endsWith('getAuthorFeed'))!.url.searchParams.get('actor'), 'pixelparlor.example.social');
  assert.equal(asked.find((a) => a.url.pathname.endsWith('searchPosts'))!.url.searchParams.get('q'), 'starfall odyssey');
  // The reply, the repost, the labelled post and the one with no words are all left out.
  assert.deepEqual(
    candidates.map((c) => ({ title: c.title, text: c.text, author: c.author, via: c.via, url: c.url, vetted: c.vetted, rights: c.rights, kind: c.kind })),
    [
      {
        title: '@pixelparlor.example.social on Bluesky',
        text: 'Hot take: the Lantern Hollow finale was perfect and you are all wrong.',
        author: '@pixelparlor.example.social',
        via: 'Bluesky',
        url: 'https://bsky.app/profile/pixelparlor.example.social/post/3kfixture001',
        vetted: true,
        rights: 'own-words',
        kind: 'post',
      },
      {
        title: '@stranger.example.social on Bluesky',
        text: 'Starfall Odyssey is the best game of the year, fight me.',
        author: '@stranger.example.social',
        via: 'Bluesky',
        url: 'https://bsky.app/profile/stranger.example.social/post/3kfixture004',
        vetted: false,
        rights: 'own-words',
        kind: 'post',
      },
    ],
  );
  assert.equal(candidates[0]!.origin.id, 'at://did:plc:fixture0001/app.bsky.feed.post/3kfixture001');

  const idle = says({});
  const none = await bluesky.read({ handles: [], queries: [] }, { fetch: idle.fetch, now: NOW });
  assert.equal(idle.asked.length, 0);
  assert.deepEqual(none, { candidates: [], problem: 'no handles or searches are listed in config/stream-sources.json' });

  // One of the two down: what the other gave is kept, and the reason names which was not read.
  const half = web((url) => (url.pathname.endsWith('searchPosts') ? { status: 403, body: { error: 'AuthMissing' } } : { body: replies.author }));
  const partly = await bluesky.read({ handles: ['pixelparlor.example.social'], queries: ['starfall odyssey'] }, { fetch: half.fetch, now: NOW });
  assert.equal(partly.candidates.length, 1);
  assert.equal(partly.problem, 'the search "starfall odyssey" (turned the request away (answered 403, AuthMissing))');
});

test('with no YOUTUBE_API_KEY the YouTube reader asks nothing and says so', async () => {
  const { fetch, asked } = says({});
  const got = await api.read({ videoIds: ['vid00000001'], geo: 'US' }, { fetch, now: NOW, key: null });
  assert.equal(asked.length, 0);
  assert.deepEqual(got, { candidates: [], facts: {}, units: 0, problem: 'was not asked: there is no YOUTUBE_API_KEY in .env' });
  const searched = await api.search({ topics: ['lantern hollow'], geo: 'US' }, { fetch, now: NOW, key: null });
  assert.equal(asked.length, 0);
  assert.deepEqual(searched, { candidates: [], units: 0, found: [], problem: 'was not searched: there is no YOUTUBE_API_KEY in .env' });
});

test('with a key, YouTube says how long each video is and whether it can be embedded, and gives its most popular; the key rides in a header only', async () => {
  const replies = json('youtube-api.json');
  const { fetch, asked } = web((url) => ({ body: url.searchParams.get('chart') ? replies.popular : replies.videos }));
  const got = await api.read({ videoIds: ['vid00000001', 'vid00000002', 'vid00000001', 'not-an-id'], geo: 'US' }, { fetch, now: NOW, key: 'TEST-KEY-123' });
  assert.equal(got.problem, undefined);
  assert.deepEqual(got.facts, { vid00000001: { durationSec: 750, embeddable: true }, vid00000002: { durationSec: 58, embeddable: false } });
  assert.equal(got.units, 2);
  assert.equal(asked.length, 2);
  assert.equal(asked[0]!.url.searchParams.get('id'), 'vid00000001,vid00000002');
  assert.equal(asked[1]!.url.searchParams.get('regionCode'), 'US');
  for (const request of asked) {
    assert.equal(request.headers['x-goog-api-key'], 'TEST-KEY-123');
    assert.ok(!request.url.href.includes('TEST-KEY-123'), 'the key is never in the address');
  }
  // The live stream is not a clip; the two that are come in the chart's order, as strangers' work.
  assert.deepEqual(
    got.candidates.map((c) => ({ title: c.title, source: c.source, durationSec: c.durationSec, embeddable: c.embeddable, music: c.music, vetted: c.vetted, from: c.origin.from, id: c.origin.id })),
    [
      { title: 'Nova Quill - Starfall (Official Video)', source: 'Nova Quill', durationSec: 221, embeddable: 'yes', music: true, vetted: false, from: 'youtube-api', id: 'pop00000001' },
      { title: 'We built a boat out of pizza boxes', source: 'Garage Gremlins', durationSec: 3723, embeddable: 'yes', music: undefined, vetted: false, from: 'youtube-api', id: 'pop00000002' },
    ],
  );
  assert.deepEqual([api.secondsOf('PT4M13S'), api.secondsOf('PT1H'), api.secondsOf('P1DT2S'), api.secondsOf('P0D'), api.secondsOf('soon'), api.secondsOf(undefined)], [253, 3600, 86_402, 0, 0, 0]);
});

test('a YouTube search asks once per topic and once more for the lengths, and a spent quota is said in plain words without the key', async () => {
  const replies = json('youtube-api.json');
  const { fetch, asked } = web((url) => ({ body: url.pathname.endsWith('/search') ? replies.search : replies.searchDetails }));
  const got = await api.search({ topics: ['lantern hollow', 'nova quill'], geo: 'US' }, { fetch, now: NOW, key: 'TEST-KEY-123' });
  assert.equal(got.problem, undefined);
  assert.equal(got.units, 201);
  assert.deepEqual(asked.map((a) => a.url.pathname.split('/').at(-1)), ['search', 'search', 'videos']);
  // Which topic's search gave which videos, so whoever asked can remember the search and not pay for it twice.
  assert.deepEqual(got.found, [
    { topic: 'lantern hollow', videoIds: ['sea00000001'] },
    { topic: 'nova quill', videoIds: ['sea00000001'] },
  ]);
  assert.equal(asked[0]!.url.searchParams.get('q'), 'lantern hollow');
  assert.equal(asked[0]!.url.searchParams.get('videoEmbeddable'), 'true');
  // (The same video found for both topics is still one video: the gathering drops the second.)
  assert.equal(got.candidates.length, 2);
  assert.deepEqual(
    { title: got.candidates[0]!.title, source: got.candidates[0]!.source, durationSec: got.candidates[0]!.durationSec, embeddable: got.candidates[0]!.embeddable, vetted: got.candidates[0]!.vetted },
    { title: 'Lantern Hollow ending explained \'properly\'', source: 'Recap Example', durationSec: 540, embeddable: 'yes', vetted: false },
  );

  const spent = says(replies.quotaSpent, 403);
  const refused = await api.read({ videoIds: ['vid00000001'], geo: 'US' }, { fetch: spent.fetch, now: NOW, key: 'TEST-KEY-123' });
  // (The look-up and the chart went out together and were both turned away: the reason is said once.)
  assert.equal(refused.problem, 'has no quota left for today (it comes back at midnight Pacific time)');
  assert.equal(spent.asked.length, 2);
  assert.ok(!JSON.stringify(refused).includes('TEST-KEY-123'));
  // What to do comes first, YouTube's own number and reason last.
  const badKey = await api.read({ videoIds: [], geo: 'US' }, { fetch: says({ error: { errors: [{ reason: 'keyInvalid' }] } }, 400).fetch, now: NOW, key: 'TEST-KEY-123' });
  assert.equal(badKey.problem, 'turned the YOUTUBE_API_KEY away: check the key, and that the YouTube Data API v3 is switched on for it (answered 400, keyInvalid)');
  assert.ok(!JSON.stringify(badKey).includes('TEST-KEY-123'));
  const bare = await api.read({ videoIds: [], geo: 'US' }, { fetch: says('Forbidden', 403).fetch, now: NOW, key: 'TEST-KEY-123' });
  assert.equal(bare.problem, 'turned the YOUTUBE_API_KEY away: check the key, and that the YouTube Data API v3 is switched on for it (answered 403)');
});

test('YouTube is given one time limit for a whole reading: its requests go out together, and at most 200 videos are asked about', async () => {
  // 230 ids: the first 200 are asked about, fifty to a request, with the chart, all before any answer comes back.
  const ids = Array.from({ length: 230 }, (_, i) => `many${String(i).padStart(7, '0')}`);
  let waiting: (() => void)[] = [];
  let most = 0;
  const { fetch, asked } = web(async (url) => {
    // Every request is held until all five are waiting. Asked one after another, the first would wait for ever.
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
      most = Math.max(most, waiting.length);
      if (waiting.length === 5) {
        for (const go of waiting) go();
        waiting = [];
      }
    });
    const wanted = (url.searchParams.get('id') ?? '').split(',').filter(Boolean);
    return { body: { items: wanted.map((id) => ({ id, contentDetails: { duration: 'PT5M' }, status: { embeddable: true } })) } } as never;
  });
  const got = await api.read({ videoIds: ids, geo: 'US' }, { fetch, now: NOW, key: 'TEST-KEY-123', timeoutMs: 3000 });
  assert.equal(got.problem, undefined);
  assert.equal(most, 5, 'the four look-ups and the chart were all asked before any was answered');
  assert.equal(api.LOOK_UP_AT_MOST, 200);
  assert.equal(got.units, 5);
  assert.deepEqual(Object.keys(got.facts).sort(), ids.slice(0, 200));
  const lookedUp = asked.filter((a) => a.url.searchParams.get('id'));
  assert.deepEqual(lookedUp.map((a) => a.url.searchParams.get('id')!.split(',').length), [50, 50, 50, 50]);

  // A search and the look-up after it share the one limit. One search answered and one never did, so the
  // time was spent: the look-up is not made, the videos found are still offered, and the reason says so.
  const replies = json('youtube-api.json');
  const slow = web((url) => (url.searchParams.get('q') === 'nova quill' ? new Promise<never>(() => undefined) : { body: url.pathname.endsWith('/search') ? replies.search : replies.searchDetails }));
  const searched = await api.search({ topics: ['lantern hollow', 'nova quill'], geo: 'US' }, { fetch: slow.fetch, now: NOW, key: 'TEST-KEY-123', timeoutMs: 300 });
  assert.deepEqual(slow.asked.map((a) => a.url.pathname.split('/').at(-1)), ['search', 'search']);
  assert.equal(searched.problem, 'did not answer within 0.3 seconds; ran out of its 0.3 seconds before it said how long the videos it found are');
  assert.deepEqual(searched.candidates.map((c) => [c.embed?.videoId, c.embeddable, c.durationSec]), [['sea00000001', 'yes', undefined]]);
  // Only the search that was answered is remembered as made.
  assert.deepEqual(searched.found, [{ topic: 'lantern hollow', videoIds: ['sea00000001'] }]);
  assert.equal(searched.units, 200);
});

test('a pasted YouTube address is named through oEmbed; 401 or 403 means it cannot be embedded, and anything else leaves that unknown', async () => {
  const { fetch, asked } = says(json('oembed.json'));
  const named = await oembed.read({ url: 'https://youtu.be/vid00000001?si=abc' }, { fetch, now: NOW });
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.url.origin + asked[0]!.url.pathname, 'https://www.youtube.com/oembed');
  assert.equal(asked[0]!.url.searchParams.get('url'), 'https://www.youtube.com/watch?v=vid00000001');
  // A good answer names it, and still does not prove it will play on another site.
  assert.equal(named.embeddable, 'unknown');
  assert.equal(named.problem, undefined);
  assert.deepEqual(
    { title: named.candidates[0]!.title, source: named.candidates[0]!.source, embed: named.candidates[0]!.embed, embeddable: named.candidates[0]!.embeddable },
    { title: 'I ranked every Starfall Odyssey boss', source: 'Pixel Parlor', embed: { provider: 'youtube', videoId: 'vid00000001' }, embeddable: 'unknown' },
  );
  for (const status of [401, 403]) {
    const refused = await oembed.read({ url: 'https://www.youtube.com/watch?v=vid00000001' }, { fetch: says('Unauthorized', status).fetch, now: NOW });
    assert.deepEqual(refused, { candidates: [], embeddable: 'no', problem: 'YouTube says this video may not be played on other sites' });
  }
  assert.deepEqual(await oembed.read({ url: 'https://www.youtube.com/watch?v=vid00000001' }, { fetch: says('Not Found', 404).fetch, now: NOW }), { candidates: [], embeddable: 'unknown', problem: 'YouTube has no video at that address' });
  assert.deepEqual(await oembed.read({ url: 'https://www.youtube.com/watch?v=vid00000001' }, { fetch: says('oops', 500).fetch, now: NOW }), { candidates: [], embeddable: 'unknown', problem: 'YouTube is having trouble: try again later (answered 500)' });
  // Not a YouTube address: nothing is asked of anyone.
  const other = says({});
  assert.equal((await oembed.read({ url: 'https://x.com/someone/status/1' }, { fetch: other.fetch, now: NOW })).problem, 'that is not the address of a YouTube video');
  assert.equal(other.asked.length, 0);
});

/** Every reader that reads a feed or a page, asked the same way. */
const READERS: [string, (fetch: Fetcher, timeoutMs?: number) => Promise<{ candidates: unknown[]; problem?: string }>][] = [
  ['news', (fetch, timeoutMs) => news.read(FEED, { fetch, now: NOW, timeoutMs })],
  ['channel', (fetch, timeoutMs) => channel.read(CHANNEL, { fetch, now: NOW, timeoutMs })],
  ['trends', (fetch, timeoutMs) => trends.read({ geo: 'US' }, { fetch, now: NOW, timeoutMs })],
  ['hacker news', (fetch, timeoutMs) => hackerNews.read({}, { fetch, now: NOW, timeoutMs })],
  ['bluesky', (fetch, timeoutMs) => bluesky.read({ handles: ['pixelparlor.example.social'], queries: [] }, { fetch, now: NOW, timeoutMs })],
  ['youtube', (fetch, timeoutMs) => api.read({ videoIds: ['vid00000001'], geo: 'US' }, { fetch, now: NOW, timeoutMs, key: 'TEST-KEY-123' })],
  ['oembed', (fetch, timeoutMs) => oembed.read({ url: 'https://youtu.be/vid00000001' }, { fetch, now: NOW, timeoutMs })],
];

test('a malformed reply is a problem in plain words, never a throw', async () => {
  for (const [name, read] of READERS) {
    for (const body of ['<html><body>Please sign in</body></html>', '<rss version="2.0"><channel><item><title>cut off mid', '{"hits": "not a list"', '']) {
      const got = await read(says(body).fetch);
      assert.deepEqual(got.candidates, [], `${name}: ${body.slice(0, 20)}`);
      assert.ok(got.problem && got.problem.length > 5, `${name} says why: ${body.slice(0, 20)}`);
    }
  }
  assert.equal((await news.read(FEED, { fetch: says('<html><body>Please sign in</body></html>').fetch, now: NOW })).problem, 'answered with something that is not a feed');
  assert.equal((await news.read(FEED, { fetch: says('<rss version="2.0"><channel><item><title>cut off mid').fetch, now: NOW })).problem, 'answered with a feed that is cut off or broken');
  // A feed that is whole and simply empty is not a problem.
  assert.deepEqual(await news.read(FEED, { fetch: says('<rss version="2.0"><channel><title>Quiet day</title></channel></rss>').fetch, now: NOW }), { candidates: [] });
  // A feed that is whole and gives its stories no dates is not broken: it is said for what it is.
  const undated = '<rss version="2.0"><channel><item><title>A story with no date</title><link>https://news.example.com/a</link></item><item><title>Another one</title><link>https://news.example.com/b</link></item></channel></rss>';
  assert.deepEqual(await news.read(FEED, { fetch: says(undated).fetch, now: NOW }), { candidates: [], problem: 'gives its stories no dates, so none could be placed in this week' });
  // One dated story among them is offered, and the feed is not a problem.
  const mixed = undated.replace('</link></item></channel>', '</link><pubDate>Wed, 09 Dec 2026 15:00:00 GMT</pubDate></item></channel>');
  const some = await news.read(FEED, { fetch: says(mixed).fetch, now: NOW });
  assert.deepEqual([some.problem, some.candidates.map((c) => c.title)], [undefined, ['Another one']]);
});

test('a source that does not answer in time, is down or refuses is unavailable with the reason, never a throw', async () => {
  for (const [name, read] of READERS) {
    const late = await read(silent().fetch, 30);
    assert.deepEqual(late.candidates, [], name);
    assert.match(late.problem!, /did not answer within/, name);
    const off = await read(down().fetch);
    assert.deepEqual(off.candidates, [], name);
    assert.match(off.problem!, /could not be found from this computer: check the internet connection \(ENOTFOUND\)/, name);
    const refused = await read(says('no', 503).fetch);
    assert.deepEqual(refused.candidates, [], name);
    assert.match(refused.problem!, /is having trouble: try again later \(answered 503\)/, name);
  }
});

test('why a source gave nothing is said in plain words with what to do, and the system\'s own code comes last in brackets', async () => {
  const failing = (code: string) =>
    web(() => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code } });
    }).fetch;
  const why = async (fetch: Fetcher) => {
    const got = await getText({ fetch }, 'https://news.example.com/feed.xml');
    return got.ok ? 'it answered' : got.why;
  };
  assert.equal(await why(failing('ENOTFOUND')), 'could not be found from this computer: check the internet connection (ENOTFOUND)');
  assert.equal(await why(failing('EAI_AGAIN')), 'could not be found from this computer: check the internet connection (EAI_AGAIN)');
  assert.equal(await why(failing('ECONNREFUSED')), 'refused the connection: try again later (ECONNREFUSED)');
  assert.equal(await why(failing('ECONNRESET')), 'cut the connection: try again later (ECONNRESET)');
  assert.equal(await why(failing('ETIMEDOUT')), 'did not answer: try again later (ETIMEDOUT)');
  assert.equal(await why(failing('CERT_HAS_EXPIRED')), 'could not be reached (CERT_HAS_EXPIRED)');
  assert.equal(await why(says('no', 401).fetch), 'turned the request away (answered 401)');
  assert.equal(await why(says({ error: 'AuthMissing' }, 403).fetch), 'turned the request away (answered 403, AuthMissing)');
  assert.equal(await why(says('gone', 404).fetch), 'has nothing at that address (answered 404)');
  assert.equal(await why(says('slow down', 429).fetch), 'says it is being asked too often: try again later (answered 429)');
  assert.equal(await why(says('oops', 502).fetch), 'is having trouble: try again later (answered 502)');
  assert.equal(await why(says('what', 400).fetch), 'did not accept the request (answered 400)');
  // The site's own reason is also handed on by itself, for a reader that knows what it means.
  const refused = await getText({ fetch: says({ error: { errors: [{ reason: 'quotaExceeded' }] } }, 403).fetch }, 'https://news.example.com/feed.xml');
  assert.deepEqual(refused, { ok: false, status: 403, why: 'turned the request away (answered 403, quotaExceeded)', reason: 'quotaExceeded' });
  // As a source's line reads: its name, then why.
  assert.equal((await hackerNews.read({}, { fetch: failing('ENOTFOUND'), now: NOW })).problem, 'could not be found from this computer: check the internet connection (ENOTFOUND)');
});

test('a request waits six seconds unless told otherwise, and the wait ends even when the other end never does', async () => {
  const started = Date.now();
  const got = await getText({ fetch: silent().fetch, timeoutMs: 40 }, 'https://news.example.com/feed.xml');
  assert.deepEqual(got, { ok: false, status: null, why: 'did not answer within 0 seconds' });
  assert.ok(Date.now() - started < 2000);
  const { READ_LIMIT_MS } = await import('../src/stream/candidates.js');
  assert.equal(READ_LIMIT_MS, 6000);
});

test('heat is mostly how new a thing is and partly how high its source put it', () => {
  const at = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString();
  assert.equal(heatOf(at(0), 1, NOW), 1);
  assert.equal(heatOf(at(18), 1, NOW), 0.7); // half as new after eighteen hours
  assert.equal(heatOf(at(0), 0, NOW), 0.6);
  assert.ok(heatOf(at(2), 0.2, NOW) > heatOf(at(40), 1, NOW)); // this morning's, low in its feed, beats yesterday's lead
  assert.ok(heatOf('not a date', 1, NOW) > 0 && heatOf('not a date', 1, NOW) < 1);
  for (const heat of [heatOf(at(-5), 7, NOW), heatOf(at(1000), -3, NOW)]) assert.ok(heat >= 0 && heat <= 1);
});
