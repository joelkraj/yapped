import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuctionState, Deck } from '@yapped/shared';
import { createGame, type Set } from '../src/game/game.js';

const deck: Deck = {
  id: 'test',
  title: 'Test deck',
  format: 'blind-auction',
  goal: 'the best lineup',
  budget: 20,
  slots: 2,
  items: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: `Item ${id.toUpperCase()}` })),
};

// The game reads the clock, so the tests own it: time only moves when a test says so.
const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;

/** A game on a silent set: nobody is ever talking, so the producer moves as soon as it is asked to. */
function play(remembered: string[] = [], theDeck: Deck = deck, options: { cohostReads?: boolean } = {}) {
  const said: string[] = [];
  const read: string[] = [];
  const sounds: string[] = [];
  const cues: string[] = [];
  const talkingFor = { ms: 0 };
  const quiet = { ms: 60_000 };
  const set: Set = {
    announce: (text) => said.push(text),
    read: (text) => (read.push(text), 0),
    sound: (name) => sounds.push(name),
    cue: (text) => cues.push(text),
    publish: () => undefined,
    recentLines: () => ['Ready to lose?'],
    interject: (text) => cues.push(text),
    creatorTalkingFor: () => talkingFor.ms,
    quietFor: () => quiet.ms,
    pace: () => 1,
    judgeBid: async () => null,
  };
  const game = createGame(theDeck, set, 'Gremlin', remembered, options);
  game.start();
  ahead += 3000;
  game.tick(); // the opening line has had its moment, so the first item is read out
  const state = () => game.state() as AuctionState;
  const cohostBids = (amount: number) => game.onCohostMove('place_bid', { amount }) as { ok: boolean; result?: string; reason?: string; mustSay?: string[] };
  /** Let the clock run on by this much, then give the producer a look. */
  const wait = (ms: number) => {
    ahead += ms;
    game.tick();
  };
  return { game, state, said, read, sounds, cues, cohostBids, talkingFor, quiet, wait };
}

const money = (s: AuctionState, who: 'creator' | 'cohost') => s.players[who].budget + s.players[who].lineup.reduce((sum, slot) => sum + slot.price, 0);

test('the reader names the first item and nothing else, and bidding is open to whoever speaks first', () => {
  const { state, read, said } = play();
  assert.equal(state().phase, 'bidding');
  assert.equal(state().itemNumber, 1);
  assert.equal(state().highBid, null);
  assert.equal(read.length, 1);
  assert.match(read[0]!, /^First up: Item [A-D]\.$/);
  assert.deepEqual(said, [], 'the producer says nothing on screen');
});

test('every line the reader can say is known before the game starts', () => {
  const { game, read, state, wait } = play();
  for (let i = 0; i < 20 && state().phase !== 'finished'; i++) {
    if (state().phase === 'bidding') game.onAction({ kind: 'bid', amount: 1 });
    wait(20_000);
  }
  assert.ok(read.length >= 4);
  for (const line of read) assert.ok(game.lines.includes(line), `"${line}" was not prepared`);
});

test('either player can open, at any amount', () => {
  const a = play();
  game: {
    assert.equal(a.cohostBids(4).ok, true);
    assert.deepEqual(a.state().highBid, { by: 'cohost', amount: 4 });
    break game;
  }
  const b = play();
  b.game.onCreatorSaid('Three.', Date.now());
  assert.deepEqual(b.state().highBid, { by: 'creator', amount: 3 });
});

test('bids and sales are not announced on screen: the board and the sale sound carry them', () => {
  const { game, said, sounds, cohostBids } = play();
  cohostBids(3);
  game.onAction({ kind: 'bid', amount: 4 });
  game.onCohostMove('let_it_go', {});
  assert.deepEqual(said, []);
  assert.deepEqual(sounds, ['sale']);
});

test('a second number from the cohost counts, so the board matches what was said out loud', () => {
  const { state, cohostBids } = play();
  assert.equal(cohostBids(1).ok, true);
  const again = cohostBids(3);
  assert.equal(again.ok, true);
  assert.match(again.result ?? '', /raised your own bid/);
  assert.deepEqual(state().highBid, { by: 'cohost', amount: 3 });
});

