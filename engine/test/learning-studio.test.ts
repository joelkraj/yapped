import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LiveEvent } from '@yapped/shared';
import { productionParams, publishLiveEvent, setProductionParam } from '../../studio/src/production/bus.js';
import { armNextSession, armed, prepareSession, PREPARED_TTL_MS, takePrepared, type Shelf } from '../../studio/src/learning/prepared.js';
import { cellText, missingText, nextStep, reviewVideos, sampleNote, uncertaintyText, windowCellText, type CellState, type FirstUseStep } from '../../studio/src/learning/view.js';

/**
 * The studio's Learning tab and first-use path, in their plain logic (studio/src/learning): a number is
 * shown only when it was measured, a small group says so, and a session prepared on Today reaches the
 * recording screen once, for its own deck, and never turns a later session into a produced one.
 */

const shelf = (): Shelf & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
};

test('an unmeasured reading is shown as unavailable with its state, never as a 0', () => {
  const states: CellState[] = ['not-reported', 'unsupported', 'stale', 'fetch-failed', 'not-yet', 'missed'];
  for (const state of states) {
    const text = windowCellText({ value: null, state });
    assert.match(text, /^unavailable: /);
    assert.doesNotMatch(text, /\b0\b/);
  }
  // Even a stray number on an unmeasured cell is not shown as one.
  assert.equal(windowCellText({ value: 0, state: 'stale' }), 'unavailable: stale');
  assert.equal(windowCellText({ value: 0, state: 'measured', ageHours: 25.2 }), '0 (read at 25 h)', 'a measured zero is a real zero');
  assert.equal(windowCellText({ value: 1234, state: 'measured' }), '1,234');
});

test("a group's cell gives the median of what was measured and names what was not", () => {
  assert.equal(cellText({ values: [], median: null, missing: { 'not-reported': 2, 'fetch-failed': 1 } }), 'unavailable: 2 not reported, 1 fetch failed');
  assert.equal(cellText({ values: [], median: null, missing: {} }), 'unavailable');
  assert.equal(cellText({ values: [10, 30, 50], median: 30, missing: { 'not-yet': 1 } }), 'median 30 of 3 measured posts; no number for 1 not yet');
  assert.equal(missingText({ stale: 0, missed: 2 }), '2 missed');
});

test('a small group is shown and said to be too small to compare', () => {
  assert.equal(sampleNote({ posts: 1, enough: false }), 'Only 1 post: shown, too few to compare (needs 3).');
  assert.equal(sampleNote({ posts: 4, enough: true }), '4 posts');
});

test('an experiment carries its basis and uncertainty', () => {
  assert.equal(
    uncertaintyText({ uncertainty: 'high', basis: 'platform-outcomes', evidence: { posts: 4, profiles: ['main'], platforms: ['tiktok'], window: '72h' } }),
    'High uncertainty: from platform numbers, 4 posts on TikTok at about 72 h.',
  );
  assert.match(uncertaintyText({ uncertainty: 'medium', basis: 'joel-review', evidence: { posts: 3, profiles: [], platforms: [] } }), /^Medium uncertainty: from Joel's own review, 3 posts\.$/);
});

test('the next step is the first still to do', () => {
  const s = (id: FirstUseStep['id'], state: FirstUseStep['state']): FirstUseStep => ({ n: 1, id, title: id, state, summary: '', items: [] });
  assert.equal(nextStep([s('mappings', 'done'), s('challenge', 'todo'), s('review', 'waiting')])?.id, 'challenge');
  assert.equal(nextStep([s('mappings', 'done'), s('publishing', 'yours')]), null, "Joel's own call is never pushed as the next thing to do");
});

test('the complete cut and best moment are found among the renders of that session only', () => {
  const review = { sessionId: 'S1', preset: 'produced-challenge', edit: 'done', completeCut: { id: 'episode' }, bestMoment: { id: 'a', belowBar: false }, decisions: 0 };
  const shorts = [
    { sessionId: 'S0', id: 'a', kind: 'short', url: '/media/S0/a' },
    { sessionId: 'S1', id: 'a', kind: 'short', url: '/media/S1/a', title: 'A' },
    { sessionId: 'S1', id: 'episode', kind: 'episode', url: '/media/S1/episode' },
  ];
  assert.deepEqual(reviewVideos(review, shorts), { complete: { url: '/media/S1/episode' }, best: { url: '/media/S1/a', title: 'A' } });
  assert.deepEqual(reviewVideos(null, shorts), { complete: null, best: null });
});

test('a prepared session is taken once, for its own deck, and not after it goes stale', () => {
  const box = shelf();
  prepareSession({ deckId: 'd1', preset: 'produced-challenge', briefId: 'b1' }, box, 1000);
  assert.equal(takePrepared('other', box, 2000), null, 'another deck does not get it');
  assert.deepEqual(takePrepared('d1', box, 2000), { deckId: 'd1', preset: 'produced-challenge', briefId: 'b1', at: 1000 });
  assert.equal(takePrepared('d1', box, 3000), null, 'once only');

  prepareSession({ deckId: 'd1', preset: 'produced-challenge' }, box, 1000);
  assert.equal(takePrepared('d1', box, 1000 + PREPARED_TTL_MS + 1), null, 'stale');
  assert.equal(box.data.size, 0);
  box.setItem('preparedSession', '{ broken');
  assert.equal(takePrepared('d1', box), null);
  assert.equal(takePrepared('d1', null), null, 'no storage, nothing prepared: an ordinary session');
});

test('the phone arms only the next session', () => {
  setProductionParam('preset', null);
  setProductionParam('brief', null);
  const undo = armNextSession({ deckId: 'd1', preset: 'produced-challenge' });
  assert.deepEqual(productionParams(), { preset: 'produced-challenge' });
  assert.ok(armed());
  undo();
  assert.deepEqual(productionParams(), {}, 'taken back before a session');

  armNextSession({ deckId: 'd1', preset: 'produced-challenge', briefId: 'b1' });
  assert.deepEqual(productionParams(), { brief: 'b1' }, 'a brief names its own preset');
  // The session opens (its address has been read) and its first event arrives: the take after it is ordinary.
  publishLiveEvent({ type: 'status', text: 'Listening' } as unknown as LiveEvent);
  assert.deepEqual(productionParams(), {});
  assert.ok(!armed());
});
