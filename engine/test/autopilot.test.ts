import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoPicks, autoPostsToday } from '../src/autopilot.js';
import type { Post } from '../src/posting.js';
import type { ProducedShort } from '../src/produce.js';

const short = (id: string, rank: number, extra: Partial<ProducedShort> = {}): ProducedShort => ({ id, title: id, rank, score: 7, why: '', rendered: true, ...extra });

test('autopilot posts only what cleared the bar, best first, within the day\'s limit', () => {
  const shorts = [short('c', 3), short('a', 1), short('doubted', 2, { belowBar: true }), short('unrendered', 4, { rendered: false })];
  assert.deepEqual(autoPicks(shorts, 0, 3), ['a', 'c']);
  assert.deepEqual(autoPicks(shorts, 2, 3), ['a']);
  assert.deepEqual(autoPicks(shorts, 3, 3), []);
  assert.deepEqual(autoPicks(shorts, 9, 3), []);
});

test('only autopilot\'s own posts in the last day count against its limit', () => {
  const now = Date.parse('2026-11-16T20:00:00Z');
  const at = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
  const posts = [
    { auto: true, autoAt: at(2), status: 'scheduled', updatedAt: at(1) },
    { auto: true, autoAt: at(30), status: 'posted', updatedAt: at(1) },
    { auto: true, autoAt: at(3), status: 'failed', updatedAt: at(3) },
    { status: 'posted', updatedAt: at(2) },
    { auto: true, autoAt: at(1), status: 'posted', updatedAt: at(1), channel: 'other' },
  ] as Post[];
  assert.equal(autoPostsToday(posts, 'main', now), 1);
  assert.equal(autoPostsToday(posts, 'other', now), 1);
});
