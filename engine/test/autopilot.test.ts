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

test('autopilot posts the game kept whole first, and a game in parts in order', () => {
  // (2026-12-07: the game is the Short. Parts go out in order: part 2 only once part 1 is out, or goes in the same run.)
  const parts = [short('whole-game-p1', 1, { whole: true, candidate: 'whole-game-p1', part: 1, parts: 3 }), short('whole-game-p2', 2, { whole: true, candidate: 'whole-game-p2', part: 2, parts: 3 }), short('whole-game-p3', 3, { whole: true, candidate: 'whole-game-p3', part: 3, parts: 3 }), short('great', 4)];
  assert.deepEqual(autoPicks(parts, 0, 9), ['whole-game-p1', 'whole-game-p2', 'whole-game-p3', 'great']);
  assert.deepEqual(autoPicks(parts, 0, 2), ['whole-game-p1', 'whole-game-p2']);
  // Part 1 posted already: the next run takes part 2 first. Part 2 not rendered: part 3 waits for it.
  assert.deepEqual(autoPicks(parts, 0, 1, new Set(['whole-game-p1'])), ['whole-game-p2']);
  const gap = parts.map((p) => (p.id === 'whole-game-p2' ? { ...p, rendered: false } : p));
  assert.deepEqual(autoPicks(gap, 0, 9), ['whole-game-p1', 'great']);
  // A revision of part 1 (a new edit id) still counts as part 1.
  const revised = parts.map((p) => (p.id === 'whole-game-p1' ? { ...p, id: 'whole-game-p1-r2' } : p));
  assert.deepEqual(autoPicks(revised, 0, 2), ['whole-game-p1-r2', 'whole-game-p2']);
  // Part 1 posted in an earlier run, then forked into a new revision by a re-produce (a post names part 1):
  // the revision is not posted again, and part 2 goes next.
  assert.deepEqual(autoPicks(revised, 0, 9, new Set(['whole-game-p1'])), ['whole-game-p2', 'whole-game-p3', 'great']);
  assert.deepEqual(autoPicks(parts, 0, 9, new Set(['whole-game-p1-r2'])), ['whole-game-p2', 'whole-game-p3', 'great']);
  // A moment posted before and revised since is not posted again either.
  assert.deepEqual(autoPicks([short('great-r3', 1)], 0, 9, new Set(['great'])), []);
  // Only the kinds the show's autopilot covers: a moments-only profile takes no part of the game, so part 2
  // never goes ahead of a part 1 it did not take.
  assert.deepEqual(autoPicks(parts, 0, 9, new Set(), (kind) => kind === 'moment'), ['great']);
  assert.deepEqual(autoPicks(parts, 0, 9, new Set(), (kind) => kind === 'whole-game'), ['whole-game-p1', 'whole-game-p2', 'whole-game-p3']);
  // Nothing held below the bar is ever taken, whatever its rank.
  assert.deepEqual(autoPicks([short('held', 1, { held: true, belowBar: true }), short('ok', 2)], 0, 9), ['ok']);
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
