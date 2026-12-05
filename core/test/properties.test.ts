/**
 * Properties over many whole games played at random (test/random-play.ts): 2 to 8 seats of people or
 * bots, a host or none, open or sealed. What the friends app takes from this package has to hold in
 * every one of them, not only in the games the other tests script:
 *
 * - seats: every format plays to its end with any number of seats in its limits, with seat and
 *   participant ids that say nothing about who sits there, and the rules keep their invariants;
 * - determinism: the same setup and the same commands at the same times give the same log, byte for
 *   byte; a log rebuilds the same state; a game picked up from its log part way goes on exactly as the
 *   original did, its luck included;
 * - private and public: no public view and no other seat's view holds an item not yet put up, a secret
 *   goal, another seat's sealed bid or sealed rank. Checked two ways at every step: by changing the hidden
 *   thing in the authority's state and finding those views unchanged, and by finding no word of a hidden
 *   item in them.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  auction,
  blindRanking,
  fromJsonl,
  replay,
  resumeGame,
  startGame,
  toJsonl,
  type AuctionState,
  type AuctionTypes,
  type Item,
  type RankingState,
  type RankingTypes,
  type Session,
} from '../src/index.js';
import { playAgain, playRandom, randomAuctionDeck, randomRankingDeck, randomSeats, type Format, type RandomGame } from './random-play.js';
import { createRng } from '../src/index.js';

const GAMES = 70;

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

/** The same items with every word of them changed: what another deal of the same deck could have hidden there. */
function disguise(state: { items: Item[]; order: { ids: string[] } }, hidden: readonly string[]) {
  const swap = new Map(hidden.map((id, i) => [id, `other-${i}`]));
  state.items = state.items.map((item) => (swap.has(item.id) ? { id: swap.get(item.id)!, name: `Something else ${swap.get(item.id)}`, blurb: 'Not what was dealt.', aliases: ['Another'] } : item));
  state.order = { ...state.order, ids: state.order.ids.map((id) => swap.get(id) ?? id) };
}

/** What may not change any view but the privileged one, and which seats may see the change. */
type Variant<S> = { what: string; state: S; except?: string };

function rankingVariants(state: RankingState): Variant<RankingState>[] {
  const out: Variant<RankingState>[] = [];
  const hidden = state.items.slice(state.index + 1).map((item) => item.id);
  if (hidden.length) {
    const other = structuredClone(state);
    disguise(other, hidden);
    out.push({ what: `items not yet named (${hidden.length})`, state: other });
  }
  if (state.sealed && state.phase === 'placing') {
    const item = state.items[state.index]!.id;
    for (const { id: seat } of state.seats) {
      const rank = state.placed[seat];
      if (rank === null || rank === undefined) continue;
      const open = state.boards[seat]!.flatMap((slot, i) => (slot ? [] : [i + 1]));
      if (!open.length) continue;
      const other = structuredClone(state);
      const board = other.boards[seat]!;
      board[rank - 1] = null;
      board[open[0]! - 1] = item;
      other.placed[seat] = open[0]!;
      out.push({ what: `${seat}'s sealed rank`, state: other, except: seat });
    }
  }
  return out;
}

