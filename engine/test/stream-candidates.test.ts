import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * A day's raw material gathered from every source at once, against the hand-written replies in
 * test/fixtures/stream (all invented) through an injected fetch: what is the same thing twice, what is
 * hottest, what belongs together, what the file looks like, and what happens when a source is down. Then
 * the same topics as the games get them. Nothing reaches the network, and the projects folder is a
 * temporary one.
 */
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-stream-candidates-'));
process.env.YAPPED_PROJECTS = projects;
after(() => fs.rmSync(projects, { recursive: true, force: true }));
globalThis.fetch = (async () => {
  throw new Error('no network in a test');
}) as typeof fetch;

const { addressKey, candidate, candidateId, freeTrends, gather, groupCandidates, isDay, loadSources, localDay, readSources, readTopics, topicsFile, withoutDuplicates } = await import('../src/stream/candidates.js');
type Candidate = import('../src/stream/candidates.js').Candidate;
type Fetcher = import('../src/stream/candidates.js').Fetcher;
type Found = import('../src/stream/candidates.js').Found;
type StreamSources = import('../src/stream/candidates.js').StreamSources;
type TopicsFile = import('../src/stream/candidates.js').TopicsFile;
type Trend = import('../src/trends.js').Trend;

const NOW = Date.parse('2026-12-09T18:00:00Z');
const DAY = '2026-12-09';
const fixture = (name: string) => fs.readFileSync(fileURLToPath(new URL(`./fixtures/stream/${name}`, import.meta.url)), 'utf8');
const json = (name: string) => JSON.parse(fixture(name)) as Record<string, unknown>;
/** A projects folder of this test's own. */
const folder = () => fs.mkdtempSync(path.join(projects, 'p-'));

/** A second outlet, so two sources can agree on a story. */
const CREATORS = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Creator Example</title>
  <entry>
    <title>Nova Quill responds after Starfall Odyssey tour backlash</title>
    <link rel="alternate" href="https://creators.example.net/nova-quill-responds"/>
    <published>2026-12-09T11:30:00-05:00</published>
    <summary>The singer says the seats were always going to be shared out.</summary>
  </entry>
  <entry>
    <title>Garage Gremlins hit ten million subscribers</title>
    <link rel="alternate" href="https://creators.example.net/garage-gremlins-ten-million"/>
    <published>2026-12-09T08:00:00-05:00</published>
    <summary>The channel that builds boats out of pizza boxes passed the mark overnight.</summary>
  </entry>
