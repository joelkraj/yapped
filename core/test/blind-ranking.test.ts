import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blindRanking, blocking, startGame, type Item, type RankingCommand, type RankingDeck, type Seat } from '../src/index.js';
import { TWO, fixture, ok, refused, repoDecks, seatsOf, start, testClock } from './helpers.js';

const deck = (count = 7, extra: Partial<RankingDeck> = {}): RankingDeck => ({
  id: 'test-ranking',
  title: 'Blind ranking: things',
  format: 'blind-ranking',
  topic: 'things, best to worst',
  slots: 5,
  items: Array.from({ length: count }, (_, i) => ({ id: `thing-${i + 1}`, name: `Thing ${i + 1}` })),
  ...extra,
});

const names = (board: (Item | null)[]) => board.map((item) => item?.name ?? null);

test('every blind ranking deck in the repository passes the portable checks', () => {
  const decks = repoDecks('blind-ranking');
  assert.ok(decks.length >= 5, 'the repository has blind ranking decks to check');
  for (const { file, deck } of decks) assert.deepEqual(blocking(blindRanking.checkDeck(deck)), [], file);
});

test('a deck that would break a game is refused before anyone plays it', () => {
  const codes = (d: unknown) => blocking(blindRanking.checkDeck(d)).map((issue) => issue.code);
  assert.deepEqual(codes(deck()), []);
  assert.ok(codes(deck(7, { items: [...deck().items.slice(0, 6), { id: 'thing-1', name: 'Another' }] })).includes('duplicate-id'));
  assert.ok(codes(deck(7, { must: ['thing-99'] })).includes('unknown-must'));
  assert.ok(codes(deck(7, { must: ['thing-1', 'thing-2', 'thing-3', 'thing-4', 'thing-5', 'thing-6'] })).includes('too-many-must'));
  assert.ok(codes(deck(7, { slots: 11 })).includes('slots'));
  assert.ok(codes(deck(7, { slots: 2.5 })).includes('slots'));
  assert.ok(codes(deck(4)).includes('too-few-items'));
  assert.ok(codes(deck(7, { topic: ' ' })).includes('topic'));
  assert.ok(codes(deck(7, { items: [...deck().items, { id: 'x' } as Item] })).includes('item'));
  assert.ok(codes(deck(7, { id: 'Bad Id' })).includes('id'));
  assert.ok(codes({ ...deck(), format: 'blind-auction' }).includes('format'));
  assert.ok(codes(null).includes('not-a-deck'));
  // Two items that read the same are worth a warning, not a stop.
  const twins = blindRanking.checkDeck(deck(7, { items: [...deck().items, { id: 'thing-dup', name: 'thing 1.' }] }));
  assert.deepEqual(blocking(twins), []);
  assert.ok(twins.some((issue) => issue.code === 'duplicate-name' && issue.itemIds?.includes('thing-dup')));
  // startGame keeps the issues for whoever has to fix the deck.
  const started = startGame(blindRanking, { deck: deck(4), seats: TWO, seed: 's' }, testClock().now);
  assert.equal(started.ok, false);
  if (!started.ok) {
    assert.equal(started.code, 'bad-deck');
    assert.ok(started.issues?.some((issue) => issue.code === 'too-few-items'));
  }
});

test('two to eight seats, one seat per participant', () => {
  const attempt = (seats: Seat[]) => startGame(blindRanking, { deck: deck(), seats, seed: 's' }, testClock().now);
  const code = (seats: Seat[]) => {
    const started = attempt(seats);
    return started.ok ? 'ok' : started.code;
  };
  assert.equal(code(seatsOf(1)), 'too-few-seats');
  assert.equal(code(seatsOf(2)), 'ok');
  assert.equal(code(seatsOf(8)), 'ok');
  assert.equal(code(seatsOf(9)), 'too-many-seats');
  assert.equal(code([{ id: 'a', participant: 'p' }, { id: 'b', participant: 'p' }]), 'bad-seats');
  assert.equal(code([{ id: 'a', participant: 'p' }, { id: 'a', participant: 'q' }]), 'bad-seats');
  assert.equal(code([{ id: 'a', participant: 'p' }, { id: '', participant: 'q' }]), 'bad-seats');
});

