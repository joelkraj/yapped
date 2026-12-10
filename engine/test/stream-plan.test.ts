import assert from 'node:assert/strict';
import { test } from 'node:test';
import { repoRoot } from '../src/config.js';
import type { PairFacts } from '../src/cohost/pair.js';
import { readSegments } from '../src/show/shows.js';
import type { Find } from '../src/stream/inbox.js';
import { DEFAULT_OFF_LIMITS, leftOutReason, loadOffLimits, readOffLimits } from '../src/stream/offlimits.js';
import { byFit, itemsOf, planStream, segmentOf, type PlanInput } from '../src/stream/plan.js';
import { restoreLeftOut } from '../src/stream/store.js';
import { batch, challenge, DAY, fixtureDay, NOW } from './fixtures/stream/day.js';

/**
 * The planner by plain rules: a fixture day's topics become a full rundown, with the off-limits headline,
 * the music video and the stranger's post left out and listed, Joel's own finds first, the clip that fits
 * the slot with two backups, a thin day saying what it lacks instead of padding, and Gremlin told it has
 * not seen anything and asked to take a side, never to interview Joel.
 */

const voice = { voiceLeft: { dayUsd: 40, monthUsd: 900 } };
const input = (extra: Partial<PlanInput> = {}): PlanInput => ({ day: DAY, topicsFile: fixtureDay().file, inbox: [], batch: batch([challenge()]), pair: null, now: NOW, voice, ...extra });

const pair: PairFacts = {
  rows: [{ sessionId: '2026-12-08-19-00-00-aaaaaa', at: '2026-12-08T19:00:00Z', deckId: 'd', title: 'Rank snacks', format: 'blind-ranking', winner: 'cohost', why: 'Gremlin ranked closer.' }],
  score: { creator: 0, cohost: 1, draws: 0, disputed: 0, games: 1, streak: { who: 'cohost', n: 1 }, last: null },
  receipts: [{ text: 'Gremlin ranked the snacks closer on 8 December.', sessionId: '2026-12-08-19-00-00-aaaaaa', day: '2026-12-08' }],
  stake: { text: 'Loser reads the mean comments', setAt: '2026-12-08T10:00:00Z' },
  canon: [{ id: 'canon-1', text: 'The cereal-is-soup argument', at: '2026-12-08T22:00:00Z' }],
  names: { creator: 'Joel', cohost: 'Gremlin' },
};

test('from the fixture topics the plan has ten parts for 150 minutes, a react part with one current clip and two backups, and the off-limits headline left out by name', () => {
  const { ids } = fixtureDay();
  const plan = planStream(input());
  assert.equal(plan.segments.length, 10);
  assert.equal(plan.minutes, 150);
  assert.equal(plan.segments.reduce((sum, s) => sum + s.minutes, 0), 150);
  const react = segmentOf(plan, 'react')!;
  const current = react.plan.items.filter((i) => !i.backup);
  assert.equal(current.length, 1);
  assert.equal(react.plan.items.filter((i) => i.backup).length, 2);
  // The 10 minute burger video is 25 minutes of airtime: the best fit for the 25 minute slot.
  assert.equal(current[0]!.id, ids.burger);
  assert.equal(current[0]!.embed?.videoId, 'AAAAAAAAAA1');
  const death = plan.leftOut.find((one) => one.candidate.id === ids.death);
  assert.ok(death, 'the death headline is left out');
  assert.equal(death.why.id, 'deaths');
  assert.match(death.why.label, /death/);
  assert.ok(!itemsOf(plan).some((i) => i.id === ids.death));
  // The show store accepts every segment as it is, with the planner's own flags on the items.
  const read = readSegments(plan.segments);
  assert.equal(read.length, 10);
  assert.equal(read.find((s) => s.id === 'react')!.plan!.items.length, 3);
});