</feed>`;

const SOURCES: StreamSources = {
  v: 1,
  youtubeChannels: [{ id: 'UCfixturefixturefixtur01', name: 'Pixel Parlor' }],
  feeds: [
    { name: 'The Daily Example', url: 'https://news.example.com/feed.xml', lane: 'news' },
    { name: 'Creator Example', url: 'https://creators.example.net/atom.xml', lane: 'drama' },
  ],
  bluesky: { handles: ['pixelparlor.example.social'], queries: ['starfall odyssey'] },
  trendsGeo: 'US',
  hackerNews: true,
  youtubeSearch: false,
};

/** A stand-in for the whole web: each source answers with its fixture, unless it is named as down. */
function web(down: string[] = []) {
  const asked: URL[] = [];
  const api = json('youtube-api.json');
  const sky = json('bluesky.json');
  const fetch: Fetcher = async (address) => {
    const url = new URL(address);
    asked.push(url);
    if (down.some((host) => url.host.includes(host))) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const say = (body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body));
    if (url.host === 'trends.google.com') return say(fixture('trends.xml'));
    if (url.host === 'news.example.com') return say(fixture('news.xml'));
    if (url.host === 'creators.example.net') return say(CREATORS);
    if (url.host === 'www.youtube.com' && url.pathname === '/feeds/videos.xml') return say(fixture('youtube.xml'));
    if (url.host === 'hn.algolia.com') return say(json('hackernews.json'));
    if (url.host === 'public.api.bsky.app') return say(url.pathname.endsWith('getAuthorFeed') ? sky.author : sky.search);
    if (url.host === 'www.googleapis.com' && url.pathname.endsWith('/search')) return say(api.search);
    if (url.host === 'www.googleapis.com') return say(url.searchParams.get('chart') ? api.popular : (url.searchParams.get('id') ?? '').startsWith('sea') ? api.searchDetails : api.videos);
    return new Response('nothing here', { status: 404 });
  };
  return { fetch, asked };
}

const noTopics = async () => [] as Trend[];
const titled = (file: TopicsFile, id: string) => file.candidates.find((c) => c.id === id)!.title;
const group = (file: TopicsFile, topic: string) => file.groups.find((g) => g.topic === topic)!;

test('a day is gathered from every source into one file: each source\'s line, everything once and hottest first, and the day\'s topics', async () => {
  const root = folder();
  const { fetch, asked } = web();
  const file = await gather(SOURCES, { fetch, now: NOW, projects: root, day: DAY, youtubeKey: 'TEST-KEY-123', kept: noTopics });

  // The file is the one written, whole.
  assert.equal(topicsFile(DAY, root), path.join(root, '_stream', 'topics', '2026-12-09.json'));
  assert.deepEqual(JSON.parse(fs.readFileSync(topicsFile(DAY, root), 'utf8')), JSON.parse(JSON.stringify(file)));
  assert.deepEqual(await readTopics(DAY, root), JSON.parse(JSON.stringify(file)));
  assert.deepEqual(fs.readdirSync(path.join(root, '_stream', 'topics')), ['2026-12-09.json']); // (no half-written file left beside it)
  assert.deepEqual(Object.keys(file), ['v', 'day', 'at', 'sources', 'groups', 'candidates']);
  assert.deepEqual([file.v, file.day, file.at], [1, DAY, '2026-12-09T18:00:00.000Z']);

  // Every source has its line.
  assert.deepEqual(
    file.sources.map((s) => [s.name, s.state]),
    [
      ['trends', 'used'],
      ['news-rss', 'used'],
      ['youtube-rss', 'used'],
      ['hackernews', 'used'],
      ['bluesky', 'used'],
      ['youtube-api', 'used'],
      ['kept-topics', 'unavailable'],
    ],
  );
  const said = Object.fromEntries(file.sources.map((s) => [s.name, s.detail]));
  assert.equal(said.trends, '3 trending searches in US with 3 linked headlines.');
  assert.equal(said['news-rss'], '2 of 2 feeds answered with 6 headlines from this week.');
  assert.equal(said['youtube-rss'], '1 of 1 channel answered with 2 videos from this week.');
  assert.equal(said.hackernews, '3 stories from the front page of Hacker News.');
  assert.equal(said.bluesky, '2 posts from Bluesky.');
  assert.equal(said['youtube-api'], 'YouTube gave the length and embedding of 2 videos and 2 more videos to choose from. It costs quota, not money: about 2 of the 10,000 units a day that the YouTube chat reader also uses.');
  assert.ok(file.sources.every((s) => s.at === file.at && s.detail.length > 0));
  // The key went nowhere but a header, and no search was made: Joel has not turned it on.
  assert.ok(!asked.some((url) => url.href.includes('TEST-KEY-123')));
  assert.ok(!asked.some((url) => url.host === 'www.googleapis.com' && url.pathname.endsWith('/search')));
  assert.ok(!JSON.stringify(file).includes('TEST-KEY-123'));

  // Everything once, hottest first.
  const ids = file.candidates.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(file.candidates.map((c) => c.heat), [...file.candidates.map((c) => c.heat)].sort((a, b) => b - a));
  assert.ok(file.candidates.every((c) => c.heat >= 0 && c.heat <= 1 && /^[a-f0-9]{12}$/.test(c.id)));
  // The story Google linked and the publisher's own feed both gave is one candidate, with the feed's description.
  const tour = file.candidates.filter((c) => c.title === 'Nova Quill announces Starfall Odyssey tour dates');
  assert.equal(tour.length, 1);
  assert.equal(tour[0]!.id, candidateId('news.example.com/culture/nova-quill-tour'));
  assert.ok(tour[0]!.summary!.startsWith('The singer Nova Quill said on Wednesday'));
  // Three weeks old is not this week's.
  assert.ok(!file.candidates.some((c) => c.title.includes('tram line')));
  // What YouTube said about the channel's videos is written onto them.
  const ranked = file.candidates.find((c) => c.embed?.videoId === 'vid00000001')!;
  assert.deepEqual([ranked.durationSec, ranked.embeddable, ranked.rights, ranked.vetted], [750, 'yes', 'embed', true]);
  const reaction = file.candidates.find((c) => c.embed?.videoId === 'vid00000002')!;
  assert.deepEqual([reaction.durationSec, reaction.embeddable, reaction.rights], [58, 'no', 'link-only']);
  const official = file.candidates.find((c) => c.embed?.videoId === 'pop00000001')!;
  assert.deepEqual([official.music, official.vetted, official.origin.from], [true, false, 'youtube-api']);
  // A stranger's post found by a search is offered, marked as not vetted.
  assert.equal(file.candidates.find((c) => c.author === '@stranger.example.social')!.vetted, false);
  assert.equal(file.candidates.find((c) => c.author === '@pixelparlor.example.social')!.vetted, true);
  // The headline about a death is there for the planner to leave out and say why: nothing is hidden here.
  assert.ok(file.candidates.some((c) => c.title === 'Veteran actor Corin Vale dies at 91'));

  // The day's topics: what two sources agree on first, the search nobody wrote about last.
  assert.deepEqual(file.groups.map((g) => g.topic), ['Nova Quill', 'Starfall Odyssey', 'Lantern Hollow', 'harbor city marathon']);
  const hollow = group(file, 'Lantern Hollow');
  // A group's `what` is its first linked headline, and its things are the term and the names its titles repeat.
  assert.equal(hollow.what, 'Lantern Hollow finale leaves fans split');
  assert.deepEqual(hollow.things, ['Lantern Hollow']);
  assert.deepEqual(
    hollow.ids.map((id) => titled(file, id)).sort(),
    [
      '@pixelparlor.example.social on Bluesky',
      'Lantern Hollow creator defends the ending',
      'Lantern Hollow finale and the economics of streaming',
      'Lantern Hollow finale leaves fans split',
      'Lantern Hollow finale reaction & rant',
      'Why everyone is arguing about the Lantern Hollow finale',
      'lantern hollow',
    ],
  );
  const quill = group(file, 'Nova Quill');
  assert.equal(quill.what, 'Nova Quill announces Starfall Odyssey tour dates');
  assert.deepEqual(quill.things, ['Nova Quill', 'Starfall Odyssey']);
  // A name two outlets, a channel and a post all carry is a topic too, though nobody searched for it.
  const odyssey = group(file, 'Starfall Odyssey');
  assert.deepEqual(odyssey.things, ['Starfall Odyssey', 'Nova Quill']);
  assert.equal(odyssey.ids.length, 5);
  const marathon = group(file, 'harbor city marathon');
  assert.equal(marathon.what, 'One of the most searched things in US today (2,000+ searches).');
  assert.deepEqual(marathon.things, ['harbor city marathon']);
  // Every id a group names is a candidate in the file, hottest first.
  for (const g of file.groups) {
    const heats = g.ids.map((id) => file.candidates.find((c) => c.id === id)!.heat);
    assert.deepEqual(heats, [...heats].sort((a, b) => b - a), g.topic);
  }
});

test('with the Bluesky reader failing, the file lists bluesky as unavailable with its reason and still holds the other sources\' candidates', async () => {
  const root = folder();
  const file = await gather(SOURCES, { fetch: web(['bsky.app']).fetch, now: NOW, projects: root, day: DAY, youtubeKey: null, kept: noTopics });
  const bluesky = file.sources.find((s) => s.name === 'bluesky')!;
  assert.equal(bluesky.state, 'unavailable');
  assert.equal(bluesky.detail, 'Bluesky: @pixelparlor.example.social (refused the connection: try again later (ECONNREFUSED)); the search "starfall odyssey" (refused the connection: try again later (ECONNREFUSED)).');
  assert.ok(!file.candidates.some((c) => c.origin.from === 'bluesky'));
  for (const from of ['trends', 'news-rss', 'youtube-rss', 'hackernews']) assert.ok(file.candidates.some((c) => c.origin.from === from), from);
  assert.deepEqual(file.sources.filter((s) => s.state === 'used').map((s) => s.name), ['trends', 'news-rss', 'youtube-rss', 'hackernews']);
  // No key: YouTube is not asked, the line says what that costs Joel, and the videos are still offered.
  const youtube = file.sources.find((s) => s.name === 'youtube-api')!;
  assert.equal(youtube.state, 'unavailable');
  assert.match(youtube.detail, /^There is no YOUTUBE_API_KEY in \.env, so the length of a video and whether it can be embedded are not known/);
  const ranked = file.candidates.find((c) => c.embed?.videoId === 'vid00000001')!;
  assert.deepEqual([ranked.durationSec, ranked.embeddable], [undefined, 'unknown']);
  assert.deepEqual(JSON.parse(fs.readFileSync(topicsFile(DAY, root), 'utf8')), JSON.parse(JSON.stringify(file)));
});

test('one feed of several down leaves the others, and the line names the one that was not read', async () => {
  const file = await gather(SOURCES, { fetch: web(['creators.example.net']).fetch, now: NOW, projects: folder(), day: DAY, youtubeKey: null, kept: noTopics });
  const news = file.sources.find((s) => s.name === 'news-rss')!;
  assert.equal(news.state, 'used');
  assert.equal(news.detail, '1 of 2 feeds answered with 4 headlines from this week. Not read: Creator Example (refused the connection: try again later (ECONNREFUSED)).');
  assert.ok(file.candidates.some((c) => c.source === 'The Daily Example'));
  assert.ok(!file.candidates.some((c) => c.source === 'Creator Example'));
});

test('with every source down the file is still written, with no candidates and each source\'s reason', async () => {
  const root = folder();
  const failing: Fetcher = async () => {
    throw new Error('the network is unplugged');
  };
  const file = await gather(SOURCES, { fetch: failing, now: NOW, projects: root, day: DAY, youtubeKey: 'TEST-KEY-123', kept: noTopics });
  assert.deepEqual(file.candidates, []);
  assert.deepEqual(file.groups, []);
  assert.deepEqual(file.sources.map((s) => [s.name, s.state]), [
    ['trends', 'unavailable'],
    ['news-rss', 'unavailable'],
    ['youtube-rss', 'unavailable'],
    ['hackernews', 'unavailable'],
    ['bluesky', 'unavailable'],
    ['youtube-api', 'unavailable'],
    ['kept-topics', 'unavailable'],
  ]);
  const said = Object.fromEntries(file.sources.map((s) => [s.name, s.detail]));
  assert.equal(said.trends, 'Google Trends could not be reached (the network is unplugged).');
  assert.equal(said['news-rss'], 'None of the 2 feeds could be read: The Daily Example (could not be reached (the network is unplugged)); Creator Example (could not be reached (the network is unplugged)).');
  assert.equal(said['youtube-rss'], 'None of the 1 channel could be read: Pixel Parlor (could not be reached (the network is unplugged)).');
  assert.equal(said.hackernews, 'Hacker News could not be reached (the network is unplugged).');
  assert.equal(said['youtube-api'], 'YouTube could not be reached (the network is unplugged).');
  assert.deepEqual(await readTopics(DAY, root), file);
  // The games then get no topics from it, rather than none that look like some.
  assert.deepEqual(await freeTrends(DAY, { projects: root, now: NOW }), { at: file.at, trends: [], from: 'free feeds' });
});

test('with nothing listed nothing is asked of a source, and each line says what to add', async () => {
  const { fetch, asked } = web();
  const empty = readSources({ hackerNews: false });
  const file = await gather(empty, { fetch, now: NOW, projects: folder(), day: DAY, youtubeKey: null, kept: noTopics });
  // (The trending searches need no list.)
  assert.deepEqual(asked.map((url) => url.host), ['trends.google.com']);
  const said = Object.fromEntries(file.sources.map((s) => [s.name, `${s.state}: ${s.detail}`]));
  assert.equal(said['news-rss'], 'unavailable: No feed is being read: config/stream-sources.json lists none that can be used. Each needs a name and a web address.');
  assert.equal(said['youtube-rss'], 'unavailable: No YouTube channel is being read: config/stream-sources.json lists none that can be used. Add the ones you react to, each by its channel id: on YouTube open the channel, About, Share, Copy channel ID.');
  assert.equal(said.hackernews, 'unavailable: Turned off in config/stream-sources.json (hackerNews).');
  assert.equal(said.bluesky, 'unavailable: Bluesky: no handles or searches are listed in config/stream-sources.json.');
});

test('the YouTube search is made only when Joel turned it on, for the day\'s three biggest topics, and a topic is searched once a day', async () => {
  const root = folder();
  const searchesIn = (asked: URL[]) => asked.filter((url) => url.host === 'www.googleapis.com' && url.pathname.endsWith('/search')).map((url) => url.searchParams.get('q'));
  const line = (file: TopicsFile) => file.sources.find((s) => s.name === 'youtube-api')!.detail;
  const searching = { ...SOURCES, youtubeSearch: true };
  const first = web();
  const file = await gather(searching, { fetch: first.fetch, now: NOW, projects: root, day: DAY, youtubeKey: 'TEST-KEY-123', kept: noTopics });
  assert.deepEqual(searchesIn(first.asked), ['Nova Quill', 'Starfall Odyssey', 'Lantern Hollow']);
  // The video it found is in the file once, as a stranger's, and belongs to the topic it is about.
  const found = file.candidates.filter((c) => c.embed?.videoId === 'sea00000001');
  assert.equal(found.length, 1);
  assert.deepEqual([found[0]!.vetted, found[0]!.embeddable, found[0]!.durationSec], [false, 'yes', 540]);
  assert.ok(group(file, 'Lantern Hollow').ids.includes(found[0]!.id));
  // The line says what it cost, and that the units are the ones the YouTube chat reader lives on.
  assert.equal(line(file), 'YouTube gave the length and embedding of 2 videos and 3 more videos to choose from, and searched for 3 topics. It costs quota, not money: about 303 of the 10,000 units a day that the YouTube chat reader also uses.');
  // The file remembers each search made, so the next gathering today need not pay for it again.
  assert.deepEqual(file.searched, ['Nova Quill', 'Starfall Odyssey', 'Lantern Hollow'].map((topic) => ({ topic, at: file.at, ids: [found[0]!.id] })));

  // Gathered again the same day (Joel pressed refresh): no search is made, and what the first one found is still offered.
  const second = web();
  const again = await gather(searching, { fetch: second.fetch, now: NOW + 3_600_000, projects: root, day: DAY, youtubeKey: 'TEST-KEY-123', kept: noTopics });
  assert.deepEqual(searchesIn(second.asked), []);
  assert.equal(again.candidates.filter((c) => c.embed?.videoId === 'sea00000001').length, 1);
  assert.ok(group(again, 'Lantern Hollow').ids.includes(found[0]!.id));
  assert.equal(line(again), 'YouTube gave the length and embedding of 2 videos and 3 more videos to choose from, and used today\'s earlier search for 3 topics again. It costs quota, not money: about 2 of the 10,000 units a day that the YouTube chat reader also uses.');
  assert.deepEqual(again.searched, file.searched);

  // A topic that was not searched earlier today is searched, and only that one.
  const kept = JSON.parse(fs.readFileSync(topicsFile(DAY, root), 'utf8')) as TopicsFile;
  fs.writeFileSync(topicsFile(DAY, root), JSON.stringify({ ...kept, searched: kept.searched!.filter((made) => made.topic !== 'Starfall Odyssey') }));
  const third = web();
  const partly = await gather(searching, { fetch: third.fetch, now: NOW + 7_200_000, projects: root, day: DAY, youtubeKey: 'TEST-KEY-123', kept: noTopics });
  assert.deepEqual(searchesIn(third.asked), ['Starfall Odyssey']);
  assert.match(line(partly), /, and searched for 1 topic, and used today's earlier search for 2 topics again\. It costs quota, not money: about 103 of the 10,000 units/);
  assert.deepEqual(partly.searched!.map((made) => made.topic).sort(), ['Lantern Hollow', 'Nova Quill', 'Starfall Odyssey']);

  // Another day is another day's searches; and with the search turned off the file says nothing of searches.
  const tomorrow = web();
  await gather(searching, { fetch: tomorrow.fetch, now: NOW + 24 * 3_600_000, projects: root, day: '2026-12-10', youtubeKey: 'TEST-KEY-123', kept: noTopics });
  assert.equal(searchesIn(tomorrow.asked).length, 3);
  const off = await gather(SOURCES, { fetch: web().fetch, now: NOW, projects: folder(), day: DAY, youtubeKey: 'TEST-KEY-123', kept: noTopics });
  assert.equal(off.searched, undefined);
});

const NAMED: Trend = { topic: 'Starfall Odyssey is out', what: 'The sequel came out on Friday.', argued: 'Whether it beats the first one.', things: ['Starfall Odyssey', 'Nova Quill', 'The Lighthouse', 'Harbor City', 'Deluxe Edition'] };

test('a topic already on file that today\'s feeds still speak of is a group, and a trending search about the same thing joins it', async () => {
  const file = await gather(SOURCES, { fetch: web().fetch, now: NOW, projects: folder(), day: DAY, youtubeKey: null, kept: async () => [NAMED, { topic: 'Something nobody mentions', what: 'x', argued: '', things: ['Unmentioned Thing'] }] });
  assert.deepEqual(file.groups.map((g) => g.topic), ['Starfall Odyssey is out', 'Lantern Hollow', 'harbor city marathon']);
  const out = group(file, 'Starfall Odyssey is out');
  // Its own names come first: they are what a game is played with.
  assert.deepEqual(out.things.slice(0, 5), NAMED.things);
  // The headline Google linked to "nova quill" is what happened.
  assert.equal(out.what, 'Nova Quill announces Starfall Odyssey tour dates');
  assert.ok(out.ids.map((id) => titled(file, id)).includes('nova quill'));
  assert.equal(file.sources.find((s) => s.name === 'kept-topics')!.detail, '2 topics on file from the last search for this week\'s topics; today\'s feeds speak of 1 of them.');
});

const NOW_ISO = new Date(NOW).toISOString();
const found = (over: Partial<Found> & { title: string }): Candidate =>
  candidate({ kind: 'headline', source: 'Outlet One', embeddable: 'no', publishedAt: NOW_ISO, origin: { from: 'news-rss', at: NOW_ISO }, rights: 'link-only', vetted: true, rank: 0.5, ...over }, NOW);

test('the same thing twice is one candidate: by its address, and by its title\'s words', () => {
  // The same address with and without a tracking tail, and the same video by three of its links.
  assert.equal(addressKey('https://www.Example.com/story/?utm_source=x&id=7&fbclid=abc#top'), 'example.com/story?id=7');
  assert.equal(addressKey('https://example.com/story?id=7'), 'example.com/story?id=7');
  for (const link of ['https://youtu.be/vid00000001?si=abc', 'https://www.youtube.com/watch?v=vid00000001&t=30s', 'https://m.youtube.com/shorts/vid00000001']) assert.equal(addressKey(link), 'youtube.com/watch?v=vid00000001');

  const hot = found({ title: 'Lantern Hollow finale leaves fans split', url: 'https://one.example.com/a?utm_medium=feed', rank: 1 });
  const cool = found({ title: 'Something else entirely about the tram', url: 'https://one.example.com/a', source: 'Outlet Two', summary: 'What the cooler copy knew.', rank: 0.1, vetted: false });
  const wire = found({ title: 'Garage Gremlins hit ten million subscribers overnight', url: 'https://one.example.com/wire', rank: 0.9 });
  const wireCopy = found({ title: 'Garage Gremlins Hit Ten Million Subscribers Overnight!', url: 'https://two.example.org/wire-copy', source: 'Outlet Two', rank: 0.4 });
  const other = found({ title: 'Garage Gremlins lose ten million subscribers overnight', url: 'https://two.example.org/other', source: 'Outlet Two', rank: 0.3 });
  const video = found({ kind: 'video', title: 'Garage Gremlins hit ten million subscribers overnight', url: 'https://www.youtube.com/watch?v=vid00000009', embed: { provider: 'youtube', videoId: 'vid00000009' }, embeddable: 'unknown', rights: 'embed', rank: 0.2 });
  const post = (author: string, text: string) => found({ kind: 'post', title: `${author} on Bluesky`, text, author, via: 'Bluesky', source: 'Bluesky', rights: 'own-words', rank: 0.2 });
  const posts = [post('@a.example.social', 'I think the finale was fine, honestly.'), post('@a.example.social', 'Second thought: the middle episodes were the problem.')];

  const before = JSON.stringify([hot, cool]);
  const { kept, merged } = withoutDuplicates([cool, wireCopy, other, hot, wire, video, ...posts]);
  assert.equal(JSON.stringify([hot, cool]), before); // (what was handed in is not changed)
  assert.deepEqual(
    kept.map((c) => c.title),
    [
      'Lantern Hollow finale leaves fans split', // the hotter of the two with one address...
      'Garage Gremlins hit ten million subscribers overnight', // ...and of the two with one headline
      'Garage Gremlins lose ten million subscribers overnight', // one word apart in five is another story
      'Garage Gremlins hit ten million subscribers overnight', // a video is not the article about it
      '@a.example.social on Bluesky', // two posts by one person share a title, not their words
      '@a.example.social on Bluesky',
    ],
  );
  // The one that stays takes what the other knew.
  assert.equal(kept[0]!.summary, 'What the cooler copy knew.');
  assert.equal(merged.get(wireCopy.id), wire.id);
  assert.equal(merged.get(cool.id), hot.id);
});

test('two videos are one only by their address, two posts only when one person wrote both, and a video outlives the headline that links it', async () => {
  const clip = (id: string, over: Partial<Found> & { title: string }) =>
    found({ kind: 'video', url: `https://www.youtube.com/watch?v=${id}`, embed: { provider: 'youtube', videoId: id }, embeddable: 'unknown', rights: 'embed', origin: { from: 'youtube-rss', at: NOW_ISO, id }, ...over });
  const post = (author: string, text: string, url: string, rank: number) => found({ kind: 'post', title: `${author} on Bluesky`, text, author, via: 'Bluesky', source: 'Bluesky', url, rights: 'own-words', rank });

  // Two creators each call their video the same thing: two videos. Two people post the same words: two posts.
  const responses = [clip('aaaaaaaaaa1', { title: 'My Response', source: 'Creator A', rank: 0.9 }), clip('bbbbbbbbbb2', { title: 'My Response', source: 'Creator B', rank: 0.8 })];
  const reactions = [clip('cccccccccc3', { title: 'Ember Vale Trailer 3 Reaction and Breakdown', source: 'Creator A', rank: 0.7 }), clip('dddddddddd4', { title: 'Ember Vale trailer 3 reaction and breakdown!', source: 'Creator B', rank: 0.6 })];
  const said = 'The Lantern Hollow finale was perfect and you are all wrong.';
  const posts = [post('@a.example.social', said, 'https://bsky.app/profile/a.example.social/post/3kfixture0a1', 0.5), post('@b.example.social', said, 'https://bsky.app/profile/b.example.social/post/3kfixture0b1', 0.4)];
  // (One person posting the same words twice is still one post.)
  const twice = post('@a.example.social', `${said} `, 'https://bsky.app/profile/a.example.social/post/3kfixture0a2', 0.3);
  const each = withoutDuplicates([...responses, ...reactions, ...posts, twice]);
  assert.deepEqual(each.kept.map((c) => [c.kind, c.source === 'Bluesky' ? c.author : c.source, c.title]), [
    ['video', 'Creator A', 'My Response'],
    ['video', 'Creator B', 'My Response'],
    ['video', 'Creator A', 'Ember Vale Trailer 3 Reaction and Breakdown'],
    ['video', 'Creator B', 'Ember Vale trailer 3 reaction and breakdown!'],
    ['post', '@a.example.social', '@a.example.social on Bluesky'],
    ['post', '@b.example.social', '@b.example.social on Bluesky'],
  ]);
  assert.equal(each.merged.get(twice.id), posts[0]!.id);

  // A story that links the video itself, hotter than the channel's own copy: the video stays, as hot as the story,
  // still a clip that can be offered, and it learns what the story knew.
  const video = clip('vid00000001', { title: 'I ranked every Starfall Odyssey boss', source: 'Pixel Parlor', embeddable: 'yes', durationSec: 600, rank: 0.2 });
  const story = found({ title: 'Someone ranked every Starfall Odyssey boss', source: 'Hacker News', url: 'https://youtu.be/vid00000001?si=shared', summary: 'What the story said about it.', lane: 'internet', origin: { from: 'hackernews', at: NOW_ISO, id: '90000009' }, rank: 1 });
  assert.ok(story.heat > video.heat);
  const before = JSON.stringify([video, story]);
  const linked = withoutDuplicates([video, story]);
  assert.equal(JSON.stringify([video, story]), before); // (what was handed in is not changed)
  assert.deepEqual(linked.kept, [{ ...video, heat: story.heat, summary: 'What the story said about it.', lane: 'internet' }]);
  assert.deepEqual([linked.kept[0]!.kind, linked.kept[0]!.embeddable, linked.kept[0]!.rights, linked.kept[0]!.durationSec, linked.kept[0]!.embed], ['video', 'yes', 'embed', 600, { provider: 'youtube', videoId: 'vid00000001' }]);
  assert.equal(linked.merged.get(story.id), video.id);
  // The other way round (the video is the hotter one): the article's "cannot be embedded" is about the article, not the video.
  const unknown = clip('vid00000002', { title: 'Lantern Hollow finale reaction', source: 'Pixel Parlor', rank: 1 });
  const cooler = found({ title: 'A reaction to the Lantern Hollow finale', source: 'Hacker News', url: 'https://www.youtube.com/watch?v=vid00000002', rank: 0.1 });
  assert.deepEqual(withoutDuplicates([cooler, unknown]).kept.map((c) => [c.kind, c.embeddable, c.rights]), [['video', 'unknown', 'embed']]);

  // Two copies of one video, and the cooler one knows it may not be played elsewhere: it can only be linked to.
  const refused = { ...clip('vid00000002', { title: 'Lantern Hollow finale reaction', source: 'YouTube', rank: 0.1 }), embeddable: 'no' as const, rights: 'link-only' as const, durationSec: 58 };
  assert.deepEqual(withoutDuplicates([unknown, refused]).kept.map((c) => [c.embeddable, c.rights, c.durationSec]), [['no', 'link-only', 58]]);

  // The same through a whole gathering: Hacker News links a listed channel's video, and the file offers the video.
  const { fetch } = web();
  const front: Fetcher = async (address, init) =>
    new URL(address).host === 'hn.algolia.com'
      ? new Response(JSON.stringify({ hits: [{ objectID: '90000009', title: 'Someone ranked every Starfall Odyssey boss', url: 'https://www.youtube.com/watch?v=vid00000001', points: 900, created_at: '2026-12-09T16:00:00Z' }] }))
      : fetch(address, init);
  const file = await gather(SOURCES, { fetch: front, now: NOW, projects: folder(), day: DAY, youtubeKey: 'TEST-KEY-123', kept: noTopics });
  const ranked = file.candidates.filter((c) => c.url && addressKey(c.url) === 'youtube.com/watch?v=vid00000001');
  assert.equal(ranked.length, 1);
  assert.deepEqual(
    [ranked[0]!.kind, ranked[0]!.title, ranked[0]!.source, ranked[0]!.embed, ranked[0]!.embeddable, ranked[0]!.rights, ranked[0]!.durationSec, ranked[0]!.lane],
    ['video', 'I ranked every Starfall Odyssey boss', 'Pixel Parlor', { provider: 'youtube', videoId: 'vid00000001' }, 'yes', 'embed', 750, 'internet'],
  );
});

