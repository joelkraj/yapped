/**
 * Whole games played at random, for the property tests: any number of seats from 2 to 8, each a person
 * or a bot (the rules cannot tell, and are not told), a host or none, open or sealed. Every move is a
 * command anyone at the table could send, legal or not: a bot bids within its seat view, a person now
 * and then sends something the rules must refuse. The game, its commands and their times are kept, so
 * the same game can be played again or picked up from its log.
 */
import assert from 'node:assert/strict';
import {
  auction,
  blindRanking,
  createRng,
  startGame,
  type AuctionCommand,
  type AuctionDeck,
  type AuctionTypes,
  type Item,
  type RankingCommand,
  type RankingDeck,
  type RankingTypes,
  type Rng,
  type Seat,
  type Session,
  type Setup,
} from '../src/index.js';

export type Format = 'blind-ranking' | 'blind-auction';

export interface RandomGame<T extends RankingTypes | AuctionTypes> {
  format: Format;
  setup: Setup<T['deck'], T['options']>;
  start: number;
  /** Every command sent, at the time it was sent, taken or not. */
  sent: { at: number; command: T['command']; ok: boolean }[];
  session: Session<T>;
}

const names = ['Pizza', 'Tacos', 'Sushi', 'Ramen', 'Curry', 'Bagels', 'Waffles', 'Dumplings', 'Nachos', 'Gelato', 'Pho', 'Falafel', 'Paella', 'Pretzels'];
const items = (rng: Rng, count: number, tag: string): Item[] =>
  names.slice(0, count).map((name, i) => ({ id: `${tag}-${name.toLowerCase()}`, name: `${name} ${tag}`, blurb: `The ${name.toLowerCase()} of ${tag}.`, aliases: [`${tag} ${i}`], ...(rng.int(2) ? { facts: [`${name} fact ${tag}`] } : {}) }));

/** Seats with ids and participants that say nothing about who or what sits in them. */
export function randomSeats(rng: Rng, n: number, tag: string): Seat[] {
  return Array.from({ length: n }, (_, i) => ({ id: `s${i}-${tag}`, participant: `${rng.int(2) ? 'bot' : 'human'}-${i}-${tag}`, ...(rng.int(2) ? { name: `Player ${i + 1}` } : {}) }));
}

export function randomRankingDeck(rng: Rng, tag: string): RankingDeck {
  const slots = 2 + rng.int(9);
  return { id: `rank-${tag}`.slice(0, 40), title: `Rank ${tag}`, format: 'blind-ranking', topic: `foods of ${tag}, best to worst`, slots, items: items(rng, slots + rng.int(4), tag) };
}

export function randomAuctionDeck(rng: Rng, tag: string): AuctionDeck {
  const slots = 1 + rng.int(4);
  const count = Math.max(slots, 3 + rng.int(10));
  return {
    id: `auction-${tag}`.slice(0, 40),
    title: `Auction ${tag}`,
    format: 'blind-auction',
    goal: `the secret goal ${tag}`,
    budget: 1 + rng.int(25),
    slots,
    ...(rng.int(2) ? { itemsPerGame: Math.max(slots, count - rng.int(3)) } : {}),
    style: rng.int(2) ? 'draft' : 'lineup',
    secret: rng.int(2) === 1,
    items: items(rng, count, tag),
  };
}

const pick = <T>(rng: Rng, list: readonly T[]): T => list[rng.int(list.length)]!;

/**
 * Play a game to its end (or `limit` commands) by random commands. Every refusal is checked to change
 * nothing, and `step` is called after every command with the session.
 */
