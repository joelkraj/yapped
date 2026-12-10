import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSegments } from '../src/show/shows.js';
import { BASE_MINUTES, MAX_MINUTES, MIN_MINUTES, minutesOf, PART_KEYS, scaleTo, TEMPLATE } from '../src/stream/template.js';

/**
 * The stream's shape as data: Joel's mixed Asmongold and Joe Bartolozzi day (opening chat, news and
 * trends, a top story, creator drama, clips, posts, a break, the game, chat time, a close on a callback),
 * scaled to any length from an hour to five without changing the order or the share of each part.
 */

test('the 150 minute plan is ten parts in the agreed order, adding up to 150', () => {
  assert.equal(TEMPLATE.length, 10);
  assert.deepEqual(PART_KEYS, ['open', 'news', 'story', 'drama', 'react', 'posts', 'reset', 'bit', 'chat', 'close']);
  assert.equal(TEMPLATE.reduce((sum, part) => sum + part.minutes, 0), BASE_MINUTES);
  // Only kinds the show store knows; the game is a challenge and the break a break.
  assert.equal(TEMPLATE.find((p) => p.key === 'bit')!.kind, 'challenge');
  assert.equal(TEMPLATE.find((p) => p.key === 'reset')!.kind, 'break');
  assert.equal(TEMPLATE.find((p) => p.key === 'chat')!.kind, 'chat');
  assert.equal(TEMPLATE.find((p) => p.key === 'close')!.scene, 'ending');
  // No part asks for the react scene: the show store puts it on whenever an item is on.
  assert.ok(TEMPLATE.every((p) => p.scene !== 'react'));
});

test('every length from an hour to five hours adds up within a minute, keeps the order and proportions, and stays under the segment limit', () => {
  for (let minutes = MIN_MINUTES; minutes <= MAX_MINUTES; minutes += 7) {
    const parts = scaleTo(minutes);
    const total = parts.reduce((sum, part) => sum + part.minutes, 0);
    assert.ok(Math.abs(total - minutes) <= 1, `${minutes}: ${total}`);
    assert.deepEqual(parts.map((p) => p.key), PART_KEYS);
    assert.ok(parts.length <= 40);
    assert.ok(parts.every((p) => p.minutes >= 1));
    // The longest part of the template is the longest at any length (within a rounding minute).
    const react = parts.find((p) => p.key === 'react')!.minutes;
    assert.ok(parts.every((p) => p.minutes <= react + 1), `${minutes}`);
  }
  assert.equal(scaleTo(300).reduce((sum, p) => sum + p.minutes, 0), 300);
  assert.equal(scaleTo(300).find((p) => p.key === 'reset')!.minutes, 10);
});

test('a length outside the range is brought inside it, and nonsense is the default', () => {
  assert.equal(minutesOf(10), MIN_MINUTES);
  assert.equal(minutesOf(1000), MAX_MINUTES);
  assert.equal(minutesOf('120'), 120);
  assert.equal(minutesOf('soon'), BASE_MINUTES);
  assert.equal(minutesOf(undefined), BASE_MINUTES);
});

test('the template as segments passes the show store', () => {
  const segments = scaleTo(150).map((p) => ({ id: p.key, kind: p.kind, title: p.title, scene: p.scene, participation: p.participation, budgetSec: p.minutes * 60, plan: { type: p.type, items: [] } }));
  const read = readSegments(segments);
  assert.equal(read.length, 10);
  assert.equal(read[6]!.participation, 'offstage');
});