test('a name is taken from how it is written, never from a headline that capitalises everything', () => {
  const plain = [
    found({ title: 'Why the Ember Vale trailer has people arguing', url: 'https://one.example.com/1' }),
    found({ title: 'Ember Vale delayed to next spring, studio confirms', url: 'https://two.example.org/2', source: 'Outlet Two' }),
  ];
  assert.deepEqual(groupCandidates(plain).map((g) => [g.topic, g.things, g.ids.length]), [['Ember Vale', ['Ember Vale'], 2]]);

  // Headline case on both: "Shocking New Trailer" is in both too, and is not a name. A name shaped like one still is.
  const shouted = [
    found({ title: 'Shocking New Trailer Drops For Ember Vale', url: 'https://one.example.com/3' }),
    found({ title: 'Ember Vale Gets A Shocking New Trailer', url: 'https://two.example.org/4', source: 'Outlet Two' }),
  ];
  assert.deepEqual(groupCandidates(shouted), []);
  const shaped = [
    found({ title: 'PixelParlor Announces A Shocking New Show', url: 'https://one.example.com/5' }),
    found({ title: 'A Shocking New Show From PixelParlor Is Coming', url: 'https://two.example.org/6', source: 'Outlet Two' }),
  ];
  assert.deepEqual(groupCandidates(shaped).map((g) => g.topic), ['PixelParlor']);

  // A feed's own description, written in plain case, is proof enough that a headline's capitals are a name.
  const proven = [{ ...shouted[0]!, summary: 'The first look at Ember Vale arrived on Tuesday.' }, shouted[1]!];
  assert.deepEqual(groupCandidates(proven).map((g) => g.topic), ['Ember Vale']);

  // One outlet saying a name twice is not two sources agreeing, and a name as wide as a whole site is not a story.
  assert.deepEqual(groupCandidates([plain[0]!, { ...plain[1]!, source: 'Outlet One' }]), []);
  const wide = [found({ title: 'What YouTube changed about comments this week', url: 'https://one.example.com/7' }), found({ title: 'Creators say YouTube is hiding their uploads', url: 'https://two.example.org/8', source: 'Outlet Two' })];
  assert.deepEqual(groupCandidates(wide), []);

  // A word that only ever sits inside longer names is not a name of its own.
  const inside = [found({ title: 'Fans line up for the Harbor Marsh premiere', url: 'https://one.example.com/9' }), found({ title: 'Why the Marsh Hollow sequel is late again', url: 'https://two.example.org/10', source: 'Outlet Two' })];
  assert.deepEqual(groupCandidates(inside), []);
  // A small word between two capitals is inside the name, however the headline cases it.
  const joined = [found({ title: 'First look at Quill of the Vale as filming wraps', url: 'https://one.example.com/11' }), found({ title: 'Quill Of The Vale Gets A Release Date', url: 'https://two.example.org/12', source: 'Outlet Two' })];
  assert.deepEqual(groupCandidates(joined).map((g) => [g.topic, g.things]), [['Quill of the Vale', ['Quill of the Vale']]]);
  // Whose it is and what it is are two names, and so are the names either side of a comma.
  const owned = [
    found({ title: 'Nova Quill’s Garage Gremlins cameo, explained', url: 'https://one.example.com/13' }),
    found({ title: 'Everyone is talking about Nova Quill\'s Garage Gremlins cameo', url: 'https://two.example.org/14', source: 'Outlet Two' }),
  ];
  assert.deepEqual(groupCandidates(owned).map((g) => [g.topic, g.things]), [['Garage Gremlins', ['Garage Gremlins', 'Nova Quill']]]);
  const listed = [
    found({ title: 'Harbor City, Lantern Hollow and Ember Vale all sold out in minutes', url: 'https://one.example.com/15' }),
    found({ title: 'Tickets gone in Harbor City, Lantern Hollow fans furious', url: 'https://two.example.org/16', source: 'Outlet Two' }),
  ];
  assert.deepEqual(groupCandidates(listed).map((g) => [g.topic, g.things]), [['Harbor City', ['Harbor City', 'Lantern Hollow']]]);
  // A full stop inside a name ("St.") does not cut it in two.
  const dotted = [found({ title: 'Ember St. Vale names a new head coach', url: 'https://one.example.com/17' }), found({ title: 'What the hire means for Ember St. Vale this season', url: 'https://two.example.org/18', source: 'Outlet Two' })];
  assert.deepEqual(groupCandidates(dotted).map((g) => g.topic), ['Ember St Vale']);
});