export function playRandom<T extends RankingTypes | AuctionTypes>(format: Format, seed: string, step?: (session: Session<T>) => void, limit = 600): RandomGame<T> {
  const rng = createRng(`play:${seed}`);
  const seats = randomSeats(rng, 2 + rng.int(7), seed.replace(/[^a-z0-9]/gi, '').slice(-6) || 'x');
  // A host that is seated, one that is not, or none (the table's own timer moves the game on).
  const hostChoice = rng.int(3);
  const hosts = hostChoice === 0 ? [] : hostChoice === 1 ? [seats[0]!.participant] : ['the-room'];
  const deck = format === 'blind-ranking' ? randomRankingDeck(rng, seed.replace(/[^a-z0-9]/gi, '').slice(-8) || 'x') : randomAuctionDeck(rng, seed.replace(/[^a-z0-9]/gi, '').slice(-8) || 'x');
  const options = format === 'blind-ranking' ? { sealed: rng.int(2) === 1 } : { bidding: rng.int(2) ? 'sealed' : 'open' };
  const setup = { deck, seats, seed, hosts, options } as unknown as Setup<T['deck'], T['options']>;
  const start = Date.UTC(2026, 11, 4, 12, 0, 0) + rng.int(1_000_000);
  let now = start;
  const rules = (format === 'blind-ranking' ? blindRanking : auction) as unknown as Parameters<typeof startGame<T>>[0];
  const started = startGame<T>(rules, setup, () => now);
  assert.ok(started.ok, started.ok ? '' : started.reason);
  const session = started.session;
  const sent: RandomGame<T>['sent'] = [];
  const table = () => (hosts.length && rng.int(2) ? { by: pick(rng, hosts) } : {});
  const someone = () => pick(rng, seats).participant;

  for (let n = 0; n < limit; n++) {
    const state = session.state() as { phase: string };
    if (state.phase === 'finished') break;
    now += rng.int(4) === 0 ? rng.int(25_000) : rng.int(2500);
    let command: RankingCommand | AuctionCommand;
    if (format === 'blind-ranking') {
      const roll = rng.int(10);
      const by = someone();
      const view = session.view({ kind: 'seat', seat: seats.find((seat) => seat.participant === by)!.id }) as RankingTypes['seat'];
      if (roll < 6) command = { type: 'place', by, rank: rng.int(5) ? pick(rng, view.open.length ? view.open : [1]) : rng.int(13) - 1 };
      else if (roll < 7) command = { type: 'undo', by };
      else if (roll < 8) command = { type: 'undo', ...table(), seat: pick(rng, seats).id };
      else command = { type: 'next', ...table() };
    } else {
      const roll = rng.int(16);
      const by = someone();
      const view = session.view({ kind: 'seat', seat: seats.find((seat) => seat.participant === by)!.id }) as AuctionTypes['seat'];
      if (roll < 7) command = { type: 'bid', by, amount: rng.int(6) ? view.minBid + rng.int(Math.max(1, view.maxBid - view.minBid + 1)) : rng.int(40) - 5 };
      else if (roll < 9) command = { type: 'pass', by };
      else if (roll < 10) command = { type: 'undo', by: rng.int(2) ? by : undefined, ...(rng.int(2) ? { seat: pick(rng, seats).id } : {}) } as AuctionCommand;
      else if (roll < 11) command = { type: 'close', by };
      else if (roll < 12) command = { type: 'hold', ...table(), ms: rng.int(8000) };
      else if (roll < 13) command = rng.int(2) ? { type: 'keep', by } : { type: 'give', by, ...(rng.int(2) ? { to: pick(rng, seats).id } : {}) };
      else command = { type: 'next', ...table() };
    }
    const before = session.revision();
    const outcome = session.command(command as T['command']);
    if (!outcome.ok) assert.equal(session.revision(), before, `a refused ${command.type} (${outcome.code}) changed the log`);
    sent.push({ at: now, command: command as T['command'], ok: outcome.ok });
    step?.(session);
  }
  return { format, setup, start, sent, session };
}

/** The same game started again from its setup and sent the same commands at the same times. */
export function playAgain<T extends RankingTypes | AuctionTypes>(game: RandomGame<T>): Session<T> {
  let now = game.start;
  const rules = (game.format === 'blind-ranking' ? blindRanking : auction) as unknown as Parameters<typeof startGame<T>>[0];
  const started = startGame<T>(rules, game.setup, () => now);
  assert.ok(started.ok);
  for (const { at, command } of game.sent) {
    now = at;
    started.session.command(command);
  }
  return started.session;
}
