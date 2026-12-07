import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shortLabel } from '../../studio/src/short-label.js';

// What the Shorts list calls each Short (2026-12-07 review): the fast cut is not "the whole game", and a
// long recording's Shorts, which are not held to the solo bar, are not called great moments.
test('the Shorts list says what each Short is', () => {
  const at = (id: string, extra: object = {}) => shortLabel({ id, layout: 'studio', ...extra });
  assert.equal(at('whole-game', { whole: true, rank: 1 }), 'The whole game');
  assert.equal(at('whole-game-r2', { whole: true, rank: 1 }), 'The whole game');
  assert.equal(at('whole-game-p2', { whole: true, part: 2, parts: 3 }), 'Part 2 of 3 of the game');
  assert.equal(at('whole-game-tight', { whole: true, rank: 2 }), 'The fast cut of the game');
  assert.equal(at('whole-game-tight-r3', { whole: true, rank: 2 }), 'The fast cut of the game');
  assert.equal(at('round-2', { whole: true, rank: 1 }), 'A whole round');
  assert.equal(at('great', { rank: 2 }), 'A great moment, with its setup');
  assert.equal(at('show-moment', { rank: 3, long: true }), 'A moment of the show');
  assert.equal(at('show-doubt', { rank: 4, long: true, belowBar: true }), "A moment of the show, below the reviewer's bar");
  assert.equal(at('by-hand'), 'studio');
});