test('the day\'s topics are handed to the games as this week\'s topics, free, while they are fresh', async () => {
  const root = folder();
  const file = await gather(SOURCES, { fetch: web().fetch, now: NOW, projects: root, day: DAY, youtubeKey: null, kept: noTopics });
  const got = (await freeTrends(DAY, { projects: root, now: NOW + 3_600_000 }))!;
  assert.deepEqual(Object.keys(got), ['at', 'trends', 'from']);
  assert.equal(got.from, 'free feeds');
  assert.equal(got.at, file.at);
  // One Trend per group, each with something a game can be played with, and nothing made up about what people are split on.
  assert.equal(got.trends.length, file.groups.length);
  assert.deepEqual(
    got.trends,
    file.groups.map((g) => ({ topic: g.topic, what: g.what, argued: '', things: g.things })),
  );
  assert.ok(got.trends.every((trend) => trend.things.length > 0 && trend.topic && trend.what));
  assert.deepEqual(got.trends.find((trend) => trend.topic === 'Nova Quill'), { topic: 'Nova Quill', what: 'Nova Quill announces Starfall Odyssey tour dates', argued: '', things: ['Nova Quill', 'Starfall Odyssey'] });

  // Fresh for a day and a half (FRESH_FOR_MS in trends.ts), and not a minute longer.
  const HOUR = 3_600_000;
  assert.ok(await freeTrends(DAY, { projects: root, now: NOW + 36 * HOUR - 1 }));
  assert.equal(await freeTrends(DAY, { projects: root, now: NOW + 36 * HOUR }), null);
  // No file for the day: none. Gathered the evening before: that file serves the next morning, while it is fresh.
  assert.equal(await freeTrends('2026-12-01', { projects: root, now: NOW }), null);
  assert.equal((await freeTrends('2026-12-10', { projects: root, now: NOW + 14 * HOUR }))!.at, file.at);
  assert.equal(await freeTrends('2026-12-10', { projects: root, now: NOW + 40 * HOUR }), null);
  assert.equal(await freeTrends('2026-12-11', { projects: root, now: NOW + 14 * HOUR }), null);
  assert.equal(await freeTrends('not a day', { projects: root, now: NOW }), null);
});

