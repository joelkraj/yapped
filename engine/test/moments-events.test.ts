import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionEvent } from '../src/render/autoedit.js';
import { passesEditorialGate, pickerGameBeats, verdictFor } from '../src/render/moments.js';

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
      { t: 50, type: 'sound', name: 'reveal' },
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

test('the publishing gate rejects weak, vetoed, and unbalanced cuts', () => {
  const strong = { hook: 8, payoff: 8, clarity: 8, conflict: 5, note: '' };
  assert.equal(passesEditorialGate(strong, true), true);
  assert.equal(passesEditorialGate(strong, undefined), false, 'approval must be explicit');
  assert.equal(passesEditorialGate(strong, false), false, 'an explicit reviewer veto is final');
  assert.equal(passesEditorialGate({ ...strong, hook: 11 }, true), false, 'scores outside the rubric are invalid');

  assert.equal(passesEditorialGate({ hook: 6, payoff: 6, clarity: 6, conflict: 6, note: '' }, true), false, 'a low average cannot be posted');
  assert.equal(passesEditorialGate({ hook: 5, payoff: 9, clarity: 9, conflict: 9, note: '' }, true), false, 'a weak hook cannot hide behind other scores');
  assert.equal(passesEditorialGate({ hook: 9, payoff: 5, clarity: 9, conflict: 9, note: '' }, true), false, 'a weak payoff cannot hide behind other scores');
  assert.equal(passesEditorialGate({ hook: 9, payoff: 9, clarity: 5, conflict: 9, note: '' }, true), false, 'confusing cuts cannot hide behind other scores');
});

test('the editors are told what the cohost was reminded of, and a cut knows which memories it leans on', async () => {
  const { memoryNotes, memoriesIn } = await import('../src/render/moments.js');
  const events = [
    { t: 0, type: 'memory-opening', texts: ['You insisted Thanos can fly.'] },
    { t: 40, type: 'memory', text: 'Joel paid nine dollars for anchovies.' },
    { t: 90, type: 'sound', name: 'sale' },
  ] as never[];
  const notes = memoryNotes(events, 'GREMLIN');
  assert.equal(notes.length, 2);
  assert.match(notes[0]!.text, /came into this session remembering/);
  assert.match(notes[1]!.text, /EARLIER session, which the viewer has not seen: "Joel paid nine dollars for anchovies."/);
  const unit = (speaker: string, startSec: number) => ({ speaker, startSec, endSec: startSec + 2, text: 'x' }) as never;
  const units = [unit('creator', 38), unit('cohost', 44), unit('cohost', 120)];
  assert.deepEqual(memoriesIn(units, [0, 1], notes), ['Joel paid nine dollars for anchovies.']);
  // A line long after the reminder, or the creator's own line, is not counted as using it.
  assert.deepEqual(memoriesIn(units, [0, 2], notes), []);
});
