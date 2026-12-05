import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  auction,
  blindRanking,
  createRng,
  EventLogError,
  fromJsonl,
  replay,
  resumeGame,
  startGame,
  toJsonl,
  type AuctionCommand,
  type AuctionDeck,
  type RankingDeck,
} from '../src/index.js';
import { playAuction, playRanking, SAMPLE_AUCTION, SAMPLE_RANKING } from '../harness/two-humans.js';
import { TWO, fixture, ok, start, testClock } from './helpers.js';

test('a seed always gives the same numbers: these are pinned, because recorded games are replayed from them', () => {
  const rng = createRng('yapped');
  assert.deepEqual([rng.next(), rng.next(), rng.next(), rng.int(100), rng.int(6)], [0.37661015056073666, 0.983932671835646, 0.8877540782559663, 29, 2]);
  const empty = createRng('');
  assert.deepEqual([empty.next(), empty.int(1000)], [0.18176812469027936, 318]);
});

test('the same seed deals the same game, and different seeds deal different games', () => {
  const { deck } = fixture<{ deck: RankingDeck }>('ranking-basketball-2026-11-19.json');
  const dealtWith = (seed: string) => {
    const started = startGame(blindRanking, { deck, seats: TWO, seed }, testClock().now);
    assert.ok(started.ok);
    return started.session.view({ kind: 'privileged' }).order;
  };
  assert.deepEqual(dealtWith('one'), dealtWith('one'));
  assert.deepEqual(dealtWith('one').source, 'seeded');
  const orders = new Set(Array.from({ length: 24 }, (_, i) => dealtWith(`seed-${i}`).ids.join(',')));
  assert.ok(orders.size >= 20, `24 seeds dealt only ${orders.size} different orders`);
});

test('every event is versioned, numbered from 0 and timed by the injected clock; a command\'s events land together', () => {
  for (const played of [playRanking(SAMPLE_RANKING, 'stamps'), playAuction(SAMPLE_AUCTION, 'stamps')]) {
    const events = played.session.events();
    events.forEach((event, i) => {
      assert.equal(event.v, 1);
      assert.equal(event.seq, i);
    });
    // The harness clock starts at a fixed instant and only moves forward: no event was timed by the machine's own clock.
    assert.ok(events.every((event, i) => i === 0 || event.at >= events[i - 1]!.at));
    assert.ok(events[0]!.at < Date.UTC(2027, 0, 1) && events[0]!.at >= Date.UTC(2026, 11, 4));
    assert.equal(played.session.revision(), events.length - 1);
  }
});

test('a log written out and read back rebuilds the same game, view for view', () => {
  const games = [
    { rules: blindRanking, played: playRanking(SAMPLE_RANKING, 'round-trip', { sealed: true }) },
    { rules: auction, played: playAuction(SAMPLE_AUCTION, 'round-trip', { bidding: 'sealed' }) },
  ] as const;
  for (const { rules, played } of games) {
    const text = toJsonl(played.session.events());
    assert.equal(text.split('\n').filter(Boolean).length, played.session.events().length);
    const read = fromJsonl(text);
    assert.deepEqual(read, played.session.events());
    const rebuilt = resumeGame(rules as typeof blindRanking, read as never, testClock().now);
    assert.deepEqual(replay(rules as typeof blindRanking, read as never), played.session.state());
    for (const viewer of [{ kind: 'public' }, { kind: 'privileged' }, { kind: 'seat', seat: 'seat-1' }, { kind: 'seat', seat: 'seat-2' }] as const) {
      assert.deepEqual(rebuilt.view(viewer), (played.session as typeof rebuilt).view(viewer), `${rules.format} ${viewer.kind}`);
    }
  }
});

/** A lineup auction that ends with two items to hand out between two seats level on items and money: who gets which is a coin. */
function tiedEnding(seed: string) {
  const deck: AuctionDeck = { id: 'coin', title: 'Coin', format: 'blind-auction', goal: 'a picnic', budget: 10, slots: 2, items: ['Bread', 'Cheese', 'Grapes', 'A blanket'].map((name) => ({ id: name.toLowerCase().replace(/\W+/g, '-'), name })) };
  const { session, clock } = start(auction, { deck, seats: TWO, seed, order: { source: 'curated', ids: ['bread', 'cheese', 'grapes', 'a-blanket'] } });
  const script: AuctionCommand[] = [
    { type: 'next' },
    { type: 'bid', by: 'joel', amount: 3 },
    { type: 'pass', by: 'gremlin' },
    { type: 'next' },
    { type: 'bid', by: 'gremlin', amount: 3 },
    { type: 'pass', by: 'joel' },
    { type: 'next' },
    { type: 'pass', by: 'joel' },
    { type: 'pass', by: 'gremlin' },
    { type: 'next' },
    { type: 'pass', by: 'joel' },
    { type: 'pass', by: 'gremlin' },
  ];
  for (const command of script) {
    clock.wait(1500);
    ok(session.command(command));
  }
  return { session, clock };
}

test('a game rebuilt from its log carries on exactly as the original would have, luck included', () => {
  const winners = new Set<string>();
  for (let i = 0; i < 12; i++) {
    const seed = `coin-${i}`;
    const original = tiedEnding(seed);
    const resumed = resumeGame(auction, fromJsonl(toJsonl(original.session.events())), original.clock.now);
    // The last moves hand out what is left, one a move, and the first of it goes by lot.
    const rest = (session: typeof resumed) => [1, 2, 3].flatMap(() => ok(session.command({ type: 'next' })));
    const a = rest(original.session);
    const b = rest(resumed);
    assert.deepEqual(b, a, seed);
    assert.deepEqual(a.map((event) => event.type), ['awarded', 'awarded', 'finished']);
    winners.add((a[0] as { seat: string }).seat);
    // And the whole game, played again from its seed with the same moves at the same times, is the same log.
    const again = tiedEnding(seed);
    rest(again.session);
    assert.equal(toJsonl(again.session.events()), toJsonl(original.session.events()), seed);
  }
  assert.deepEqual([...winners].sort(), ['cohost', 'creator'], 'the coin is a coin: across seeds it falls both ways');
});

test('a log this code cannot read is refused, never guessed at', () => {
  const events = playRanking(SAMPLE_RANKING, 'bad-logs').session.events();
  const lines = toJsonl(events).trim().split('\n');
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      assert.ok(err instanceof EventLogError, String(err));
      return err.code;
    }
    return 'read';
  };
  assert.equal(code(() => fromJsonl(lines.join('\n'))), 'read');
  assert.equal(code(() => fromJsonl([lines[0], JSON.stringify({ ...JSON.parse(lines[1]!), v: 2 })].join('\n'))), 'unsupported-version');
  assert.equal(code(() => fromJsonl([lines[0], lines[2]].join('\n'))), 'out-of-order');
  assert.equal(code(() => fromJsonl(`${lines[0]}\n{"v":1,`)), 'bad-line');
  assert.equal(code(() => replay(blindRanking, events.slice(1).map((event, seq) => ({ ...event, seq })))), 'not-a-game');
  assert.equal(code(() => replay(auction, events as never)), 'wrong-game');
  assert.equal(code(() => replay(blindRanking, [...events, { ...events[0]!, seq: events.length }])), 'not-a-game');
  assert.equal(code(() => replay(blindRanking, [])), 'not-a-game');
});
