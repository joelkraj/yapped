import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auction, blocking, startGame, type AuctionCommand, type AuctionDeck, type Item } from '../src/index.js';
import { TWO, fixture, ok, refused, repoDecks, seatsOf, start, testClock } from './helpers.js';

const ITEMS: Item[] = ['A generator', 'Canned food', 'A crossbow', 'A radio', 'Bottled water', 'A medkit', 'A dog', 'Duct tape'].map((name) => ({ id: name.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, ''), name }));
const ORDER = ITEMS.map((item) => item.id);

const deck = (extra: Partial<AuctionDeck> = {}): AuctionDeck => ({ id: 'test-bunker', title: 'Build a bunker', format: 'blind-auction', goal: 'surviving a zombie outbreak', budget: 20, slots: 3, items: ITEMS, ...extra });
/** An auction dealt in a known order, so a test knows what comes up when. */
const game = (extra: Partial<AuctionDeck> = {}, setup: { bidding?: 'open' | 'sealed'; seats?: typeof TWO; hosts?: string[] } = {}) =>
  start(auction, { deck: deck(extra), seats: setup.seats ?? TWO, seed: 'auction', hosts: setup.hosts, order: { source: 'curated', ids: ORDER }, options: { bidding: setup.bidding } });
const bid = (by: string, amount: unknown) => ({ type: 'bid', by, amount }) as AuctionCommand;

test('every auction deck in the repository passes the portable checks', () => {
  const decks = repoDecks('blind-auction');
  assert.ok(decks.length >= 4, 'the repository has auction decks to check');
  for (const { file, deck } of decks) assert.deepEqual(blocking(auction.checkDeck(deck)), [], file);
});

test('an auction deck that would break a game is refused before anyone plays it', () => {
  const codes = (d: unknown) => blocking(auction.checkDeck(d)).map((issue) => issue.code);
  assert.deepEqual(codes(deck()), []);
  assert.ok(codes(deck({ goal: '' })).includes('goal'));
  assert.ok(codes(deck({ budget: 0 })).includes('money'));
  assert.ok(codes(deck({ slots: 1.5 })).includes('money'));
  assert.ok(codes(deck({ style: 'auction' as 'draft' })).includes('style'));
  assert.ok(codes(deck({ itemsPerGame: 0 })).includes('items-per-game'));
  assert.ok(codes(deck({ slots: 9 })).includes('too-few-items'));
  assert.ok(codes(deck({ itemsPerGame: 4, must: ['a-generator', 'a-radio', 'a-dog', 'a-medkit', 'duct-tape'] })).includes('too-many-must'));
  assert.ok(codes(deck({ must: ['a-tank'] })).includes('unknown-must'));
});

test('open bidding: every bid beats the last, within the money left, and one high bid at a time', () => {
  const { session } = game();
  assert.match(refused(session, bid('joel', 3), 'not-bidding'), /not open/);
  ok(session.command({ type: 'next' }));
  assert.equal(session.view({ kind: 'public' }).current?.name, 'A generator');
  for (const bad of [0, -1, 2.5, '3', Number.NaN]) refused(session, bid('joel', bad), 'bad-amount');
  ok(session.command(bid('joel', 3)));
  assert.match(refused(session, bid('gremlin', 3), 'too-low'), /beat the high bid of \$3/);
  assert.match(refused(session, bid('joel', 5), 'already-high'), /already hold the high bid at \$3/);
  assert.match(refused(session, bid('gremlin', 21), 'over-budget'), /more than the \$20 left/);
  ok(session.command(bid('gremlin', 4)));
  const view = session.view({ kind: 'public' });
  assert.deepEqual(view.highBid, { seat: 'cohost', amount: 4 });
  assert.equal(view.closing?.seat, 'cohost');
  // Money only goes when the lot is won.
  assert.equal(view.players.cohost!.budget, 20);
});

