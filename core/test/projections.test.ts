import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  auction,
  blindRanking,
  replay,
  type AuctionDeck,
  type AuctionPrivilegedView,
  type Item,
  type RankingDeck,
  type RankingPrivilegedView,
  type Seat,
  type Stamped,
} from '../src/index.js';
import { playAuction, playRanking, SAMPLE_AUCTION, SAMPLE_RANKING } from '../harness/two-humans.js';
import { TWO, fixture, ok, refused, start } from './helpers.js';

const BASKETBALL = fixture<{ deck: RankingDeck }>('ranking-basketball-2026-11-19.json').deck;
const MYSTERY = fixture<{ deck: AuctionDeck }>('mystery-draft-2026-11-27.json').deck;

/** Every string in a value, keys included. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((entry) => strings(entry, out));
  else if (value && typeof value === 'object')
    for (const [key, entry] of Object.entries(value)) {
      out.push(key);
      strings(entry, out);
    }
  return out;
}

const textsOf = (item: Item) => [item.id, item.name, item.blurb, item.picture, ...(item.aliases ?? []), ...(item.facts ?? [])].filter((text): text is string => !!text);

/** No view but the privileged one holds a word of what is still hidden: an item not yet named, or the goal while it is a secret. */
function assertNothingHidden(label: string, views: Record<string, unknown>, hidden: Item[], secretGoal: string | null) {
  const forbidden = new Set(hidden.flatMap(textsOf));
  for (const [who, view] of Object.entries(views)) {
    const leaked = strings(view).filter((text) => forbidden.has(text));
    assert.deepEqual(leaked, [], `${label}: the ${who} view holds ${leaked.join(', ')}`);
    const json = JSON.stringify(view);
    for (const item of hidden) for (const word of [item.id, item.name]) assert.ok(!json.includes(word), `${label}: the ${who} view mentions ${word}`);
    if (secretGoal) assert.ok(!json.includes(secretGoal), `${label}: the ${who} view gives away the secret goal`);
  }
}

/** Replays a played game one event at a time and checks every view at every step. */
function scanRanking(label: string, events: readonly Stamped<{ type: string }>[], seats: Seat[]) {
  for (let n = 1; n <= events.length; n++) {
    const state = replay(blindRanking, events.slice(0, n));
    const all: RankingPrivilegedView = blindRanking.privilegedView(state);
    const named = all.phase === 'intro' ? 0 : all.itemNumber;
    const views: Record<string, unknown> = { public: blindRanking.publicView(state) };
    for (const seat of seats) views[seat.id] = blindRanking.seatView(state, seat.id);
    assertNothingHidden(`${label} @${n - 1}`, views, all.items.slice(named), null);
  }
}

function scanAuction(label: string, events: readonly Stamped<{ type: string }>[], seats: Seat[]) {
  for (let n = 1; n <= events.length; n++) {
    const state = replay(auction, events.slice(0, n));
    const all: AuctionPrivilegedView = auction.privilegedView(state);
    const seen = new Set([all.current?.id, all.lastResult?.item.id, ...all.unsold.map((item) => item.id), ...Object.values(all.players).flatMap((player) => player.lineup.map((entry) => entry.item.id))]);
    const views: Record<string, unknown> = { public: auction.publicView(state) };
    for (const seat of seats) views[seat.id] = auction.seatView(state, seat.id);
    assertNothingHidden(`${label} @${n - 1}`, views, all.items.filter((item) => !seen.has(item.id)), all.secret && all.phase !== 'finished' ? all.goal : null);
  }
}

const PAIR: Seat[] = [
  { id: 'seat-1', participant: 'person-a' },
  { id: 'seat-2', participant: 'person-b' },
];

test('at every step of whole games, no public or seat view holds an item before it is named, or a secret goal before the end', () => {
  for (const seed of ['scan-1', 'scan-2', 'scan-3']) {
    for (const [name, deck] of [['sample', SAMPLE_RANKING], ['basketball', BASKETBALL]] as const) {
      for (const sealed of [false, true]) scanRanking(`ranking ${name} ${seed}${sealed ? ' sealed' : ''}`, playRanking(deck, seed, { sealed }).session.events(), PAIR);
    }
    for (const [name, deck] of [['sample', SAMPLE_AUCTION], ['mystery', MYSTERY]] as const) {
      for (const bidding of ['open', 'sealed'] as const) scanAuction(`auction ${name} ${seed} ${bidding}`, playAuction(deck, seed, { bidding }).session.events(), PAIR);
    }
  }
});