test('a topic about a death, a crime or a disaster is never given to the games, and a file that cannot be read gives none', async () => {
  const root = folder();
  const write = (day: string, groups: unknown, at = NOW_ISO) => {
    fs.mkdirSync(path.dirname(topicsFile(day, root)), { recursive: true });
    fs.writeFileSync(topicsFile(day, root), JSON.stringify({ v: 1, day, at, sources: [], groups, candidates: [] }));
  };
  write(DAY, [
    { topic: 'Corin Vale', what: 'Veteran actor Corin Vale dies at 91', things: ['Corin Vale'], ids: ['a'] },
    { topic: 'Harbor City', what: 'Harbor City trial opens after the bridge crash', things: ['Harbor City'], ids: ['b'] },
    { topic: 'Ember Vale', what: 'Ember Vale delayed to next spring, studio confirms', things: ['Ember Vale', 'Starfall Odyssey'], ids: ['c'] },
    { topic: 'Nothing to play with', what: 'A topic with no names in it', things: [], ids: ['d'] },
  ]);
  assert.deepEqual((await freeTrends(DAY, { projects: root, now: NOW }))!.trends, [{ topic: 'Ember Vale', what: 'Ember Vale delayed to next spring, studio confirms', argued: '', things: ['Ember Vale', 'Starfall Odyssey'] }]);
  fs.writeFileSync(topicsFile('2026-12-08', root), '{ this is not json');
  assert.equal(await readTopics('2026-12-08', root), null);
  assert.equal(await freeTrends('2026-12-08', { projects: root, now: NOW }), null);
});