test('a lot sells at once when everyone else lets it go, or when nobody left in it could pay more', () => {
  const { session } = game();
  ok(session.command({ type: 'next' }));
  ok(session.command(bid('joel', 4)));
  assert.match(refused(session, { type: 'pass', by: 'joel' }, 'holds-high'), /nothing to give up/);
  const [, sale] = ok(session.command({ type: 'pass', by: 'gremlin' }));
  assert.deepEqual(sale && { type: sale.type, seat: (sale as { seat: string }).seat, price: (sale as { price: number }).price }, { type: 'awarded', seat: 'creator', price: 4 });
  let view = session.view({ kind: 'public' });
  assert.equal(view.phase, 'sold');
  assert.equal(view.players.creator!.budget, 16);
  assert.deepEqual(view.players.creator!.lineup.map((entry) => [entry.item.name, entry.price]), [['A generator', 4]]);
  // $17 is more than the creator has left: there is nobody to wait for.
  ok(session.command({ type: 'next' }));
  const events = ok(session.command(bid('gremlin', 17)));
  assert.deepEqual(events.map((event) => event.type), ['bid', 'awarded']);
  view = session.view({ kind: 'public' });
  assert.equal(view.lastResult?.seat, 'cohost');
  assert.equal(view.players.cohost!.budget, 3);
});

test('the clock closes a lot, and a hold for a bid still being checked is bounded by the grace', () => {
  const { session, clock } = game({}, { hosts: ['producer'] });
  const t0 = clock.now();
  ok(session.command({ type: 'next' }));
  clock.at(t0 + 2000);
  ok(session.command(bid('gremlin', 2)));
  // The bid stands for 5 s.
  clock.at(t0 + 6999);
  assert.match(refused(session, { type: 'close', by: 'joel' }, 'too-early'), /open for 1 s more/);
  // The creator said something near the close that may be a bid: the table holds the close while it is written down and checked.
  clock.at(t0 + 6800);
  refused(session, { type: 'hold', by: 'joel', ms: 3000 }, 'not-host');
  refused(session, { type: 'hold', ms: 0 }, 'bad-hold');
  ok(session.command({ type: 'hold', by: 'producer', ms: 3000 }));
  assert.deepEqual(session.view({ kind: 'public' }).closing, { seat: 'cohost', until: t0 + 9800, held: true });
  // Past the bid's own 5 s, the quiet bid lands while the close is held, and counts.
  clock.at(t0 + 8100);
  ok(session.command(bid('joel', 3)));
  assert.equal(session.view({ kind: 'public' }).closing?.until, t0 + 13_100, 'the new bid has a window of its own');
  // Holds never add up past the grace: at most 6 s past the time it was due.
  clock.at(t0 + 12_000);
  ok(session.command({ type: 'hold', ms: 60_000 }));
  assert.equal(session.view({ kind: 'public' }).closesAt, t0 + 19_100);
  clock.at(t0 + 15_000);
  assert.match(refused(session, { type: 'hold', ms: 10_000 }, 'grace-spent'), /as long as it may be/);
  clock.at(t0 + 19_099);
  refused(session, { type: 'close' }, 'too-early');
  clock.at(t0 + 19_100);
  // Anyone may ask; the clock decides.
  ok(session.command({ type: 'close', by: 'gremlin' }));
  assert.deepEqual(session.view({ kind: 'public' }).lastResult && { seat: session.view({ kind: 'public' }).lastResult!.seat, price: session.view({ kind: 'public' }).lastResult!.price }, { seat: 'creator', price: 3 });
  // A lot nobody bids on is set aside after 14 s, and handed out at the end.
  ok(session.command({ type: 'next' }));
  const opened = clock.now();
  clock.at(opened + 13_999);
  refused(session, { type: 'close' }, 'too-early');
  clock.at(opened + 14_000);
  assert.deepEqual(ok(session.command({ type: 'close' })).map((event) => event.type), ['unsold']);
  assert.deepEqual(session.view({ kind: 'public' }).unsold.map((item) => item.name), ['Canned food']);
});

test('undo takes back the last bid only: a seat its own, the table anyone\'s', () => {
  const { session, clock } = game();
  ok(session.command({ type: 'next' }));
  refused(session, { type: 'undo', by: 'joel' }, 'nothing-to-undo');
  ok(session.command(bid('joel', 2)));
  ok(session.command(bid('gremlin', 3)));
  assert.match(refused(session, { type: 'undo', by: 'joel' }, 'not-your-bid'), /not yours/);
  clock.wait(1000);
  ok(session.command({ type: 'undo', by: 'gremlin' }));
  let view = session.view({ kind: 'public' });
  assert.deepEqual(view.highBid, { seat: 'creator', amount: 2 });
  assert.equal(view.closing?.until, clock.now() + 5000, 'the bid that stands again gets a fresh window');
  // The table puts a misheard bid right whoever made it (the studio's Undo button).
  ok(session.command({ type: 'undo' }));
  view = session.view({ kind: 'public' });
  assert.equal(view.highBid, null);
  assert.equal(view.closing, null);
});

