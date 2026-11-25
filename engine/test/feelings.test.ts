import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFeelings } from '../src/cohost/feelings.js';

test('nothing much felt means nothing is said about it', () => {
  const f = createFeelings();
  assert.deepEqual(f.direction(true), { text: '', blowing: false });
  f.feel('anger', 'lost', 0.2);
  assert.equal(f.direction(true).text, '');
});

test('anger builds, blows once, then lingers', () => {
  const f = createFeelings();
  f.feel('anger', 'lost', 0.45);
  assert.equal(f.direction(true).blowing, false);
  f.feel('anger', 'stuck', 0.45);
  const blow = f.direction(true);
  assert.equal(blow.blowing, true);
  assert.match(blow.text, /snapped/);
  // Loud, and no order to swear: a character that swears lightly is held to about one stand-in word a game.
  assert.equal(blow.text, 'You just snapped. Loud and fast, straight at them. Let it run.');
  // The blow-up happens once; what is left is the sulk.
  const after = f.direction(true);
  assert.equal(after.blowing, false);
  assert.match(after.text, /sore/);
  f.beat();
  f.beat();
  f.beat();
  assert.equal(f.direction(true).text, '');
});

test('losing, the same anger is bitten back instead of shouted', () => {
  const f = createFeelings();
  f.feel('anger', 'lost', 0.45);
  f.feel('anger', 'stuck', 0.45);
  // (Behind, it is sore and says so, the creator's decision of 2026-11-25: low, not hidden.)
  assert.equal(f.direction(false).text, 'You are furious and you are losing, and you say so: low, not loud, two or three words at a time, and you do not explain why.');
});

test('glee peaks without a scripted celebration and fades faster than anger', () => {
  const glee = createFeelings();
  glee.feel('glee', 'won', 0.45);
  glee.feel('glee', 'they-stuck', 0.45);
  const peak = glee.direction(true);
  assert.ok(peak.blowing);
  assert.match(peak.text, /thrilled/);
  assert.doesNotMatch(peak.text, /laugh in their face|keep going/i);

  const a = createFeelings();
  const g = createFeelings();
  a.feel('anger', 'x', 0.6);
  g.feel('glee', 'x', 0.6);
  a.beat();
  g.beat();
  assert.match(a.direction(true).text, /edge/);
  assert.equal(g.direction(true).text, '');
});

test('the same thing over and over stings less each time', () => {
  const same = createFeelings();
  const varied = createFeelings();
  for (let i = 0; i < 2; i++) same.feel('anger', 'lost', 0.42);
  varied.feel('anger', 'lost', 0.42);
  varied.feel('anger', 'stuck', 0.42);
  assert.equal(same.direction(true).blowing, false);
  assert.equal(varied.direction(true).blowing, true);
});

test('a win takes the edge off', () => {
  const f = createFeelings();
  f.feel('anger', 'lost', 0.6);
  f.feel('glee', 'won', 0.4);
  assert.equal(f.direction(true).text, '');
});