/** A small feed: each story a headline, how many hours ago it went up, and maybe the feed's description of it. */
const rss = (site: string, stories: [title: string, hoursAgo: number, description?: string][]) =>
  `<rss version="2.0"><channel><title>${site}</title>${stories
    .map(([title, hoursAgo, description], i) => `<item><title>${title}</title><link>https://${site}/story-${i + 1}</link><pubDate>${new Date(NOW - hoursAgo * 3_600_000).toUTCString()}</pubDate>${description ? `<description>${description}</description>` : ''}</item>`)
    .join('')}</channel></rss>`;

test('hard news never reaches the games: a topic only the news carries is left out, and so is one with a death or a lawsuit anywhere in it', async () => {
  // Two general news feeds, one for creator drama and one for the internet, all invented.
  const FEEDS: Record<string, string> = {
    'world.example.com': rss('world.example.com', [
      ['Why the vote on the Orrin Vale budget matters', 1],
      ['Talks stall as fighting returns to Port Merrow', 2],
      ['Garage Gremlins sell out the Harbor City arena in minutes', 3],
      ['Lantern Hollow finale draws a record audience', 5],
    ]),
    'nation.example.org': rss('nation.example.org', [
      ['Members split as Orrin Vale pushes the budget', 1.5],
      ['Aid groups warn of shortages in Port Merrow as talks stall', 2.5],
      ['Lantern Hollow creator says the ending was always the plan', 5.5],
    ]),
    'creators.example.net': rss('creators.example.net', [
      ['Ember Vale trailer has people arguing again', 0.5],
      ['Garage Gremlins respond after the Harbor City sell-out', 3.5],
      ['Starfall Odyssey speedrun record falls twice in a day', 7],
    ]),
    'gadgets.example.io': rss('gadgets.example.io', [
      ['Ember Vale delayed to next spring, studio confirms', 4],
      ['Starfall Odyssey patch notes are here', 6, 'The update lands a week after the lawsuit over the soundtrack was settled.'],
      ['Ember Vale lead designer dies at 52', 9],
    ]),
  };
  const fetch: Fetcher = async (address) => {
    const url = new URL(address);
    if (FEEDS[url.host]) return new Response(FEEDS[url.host]);
    if (url.host === 'www.youtube.com') return new Response(fixture('youtube.xml'));
    return new Response('<rss version="2.0"><channel><title>A quiet day</title></channel></rss>');
  };
  const feed = (name: string, host: string, lane: 'news' | 'drama' | 'internet') => ({ name, url: `https://${host}/feed`, lane });
  const listed: StreamSources = {
    ...readSources({ hackerNews: false }),
    youtubeChannels: SOURCES.youtubeChannels,
    feeds: [feed('World Example', 'world.example.com', 'news'), feed('Nation Example', 'nation.example.org', 'news'), feed('Creator Example', 'creators.example.net', 'drama'), feed('Gadget Example', 'gadgets.example.io', 'internet')],
  };
  const given = async (config: StreamSources) => {
    const root = folder();
    const file = await gather(config, { fetch, now: NOW, projects: root, day: DAY, youtubeKey: null, kept: noTopics });
    return { groups: file.groups.map((g) => g.topic).sort(), games: (await freeTrends(DAY, { projects: root, now: NOW }))!.trends.map((trend) => trend.topic).sort(), file };
  };

  const day = await given(listed);
  // The day's file hides nothing: every one of these is a topic the stream's planner can see.
  assert.deepEqual(day.groups, ['Ember Vale', 'Garage Gremlins', 'Lantern Hollow', 'Orrin Vale', 'Port Merrow', 'Starfall Odyssey']);
  // The games get two of them.
  //   Orrin Vale, Port Merrow: politics and a conflict, carried by the two news feeds and by nothing else.
  //   Ember Vale: its first headline is a trailer, a later one is a death.
  //   Starfall Odyssey: nothing wrong in a headline, a lawsuit in one feed's description.
  //   Garage Gremlins: the news and a drama feed both carry it. Lantern Hollow: only the news, and a channel Joel listed.
  assert.deepEqual(day.games, ['Garage Gremlins', 'Lantern Hollow']);
  const ember = group(day.file, 'Ember Vale');
  assert.equal(ember.what, 'Ember Vale trailer has people arguing again');
  assert.ok(ember.ids.map((id) => titled(day.file, id)).includes('Ember Vale lead designer dies at 52'));

  // Without the channel, only the news speaks of Lantern Hollow, and it goes too.
  assert.deepEqual((await given({ ...listed, youtubeChannels: [] })).games, ['Garage Gremlins']);
  // It is the feed's lane that decides, not the words: the same two stories from a feed tagged internet are given.
  const retagged = await given({ ...listed, youtubeChannels: [], feeds: listed.feeds.map((f) => (f.name === 'World Example' ? { ...f, lane: 'internet' as const } : f)) });
  assert.deepEqual(retagged.games, ['Garage Gremlins', 'Lantern Hollow', 'Orrin Vale', 'Port Merrow']);

  // The words of the rule the searched topics follow, wherever in a topic they turn up: war, illness, party politics.
  const root = folder();
  const at = NOW_ISO;
  const headline = (id: string, title: string, summary?: string) => ({ ...found({ title, url: `https://screen.example.com/${id}`, source: 'Screen Example', ...(summary ? { summary } : {}) }), id });
  const topics = [
    { topic: 'Port Merrow', what: 'Port Merrow talks resume', things: ['Port Merrow'], ids: ['a1', 'a2'] },
    { topic: 'Harbor City', what: 'Harbor City stunt goes wrong', things: ['Harbor City'], ids: ['b1', 'b2'] },
    { topic: 'Orrin Vale', what: 'Orrin Vale says the plan will pass', things: ['Orrin Vale'], ids: ['c1'] },
    { topic: 'Nova Quill', what: 'Nova Quill announces Starfall Odyssey tour dates', things: ['Nova Quill', 'Starfall Odyssey'], ids: ['d1', 'd2'] },
  ];
  const candidates = [
    headline('a1', 'Port Merrow talks resume'),
    headline('a2', 'Aid groups warn of famine in Port Merrow after the airstrikes'),
    headline('b1', 'Harbor City stunt goes wrong'),
    headline('b2', 'What we know about the Harbor City stunt', 'The creator was hospitalized on Tuesday and is said to be recovering.'),
    headline('c1', 'What the Senate vote on the tariffs means for Orrin Vale'),
    headline('d1', 'Nova Quill announces Starfall Odyssey tour dates'),
    headline('d2', 'Nova Quill fans argue about who gets the first seats', 'Tickets go on sale next week.'),
  ];
  fs.mkdirSync(path.dirname(topicsFile(DAY, root)), { recursive: true });
  fs.writeFileSync(topicsFile(DAY, root), JSON.stringify({ v: 1, day: DAY, at, sources: [], groups: topics, candidates }));
  assert.deepEqual((await freeTrends(DAY, { projects: root, now: NOW }))!.trends.map((trend) => trend.topic), ['Nova Quill']);
});

test('the starter list of sources already covers creator drama, and the list on file is checked only for what must stay true when Joel edits it', async () => {
  // The list the studio starts with, as this test's own copy (fixtures/stream/sources.json): the one in config/ is Joel's to change.
  const starter = readSources(json('sources.json'));
  assert.equal(starter.problem, undefined);
  assert.deepEqual(
    starter.feeds.map((feed) => [feed.name, feed.url, feed.lane]),
    [
      ['Dexerto', 'https://www.dexerto.com/feed/', 'drama'],
      ['Tubefilter', 'https://www.tubefilter.com/feed/', 'drama'],
      ['The Verge', 'https://www.theverge.com/rss/index.xml', 'internet'],
      ['Kotaku', 'https://kotaku.com/rss', 'internet'],
      ['Polygon', 'https://www.polygon.com/rss/index.xml', 'internet'],
      ['404 Media', 'https://www.404media.co/rss/', 'internet'],
      ['BBC News', 'https://feeds.bbci.co.uk/news/rss.xml', 'news'],
      ['NPR', 'https://feeds.npr.org/1001/rss.xml', 'news'],
    ],
  );
  assert.deepEqual({ ...starter, feeds: [] }, { v: 1, youtubeChannels: [], feeds: [], bluesky: { queries: [], handles: [] }, trendsGeo: 'US', hackerNews: true, youtubeSearch: false });

  // The list on file may hold whatever channels, feeds and handles he has added since. All that is asked
  // of it is that it can be read and that nothing written in it had to be left out; when something was,
  // this fails with the sentence that names the entry and says what is wrong with it.
  const onFile = await loadSources();
  assert.equal(onFile.problem, undefined, onFile.problem);
});

