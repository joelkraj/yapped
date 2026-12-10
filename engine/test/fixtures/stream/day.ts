import type { PreparedBatch, PreparedChallenge } from '@yapped/shared';
import type { Candidate, TopicsFile } from '../../../src/stream/candidates.js';

/**
 * One made-up stream day for the planner's tests: a top story three outlets carry, creator drama from
 * the drama feeds, eight more headlines, two trending searches, five videos (one a music video, one that
 * may not be played outside YouTube), seven posts (one by a stranger found by a search) and a headline
 * about a death. Every name and headline here is invented.
 */

export const DAY = '2026-12-09';
/** Noon on the day, UTC. */
export const NOW = Date.parse('2026-12-09T12:00:00Z');
const hoursAgo = (h: number, now = NOW) => new Date(now - h * 3_600_000).toISOString();

let n = 0;
const id = (prefix: string) => `${prefix}${String(++n).padStart(12 - prefix.length, '0')}`;

type Extra = Partial<Candidate>;
function c(kind: Candidate['kind'], title: string, source: string, heat: number, extra: Extra = {}): Candidate {
  return {
    id: id(kind === 'video' ? 'b' : kind === 'post' ? 'c' : kind === 'topic' ? 'd' : 'a'),
    kind,
    title,
    source,
    url: `https://example.com/${encodeURIComponent(title.toLowerCase().replace(/\s+/g, '-'))}`,
    embeddable: 'no',
    publishedAt: hoursAgo(2),
    origin: { from: 'news-rss', at: hoursAgo(0.5) },
    rights: 'link-only',
    vetted: true,
    heat,
    ...extra,
  };
}