function auctionVariants(state: AuctionState): Variant<AuctionState>[] {
  const out: Variant<AuctionState>[] = [];
  const seen = new Set([state.current, ...state.unsold, ...Object.values(state.players).flatMap((player) => player.lineup.map((slot) => slot.item))]);
  const hidden = state.items.filter((item, i) => i > state.index && !seen.has(item.id)).map((item) => item.id);
  if (hidden.length) {
    const other = structuredClone(state);
    disguise(other, hidden);
    out.push({ what: `items not yet put up (${hidden.length})`, state: other });
  }
  if (state.deck.secret && state.phase !== 'finished') {
    const other = structuredClone(state);
    other.deck = { ...other.deck, goal: 'a different secret altogether' };
    out.push({ what: 'the secret goal', state: other });
  }
  if (state.bidding === 'sealed' && state.lot) {
    for (const { id: seat } of state.seats) {
      const bid = state.lot.bids.find((entry) => entry.seat === seat);
      const passed = state.lot.passed.includes(seat);
      if (!bid && !passed) continue;
      const other = structuredClone(state);
      const lot = other.lot!;
      if (bid && bid.amount !== 1) lot.bids = lot.bids.map((entry) => (entry.seat === seat ? { ...entry, amount: 1 } : entry));
      else if (bid) {
        // A bid of $1 and a pass look the same from outside.
        lot.bids = lot.bids.filter((entry) => entry.seat !== seat);
        lot.passed = [...lot.passed, seat];
      } else {
        lot.passed = lot.passed.filter((entry) => entry !== seat);
        lot.bids = [...lot.bids, { seat, amount: 1, at: 0 }];
      }
      out.push({ what: `${seat}'s sealed ${bid ? 'bid' : 'pass'}`, state: other, except: seat });
    }
  }
  return out;
}

const checked = { states: 0, variants: 0, kinds: new Map<string, number>() };

/** At this point of a game: no view but the privileged one (and the seat's own) can tell a variant from the real state, or holds a word of a hidden item. */
type Views = { publicView(s: unknown): unknown; seatView(s: unknown, seat: string): unknown };