test('only the host moves on; mid-lot that closes the bidding, and nothing is ever skipped', () => {
  const { session } = game({}, { hosts: ['joel'] });
  ok(session.command({ type: 'next', by: 'joel' }));
  ok(session.command(bid('gremlin', 6)));
  refused(session, { type: 'next', by: 'gremlin' }, 'not-host');
  assert.deepEqual(ok(session.command({ type: 'next', by: 'joel' })).map((event) => event.type), ['awarded']);
  ok(session.command({ type: 'next', by: 'joel' }));
  assert.deepEqual(ok(session.command({ type: 'next', by: 'joel' })).map((event) => event.type), ['unsold']);
  assert.equal(session.view({ kind: 'public' }).lotNumber, 2);
});

test('three seats: a lot is sold only once everyone else is out of it, and a seat that let it go stays out', () => {
  const { session } = game({}, { seats: seatsOf(3) });
  ok(session.command({ type: 'next' }));
  ok(session.command(bid('person-1', 2)));
  ok(session.command({ type: 'pass', by: 'person-2' }));
  assert.equal(session.view({ kind: 'public' }).phase, 'bidding', 'person-3 is still in');
  refused(session, bid('person-2', 3), 'passed');
  assert.deepEqual(ok(session.command({ type: 'pass', by: 'person-3' })).map((event) => event.type), ['passed', 'awarded']);
  // Nobody bids and everyone lets it go: set aside at once.
  ok(session.command({ type: 'next' }));
  ok(session.command({ type: 'pass', by: 'person-1' }));
  ok(session.command({ type: 'pass', by: 'person-2' }));
  assert.deepEqual(ok(session.command({ type: 'pass', by: 'person-3' })).map((event) => event.type), ['passed', 'unsold']);
});

test('with the goal a secret an opening bid can be nothing, and only as the opening bid', () => {
  const plain = game();
  ok(plain.session.command({ type: 'next' }));
  refused(plain.session, bid('joel', 0), 'bad-amount');
  const secret = game({ secret: true });
  ok(secret.session.command({ type: 'next' }));
  assert.equal(secret.session.view({ kind: 'seat', seat: 'creator' }).minBid, 0);
  ok(secret.session.command(bid('joel', 0)));
  // As in the studio: over a standing bid, nothing is not a bid at all.
  refused(secret.session, bid('gremlin', 0), 'bad-amount');
  ok(secret.session.command({ type: 'pass', by: 'gremlin' }));
  assert.deepEqual(secret.session.view({ kind: 'public' }).players.creator!.lineup.map((entry) => [entry.item.name, entry.price]), [['A generator', 0]]);
});

test('sealed bidding: one hidden bid a seat, opened together, highest buys and the first of equal ones', () => {
  const { session, clock } = game({}, { bidding: 'sealed' });
  ok(session.command({ type: 'next' }));
  ok(session.command(bid('joel', 7)));
  assert.equal(session.view({ kind: 'seat', seat: 'creator' }).yourBid, 7);
  assert.equal(session.view({ kind: 'seat', seat: 'cohost' }).yourBid, null);
  assert.deepEqual(session.view({ kind: 'public' }).committed, ['creator']);
  assert.match(refused(session, bid('joel', 9), 'already-bid'), /Take it back to change it/);
  // Taken back and put in again.
  ok(session.command({ type: 'undo', by: 'joel' }));
  ok(session.command(bid('joel', 5)));
  clock.wait(100);
  const [, sale] = ok(session.command(bid('gremlin', 5)));
  assert.equal(sale?.type, 'awarded');
  const view = session.view({ kind: 'public' });
  assert.deepEqual(view.lastResult && { seat: view.lastResult.seat, price: view.lastResult.price, bids: view.lastResult.bids }, {
    seat: 'creator',
    price: 5,
    bids: [
      { seat: 'creator', amount: 5 },
      { seat: 'cohost', amount: 5 },
    ],
  });
  // A seat that puts nothing in by the close counts as out; an all-pass lot is set aside.
  ok(session.command({ type: 'next' }));
  const opened = clock.now();
  ok(session.command(bid('gremlin', 2)));
  clock.at(opened + 19_999);
  refused(session, { type: 'close' }, 'too-early');
  clock.at(opened + 20_000);
  ok(session.command({ type: 'close' }));
  assert.deepEqual(session.view({ kind: 'public' }).lastResult?.bids, [
    { seat: 'creator', amount: null },
    { seat: 'cohost', amount: 2 },
  ]);
  ok(session.command({ type: 'next' }));
  ok(session.command({ type: 'pass', by: 'joel' }));
  assert.equal(session.view({ kind: 'seat', seat: 'creator' }).yourBid, 'pass');
  assert.deepEqual(ok(session.command({ type: 'pass', by: 'gremlin' })).map((event) => event.type), ['passed', 'unsold']);
});

