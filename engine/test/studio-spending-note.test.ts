import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HealthState } from '@yapped/shared';
import { spendingNote } from '../../studio/src/production/spending-note.js';

/**
 * The live controls' one line about money (studio/src/production/spending-note.ts). In an ordinary
 * recording the health events were only in the folded Diagnostics, so a cohost retired for its budget went
 * silent with nothing on screen saying why.
 */
const at = 1;
const h = (component: HealthState['component'], state: HealthState['state'], detail: string): HealthState => ({ component, state, detail, at });

test('a cohost retired for its voice budget is said out loud on the live screen, with the figures in the tooltip', () => {
  const spent = h('spending', 'down', 'The live voice budget for today is spent ($26.00 of $25.00), so the cohost says a short line and sits out.');
  const note = spendingNote([spent, h('voice', 'down', 'The cohost is sitting out: its voice budget is spent.')]);
  assert.equal(note?.level, 'spent');
  assert.match(note!.text, /cohost is sitting out.*recording and the game carry on/);
  assert.equal(note!.detail, spent.detail);
  // Said as soon as the spending line arrives, before the voice is closed.
  assert.equal(spendingNote([spent])?.level, 'spent');
});

test('near a budget is one quiet line; all well is nothing; other health is not money', () => {
  assert.deepEqual(spendingNote([h('spending', 'degraded', 'Live voice: $21.00 today of $25.00.')]), { level: 'near', text: 'Near a spending budget.', detail: 'Live voice: $21.00 today of $25.00.' });
  assert.equal(spendingNote([h('spending', 'ok', 'Within budgets.')]), null);
  assert.equal(spendingNote([h('voice', 'down', 'The voice service dropped.'), h('disk', 'degraded', 'Low')]), null);
  assert.equal(spendingNote([]), null);
});