test('the studio\'s legal moves: one rank per item, open ranks only, whole numbers in range, nothing moves', () => {
  const { session } = start(blindRanking, { deck: deck(), seats: TWO, seed: 'legal' });
  const place = (by: string, rank: unknown) => ({ type: 'place', by, rank }) as RankingCommand;
  // Nothing has been named yet.
  assert.match(refused(session, place('joel', 1), 'not-placing'), /Nothing is waiting/);
  ok(session.command({ type: 'next' }));
  const first = session.view({ kind: 'public' }).current!;
  for (const bad of [0, 6, 2.5, '3', Number.NaN, undefined]) assert.match(refused(session, place('joel', bad), 'bad-rank'), /whole number from 1 to 5/);
  ok(session.command(place('joel', 3)));
  assert.match(refused(session, place('joel', 4), 'already-placed'), new RegExp(`${first.name} is already locked in at 3`));
  ok(session.command(place('gremlin', 3)));
  let view = session.view({ kind: 'public' });
  assert.equal(view.phase, 'placed');
  assert.deepEqual(view.placed, { creator: 3, cohost: 3 });
  // Both in: nothing is waiting to be ranked until the next one is named (the studio checks the phase first).
  refused(session, place('joel', 1), 'not-placing');
  ok(session.command({ type: 'next' }));
  const second = session.view({ kind: 'public' }).current!;
  assert.notEqual(second.id, first.id);
  assert.match(refused(session, place('joel', 3), 'rank-taken'), new RegExp(`Rank 3 already has ${first.name} in it. Open ranks: 1, 2, 4, 5.`));
  ok(session.command(place('joel', 1)));
  view = session.view({ kind: 'public' });
  assert.equal(view.phase, 'placing');
  assert.deepEqual(names(view.boards.creator!), [second.name, null, first.name, null, null]);
  assert.deepEqual(view.placed, { creator: 1, cohost: null });
});

test('undo takes a seat\'s rank for the item on the table back off its board, and nothing earlier', () => {
  const { session } = start(blindRanking, { deck: deck(), seats: TWO, seed: 'undo', hosts: ['joel'] });
  refused(session, { type: 'undo', by: 'joel' }, 'nothing-to-undo');
  ok(session.command({ type: 'next' }));
  refused(session, { type: 'undo', by: 'joel' }, 'not-placed');
  ok(session.command({ type: 'place', by: 'joel', rank: 2 }));
  ok(session.command({ type: 'place', by: 'gremlin', rank: 4 }));
  // Even with both in, the creator's misheard rank comes back off, and the item is waiting on them again.
  const [withdrawn] = ok(session.command({ type: 'undo', by: 'joel' }));
  assert.deepEqual({ type: withdrawn!.type, seat: (withdrawn as { seat: string }).seat }, { type: 'withdrawn', seat: 'creator' });
  let view = session.view({ kind: 'public' });
  assert.equal(view.phase, 'placing');
  assert.deepEqual(view.placed, { creator: null, cohost: 4 });
  assert.equal(view.boards.creator!.filter(Boolean).length, 0);
  ok(session.command({ type: 'place', by: 'joel', rank: 1 }));
  // A participant cannot take back someone else's rank; the host can (the cohost's rank that was never said).
  refused(session, { type: 'undo', by: 'gremlin', seat: 'creator' }, 'not-yours');
  ok(session.command({ type: 'undo', by: 'joel', seat: 'cohost' }));
  assert.deepEqual(session.view({ kind: 'public' }).placed, { creator: 1, cohost: null });
  ok(session.command({ type: 'place', by: 'gremlin', rank: 5 }));
  ok(session.command({ type: 'next' }));
  // The last item's ranks are locked for good once the next one is named.
  refused(session, { type: 'undo', by: 'joel' }, 'not-placed');
  view = session.view({ kind: 'public' });
  assert.equal(view.boards.creator![0]?.id, session.view({ kind: 'privileged' }).items[0]!.id);
});