test('with the cohost at 3, a creator bid of 2 is refused on screen and giving it up sells at 3', () => {
  const { game, state, said, cohostBids } = play();
  cohostBids(1);
  cohostBids(3);
  game.onCreatorSaid("I'll do 2.", Date.now());
  assert.equal(state().highBid?.amount, 3);
  game.onCreatorSaid('Take it.', Date.now());
  assert.equal(state().phase, 'sold');
  assert.deepEqual(state().players.cohost.lineup.map((slot) => slot.price), [3]);
  assert.ok(said.every((line) => !line.includes('SOLD')));
});

test('a false start then an amount is a bid', () => {
  const { game, state } = play();
  game.onCreatorSaid('Uh, 1 dollar. 2 dollars.', Date.now());
  assert.deepEqual(state().highBid, { by: 'creator', amount: 2 });
});

test('"you go" with no bids hands the opening to the cohost instead of ending the item', () => {
  // Whether the cohost was already told to open is a coin flip, so try until it was not.
  for (let i = 0; i < 40; i++) {
    const { game, state, cues } = play();
    if (/Get in first/.test(cues.at(-1) ?? '')) continue;
    game.onCreatorSaid('Alright, just go.', Date.now());
    assert.equal(state().phase, 'bidding');
    assert.equal(state().highBid, null);
    assert.match(cues.at(-1) ?? '', /Open the bidding/);
    return;
  }
  assert.fail('the cohost opened forty items in a row');
});

test('the cohost goes first on some items and waits on others', () => {
  let jumped = 0;
  for (let i = 0; i < 60; i++) if (/Get in first/.test(play().cues.at(-1) ?? '')) jumped += 1;
  assert.ok(jumped > 10 && jumped < 50, `went first on ${jumped} of 60`);
});

test('giving up your own high bid is explained on screen, not silently ignored', () => {
  const { game, state, said } = play();
  game.onAction({ kind: 'bid', amount: 2 });
  game.onCreatorSaid('I pass.', Date.now());
  assert.equal(state().highBid?.by, 'creator');
  assert.ok(said.some((line) => line.includes('You hold the bid at $2')));
});

test('the cohost can bid again once the creator has beaten it', () => {
  const { game, state, cohostBids } = play();
  cohostBids(3);
  game.onAction({ kind: 'bid', amount: 4 });
  assert.equal(cohostBids(5).ok, true);
  assert.deepEqual(state().highBid, { by: 'cohost', amount: 5 });
});

test('the cohost has no spending limit: it can put most of its money on one item', () => {
  const { state, cohostBids } = play();
  assert.equal(cohostBids(18).ok, true);
  assert.deepEqual(state().highBid, { by: 'cohost', amount: 18 });
});

test('bids must beat the high bid and fit the budget', () => {
  const { game, state, said } = play();
  game.onAction({ kind: 'bid', amount: 5 });
  game.onAction({ kind: 'bid', amount: 500 });
  assert.equal(state().highBid?.amount, 5);
  assert.ok(said.some((line) => line.includes("doesn't count")));
});

test('giving it up sells to the other player and the money adds up', () => {
  const { game, state, cohostBids } = play();
  cohostBids(6);
  game.onAction({ kind: 'let-go' });
  assert.equal(state().phase, 'sold');
  assert.equal(state().players.cohost.lineup.length, 1);
  assert.equal(state().players.cohost.budget, 14);
  assert.equal(money(state(), 'cohost'), 20);
  assert.equal(money(state(), 'creator'), 20);
});

test('a bid nobody answers wins the item, after the cohost has asked if they are in or out', () => {
  const { state, cohostBids, wait, sounds, cues } = play();
  cohostBids(2);
  wait(3100);
  assert.equal(state().phase, 'bidding');
  assert.match(cues.at(-1) ?? "", /gone quiet on your bid/);
  wait(2000);
  assert.equal(state().phase, 'sold');
  assert.deepEqual(state().lastResult && { winner: state().lastResult!.winner, price: state().lastResult!.price }, { winner: 'cohost', price: 2 });
  assert.deepEqual(sounds, ['sale']);
});