test('the privileged view does hold the whole deal and the goal, so the scans above are not looking at nothing', () => {
  const played = playAuction(MYSTERY, 'privileged');
  const first = replay(auction, played.session.events().slice(0, 1));
  const all = auction.privilegedView(first);
  assert.equal(all.items.length, MYSTERY.itemsPerGame);
  assert.equal(all.goal, MYSTERY.goal);
  assert.equal(auction.publicView(first).goal, '');
  assert.equal(auction.publicView(first).current, null);
  // The scan catches a leak when there is one: the privileged view handed out as if it were public fails it.
  assert.throws(() => assertNothingHidden('planted', { public: all }, all.items, all.goal), /holds|mentions|secret goal/);
  assert.throws(() => assertNothingHidden('planted', { public: { note: `next up: ${all.items[3]!.name}!` } }, all.items.slice(3), null), /mentions/);
});

/** Two games that differ only in something hidden: until it is meant to show, nobody else can tell them apart. */
test('a ranking item not yet named changes nothing anyone at the table can see', () => {
  const items = (fifth: Item): Item[] => [...BASKETBALL.items.slice(0, 4), fifth];
  const order = (fifth: string) => [...BASKETBALL.items.slice(0, 4).map((item) => item.id), fifth];
  const a = start(blindRanking, { deck: { ...BASKETBALL, items: items(BASKETBALL.items[4]!) }, seats: TWO, seed: 's', order: { source: 'curated', ids: order(BASKETBALL.items[4]!.id) } });
  const b = start(blindRanking, { deck: { ...BASKETBALL, items: items({ id: 'secret-pick', name: 'Wembanyama', blurb: 'A secret', aliases: ['Wemby'] }) }, seats: TWO, seed: 's', order: { source: 'curated', ids: order('secret-pick') } });
  const same = (label: string) => {
    for (const viewer of [{ kind: 'public' }, { kind: 'seat', seat: 'creator' }, { kind: 'seat', seat: 'cohost' }] as const) assert.deepEqual(b.session.view(viewer), a.session.view(viewer), `${label}: ${viewer.kind}`);
  };
  same('before the first');
  for (let item = 1; item <= 4; item++) {
    for (const session of [a.session, b.session]) {
      ok(session.command({ type: 'next' }));
      ok(session.command({ type: 'place', by: 'joel', rank: item }));
      ok(session.command({ type: 'place', by: 'gremlin', rank: 6 - item }));
    }
    same(`after item ${item}`);
  }
  ok(a.session.command({ type: 'next' }));
  ok(b.session.command({ type: 'next' }));
  assert.notDeepEqual(b.session.view({ kind: 'public' }), a.session.view({ kind: 'public' }), 'once it is named, it shows');
});

test('blind, a seat\'s rank for the item on the table is hidden from everyone else until every rank is in', () => {
  const play = (rank: number) => {
    const { session } = start(blindRanking, { deck: BASKETBALL, seats: TWO, seed: 'sealed', options: { sealed: true } });
    ok(session.command({ type: 'next' }));
    ok(session.command({ type: 'place', by: 'gremlin', rank }));
    return session;
  };
  const two = play(2);
  const four = play(4);
  assert.deepEqual(two.view({ kind: 'public' }), four.view({ kind: 'public' }));
  assert.deepEqual(two.view({ kind: 'seat', seat: 'creator' }), four.view({ kind: 'seat', seat: 'creator' }));
  assert.equal(two.view({ kind: 'seat', seat: 'creator' }).placed.cohost, 'sealed');
  assert.equal(two.view({ kind: 'seat', seat: 'cohost' }).placed.cohost, 2, 'a seat sees its own');
  assert.equal(two.view({ kind: 'seat', seat: 'cohost' }).boards.cohost![1]?.name, two.view({ kind: 'public' }).current?.name);
  // Every rank in: both open at once.
  ok(two.command({ type: 'place', by: 'joel', rank: 1 }));
  assert.deepEqual(two.view({ kind: 'public' }).placed, { creator: 1, cohost: 2 });
  // And once they are open, a seat cannot take its own back having seen the others'.
  const reason = two.command({ type: 'undo', by: 'joel' });
  assert.equal(reason.ok ? 'taken' : reason.code, 'seal-open');
});

