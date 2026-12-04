/**
 * The first lines of the friends app, as they would be written there: the portable game API imported by
 * its package name, and a game played between two phones. Nothing else is imported. Running it shows a
 * game can be dealt, played, refused, projected per seat and replayed with no studio, cohost, speech
 * provider, OBS, publishing or credential anywhere in the process.
 *
 * core/test/import-check.test.ts runs it in a fresh process with an empty environment and lists every
 * module that process loaded. On its own:
 *   npx tsx core/harness/import-check.ts
 */
import { auction, blindRanking, fromJsonl, replay, startGame, toJsonl, type AuctionDeck, type RankingDeck, type Seat } from '@yapped/game-core';

const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`import-check: ${what}`);
};

// Two people on their phones; Ana made the room, so she moves the game on.
const seats: Seat[] = [
  { id: 'left', participant: 'ana', name: 'Ana' },
  { id: 'right', participant: 'ben', name: 'Ben' },
];
let now = Date.UTC(2026, 11, 4, 22, 0, 0);
const clock = () => now;

const snacks: RankingDeck = {
  id: 'snacks',
  title: 'Blind ranking: snacks',
  format: 'blind-ranking',
  topic: 'snacks, best to worst',
  slots: 4,
  items: ['Crisps', 'Popcorn', 'Chocolate', 'Pretzels', 'Grapes', 'Nachos'].map((name) => ({ id: name.toLowerCase(), name })),
};

// A seat that is not in the game, a deck that will not do: refused with a reason, not played.
const alone = startGame(blindRanking, { deck: snacks, seats: seats.slice(0, 1), seed: 'x' }, clock);
check(!alone.ok && alone.code === 'too-few-seats', 'one seat is too few');
const broken = startGame(blindRanking, { deck: { ...snacks, items: snacks.items.slice(0, 2) }, seats, seed: 'x' }, clock);
check(!broken.ok && broken.code === 'bad-deck', 'a deck with too few items is refused');

const started = startGame(blindRanking, { deck: snacks, seats, seed: 'friends-1', hosts: ['ana'] }, clock);
if (!started.ok) throw new Error(`import-check: the game would not start: ${started.reason}`);
const game = started.session;
const dealt = game.view({ kind: 'privileged' }).items.map((item) => item.name);
let refusals = 0;
for (let turn = 0; turn < dealt.length; turn++) {
  now += 4000;
  check(game.command({ type: 'next', by: 'ana' }).ok, 'the host names the next item');
  // Ben cannot move the game on or place for Ana: the rules say no, and nothing changes.
  const before = game.revision();
  refusals += Number(!game.command({ type: 'next', by: 'ben' }).ok) + Number(!game.command({ type: 'place', by: 'ben', seat: 'left', rank: 1 }).ok);
  check(game.revision() === before, 'a refusal changes nothing');
  // What each phone is shown holds nothing that has not been named yet.
  for (const seat of seats) {
    const shown = JSON.stringify(game.view({ kind: 'seat', seat: seat.id }));
    for (const later of dealt.slice(turn + 1)) check(!shown.includes(later), `${seat.name}'s phone shows ${later} before it is named`);
  }
  // Each taps an open rank off their own screen: Ana from the top, Ben from the bottom.
  for (const [seat, pick] of [['left', 0], ['right', -1]] as const) {
    const view = game.view({ kind: 'seat', seat });
    const rank = view.open.at(pick)!;
    check(game.command({ type: 'place', by: seat === 'left' ? 'ana' : 'ben', rank }).ok, `${seat} places at ${rank}`);
  }
}
now += 4000;
check(game.command({ type: 'next', by: 'ana' }).ok, 'the host ends the game');
const end = game.view({ kind: 'public' });
check(end.phase === 'finished', 'the game is over');
check(refusals === dealt.length * 2, 'every move that was not theirs to make was refused');
// The log, written out a line an event and read back, adds up to the same game.
const log = toJsonl(game.events());
check(JSON.stringify(replay(blindRanking, fromJsonl(log) as never)) === JSON.stringify(game.state()), 'the log replays to the same game');

// A different kind of state: sealed bids on a secret goal. Nobody sees the goal, or anyone's bid, until it is time.
const picnic: AuctionDeck = {
  id: 'picnic',
  title: 'Mystery picnic',
  format: 'blind-auction',
  goal: 'a picnic in the rain',
  budget: 10,
  slots: 2,
  secret: true,
  items: ['A blanket', 'An umbrella', 'Sandwiches', 'A kite'].map((name) => ({ id: name.toLowerCase().replace(/\W+/g, '-'), name })),
};
const bidding = startGame(auction, { deck: picnic, seats, seed: 'friends-2', hosts: ['ana'], options: { bidding: 'sealed' } }, clock);
if (!bidding.ok) throw new Error(`import-check: the auction would not start: ${bidding.reason}`);
const lot = bidding.session;
now += 3000;
check(lot.command({ type: 'next', by: 'ana' }).ok, 'the first lot goes up');
check(lot.command({ type: 'bid', by: 'ana', amount: 3 }).ok, 'Ana bids, sealed');
// While Ben is still deciding, his phone knows Ana has bid but not what; hers shows her own bid.
const bens = lot.view({ kind: 'seat', seat: 'right' });
check(bens.yourBid === null && !JSON.stringify(bens).includes('"amount":3'), "Ben's phone shows Ana's sealed bid");
check(lot.view({ kind: 'seat', seat: 'left' }).yourBid === 3, "Ana's phone has lost her own bid");
check(lot.command({ type: 'bid', by: 'ben', amount: 5 }).ok, 'Ben bids, sealed');
// The last sealed bid in opens them all at once, and the higher one takes the lot.
const opened = lot.view({ kind: 'public' });
check(opened.lastResult?.seat === 'right' && opened.lastResult.bids?.length === 2, 'both bids open together when the last is in');
for (const seat of seats) {
  const shown = JSON.stringify(lot.view({ kind: 'seat', seat: seat.id }));
  check(!shown.includes(picnic.goal), `${seat.name}'s phone shows the secret goal`);
}

// Run on its own: say what happened. (No node types are needed to build this file.)
const host = globalThis as { console?: { log(...args: unknown[]): void } };
host.console?.log(`import-check: ${end.title}, ${dealt.length} items, ${game.events().length} events, ${refusals} refusals, replayed from ${log.split('\n').filter(Boolean).length} lines.`);
host.console?.log(`import-check: Ana ${end.boards.left!.map((item) => item?.name).join(' > ')}; Ben ${end.boards.right!.map((item) => item?.name).join(' > ')}.`);
host.console?.log(`import-check: a sealed lot of ${picnic.title} with the goal and the bids kept from both phones.`);