test('while they are talking the item is not sold, short of a very long backstop', () => {
  const { state, cohostBids, wait, quiet } = play();
  cohostBids(2);
  quiet.ms = 0; // someone is always talking
  wait(30_000);
  assert.equal(state().phase, 'bidding');
  wait(31_000);
  assert.equal(state().phase, 'sold');
});

test('with no bid, the cohost is told to open; with still no bid, the item is set aside', () => {
  for (let i = 0; i < 40; i++) {
    const { state, cues, wait, sounds } = play();
    if (/Get in first/.test(cues.at(-1) ?? '')) continue;
    wait(5100);
    assert.match(cues.at(-1) ?? '', /Nobody has bid/);
    wait(9100);
    assert.equal(state().phase, 'sold');
    assert.equal(state().lastResult, null);
    assert.equal(state().unsold.length, 1);
    assert.deepEqual(sounds, []);
    return;
  }
  assert.fail('the cohost opened forty items in a row');
});

test('when a player runs out of money, the reader hands out the rest and the game ends', () => {
  const { game, state, read, cues, wait } = play();
  game.onAction({ kind: 'bid', amount: 20 }); // the cohost cannot beat it, so it sells at once
  assert.equal(state().phase, 'sold');
  assert.equal(state().players.creator.budget, 0);
  assert.match(cues.at(-1) ?? '', /last dollar/);
  wait(20_000);
  const s = state();
  assert.equal(s.phase, 'finished');
  assert.equal(read.at(-1), 'The rest get handed out.');
  assert.equal(s.players.creator.lineup.length + s.players.cohost.lineup.length, 4);
  // Each one left goes to whoever has fewer, and on a tie to whoever has more money: so it ends two each.
  assert.deepEqual(s.players.cohost.lineup.map((slot) => slot.price), [0, 0]);
  assert.deepEqual(s.players.creator.lineup.map((slot) => slot.price), [20, 0]);
  assert.equal(money(s, 'creator'), 20);
  assert.equal(money(s, 'cohost'), 20);
  assert.match(cues.at(-1) ?? '', /handed out what was left/);
});

test('items nobody bid on are handed out when the items run out', () => {
  const { game, state, read, wait } = play();
  for (let i = 0; i < 20 && state().phase !== 'finished'; i++) {
    if (state().phase === 'bidding') game.onAction({ kind: 'sold' });
    wait(20_000);
  }
  const s = state();
  assert.equal(s.phase, 'finished');
  assert.equal(s.unsold.length, 0);
  assert.equal(s.players.creator.lineup.length, 2);
  assert.equal(s.players.cohost.lineup.length, 2);
  assert.equal(read.at(-1), 'The rest get handed out.');
});

test('a deck deals only as many items as one game takes', () => {
  const { state, game } = play([], { ...deck, itemsPerGame: 3 });
  assert.equal(state().itemCount, 3);
  assert.equal(game.lines.length, 4);
});

test('undo takes back the last bid', () => {
  const { game, state } = play();
  game.onAction({ kind: 'bid', amount: 2 });
  game.onAction({ kind: 'bid', amount: 5 });
  game.onAction({ kind: 'undo' });
  assert.equal(state().highBid?.amount, 2);
});

test('once the cohost is bidding, it is told not to run the item down', () => {
  const { game, cues, cohostBids } = play();
  cohostBids(3);
  game.onAction({ kind: 'bid', amount: 4 });
  assert.match(cues.at(-1) ?? '', /you want it/);
  assert.match(cues.at(-1) ?? '', /never call it overrated/);
});

test('a bid past what the item is worth to it tells the cohost to give it up, with the price', () => {
  const { game, cues } = play();
  game.onAction({ kind: 'bid', amount: 17 });
  assert.match(cues.at(-1) ?? '', /give it up unless you love it/);
  assert.match(cues.at(-1) ?? '', /Take it for seventeen/);
});