export function fixtureDay(now = NOW): { file: TopicsFile; ids: Record<string, string> } {
  n = 0;
  const story = [
    c('headline', 'Nintendo shows the Switch 3 for the first time', 'The Verge', 0.95, { lane: 'internet', summary: 'Nintendo showed its next console in a short video on Tuesday.' }),
    c('headline', 'Switch 3 revealed: everything Nintendo showed', 'Polygon', 0.9, { lane: 'internet' }),
    c('headline', 'The Switch 3 reveal left fans split on the price', 'Kotaku', 0.85, { lane: 'internet' }),
  ];
  const drama = [
    c('headline', 'Streamer Zed Quill says a rival copied his whole format', 'Dexerto', 0.88, { lane: 'drama', summary: 'Zed Quill posted a long video accusing another channel.' }),
    c('headline', 'Zed Quill and Pax Arlo trade shots over a copied format', 'Tubefilter', 0.8, { lane: 'drama' }),
    c('headline', 'A creator house splits up after one year', 'Dexerto', 0.6, { lane: 'drama' }),
  ];
  const death = c('headline', 'Famous singer dies at 54', 'BBC News', 0.99, { lane: 'news', summary: 'The singer died on Monday.' });
  const news = [
    ['Scientists name a new kind of frog', 'BBC News', 0.7, 'news'],
    ['A city tries a four-day school week', 'NPR', 0.68, 'news'],
    ['Open source tool hits version 2', 'Hacker News', 0.66, undefined],
    ['A phone maker drops the charger again', 'The Verge', 0.64, 'internet'],
    ['Game studio announces a sequel nobody expected', 'Kotaku', 0.62, 'internet'],
    ['The longest pizza ever made is measured', 'NPR', 0.6, 'news'],
    ['A museum puts a robot on the front desk', 'BBC News', 0.58, 'news'],
    ['Airline tests a quiet carriage', 'NPR', 0.56, 'news'],
    ['A bakery sells bread shaped like a cat', 'BBC News', 0.4, 'news'],
  ].map(([title, source, heat, lane]) => c('headline', title as string, source as string, heat as number, lane ? { lane: lane as Candidate['lane'] } : {}));
  const trends = [c('topic', 'snow day', 'Google Trends', 0.75, { origin: { from: 'trends', at: hoursAgo(0.5) }, url: undefined }), c('topic', 'eclipse glasses', 'Google Trends', 0.5, { origin: { from: 'trends', at: hoursAgo(0.5) }, url: undefined })];
  const video = (title: string, source: string, heat: number, extra: Extra) =>
    c('video', title, source, heat, { origin: { from: 'youtube-rss', at: hoursAgo(0.5) }, rights: 'embed', embeddable: 'yes', ...extra });
  const videos = [
    video('I tried every fast food burger in one day', 'Chef Channel', 0.7, { embed: { provider: 'youtube', videoId: 'AAAAAAAAAA1' }, durationSec: 600, summary: 'He eats twelve burgers and ranks them.' }),
    video('Ranking cartoon villains', 'Toon Talk', 0.8, { embed: { provider: 'youtube', videoId: 'AAAAAAAAAA2' }, durationSec: 240 }),
    video('Unboxing a mystery crate', 'Crate Guy', 0.65, { embed: { provider: 'youtube', videoId: 'AAAAAAAAAA3' }, embeddable: 'unknown' }),
    video('Pop Star - Big Song (Official Music Video)', 'PopStarVEVO', 0.97, { embed: { provider: 'youtube', videoId: 'AAAAAAAAAA4' }, durationSec: 210 }),
    video('A clip that only plays on YouTube', 'Locked Channel', 0.9, { embed: { provider: 'youtube', videoId: 'AAAAAAAAAA5' }, embeddable: 'no', rights: 'link-only', durationSec: 590 }),
  ];
  const post = (handle: string, text: string, heat: number, vetted = true) =>
    c('post', `@${handle} on Bluesky`, 'Bluesky', heat, { text, author: `@${handle}`, via: 'Bluesky', origin: { from: 'bluesky', at: hoursAgo(0.5) }, rights: 'own-words', vetted });
  const posts = [
    post('ava.example.social', 'Hot take: cereal is a soup.', 0.7),
    post('ben.example.social', 'The Switch 3 price is fine, actually.', 0.69),
    post('cal.example.social', 'Nobody needs a fourth streaming service.', 0.68),
    post('dee.example.social', 'My cat learned to open the fridge.', 0.67),
    post('eli.example.social', 'Pineapple on pizza is a personality test.', 0.66),
    post('fay.example.social', 'Today I learned frogs drink through their skin.', 0.65),
    post('stranger.example.social', 'Follow me for free gifts!!!', 0.98, false),
  ];
  const candidates = [death, ...story, ...drama, ...news, ...trends, ...videos, ...posts].sort((a, b) => b.heat - a.heat);
  const file: TopicsFile = {
    v: 1,
    day: DAY,
    at: new Date(now - 30 * 60_000).toISOString(),
    sources: [
      { name: 'news-rss', state: 'used', detail: '8 of 8 feeds answered.', at: new Date(now).toISOString() },
      { name: 'youtube-api', state: 'unavailable', detail: 'There is no YOUTUBE_API_KEY in .env.', at: new Date(now).toISOString() },
    ],
    groups: [
      { topic: 'Switch 3', what: story[0]!.title, things: ['Switch 3', 'Nintendo'], ids: story.map((s) => s.id) },
      { topic: 'Zed Quill', what: drama[0]!.title, things: ['Zed Quill'], ids: drama.slice(0, 2).map((s) => s.id) },
      { topic: 'singer', what: death.title, things: ['singer'], ids: [death.id] },
      { topic: 'snow day', what: '', things: ['snow day'], ids: [trends[0]!.id] },
    ],
    candidates,
  };
  return {
    file,
    ids: {
      death: death.id,
      story0: story[0]!.id,
      drama0: drama[0]!.id,
      burger: videos[0]!.id,
      villains: videos[1]!.id,
      crate: videos[2]!.id,
      music: videos[3]!.id,
      locked: videos[4]!.id,
      stranger: posts[6]!.id,
      news0: news[0]!.id,
    },
  };
}

/** A headline that arrives later in the day, for a refresh. */
export function laterHeadline(title: string, idHex: string, now = NOW, lane: Candidate['lane'] = 'news'): Candidate {
  return { id: idHex, kind: 'headline', title, source: 'NPR', url: `https://example.com/later/${idHex}`, embeddable: 'no', publishedAt: new Date(now - 3_600_000).toISOString(), origin: { from: 'news-rss', at: new Date(now).toISOString() }, rights: 'link-only', vetted: true, heat: 0.5, lane };
}

export function challenge(extra: Partial<PreparedChallenge> = {}): PreparedChallenge {
  return {
    v: 1,
    id: 'ch-1',
    createdAt: new Date(NOW).toISOString(),
    deckId: 'rank-cartoons-1a2b',
    format: 'blind-ranking',
    title: 'Rank cartoon villains blind',
    why: [],
    hooks: ['He put Scar at number ten?'],
    style: 'authentic',
    preset: 'blind-challenge',
    briefId: 'brief-1',
    assets: [],
    blocked: [],
    minutes: 12,
    plan: { conflicts: ['Who ranks the scariest one last'], talkingPoints: ['His soft spot for cartoon dogs'], callbacks: [], clipBets: ['The last slot'] },
    briefing: { creator: '', cohost: '' },
    madeBy: 'rules',
    ...extra,
  };
}

export function batch(challenges: PreparedChallenge[]): PreparedBatch {
  return { v: 1, id: `${DAY}-abcd`, createdAt: new Date(NOW).toISOString(), day: DAY, challenges, sources: [] };
}