test('next mid-item gives every seat still owed its lowest open rank, and names nothing new', () => {
  const { session } = start(blindRanking, { deck: deck(), seats: seatsOf(3), seed: 'settle' });
  ok(session.command({ type: 'next' }));
  ok(session.command({ type: 'place', by: 'person-2', rank: 5 }));
  const item = session.view({ kind: 'public' }).current!.id;
  const events = ok(session.command({ type: 'next' }));
  // Seat 2 took 5, so 5 is still the lowest open rank for the other two.
  assert.deepEqual(
    events.map((event) => event.type === 'placed' && { seat: event.seat, rank: event.rank, item: event.item, auto: event.auto }),
    [
      { seat: 'seat-1', rank: 5, item, auto: true },
      { seat: 'seat-3', rank: 5, item, auto: true },
    ],
  );
  const view = session.view({ kind: 'public' });
  assert.equal(view.phase, 'placed');
  assert.equal(view.itemNumber, 1, 'settling the item did not name the next one');
  ok(session.command({ type: 'next' }));
  assert.equal(session.view({ kind: 'public' }).itemNumber, 2);
});

test('only the table or a host moves the game on, and a participant only ever moves their own seat', () => {
  const { session } = start(blindRanking, { deck: deck(), seats: TWO, seed: 'who', hosts: ['producer'] });
  refused(session, { type: 'next', by: 'joel' }, 'not-host');
  refused(session, { type: 'next', by: 'stranger' }, 'not-seated');
  ok(session.command({ type: 'next', by: 'producer' }));
  refused(session, { type: 'place', by: 'stranger', rank: 1 }, 'not-seated');
  refused(session, { type: 'place', by: 'joel', seat: 'cohost', rank: 1 }, 'not-yours');
  // The table has to say whose rank it is putting in.
  refused(session, { type: 'place', rank: 1 }, 'no-seat');
  refused(session, { type: 'place', seat: 'nobody', rank: 1 }, 'no-such-seat');
  ok(session.command({ type: 'place', by: 'producer', seat: 'cohost', rank: 2 }));
  assert.deepEqual(session.view({ kind: 'public' }).placed, { creator: null, cohost: 2 });
  // A tap names its own seat or none.
  ok(session.command({ type: 'place', by: 'joel', seat: 'creator', rank: 1 }));
});

test('commands of the wrong shape are refused, not thrown on', () => {
  const { session } = start(blindRanking, { deck: deck(), seats: TWO, seed: 'shape' });
  ok(session.command({ type: 'next' }));
  for (const junk of [null, undefined, 3, 'place', [], {}, { type: 7 }]) {
    const outcome = session.command(junk as unknown as RankingCommand);
    assert.equal(outcome.ok, false);
    if (!outcome.ok) assert.equal(outcome.code, 'bad-command');
  }
  refused(session, { type: 'shout' } as unknown as RankingCommand, 'unknown-command');
  refused(session, { type: 'place', by: 42, rank: 1 } as unknown as RankingCommand, 'bad-command');
  refused(session, { type: 'place', by: 'joel' } as unknown as RankingCommand, 'bad-rank');
});

test('three and four seats each play a whole game, every board filled once with every item', () => {
  for (const count of [3, 4]) {
    const { session } = start(blindRanking, { deck: deck(8, { slots: 6 }), seats: seatsOf(count), seed: `seats-${count}` });
    const leads: string[] = [];
    while (session.view({ kind: 'public' }).phase !== 'finished') {
      ok(session.command({ type: 'next' }));
      const view = session.view({ kind: 'public' });
      if (view.phase !== 'placing') continue;
      leads.push(view.leads!);
      for (let i = 0; i < count; i++) {
        const seat = `seat-${i + 1}`;
        const open = session.view({ kind: 'seat', seat }).open;
        // Each takes a different open rank, so every board comes out different.
        ok(session.command({ type: 'place', by: `person-${i + 1}`, rank: open[(i + view.itemNumber) % open.length]! }));
      }
    }
    const end = session.view({ kind: 'privileged' });
    const dealt = end.items.map((item) => item.id).sort();
    for (const seat of seatsOf(count)) assert.deepEqual(end.boards[seat.id]!.map((item) => item!.id).sort(), dealt, `${count} seats: ${seat.id}`);
    // The first to commit goes round the table.
    assert.deepEqual(leads, Array.from({ length: 6 }, (_, i) => `seat-${(i % count) + 1}`));
  }
});