test('what the creator says that is not a bid is handed to the cohost to answer', () => {
  const { game, cues, cohostBids } = play();
  game.onCreatorSaid('Oh my god, you are so annoying.', Date.now());
  cohostBids(3);
  game.onAction({ kind: 'bid', amount: 4 });
  game.onAction({ kind: 'sold' });
  assert.ok(cues.some((cue) => cue.includes('They just said to you: "Oh my god, you are so annoying."')));
});

test('an insult is remembered, and a finished game leaves memories for next time', () => {
  const { game, state, wait, cohostBids } = play();
  game.onCreatorSaid("Shut up, you're trash at this.", Date.now());
  for (let i = 0; i < 20 && state().phase !== 'finished'; i++) {
    if (state().phase === 'bidding') {
      cohostBids(1);
      game.onAction({ kind: 'sold' });
    }
    wait(20_000);
  }
  const memories = game.memories();
  assert.ok(memories.length > 0);
  assert.ok(memories.every((m) => m.startsWith('in an earlier game ')));
  assert.ok(memories.some((m) => m.includes('shut up')));
});

test('memories from earlier games open the next one', () => {
  const { cues } = play(['in an earlier game they took Thor off you']);
  assert.match(cues[0] ?? '', /played this creator before/);
  assert.match(cues[0] ?? '', /took Thor off you/);
});

test('a creator who will not stop talking gets cut in on, but not constantly', () => {
  const { game, cues, talkingFor } = play();
  talkingFor.ms = 8000;
  const before = cues.length;
  game.tick();
  assert.equal(cues.length, before); // not within the first 25 s of the game
});

test('being told it is wrong cues the cohost to argue back', () => {
  const { game, cues } = play();
  game.onCreatorSaid("No, he's dead. He died.", Date.now());
  assert.match(cues.at(-1) ?? '', /Argue back/);
  const before = cues.length;
  game.onCreatorSaid('Alright, bring on the first item.', Date.now() + 1);
  assert.equal(cues.length, before, 'ordinary talk is not an argument');
});

test('the cohost reports a bid it heard from the creator, and it counts like a spoken one', () => {
  const { game, state } = play();
  const heard = game.onCohostMove('creator_bid', { amount: 4 }) as { ok: boolean; result: string };
  assert.equal(heard.ok, true);
  assert.deepEqual(state().highBid, { by: 'creator', amount: 4 });
  assert.match(heard.result, /answer it/);
  // Reporting the same bid twice changes nothing.
  game.onCohostMove('creator_bid', { amount: 4 });
  assert.deepEqual(state().highBid, { by: 'creator', amount: 4 });
});

test('the cohost reports that the creator gave up, and the item sells', () => {
  const { game, state, cohostBids } = play();
  cohostBids(3);
  game.onCohostMove('creator_pass', {});
  assert.equal(state().phase, 'sold');
  assert.deepEqual(state().players.cohost.lineup.map((slot) => slot.price), [3]);
});

test('a reported bid of zero is refused', () => {
  const { game, state } = play();
  assert.equal((game.onCohostMove('creator_bid', { amount: 0 }) as { ok: boolean }).ok, false);
  assert.equal(state().highBid, null);
});

test('with the cohost reading, there is no reader: the cohost is cued to name each item itself', () => {
  const { game, state, read, cues } = play([], deck, { cohostReads: true });
  assert.deepEqual(game.lines, []);
  assert.deepEqual(read, []);
  assert.match(cues[0] ?? '', /You open the video/);
  assert.equal(state().phase, 'bidding');
  assert.match(cues.at(-1) ?? '', /Read it out to the creator now/);
  assert.match(cues.at(-1) ?? '', /First up, we got Item [A-D]\./);
  assert.match(game.rules, /YOU read the items out/);
});

test('with the cohost reading, the bidding clock waits for the announcement', () => {
  const { state, wait } = play([], deck, { cohostReads: true });
  wait(2000); // still getting the item's name out
  assert.equal(state().phase, 'bidding');
  wait(20_000); // it is told to open if it has not been...
  wait(100); // ...and with still no bid the item is set aside
  assert.equal(state().phase, 'sold', 'nobody bid, so it was set aside');
  assert.equal(state().unsold.length, 1);
});

