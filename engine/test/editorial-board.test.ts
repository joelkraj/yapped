import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GameItem } from '@yapped/shared';
import { cutsFromSpeech, gameBoardsFor, type SessionEvent, withCohostLines } from '../src/render/autoedit.js';
import { boardSlotLayout } from '../src/render/speaker.js';
import type { Word } from '../src/render/words.js';

const names = { creator: 'Joel', cohost: 'Gremlin' };
const items: GameItem[] = [
  { id: 'chicken', name: 'Chicken', picture: 'taco/chicken.jpg' },
  { id: 'steak', name: 'Steak', picture: 'taco/steak.jpg' },
  { id: 'pizza', name: 'Pizza', picture: 'rank/pizza.jpg' },
];
const event = (entry: Omit<SessionEvent, 'type'>): SessionEvent => ({ type: 'game', ...entry });

test('auction board tracks the live bid, sale ledger, budgets, and final comparison', () => {
  const frames = gameBoardsFor(
    [
      event({ t: 1, format: 'blind-auction', phase: 'bidding', category: 'best taco', item: 'Chicken', itemNumber: 1, itemCount: 2, slots: 2, highBid: null, budgets: { creator: 20, cohost: 20 }, lineups: { creator: [], cohost: [] } }),
      event({ t: 3, format: 'blind-auction', phase: 'bidding', category: 'best taco', item: 'Chicken', itemNumber: 1, itemCount: 2, slots: 2, highBid: { by: 'creator', amount: 5 }, budgets: { creator: 20, cohost: 20 }, lineups: { creator: [], cohost: [] } }),
      event({ t: 5, format: 'blind-auction', phase: 'sold', category: 'best taco', item: 'Chicken', itemNumber: 1, itemCount: 2, slots: 2, highBid: null, budgets: { creator: 15, cohost: 20 }, lineups: { creator: [{ item: 'Chicken', price: 5 }], cohost: [] }, lastResult: { item: 'Chicken', winner: 'creator', price: 5 } }),
      event({ t: 9, format: 'blind-auction', phase: 'finished', category: 'best taco', itemNumber: 2, itemCount: 2, slots: 2, budgets: { creator: 15, cohost: 11 }, lineups: { creator: [{ item: 'Chicken', price: 5 }], cohost: [{ item: 'Steak', price: 9 }] } }),
    ],
    items,
    names,
    12,
  );

  assert.equal(frames[0]!.startSec, 0);
  assert.equal(frames[1]!.center?.meta, '$5 • JOEL');
  assert.equal(frames[2]!.sides.creator.stat, '$15 LEFT');
  assert.deepEqual(frames[2]!.sides.creator.slots[0], { label: 'Chicken', picture: 'taco/chicken.jpg', meta: '$5' });
  assert.equal(frames.at(-1)!.final, true);
  assert.match(frames.at(-1)!.footer ?? '', /WHICH BID THREW IT/);
  assert.equal(frames.at(-1)!.sides.cohost.slots[0]!.label, 'Steak');
});

test('historical auction boards keep stable slot coordinates as the lineups grow', () => {
  const frames = gameBoardsFor(
    [
      event({ t: 1, phase: 'bidding', item: 'Chicken', budgets: { creator: 20, cohost: 20 }, lineups: { creator: [], cohost: [] } }),
      event({ t: 5, phase: 'sold', item: 'Chicken', budgets: { creator: 15, cohost: 20 }, lineups: { creator: [{ item: 'Chicken', price: 5 }], cohost: [] } }),
      event({ t: 9, phase: 'finished', budgets: { creator: 6, cohost: 20 }, lineups: { creator: [{ item: 'Chicken', price: 5 }, { item: 'Steak', price: 9 }], cohost: [] } }),
    ],
    items,
    names,
    12,
  );

  assert.deepEqual(frames.map((frame) => frame.sides.creator.slots.length), [2, 2, 2]);
  assert.deepEqual(frames[0]!.sides.creator.slots.map((slot) => slot.label), ['OPEN', 'OPEN']);
});

test('ranking board preserves open slots and snaps an item into its numbered rank', () => {
  const frames = gameBoardsFor(
    [
      event({ t: 2, format: 'blind-ranking', phase: 'placing', topic: 'foods, best to worst', item: 'Pizza', itemNumber: 1, itemCount: 3, boards: { creator: [null, null, null], cohost: [null, null, null] } }),
      event({ t: 6, format: 'blind-ranking', phase: 'placed', topic: 'foods, best to worst', item: 'Pizza', itemNumber: 1, itemCount: 3, boards: { creator: [null, 'Pizza', null], cohost: ['Pizza', null, null] } }),
    ],
    items,
    names,
    10,
  );

  assert.equal(frames[0]!.sides.creator.slots[0]!.label, 'OPEN');
  assert.deepEqual(frames[1]!.sides.creator.slots[1], { label: 'Pizza', picture: 'rank/pizza.jpg', meta: '#2' });
  assert.equal(frames[1]!.sides.cohost.slots[0]!.meta, '#1');
});

test('timed reader audio is relabelled as producer instead of cohost', () => {
  const words: Word[] = [
    { text: 'Next', startSec: 2.05, endSec: 2.25, speaker: 'cohost' },
    { text: 'steak', startSec: 2.3, endSec: 2.7, speaker: 'cohost' },
    { text: 'Six', startSec: 4, endSec: 4.2, speaker: 'cohost' },
  ];
  const corrected = withCohostLines(words, [{ t: 2, type: 'reader', text: 'Next: steak.', ms: 800 }]);
  assert.deepEqual(corrected.map((word) => word.speaker), ['producer', 'producer', 'cohost']);
});

test('a producer reveal survives as speech even before either player answers', () => {
  const cuts = cutsFromSpeech([{ startSec: 1, endSec: 5 }], [{ startSec: 1.5, endSec: 2.4 }]);
  assert.deepEqual(cuts, [{ startSec: 1.42, endSec: 2.54 }]);
});

test('large boards use two stable rows instead of dropping ranks six through ten', () => {
  const first = boardSlotLayout('creator', 0, 10);
  const sixth = boardSlotLayout('creator', 5, 10);
  const tenth = boardSlotLayout('creator', 9, 10);
  assert.ok(sixth.y > first.y);
  assert.ok(tenth.x > sixth.x);
  assert.equal(first.size, sixth.size);
});