test('a draft: a full board cannot bid, a seat out of money has no bid, and one at the mercy of the other gets what it is given', () => {
  // Three seats, so there is still an auction with one of them full.
  const three = game({ style: 'draft', slots: 1, budget: 5 }, { seats: seatsOf(3) });
  ok(three.session.command({ type: 'next' }));
  ok(three.session.command(bid('person-1', 2)));
  ok(three.session.command({ type: 'pass', by: 'person-2' }));
  ok(three.session.command({ type: 'pass', by: 'person-3' }));
  ok(three.session.command({ type: 'next' }));
  assert.match(refused(three.session, bid('person-1', 1), 'board-full'), /all 1 slots are full/);
  const lineup = game({ budget: 5 }, { seats: seatsOf(3) });
  ok(lineup.session.command({ type: 'next' }));
  // All in, and nobody else has more than $5: sold at once.
  assert.deepEqual(ok(lineup.session.command(bid('person-1', 5))).map((event) => event.type), ['bid', 'awarded']);
  ok(lineup.session.command({ type: 'next' }));
  assert.match(refused(lineup.session, bid('person-1', 1), 'no-money'), /no money left/);

  // Two seats, two slots, $5 each.
  const { session } = game({ style: 'draft', slots: 2, budget: 5 }, { hosts: ['joel'] });
  ok(session.command({ type: 'next' }));
  // All in: the cohost cannot beat $5 with $5, so it sells at once.
  assert.deepEqual(ok(session.command(bid('joel', 5))).map((event) => event.type), ['bid', 'awarded']);
  // The creator is broke with a slot open: the cohost decides what happens to the next one.
  const [offered] = ok(session.command({ type: 'next' }));
  assert.deepEqual(offered && { type: offered.type, chooser: (offered as { chooser: string }).chooser }, { type: 'offered', chooser: 'cohost' });
  assert.equal(session.view({ kind: 'public' }).current?.name, 'Canned food');
  refused(session, bid('gremlin', 1), 'not-bidding');
  refused(session, { type: 'keep', by: 'joel', seat: 'creator' }, 'not-chooser');
  ok(session.command({ type: 'give', by: 'gremlin' }));
  let view = session.view({ kind: 'public' });
  assert.deepEqual(view.players.creator!.lineup.map((entry) => [entry.item.name, entry.price]), [['A generator', 5], ['Canned food', 0]]);
  // The creator's board is full: what is left goes to the cohost until its board is full, and the rest stays on the table, unseen.
  // One leftover a move, each named on the block as it goes.
  const end = [session.command({ type: 'next' }), session.command({ type: 'next' }), session.command({ type: 'next' })].flatMap((outcome) => ok(outcome));
  assert.deepEqual(end.map((event) => event.type), ['awarded', 'awarded', 'finished']);
  view = session.view({ kind: 'public' });
  assert.equal(view.phase, 'finished');
  assert.deepEqual(view.players.cohost!.lineup.map((entry) => [entry.item.name, entry.price]), [['A crossbow', 0], ['A radio', 0]]);
  const seen = JSON.stringify(view);
  for (const name of ['Bottled water', 'A medkit', 'A dog', 'Duct tape']) assert.ok(!seen.includes(name), `${name} was never put up and stays unseen`);
});