test('with the cohost reading, it is the one who hands out what is left', () => {
  const { game, state, read, cues, wait } = play([], deck, { cohostReads: true });
  wait(3000);
  game.onAction({ kind: 'bid', amount: 20 });
  wait(20_000);
  assert.equal(state().phase, 'finished');
  assert.deepEqual(read, []);
  assert.match(cues.at(-1) ?? '', /you are the one reading it out/);
  assert.match(cues.at(-1) ?? '', /So you get/);
});

test('when the creator goes quiet on its bid, the cohost asks if they are in or out, once', () => {
  const { cues, cohostBids, wait } = play();
  cohostBids(2);
  const before = cues.length;
  wait(3100);
  wait(300);
  assert.equal(cues.slice(before).filter((cue) => /gone quiet on your bid/.test(cue)).length, 1);
});

test('a bid is sometimes cued with a reason on it and sometimes bare', () => {
  const styles = new Set<string>();
  for (let i = 0; i < 40; i++) {
    const { game, cues } = play();
    game.onAction({ kind: 'bid', amount: 2 });
    const cue = cues.at(-1) ?? '';
    styles.add(/one short reason or jab/.test(cue) ? 'reason' : /the short way/.test(cue) ? 'bare' : 'echo');
  }
  assert.ok(styles.has('reason') && styles.has('bare'));
});

test('with the cohost reading, the board holds the item back until it has been said', () => {
  const { state, wait } = play([], deck, { cohostReads: true });
  assert.equal(state().phase, 'bidding');
  assert.equal(state().current, null);
  wait(1400);
  assert.match(state().current?.name ?? '', /^Item [A-D]$/);
});

test('the reader does not come in while they are still talking after a sale', () => {
  const { game, state, read, cohostBids, wait, quiet } = play();
  cohostBids(3);
  game.onAction({ kind: 'let-go' });
  assert.equal(state().phase, 'sold');
  const before = read.length;
  quiet.ms = 0; // an argument is going
  wait(30_000);
  assert.equal(read.length, before, 'the reader waited');
  quiet.ms = 1000; // a breath is not the end of it
  wait(1000);
  assert.equal(read.length, before);
  quiet.ms = 2600; // now they are done
  wait(100);
  assert.equal(read.length, before + 1);
});

test('on a voice service that answers every move with one more reply, the cohost is told to move first and speak after', () => {
  const speakFirst = play();
  assert.match(speakFirst.game.rules, /SPEAK FIRST, THEN MOVE/);
  const moveFirst = play([], deck, { moveFirst: true } as never);
  assert.match(moveFirst.game.rules, /MOVE FIRST, THEN SPEAK/);
  assert.doesNotMatch(moveFirst.game.rules, /SPEAK FIRST, THEN MOVE/);
  assert.match(moveFirst.game.tools.find((tool) => tool.name === 'place_bid')!.description, /Call this first, without a word/);
  // The result of its own bid is what tells it to say the bid now, and that nothing more is wanted after.
  const result = moveFirst.cohostBids(3) as { ok: boolean; result?: string; quiet?: boolean; mustSay?: string[] };
  assert.equal(result.ok, true);
  assert.match(result.result ?? '', /Now say it to them, once/);
  assert.equal(result.quiet, true);
  assert.ok(result.mustSay?.includes('three'));
  // Played the old way, the same result does not ask for the line: it was said before the move.
  assert.doesNotMatch((speakFirst.cohostBids(3) as { result?: string }).result ?? '', /Now say it to them/);
});

test('the opening line is about the game on the table, and a memory only comes into it as the score between them', () => {
  const fresh = play();
  assert.match(fresh.cues[0] ?? '', /about today's game \(Test deck\)/);
  const rematch = play(['they beat you two to one at Who Am I, and you want it back']);
  assert.match(rematch.cues[0] ?? '', /says today goes differently/);
  assert.match(rematch.cues[0] ?? '', /Today's game is Test deck/);
});
