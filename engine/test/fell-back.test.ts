import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionEvent } from '../src/render/autoedit.js';

const { trueFallback } = await import('../src/produce.js');

test('a Short is never said to fall back because no game was played when the record holds one', async () => {
  // 7506d8 (14 Nov): a blind auction logged by its budgets and lineups alone, no format, on a camera that was off.
  const auction = [
    { t: 1.075, type: 'game', phase: 'intro', itemNumber: 0, budgets: { creator: 100, cohost: 100 }, lineups: { creator: [], cohost: [] } },
    { t: 9.5, type: 'game', phase: 'bidding', itemNumber: 1, item: 'Hawkeye', budgets: { creator: 100, cohost: 100 }, lineups: { creator: [], cohost: [] } },
  ] as unknown as SessionEvent[];
  assert.equal(await trueFallback('no game was played', auction, async () => true), 'the camera was off for the whole session');
  assert.match(await trueFallback('no game was played', auction, async () => false), /did not read the blind-auction game/);
  // No game in the record: the reason stands, and the camera is not looked at.
  let looked = false;
  const camera = async () => ((looked = true), true);
  assert.equal(await trueFallback('no game was played', [{ t: 1, type: 'you-text', text: 'hi' }] as unknown as SessionEvent[], camera), 'no game was played');
  // Any other reason stands.
  assert.equal(await trueFallback('this cohost has no studio', auction, camera), 'this cohost has no studio');
  assert.equal(looked, false);
});
