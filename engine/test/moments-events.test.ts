import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionEvent } from '../src/render/autoedit.js';
import { pickerGameBeats, verdictFor } from '../src/render/moments.js';

const events = (...entries: Record<string, unknown>[]) => entries as unknown as SessionEvent[];

test('auction sales and ranking locks are notes, not round-win signals', () => {
  const auction = pickerGameBeats(
    events(
      // Historical auction logs do not carry `format`; budgets and lineups identify them.
      { t: 4, type: 'game', phase: 'bidding', item: 'Steak', budgets: { creator: 20, cohost: 20 }, lineups: { creator: [], cohost: [] } },
      { t: 8, type: 'sound', name: 'sale' },
      { t: 8, type: 'game', phase: 'sold', item: 'Steak', budgets: { creator: 11, cohost: 20 }, lineups: {}, lastResult: { item: 'Steak', winner: 'creator', price: 9 } },
    ),
  );
  assert.deepEqual(auction, [{ t: 8, kind: 'auction-sale', text: '--- Steak was sold in the auction ---', roundWon: false }]);

  const ranking = pickerGameBeats(
    events(
      { t: 10, type: 'game', format: 'blind-ranking', phase: 'placing', item: 'Pizza' },
      { t: 12, type: 'sound', name: 'lock' },
      { t: 12, type: 'game', format: 'blind-ranking', phase: 'placed', item: 'Pizza' },
    ),
  );
  assert.deepEqual(ranking, [{ t: 12, kind: 'ranking-lock', text: '--- Pizza was locked into both rankings ---', roundWon: false }]);

  const legacyRanking = pickerGameBeats(
    events(
      { t: 20, type: 'game', format: 'blind-ranking', phase: 'placing', item: 'Tacos' },
      { t: 22, type: 'sound', name: 'sale' },
    ),
  );
  assert.deepEqual(legacyRanking, [{ t: 22, kind: 'ranking-lock', text: '--- Tacos was locked into both rankings ---', roundWon: false }]);

  assert.deepEqual(pickerGameBeats(events({ t: 15, type: 'sound', name: 'lock' })), [
    { t: 15, kind: 'ranking-lock', text: '--- the current item was locked into both rankings ---', roundWon: false },
  ]);
});

test('only a real solved round becomes a round-win signal', () => {
  const beats = pickerGameBeats(
    events(
      { t: 20, type: 'game', format: 'who-am-i', phase: 'asking', round: 1, cards: { creator: 'Thor', cohost: 'Hulk' } },
      { t: 30, type: 'sound', name: 'win' },
      { t: 30, type: 'game', format: 'who-am-i', phase: 'solved', round: 1, lastResult: { winner: 'creator', creator: 'Thor', cohost: 'Hulk' } },
      { t: 40, type: 'game', format: 'who-am-i', phase: 'asking', round: 2, cards: { creator: 'Loki', cohost: 'Groot' } },
      { t: 50, type: 'sound', name: 'win' },
      { t: 50, type: 'game', format: 'who-am-i', phase: 'solved', round: 2, lastResult: { winner: null, creator: 'Loki', cohost: 'Groot' } },
    ),
  );

  assert.deepEqual(beats, [
    { t: 30, kind: 'round-win', text: '--- a card was guessed correctly: the round is won ---', roundWon: true },
    { t: 50, kind: 'round-reveal', text: '--- the round ended with no winner; the cards were revealed ---', roundWon: false },
  ]);

  assert.deepEqual(pickerGameBeats(events({ t: 60, type: 'sound', name: 'win' })), [
    { t: 60, kind: 'round-win', text: '--- the round is won ---', roundWon: true },
  ]);
});

test('round formats get accurate result language and sparse old logs keep their former signal', () => {
  const number = pickerGameBeats(
    events(
      { t: 5, type: 'game', format: 'guess-number', phase: 'guessing' },
      { t: 9, type: 'sound', name: 'sale' },
      { t: 9, type: 'game', format: 'guess-number', phase: 'finished', lastResult: { winner: 'cohost' } },
    ),
  );
  assert.deepEqual(number, [{ t: 9, kind: 'round-win', text: '--- the exact number was guessed: the round is won ---', roundWon: true }]);

  assert.deepEqual(pickerGameBeats(events({ t: 7, type: 'sound', name: 'sale' })), [
    { t: 7, kind: 'legacy-result', text: '--- a card was guessed correctly: the round is won ---', roundWon: true },
  ]);
});

test('producer captions remain a distinct voice in picker feedback', () => {
  const verdict = verdictFor(
    {
      title: 'Auction',
      names: { creator: 'Joel', cohost: 'Gremlin' },
      captions: [
        { text: 'Next up: steak.', speaker: 'producer' },
        { text: 'Five.', speaker: 'creator' },
        { text: 'Six.', speaker: 'cohost' },
      ],
    },
    true,
  );
  assert.deepEqual(verdict.script, ['PRODUCER: Next up: steak.', 'JOEL: Five.', 'GREMLIN: Six.']);
});
