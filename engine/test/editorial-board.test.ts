import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GameItem } from '@yapped/shared';
import { cutsFromSpeech, gameBoardsFor, type SessionEvent, withCohostLines } from '../src/render/autoedit.js';
import { boardRow } from '../src/render/board.js';
import { buildAss } from '../src/render/speaker.js';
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

test('large boards keep ranks six through ten: one column when ten rows have room for 34 px names, else two stable columns of five', () => {
  const tall = { count: 10, pictures: true, footer: false, gutter: 50 };
  const rows = Array.from({ length: 10 }, (_, i) => boardRow('creator', i, tall));
  rows.forEach((row, i) => i > 0 && assert.ok(row.middleY > rows[i - 1]!.middleY));
  assert.ok(rows.every((row) => row.metaX === rows[0]!.metaX && row.rowH >= 36));
  // Rows squeezed under 36 px each: the sixth starts a second column.
  const geometry = { ...tall, rowsTop: 1200, rowsBottom: 1487 };
  const first = boardRow('creator', 0, geometry);
  const fifth = boardRow('creator', 4, geometry);
  const sixth = boardRow('creator', 5, geometry);
  const tenth = boardRow('creator', 9, geometry);
  assert.ok(fifth.middleY > first.middleY);
  assert.equal(sixth.middleY, first.middleY);
  assert.equal(tenth.middleY, fifth.middleY);
  assert.ok(sixth.metaX > first.metaX);
  assert.equal(first.picture!.size, sixth.picture!.size);
});

test('a sealed rank is a padlock on the cohost\'s side of the board until the creator\'s rank is in', () => {
  const boards = { creator: [null, null, null], cohost: [null, null, null] };
  const frames = gameBoardsFor(
    [
      event({ t: 1, format: 'blind-ranking', phase: 'placing', topic: 'pizzas', item: 'Pizza', itemNumber: 1, itemCount: 3, sealed: true, boards }),
      event({ t: 4, format: 'blind-ranking', phase: 'placed', topic: 'pizzas', item: 'Pizza', itemNumber: 1, itemCount: 3, boards: { creator: ['Pizza', null, null], cohost: [null, 'Pizza', null] } }),
    ],
    items,
    names,
    8,
  );
  assert.equal(frames.length, 2);
  assert.equal(frames[0]!.sealed, 'cohost');
  assert.equal(frames[0]!.sides.cohost.stat, 'RANK SEALED');
  assert.equal(frames[0]!.sides.creator.stat, '0 / 3 LOCKED');
  assert.ok(frames[0]!.sides.cohost.slots.every((slot) => slot.label === 'OPEN')); // where it is, nobody is shown
  // Theirs is in: the lock is gone and its rank is on its board.
  assert.equal(frames[1]!.sealed, undefined);
  assert.equal(frames[1]!.sides.cohost.stat, '1 / 3 LOCKED');
  assert.equal(frames[1]!.sides.cohost.slots[1]!.label, 'Pizza');

  // In the video it is a shape drawn beside "RANK SEALED", for as long as the seal lasts and no longer.
  const ass = buildAss({ id: 't', title: 't', layout: 'speaker', cuts: [{ startSec: 0, endSec: 8 }], captions: [], boards: frames } as never, []);
  const locks = ass.split('\n').filter((line) => line.includes('\\p1}m 12 44'));
  assert.equal(locks.length, 1);
  assert.match(locks[0]!, /^Dialogue: \d+,0:00:00\.00,0:00:04\.00,Stamp/);
  assert.match(ass, /RANK SEALED/);
});