function checkPrivacy(format: Format, label: string, state: RankingState | AuctionState, rules: Views = (format === 'blind-ranking' ? blindRanking : auction) as unknown as Views) {
  const variants = format === 'blind-ranking' ? rankingVariants(state as RankingState) : auctionVariants(state as AuctionState);
  checked.states += 1;
  const views = (s: unknown, except?: string) => ({ public: rules.publicView(s), ...Object.fromEntries(state.seats.filter(({ id }) => id !== except).map(({ id }) => [id, rules.seatView(s, id)])) });
  for (const variant of variants) {
    checked.variants += 1;
    const kind = variant.what.replace(/^\S+'s /, "a seat's ").replace(/ \(\d+\)$/, '');
    checked.kinds.set(kind, (checked.kinds.get(kind) ?? 0) + 1);
    assert.deepEqual(views(variant.state, variant.except), views(state, variant.except), `${label}: ${variant.what} shows in a view that should not see it`);
  }
  // And no word of an item still hidden, in any view but the privileged one.
  const hiddenItems = format === 'blind-ranking' ? (state as RankingState).items.slice((state as RankingState).index + 1) : (() => {
    const s = state as AuctionState;
    const seen = new Set([s.current, ...s.unsold, ...Object.values(s.players).flatMap((player) => player.lineup.map((slot) => slot.item))]);
    return s.items.filter((item, i) => i > s.index && !seen.has(item.id));
  })();
  const forbidden = new Set(hiddenItems.flatMap(textsOf));
  for (const [who, view] of Object.entries(views(state))) {
    const leaked = strings(view).filter((text) => forbidden.has(text));
    assert.deepEqual(leaked, [], `${label}: the ${who} view holds ${leaked.join(', ')}`);
  }
}

/** The rules' own bookkeeping, which no sequence of commands may break. */
function checkInvariants(format: Format, label: string, state: RankingState | AuctionState) {
  if (format === 'blind-ranking') {
    const s = state as RankingState;
    for (const { id } of s.seats) {
      const placed = s.boards[id]!.filter((slot): slot is string => slot !== null);
      assert.equal(new Set(placed).size, placed.length, `${label}: an item twice on ${id}'s board`);
      assert.ok(placed.every((item) => s.items.findIndex((entry) => entry.id === item) <= s.index), `${label}: ${id}'s board holds an item not yet named`);
    }
    return;
  }
  const s = state as AuctionState;
  const owned = Object.values(s.players).flatMap((player) => player.lineup.map((slot) => slot.item));
  assert.equal(new Set(owned).size, owned.length, `${label}: an item on two boards`);
  for (const [seat, player] of Object.entries(s.players)) {
    assert.equal(player.budget + player.lineup.reduce((sum, slot) => sum + slot.price, 0), s.deck.budget, `${label}: ${seat}'s money does not add up`);
    assert.ok(player.budget >= 0, `${label}: ${seat} is in debt`);
    if (s.deck.style === 'draft') assert.ok(player.lineup.length <= s.deck.slots, `${label}: ${seat} is past the draft's slots`);
  }
}

function playMany(format: Format, each?: (label: string, state: RankingState | AuctionState) => void) {
  const games: RandomGame<RankingTypes | AuctionTypes>[] = [];
  for (let i = 0; i < GAMES; i++) {
    const seed = `${format}-${i}`;
    games.push(playRandom<RankingTypes | AuctionTypes>(format, seed, (session) => each?.(`${seed} @${session.revision()}`, session.state() as RankingState | AuctionState)));
  }
  return games;
}

for (const format of ['blind-ranking', 'blind-auction'] as const) {
  test(`${format}: random games with 2 to 8 seats of people or bots play to the end, keeping the rules' invariants, and every view keeps what is hidden`, (t) => {
    const before = { ...checked, kinds: new Map(checked.kinds) };
    const games = playMany(format, (label, state) => {
      checkInvariants(format, label, state);
      checkPrivacy(format, label, state);
    });
    const counts = new Set(games.map((game) => game.setup.seats.length));
    assert.deepEqual([...counts].sort(), [2, 3, 4, 5, 6, 7, 8], 'every seat count from 2 to 8 was played');
    const finished = games.filter((game) => (game.session.state() as { phase: string }).phase === 'finished').length;
    assert.ok(finished >= games.length * 0.9, `${finished} of ${games.length} games finished`);
    const modes = new Set(games.map((game) => JSON.stringify(game.setup.options)));
    assert.equal(modes.size, 2, 'both open and sealed play were covered');
    const kinds = [...checked.kinds].filter(([kind, n]) => n > (before.kinds.get(kind) ?? 0)).map(([kind]) => kind).sort();
    assert.deepEqual(kinds, format === 'blind-ranking' ? ["a seat's sealed rank", 'items not yet named'] : ["a seat's sealed bid", "a seat's sealed pass", 'items not yet put up', 'the secret goal']);
    assert.ok(checked.variants - before.variants > GAMES * 10, `only ${checked.variants - before.variants} hidden things were checked`);
    // Commands the rules refused were part of every game: the refusals were checked to change nothing.
    assert.ok(games.every((game) => game.sent.some((entry) => !entry.ok)));
    const sent = games.reduce((sum, game) => sum + game.sent.length, 0);
    const refused = games.reduce((sum, game) => sum + game.sent.filter((entry) => !entry.ok).length, 0);
    t.diagnostic(`${games.length} games, ${finished} finished, ${sent} commands (${refused} refused), ${checked.states - before.states} states and ${checked.variants - before.variants} hidden things checked`);
  });

  test(`${format}: the same setup and commands give the same log, a log rebuilds the same state, and a game picked up part way goes on exactly as before`, () => {
    for (const game of playMany(format)) {
      const log = toJsonl(game.session.events());
      assert.equal(toJsonl(playAgain(game).events()), log, game.setup.seed);
      const rules = (format === 'blind-ranking' ? blindRanking : auction) as typeof blindRanking;
      assert.deepEqual(replay(rules, fromJsonl(log) as never), game.session.state(), game.setup.seed);
      // Cut it off part way, write the log out and read it back, and send the rest of the commands to the rebuilt game.
      const cut = createRng(`cut:${game.setup.seed}`).int(game.sent.length + 1);
      let now = game.start;
      const first = startGame(rules, game.setup as never, () => now);
      assert.ok(first.ok);
      for (const { at, command } of game.sent.slice(0, cut)) {
        now = at;
        first.session.command(command as never);
      }
      const picked = resumeGame(rules, fromJsonl(toJsonl(first.session.events())), () => now) as unknown as Session<RankingTypes | AuctionTypes>;
      for (const { at, command } of game.sent.slice(cut)) {
        now = at;
        picked.command(command);
      }
      assert.equal(toJsonl(picked.events()), log, `${game.setup.seed} picked up after command ${cut}`);
    }
  });
}

test('the seed alone deals: the same seed the same order for any seats, different seeds different orders', () => {
  const rng = createRng('deals');
  for (let i = 0; i < 20; i++) {
    const seats = randomSeats(rng, 2 + rng.int(7), `d${i}`);
    for (const [rules, deck] of [
      [blindRanking, randomRankingDeck(rng, `d${i}`)],
      [auction, randomAuctionDeck(rng, `d${i}`)],
    ] as const) {
      const order = (seed: string) => {
        const started = startGame(rules as typeof blindRanking, { deck: deck as never, seats, seed }, () => 0);
        assert.ok(started.ok, started.ok ? '' : started.reason);
        return started.session.view({ kind: 'privileged' }).order;
      };
      assert.deepEqual(order(`seed-${i}`), order(`seed-${i}`));
      const orders = new Set(Array.from({ length: 12 }, (_, k) => order(`seed-${i}-${k}`).ids.join()));
      assert.ok(orders.size > 1, `12 seeds dealt one order of ${deck.items.length} items`);
    }
  }
});

test('a game takes 2 to 8 seats and refuses one or nine, for every format, whoever sits in them', () => {
  const rng = createRng('limits');
  for (const rules of [blindRanking, auction] as const) {
    assert.deepEqual(rules.players, { min: 2, max: 8 });
    const deck = rules === blindRanking ? randomRankingDeck(rng, 'lim') : randomAuctionDeck(rng, 'lim');
    for (let n = 1; n <= 9; n++) {
      const started = startGame(rules as typeof blindRanking, { deck: deck as never, seats: randomSeats(rng, n, 'lim'), seed: 'limits' }, () => 0);
      assert.equal(started.ok, n >= 2 && n <= 8, `${rules.format} with ${n} seats`);
      if (!started.ok) assert.equal(started.code, n < 2 ? 'too-few-seats' : 'too-many-seats');
    }
  }
});

test('the privacy checks catch a leak when there is one', () => {
  // A view that lets slip the next item's name, a sealed bid, a sealed rank or the goal fails them.
  const leaks: [Format, string, (views: Views) => Views][] = [
    ['blind-auction', 'next item', (v) => ({ ...v, publicView: (s) => ({ ...(v.publicView(s) as object), next: (s as AuctionState).items[(s as AuctionState).index + 1]?.name }) })],
    ['blind-auction', 'sealed bids', (v) => ({ ...v, seatView: (s, seat) => ({ ...(v.seatView(s, seat) as object), peek: (s as AuctionState).lot?.bids.map((bid) => bid.amount) }) })],
    ['blind-auction', 'secret goal', (v) => ({ ...v, publicView: (s) => ({ ...(v.publicView(s) as object), goal: (s as AuctionState).deck.goal }) })],
    ['blind-ranking', 'sealed rank', (v) => ({ ...v, publicView: (s) => ({ ...(v.publicView(s) as object), placed: (s as RankingState).placed }) })],
  ];
  for (const [format, what, leak] of leaks) {
    const real = (format === 'blind-ranking' ? blindRanking : auction) as unknown as Views;
    let caught = 0;
    for (let i = 0; i < 12 && !caught; i++) {
      playRandom<RankingTypes | AuctionTypes>(format, `leak-${what}-${i}`, (session) => {
        try {
          checkPrivacy(format, what, session.state() as RankingState | AuctionState, leak(real));
        } catch {
          caught += 1;
        }
      });
    }
    assert.ok(caught > 0, `a leak of the ${what} went unnoticed`);
  }
});
