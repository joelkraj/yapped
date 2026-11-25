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
  const context: string[] = [];
  const interjections: string[] = [];
  const talkingFor = { ms: 0 };
  const quiet = { ms: 60_000 };
  const set: Set = {
    announce: (text) => said.push(text),
    read: (text) => (read.push(text), 0),
    sound: (name) => sounds.push(name),
    cue: (text) => cues.push(text),
    inform: (text) => context.push(text),
    publish: () => undefined,
    recentLines: () => ['Ready to lose?'],
    interject: (text) => interjections.push(text),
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
  return { game, state, said, read, sounds, cues, context, interjections, cohostBids, talkingFor, quiet, wait };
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

test('a draft leaves an item unsold once when both players explicitly decline its opening', () => {
  const draftDeck: Deck = { ...deck, style: 'draft' };
  for (const first of ['creator', 'cohost'] as const) {
    const { game, state, sounds } = play([], draftDeck);
    const second = first === 'creator' ? 'cohost' : 'creator';
    const pass = (player: typeof first) => game.onSpokenTurn!(player, player === 'creator' ? "I'm gonna pass." : 'Nah, all yours.', Date.now());
    pass(first);
    pass(first);
    assert.equal(state().phase, 'bidding');
    pass(second);
    pass(second);
    assert.equal(state().phase, 'sold');
    assert.equal(state().unsold.length, 1);
    assert.equal(state().lastResult, null);
    assert.deepEqual(sounds, []);
    assert.deepEqual(state().players.creator, { budget: 20, lineup: [] });
    assert.deepEqual(state().players.cohost, { budget: 20, lineup: [] });
  }
});

test('a single pass leaves bidding open, and reactions, partials and a withdrawn pass cannot skip a draft item', () => {
  const { game, state, cohostBids, wait } = play([], { ...deck, style: 'draft' });
  const opened = Date.now();
  const turn = (who: 'creator' | 'cohost', text: string, at = Date.now()) => game.onSpokenTurn!(who, text, at);
  turn('creator', 'I pass.', opened - 60_000);
  turn('cohost', 'I pass.');
  assert.equal(state().phase, 'bidding', 'an utterance from before this reveal cannot be a pass');
  game.onCreatorSaid('I pass.', opened); // provisional transcript, not a finished turn
  for (const line of ['Ew. No.', 'Are you passing?', 'You pass.', 'You go.', 'Take it for five.', 'I pass. Actually, two dollars.']) {
    turn('creator', line);
  }
  assert.equal(state().phase, 'bidding');
  turn('cohost', "I'm not passing.");
  turn('creator', 'I pass.');
  assert.equal(state().phase, 'bidding');
  assert.equal(cohostBids(2).ok, true);
  assert.deepEqual(state().highBid, { by: 'cohost', amount: 2 });
  game.onCreatorSaid('Pass.', Date.now());
  assert.equal(state().lastResult?.price, 2);
  wait(20_000);
  assert.equal(state().phase, 'bidding');
  turn('cohost', 'I pass.');
  assert.equal(state().phase, 'bidding', 'the previous item did not pass for the creator');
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
  // Past its latest moment it still waits for a breath: an item was once sold in the middle of the
  // cohost's own "What's your bid on the doctor?".
  wait(31_000);
  assert.equal(state().phase, 'bidding');
  quiet.ms = 700; // a breath
  wait(100);
  assert.equal(state().phase, 'sold');
  // And with no breath at all, ten seconds later whatever is being said.
  const other = play();
  other.cohostBids(2);
  other.quiet.ms = 0;
  other.wait(61_000);
  assert.equal(other.state().phase, 'bidding');
  other.wait(10_000);
  assert.equal(other.state().phase, 'sold');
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
  assert.deepEqual(read.slice(-2), ['The rest get handed out.', "That's the auction. Who built it better?"]);
  assert.equal(s.players.creator.lineup.length + s.players.cohost.lineup.length, 4);
  // Each one left goes to whoever has fewer, and on a tie to whoever has more money: so it ends two each.
  assert.deepEqual(s.players.cohost.lineup.map((slot) => slot.price), [0, 0]);
  assert.deepEqual(s.players.creator.lineup.map((slot) => slot.price), [20, 0]);
  assert.equal(money(s, 'creator'), 20);
  assert.equal(money(s, 'cohost'), 20);
  assert.match(cues.at(-1) ?? '', /handed out what was left/);
  // (It is called in one short line, as it is on camera, and not weighed out loud.)
  assert.match(cues.at(-1) ?? '', /Call it the way players do when a game ends, in one short line/);
  assert.match(cues.at(-1) ?? '', /outcome is subjective and belongs with the viewers/i);
  assert.doesNotMatch(cues.at(-1) ?? '', /claim the win|defend every pick/);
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
  assert.deepEqual(read.slice(-2), ['The rest get handed out.', "That's the auction. Who built it better?"]);
});

test('after the reveal, a request to concede steers the conversation once without triggering another reply', () => {
  for (const secret of [false, true]) {
    const { game, state, cues, context, wait } = play([], {
      ...deck, style: 'draft', secret, goal: 'a twelve-hour elevator ride', slots: 1,
      items: [{ id: 'mechanic', name: 'A lift repairman', blurb: 'Fixes lifts for a living.' }, { id: 'ex', name: 'Your ex', blurb: 'It ended badly.' }],
    });
    game.onCreatorSaid('Just concede.', Date.now());
    assert.deepEqual(context, [], 'a fighting bid is still a fighting bid');
    game.onAction({ kind: 'bid', amount: 20 });
    wait(20_000);
    assert.equal(state().phase, 'finished');
    const reveal = cues.at(-1) ?? '';
    assert.match(reveal, /Fixes lifts for a living/);
    assert.match(reveal, /If your board solves the problem better, say you won/);
    assert.match(reveal, /If theirs plainly does, say that/);
    assert.match(reveal, /you do not weigh both boards out loud/);
    if (secret) assert.match(reveal, /Compare your actual guess to the reveal/);

    const before = cues.length;
    game.onCreatorSaid('Yeah.', Date.now());
    assert.deepEqual(context, []);
    game.onCreatorSaid("You've gotta admit", Date.now());
    game.onCreatorSaid("You've gotta admit, my repairman gets us out.", Date.now() + 500);
    game.onCreatorSaid('Just concede.', Date.now() + 5000);
    assert.equal(context.length, 1);
    assert.match(context[0]!, /a twelve-hour elevator ride/);
    assert.match(context[0]!, /If yours still works better, stand by the deciding pick/);
    assert.match(context[0]!, /a new scoring rule does not answer them/);
    assert.equal(cues.length, before, 'the note must not ask for a second voice turn');
    const granted = 'Getting out of the lift definitely wins that round.';
    game.onSpokenTurn!('cohost', granted, Date.now());
    game.onCreatorSaid('Who gets your vote?', Date.now());
    game.onCreatorSaid('Who gets your vote for this elevator?', Date.now());
    assert.equal(context.length, 2);
    assert.ok(context[1]!.includes(granted));
    assert.ok(context[1]!.includes(`Your picks: ${state().players.cohost.lineup[0]!.item.name}.`));
    assert.ok(context[1]!.includes(`The creator's picks: ${state().players.creator.lineup[0]!.item.name}.`));
    assert.match(context[1]!, /unless they brought a new argument/);
    assert.equal(cues.length, before);
  }
});

test('a deck deals only as many items as one game takes', () => {
  const { state, game } = play([], { ...deck, itemsPerGame: 3 });
  assert.equal(state().itemCount, 3);
  assert.equal(game.lines.length, 5); // three items, the hand-out line and the closing question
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

test('a bid past what the item is worth tells the cohost to give it up without having to quote a price', () => {
  const { game, cues } = play();
  game.onAction({ kind: 'bid', amount: 17 });
  assert.match(cues.at(-1) ?? '', /give it up unless you love it/);
  assert.match(cues.at(-1) ?? '', /Leave the price on the board/);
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

test('a long creator turn is left alone until they finish', () => {
  const { interjections, talkingFor, quiet, wait } = play();
  talkingFor.ms = 20_000;
  quiet.ms = 0;
  wait(41_000);
  assert.deepEqual(interjections, []);
});

test('being challenged cues the cohost to hear the joke or exact point, without forcing a comeback', () => {
  const { game, cues } = play();
  game.onCreatorSaid("No, he's dead. He died.", Date.now());
  assert.match(cues.at(-1) ?? '', /a joke, a real argument, or both/);
  assert.match(cues.at(-1) ?? '', /answer the exact reason/);
  assert.match(cues.at(-1) ?? '', /no counter, subject change or last word is required/);
  const before = cues.length;
  game.onCreatorSaid('Alright, bring on the first item.', Date.now() + 1);
  assert.equal(cues.length, before, 'ordinary talk is not an argument');
});

test('mystery cues qualify theories while ordinary build-off cues do not', () => {
  const mystery = play([], { ...deck, title: 'Mystery $20 draft', style: 'draft', secret: true });
  assert.match(mystery.game.rules, /Treat every category theory as a guess/);
  assert.match(mystery.cues.at(-1) ?? '', /never call their theory correct, wrong or a win until the producer reveals/);
  assert.match(mystery.game.rules, /credit is earned by something concrete they just did/);

  const buildOff = play();
  assert.doesNotMatch(buildOff.game.rules, /Treat every category theory as a guess/);
  assert.doesNotMatch(buildOff.cues.at(-1) ?? '', /category theory as a guess/);
  assert.match(buildOff.game.rules, /credit is earned by something concrete they just did/);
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
    styles.add(/why you need this one|what they are up to/.test(cue) ? 'reason' : /say just the number|the word "dollars"|say "I'll go"/.test(cue) ? 'bare' : 'echo');
  }
  assert.ok(styles.has('reason') && styles.has('bare') && styles.has('echo'));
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
  cohostBids(7);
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
  assert.match(fresh.cues[0] ?? '', /eight words or fewer, about .+\. Today's game is Test deck\./);
  const rematch = play(['they beat you two to one at Who Am I, and you want it back']);
  assert.match(rematch.cues[0] ?? '', /own their win if they beat you/);
  const defending = play(['you beat them at Who Am I, on fewer questions']);
  assert.match(defending.cues[0] ?? '', /invite them to get even if you beat them/);
  assert.doesNotMatch(defending.cues[0] ?? '', /got lucky last time/i);
  assert.match(rematch.cues[0] ?? '', /Today's game is Test deck/);
});

test('a cheap sale nobody fought over is not waited out: the reader comes in at the first breath', () => {
  const { game, state, read, cohostBids, wait, quiet } = play();
  cohostBids(3);
  game.onAction({ kind: 'let-go' });
  assert.equal(state().phase, 'sold');
  const before = read.length;
  quiet.ms = 0; // the line about it is being said
  wait(2500);
  assert.equal(read.length, before);
  quiet.ms = 1000; // a breath
  wait(100);
  assert.equal(read.length, before + 1);
});

test('a bid of the cohost\'s that nobody can answer is said before it is sold, and the raises are not all one dollar', () => {
  const { game, state, cohostBids, wait } = play();
  game.onAction({ kind: 'bid', amount: 15 });
  game.onCohostMove('place_bid', { amount: 16 });
  game.onAction({ kind: 'bid', amount: 17 });
  game.onAction({ kind: 'let-go' });
  wait(20_000); // the cohost is asked once more for its answer to seventeen
  wait(20_000); // the creator takes it for seventeen, and is down to three dollars
  wait(20_000); // the next item is read
  assert.equal(state().phase, 'bidding');
  const result = cohostBids(4) as { ok: boolean; result?: string };
  assert.match(result.result ?? '', /Nobody can beat \$4/);
  assert.equal(state().phase, 'bidding', 'not sold inside the move');
  assert.deepEqual(state().highBid, { by: 'cohost', amount: 4 });
  wait(2600); // the line, and a beat for the creator to take it in
  assert.equal(state().phase, 'sold');
  // Told how to answer a bid, the cohost is sometimes told to jump.
  const targets = new Set<number>();
  for (let i = 0; i < 60; i++) {
    const fresh = play();
    fresh.game.onAction({ kind: 'bid', amount: 2 });
    const to = /(?:Go|Jump) to \$(\d+)/.exec(fresh.cues.at(-1) ?? '');
    if (to) targets.add(Number(to[1]));
  }
  assert.ok(targets.has(3) && [...targets].some((n) => n > 3), [...targets].join(','));
});

test('a bid of the creator\'s that gets no answer is put to the cohost again, once, and the item waits for its answer', () => {
  const { game, state, cues, wait } = play();
  game.onCreatorSaid('One dollar.', Date.now());
  assert.deepEqual(state().highBid, { by: 'creator', amount: 1 });
  const before = cues.length;
  wait(4200);
  assert.match(cues.at(-1) ?? '', /Their \$1 on Item [A-D] is still standing and you have not answered it/);
  assert.equal(cues.length, before + 1);
  wait(1500); // five and a half seconds of quiet used to be a sale: it has only just been asked
  assert.equal(state().phase, 'bidding');
  assert.equal(cues.length, before + 1, 'asked once for one bid');
  wait(4000);
  assert.equal(state().phase, 'sold', 'no answer still means it goes to them');
});

test('the cohost is told to fight for the item that would fill the creator\'s board and end the bidding', () => {
  const three: Deck = { ...deck, style: 'draft', slots: 3, items: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, name: `Item ${id.toUpperCase()}` })) };
  const { game, state, cues, wait } = play([], three);
  for (let item = 0; item < 2; item++) {
    game.onAction({ kind: 'bid', amount: 2 });
    for (let i = 0; i < 6 && state().itemNumber === item + 1; i++) wait(20_000);
  }
  assert.equal(state().players.creator.lineup.length, 2);
  assert.equal(state().phase, 'bidding');
  assert.match(cues.at(-1) ?? '', /their board is full, the bidding is over and you are handed whatever is left/);
});