test('a must-have item is always dealt, late; a replayed order is dealt exactly as recorded', () => {
  for (let i = 0; i < 40; i++) {
    const { session } = start(blindRanking, { deck: deck(9, { must: ['thing-9'] }), seats: TWO, seed: `must-${i}` });
    const ids = session.view({ kind: 'privileged' }).items.map((item) => item.id);
    assert.equal(ids.length, 5);
    assert.ok(ids.indexOf('thing-9') >= 3, `seed must-${i}: thing-9 dealt at ${ids.indexOf('thing-9') + 1}`);
  }
  const order = ['thing-2', 'thing-7', 'thing-1', 'thing-5', 'thing-3'];
  const { session } = start(blindRanking, { deck: deck(9, { must: ['thing-9'] }), seats: TWO, seed: 'replayed', order: { source: 'replay', ids: order } });
  const provenance = session.view({ kind: 'privileged' }).order;
  assert.deepEqual(provenance, { source: 'replay', ids: order, seed: 'replayed' });
});

test('an order dealt by the host\'s own shuffle is played as given and recorded as a shuffle, not as the seed\'s', () => {
  const ids = ['thing-3', 'thing-9', 'thing-1', 'thing-6', 'thing-2'];
  const { session } = start(blindRanking, { deck: deck(9, { must: ['thing-9'] }), seats: TWO, seed: 'host', order: { source: 'shuffle', ids } });
  const order = session.view({ kind: 'privileged' }).order;
  // The host already worked its must-haves in: the order is not dealt again around them.
  assert.deepEqual(order, { source: 'shuffle', ids, seed: 'host' });
  const started = startGame(blindRanking, { deck: deck(9), seats: TWO, seed: 'host', order: { source: 'guessed' as never, ids } }, testClock().now);
  assert.equal(started.ok, false);
});

test('the recorded basketball ranking (2026-11-19) replays move for move, board for board', () => {
  type Snapshot = { t: number; phase: string; itemNumber: number; item?: string; placed: Record<'creator' | 'cohost', number | null>; sealed?: boolean; boards: Record<'creator' | 'cohost', (string | null)[]> };
  const { deck: recorded, game } = fixture<{ deck: RankingDeck; game: Snapshot[] }>('ranking-basketball-2026-11-19.json');
  const idOf = (name: string) => recorded.items.find((item) => item.name === name)!.id;
  const order = [...new Set(game.filter((snap) => snap.item).map((snap) => idOf(snap.item!)))];
  const clock = testClock(Date.UTC(2026, 10, 19, 3, 35, 0));
  const { session } = start(blindRanking, { deck: recorded, seats: TWO, seed: 'basketball', order: { source: 'replay', ids: order } }, clock);
  const participant = { creator: 'joel', cohost: 'gremlin' } as const;
  for (const [i, snap] of game.entries()) {
    const before = game[i - 1];
    clock.at(Date.UTC(2026, 10, 19, 3, 35, 0) + snap.t * 1000);
    if (before && snap.itemNumber !== before.itemNumber) ok(session.command({ type: 'next' }));
    // A rank that was sealed before this entry went in first; otherwise the creator's.
    const seats = (before?.sealed ? ['cohost', 'creator'] : ['creator', 'cohost']) as ('creator' | 'cohost')[];
    for (const seat of seats) {
      const rank = snap.placed[seat];
      if (rank !== null && session.view({ kind: 'public' }).placed[seat] === null) ok(session.command({ type: 'place', by: participant[seat], rank }));
    }
    const view = session.view({ kind: 'public' });
    assert.equal(view.phase, snap.phase, `t=${snap.t}`);
    assert.equal(view.itemNumber, snap.itemNumber, `t=${snap.t}`);
    assert.equal(view.current?.name, snap.item, `t=${snap.t}`);
    assert.deepEqual(view.placed, snap.placed, `t=${snap.t}`);
    assert.deepEqual({ creator: names(view.boards.creator!), cohost: names(view.boards.cohost!) }, snap.boards, `t=${snap.t}`);
  }
  ok(session.command({ type: 'next' }));
  assert.equal(session.view({ kind: 'public' }).phase, 'finished');
  refused(session, { type: 'next' }, 'finished');
});