test('a list written by hand is read without guessing, and whatever cannot be used is named with what is wrong with it', async () => {
  const typed = readSources({
    youtubeChannels: [
      { id: 'UCfixturefixturefixtur01', name: ' Pixel  Parlor ' },
      { id: '@pixelparlor', name: 'a handle is not a channel id' },
      { id: 'UCfixturefixturefixtur01', name: 'twice' },
      // The channel's own address has its id in it, and is read for it. Nothing is looked up.
      { id: 'https://www.youtube.com/channel/UCfixturefixturefixtur02/videos', name: 'By its address' },
      { id: 'https://www.youtube.com/@pixelparlor', name: 'An address with only a handle in it' },
    ],
    feeds: [{ name: 'Good', url: 'http://feeds.example.com/rss', lane: 'drama' }, { name: 'No address' }, { name: 'Not the web', url: 'file:///etc/passwd' }, { name: 'Odd lane', url: 'https://feeds.example.com/other', lane: 'gossip' }, { url: 'https://feeds.example.com/nameless' }],
    bluesky: { handles: ['@Someone.Example.Social', 'not a handle', 'someone.example.social'], queries: ['  starfall   odyssey ', ''] },
    trendsGeo: 'gb',
    hackerNews: 'yes',
    youtubeSearch: 'yes',
  });
  const { problem, ...list } = typed;
  assert.deepEqual(list, {
    v: 1,
    youtubeChannels: [
      { id: 'UCfixturefixturefixtur01', name: 'Pixel Parlor' },
      { id: 'UCfixturefixturefixtur02', name: 'By its address' },
    ],
    feeds: [
      { name: 'Good', url: 'https://feeds.example.com/rss', lane: 'drama' },
      { name: 'Odd lane', url: 'https://feeds.example.com/other', lane: 'news' },
    ],
    bluesky: { queries: ['starfall odyssey'], handles: ['someone.example.social'] },
    trendsGeo: 'GB',
    hackerNews: true,
    // Only a plain true turns on what costs quota.
    youtubeSearch: false,
  });
  // Nothing is dropped without a word: each entry that could not be used is named, with what to do about it.
  assert.equal(
    problem,
    'Check config/stream-sources.json: ' +
      'the feed "No address" is not read: it has no web address (a "url"); ' +
      'the feed "Not the web" is not read: "file:///etc/passwd" is not a web address; ' +
      'the feed "Odd lane" is read as news: its lane "gossip" is not drama, internet or news; ' +
      'the feed at https://feeds.example.com/nameless is not read: it has no name (a "name"); ' +
      'the channel "@pixelparlor" is not read: a channel is listed by its id, which starts with UC and is 24 characters long (on YouTube open the channel, About, Share, Copy channel ID); ' +
      'the channel "https://www.youtube.com/@pixelparlor" is not read: a channel is listed by its id, which starts with UC and is 24 characters long (on YouTube open the channel, About, Share, Copy channel ID); ' +
      'and 1 more like these.',
  );
  // (The same thing listed twice is read once and is nothing to report; nor is a list with nothing wrong in it.)
  assert.equal(readSources({ feeds: [{ name: 'Good', url: 'https://feeds.example.com/rss' }, { name: 'Good again', url: 'https://feeds.example.com/rss' }], bluesky: { handles: ['a.example.social', '@A.example.social'] } }).problem, undefined);
  assert.match(readSources({ bluesky: { handles: ['not a handle'] } }).problem!, /^Check config\/stream-sources\.json: the Bluesky handle "not a handle" is not read: a handle is written like name\.bsky\.social\.$/);
  // The gathering says it too, as the list's own line, and the channels line no longer claims none were listed.
  const misspelt = await gather(readSources({ hackerNews: false, youtubeChannels: [{ id: '@pixelparlor', name: 'Pixel Parlor' }] }), { fetch: web().fetch, now: NOW, projects: folder(), day: DAY, youtubeKey: null, kept: noTopics });
  assert.deepEqual(
    misspelt.sources.filter((s) => s.name === 'config' || s.name === 'youtube-rss').map((s) => [s.name, s.state, s.detail]),
    [
      ['config', 'unavailable', 'Check config/stream-sources.json: the channel "@pixelparlor" is not read: a channel is listed by its id, which starts with UC and is 24 characters long (on YouTube open the channel, About, Share, Copy channel ID).'],
      ['youtube-rss', 'unavailable', 'No YouTube channel is being read: config/stream-sources.json lists none that can be used. Add the ones you react to, each by its channel id: on YouTube open the channel, About, Share, Copy channel ID.'],
    ],
  );

  // A missing or broken file is an empty list that says so, and the gathering still writes its file.
  const nowhere = await loadSources(folder());
  assert.match(nowhere.problem!, /^config\/stream-sources\.json is missing/);
  assert.deepEqual([nowhere.feeds, nowhere.youtubeChannels, nowhere.hackerNews], [[], [], false]);
  const broken = folder();
  fs.mkdirSync(path.join(broken, 'config'));
  fs.writeFileSync(path.join(broken, 'config', 'stream-sources.json'), '{ "feeds": [');
  assert.match((await loadSources(broken)).problem!, /^config\/stream-sources\.json cannot be read \(it is not valid JSON\)/);
  const file = await gather(nowhere, { fetch: web().fetch, now: NOW, projects: folder(), day: DAY, youtubeKey: null, kept: noTopics });
  assert.deepEqual([file.sources[0]!.name, file.sources[0]!.state, file.sources[0]!.detail], ['config', 'unavailable', nowhere.problem]);
});

test('the day is Joel\'s own day, and a file is only ever read by a day\'s name', async () => {
  assert.equal(localDay(Date.parse('2026-12-10T03:30:00Z'), 'America/New_York'), '2026-12-09');
  assert.equal(localDay(Date.parse('2026-12-10T03:30:00Z'), 'UTC'), '2026-12-10');
  assert.equal(await readTopics('../../secrets', projects), null);
  // A day that is not a day falls back to today rather than naming a file after it.
  const file = await gather(readSources({ hackerNews: false }), { fetch: web().fetch, now: NOW, projects: folder(), day: '../../oops', youtubeKey: null, kept: noTopics });
  assert.equal(file.day, localDay(NOW));

  // Shaped like a day is not enough: it has to be one the calendar has.
  assert.deepEqual(['2026-12-09', '2028-02-29', '2026-02-29', '2026-02-30', '2026-13-01', '2026-13-45', '2026-00-10', '2026-12-9', ' 2026-12-09', ''].map(isDay), [true, true, false, false, false, false, false, false, false, false]);
  assert.ok(![20261209, null, undefined, ['2026-12-09']].some(isDay));
  const root = folder();
  for (const never of ['2026-13-01', '2026-13-45', '2026-02-30']) {
    // The games are told there is nothing, not thrown at; no file is read or written under such a name.
    assert.equal(await freeTrends(never, { projects: root, now: NOW }), null, never);
    assert.equal(await readTopics(never, root), null, never);
    const written = await gather(readSources({ hackerNews: false }), { fetch: web().fetch, now: NOW, projects: root, day: never, youtubeKey: null, kept: noTopics });
    assert.equal(written.day, localDay(NOW), never);
  }
  assert.deepEqual(fs.readdirSync(path.join(root, '_stream', 'topics')), [`${localDay(NOW)}.json`]);
});

/** One channel's feed, as YouTube writes it: each video an id, a title and how many hours ago it went up. */
const channelFeed = (videos: [id: string, title: string, hoursAgo: number][]) =>
  `<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">${videos
    .map(([id, title, hoursAgo]) => `<entry><yt:videoId>${id}</yt:videoId><title>${title}</title><published>${new Date(NOW - hoursAgo * 3_600_000).toISOString()}</published></entry>`)
    .join('')}</feed>`;

