import assert from 'node:assert/strict';
import { test } from 'node:test';
import { itemsOf, planStream, refreshPlan, segmentOf } from '../src/stream/plan.js';
import { dropItem, editItem, moveItem } from '../src/stream/store.js';
import { batch, challenge, DAY, fixtureDay, laterHeadline, NOW } from './fixtures/stream/day.js';

/**
 * A refresh brings the plan up to date and keeps everything Joel did: what he moved stays where he put
 * it, new things arrive as fresh backups, what has aged out is marked and kept, what he dropped stays
 * gone, and a day where nothing changed keeps its rev.
 */

const voice = { voiceLeft: { dayUsd: 40, monthUsd: 900 } };
const fresh = () => planStream({ day: DAY, topicsFile: fixtureDay().file, inbox: [], batch: null, pair: null, now: NOW, voice });

test('an item Joel moved to first place is still first after a refresh that added three new candidates, and they arrive fresh', () => {
  const plan = fresh();
  const news = segmentOf(plan, 'news')!;
  const last = news.plan.items.at(-1)!.id;
  moveItem(plan, last, { index: 0 });
  assert.equal(segmentOf(plan, 'news')!.plan.items[0]!.id, last);

  const file = fixtureDay().file;
  const added = ['e00000000001', 'e00000000002', 'e00000000003'];
  file.candidates.push(...added.map((id, i) => laterHeadline(`A later story number ${i + 1}`, id, NOW + 3_600_000)));
  const later = refreshPlan(plan, file, [], NOW + 3_600_000, { voice });
  const items = segmentOf(later, 'news')!.plan.items;
  assert.equal(items[0]!.id, last);
  assert.ok(items[0]!.touched);
  for (const id of added) {
    const item = items.find((one) => one.id === id);
    assert.ok(item, id);
    assert.equal(item.fresh, true);
    assert.equal(item.backup, true);
  }
  assert.equal(later.rev, plan.rev + 1);
  assert.ok(later.refreshedAt);
});

test('an old untouched item is marked stale with the reason and kept; one Joel edited is left alone', () => {
  const plan = fresh();
  const story = segmentOf(plan, 'story')!;
  editItem(plan, story.plan.items[0]!.id, { angle: 'My own angle' });
  const later = refreshPlan(plan, fixtureDay().file, [], NOW + 20 * 3_600_000, { voice });
  const after = segmentOf(later, 'story')!.plan.items;
  assert.equal(after.length, story.plan.items.length);
  assert.equal(after[0]!.stale, undefined);
  assert.equal(after[0]!.angle, 'My own angle');
  assert.match(after[1]!.stale!, /^Its source is 22 hours old\.$/);
});

test('a clip YouTube now refuses is marked stale, not removed', () => {
  const plan = fresh();
  const { ids } = fixtureDay();
  const file = fixtureDay().file;
  const burger = file.candidates.find((c) => c.id === ids.burger)!;
  burger.embeddable = 'no';
  const later = refreshPlan(plan, file, [], NOW + 3_600_000, { voice });
  const item = segmentOf(later, 'react')!.plan.items.find((one) => one.id === ids.burger)!;
  assert.match(item.stale!, /cannot be played outside YouTube/);
});

test('an unchanged day keeps its rev, a dropped item never comes back, and a game ready later is put in', () => {
  const plan = fresh();
  const same = refreshPlan(plan, fixtureDay().file, [], NOW + 60_000, { voice });
  assert.equal(same.rev, plan.rev);
  assert.deepEqual(itemsOf(same).map((i) => i.id), itemsOf(plan).map((i) => i.id));

  const dropped = segmentOf(plan, 'posts')!.plan.items[0]!.id;
  dropItem(plan, dropped);
  const again = refreshPlan(plan, fixtureDay().file, [], NOW + 60_000, { voice });
  assert.ok(!itemsOf(again).some((i) => i.id === dropped));
  assert.ok(again.dropped.includes(dropped));

  assert.match(segmentOf(plan, 'bit')!.problem!, /no games are prepared/);
  const withGame = refreshPlan(plan, fixtureDay().file, [], NOW + 60_000, { voice, batch: batch([challenge()]) });
  assert.equal(segmentOf(withGame, 'bit')!.deckId, 'rank-cartoons-1a2b');
  assert.equal(segmentOf(withGame, 'bit')!.problem, undefined);
  assert.equal(withGame.rev, plan.rev + 1);
});

test("a new find of Joel's goes in as an item of his, ahead of the backups", () => {
  const plan = fresh();
  const later = refreshPlan(plan, fixtureDay().file, [{ id: 'f00000000011', at: '2026-12-09T13:00:00.000Z', text: 'Look at this post', author: '@pal', via: 'X' }], NOW + 3_600_000, { voice });
  const posts = segmentOf(later, 'posts')!.plan.items;
  const mine = posts.find((one) => one.id === 'f00000000011')!;
  assert.ok(mine);
  assert.ok(!mine.backup);
  assert.equal(mine.fresh, true);
});
