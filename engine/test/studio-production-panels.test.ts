import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DeckCheck, LiveEvent } from '@yapped/shared';
import { productionParams } from '../../studio/src/production/bus.js';
import { applyProductionChoice, cueSecondsLeft, emptyLiveProduction, foldLiveEvent, onSessionClock, startBlockReason } from '../../studio/src/production/prep.js';

/**
 * The plain logic behind the studio's production panels (studio/src/production/prep.ts): when Start is
 * held back, what the next session's address carries, and what the monitor shows of the live session.
 */

const checks: DeckCheck[] = [
  { severity: 'warn', code: 'misheard', message: 'A name may be misheard.' },
  { severity: 'block', code: 'no-picture', message: 'An item has no picture.' },
  { severity: 'block', code: 'no-picture', message: 'An item has no picture.' },
];

test('a block holds Start back only for a produced recording, with the reason once', () => {
  assert.equal(startBlockReason(checks, false), null, 'an ordinary session starts as it always has');
  assert.equal(startBlockReason(checks, true), 'Fix before recording: An item has no picture.');
  assert.equal(startBlockReason(checks.filter((c) => c.severity !== 'block'), true), null);
});

test('the next session carries a brief, or a preset alone, or nothing', () => {
  applyProductionChoice({ preset: 'produced-challenge', briefId: '' });
  assert.deepEqual(productionParams(), { preset: 'produced-challenge' });
  // A brief names its own preset: sending both could only disagree.
  applyProductionChoice({ preset: 'produced-challenge', briefId: 'b-1' });
  assert.deepEqual(productionParams(), { brief: 'b-1' });
  applyProductionChoice({ preset: '', briefId: '' });
  assert.deepEqual(productionParams(), {});
});

test('the monitor folds the live events: one cue, the show, marks with the leave-out state, health by component', () => {
  const at = Date.parse('2026-12-04T12:00:00Z');
  let state = emptyLiveProduction();
  const cue = { id: 'c1', showId: 's', segmentId: 'g', revision: 2, text: 'Ask why he paid that', createdAt: at, expiresAt: at + 12_000, because: [] };
  const events: LiveEvent[] = [
    { type: 'direction', cue },
    { type: 'marker', marker: { id: 'k1', kind: 'exclude-start', at: at + 1000, by: 'creator' } },
    { type: 'health', health: { component: 'producer', state: 'ok', detail: 'fine', at } },
    { type: 'health', health: { component: 'producer', state: 'down', detail: 'stopped', at: at + 5 } },
  ];
  for (const event of events) state = foldLiveEvent(state, event);
  assert.equal(state.cue?.text, 'Ask why he paid that');
  assert.equal(state.excluding, true);
  assert.deepEqual(state.health.map((h) => h.state), ['down']);
  state = foldLiveEvent(state, { type: 'marker', marker: { id: 'k2', kind: 'exclude-end', at: at + 9000, by: 'creator' } });
  state = foldLiveEvent(state, { type: 'direction', cue: null });
  assert.equal(state.excluding, false);
  assert.equal(state.cue, null);
  for (let i = 0; i < 50; i++) state = foldLiveEvent(state, { type: 'marker', marker: { id: `m${i}`, kind: 'mark', at: at + i, by: 'creator' } });
  assert.equal(state.markers.length, 20);
  assert.equal(cueSecondsLeft(cue, at + 2500), 10);
  assert.equal(cueSecondsLeft(cue, at + 20_000), 0);
  assert.equal(onSessionClock(at + 125_400, at), '2:05');
  assert.equal(onSessionClock(at, null), '');
});