test('the recorded $20 mystery draft (2026-11-27) replays bid for bid and ends with the same lineups', () => {
  type Snapshot = {
    t: number;
    phase: string;
    itemNumber: number;
    item?: string;
    highBid: { by: 'creator' | 'cohost'; amount: number } | null;
    category: string;
    ending?: string;
    handOut?: boolean;
    budgets: Record<'creator' | 'cohost', number>;
    lineups: Record<'creator' | 'cohost', { item: string; price: number }[]>;
    lastResult: { item: string; winner: 'creator' | 'cohost'; price: number } | null;
  };
  const { deck: recorded, game: snaps } = fixture<{ deck: AuctionDeck; game: Snapshot[] }>('mystery-draft-2026-11-27.json');
  const idOf = (name: string) => recorded.items.find((item) => item.name === name)!.id;
  const order = [...new Set(snaps.filter((snap) => snap.item).map((snap) => idOf(snap.item!)))];
  const base = Date.UTC(2026, 10, 27, 19, 46, 20);
  const clock = testClock(base);
  const { session } = start(auction, { deck: recorded, seats: TWO, seed: 'mystery', hosts: ['joel'], order: { source: 'replay', ids: order } }, clock);
  const who = { creator: 'joel', cohost: 'gremlin' } as const;
  const other = { creator: 'cohost', cohost: 'creator' } as const;
  let lastBidAt = 0;
  for (const snap of snaps) {
    clock.at(base + snap.t * 1000);
    let view = session.view({ kind: 'public' });
    if (snap.phase === 'bidding' && snap.itemNumber !== view.lotNumber) {
      ok(session.command({ type: 'next' }));
      assert.equal(session.view({ kind: 'public' }).current?.name, snap.item, `t=${snap.t}`);
    }
    view = session.view({ kind: 'public' });
    if (snap.highBid && view.phase === 'bidding' && (view.highBid?.seat !== snap.highBid.by || view.highBid.amount !== snap.highBid.amount)) {
      ok(session.command(bid(who[snap.highBid.by], snap.highBid.amount)));
      lastBidAt = snap.t;
    }
    // The leftovers are handed out: in the studio one at a time by the reader, here in one move of the table's.
    // The leftovers are handed out one a move, as the studio's reader names them; the end is one more.
    if ((snap.handOut || snap.phase === 'finished') && session.view({ kind: 'public' }).phase === 'sold') {
      const shown = snap.lineups.creator.length + snap.lineups.cohost.length;
      const owned = () => Object.values(session.view({ kind: 'public' }).players).reduce((sum, player) => sum + player.lineup.length, 0);
      while (owned() < shown) ok(session.command({ type: 'next' }));
      if (snap.phase === 'finished') ok(session.command({ type: 'next' }));
    }
    if (snap.phase === 'sold' && snap.item && snap.lastResult?.item === snap.item) {
      // Sold: either the bid stood its 5 s, or the other one gave it up. (Where nobody could pay more, it has already gone.)
      if (session.view({ kind: 'public' }).phase === 'bidding') {
        if (snap.t - lastBidAt >= 5) ok(session.command({ type: 'close' }));
        else ok(session.command({ type: 'pass', by: who[other[snap.lastResult.winner]] }));
      }
      const result = session.view({ kind: 'public' }).lastResult!;
      assert.deepEqual({ item: result.item.name, winner: result.seat, price: result.price }, snap.lastResult, `t=${snap.t}`);
    }
    if (snap.phase === 'sold' || snap.phase === 'finished') {
      view = session.view({ kind: 'public' });
      assert.deepEqual({ creator: view.players.creator!.budget, cohost: view.players.cohost!.budget }, snap.budgets, `t=${snap.t}`);
      assert.deepEqual(
        { creator: view.players.creator!.lineup.map((entry) => ({ item: entry.item.name, price: entry.price })), cohost: view.players.cohost!.lineup.map((entry) => ({ item: entry.item.name, price: entry.price })) },
        snap.lineups,
        `t=${snap.t}`,
      );
    }
  }
  const end = session.view({ kind: 'public' });
  assert.equal(end.phase, 'finished');
  // The goal was kept from the table until the end, and is shown now.
  assert.equal(end.goal, snaps.at(-1)!.category);
});

test('startGame refuses a game with no seed, seats outside the limits, or an order of unknown origin', () => {
  assert.equal(startGame(auction, { deck: deck(), seats: TWO, seed: '' }, testClock().now).ok, false);
  const single = startGame(auction, { deck: deck(), seats: seatsOf(1), seed: 'x' }, testClock().now);
  assert.equal(single.ok ? 'ok' : single.code, 'too-few-seats');
  const made = startGame(auction, { deck: deck(), seats: TWO, seed: 'x', order: { source: 'seeded' as 'curated', ids: ORDER } }, testClock().now);
  assert.equal(made.ok ? 'ok' : made.code, 'bad-setup', 'an order that came from neither a producer nor a recording is not written up as one');
});