test('blind, a host who also has a seat cannot take their own rank back once every rank is showing', () => {
  const { session } = start(blindRanking, { deck: BASKETBALL, seats: TWO, hosts: ['joel'], seed: 'sealed-host', options: { sealed: true } });
  ok(session.command({ type: 'next' }));
  ok(session.command({ type: 'place', by: 'gremlin', rank: 2 }));
  ok(session.command({ type: 'place', by: 'joel', rank: 1 }));
  refused(session, { type: 'undo', by: 'joel' }, 'seal-open');
  refused(session, { type: 'undo', by: 'joel', seat: 'creator' }, 'seal-open');
  // The host may still put the other seat's misheard rank right, and so may the table.
  ok(session.command({ type: 'undo', by: 'joel', seat: 'cohost' }));
});

test('a sealed bid\'s amount, and whether it was a bid or a pass, are hidden until the lot closes', () => {
  const play = (move: { amount: number } | 'pass') => {
    const { session } = start(auction, { deck: MYSTERY, seats: TWO, seed: 'sealed-bid', options: { bidding: 'sealed' } });
    ok(session.command({ type: 'next' }));
    ok(session.command(move === 'pass' ? { type: 'pass', by: 'joel' } : { type: 'bid', by: 'joel', amount: move.amount }));
    return session;
  };
  const games = [play({ amount: 3 }), play({ amount: 9 }), play('pass')];
  for (const viewer of [{ kind: 'public' }, { kind: 'seat', seat: 'cohost' }] as const) {
    assert.deepEqual(games[1]!.view(viewer), games[0]!.view(viewer), viewer.kind);
    assert.deepEqual(games[2]!.view(viewer), games[0]!.view(viewer), viewer.kind);
  }
  assert.equal(games[0]!.view({ kind: 'seat', seat: 'creator' }).yourBid, 3);
  assert.deepEqual(games[0]!.view({ kind: 'privileged' }).bids.map((bid) => bid.amount), [3]);
});

test('a secret goal changes nothing anyone at the table can see until the end, and then it shows', () => {
  const play = (goal: string) => playAuction({ ...MYSTERY, goal }, 'goal');
  const a = play("things to bring to meet your partner's parents");
  const b = play('things to take on a first date');
  const events = [a.session.events(), b.session.events()] as const;
  assert.equal(events[0].length, events[1].length);
  for (let n = 1; n < events[0].length; n++) {
    const [x, y] = [replay(auction, events[0].slice(0, n)), replay(auction, events[1].slice(0, n))];
    if (x.phase === 'finished') break;
    assert.deepEqual(auction.publicView(y), auction.publicView(x), `@${n - 1}`);
    for (const seat of PAIR) assert.deepEqual(auction.seatView(y, seat.id), auction.seatView(x, seat.id), `@${n - 1} ${seat.id}`);
  }
  assert.equal(a.session.view({ kind: 'public' }).goal, "things to bring to meet your partner's parents");
});

test('a view is a copy: changing it changes nothing in the game', () => {
  const { session } = start(blindRanking, { deck: BASKETBALL, seats: TWO, seed: 'copy' });
  ok(session.command({ type: 'next' }));
  ok(session.command({ type: 'place', by: 'joel', rank: 1 }));
  const view = session.view({ kind: 'privileged' });
  view.boards.creator![0]!.name = 'Changed';
  view.items.pop();
  view.current!.aliases?.push('changed');
  const again = session.view({ kind: 'privileged' });
  assert.notEqual(again.boards.creator![0]!.name, 'Changed');
  assert.equal(again.items.length, 5);
  assert.ok(!again.current!.aliases?.includes('changed'));
});
