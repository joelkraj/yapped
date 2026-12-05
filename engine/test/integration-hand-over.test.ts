import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Deck } from '@yapped/shared';

/**
 * Two faults found walking the first-use path in the real studio (Today -> Record this -> Live), after
 * the tracks were put together:
 *
 * - On a narrow window the Live screen is the phone layout, which has no PrepPanel to take Today's
 *   hand-over, so "Record this" opened the right deck as an ordinary session (no preset, no brief).
 *   handToLive arms the next session there instead.
 * - Every prepared challenge carried an amber "the reader records its lines" note, so no card could ever
 *   read "Assets ready". It is now a ready note: the session makes the lines itself.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-handover-'));
globalThis.fetch = (async () => {
  throw new Error('no network in a test');
}) as typeof fetch;

const { productionParams, publishLiveEvent } = await import('../../studio/src/production/bus.js');
const { handToLive, armed } = await import('../../studio/src/learning/prepared.js');
const { prepareChallenge } = await import('../src/production/prepared.js');
const { emptyResearch } = await import('../src/production/research.js');
const { decksDir } = await import('../src/game/decks.js');

test('on the phone layout, Record this arms the next session with the brief', () => {
  handToLive({ deckId: 'deck-a', preset: 'produced-challenge', briefId: 'brief-1' }, true);
  assert.equal(armed(), true);
  // A brief names its own preset, so only the brief goes on the address.
  assert.deepEqual(productionParams(), { brief: 'brief-1' });
  publishLiveEvent({ type: 'status', status: 'ready' } as never);
  assert.equal(armed(), false);
  assert.deepEqual(productionParams(), {});
});

test('on the computer layout, Record this leaves the address alone for PrepPanel', () => {
  handToLive({ deckId: 'deck-a', preset: 'produced-challenge', briefId: 'brief-1' }, false);
  assert.equal(armed(), false);
  assert.deepEqual(productionParams(), {});
});

test("the reader's lines are not something a prepared challenge needs Joel for", () => {
  const file = fs.readdirSync(decksDir).find((f) => f.endsWith('.json'))!;
  const deck = JSON.parse(fs.readFileSync(path.join(decksDir, file), 'utf8')) as Deck;
  const { challenge } = prepareChallenge(deck, 'directed', emptyResearch(), { cohost: 'gremlin', id: 'handover-test' });
  const reader = challenge.assets.filter((a) => /reader records its lines/.test(a.detail));
  assert.equal(reader.length, 1);
  assert.equal(reader[0]!.state, 'ready');
});