test('YouTube is asked only about this week\'s videos, the newest first, and the line says when some went unasked', async () => {
  // Sixteen channels with fifteen videos each, as a channel's feed carries them. YouTube answers for every id it is asked about.
  const channels = Array.from({ length: 16 }, (_, c) => ({ id: `UCmanymanymanymanymany${String(c).padStart(2, '0')}`, name: `Channel ${c}` }));
  const videoId = (c: number, v: number) => `ch${String(c).padStart(2, '0')}vid${String(v).padStart(2, '0')}__`;
  const world = (hoursAgo: (c: number, v: number) => number) => {
    const lookedUp: string[] = [];
    const fetch: Fetcher = async (address) => {
      const url = new URL(address);
      if (url.host === 'www.youtube.com') {
        const c = channels.findIndex((channel) => channel.id === url.searchParams.get('channel_id'));
        return new Response(channelFeed(Array.from({ length: 15 }, (_, v) => [videoId(c, v), `Upload ${v} of channel ${c}`, hoursAgo(c, v)])));
      }
      if (url.host === 'www.googleapis.com') {
        const ids = (url.searchParams.get('id') ?? '').split(',').filter(Boolean);
        lookedUp.push(...ids);
        return new Response(JSON.stringify({ items: ids.map((id) => ({ id, snippet: { categoryId: '20' }, contentDetails: { duration: 'PT5M' }, status: { embeddable: true } })) }));
      }
      return new Response('<rss version="2.0"><channel><title>A quiet day</title></channel></rss>');
    };
    return { fetch, lookedUp };
  };
  const config: StreamSources = { ...readSources({ hackerNews: false }), youtubeChannels: channels };
  const line = (file: TopicsFile) => file.sources.find((s) => s.name === 'youtube-api')!.detail;

  // One video a channel from this week, fourteen older: quota goes on the sixteen that are kept, and every one gets its length.
  const weekly = world((c, v) => (v === 0 ? 10 + c : 24 * (10 + v)));
  const file = await gather(config, { fetch: weekly.fetch, now: NOW, projects: folder(), day: DAY, youtubeKey: 'TEST-KEY-123', kept: noTopics });
  const videos = file.candidates.filter((c) => c.kind === 'video');
  assert.equal(videos.length, 16);
  assert.deepEqual(weekly.lookedUp.sort(), channels.map((_, c) => videoId(c, 0)).sort());
  assert.ok(videos.every((c) => c.durationSec === 300 && c.embeddable === 'yes'));
  assert.equal(line(file), 'YouTube gave the length and embedding of 16 videos and 0 more videos to choose from. It costs quota, not money: about 2 of the 10,000 units a day that the YouTube chat reader also uses.');

  // Every video from this week, 240 of them: the 200 newest are asked about, and the line says 40 were not.
  const busy = world((c, v) => 1 + v * 8 + c / 4);
  const full = await gather(config, { fetch: busy.fetch, now: NOW, projects: folder(), day: DAY, youtubeKey: 'TEST-KEY-123', kept: noTopics });
  const all = full.candidates.filter((c) => c.kind === 'video').sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  assert.equal(all.length, 240);
  assert.equal(busy.lookedUp.length, 200);
  assert.deepEqual([...busy.lookedUp].sort(), all.slice(0, 200).map((c) => c.embed!.videoId).sort());
  assert.ok(all.slice(0, 200).every((c) => c.durationSec === 300 && c.embeddable === 'yes'));
  assert.ok(all.slice(200).every((c) => c.durationSec === undefined && c.embeddable === 'unknown'));
  assert.equal(
    line(full),
    'YouTube gave the length and embedding of 200 videos and 0 more videos to choose from. The length and embedding of 40 videos from your channels are not known: YouTube is asked about the 200 newest only. It costs quota, not money: about 5 of the 10,000 units a day that the YouTube chat reader also uses.',
  );
});

test('a source that answers with nothing from this week is stale, and says how old its newest is', async () => {
  const old = 'Fri, 20 Nov 2026 08:00:00 GMT';
  const fetch: Fetcher = async (address) => {
    const url = new URL(address);
    if (url.host === 'trends.google.com') return new Response(`<rss version="2.0" xmlns:ht="https://trends.google.com/trending/rss"><channel><item><title>harbor city tram</title><ht:approx_traffic>500+</ht:approx_traffic><pubDate>${old}</pubDate></item></channel></rss>`);
    if (url.host === 'news.example.com') return new Response(`<rss version="2.0"><channel><item><title>Harbor City council approves the new tram line</title><link>https://news.example.com/local/tram-line</link><pubDate>${old}</pubDate></item></channel></rss>`);
    if (url.host === 'www.youtube.com') return new Response(channelFeed([['old00000001', 'A video from last month', 24 * 38]]));
    if (url.host === 'public.api.bsky.app')
      return new Response(JSON.stringify({ feed: [{ post: { uri: 'at://did:plc:fixture0001/app.bsky.feed.post/3kfixtureold', author: { handle: 'pixelparlor.example.social' }, record: { text: 'An old post about the tram.', createdAt: '2026-11-20T09:00:00.000Z' }, likeCount: 3 } }] }));
    return new Response('nothing here', { status: 404 });
  };
  const config: StreamSources = { ...SOURCES, feeds: [SOURCES.feeds[0]!], bluesky: { handles: ['pixelparlor.example.social'], queries: [] }, hackerNews: false };
  const root = folder();
  const file = await gather(config, { fetch, now: NOW, projects: root, day: DAY, youtubeKey: null, kept: noTopics });
  assert.deepEqual(
    file.sources.filter((s) => ['trends', 'news-rss', 'youtube-rss', 'bluesky'].includes(s.name)).map((s) => [s.name, s.state, s.detail]),
    [
      ['trends', 'stale', 'Google Trends answered, but its newest search is from 2026-11-20.'],
      ['news-rss', 'stale', '1 of 1 feed answered, but nothing in it is from this week (the newest is from 2026-11-20).'],
      ['youtube-rss', 'stale', '1 of 1 channel answered, but nothing in it is from this week (the newest is from 2026-11-01).'],
      ['bluesky', 'stale', 'Bluesky answered, but nothing in it is from this week (the newest post is from 2026-11-20).'],
    ],
  );
  // Nothing old is offered, and the file is written all the same.
  assert.deepEqual([file.candidates, file.groups], [[], []]);
  assert.deepEqual(await readTopics(DAY, root), file);
});

test('this week\'s topics on file are read from where the search keeps them, and one that is not a topic never stops the day\'s file', async () => {
  // (Left to itself the gathering reads projects/_plan/trends.json, as the live session does: here, the test's own projects folder.)
  const onFile = path.join(projects, '_plan', 'trends.json');
  fs.mkdirSync(path.dirname(onFile), { recursive: true });
  const keep = (trends: unknown) => fs.writeFileSync(onFile, JSON.stringify({ at: new Date(NOW - 3_600_000).toISOString(), trends }));
  const line = async (kept?: (now: number) => Promise<Trend[]>) => {
    const root = folder();
    const file = await gather(SOURCES, { fetch: web().fetch, now: NOW, projects: root, day: DAY, youtubeKey: null, ...(kept ? { kept } : {}) });
    assert.deepEqual(await readTopics(DAY, root), JSON.parse(JSON.stringify(file)));
    const source = file.sources.find((s) => s.name === 'kept-topics')!;
    return { said: `${source.state}: ${source.detail}`, topics: file.groups.map((g) => g.topic) };
  };
  try {
    keep([NAMED, { topic: 'Something nobody mentions', what: 'x', argued: '', things: ['Unmentioned Thing'] }]);
    const whole = await line();
    assert.equal(whole.said, 'used: 2 topics on file from the last search for this week\'s topics; today\'s feeds speak of 1 of them.');
    assert.equal(whole.topics[0], 'Starfall Odyssey is out');

    // Entries that are not topics (no names, nothing at all) are left out and counted; the good one is still used.
    keep([{ topic: 'x' }, null, NAMED, 'a line of text', { things: ['No Topic'] }]);
    const partly = await line();
    assert.equal(partly.said, 'used: 1 topic on file from the last search for this week\'s topics; today\'s feeds speak of 1 of them. 4 more entries on file are not written as a topic with its names, and were left out.');
    assert.equal(partly.topics[0], 'Starfall Odyssey is out');

    keep([{ topic: 'x' }]);
    const none = await line();
    assert.equal(none.said, 'unavailable: What is on file from the last search for this week\'s topics (projects/_plan/trends.json) cannot be used: it is not a list of topics with their names. Nothing else is affected, and the next search for this week\'s topics writes that file again.');
    assert.deepEqual(none.topics, ['Nova Quill', 'Starfall Odyssey', 'Lantern Hollow', 'harbor city marathon']);
  } finally {
    fs.rmSync(onFile, { force: true });
  }
  assert.equal((await line()).said, 'unavailable: No topics from a search are on file from the last week.');

  // Whatever a caller's own reader of the topics hands back or does, the same holds.
  const odd = (value: unknown) => line(async () => value as Trend[]);
  assert.match((await odd([{ topic: 'x' }])).said, /^unavailable: What is on file .* cannot be used/);
  assert.match((await odd([null])).said, /^unavailable: What is on file .* cannot be used/);
  assert.match((await odd('not a list')).said, /^unavailable: What is on file .* cannot be used/);
  assert.equal((await odd(undefined)).said, 'unavailable: No topics from a search are on file from the last week.');
  assert.match(
    (
      await line(() => {
        throw new Error('the disk is gone');
      })
    ).said,
    /^unavailable: What is on file .* cannot be used/,
  );
});