test('the parts are filled by their own rules: the story two sources carry, the drama feeds, six to eight news, six to eight posts, and the game', () => {
  const { ids } = fixtureDay();
  const plan = planStream(input());
  const story = segmentOf(plan, 'story')!;
  assert.equal(story.plan.items[0]!.id, ids.story0);
  assert.equal(story.plan.items.length, 3);
  assert.match(story.plan.items[0]!.why, /3 sources carry "Switch 3"/);
  const drama = segmentOf(plan, 'drama')!;
  assert.equal(drama.plan.items[0]!.id, ids.drama0);
  assert.ok(drama.plan.items.every((i) => i.lane === 'drama'));
  const news = segmentOf(plan, 'news')!;
  assert.ok(news.plan.items.length >= 6 && news.plan.items.length <= 8, `${news.plan.items.length}`);
  assert.ok(!news.plan.items.some((i) => story.plan.items.some((s) => s.id === i.id)));
  const posts = segmentOf(plan, 'posts')!;
  assert.equal(posts.plan.items.length, 6);
  const bit = segmentOf(plan, 'bit')!;
  assert.equal(bit.kind, 'challenge');
  assert.equal(bit.deckId, 'rank-cartoons-1a2b');
  assert.equal(bit.briefId, 'brief-1');
  assert.equal(bit.preset, 'blind-challenge');
  assert.match(bit.plan.notes!, /Hook for the first two seconds: He put Scar at number ten\?/);
  assert.equal(segmentOf(plan, 'reset')!.kind, 'break');
  assert.deepEqual(plan.problems, []);
  assert.equal(plan.rules.length, 5);
  assert.ok(plan.rules.some((rule) => /music videos/.test(rule)));
  assert.ok(plan.rules.some((rule) => /every 90 seconds/.test(rule)));
});

test('a music video is never the react clip, a clip that only plays on YouTube is not one either, and a stranger\'s post is listed, not planned', () => {
  const { ids } = fixtureDay();
  const plan = planStream(input());
  const react = segmentOf(plan, 'react')!;
  assert.ok(!react.plan.items.some((i) => i.id === ids.music || i.id === ids.locked));
  assert.equal(plan.leftOut.find((one) => one.candidate.id === ids.music)?.why.id, 'music');
  const stranger = plan.leftOut.find((one) => one.candidate.id === ids.stranger);
  assert.equal(stranger?.why.label, 'author not on your list');
  assert.ok(!itemsOf(plan).some((i) => i.id === ids.stranger));
});

test("no item tells Gremlin it saw the thing or to ask Joel what he saw, and no beat has a time", () => {
  const plan = planStream(input({ pair }));
  const items = itemsOf(plan);
  assert.ok(items.length > 20);
  for (const item of items) {
    assert.ok(item.cohost, item.title);
    assert.doesNotMatch(item.cohost!, /ask\b[^.]*what he saw/i);
    assert.match(item.cohost!, /^You have not seen or read this yourself; you know only this: /);
    assert.match(item.cohost!, /Take a side on it in your own words and say you could be wrong\. Name one thing in it you doubt\. Call what Joel is about to get wrong about it\./);
    assert.ok(item.cohost!.length <= 700);
    assert.ok(item.why.length <= 200 && item.why.length > 0);
    assert.ok((item.angle ?? '').length <= 300);
    for (const beat of item.beats ?? []) assert.equal(beat.atSec, undefined);
  }
});

test("Joel's own finds go first in their parts, are never left out by the lists, and the pair's record opens, rides the game and closes the show", () => {
  const finds: Find[] = [
    { id: 'f00000000001', at: '2026-12-09T09:00:00.000Z', url: 'https://www.youtube.com/watch?v=BBBBBBBBBB1', videoId: 'BBBBBBBBBB1', title: 'My pick of the day', source: 'Some Channel', embeddable: 'yes', note: 'start at the end' },
    { id: 'f00000000002', at: '2026-12-09T09:05:00.000Z', text: 'He died on stage, comedically speaking.', author: '@pal', via: 'X' },
    { id: 'f00000000003', at: '2026-12-08T09:05:00.000Z', text: 'Used yesterday already.', author: '@old', via: 'X', used: '2026-12-08' },
  ];
  const plan = planStream(input({ inbox: finds, pair }));
  const react = segmentOf(plan, 'react')!;
  assert.equal(react.plan.items[0]!.id, 'f00000000001');
  assert.ok(!react.plan.items[0]!.backup);
  assert.equal(react.plan.items.filter((i) => i.backup).length, 2);
  assert.equal(react.plan.items[0]!.note, 'start at the end');
  const posts = segmentOf(plan, 'posts')!;
  assert.equal(posts.plan.items[0]!.id, 'f00000000002');
  assert.match(posts.plan.items[0]!.why, /kept because you added it/);
  assert.ok(!itemsOf(plan).some((i) => i.id === 'f00000000003'));
  assert.match(segmentOf(plan, 'open')!.plan.notes!, /Loser reads the mean comments/);
  assert.match(segmentOf(plan, 'open')!.plan.notes!, /Tease: Nintendo shows the Switch 3/);
  assert.match(segmentOf(plan, 'bit')!.plan.notes!, /The record: /);
  assert.match(segmentOf(plan, 'close')!.plan.notes!, /Close on the callback you kept: "The cereal-is-soup argument"/);
});

