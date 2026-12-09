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

const { addressKey, candidate, candidateId, freeTrends, gather, groupCandidates, loadSources, localDay, readSources, readTopics, topicsFile, withoutDuplicates } = await import('../src/stream/candidates.js');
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
  assert.equal(said['youtube-api'], 'YouTube gave the length and embedding of 2 videos and 2 more videos to choose from. It costs quota, not money: about 2 of the day\'s 10,000 units.');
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
  assert.equal(bluesky.detail, 'Bluesky: @pixelparlor.example.social (could not be reached (ECONNREFUSED)); the search "starfall odyssey" (could not be reached (ECONNREFUSED)).');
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
  assert.equal(news.detail, '1 of 2 feeds answered with 4 headlines from this week. Not read: Creator Example (could not be reached (ECONNREFUSED)).');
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
  assert.equal(said['news-rss'], 'unavailable: No feeds are listed in config/stream-sources.json.');
  assert.equal(said['youtube-rss'], 'unavailable: No YouTube channels are listed yet. Add the ones you react to in config/stream-sources.json: on YouTube open the channel, About, Share, Copy channel ID.');
  assert.equal(said.hackernews, 'unavailable: Turned off in config/stream-sources.json (hackerNews).');
  assert.equal(said.bluesky, 'unavailable: Bluesky: no handles or searches are listed in config/stream-sources.json.');
});

test('the YouTube search is made only when Joel turned it on, for the day\'s three biggest topics', async () => {
  const { fetch, asked } = web();
  const file = await gather({ ...SOURCES, youtubeSearch: true }, { fetch, now: NOW, projects: folder(), day: DAY, youtubeKey: 'TEST-KEY-123', kept: noTopics });
  const searches = asked.filter((url) => url.host === 'www.googleapis.com' && url.pathname.endsWith('/search'));
  assert.deepEqual(searches.map((url) => url.searchParams.get('q')), ['Nova Quill', 'Starfall Odyssey', 'Lantern Hollow']);
  // The video it found is in the file once, as a stranger's, and belongs to the topic it is about.
  const found = file.candidates.filter((c) => c.embed?.videoId === 'sea00000001');
  assert.equal(found.length, 1);
  assert.deepEqual([found[0]!.vetted, found[0]!.embeddable, found[0]!.durationSec], [false, 'yes', 540]);
  assert.ok(group(file, 'Lantern Hollow').ids.includes(found[0]!.id));
  assert.match(file.sources.find((s) => s.name === 'youtube-api')!.detail, /searched for 3 topics\. It costs quota, not money: about 303 of the day's 10,000 units\./);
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

test('the shipped list of sources already covers creator drama, and a list written by hand is read without guessing', async () => {
  const shipped = await loadSources();
  assert.equal(shipped.problem, undefined);
  assert.deepEqual(
    shipped.feeds.map((feed) => [feed.name, feed.url, feed.lane]),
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
  assert.deepEqual({ ...shipped, feeds: [] }, { v: 1, youtubeChannels: [], feeds: [], bluesky: { queries: [], handles: [] }, trendsGeo: 'US', hackerNews: true, youtubeSearch: false });

  const typed = readSources({
    youtubeChannels: [{ id: 'UCfixturefixturefixtur01', name: ' Pixel  Parlor ' }, { id: '@pixelparlor', name: 'a handle is not a channel id' }, { id: 'UCfixturefixturefixtur01', name: 'twice' }],
    feeds: [{ name: 'Good', url: 'http://feeds.example.com/rss', lane: 'drama' }, { name: 'No address' }, { name: 'Not the web', url: 'file:///etc/passwd' }, { name: 'Odd lane', url: 'https://feeds.example.com/other', lane: 'gossip' }],
    bluesky: { handles: ['@Someone.Example.Social', 'not a handle', 'someone.example.social'], queries: ['  starfall   odyssey ', ''] },
    trendsGeo: 'gb',
    hackerNews: 'yes',
    youtubeSearch: 'yes',
  });
  assert.deepEqual(typed, {
    v: 1,
    youtubeChannels: [{ id: 'UCfixturefixturefixtur01', name: 'Pixel Parlor' }],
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
});