test('a thin day says what it lacks in problem lines, never filler, and with no topics file every carrying part says nothing found and the inbox is still placed', () => {
  const thin = fixtureDay().file;
  thin.candidates = thin.candidates.filter((c) => c.kind === 'video').slice(0, 2);
  thin.groups = [];
  const plan = planStream(input({ topicsFile: thin }));
  assert.ok(plan.problems.some((p) => /^Top story: nothing found/.test(p)));
  assert.ok(plan.problems.some((p) => /^News and trends: nothing found/.test(p)));
  assert.ok(plan.problems.some((p) => /^React, posts: nothing found/.test(p)));
  assert.equal(segmentOf(plan, 'news')!.plan.items.length, 0);

  const none = planStream(input({ topicsFile: null, batch: null, inbox: [{ id: 'f00000000009', at: '2026-12-09T09:00:00.000Z', text: 'Words of a post', author: '@pal', via: 'X' }] }));
  assert.equal(none.segments.length, 10);
  assert.match(none.problems[0]!, /No topics were gathered for 2026-12-09/);
  for (const key of ['news', 'story', 'drama', 'react'] as const) assert.match(segmentOf(none, key)!.problem!, /nothing found/);
  assert.equal(segmentOf(none, 'posts')!.plan.items[0]!.id, 'f00000000009');
  assert.match(segmentOf(none, 'bit')!.problem!, /no games are prepared for today yet/);
  assert.equal(readSegments(none.segments).length, 10);
});

test('a challenge that gives no Short by rule, or is blocked, is not the game', () => {
  const plan = planStream(input({ batch: batch([challenge({ id: 'x', format: 'scale-battle', deckId: 'scale-1' }), challenge({ id: 'y', blocked: [{ code: 'x', message: 'no' } as never], deckId: 'blocked-1' }), challenge({ id: 'z', format: 'who-am-i', deckId: 'who-1' })]) }));
  assert.equal(segmentOf(plan, 'bit')!.deckId, 'who-1');
  const none = planStream(input({ batch: batch([challenge({ format: 'guess-number' })]) }));
  assert.equal(segmentOf(none, 'bit')!.deckId, undefined);
  assert.match(segmentOf(none, 'bit')!.problem!, /gives a Short by rule/);
});

test('a left-out headline can be restored to the plan, and the shipped list matches the one in code', async () => {
  const { ids } = fixtureDay();
  const plan = planStream(input());
  const rev = plan.rev;
  restoreLeftOut(plan, ids.death, 'news', NOW);
  assert.ok(segmentOf(plan, 'news')!.plan.items.some((i) => i.id === ids.death && i.touched));
  assert.ok(!plan.leftOut.some((one) => one.candidate.id === ids.death));
  assert.equal(plan.rev, rev + 1);
  restoreLeftOut(plan, ids.stranger, undefined, NOW);
  assert.ok(segmentOf(plan, 'posts')!.plan.items.some((i) => i.id === ids.stranger));

  const shipped = await loadOffLimits(repoRoot);
  assert.equal(shipped.problem, undefined);
  assert.deepEqual({ ...shipped }, DEFAULT_OFF_LIMITS);
  assert.match(readOffLimits({ topics: [{ id: 'x' }] }).problem!, /needs an id, a label and some patterns/);
});

test('the off-limits words match whole words and their endings, not parts of other words', () => {
  const at = (title: string, extra = {}) => leftOutReason({ kind: 'headline', title, source: 'News', vetted: true, ...extra })?.id ?? null;
  assert.equal(at('Man murdered in park'), 'deaths');
  assert.equal(at('Childish Gambino tours again'), null);
  assert.equal(at('Patch notes for the minor update'), null);
  assert.equal(at('A teenager wins the spelling bee'), 'minors');
  assert.equal(at('Star diagnosed with flu'), 'health');
  assert.equal(at('A fine day', { summary: 'Police say he was stabbed.' }), 'violence');
  assert.equal(leftOutReason({ kind: 'video', title: 'Song (Official Audio)', source: 'Band', vetted: true }, DEFAULT_OFF_LIMITS)?.id, 'music');
  assert.equal(leftOutReason({ kind: 'headline', title: 'Hello', source: 'Bad Outlet', vetted: true }, { ...DEFAULT_OFF_LIMITS, neverChannels: ['bad outlet'] })?.id, 'never-channel');
});

test('clips are ranked by how well their airtime fits the slot, unknown lengths last', () => {
  const v = (durationSec: number | undefined, heat: number) => ({ durationSec, heat });
  const ranked = byFit([v(undefined, 0.9), v(60, 0.5), v(600, 0.1), v(900, 0.8)], 25 * 60);
  assert.deepEqual(ranked.map((one) => one.durationSec), [600, 900, 60, undefined]);
});
