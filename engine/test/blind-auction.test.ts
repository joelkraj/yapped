import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuctionState, Deck } from '@yapped/shared';
import { createAsker } from '../src/cohost/chemistry.js';
import { createGame, type GameOptions, type Set } from '../src/game/game.js';
import { spokenByAVoice } from '../src/live/chain-voice.js';
import { MOVES_ON_JUDGE } from '../src/game/player.js';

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
function play(remembered: string[] = [], theDeck: Deck = deck, options: GameOptions = {}, extra: Partial<Set> = {}) {
  const table = seat(remembered, theDeck, options, extra);
  table.begin();
  return table;
}

/** The same game, set up and not yet started: for a test that has something to wait for first (what the cohost wants). */
function seat(remembered: string[] = [], theDeck: Deck = deck, options: GameOptions = {}, extra: Partial<Set> = {}) {
  const said: string[] = [];
  const read: string[] = [];
  const sounds: string[] = [];
  const cues: string[] = [];
  /** The cues that asked for a line, and the ones that were only told. */
  const asked: string[] = [];
  const told: string[] = [];
  const context: string[] = [];
  const interjections: string[] = [];
  /** What the cohost has said so far, as the game sees it. */
  const lines: string[] = ['Ready to lose?'];
  const talkingFor = { ms: 0 };
  const quiet = { ms: 60_000 };
  const set: Set = {
    announce: (text) => said.push(text),
    read: (text) => (read.push(text), 0),
    sound: (name) => sounds.push(name),
    cue: (text, respond) => void (cues.push(text), (respond ? asked : told).push(text)),
    inform: (text) => context.push(text),
    publish: () => undefined,
    recentLines: () => lines,
    interject: (text) => interjections.push(text),
    creatorTalkingFor: () => talkingFor.ms,
    quietFor: () => quiet.ms,
    pace: () => 1,
    judgeBid: async () => null,
    ...extra,
  };
  const game = createGame(theDeck, set, 'Gremlin', remembered, options);
  const begin = () => {
    game.start();
    ahead += 3000;
    game.tick(); // the opening line has had its moment, so the first item is read out
  };
  const state = () => game.state() as AuctionState;
  const cohostBids = (amount: number) => game.onCohostMove('place_bid', { amount }) as { ok: boolean; result?: string; reason?: string; mustSay?: string[] };
  /** Let the clock run on by this much, then give the producer a look. */
  const wait = (ms: number) => {
    ahead += ms;
    game.tick();
  };
  return { game, begin, state, said, read, sounds, cues, asked, told, context, interjections, lines, cohostBids, talkingFor, quiet, wait };
}

/** Run something with the dice fixed: every roll the same, or a list of rolls in turn (then 0.99, which deals nothing extra). */
function withDice<T>(rolls: number | number[], run: () => T): T {
  const real = Math.random;
  const left = Array.isArray(rolls) ? [...rolls] : null;
  Math.random = () => (left ? (left.shift() ?? 0.99) : (rolls as number));
  try {
    return run();
  } finally {
    Math.random = real;
  }
}
/** How many words a cue is. */
const words = (cue: string) => cue.trim().split(/\s+/).length;
/** Anything in a cue that could be said as written: quoted words. */
const quoted = (cue: string) => cue.match(/"[^"]+"/g) ?? [];
/**
 * The writers behind a game, answering at once: how much it wants each of the four test items (5 where
 * not given), with one reason for all of them, and notes to argue from for whatever item is asked about.
 */
const writers = (wants: Partial<Record<'A' | 'B' | 'C' | 'D', number>> = {}, why = 'it keeps the lights on') => ({
  think: async (system: string, user: string) => {
    if (/how much THIS player wants/.test(system)) return (['A', 'B', 'C', 'D'] as const).map((id) => `Item ${id} | ${wants[id] ?? 5} | ${why}`).join('\n');
    const name = /^Item: (.+)$/m.exec(user)?.[1];
    return name ? `FOR USE: use of ${name}\nFOR SCENE: scene for ${name}\nAGAINST LIMIT: catch of ${name}\nAGAINST STILL: gap in ${name}` : null;
  },
});
/** Let the writers' answers land: they are asked when the game is made, and the game does not wait for them. */
const settled = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve));
};
/** The two voices the creator plays against: one that hears the room and can only be asked, and a writer and a voice in a chain. */
const LIVE: GameOptions = { moveFirst: true, spokenMoves: true };
const CHAIN: GameOptions = { moveFirst: true, spokenMoves: true, chain: true };
/** The items in the order written, and a character for the wants writer to decide as. */
const inOrder: GameOptions = { order: ['a', 'b', 'c', 'd'], character: { who: 'Gremlin.', wants: {}, mood: null } };
/** What used to ride on every cue and is said once in the rules now, or not at all. */
const EVERY_TIME = /For your eyes only|Size:|Talk like a friend|This line:|What it is about|They can already see the price|has not been read out yet|If you give them credit|is all that is known about it: say nothing|One line, and leave it there|Give one honest take|These notes are only for/;

const money = (s: AuctionState, who: 'creator' | 'cohost') => s.players[who].budget + s.players[who].lineup.reduce((sum, slot) => sum + slot.price, 0);

test('the reader names the first item and nothing else, and bidding is open to whoever speaks first', () => {
  const { state, read, said } = play();
  assert.equal(state().phase, 'bidding');
  assert.equal(state().itemNumber, 1);
  assert.equal(state().highBid, null);
  assert.equal(read.length, 1);
  // (The game is folded into the naming of the first thing, the way the moderator of the reference
  // Shorts opens: 65 of 80 open on it. A deck with no word for what it builds says "build".)
  assert.match(read[0]!, /^The first thing going in your build is Item [A-D]\.$/);
  assert.deepEqual(said, [], 'the producer says nothing on screen');
});

test('the reader names the game with the first thing, from the deck\'s own title, and the next thing plainly; a secret category is read the way the muted drafts\' host reads it', () => {
  const titled = play([], { ...bunker, title: 'Build your doomsday bunker' }, { order: ['a', 'b', 'c', 'd'] });
  // (A thing's article sits in lower case in the middle of the reader's sentence; nothing else is touched.)
  assert.equal(titled.read[0], 'The first thing going in your doomsday bunker is a doctor.');
  titled.game.onAction({ kind: 'bid', amount: 1 });
  titled.game.onAction({ kind: 'sold' });
  for (let i = 0; i < 3 && titled.read.length < 2; i++) titled.wait(20_000);
  assert.equal(titled.read[1], 'The next thing is Wi-Fi.');
  for (const line of titled.read) assert.ok(titled.game.lines.includes(line), line);
  // ("Next up is" in 42 of his 64 item reads, "First up is" in 6.)
  const mystery = play([], { ...bunker, style: 'draft', secret: true }, { order: ['a', 'b', 'c', 'd'] });
  assert.equal(mystery.read[0], 'First up is a doctor.');
  mystery.game.onAction({ kind: 'bid', amount: 1 });
  mystery.game.onAction({ kind: 'sold' });
  for (let i = 0; i < 3 && mystery.read.length < 2; i++) mystery.wait(20_000);
  assert.equal(mystery.read[1], 'Next up is Wi-Fi.');
  for (const line of mystery.read) assert.ok(mystery.game.lines.includes(line), line);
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
    if (/Open at/.test(cues.at(-1) ?? '')) continue;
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
  for (let i = 0; i < 60; i++) if (/Open at/.test(play().cues.at(-1) ?? '')) jumped += 1;
  assert.ok(jumped > 10 && jumped < 50, `went first on ${jumped} of 60`);
});

test('when both players decline the opening of a draft item the cohost is told to open at a dollar, once; with the category a secret the item is set aside, once', () => {
  const draftDeck: Deck = { ...deck, style: 'draft' };
  for (const secret of [false, true]) {
    for (const first of ['creator', 'cohost'] as const) {
      const { game, state, sounds, asked } = withDice(0.99, () => play([], { ...draftDeck, secret }));
      const second = first === 'creator' ? 'cohost' : 'creator';
      const pass = (player: typeof first) => game.onSpokenTurn!(player, player === 'creator' ? "I'm gonna pass." : 'Nah, all yours.', Date.now());
      pass(first);
      pass(first);
      assert.equal(state().phase, 'bidding');
      const before = asked.length;
      withDice(0.99, () => {
        pass(second);
        pass(second);
      });
      assert.deepEqual(sounds, []);
      assert.deepEqual(state().players.creator, { budget: 20, lineup: [] });
      assert.deepEqual(state().players.cohost, { budget: 20, lineup: [] });
      if (secret) {
        assert.equal(state().phase, 'sold');
        assert.equal(state().unsold.length, 1);
        assert.equal(state().lastResult, null);
        continue;
      }
      // A build-off: nothing goes unbid. (No reference Short of 80 sets a thing aside; 5 of 31 real items were.)
      assert.equal(state().phase, 'bidding');
      assert.equal(state().unsold.length, 0);
      assert.deepEqual(asked.slice(before).map((cue) => cue.replace(/Item [A-D]/, 'Item')), ['Nobody has bid on Item. Nothing goes unbid: open at one dollar.']);
    }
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

test('a bid nobody answers wins the item, after the cohost has kept them company while they think', () => {
  const { state, cohostBids, wait, sounds, cues } = play();
  cohostBids(2);
  // (It leaned on them at 3 s and the thing went at 5 s: 4 of 6 such lines landed on the creator's own
  // move. Now 5 s and 8 s, moved together, since the sale is looked at first.)
  wait(4900);
  assert.doesNotMatch(cues.at(-1) ?? '', /They are thinking/);
  withDice(0.5, () => wait(200));
  assert.equal(state().phase, 'bidding');
  assert.match(cues.at(-1) ?? '', /^They are thinking about your \$2 on Item [A-D]\. [A-Z][^.]+, in five words or fewer\. No bid from you\.$/);
  wait(2800);
  assert.equal(state().phase, 'bidding');
  wait(200);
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

test('nothing goes unbid in a build-off: the cohost is told to open at a dollar, pushed once more, and only as a backstop is the thing set aside', () => {
  // (In the reference Shorts somebody always opens, usually at a dollar, and no Short of 80 sets a
  // thing aside; 5 of 31 real items here went unbid and were set aside in silence.)
  const spoke = { at: 0 };
  const table = withDice(0.9, () => play([], deck, LIVE, { spokeAt: () => spoke.at }));
  const { state, asked, wait, sounds } = table;
  const name = state().current!.name;
  // It has not made its sound about the thing: told after five seconds of nobody bidding.
  withDice(0.9, () => wait(4900));
  assert.ok(!asked.some((cue) => /Nobody has bid/.test(cue)));
  withDice(0.9, () => wait(200));
  assert.equal(asked.at(-1), `Nobody has bid on ${name}. Nothing goes unbid: open at one dollar.`);
  assert.doesNotMatch(asked.at(-1)!, /disgust|leave it|If you want it/);
  assert.equal(table.game.expectsCohostMove!(), true, 'its next line is the opener: a move, not to be cut off');
  // Still nothing: pushed once more, fourteen seconds after the thing was read.
  wait(8800);
  assert.equal(asked.filter((cue) => /has no bid|Nobody has bid/.test(cue)).length, 1);
  wait(200);
  assert.equal(asked.at(-1), `${name} still has no bid. Open at one dollar: say the number and "dollar", nothing else.`);
  // And only twenty-eight seconds in is it set aside, so that a game cannot hang on it.
  wait(13_800);
  assert.equal(state().phase, 'bidding');
  wait(200);
  assert.equal(state().phase, 'sold');
  assert.equal(state().lastResult, null);
  assert.equal(state().unsold.length, 1);
  assert.deepEqual(sounds, []);

  // When it has made its sound about the thing, the quiet after is the creator thinking: seven seconds.
  const sounded = withDice(0.9, () => play([], deck, LIVE, { spokeAt: () => spoke.at }));
  spoke.at = Date.now() + 1;
  withDice(0.9, () => sounded.wait(6900));
  assert.ok(!sounded.asked.some((cue) => /Nobody has bid/.test(cue)));
  withDice(0.9, () => sounded.wait(200));
  assert.match(sounded.asked.at(-1) ?? '', /^Nobody has bid on Item [A-D]\. Nothing goes unbid: open at one dollar\.$/);

  // A chain's voice is handed the two words when it is pushed, and its line is read like any other.
  const handed: string[] = [];
  const chain = withDice(0.9, () => play([], deck, CHAIN, { say: (line) => (handed.push(line), true) }));
  withDice(0.9, () => chain.wait(5100));
  assert.match(chain.asked.at(-1) ?? '', /Nothing goes unbid: open at one dollar\.$/);
  chain.wait(9000);
  assert.deepEqual(handed, ['One dollar.']);
  assert.deepEqual(chain.game.onCohostSentence!('One dollar.'), { moved: 'one' });
  assert.deepEqual(chain.state().highBid, { by: 'cohost', amount: 1 });
  // Nobody wanted it, so nothing is said to lean on them, and it goes as any unanswered bid does.
  const before = chain.asked.length;
  withDice(0.5, () => chain.wait(4900));
  assert.equal(chain.state().phase, 'bidding');
  withDice(0.99, () => chain.wait(200));
  assert.equal(chain.state().phase, 'sold');
  assert.ok(!chain.asked.slice(before).some((cue) => /They are thinking/.test(cue)));

  // With the category a secret nobody opening is met with an opener (zero on a thing it scores 4 or
  // less), never with words of disgust; a thing still unbid after that is set aside.
  const mystery = withDice(0.9, () => play([], { ...deck, style: 'draft', secret: true }, CHAIN));
  withDice(0.9, () => mystery.wait(7100));
  assert.match(mystery.asked.at(-1) ?? '', /^Nobody has bid on Item [A-D] yet\. Open at five: the number alone\.$/);
  mystery.wait(7000);
  assert.equal(mystery.state().phase, 'sold');
  assert.equal(mystery.state().unsold.length, 1);
});

test('a dollar opener on a thing it did not want, that they do not answer, sells to it and it is stuck; once, in one game in three, it first offers them a dollar to take the thing', async () => {
  const stuck = await afterSale(LIVE, { A: 2 });
  withDice(0.9, () => stuck.wait(7100));
  assert.equal(stuck.asked.at(-1), 'Nobody has bid on Item A. Nothing goes unbid: open at one dollar.');
  assert.deepEqual(stuck.it('One dollar.'), { moved: 'one' });
  withDice(0.99, () => stuck.wait(5100));
  assert.equal(stuck.state().phase, 'sold');
  assert.equal(stuck.asked.at(-1), 'Item A went to you for $1. Nobody fought you for it and you did not want it either. Five words or fewer about being stuck with it, or a shrug.');

  // The joke is talk, and one ask: the opener follows with the push.
  const joke = await afterSale(LIVE);
  withDice(0.1, () => joke.wait(7100));
  assert.equal(joke.asked.at(-1), 'Nobody has bid on Item A. Offer them a dollar of your own to take it, as a joke, in six words or fewer.');
  assert.equal(joke.it("I'll pay you a dollar to take it."), null);
  assert.equal(joke.state().highBid, null);
  joke.wait(7000);
  assert.equal(joke.asked.at(-1), 'Item A still has no bid. Open at one dollar: say the number and "dollar", nothing else.');
  // Once a game: the next thing nobody bids on gets the plain telling, whatever the dice.
  joke.it('One dollar.');
  withDice(0.99, () => joke.wait(5100));
  joke.next();
  assert.equal(joke.state().itemNumber, 2);
  withDice(0.1, () => joke.wait(7100));
  assert.equal(joke.asked.at(-1), 'Nobody has bid on Item B. Nothing goes unbid: open at one dollar.');
});

/**
 * A build-off in which the creator spends everything on the first thing, so that the other three are
 * handed out: two to the cohost (it has fewer, and then more money), the last to the creator. `ending`
 * is the dice for whether the creator's hand-out is teased and for the form the last beat takes (as a
 * list: the first roll is the tease, the second the form).
 */
function handedOut(ending: number | number[], options: GameOptions = {}, extra: Partial<Set> = {}) {
  const table = withDice(0.99, () => play([], bunker, { order: ['a', 'b', 'c', 'd'], creatorName: 'Joel', ...options }, extra));
  table.game.onAction({ kind: 'bid', amount: 20 }); // the cohost cannot beat it: it says so, and then the thing is theirs
  table.wait(4100);
  // (The reader's wait after their win, and then one leftover for each look the producer takes.)
  withDice(ending, () => {
    for (let i = 0; i < 12 && table.state().phase !== 'finished'; i++) table.wait(3000);
  });
  return table;
}

test('when a player runs out of money the reader hands out the rest one at a time, by name, and each gets its moment', () => {
  const { game, state, read, cues, asked, told, said } = handedOut(0.99);
  const s = state();
  assert.equal(s.phase, 'finished');
  // (One line covered all of it, "The rest get handed out.", and named nothing: the creator was handed a
  // home cinema and a basketball court without a word. 18 hand-outs in 15 reference Shorts, each named.)
  assert.deepEqual(read.slice(-4), ['Wi-Fi goes to Gremlin.', 'A hot tub goes to Gremlin.', 'A generator goes to Joel.', "That's the auction."]);
  for (const line of read) assert.ok(game.lines.includes(line), `"${line}" was not prepared`);
  assert.ok(!read.includes('The rest get handed out.') && !game.lines.includes('The rest get handed out.'));
  // Each one left goes to whoever has fewer, and on a tie to whoever has more money: so it ends two each.
  assert.deepEqual(s.players.cohost.lineup.map((slot) => slot.price), [0, 0]);
  assert.deepEqual(s.players.creator.lineup.map((slot) => slot.price), [20, 0]);
  assert.equal(money(s, 'creator'), 20);
  assert.equal(money(s, 'cohost'), 20);
  // Why the bidding has stopped is shown to the creator, not said.
  assert.deepEqual(said, ['Gremlin could not beat $20 with $20 left.', 'You are out of money, so what is left is handed out.']);
  // Handed to the cohost: one line of five words on what the thing does for its build, the card with
  // the thing (a leftover has never been put to it before). The first says the bidding is over. (The
  // second is its second opinion asked for in the game: asked as one, see the test of the hedge.)
  const mine = asked.filter((cue) => /The reader just handed you/.test(cue));
  assert.deepEqual(mine, [
    'The bidding is over. The reader just handed you Wi-Fi (Works. Nobody else is online). Five words or fewer on what it does or does not do for your build, as a reaction to the thing.',
    'The reader just handed you A hot tub (Uses most of the water). Five words or fewer on what it does or does not do for your build, as a reaction to the thing, as your opinion ("I think" or "I feel like").',
  ]);
  // Handed to the creator: the cohost is told, and one time in two asked for a tease (a laugh only on a
  // chain, whose voice makes the sound: Gemini said "Hahaha." as a word).
  assert.ok(told.includes('They were handed A generator.'));
  const teased = handedOut(0.1);
  assert.ok(teased.asked.includes('They were handed A generator. Tease them about it in five words or fewer.'));
  const chained = handedOut(0.1, { moveFirst: true, spokenMoves: true, chain: true });
  assert.ok(chained.asked.includes('They were handed A generator. Tease them about it in five words or fewer, or laugh.'), chained.asked.join('\n'));
  // Nothing in any of it can be said back as a line, and nothing asks who built it better.
  for (const cue of [...cues, ...teased.cues].filter((one) => /handed/.test(one))) {
    assert.deepEqual(quoted(cue).filter((said) => !['"I think"', '"I feel like"'].includes(said)), [], cue);
    assert.ok(words(cue) <= 45, cue);
  }
  assert.ok(![...read, ...cues, ...teased.read, ...teased.cues].some((line) => /built it better|belongs with the viewers|comments/i.test(line)));
});

test('handed a thing, the cohost reacts to the thing as part of its build, never with how much it wanted it, and a channel with no name set is "you"', async () => {
  const table = seat([], bunker, { order: ['a', 'b', 'c', 'd'], character: inOrder.character! }, {
    think: async (system: string) => (/how much THIS player wants/.test(system) ? 'A doctor | 5 | x\nWi-Fi | 2 | x\nA hot tub | 9 | x\nA generator | 5 | x' : null),
  });
  await settled();
  withDice(0.99, () => table.begin());
  table.game.onAction({ kind: 'bid', amount: 20 });
  table.wait(4100);
  withDice(0.99, () => {
    for (let i = 0; i < 12 && table.state().phase !== 'finished'; i++) table.wait(3000);
  });
  // (It was dealt how much it had wanted the thing, and said the label: "I've wanted this all along." of
  // the food supply, auction-gemini-scripted 126.2, 2026-11-25. A thing it did not want and one it
  // wanted badly get the same ask now.)
  const mine = table.asked.filter((cue) => /The reader just handed you/.test(cue));
  assert.match(mine[0]!, /handed you Wi-Fi \(Works\. Nobody else is online\)\. Five words or fewer on what it does or does not do for your build, as a reaction to the thing\.$/);
  assert.match(mine[1]!, /handed you A hot tub \(Uses most of the water\)\. Five words or fewer on what it does or does not do for your build, as a reaction to the thing/);
  for (const cue of mine) assert.doesNotMatch(cue, /did not want|wanted it|will do/);
  assert.equal(table.read.at(-2), 'A generator goes to you.');
  assert.ok(table.game.lines.includes('A generator goes to you.') && table.game.lines.includes('A generator goes to Gremlin.'));
});

test('the next leftover waits for the two of them to go quiet, and for a line the cohost was asked for to begin', () => {
  const spoke = { at: 0 };
  const table = withDice(0.99, () => play([], bunker, { order: ['a', 'b', 'c', 'd'], creatorName: 'Joel' }, { spokeAt: () => spoke.at }));
  const { game, read, quiet, wait } = table;
  game.onAction({ kind: 'bid', amount: 20 });
  wait(4100);
  for (let i = 0; i < 6 && !read.some((line) => / goes to /.test(line)); i++) withDice(0.99, () => wait(3000));
  assert.equal(read.at(-1), 'Wi-Fi goes to Gremlin.');
  // It was asked for a line about that and has not begun it: the quiet does not count yet.
  wait(3900);
  assert.equal(read.at(-1), 'Wi-Fi goes to Gremlin.');
  // It has said its line. Then two and a half seconds of nobody talking.
  spoke.at = Date.now();
  quiet.ms = 2400;
  wait(100);
  assert.equal(read.at(-1), 'Wi-Fi goes to Gremlin.');
  quiet.ms = 2600;
  wait(100);
  assert.equal(read.at(-1), 'A hot tub goes to Gremlin.');
  // They are still going about that one: the reader waits, past eight seconds takes the first breath,
  // and only reads over them a good while after that.
  spoke.at = Date.now();
  quiet.ms = 0;
  wait(7900);
  quiet.ms = 700;
  wait(50);
  assert.equal(read.at(-1), 'A hot tub goes to Gremlin.');
  quiet.ms = 0;
  wait(100);
  assert.equal(read.at(-1), 'A hot tub goes to Gremlin.');
  quiet.ms = 700;
  withDice(0.99, () => wait(100));
  assert.equal(read.at(-1), 'A generator goes to Joel.');
  // The button for the next thing hands the next one over, or ends the game: nothing is lost.
  game.onAction({ kind: 'next' });
  assert.equal(read.at(-1), "That's the auction.");
  assert.equal(table.state().phase, 'finished');
  assert.equal(table.state().players.creator.lineup.length + table.state().players.cohost.lineup.length, 4);

  // Asked for the next one out loud, the reader takes the first breath, a second on.
  const asking = withDice(0.99, () => play([], bunker, { order: ['a', 'b', 'c', 'd'], creatorName: 'Joel' }));
  asking.game.onAction({ kind: 'bid', amount: 20 });
  asking.wait(4100);
  withDice(0.99, () => asking.wait(3000));
  assert.equal(asking.read.at(-1), 'Wi-Fi goes to Gremlin.');
  asking.quiet.ms = 0;
  asking.wait(500);
  asking.game.onCreatorSaid('All right, next one.', Date.now());
  asking.quiet.ms = 600;
  asking.wait(900);
  assert.equal(asking.read.at(-1), 'Wi-Fi goes to Gremlin.');
  asking.wait(200);
  assert.equal(asking.read.at(-1), 'A hot tub goes to Gremlin.');
});

test('the last beat of a build-off is dealt in two forms, by name and with nothing quoted: a claim, or a tease about one thing of theirs; never nothing new', async () => {
  const facts = 'The auction is over. You own: Wi-Fi, A hot tub. They own: A doctor, A generator.';
  // Half the games it claims the game. (Every scripted game after 25 November ended on the line the
  // old cue quoted, "I think I won.")
  const claim = handedOut(0.1);
  assert.equal(claim.asked.at(-1), `${facts} One line, eight words or fewer, starting with "I": that you won. No reasons and no question.`);
  // The other half it teases one thing on their board, the one it wanted least, with that thing's card.
  const tease = handedOut(0.5);
  assert.equal(tease.asked.at(-1), `${facts} One line, eight words or fewer, about ONE thing on their board, A doctor (A real one, with a full kit), as a joke about living with it. No verdict.`);
  // Its line about the last thing handed out is never left as its last: the reader's closing line
  // always comes after it, and the game ended on the reader (auction-sonnet-scripted 139.0, 2026-11-25).
  // So it is asked for a last line after the reader's, whatever it was asked before.
  const reacted = handedOut([0.1, 0.99]);
  assert.match(reacted.asked.at(-2) ?? '', /^They were handed A generator\. Tease them about it/);
  assert.match(reacted.asked.at(-1) ?? '', /^The auction is over\. .* that you won\. No reasons and no question\.$/);
  assert.deepEqual(reacted.context, []);
  const unasked = handedOut(0.99);
  assert.match(unasked.asked.at(-1) ?? '', /^The auction is over\. .* that you won\. No reasons and no question\.$/);
  assert.deepEqual(unasked.context, []);
  for (const table of [claim, tease, reacted]) {
    assert.equal(table.read.at(-1), "That's the auction.");
    assert.deepEqual(table.sounds.slice(-1), ['reveal']);
    const last = table.asked.at(-1) ?? '';
    assert.ok(words(last) <= 60, `${words(last)} words`);
    assert.ok(quoted(last).every((said) => said === '"I"'), last);
    assert.doesNotMatch(last, /Private notes|Call it the way players do|If they claim it too|keep your vote|argue/);
  }
  // Plainly out-built, by what it wanted of each thing itself: it owns it, whatever the dice (the
  // creator's decision of 2026-11-25: plainly lost is said in one line and meant).
  const beaten = seat([], deck, inOrder, writers({ A: 9, B: 9, C: 2, D: 2 }));
  await settled();
  withDice(0.99, () => {
    beaten.begin();
    for (let item = 0; item < 4; item++) {
      if (item < 2) beaten.game.onAction({ kind: 'bid', amount: 1 });
      else beaten.cohostBids(1);
      beaten.game.onAction({ kind: 'sold' });
      for (let i = 0; i < 4 && beaten.state().itemNumber === item + 1 && beaten.state().phase !== 'finished'; i++) beaten.wait(20_000);
    }
    for (let i = 0; i < 4 && beaten.state().phase !== 'finished'; i++) beaten.wait(20_000);
  });
  assert.equal(beaten.asked.at(-1), 'The auction is over. You own: Item C, Item D. They own: Item A, Item B. One line, eight words or fewer, starting with "I": they out-built you, and you mean it. No excuse, no reasons and no question.');
  // After the game, a thing on a board that they name gets its card back, once, with no line asked for.
  const before = tease.asked.length;
  tease.game.onCreatorSaid('My doctor would keep you alive down there.', Date.now());
  tease.game.onCreatorSaid('My doctor would keep you alive.', Date.now() + 1);
  assert.deepEqual(tease.context, ['All that is known about A doctor: A real one, with a full kit.']);
  assert.equal(tease.asked.length, before);
});

test('a thing the creator walks away from with the button is still set aside, and is handed out by name when the items run out', () => {
  const { game, state, read, wait } = withDice(0.99, () => play([], deck, { creatorName: 'Joel' }));
  withDice(0.99, () => {
    for (let i = 0; i < 20 && state().phase !== 'finished'; i++) {
      if (state().phase === 'bidding') game.onAction({ kind: 'sold' });
      wait(20_000);
    }
  });
  const s = state();
  assert.equal(s.phase, 'finished');
  assert.equal(s.unsold.length, 0);
  assert.equal(s.players.creator.lineup.length, 2);
  assert.equal(s.players.cohost.lineup.length, 2);
  assert.equal(read.filter((line) => /^Item [A-D] goes to (?:Joel|Gremlin)\.$/.test(line)).length, 4);
  assert.equal(read.at(-1), "That's the auction.");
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
    wait(4100); // the cohost cannot beat it, and has had the time to say so
    // (In a build-off the one thing left is handed out by name first; the dice deal a claim to end on.)
    withDice(0.1, () => {
      for (let i = 0; i < 4 && state().phase !== 'finished'; i++) wait(20_000);
    });
    assert.equal(state().phase, 'finished');
    const reveal = cues.at(-1) ?? '';
    if (secret) {
      // (The category is out, and one reaction to one pick is asked for, no more: the 255-word cue asked
      // for the reaction, a comparison of theories and a verdict at once. With no judge to name the
      // picks, both boards go by name. The read-back and the last line follow: see the tests below.)
      // (With no category words since 2026-11-25: the reveal line set the pattern the read-back copied.)
      assert.match(reveal, /^The category is out: a twelve-hour elevator ride\. You own: (?:Your ex|A lift repairman)\. They own: (?:Your ex|A lift repairman)\. One reaction, six words or fewer, about ONE pick: your best one for this, or their worst\. No category words, no verdict, no theory, no reasons\.$/);
      assert.doesNotMatch(reveal, /Compare your actual guess|say you won|Let the reveal land/);
      // (The two claims were quoted in it, and every scripted game ended on the first, word for word.)
      assert.deepEqual(quoted(reveal), []);
    } else assert.match(reveal, /^The auction is over\. You own: .+\. They own: .+\. One line, eight words or fewer, starting with "I": that you won\. No reasons and no question\.$/);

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
  // Three items, each of them handed to either player by name, and the closing line.
  assert.equal(game.lines.length, 3 + 3 * 2 + 1);
  // With the category a secret: three items; seven lines a thing for handing it out or reading it back
  // on either board; whose list is done, for each of them; a price from five dollars to twenty; the category.
  assert.equal(play([], { ...deck, itemsPerGame: 3, style: 'draft', secret: true }).game.lines.length, 3 + 3 * 7 + 2 + 16 + 1);
});

test('undo takes back the last bid', () => {
  const { game, state } = play();
  game.onAction({ kind: 'bid', amount: 2 });
  game.onAction({ kind: 'bid', amount: 5 });
  game.onAction({ kind: 'undo' });
  assert.equal(state().highBid?.amount, 2);
});

test('once the cohost is bidding, it is told not to run the item down', () => {
  const { game, cohostBids } = play();
  // In the result of its own bid, where a voice that calls its bids has it in front of it...
  assert.match(cohostBids(3).result ?? '', /You are in on Item [A-D] now, so you want it: do not run it down while you are bidding on it\./);
  // ...and once in the rules for every voice, not again on every order to answer a bid (seven a game).
  assert.match(game.rules, /If you bid on something, you want it or are bluffing to raise the price: do not call it junk while you are fighting for it\./);
});

test('a bid past what the item is worth tells the cohost to give it up, and the price it may say with it is the standing one, in words', () => {
  const { game, cues } = play();
  game.onAction({ kind: 'bid', amount: 17 });
  assert.match(cues.at(-1) ?? '', /give it up unless you love it/);
  // (It used to be told to leave the price on the board, by the code that accepts the right price:
  // a third of the reference give-ups carry it, "Take it for five.")
  assert.match(cues.at(-1) ?? '', /give it up: "Take it\.", now and then with the price \("Take it for seventeen\."\) or four words of why/);
  assert.doesNotMatch(cues.at(-1) ?? '', /Leave the price on the board|For your eyes only/);
  assert.match(cues.at(-1) ?? '', /^Their \$17 on Item [A-D] is the high bid\. You have \$20\. /);
});

test('what the creator says that is not a bid is handed to the cohost to answer', () => {
  const { game, cues, cohostBids } = play();
  game.onCreatorSaid('Oh my god, you are so annoying.', Date.now());
  // (It rides on the next line the cohost is asked for: here, its line about a thing it has just won.)
  withDice(0.99, () => {
    cohostBids(3);
    game.onAction({ kind: 'let-go' });
  });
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

test('being told it is wrong gets one plain line back or the point given up, and ordinary talk is not an argument', () => {
  const { game, cues, told } = play();
  game.onCreatorSaid("No, he's dead. He died.", Date.now());
  // (No order to answer the exact reason they gave, and nothing to press them on: 31 of its 146
  // lines that were not a bid gave a point up and came straight back, a "but" in 11.)
  assert.equal(cues.at(-1), 'They pushed back: "No, he\'s dead. He died.". One plain line back, five words or so. Or, if they are right, say so in six words or fewer with no "but" in the line.');
  assert.ok(told.includes(cues.at(-1)!), 'a note for its answer, not a second line asked for');
  const before = cues.length;
  game.onCreatorSaid('Alright, bring on the first item.', Date.now() + 1);
  // A bare "not" or "isn't" used to count, and so did a "no" in the middle of a sentence.
  game.onCreatorSaid("That is not what I meant, it isn't even cold.", Date.now() + 2);
  game.onCreatorSaid('There is no food in there at all.', Date.now() + 3);
  assert.equal(cues.length, before, 'ordinary talk is not an argument');
});

test('a line aimed at the cohost itself is never a pushback on a thing, and the point is given up only on a point about a thing', () => {
  // (2026-11-25, auction-haiku-scripted 34.0: "Honestly you're trash at this, nobody asked, so shut the
  // hell up, Gremlin." matched "trash", and the note's "if they are right, say so" rode with the roast:
  // "Yeah, okay, you got me." The creator's decision: a real insult gets a roast back. That is the session's.)
  const { game, cues } = withDice(0.99, () => play([], bunker, { order: ['a', 'b', 'c', 'd'] }));
  game.onAction({ kind: 'bid', amount: 3 });
  game.onAction({ kind: 'sold' });
  const before = cues.length;
  for (const [at, shot] of [
    "Honestly you're trash at this, nobody asked, so shut the hell up, Gremlin.",
    'No, you suck at this game, Gremlin.',
    "Nah, you're just a robot, come on.",
    'Come on, you are so stupid, Gremlin.',
  ].entries()) {
    game.onCreatorSaid(shot, Date.now() + at * 10_000);
    assert.ok(!cues.slice(before).some((cue) => /pushed back/.test(cue)), shot);
  }
  // A pushback aimed at it, and not at a thing: one plain line back, and nothing that gives in.
  const aimed = withDice(0.99, () => play([], bunker, { order: ['a', 'b', 'c', 'd'] }));
  aimed.game.onAction({ kind: 'bid', amount: 3 });
  aimed.game.onAction({ kind: 'sold' });
  aimed.game.onCreatorSaid("Nah, you're wrong about that, buddy.", Date.now());
  assert.match(aimed.cues.at(-1) ?? '', /^They pushed back on A doctor: .* five words or so\.$/);
  assert.doesNotMatch(aimed.cues.at(-1) ?? '', /if they are right/);
  // A point about the thing, by its name, may be right: it can give them that.
  const named = withDice(0.99, () => play([], bunker, { order: ['a', 'b', 'c', 'd'] }));
  named.game.onAction({ kind: 'bid', amount: 3 });
  named.game.onAction({ kind: 'sold' });
  named.game.onCreatorSaid("No, you're wrong, the doctor is the best thing here.", Date.now());
  assert.match(named.cues.at(-1) ?? '', /Or, if they are right, say so in six words or fewer/);
});

test('the mystery draft has a hunch said in passing, not a certain theory, and a straight answer when asked what the draft is', () => {
  const mystery = play([], { ...deck, title: 'Mystery $20 draft', style: 'draft', secret: true });
  // (The rule quoted a sure theory, "It is definitely cars.", and asked for one held to and confidently
  // wrong: 10 of its 10 category lines were flat-certain. In the muted drafts 9 of 20 are hedged and 4 asked.)
  assert.match(mystery.game.rules, /- THE CATEGORY IS A SECRET until the reader says it at the very end; the viewers can see it and you two cannot\. You have a hunch about what this draft is for, and it changes as things come up\. A hunch is said in passing: ten words or fewer, in the same breath as a reaction or a number, and about half the time as a maybe or a question\./);
  assert.match(mystery.game.rules, /Nobody is right or wrong about the category until the reader says it: with their hunch you steal it or name the one thing that does not fit, in one line, and bid\./);
  assert.match(mystery.game.rules, /- When they ask what you think this draft is, answer at once with your current hunch and the thing it comes from, in one line\. Before anything has been read you have no idea: say so in five words or fewer\. Never dodge the question\./);
  assert.doesNotMatch(mystery.game.rules, /definitely|confidently wrong|sure of yourself|category theory as a guess|just bid|first one read/);
  assert.match(mystery.game.rules, /credit is earned by something concrete they just did/);

  const buildOff = play();
  assert.doesNotMatch(buildOff.game.rules, /THE CATEGORY IS A SECRET|hunch|category theory as a guess/);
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
  wait(20_000); // it is told that nothing goes unbid...
  wait(7000); // ...pushed once more...
  assert.equal(state().phase, 'bidding');
  wait(7000); // ...and only then, with still no bid, is the item set aside
  assert.equal(state().phase, 'sold', 'nobody bid, so it was set aside');
  assert.equal(state().unsold.length, 1);
});

test('with the cohost reading, it is the one who hands out what is left', () => {
  const { game, state, read, cues, wait } = play([], deck, { cohostReads: true });
  wait(3000);
  game.onAction({ kind: 'bid', amount: 20 });
  wait(4100); // it cannot beat that, and has had the time to say so
  wait(20_000);
  assert.equal(state().phase, 'finished');
  assert.deepEqual(read, []);
  assert.match(cues.at(-1) ?? '', /you are the one reading it out/);
  assert.match(cues.at(-1) ?? '', /So you get/);
});

test('while the creator thinks about its bid the cohost keeps them company, once: never hurrying them, never over their voice, and one time in six not at all', () => {
  const lean = /^They are thinking about your \$2 on Item [A-D]\. ([A-Z][^.]+), in five words or fewer\. No bid from you\.$/;
  const { cues, cohostBids, wait } = play();
  cohostBids(2);
  const before = cues.length;
  withDice(0.5, () => wait(5100));
  wait(300);
  assert.equal(cues.slice(before).filter((cue) => lean.test(cue)).length, 1);
  // What it is asked to say: company, and one ask. (Two of the six that were dealt hurried them, "ask
  // them straight whether they are in or out" and "beg them", against the creator's own rule; and half
  // of these cues said to lean on them and "Not a word about them" in one message.)
  const dealt = new Set<string>();
  let unsaid = 0;
  for (let i = 0; i < 150; i++) {
    const table = play();
    table.cohostBids(2);
    const sent = table.cues.length;
    table.wait(5100);
    if (table.cues.length === sent) {
      unsaid += 1;
      continue;
    }
    const cue = table.cues.at(-1) ?? '';
    assert.match(cue, lean);
    assert.doesNotMatch(cue, /in or out|beg|hurry|decide|Lean on them|Not a word|last time they went quiet/i);
    assert.ok(words(cue) <= 30, cue);
    dealt.add(lean.exec(cue)![1]!);
  }
  // (Company about the thing or itself only, 2026-11-25: what they are thinking, what it would cost them
  // and what else their money could buy are all aimed at their silence.)
  assert.deepEqual([...dealt].sort(), ['Say how much you want this one', 'Say what it does for your lineup, starting with "I"', 'Say what you will do with it once it is yours']);
  assert.ok(unsaid > 5 && unsaid < 55, `nothing said ${unsaid} times in 150`);
  // One time in six nothing is sent, and it is not tried again on that bid.
  const silent = play();
  silent.cohostBids(2);
  const sent = silent.cues.length;
  withDice(0.1, () => silent.wait(5100));
  silent.wait(1000);
  assert.equal(silent.cues.length, sent);
  // Not while the ears are on a line of theirs, or their microphone carried a voice in the last second and a half.
  const room = { busy: true, micQuiet: 60_000 };
  const kept: { text: string; when?: { stillTrue?: () => boolean } }[] = [];
  const heard = play([], deck, {}, { earsBusy: () => room.busy, micQuietFor: () => room.micQuiet, cue: (text, respond, _delay, when) => void (respond && kept.push({ text, ...(when ? { when } : {}) })) });
  heard.cohostBids(2);
  kept.length = 0;
  withDice(0.5, () => heard.wait(5100));
  assert.equal(kept.length, 0);
  room.busy = false;
  room.micQuiet = 1000;
  withDice(0.5, () => heard.wait(100));
  assert.equal(kept.length, 0);
  room.micQuiet = 5000;
  withDice(0.5, () => heard.wait(100));
  assert.match(kept.at(-1)?.text ?? '', lean);
  // It was worded when it was queued and may wait out their microphone: if they have made a sound,
  // or the bid has moved, by the time it can leave, it is dropped unsent.
  const still = kept.at(-1)!.when!.stillTrue!;
  assert.equal(still(), true);
  room.micQuiet = 0;
  assert.equal(still(), false);
  room.micQuiet = 60_000;
  assert.equal(still(), true);
  heard.game.onCreatorSaid('Three.', Date.now());
  assert.equal(still(), false);
});

test('a creator who has passed on the opening is not leaned on, and the cohost\'s opener then goes as any unanswered bid does', async () => {
  const table = await afterSale(LIVE);
  table.they("I'll pass.");
  assert.match(table.asked.at(-1) ?? '', /^The creator does not want to open on Item A\. Open the bidding at \w+: say [^.]+\.$/);
  // (It was told it could pass as well, and then the thing was set aside.)
  assert.doesNotMatch(table.asked.at(-1) ?? '', /if you want it|If you would also pass/);
  table.it('Two.');
  const before = table.asked.length;
  withDice(0.5, () => table.wait(4900));
  assert.equal(table.state().phase, 'bidding');
  withDice(0.99, () => table.wait(200));
  assert.equal(table.state().phase, 'sold');
  assert.ok(!table.asked.slice(before).some((cue) => /They are thinking/.test(cue)));
  // "You go" hands over the opening and nothing more: they may still come in, so it waits the full eight seconds.
  table.next();
  table.they('You go.');
  table.it('Two.');
  withDice(0.5, () => table.wait(5100));
  assert.match(table.asked.at(-1) ?? '', /^They are thinking about your \$2 on Item B\./);
  table.wait(2800);
  assert.equal(table.state().phase, 'bidding');
  withDice(0.99, () => table.wait(200));
  assert.equal(table.state().phase, 'sold');
});

test('asked for time on its bid, the thing does not go and nothing leans on them until they speak again, and the backstop still stands', async () => {
  // (2026-11-25: Black Widow went at the cohost's $2 eight seconds after "Hmm, let me think about this".)
  const table = await afterSale(LIVE);
  table.they("I'll pass.");
  table.it('Two.');
  withDice(0.99, () => table.wait(5200));
  assert.equal(table.state().phase, 'sold');
  table.next();
  table.they('You go.');
  table.it('Two.');
  table.wait(1000);
  table.they('Hmm. Let me think.');
  const before = table.asked.length;
  withDice(0.5, () => table.wait(30_000));
  assert.equal(table.state().phase, 'bidding');
  assert.ok(!table.asked.slice(before).some((cue) => /They are thinking/.test(cue)));
  // Their next line lets it go on as before: unanswered, it is the cohost's.
  table.they('Yeah, I do not know about this.');
  withDice(0.99, () => table.wait(9000));
  assert.equal(table.state().phase, 'sold');
  // A game cannot hang on it: a minute after the bid it goes whatever was asked.
  table.next();
  table.they('You go.');
  table.it('Two.');
  table.they('Hold on.');
  withDice(0.5, () => table.wait(55_000));
  assert.equal(table.state().phase, 'bidding');
  withDice(0.5, () => table.wait(8000));
  assert.equal(table.state().phase, 'sold');
});

test('how a bid is said is dealt from a pack of fourteen in the reference proportions: mostly bare, "I\'ll go" on five, a reason on one', () => {
  const { game, asked } = play();
  const pack: string[] = [];
  for (let amount = 1; amount <= 14; amount++) {
    game.onAction({ kind: 'bid', amount });
    pack.push(/call place_bid and (.+?)\. Or give it up/.exec(asked.at(-1) ?? '')?.[1] ?? '');
  }
  // (What is being done with the price is not a card in the pack: it is dealt from what has happened
  // on the item. See the test of that below.)
  const count = (form: string) => pack.filter((dealt) => dealt === form).length;
  assert.equal(pack.length, 14);
  assert.equal(count('say just the number'), 6);
  assert.equal(count('say the number and "dollars" or "bucks", nothing else'), 2);
  assert.equal(count('say "I\'ll go" and the number'), 4);
  assert.equal(count('say "I\'ll go" and the number and "bucks"'), 1);
  assert.equal(count('say the number and, in the same breath, why you need this one, in six words or fewer'), 1);
  // Their number thrown back in disbelief is 5 of 158 reference raises: it is not dealt at all.
  assert.ok(!pack.some((form) => /echo|disbelief|what they are up to|running you up|make them pay/.test(form)));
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
  // (Fifteen seconds: past twenty from the sale the reader takes the first breath, see NEXT_ITEM_AT_LATEST.)
  wait(15_000);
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
  // A hello and one thing of its own about the game, with no subject or shape dealt. (A dozen subjects
  // of trash talk were dealt, and came back nearly as written: "Joel, you panic every time a price goes
  // up, don't you?" None of 80 reference Shorts opens on trash talk.) (Not "after or dreading": the word
  // came back as written, "Hey. I'm dreading the first bunker bid, honestly.", 2026-11-25.)
  // (How it means to play, or what kind of build it is after, since 2026-11-25: asked for "one thing
  // that you are after" with no item allowed, it reached for its own favourite whatever the game, "Hey
  // Joel. I want the best villains." in a bunker auction, or named a thing its bidding then went against,
  // "I want a bunker with a dog." then "Eh. I guess I'll go one." on the dog.)
  const hello = 'Say hello the way you would at the start of a call, and, starting with "I", how you mean to play this one or what kind of build you want to end up with. Eight words or fewer, about this game only: nothing about their money, and no item, since none has been read out.';
  for (let i = 0; i < 20; i++) assert.equal(play().cues[0], hello);
  assert.deepEqual(quoted(hello), ['"I"']);
  // (The deck's own word for what is built, as the reader says it.)
  assert.match(play([], { ...bunker, title: 'Build your doomsday bunker' }).cues[0] ?? '', /what kind of doomsday bunker you want to end up with\./);
  // With the category a secret nothing is asked before the game: the reader's first item is the first sound.
  const mystery = seat([], { ...deck, style: 'draft', secret: true }, LIVE);
  mystery.game.start();
  assert.deepEqual(mystery.cues, []);
  mystery.wait(700);
  assert.deepEqual(mystery.read, []);
  mystery.wait(200);
  assert.match(mystery.read[0] ?? '', /^First up is Item [A-D]\.$/);
  assert.match(mystery.cues[0] ?? '', /^The reader just put up: Item [A-D]\. /);
  // (And never over anyone: they are talking as the game starts, so it waits for a breath.)
  const talking = seat([], { ...deck, style: 'draft', secret: true }, LIVE);
  talking.quiet.ms = 0;
  talking.game.start();
  talking.wait(5000);
  assert.deepEqual(talking.read, []);
  talking.quiet.ms = 700;
  talking.wait(100);
  assert.equal(talking.read.length, 1);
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
  // (The cohost's line about that is held for them to speak first; then the next item is read.)
  for (let i = 0; i < 3 && state().phase !== 'bidding'; i++) wait(20_000);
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
  assert.match(cues.at(-1) ?? '', /If they get this their board is full and you take the leftovers: fight for it\./);
});

// From here: the cues as they were cut down on 2026-11-25. Over 210 scripted games the cohost was sent
// 5,500 words of cue a game, 303 for each line asked for, and 9% of its cued lines said the cue back.
// A cue now carries what just happened and one ask; what is the same every time is in the rules once.

test('an item is put to a live voice in one short cue, and it is always asked for a line', () => {
  // Told to open: the thing, the money, the number in words and the way to say it, and where to stop.
  // (And, on about half the things it scores 5 to 8, that it may weigh their bid out loud before it
  // answers: the order to answer does not reach a live voice in time to say so. See the test of that below.)
  const opening = withDice(0.1, () => play([], deck, LIVE));
  const open = opening.asked.at(-1) ?? '';
  assert.match(open, /^Next: Item [A-D]\. You \$20, them \$20\. Open at one: say "I'll go" and the number\. Stop at about \$12\. If their bid reaches about \$11, think out loud for one line before you answer, as a question to yourself\.$/);
  assert.ok(words(open) <= 45, `${words(open)} words`);
  // Not told to: how to raise and where to stop ride with the item, because nothing reaches a live
  // voice between their bid and its answer. And it is asked for a sound, never for nothing.
  const waiting = withDice(0.9, () => play([], deck, LIVE));
  const wait = waiting.asked.at(-1) ?? '';
  // (A reaction to the thing as it lands since 2026-11-25: "One small sound or one word" came out as a
  // bare "Okay." on two things, auction-gemini-replay 131.0 and 157.5.)
  assert.match(wait, /^Next: Item [A-D]\. You \$20, them \$20\. Let them open\. When you raise: say [^.]+\. Stop at about \$12\. A reaction to the thing as it lands: a sound, a word or two of your own on it, or its name said with feeling\. Then wait for their number\.$/);
  assert.doesNotMatch(wait, /okay/i, 'the word it is not to say is never named');
  assert.ok(words(wait) <= 55, `${words(wait)} words`);
  let sizedUp = 0;
  let waited = 0;
  for (let i = 0; i < 300; i++) {
    const { cues, asked } = play([], deck, LIVE);
    const cue = cues.at(-1) ?? '';
    assert.match(cue, /^Next: Item [A-D]\. You \$20, them \$20\. /);
    assert.ok(asked.includes(cue), 'asked, not only told');
    assert.doesNotMatch(cue, EVERY_TIME);
    // Nothing in it could be said back as a line: the only quoted words are the ways to say a bid.
    assert.ok(quoted(cue).every((said) => ['"I\'ll go"', '"dollars"', '"dollar"', '"bucks"'].includes(said)), cue);
    if (/Open at/.test(cue)) continue;
    waited += 1;
    if (/ Size it up in three words, then wait for their number\.$/.test(cue)) sizedUp += 1;
    else assert.match(cue, / A reaction to the thing as it lands: .+ Then wait for their number\.$/);
  }
  // About one item in eight gets a word before its first bid in the reference Shorts. A live voice is
  // asked for a line on all of them all the same, and sized up one time in three (2026-11-25).
  assert.ok(sizedUp / waited > 0.2 && sizedUp / waited < 0.47, `sized up ${sizedUp} of ${waited}`);
});

test('a chain voice is told an item it is not opening on and not asked for a line, eight times in ten', () => {
  let told = 0;
  let sizedUp = 0;
  for (let i = 0; i < 300; i++) {
    const table = play([], deck, CHAIN);
    const cue = table.cues.at(-1) ?? '';
    assert.match(cue, /^Next: Item [A-D]\. You \$20, them \$20\. /);
    // Told to open, it is asked, like any voice.
    if (/Open at/.test(cue)) {
      assert.ok(table.asked.includes(cue));
      continue;
    }
    // The way to say each bid comes with the order to answer their bid, which does reach a chain.
    assert.doesNotMatch(cue, /When you raise/);
    if (table.told.includes(cue)) {
      told += 1;
      assert.match(cue, /Let them open\. Stop at about \$12\.$/);
    } else {
      sizedUp += 1;
      assert.match(cue, /Let them open\. Stop at about \$12\. Size it up in three words, then wait for their number\.$/);
    }
  }
  assert.ok(sizedUp / (told + sizedUp) > 0.08 && sizedUp / (told + sizedUp) < 0.35, `asked ${sizedUp} of ${told + sizedUp}`);
  // Told and not asked, it is still asked to open when nobody has bid for a while.
  const quiet = withDice(0.9, () => play([], deck, CHAIN));
  assert.equal(quiet.asked.length, 1, 'only the opening line of the game has been asked for');
  withDice(0.9, () => quiet.wait(5100));
  assert.match(quiet.asked.at(-1) ?? '', /^Nobody has bid on Item [A-D]\. Nothing goes unbid: open at one dollar\.$/);
  // The mystery draft has its own cue (see its test below): told on a chain only when it has nothing to
  // say before their number, and then it carries no ask at all.
  let toldMystery = 0;
  for (let i = 0; i < 300; i++) {
    const mystery = play([], { ...deck, style: 'draft', secret: true }, CHAIN);
    const cue = mystery.cues.at(-1) ?? '';
    if (!mystery.told.includes(cue)) continue;
    toldMystery += 1;
    assert.doesNotMatch(cue, /Before any number|hunch|Open at|sound/);
  }
  assert.ok(toldMystery > 10 && toldMystery < 75, `told ${toldMystery} of 300 first mystery items`);
});

test('how much it wants a thing rides with the item in one clause, never why, and decides where it stops', async () => {
  const why = 'the only thing that matters down there';
  const first = async (want: number, voice: GameOptions) => {
    const table = seat([], deck, { ...voice, ...inOrder }, writers({ A: want }, why));
    await settled();
    withDice(0.5, () => table.begin()); // the middle of the dice: only what it wants decides
    return { cue: table.cues.at(-1) ?? '', table };
  };
  // The thing it wants most it tries to hide, badly: that is its tell. And it goes for it.
  const keen = await first(10, LIVE);
  assert.equal(keen.cue, 'Next: Item A. You $20, them $20. You want this more than anything in the game and are hiding it badly. Open at two: say just the number. Stop at about $17.');
  const fond = await first(8, LIVE);
  assert.match(fond.cue, /them \$20\. You want this badly\. Open at two: say just the number\. Stop at about \$15\.$/);
  // What it does not want it hangs back from, and bids on only to make them pay. A live voice is told
  // with the item that it may say so (the order to answer their bid does not reach it in time)...
  const cold = await first(1, LIVE);
  // (Without "pay" since 2026-11-25: see the test of what is being done with the price.)
  assert.match(cold.cue, /them \$20\. You do not want this; bid once if it is going under \$4, to run the price up on them, and you may say that is what you are doing\. Let them open\. When you raise: say [^.]+\. Stop at about \$4\. A reaction to the thing as it lands/);
  assert.doesNotMatch(cold.cue, /why you need this one/);
  // ...and a chain is told that with the order itself.
  const chained = await first(1, CHAIN);
  assert.equal(chained.cue, 'Next: Item A. You $20, them $20. You do not want this; bid once if it is going under $4, to run the price up on them. Let them open. Stop at about $4.');
  // (It used to be told to let such a thing go, and gave a doctor away for two dollars and food for one.)
  // Never the reason: it was handed over in brackets with the item, and it said the brackets.
  for (const { cue } of [keen, fond, cold, chained]) assert.ok(!cue.includes(why) && !/what it comes down to/.test(cue), cue);
  // What it is willing to pay follows: about half as much again for the thing it has to have.
  const stop = (cue: string) => Number(/Stop at about \$(\d+)/.exec(cue)?.[1]);
  assert.ok(stop(keen.cue) > stop(cold.cue) * 1.8, `${stop(keen.cue)} against ${stop(cold.cue)}`);
  // And what it wanted is kept for the next game.
  assert.equal(keen.table.game.character!().wants['item a']!.want, 10);
  // Made to open on a thing it does not want (one time in eight), it opens low, and the clause says why.
  const forced = seat([], deck, { ...LIVE, ...inOrder }, writers({ A: 2 }));
  await settled();
  withDice(0.05, () => forced.begin());
  assert.match(forced.cues.at(-1) ?? '', /You do not want this; you are opening only to run the price up on them, and you may say that is what you are doing\. Open at one: say "I'll go" and the number\. Stop at about \$4\.$/);
});

const bunker: Deck = {
  ...deck,
  items: [
    { id: 'a', name: 'A doctor', blurb: 'A real one, with a full kit.', aliases: ['The doctor'] },
    { id: 'b', name: 'Wi-Fi', blurb: 'Works. Nobody else is online.' },
    { id: 'c', name: 'A hot tub', blurb: 'Uses most of the water.' },
    { id: 'd', name: 'A generator' },
  ],
};

test('who owns what goes with an item by name, only when a sale has changed it; the money goes with every item', () => {
  const { game, cues, told, wait } = play([], bunker, { ...LIVE, order: ['a', 'b', 'c', 'd'] });
  // The card is in brackets with the thing when it is read, and nowhere else.
  assert.match(cues.at(-1) ?? '', /^Next: A doctor \(A real one, with a full kit\)\. You \$20, them \$20\. (?:Open|Let)/);
  game.onCreatorSaid('Three.', Date.now());
  withDice(0.99, () => {
    assert.deepEqual(game.onCohostSentence!('Take it.'), { moved: 'take' });
    // Its own "Take it." is its line about that sale, and the next word is theirs: nothing is sent.
    assert.ok(!cues.some((cue) => /A doctor went to them/.test(cue)));
    wait(20_000);
  });
  // Nobody said a word and it had nothing of its own to say: it is told the fact, and the next item is read.
  assert.equal(told.at(-1), 'A doctor went to them for $3.');
  assert.match(cues.at(-1) ?? '', /^Next: Wi-Fi \(Works\. Nobody else is online\)\. You \$20, them \$17\. You own: nothing yet\. They own: A doctor\. (?:Open|Let)/);
  // Nothing sells: the next item says nothing about who owns what, because nothing changed.
  game.onAction({ kind: 'sold' });
  wait(20_000);
  assert.match(cues.at(-1) ?? '', /^Next: A hot tub \(Uses most of the water\)\. You \$20, them \$17\. (?:Open|Let)/);
  assert.ok(cues.every((cue) => !EVERY_TIME.test(cue)));
});

test('the card of a thing already bought comes back when they argue about that thing by name', () => {
  const asides: string[] = [];
  const { game, wait } = play([], bunker, { order: ['a', 'b', 'c', 'd'] }, { aside: (text) => void asides.push(text) });
  game.onAction({ kind: 'bid', amount: 3 });
  game.onAction({ kind: 'sold' });
  // ("Your doctor is useless without supplies", three times, of "a real one, with a full kit".)
  game.onCreatorSaid('No, my doctor is not trash, he heals people.', Date.now());
  assert.match(asides.at(-1) ?? '', /^They pushed back on A doctor: "No, my doctor is not trash, he heals people\."\. One plain claim about what the thing is.* All that is known about A doctor: A real one, with a full kit\.$/);
  game.onCreatorSaid('Nah, come on, that is garbage.', Date.now() + 1);
  assert.equal(asides.at(-1), 'They came back again. Your last word on A doctor: a short one, or a laugh, and leave it.');
  // Once a game: a first pushback in a later sale names the thing without its card again (rank 4, review
  // of 2026-11-25: the generator's card twice, auction-sonnet-scripted 13.9 and 142.3).
  withDice(0.99, () => {
    for (let i = 0; i < 4 && game.state().itemNumber === 1; i++) wait(20_000);
  });
  game.onAction({ kind: 'bid', amount: 2 });
  game.onAction({ kind: 'sold' });
  game.onCreatorSaid('Nah, my doctor is better than anything you have got.', Date.now() + 5000);
  assert.match(asides.at(-1) ?? '', /^They pushed back on A doctor: /);
  assert.doesNotMatch(asides.at(-1) ?? '', /All that is known about/);
});

test('a sale to the cohost is one clause of what happened and one beat, asked at once; a sale to the creator asks for nothing yet', async () => {
  const table = seat([], deck, inOrder, writers());
  await settled();
  const { game, asked, cues, lines, cohostBids, wait } = table;
  // (Nothing sized up or opened with a word on the thing first: the line below is then the first opinion
  // it is asked for, which is never asked for as one. See the test of the hedge.)
  withDice(0.99, () => table.begin());
  lines.push('I want that one.');
  withDice(0.99, () => {
    cohostBids(5);
    game.onAction({ kind: 'let-go' });
  });
  // The winner has the first word. No size, no shape, no subject, and one note for if they push back.
  const mine = asked.at(-1) ?? '';
  assert.equal(mine, 'Item A went to you for $5. Nobody fought you for it. Three or four words, pleased with the price. If they push back: use of Item A.');
  assert.ok(words(mine) <= 30);
  assert.doesNotMatch(mine, EVERY_TIME);
  wait(20_000);
  // When they win, the first word is theirs: the sale cue used to go out 0 to 200 ms after the board
  // moved, and the cohost spoke first after 11 of their 13 wins.
  game.onAction({ kind: 'bid', amount: 4 });
  const before = cues.length;
  withDice(0.99, () => game.onAction({ kind: 'sold' }));
  assert.equal(cues.length, before, 'nothing is sent to a voice that can only be told by being asked');
  // Its plan is no longer asked for in a quoted line after a sale (it said the line: "I'm saving").
  assert.ok(asked.every((cue) => !/say your plan out loud/.test(cue)));
});

test('its own win that nobody fought it for passes without a line one time in three, never twice running', () => {
  const { game, state, asked, told, cohostBids, wait } = play();
  const buy = (amount: number, roll: number) => {
    const before = asked.length;
    const name = state().current!.name;
    withDice(roll, () => {
      cohostBids(amount);
      game.onAction({ kind: 'let-go' });
    });
    const quiet = asked.length === before;
    // Passed over, it is still told the fact, for the next thing it does say.
    if (quiet) assert.equal(told.at(-1), `${name} went to you for $${amount}.`);
    else assert.match(asked.at(-1) ?? '', new RegExp(`^${name} went to you for \\$${amount}\\. Nobody fought you for it\\. Three or four words, `));
    wait(20_000);
    return quiet;
  };
  assert.equal(buy(2, 0.1), true);
  assert.equal(buy(2, 0.1), false, 'never twice running');
  assert.equal(buy(6, 0.1), false, 'six dollars of twenty is a real buy, and gets a line');
  assert.equal(buy(3, 0.9), false, 'two times in three it has a line');
});

test('what is being done with the price rides on a bid only when it is true, once a game, and where the order reaches it', async () => {
  // They have bid twice on a thing it is in on too: the accusation, on a chain, in the order to answer.
  const orders: string[] = [];
  const aside = { aside: (text: string, name?: string) => void (name === 'bid' && text && orders.push(text)) };
  const chain = play([], deck, CHAIN, aside);
  chain.game.onCreatorSaid('One.', Date.now());
  chain.game.onCreatorSaid('Two.', Date.now());
  assert.doesNotMatch(orders.at(-1) ?? '', /running you up|make them pay/, 'a second bid over their own runs nobody up');
  assert.deepEqual(chain.game.onCohostSentence!('Three.'), { moved: 'three' });
  chain.game.onCreatorSaid('Four.', Date.now());
  assert.match(orders.at(-1) ?? '', /^Their \$4 on Item [A-D] is the high bid\. You have \$20\. (?:Go|Jump) to \$\d+[^:]*: say the number and, in the same breath, that they are only running you up, in five words or fewer\. Or give it up/);
  // A bid with words riding on it is written: the bare number said at once stands aside for it.
  assert.equal(chain.game.quickRaise!(), null);
  assert.deepEqual(chain.game.onCohostSentence!("Five, you're only running me up."), { moved: 'five' });
  // Once a game: not on their next bid, and not on the next thing they bid twice on.
  chain.game.onCreatorSaid('Six.', Date.now());
  assert.doesNotMatch(orders.at(-1) ?? '', /running you up/);
  assert.equal(chain.game.quickRaise!() === null, /in the same breath/.test(orders.at(-1) ?? ''), 'a bare form is answered at once');
  chain.game.onCohostSentence!('Take it.');
  chain.wait(20_000);
  chain.game.onCreatorSaid('One.', Date.now());
  chain.game.onCohostSentence!('Two.');
  chain.game.onCreatorSaid('Three.', Date.now());
  assert.doesNotMatch(orders.at(-1) ?? '', /running you up/);
  // A live voice gets the order too late for it to ride on anything, so there it is never dealt.
  const live = play([], deck, LIVE);
  live.game.onAction({ kind: 'bid', amount: 1 });
  live.game.onCohostSentence!('Two.');
  live.game.onAction({ kind: 'bid', amount: 3 });
  assert.match(live.asked.at(-1) ?? '', /^Their \$3 on Item [A-D] is the high bid\./);
  assert.doesNotMatch(live.asked.at(-1) ?? '', /running you up|make them pay/);

  // It is about to bid on a thing it does not want: half the time it says that is all it is doing.
  const unwanted = async (roll: number) => {
    orders.length = 0;
    const table = seat([], deck, { ...CHAIN, ...inOrder }, { ...writers({ A: 1, B: 1 }), ...aside });
    await settled();
    withDice(0.5, () => table.begin());
    const theyOpen = (dice: number) => {
      withDice(dice, () => table.game.onCreatorSaid('One.', Date.now()));
      return orders.at(-1) ?? '';
    };
    return { table, theyOpen, order: theyOpen(roll) };
  };
  const said = await unwanted(0.1);
  // (A dollar more and no jump: a jump is to scare them off, and here it wants them to pay.)
  // (Without "pay" since 2026-11-25: it was in every cue about running a price up, and came back in six
  // lines of four test games.)
  assert.match(said.order, /^Their \$1 on Item A is the high bid\. You have \$20\. Go to \$2: say the number and, in the same breath, that you are only in this one so they spend more, in five words or fewer\./);
  assert.doesNotMatch(said.order, /\bpay\b/);
  assert.equal(said.table.game.quickRaise!(), null);
  assert.deepEqual(said.table.game.onCohostSentence!('Two, just making you pay.'), { moved: 'two' });
  // Once a game: the next thing it does not want, the same dice, and it is not dealt again.
  said.table.game.onCreatorSaid('Take it.', Date.now());
  withDice(0.5, () => said.table.wait(20_000));
  assert.match(said.table.cues.at(-1) ?? '', /^Next: Item B\. .*You do not want this/);
  assert.doesNotMatch(said.theyOpen(0.1), /so they spend more/);
  // And the other half of the time it is a bid like any other, with no reason for needing the thing on it.
  const plain = (await unwanted(0.9)).order;
  assert.doesNotMatch(plain, /so they spend more|why you need this one/);
  // Past what the thing is worth to it there is no bid to ride on: it gives the thing up.
  const dear = await unwanted(0.9);
  dear.table.game.onCohostSentence!('Two.');
  withDice(0.1, () => dear.table.game.onCreatorSaid('Four.', Date.now()));
  assert.match(orders.at(-1) ?? '', /^Their \$4 on Item A is the high bid\..*That is past what it is worth to you \(about \$4\): give it up unless you love it\.$/);
  assert.doesNotMatch(orders.at(-1) ?? '', /so they spend more/);
});

test('a live voice is told with the item that it may say what it is doing with the price: on two items at most, and not once it has', async () => {
  const offer = /, to run the price up on them, and you may say that is what you are doing\. /;
  const all = { A: 2, B: 2, C: 2, D: 2 };
  const quiet = seat([], deck, { ...LIVE, ...inOrder }, writers(all));
  await settled();
  withDice(0.5, () => quiet.begin());
  assert.match(quiet.cues.at(-1) ?? '', offer);
  for (const offered of [true, false]) {
    quiet.game.onAction({ kind: 'sold' }); // nobody bid on it
    withDice(0.5, () => quiet.wait(20_000));
    assert.equal(offer.test(quiet.cues.at(-1) ?? ''), offered);
    assert.match(quiet.cues.at(-1) ?? '', /You do not want this; bid once if it is going under \$4, to run the price up on them/);
  }
  const loud = seat([], deck, { ...LIVE, ...inOrder }, writers(all));
  await settled();
  withDice(0.5, () => loud.begin());
  assert.match(loud.cues.at(-1) ?? '', offer);
  loud.game.onCreatorSaid('One.', Date.now());
  assert.deepEqual(loud.game.onCohostSentence!('Two, just making you pay.'), { moved: 'two' });
  loud.game.onCreatorSaid('Take it.', Date.now());
  withDice(0.5, () => loud.wait(20_000));
  assert.doesNotMatch(loud.cues.at(-1) ?? '', offer);
});

test('money running low is put in a cue once for each of them, as something to say in passing', () => {
  const mine = withDice(0.99, () => play());
  withDice(0.99, () => {
    mine.cohostBids(15);
    mine.game.onAction({ kind: 'let-go' });
  });
  assert.match(mine.asked.at(-1) ?? '', /^Item [A-D] went to you for \$15\. .* You are down to \$5: say so in passing\./);
  withDice(0.99, () => mine.wait(20_000));
  assert.match(mine.cues.at(-1) ?? '', /^Next: Item [A-D]\. You \$5, them \$20\. You own: /);
  assert.equal(mine.cues.filter((cue) => /You are down to/.test(cue)).length, 1);
  // Theirs: the sale went by in the cohost's own move, with no line asked, so it rides on the next item.
  const theirs = withDice(0.99, () => play());
  withDice(0.99, () => {
    theirs.game.onAction({ kind: 'bid', amount: 14 });
    theirs.game.onCohostMove('let_it_go', {});
    assert.doesNotMatch(theirs.cues.at(-1) ?? '', /They are down to/);
    theirs.wait(20_000);
  });
  // (As a dig at what they spent it on since 2026-11-25: "you may tell them what they have left" was said
  // as the whole line on a thing, "You have six left.", mystery-gemini-replay 92.2.)
  assert.match(theirs.asked.at(-1) ?? '', /^Next: Item [A-D]\. You \$20, them \$6\. You own: nothing yet\. They own: Item [A-D]\. They are down to \$6\. If you bring it up, make it a dig at what they spent it on, never the sum on its own\. Let them open\. Stop at about \$\d+\. Then wait for their number\.$/);
  withDice(0.99, () => {
    theirs.game.onAction({ kind: 'sold' });
    theirs.wait(20_000);
  });
  assert.equal(theirs.cues.filter((cue) => /They are down to/.test(cue)).length, 1);
});

test('it is told it leans on the same words at three lines of six, and a cue that asks for a question does not also ask for a statement', () => {
  const { game, asked, lines, cohostBids, wait } = withDice(0.99, () => play());
  const sellToIt = () =>
    withDice(0.99, () => {
      cohostBids(5);
      game.onAction({ kind: 'let-go' });
      wait(20_000);
    });
  const sale = () => asked.findLast((cue) => / went to (?:you|them) for /.test(cue)) ?? '';
  lines.push('My bunker is great.', 'This bunker needs it.');
  sellToIt();
  assert.doesNotMatch(sale(), /leaning on the same few words/);
  lines.push('Best bunker ever.');
  sellToIt();
  assert.match(sale(), /You are leaning on the same few words\. Fresh ones this time\./);
  // Its last line was a question: the next one is a statement...
  lines.push('What do you want that for?');
  sellToIt();
  assert.match(sale(), /went to you for \$5\. .*This reply ends on a statement, not a question\./);
  // ...unless what it is asked for is itself a question to them: that message carries nothing else.
  withDice(0.1, () => {
    game.onAction({ kind: 'bid', amount: 2 });
    game.onAction({ kind: 'sold' });
    wait(4100); // nobody has said a word
  });
  assert.match(asked.at(-1) ?? '', /^Item [A-D] is theirs for \$2 and nobody has said a word\. Ask them one thing you actually want to know about them and Item [A-D]: what they would really do with it, or whether they even know it\. Six words or fewer, then stop\. Your next line is made from their answer\.$/);
});

test('the standing rules say each thing once, in the numbers of the reference Shorts', () => {
  const { game, cues } = play([], deck, LIVE);
  const rules = game.rules;
  const once = (pattern: RegExp) => assert.equal(rules.match(new RegExp(pattern, 'g'))?.length, 1, String(pattern));
  // What rode on every cue is here instead.
  once(/What the producer puts in brackets after a thing is all that is known about it/);
  once(/The on-screen board shows who got a thing and what it cost, so when a thing sells you say neither/);
  once(/After a sale there is nothing to bid on until the next thing is read out/);
  once(/A note the producer hands you for when they push back about a thing is a fact on a card/);
  once(/Talk like a friend on a call, in plain words\./);
  once(/credit is earned by something concrete they just did/);
  assert.ok(cues.every((cue) => !EVERY_TIME.test(cue)));
  // Saying what is being done with a price (33 lines in fifteen Shorts; 1 of the cohost's 166).
  // (Once a game and without "pay" since 2026-11-25: six such lines in four test games, two on one thing.)
  once(/YOUR PRIVATE AIM THIS GAME: .+\. Play for it\. Once a game say out loud what is being done with a price, the way players do: that you are only running it up on them, or that they are running it up on you\. Only when it is true, and in your own words each time\. When it works, own up afterwards, once\./);
  assert.doesNotMatch(rules, /Never announce it/);
  // Bids: one in seven carries words, raises go up a dollar, two or three bids between them.
  once(/About one in seven carries a few words: why you need it, or what they are up to\. Opening bids run from one to five dollars and raises go up a dollar, with the odd jump to scare them off\. Most things sell for about five dollars after two or three bids between you\. Two bids from you on one thing is the usual; a third only for the one you want most\./);
  assert.doesNotMatch(rules, /four in ten|nobody climbs a dollar at a time|echo|For that\? Six\?|"Nine\?"/);
  // Giving up, said one way; and the rule every cue leans on stays.
  once(/GIVING IT UP is how most items end: "Take it\." \(or "Take him\."\), sometimes with the price \("Take it for five\."\) or a few words after it\./);
  assert.doesNotMatch(rules, /in your own words\. The board shows the price|Leave the price on the board/);
  once(/Never bid twice in a row\. Once you hold the high bid, numbers are off limits until the creator has bid\./);
  // Money and plans are talk, by the shape of the sentence, with no line to say back.
  // (Five ways: what they have left is offered by a cue, 2026-11-25.)
  once(/MONEY IS TALK\. About three times a game say a sum out loud the way players do, in five ways only: what you have left, what they have left,/);
  once(/SAY WHAT YOU ARE UP TO about three times a game, in one short sentence that starts with "I"/);
  assert.doesNotMatch(rules, /Money comes up only as a taunt|I'm saving my money|budgets|apart from the price when you give something up/);
  // The jab share and the length of a line are the character's to say, once.
  assert.doesNotMatch(rules, /About one line in five is a jab|A jab at them is the spice|Do NOT put a noise in front of your lines|how big your reply is/);
  // An argument is a line each, and a point given up is the whole line (one item ran 27 lines; 31 of
  // its 146 lines that were not a bid gave a point up and came straight back).
  once(/WHEN THEY PUSH BACK: one plain line about what the thing is, or give them the point\. A point you give them is the whole line, six words or fewer, with no "but" in it\. Their roast or joke is not a debate: laugh or hand their wording back\. Never make a fact up to win\./);
  once(/After a sale: one line each, two at most\. The second time they push back, they get the last word\./);
  assert.doesNotMatch(rules, /ARGUE FROM REAL FACTS|answer THEIR exact reason|quote the dumbest part|The producer waits while either of you|Start an argument only/);
  // After a sale: the winner's word first, sour grapes once the thing has gone, and what it cannot afford.
  once(/When a thing goes to them, the first word about it is theirs, and you answer what they say\./);
  once(/do not call it junk while you are fighting for it\. Once a thing is gone you may pretend you never wanted it, once, and be caught\./);
  once(/When their bid is more than you have left you cannot answer it: say what you have, starting with "I", and that is your whole answer\./);
  // A question is short and about them (it asked 6 real ones in 70 minutes, against 62 from them).
  once(/A question is about them or about what they just did, six words or fewer, never about what comes next in the game\./);
  assert.doesNotMatch(rules, /A question is never open|In the bidding they are rare/);
  assert.match(rules, /never ask the creator what they are going to do/, 'the host\'s question stays ruled out');
  // The mystery draft has no usual number of bids on a thing, and the draft's bait can be owned up to.
  const mystery = play([], { ...deck, style: 'draft', secret: true }, LIVE).game.rules;
  assert.doesNotMatch(mystery, /Two bids from you on one thing/);
  assert.match(mystery, /let them have it at a stupid price, and once it has worked you can own up to it\./);
});

test('over whole scripted games no cue but the first and the last runs long, and nothing in the bidding cues can be said back as a line', async () => {
  const numbers = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
  const say = (n: number) => `${numbers[n - 1]![0]!.toUpperCase()}${numbers[n - 1]!.slice(1)}.`;
  // What a cue may quote: the ways to say a bid or give a thing up, and single words a line starts on,
  // puts its money after, or leaves out. Never a line to say.
  // (And the three ways a bid weighed out loud starts, and the "You" a line about what it would cost them starts on.)
  // (And the two ways an opinion asked of a live voice as one starts: see the test of the hedge.)
  const sayable = (said: string) => ['"I\'ll go"', '"dollars"', '"dollar"', '"bucks"', '"Take it."', '"I"', '"but"', '"have"', '"got"', '"gone to"', '"Do I"', '"Is it"', '"If I"', '"You"', '"I think"', '"I feel like"'].includes(said) || /^"Take it for [a-z-]+\."$/.test(said);
  for (const voice of [LIVE, CHAIN]) {
    for (let round = 0; round < 12; round++) {
      const sent: string[] = [];
      const table = seat([], { ...bunker, style: 'draft' }, { ...voice, character: inOrder.character! }, {
        think: async (system: string, user: string) => {
          if (/how much THIS player wants/.test(system)) return bunker.items.map((item, i) => `${item.name} | ${[9, 2, 6, 8][(i + round) % 4]} | I would use it every single day`).join('\n');
          return /^Item: /m.test(user) ? 'FOR USE: keeps two people going a long while\nAGAINST LIMIT: runs out when the supply does\nAGAINST STILL: still nothing to drink with it' : null;
        },
        aside: (text) => void (text && sent.push(text)),
      });
      await settled();
      const { game, state, cues, wait } = table;
      table.begin();
      for (let guard = 0; guard < 40 && state().phase !== 'finished'; guard++) {
        if (state().phase !== 'bidding') {
          if (state().phase === 'choosing') game.onAction({ kind: 'keep' });
          wait(20_000);
          continue;
        }
        // Whoever was told to open opens; then they trade a bid or two, and one of them lets it go.
        const opens = /Open at ([a-z-]+)/.exec(cues.at(-1) ?? '')?.[1];
        if (opens) game.onCohostSentence!(say(numbers.indexOf(opens) + 1));
        else game.onCreatorSaid(say(Math.min(2, state().players.creator.budget)), Date.now());
        for (let turn = Math.floor(Math.random() * 3); turn > 0 && state().phase === 'bidding'; turn--) {
          const high = state().highBid!;
          if (high.amount + 1 > state().players[high.by === 'cohost' ? 'creator' : 'cohost'].budget) break;
          if (high.by === 'cohost') game.onCreatorSaid(say(high.amount + 1), Date.now());
          else game.onCohostSentence!(say(high.amount + 1));
        }
        if (state().phase !== 'bidding') continue;
        if (state().highBid!.by === 'cohost') game.onCreatorSaid('Take it.', Date.now());
        else if (Math.random() < 0.5) game.onCohostSentence!('Take it.');
        else wait(4200), wait(4000), wait(5200);
      }
      assert.equal(state().phase, 'finished');
      for (const cue of [...cues.slice(1, -1), ...sent]) {
        assert.doesNotMatch(cue, EVERY_TIME);
        // (The persona's word for a game it has lost came out as its own: "Yeah, I plainly lost this round.", 2026-11-25.)
        assert.doesNotMatch(cue, /plainly/);
        assert.ok(words(cue) <= 125, `${words(cue)} words: ${cue}`);
        // (A sale's cue has no line in it to say back any more: "Damn it. I didn't want that." and "You
        // bailed!" were in two of its beats. A pushback quotes their own words back, and nothing else.)
        assert.ok(quoted(/^They pushed back/.test(cue) ? cue.slice(cue.indexOf('". ') + 2) : cue).every(sayable), cue);
      }
    }
  }
});

// From here: what happens at and after a sale (2026-11-25). In 92 reference items the winner speaks
// first after 79% of the sales that get a word, in two lines and fifteen words between the two of them;
// the cohost's sale cue went out 0 to 200 ms after the board moved, whoever had won, and when it gave a
// thing up by saying so (20 of 26 real sales to the creator) there was no beat at all.

/**
 * A table for what follows a sale: both writers answering, the items in the order written, every note
 * a voice is handed kept with its name, and the cohost's own sentences going into what it has said.
 */
async function afterSale(voice: GameOptions, wants: Parameters<typeof writers>[0] = {}, why?: string, extra: Partial<Set> = {}) {
  const notes: [string, string | undefined][] = [];
  const table = seat([], deck, { ...voice, ...inOrder }, { ...writers(wants, why), aside: (text, name) => void notes.push([text, name]), ...extra });
  await settled();
  withDice(0.99, () => table.begin()); // it is not told to open, and the item is not sized up
  table.lines.push('Here we go.');
  const they = (text: string) => table.game.onCreatorSaid(text, Date.now());
  const it = (text: string) => {
    table.lines.push(text);
    return table.game.onCohostSentence!(text);
  };
  /** The note kept under a name, as it stands: '' once it has been taken back. */
  const held = (name: string) => notes.findLast(([, kept]) => kept === name)?.[0];
  /** Notes handed over for one answer only (no name), oldest first. */
  const passing = () => notes.filter(([text, name]) => !name && text).map(([text]) => text);
  /** On to the next item, however long the last one's tail is. */
  const next = () => withDice(0.99, () => {
    const item = table.state().itemNumber;
    for (let i = 0; i < 4 && table.state().itemNumber === item && table.state().phase !== 'finished'; i++) table.wait(20_000);
  });
  return { ...table, notes, they, it, held, passing, next };
}
/**
 * The line of its own dealt for a sale to them, on a chain. Since the review of 2026-11-25 (rank 7 of the
 * second judging) it is no longer the note for its answer to their next sentence, which is the fact
 * alone: it is asked once it has answered them, or, as here, when nobody says a word. The note when
 * nothing of its own was dealt.
 */
function dealtLine(table: { asked: string[]; wait: (ms: number) => void; held: (name: string) => string | undefined }): string {
  const before = table.asked.length;
  withDice(0.99, () => table.wait(2600));
  return table.asked.slice(before).find((cue) => / and nobody has said a word\. /.test(cue)) ?? table.held('sale') ?? '';
}

test('after a sale to the creator the first word is theirs: a chain has the line as a note, nothing is asked, and the reader follows their words', async () => {
  const { asked, read, wait, they, it, held } = await afterSale(CHAIN);
  they('Three.');
  const before = asked.length;
  withDice(0.99, () => assert.deepEqual(it('Take it.'), { moved: 'take' }));
  assert.equal(asked.length, before, 'no second line is asked for on top of its own "Take it."');
  // Nothing of its own to say about this one: it answers what they say, in a few words.
  assert.equal(held('sale'), 'Item A went to them for $3. If they say something, answer it in a few words.');
  // Until they have spoken the reader waits: a cheap sale to them used to be hurried on at the first breath.
  wait(2000);
  assert.equal(read.length, 1);
  they('Ha, got it cheap.');
  wait(100);
  assert.equal(asked.length, before, 'they have spoken: its answer is its own, with the note in front of it');
  // Once they have, the reader follows their words: two seconds on, with room for the answer.
  wait(1800);
  assert.equal(read.length, 1);
  wait(200);
  assert.equal(read.length, 2);
  // And the note does not ride on the next item's line.
  assert.equal(held('sale'), '');
});

test('if nobody says a word after a sale to the creator, a live voice is asked for the held line two times in three: here, owning up to a bluff that worked', async () => {
  const sold = async (roll: number) => {
    const table = await afterSale(LIVE, { A: 2 });
    table.they('One.');
    assert.deepEqual(table.it('Two.'), { moved: 'two' });
    table.they('Three.');
    assert.deepEqual(table.it('Take it.'), { moved: 'take' });
    const sent = table.cues.length;
    table.wait(2400);
    assert.equal(table.cues.length, sent, 'a live voice is sent nothing while the line is held');
    withDice(roll, () => table.wait(200));
    return table;
  };
  // It bid on a thing it scored 2 and they paid: the own-up, which needed three moves and $8 and was never sent.
  const asked = await sold(0.5);
  const cue = asked.asked.at(-1) ?? '';
  // (Without "pay" since 2026-11-25: see the test of what is being done with the price.)
  assert.equal(cue, 'Item A went to them for $3 and nobody has said a word. You never wanted it: you were only bidding so they would spend, and it worked. Own up in six words or fewer, pleased with yourself: what you were doing, not what the thing is. Once.');
  assert.ok(words(cue) <= 50, `${words(cue)} words`);
  // One time in three it says nothing either, and is left the bare fact for the next thing it is asked.
  const passed = await sold(0.1);
  assert.equal(passed.told.at(-1), 'Item A went to them for $3.');
  assert.ok(!passed.asked.some((line) => /nobody has said a word/.test(line)));
  // The reader then gives them four seconds from the sale, where it used to come in at two.
  passed.wait(1300);
  assert.equal(passed.read.length, 1);
  passed.wait(200);
  assert.equal(passed.read.length, 2);
});

test('the held line is asked for only while nobody has said a word: if they start a line before it can leave, it is dropped', async () => {
  const sent: { text: string; when?: { stillTrue?: () => boolean } }[] = [];
  const table = await afterSale(LIVE, { A: 2 }, undefined, { cue: (text, respond, _delay, when) => void (respond && sent.push({ text, ...(when ? { when } : {}) })) });
  table.they('One.');
  table.it('Two.');
  table.they('Three.');
  table.it('Take it.');
  withDice(0.5, () => table.wait(2600));
  const ask = sent.at(-1)!;
  assert.match(ask.text, /nobody has said a word/);
  // (A cue that asks for a line waits for their microphone to be quiet, and says whether it still holds as it leaves.)
  assert.equal(ask.when?.stillTrue?.(), true);
  table.wait(200);
  table.they('Ha, got it cheap.');
  assert.equal(ask.when?.stillTrue?.(), false);
  // And it is not asked for at all while the ears are still writing down a line of theirs.
  const busy = { on: true };
  const heard: string[] = [];
  const late = await afterSale(LIVE, { A: 2 }, undefined, { earsBusy: () => busy.on, cue: (text, respond) => void (respond && heard.push(text)) });
  late.they('One.');
  late.it('Two.');
  late.they('Three.');
  late.it('Take it.');
  const before = heard.length;
  withDice(0.5, () => late.wait(2600));
  assert.equal(heard.length, before);
  busy.on = false;
  withDice(0.5, () => late.wait(200));
  assert.match(heard.at(-1) ?? '', /nobody has said a word/);
});

test('owning up is dealt twice a game at most and never for two things running', async () => {
  const table = await afterSale(CHAIN, { A: 2, B: 2, C: 2, D: 2 });
  const lines: string[] = [];
  for (let item = 0; item < 4; item++) {
    table.they('One.');
    table.it('Two.');
    table.they('Three.');
    withDice(0.99, () => table.it('Take it.'));
    // Its note for their next sentence is the fact alone (rank 7, review of 2026-11-25).
    assert.equal(table.held('sale'), `Item ${'ABCD'[item]} went to them for $3. If they say something, answer it in a few words.`);
    lines.push(dealtLine(table));
    table.next();
  }
  assert.deepEqual(lines.map((line) => /You never wanted it: you were only bidding so they would spend, and it worked\./.test(line)), [true, false, true, false]);
  // (Their second thing is their board named by both its parts, once: see the build recap.)
  assert.match(lines[1]!, /^Item B went to them for \$3 and nobody has said a word\. They now own Item A and Item B\. Say the two of them as one thing, six words or fewer\./);
  // (Nothing of its own on the last: the game ends on it, and its note was the fact alone, as above.)
  assert.doesNotMatch(lines[3]!, /nobody has said a word/);
});

test('on a chain, a joke of theirs after a sale to them is answered first, and the own-up comes once it has (rank 7, review of 2026-11-25)', async () => {
  // auction-sonnet-scripted 45.2-45.9: "Wi-Fi's the bunker's only door, and I'm sealing it with a dead
  // raccoon." got "I didn't want it. Just wanted you paying.": the own-up was its brief for that answer.
  const spoke = { at: 0 };
  const table = await afterSale(CHAIN, { A: 2 }, undefined, { spokeAt: () => spoke.at });
  table.they('One.');
  table.it('Two.');
  table.they('Three.');
  withDice(0.99, () => table.it('Take it.'));
  table.wait(500);
  table.they("Wi-Fi's the bunker's only door, and I'm sealing it with a dead raccoon.");
  assert.equal(table.held('sale'), 'Item A went to them for $3. If they say something, answer it in a few words.');
  const before = table.asked.length;
  table.wait(1000);
  spoke.at = Date.now();
  withDice(0.99, () => table.wait(2000));
  assert.equal(table.asked.slice(before).find((cue) => /Own up/.test(cue)), 'Item A is theirs for $3. You never wanted it: you were only bidding so they would spend, and it worked. Own up in six words or fewer, pleased with yourself: what you were doing, not what the thing is. Once.');
});

test('owning up is not asked on a thing whose bid already said what it was doing with the price, and a third such line in a game is told not again (rank 6)', async () => {
  // (2026-11-25: "I'll go two. Just to make you pay." and then "I didn't want it. Just wanted you paying."
  // on one Wi-Fi, auction-sonnet-scripted 40.4-45.9.)
  const table = await afterSale(CHAIN, { A: 2, B: 2, C: 2, D: 2 });
  table.they('One.');
  assert.deepEqual(table.it('Two, just to make you pay.'), { moved: 'two' });
  table.they('Three.');
  withDice(0.99, () => table.it('Take it.'));
  assert.doesNotMatch(dealtLine(table), /Own up/, 'its bid said it already');
  table.next();
  // The next thing, said nowhere in its bid: the own-up is asked, in its own words, with no "pay" in it.
  table.they('One.');
  table.it('Two.');
  table.they('Three.');
  withDice(0.99, () => table.it('Take it.'));
  const owned = dealtLine(table);
  assert.match(owned, /You never wanted it: you were only bidding so they would spend, and it worked\. Own up/);
  assert.doesNotMatch(owned, /\bpay\b/);
  // Its own lines are read for it in any of the ways it came out ("Just wanted you paying.").
  table.next();
  table.they('One.');
  assert.deepEqual(table.it('Two.'), { moved: 'two' });
  assert.equal(table.it('Just wanted you paying.'), null);
  table.they('Three.');
  withDice(0.99, () => table.it('Take it.'));
  assert.doesNotMatch(dealtLine(table), /Own up/);
  // Said twice this game already: the line about its next sale is told not again.
  const sale = await afterSale(LIVE, {});
  sale.lines.push('Two, just to make you pay.', 'I wanted you to pay.');
  withDice(0.99, () => {
    sale.cohostBids(5);
    sale.game.onAction({ kind: 'let-go' });
  });
  assert.match(sale.asked.at(-1) ?? '', /You have said what you are doing with the price already this game\. Not again\./);
});

test('a thing it wanted and lost: behind, one sore word; otherwise, half the time it runs the thing down', async () => {
  // They have a thing already and it has none: it is the one things are happening to, and it is only sore.
  const behind = await afterSale(CHAIN, { B: 9 });
  behind.they('One.');
  withDice(0.99, () => behind.it('Take it.'));
  behind.next();
  behind.they('One.');
  behind.it('Two.');
  behind.they('Three.');
  withDice(0.9, () => behind.it('Take it.'));
  assert.match(dealtLine(behind), /^Item B went to them for \$3 and nobody has said a word\. You wanted it, and it shows: one sore word, or two\./);
  // Ahead of them: the loser runs the thing down after one reference item in four.
  const level = async (roll: number) => {
    const table = await afterSale(CHAIN, { B: 9 });
    table.it('Two.');
    withDice(0.99, () => table.they('Take it.'));
    table.next();
    table.they('One.');
    table.it('Two.');
    table.they('Three.');
    withDice(roll, () => table.it('Take it.'));
    return dealtLine(table);
  };
  // (Not "plainly wanted it" since 2026-11-25: no cue says the persona's word for a lost game.)
  assert.match(await level(0.9), /^Item B went to them for \$3 and nobody has said a word\. You fought for it and lost\. Run the thing or the price down in one line, eight words or fewer, as someone who wanted it badly\./);
  assert.match(await level(0.1), /^Item B went to them for \$3 and nobody has said a word\. You wanted it, and it shows: one sore word, or two\./);
});

test('a question to them is dealt for a sale to them, put to them once they have had their say, and the reader waits for the answer', async () => {
  const question = 'Ask them one thing you actually want to know about them and Item A: what they would really do with it, or whether they even know it. Six words or fewer, then stop. Your next line is made from their answer.';
  const asks = async (voice: GameOptions) => {
    const table = await afterSale(voice);
    table.they('Three.');
    withDice(0.1, () => table.it('Take it.')); // the first sale of a game can deal one
    return table;
  };
  // A chain's writer has only the fact for its answer to their next sentence, and the question is asked
  // once it has answered them, as on a live voice. (Handed the question for that answer until 2026-11-25,
  // it asked it in place of any answer to what they said: see the test of the line asked once it has answered.)
  assert.equal((await asks(CHAIN)).held('sale'), 'Item A went to them for $3. If they say something, answer it in a few words.');
  // A live voice is answering them already: it is asked once they have had their say and it is quiet.
  const live = await asks(LIVE);
  const sent = live.asked.length;
  live.wait(1000);
  live.they('Ha, got it cheap.');
  live.wait(100);
  assert.equal(live.told.at(-1), 'Item A went to them for $3.');
  assert.equal(live.asked.length, sent);
  live.wait(2500);
  // The question and nothing else: no notes, no feeling, nothing about how the line ends.
  assert.equal(live.asked.at(-1), `Item A is theirs for $3. ${question}`);
  // It asks. The reader waits for the answer, eight seconds at most...
  live.it('You ever even used one?');
  live.wait(6000);
  assert.equal(live.read.length, 1);
  // ...and when they have answered, for the line it makes of the answer.
  live.they('Yeah, twice.');
  live.quiet.ms = 1000;
  live.wait(100);
  assert.equal(live.read.length, 1);
  live.quiet.ms = 2300;
  live.wait(100);
  assert.equal(live.read.length, 2);
  // Unanswered, the reader goes on after eight seconds.
  const quiet = await asks(LIVE);
  withDice(0.99, () => quiet.wait(2600));
  assert.equal(quiet.asked.at(-1), `Item A is theirs for $3 and nobody has said a word. ${question}`);
  quiet.it('You ever even used one?');
  quiet.wait(7900);
  assert.equal(quiet.read.length, 1);
  quiet.wait(200);
  assert.equal(quiet.read.length, 2);
});

test('a line held for after they have had their say is asked once the cohost has answered them, on a chain as on a live voice', async () => {
  // (2026-11-25, the judged test games: the line was asked two and a half seconds after theirs whether
  // or not the voice had answered them, and it came first, "What do you think this draft is?" before the
  // answer to his joke (mystery-gemini-scripted 44.2); on a chain it was handed over whole for the answer
  // to their next sentence, and said in place of it, "I think a real fighter's still coming." to "Shut
  // the hell up, Gremlin" (auction-sonnet-scripted 45.5).)
  const question = 'Ask them one thing you actually want to know about them and Item A: what they would really do with it, or whether they even know it. Six words or fewer, then stop. Your next line is made from their answer.';
  for (const voice of [LIVE, CHAIN]) {
    const spoke = { at: 0 };
    const table = await afterSale(voice, {}, undefined, { spokeAt: () => spoke.at });
    table.they('Three.');
    withDice(0.1, () => table.it('Take it.'));
    if (voice.chain) assert.equal(table.held('sale'), 'Item A went to them for $3. If they say something, answer it in a few words.');
    const sent = table.asked.length;
    table.wait(1000);
    table.they('Ha, got it cheap.');
    // Their line has not been answered yet: the question waits, past the two and a half seconds.
    table.wait(4000);
    assert.equal(table.asked.length, sent, `${voice.chain ? 'chain' : 'live'}: not before it has answered them`);
    // It has answered them: the question is asked at the next quiet, and the fact is taken back from a chain's writer.
    spoke.at = Date.now();
    table.wait(100);
    assert.equal(table.asked.at(-1), `Item A is theirs for $3. ${question}`, voice.chain ? 'chain' : 'live');
    if (voice.chain) assert.equal(table.held('sale'), '');
  }
  // Never answered, it is dropped twelve seconds after their line, and the reader goes on.
  const spoke = { at: 0 };
  const silent = await afterSale(LIVE, {}, undefined, { spokeAt: () => spoke.at });
  silent.they('Three.');
  withDice(0.1, () => silent.it('Take it.'));
  const sent = silent.asked.length;
  silent.wait(1000);
  silent.they('Ha, got it cheap.');
  withDice(0.99, () => {
    for (let i = 0; i < 4; i++) silent.wait(4000);
  });
  assert.equal(silent.asked.filter((cue) => /Ask them one thing/.test(cue)).length, 0);
  assert.ok(silent.asked.length >= sent);
  assert.equal(silent.read.length, 2, 'the reader went on');
});

test('a bid of theirs it cannot afford to answer is not sold in silence: it says so, with its money in the line, and the thing goes a beat later', async () => {
  const spoke = { at: 0 };
  const live = await afterSale(LIVE, { A: 9 }, undefined, { spokeAt: () => spoke.at });
  live.they('Twenty.');
  assert.equal(live.state().phase, 'bidding', 'it used to sell in the same instant, with nothing said or shown');
  // Asked at once, with no notes: the loser's line is the event. The shape asked for is the one that reads as talk.
  // (Not "say exactly that" since 2026-11-25: it was said like a report, "I have six dollars and lost.")
  assert.equal(live.asked.at(-1), 'They bid $20 and you have $20: you cannot beat it, so Item A is theirs. Say you cannot go that high and what you have got, six words or fewer. Start with "I" and put your money after "have" or "got" (never the number first). It is the one you wanted most, and it shows. It is their last dollar.');
  assert.equal(live.game.expectsCohostMove!(), false, 'its line is talk, not a move');
  assert.equal(live.game.whereItStands!(), 'they hold the high bid on Item A, $20, and you have $20: you cannot beat it');
  assert.equal(live.it("I've only got twenty."), null);
  live.wait(1000);
  assert.equal(live.state().phase, 'bidding', 'its line is still being said');
  spoke.at = Date.now();
  live.wait(400);
  assert.equal(live.state().phase, 'sold');
  assert.deepEqual(live.said, ['Gremlin could not beat $20 with $20 left.']);
  // Nothing more is asked about that sale: it has had its line. It is left the fact.
  assert.equal(live.told.at(-1), 'Item A went to them for $20.');
  const sent = live.asked.length;
  withDice(0.5, () => live.wait(1500));
  assert.equal(live.asked.length, sent);
  assert.ok(!live.cues.some((cue) => /They got it and you let them|garbage|nobody has said a word/.test(cue)));

  // A chain's writer gets it with their bid, in place of the order to answer; and with no line from it, four seconds.
  const chain = await afterSale(CHAIN);
  chain.they('Twenty.');
  assert.equal(chain.held('bid'), 'They bid $20 and you have $20: you cannot beat it, so Item A is theirs. Say you cannot go that high and what you have got, six words or fewer. Start with "I" and put your money after "have" or "got" (never the number first). It is their last dollar.');
  assert.equal(chain.game.quickRaise!(), null);
  assert.match(chain.game.vetLine!('Twenty-one.') ?? '', /^Their \$20 on Item A is more than you can beat with \$20: no bid from you\. Say what you have, starting with "I"\.$/);
  chain.wait(3900);
  assert.equal(chain.state().phase, 'bidding');
  chain.wait(200);
  assert.equal(chain.state().phase, 'sold');
  assert.equal(chain.held('bid'), '', 'there is no bid left to answer');
});

test('priced out a second time in a game, it is not asked for its money again: a word or a groan (rank 4, review of 2026-11-25)', async () => {
  // auction-gemini-scripted 141.1 and 155.8: "I can't. I have one dollar." twice in 15 s.
  const table = await afterSale(LIVE);
  table.they('One.');
  table.game.onCohostMove('place_bid', { amount: 15 });
  withDice(0.99, () => table.they('Take it.'));
  assert.equal(table.state().players.cohost.budget, 5);
  table.next();
  table.they('Six.');
  assert.match(table.asked.at(-1) ?? '', /^They bid \$6 and you have \$5: you cannot beat it, so Item B is theirs\. Say you cannot go that high and what you have got/);
  table.next();
  assert.equal(table.state().current?.name, 'Item C');
  table.they('Six.');
  assert.equal(table.asked.at(-1), 'They bid $6: Item C is theirs. Let it go in a word or a groan, nothing more, and no sum.');
});

test('what it says when it has won follows how it won: stuck, run up, under its limit, over it, after a fight', async () => {
  // Stuck with a thing it was only bidding up: the best moment in the format, with no line to say.
  const stuck = await afterSale(LIVE, { A: 2, B: 2 });
  stuck.they('One.');
  stuck.it('Two.');
  withDice(0.99, () => stuck.they('Take it.'));
  // (The result, not the plan, since 2026-11-25: told why it bid, the line can come out backwards.)
  assert.equal(stuck.asked.at(-1), 'Item A went to you for $2. You are stuck with it now. Groan about owning it, five words or fewer, starting with "I". Nothing about why you bid.');
  // On a live voice their giving it up is put in as they say it, asking for no line: its own answer to
  // their words is then a winner's line (rank 18: "Take it for 6." got "Take it.", mystery-gemini-scripted 27.4).
  assert.equal(stuck.context.at(-1), 'They let it go: Item A is yours for $2.');
  // (It said "You only bid on this to make them pay" when nobody had bid against it.)
  stuck.next();
  withDice(0.99, () => {
    stuck.it('One.');
    stuck.wait(5100); // it keeps them company while they think
    stuck.wait(3000); // and nobody answers
  });
  assert.equal(stuck.asked.at(-1), 'Item B went to you for $1. Nobody fought you for it and you did not want it either. Five words or fewer about being stuck with it, or a shrug.');

  // Things it wants, fought for and won, on a live voice.
  const fights = await afterSale(LIVE, { A: 9, B: 9, C: 9 });
  const fight = () => {
    fights.they('One.');
    fights.it('Two.');
    fights.they('Three.');
    fights.it('Four.');
    withDice(0.99, () => fights.they('Take it.'));
    const cue = fights.asked.at(-1) ?? '';
    fights.next();
    return cue;
  };
  // They bid twice and let go: the accusation, once a game. The reason it wanted the thing rides as
  // one clause for later, on a voice that can only be told a thing by being asked.
  assert.equal(fight(), 'Item A went to you for $4. They ran you up on it and dropped out. Accuse them of it in five words or fewer. If they ask why, or run it down: why you wanted it, to put your own way, starting with "I": it keeps the lights on.');
  // Under its limit: how high it would have gone, once a game, the sum after "gone to".
  // (Two things to none by now: where it stands in the game rides along, when no feeling of the moment does.)
  assert.match(fight(), /^Item B went to you for \$4\. You were ready to go to \$1\d\. Say how high you would have gone, in six words or fewer; the number comes after "gone to"\. Where you stand: cocky: your lineup is ahead and you want them to know it\. If they ask why, or run it down: why you wanted it, to put your own way, starting with "I": it keeps the lights on\.$/);
  // After that a fight is a fight; the reason has been handed over twice, so one true note rides instead.
  const third = fight();
  assert.match(third, /^Item C went to you for \$4\. You won it after a fight\. One line about the price or about having it, six words or fewer, starting with "I"\. .*If they push back: use of Item C\.$/);
  assert.doesNotMatch(third, /Accuse|gone to|why you wanted it/);

  // Over its limit: that it paid too much. (It was offered "what you would have gone to" with any number banned.)
  const dear = await afterSale(LIVE);
  dear.they('Twelve.');
  dear.it('Thirteen.');
  withDice(0.99, () => dear.they('Take it.'));
  assert.equal(dear.asked.at(-1), 'Item A went to you for $13. That is more than you meant to pay. Say so in six words or fewer, starting with "I". If they push back: use of Item A.');

  // Behind (they have two things, it has none): the line it is dealt is about itself, and no jab is dealt.
  const behind = await afterSale(LIVE, { C: 9 });
  for (let item = 0; item < 2; item++) {
    behind.they('One.');
    withDice(0.99, () => behind.it('Take it.'));
    behind.next();
  }
  behind.they('One.');
  behind.it('Two.');
  behind.they('Three.');
  behind.it('Four.');
  withDice(0.99, () => behind.they('Take it.'));
  assert.match(behind.asked.at(-1) ?? '', /^Item C went to you for \$4\. You won it after a fight\. One line about the price or about having it, six words or fewer, starting with "I"\./);
  assert.doesNotMatch(behind.asked.at(-1) ?? '', /Accuse|gone to|Still on your mind|Something to use/);
});

test('what they say about a sale is the moment: owning up to a bluff, or cursing a thing they are stuck with, is answered and nothing else', async () => {
  // It paid, and they own up. ("That was an easy bait." got "Keeping my sanity down there.")
  const baited = await afterSale(CHAIN);
  baited.they('One.');
  baited.it('Two.');
  withDice(0.99, () => baited.they('Take it.'));
  baited.they('That was an easy bait.');
  assert.equal(baited.passing().at(-1), 'They have just owned up: they never wanted Item A, they only bid to make you pay $2. Answer that and nothing else, in six words or fewer: sore for one line, or that you could tell. Nothing about the thing.');
  const sent = baited.passing().length;
  baited.they('I baited you so hard.');
  assert.equal(baited.passing().length, sent, 'once an item');

  // They paid, and curse it. ("Fuck." got "Ha! Heard that one. Chat, he said the bad word.")
  const stuck = await afterSale(LIVE);
  stuck.they('Three.');
  withDice(0.99, () => stuck.it('Take it.'));
  stuck.they('Fuck.');
  assert.equal(stuck.asked.at(-1), 'They are stuck with Item A and they know it. Enjoy it in six words or fewer: you knew, and it is theirs now. No reason and no "but".');
  // That is its line about the sale: the one that was held gives way to it.
  const asked = stuck.asked.length;
  withDice(0.5, () => stuck.wait(1500));
  assert.equal(stuck.asked.length, asked);
  withDice(0.5, () => stuck.wait(3000));
  assert.ok(!stuck.asked.some((cue) => /nobody has said a word/.test(cue)));

  // A curse with joy round it is not regret, and a thing nobody bid against it was no bait.
  const glad = await afterSale(LIVE);
  glad.they('Three.');
  withDice(0.99, () => glad.it('Take it.'));
  const before = glad.cues.length;
  glad.they('Damn, that is a steal.');
  assert.equal(glad.cues.length, before);
  const unfought = await afterSale(CHAIN);
  unfought.it('Two.');
  withDice(0.99, () => unfought.they('Take it.'));
  unfought.they('I never wanted that anyway.');
  assert.ok(!unfought.passing().some((note) => /owned up/.test(note)));
});

test('an argument after a sale is a line each: the notes come with the first pushback, the second gets its last word, and from the third the reader is let in', async () => {
  const chain = await afterSale(CHAIN, { A: 8 }, 'I would live in it');
  chain.it('Two.');
  withDice(0.99, () => chain.they('Take it.'));
  // A chain's sale cue carries nothing for later: the notes go with the pushback they are for.
  assert.equal(chain.asked.at(-1), 'Item A went to you for $2. Nobody fought you for it. Three or four words, pleased with the price.');
  chain.they('Nah, that thing is garbage.');
  // The true things for its side, and, once, why it wanted the thing, turned round so the words have to be its own.
  assert.equal(
    chain.passing().at(-1),
    'They pushed back on Item A: "Nah, that thing is garbage.". One plain claim about what the thing is, five words or so. Or, if they are right, say so in six words or fewer with no "but" in the line. True things in its favour, to put your own way: use of Item A | a what-if to paint once, not a fact: scene for Item A. Why you wanted it, to put your own way, starting with "I": you would live in it.',
  );
  // The same sentence, heard again whole, is one pushback.
  const once = chain.passing().length;
  chain.they('Nah, that thing is garbage.');
  assert.equal(chain.passing().length, once);
  chain.wait(300);
  chain.they('Come on, it is trash.');
  assert.equal(chain.passing().at(-1), 'They came back again. Your last word on Item A: a short one, or a laugh, and leave it.');
  chain.wait(300);
  chain.they('You are wrong, it stinks.');
  assert.equal(chain.passing().at(-1), 'You have said your piece about Item A. Whatever they say now gets two words at most, or nothing.');
  // And the reader comes in at their next real pause, where it used to wait the argument out.
  chain.quiet.ms = 1600;
  chain.wait(900);
  assert.equal(chain.read.length, 1);
  chain.wait(200);
  assert.equal(chain.read.length, 2);
  // The count starts again with the next thing.
  chain.they('Nah, this one is garbage too.');
  assert.match(chain.passing().at(-1) ?? '', /^They pushed back: "Nah, this one is garbage too\."\. One plain line back/);

  // A voice that hears the room is handed the first two (they reach it late, so the cap is in the rules too), and nothing from the third.
  const live = await afterSale(LIVE, { A: 8 });
  live.it('Two.');
  withDice(0.99, () => live.they('Take it.'));
  for (const said of ['Nah, that thing is garbage.', 'Come on, it is trash.', 'You are wrong, it stinks.']) {
    live.wait(300);
    live.they(said);
  }
  assert.equal(live.passing().length, 2);
  assert.doesNotMatch(live.passing().join(' '), /Why you wanted it/);
});

test('asked why it wants a thing, a chain is handed the reason once; a live voice has it with the sale cue, and never with a thing it is stuck with', async () => {
  const chain = await afterSale(CHAIN, { A: 8 }, 'I would live in it');
  chain.it('Two.');
  withDice(0.99, () => chain.they('Take it.'));
  chain.they('Why do you even want that?');
  assert.equal(chain.passing().at(-1), 'They asked why you want Item A. Why you wanted it, to put your own way, starting with "I": you would live in it.');
  // Once: when they then run it down, the notes come without it.
  chain.wait(300);
  chain.they('Nah, that thing is garbage.');
  assert.match(chain.passing().at(-1) ?? '', /True things in its favour, to put your own way: use of Item A/);
  assert.doesNotMatch(chain.passing().at(-1) ?? '', /Why you wanted it/);
  // The reason is never in the beat for a thing it is stuck with, and never with the item.
  const stuck = await afterSale(LIVE, { A: 2 }, 'I would live in it');
  stuck.they('One.');
  stuck.it('Two.');
  withDice(0.99, () => stuck.they('Take it.'));
  assert.ok(stuck.cues.every((cue) => !/live in it/.test(cue)));
});

test('asked where the bidding stands, it is told to say exactly that; and where it stands is there for a voice that has lost track', async () => {
  const live = await afterSale(LIVE);
  assert.equal(live.game.whereItStands!(), 'Item A is on the block and nobody has bid');
  live.it('Four.');
  // (Where it stands and nothing more: "it is theirs to beat or let go" came out as a referee's line,
  // "It's on you.", twice in auction-gemini-replay, 2026-11-25.)
  assert.equal(live.game.whereItStands!(), 'you hold the high bid on Item A, $4');
  // ("Okay, why did you just double bid four dollars?": 33 of its 496 recorded lines were wrong about the game.)
  live.they('Okay, why did you just double bid four dollars?');
  assert.equal(live.asked.at(-1), 'They asked where it stands: you hold the high bid on Item A, $4. Tell them that in a few words, and nothing else.');
  assert.doesNotMatch(live.asked.at(-1) ?? '', /beat or let go/);
  // On a voice that hears the room, only if it has not said so in words of its own: asked whatever, it
  // said "The bid's already at four." twice in 2.5 s (auction-gemini-replay 144.1 and 146.6; review of 2026-11-25).
  const sent: { text: string; ifSilent?: boolean }[] = [];
  const heard = await afterSale(LIVE, {}, undefined, { cue: (text, respond, _delay, when) => void (respond && sent.push({ text, ifSilent: when?.ifSilent })) });
  heard.it('Four.');
  heard.they('Who has it?');
  assert.deepEqual(sent.at(-1), { text: 'They asked where it stands: you hold the high bid on Item A, $4. Tell them that in a few words, and nothing else.', ifSilent: true });
  // A chain's writer has it with their sentence, and not a second copy for its eyes only.
  const chain = await afterSale(CHAIN);
  chain.they('Three.');
  assert.equal(chain.game.whereItStands!(), 'they hold the high bid on Item A, $3: it is yours to beat or give up');
  chain.they('Wait, are you gonna bid or what?');
  assert.equal(chain.passing().at(-1), 'They asked where it stands: they hold the high bid on Item A, $3: it is yours to beat or give up. Tell them that in a few words, and nothing else.');
  assert.equal(chain.game.whereItStands!(), '');
  chain.wait(100);
  withDice(0.99, () => chain.it('Take it.'));
  chain.wait(3900); // (four seconds after they asked: the plain state is there again)
  // (Without "and nothing is on the block until the next thing is read" since 2026-11-25: it rode on every
  // sentence to a chain, and came back as "...and nothing's on the block yet.", auction-sonnet-replay 145.1.)
  assert.equal(chain.game.whereItStands!(), 'Item A has gone to them for $3');
  // The ways it is asked, in the recorded games.
  for (const said of ['Who has it?', 'I said three.', "Why'd you go nine?", 'Did you just bid?', "What's the bid?", 'Wait, what do you mean?', 'Are you gonna bid or what']) {
    const table = await afterSale(LIVE);
    table.it('Four.');
    table.they(said);
    assert.match(table.asked.at(-1) ?? '', /^They asked where it stands: you hold the high bid on Item A, \$4\. /, said);
  }
  // Talk that only sounds like it is not a question about the board.
  const talk = await afterSale(LIVE);
  talk.it('Four.');
  const before = talk.cues.length;
  for (const said of ['Why did you say that about my mother?', 'What do you mean it is no good in a bunker?', 'Who has it worse, you or me?', 'I said three times that it was mine.', 'Why would you want a hot tub?']) talk.they(said);
  assert.equal(talk.cues.length, before);
});

test('a line a writer wants said is held up to the board first: no giving up what it holds, no bid that does not beat theirs, no bid at nothing', async () => {
  const { game, they, it, wait } = await afterSale(CHAIN);
  const vet = (line: string) => game.vetLine!(line);
  // It holds the bid. ("Take it. It's yours.", holding a generator at $6.)
  it('Six.');
  assert.equal(vet('Take it.'), 'You hold the high bid on Item A at $6, so there is nothing for you to give up. Say something else, with no number in it.');
  assert.match(vet("I'm going nine.") ?? '', /^You hold the high bid on Item A at \$6 and they have not bid: no number from you until they do\./);
  for (const fine of ['You scared?', 'That one is mine.', 'Six bucks well spent.', 'I have fourteen left after this.']) assert.equal(vet(fine), null, fine);
  // They hold it: a number that does not beat theirs, or a price that is not the standing one.
  they('Seven.');
  assert.match(vet('Seven.') ?? '', /^Their \$7 on Item A is the high bid, and seven does not beat it\. Bid more than seven, or give it up\.$/);
  assert.match(vet('Take it for six.') ?? '', /^Their standing bid on Item A is \$7\. Give it up at that price, or with no price in the line\.$/);
  for (const fine of ['Eight.', "I'll go nine.", 'Take it.', 'Take it for seven.', 'Seven? For that?']) assert.equal(vet(fine), null, fine);
  assert.match(vet('Twenty-five.') ?? '', /^You have \$20, so you cannot bid twenty-five\./);
  // Nothing in it makes a move: the board is as it was.
  assert.deepEqual((game.state() as AuctionState).highBid, { by: 'creator', amount: 7 });
  // Just after a sale: a bid at nothing, and handing over a thing it has just bought.
  withDice(0.99, () => it('Take it.'));
  assert.match(vet('Eight.') ?? '', /^Item A has already gone to them for \$7, so there is nothing to bid on until the next thing is read\./);
  for (const fine of ['I would have gone to nine.', 'Seven dollars.', 'Enjoy your Item A.']) assert.equal(vet(fine), null, fine);
  wait(7000);
  assert.equal(vet('Eight.'), null, 'only just after the sale');
  // A voice that moves by calling its moves is not vetted this way.
  const called = play([], deck, { moveFirst: true });
  called.cohostBids(6);
  assert.equal(called.game.vetLine!('Take it.'), null);
});

test('told to concede with the plainly worse board, it concedes, and that is the whole line', async () => {
  const table = seat([], deck, inOrder, writers({ A: 9, B: 9, C: 2, D: 2 }));
  await settled();
  const { game, state, context, wait, cohostBids } = table;
  withDice(0.99, () => {
    table.begin();
    for (let item = 0; item < 4; item++) {
      if (item < 2) game.onAction({ kind: 'bid', amount: 1 });
      else cohostBids(1);
      game.onAction({ kind: 'sold' });
      for (let i = 0; i < 4 && state().itemNumber === item + 1 && state().phase !== 'finished'; i++) wait(20_000);
    }
    for (let i = 0; i < 4 && state().phase !== 'finished'; i++) wait(20_000);
  });
  assert.equal(state().phase, 'finished');
  assert.deepEqual(state().players.creator.lineup.map((slot) => slot.item.name), ['Item A', 'Item B']);
  // ("Just concede." "Never." In the reference drafts the worse-off player owns it in 7 of 10.)
  game.onCreatorSaid('Just concede.', Date.now());
  assert.deepEqual(context, ['Concede now, in six words or fewer, naming your worst pick. Nothing after it.']);
});

test('a question is dealt now and then, never twice running, and from the first draw only where the game says so', () => {
  // The ranking's first disagreement is argued, as it always was.
  const ranking = createAsker();
  assert.deepEqual([ranking.next(0), ranking.next(0), ranking.next(0)], [false, true, false]);
  // The auction draws at six in ten from its first sale to the creator, six a game at most.
  const auction = createAsker(0.6, 6, true);
  const dealt = Array.from({ length: 16 }, () => auction.next(0.59));
  assert.deepEqual(dealt.slice(0, 4), [true, false, true, false]);
  assert.equal(dealt.filter(Boolean).length, 6);
  assert.equal(createAsker(0.6, 6, true).next(0.6), false);
});

test('asking for the next one ends what was held about the last: nothing is asked, and the note is taken back', async () => {
  const table = await afterSale(CHAIN, { A: 2 });
  table.they('One.');
  table.it('Two.');
  table.they('Three.');
  table.it('Take it.');
  // (The own-up dealt here is asked only once it has answered them, since the review of 2026-11-25: rank 7.)
  assert.equal(table.held('sale'), 'Item A went to them for $3. If they say something, answer it in a few words.');
  const asked = table.asked.length;
  table.wait(200);
  table.they('Next one.');
  table.wait(1100);
  assert.equal(table.held('sale'), '');
  assert.equal(table.read.length, 2);
  assert.ok(!table.asked.slice(asked).some((cue) => /nobody has said a word|Own up/.test(cue)));
});

// From here: timing, a bid weighed out loud, and the game held still (2026-11-25).

test('close to its limit, a chain is told to think out loud before it answers, about half the time; the line is talk, and its answer is the next thing asked', async () => {
  // (One start for each weighing, in turn: offered all three, it took "Do I really need..." twice in a
  // game, auction-haiku-scripted 73.3 and 101.4, 2026-11-25. The first of a game starts "Is it".)
  const weigh = 'Their $12 on Item A is close to your limit. Think out loud first: one line, eight words or fewer, about the money or what might still come, as a question to yourself that starts with "Is it". Your answer is not in this line: you will be asked for it next.';
  // (On 42% of reference items somebody talks inside the bidding, mostly the one who has to answer,
  // weighing the price aloud; every order here said to answer at once.)
  const handed: string[] = [];
  const table = await afterSale(CHAIN, { A: 6 }, undefined, { say: (line) => (handed.push(line), true) });
  withDice(0.1, () => table.they('Twelve.'));
  assert.equal(table.held('bid'), weigh);
  // Neither the bare number nor the two words is handed to its voice in place of that line.
  assert.equal(table.game.quickRaise!(), null);
  assert.equal(table.game.quickGiveUp!(), false);
  // The line reads as talk, the board stays, and nothing in the cue can be said back but how it starts.
  assert.equal(table.it('Is it worth thirteen to me?'), null);
  assert.deepEqual(table.state().highBid, { by: 'creator', amount: 12 });
  assert.deepEqual(quoted(weigh), ['"Is it"']);
  // Its answer: two and a half seconds after their bid, at a pause, handed straight to its voice.
  table.wait(2400);
  assert.deepEqual(handed, []);
  withDice(0.99, () => table.wait(200));
  assert.deepEqual(handed, ['Thirteen.']);
  assert.equal(table.held('bid'), '', 'the order to think out loud is no longer in front of it');
  assert.deepEqual(table.it('Thirteen.'), { moved: 'thirteen' });

  // A voice that cannot be handed the words is asked for the answer, as the bare number.
  const asked = await afterSale(CHAIN, { A: 6 });
  withDice(0.1, () => asked.they('Twelve.'));
  asked.it('If I go thirteen I am nearly out.');
  withDice(0.99, () => asked.wait(2600));
  assert.equal(asked.asked.at(-1), 'You have thought out loud. Now your answer to their $12 on Item A. You have $20. Go to $13: say just the number. Or give it up: "Take it.", now and then with the price ("Take it for twelve.") or four words of why.');
  // The other half of the time, a thing it does not much want, and a price that is not close: the order as it was.
  for (const [wants, said, dice] of [[{ A: 6 }, 'Twelve.', 0.9], [{ A: 4 }, 'Twelve.', 0.1], [{ A: 6 }, 'Five.', 0.1]] as const) {
    const plain = await afterSale(CHAIN, wants);
    withDice(dice, () => plain.they(said));
    assert.match(plain.held('bid') ?? '', /^Their \$\d+ on Item A is the high bid\. You have \$20\. /);
  }
  // And a voice that hears the room is never sent it: the order does not reach it in time (see the next test).
  const live = await afterSale(LIVE, { A: 6 });
  withDice(0.1, () => live.they('Twelve.'));
  assert.ok(!live.notes.some(([text]) => /Think out loud/.test(text)));
});

test('it is told to think out loud three times a game at most', async () => {
  const notes: [string, string | undefined][] = [];
  const table = seat([], { ...deck, budget: 200, slots: 8 }, { ...CHAIN, ...inOrder }, { ...writers({ A: 6, B: 6, C: 6, D: 6 }), aside: (text, name) => void notes.push([text, name]) });
  await settled();
  withDice(0.99, () => table.begin());
  const orders: string[] = [];
  for (let item = 0; item < 4; item++) {
    withDice(0.1, () => table.game.onCreatorSaid('Thirty.', Date.now()));
    orders.push(notes.findLast(([, name]) => name === 'bid')![0]);
    withDice(0.99, () => {
      table.game.onCohostSentence!('Take it.');
      for (let i = 0; i < 4 && table.state().itemNumber === item + 1 && table.state().phase !== 'finished'; i++) table.wait(20_000);
    });
  }
  assert.deepEqual(orders.map((order) => /is close to your limit\. Think out loud first/.test(order)), [true, true, true, false]);
  // One start for each, in turn, so no two weighings in a game share a shape. (Offered all three every
  // time, it took "Do I really need..." twice in one game: auction-haiku-scripted 73.3 and 101.4, 2026-11-25.)
  assert.deepEqual(orders.slice(0, 3).map((order) => /as a question to yourself that starts with "([^"]+)"\./.exec(order)?.[1]), ['Is it', 'If I', 'Do I']);
});

test('a voice that hears the room is offered the same with the item, on three items at most; a line of its own that weighs the bid brings its answer sooner', async () => {
  const offer = / Stop at about \$(\d+)\. If their bid reaches about \$(\d+), think out loud for one line before you answer, as a question to yourself\./;
  const table = seat([], { ...deck, budget: 200, slots: 8 }, { ...LIVE, ...inOrder }, writers({ A: 6, B: 6, C: 6, D: 9 }));
  await settled();
  withDice(0.1, () => table.begin());
  const offered: boolean[] = [];
  for (let item = 0; item < 4; item++) {
    const cue = table.cues.findLast((one) => /^Next: /.test(one)) ?? '';
    offered.push(offer.test(cue));
    const at = offer.exec(cue);
    if (at) assert.equal(Number(at[2]), Number(at[1]) - 1);
    withDice(0.1, () => {
      table.game.onCreatorSaid('Thirty.', Date.now());
      table.game.onCohostSentence!('Take it.');
      for (let i = 0; i < 4 && table.state().itemNumber === item + 1 && table.state().phase !== 'finished'; i++) table.wait(20_000);
    });
  }
  // (Not the thing it wants more than anything: there it does not hesitate.)
  assert.deepEqual(offered, [true, true, true, false]);
  // And on about half of them, not all: the same dice the other way.
  const none = seat([], deck, { ...LIVE, ...inOrder }, writers({ A: 6 }));
  await settled();
  withDice(0.9, () => none.begin());
  assert.doesNotMatch(none.cues.at(-1) ?? '', /think out loud/);

  // It weighs their bid in a line of its own: talk. Its answer is asked for 2.5 s after their bid, where
  // a bid that has simply gone unanswered waits 4 s.
  const live = await afterSale(LIVE, { A: 6 });
  live.they('Twelve.');
  assert.equal(live.it('Is it worth thirteen to me?'), null);
  live.wait(2400);
  assert.ok(!live.asked.some((cue) => /Now your answer/.test(cue)));
  withDice(0.99, () => live.wait(200));
  assert.match(live.asked.at(-1) ?? '', /^You have thought out loud\. Now your answer to their \$12 on Item A\. You have \$20\. Go to \$13: say just the number\. Or give it up: /);
  const talk = await afterSale(LIVE, { A: 6 });
  talk.they('Twelve.');
  assert.equal(talk.it('You scared?'), null);
  withDice(0.99, () => talk.wait(2600));
  assert.ok(!talk.asked.some((cue) => /Now your answer|still standing/.test(cue)));
  withDice(0.99, () => talk.wait(1500));
  assert.match(talk.asked.at(-1) ?? '', /^Their \$12 on Item A is still standing and you have not answered it\. /);
  // On a thing that carried the offer, at a price near its limit, the line is read by what it is made
  // of as well, the way its character is shown doing it.
  const offeredTo = seat([], deck, { ...LIVE, ...inOrder }, writers({ A: 6 }));
  await settled();
  withDice(0.1, () => offeredTo.begin());
  assert.match(offeredTo.cues.at(-1) ?? '', offer);
  assert.deepEqual(offeredTo.game.onCohostSentence!('One.'), { moved: 'one' });
  offeredTo.game.onCreatorSaid('Twelve.', Date.now());
  assert.equal(offeredTo.game.onCohostSentence!("I don't know if it's worth that."), null);
  withDice(0.99, () => offeredTo.wait(2600));
  assert.match(offeredTo.asked.at(-1) ?? '', /^You have thought out loud\. Now your answer to their \$12 on Item A\. /);
});

test('a bid of theirs that a chain has not answered is answered for it after two and a half seconds: the number, or the two words, handed to its voice', async () => {
  const handed: string[] = [];
  const say = { say: (line: string) => (handed.push(line), true) };
  // Worth another dollar to it: the bare number.
  const raise = await afterSale(CHAIN, {}, undefined, say);
  withDice(0.5, () => raise.they('Three.'));
  const before = raise.asked.length;
  raise.wait(2400);
  assert.deepEqual(handed, []);
  withDice(0.5, () => raise.wait(200));
  assert.deepEqual(handed, ['Four.']);
  assert.equal(raise.asked.length, before, 'no writer is asked');
  assert.equal(raise.held('bid'), '');
  // Past what it is worth to it: the two words (in the reference Shorts a contested item ends on them a second after the last number).
  handed.length = 0;
  const giveUp = await afterSale(CHAIN, {}, undefined, say);
  withDice(0.99, () => giveUp.they('Twelve.'));
  assert.equal(giveUp.game.quickGiveUp!(), true);
  withDice(0.99, () => giveUp.wait(2600));
  assert.deepEqual(handed, ['Take it.']);
  // In the middle of a line of its own its voice cannot be handed anything: it is asked, as before.
  const busy = await afterSale(CHAIN, {}, undefined, { say: () => false });
  withDice(0.5, () => busy.they('Three.'));
  withDice(0.5, () => busy.wait(2600));
  assert.match(busy.asked.at(-1) ?? '', /^Their \$3 on Item A is still standing and you have not answered it\. You have \$20\. Go to \$4: /);
});

test('the two words that give a thing up are handed over at once only past what the thing is worth, and never for a thing it badly wants, the one that fills their board, or a bid it cannot afford', async () => {
  const worth = await afterSale(CHAIN, { A: 5 });
  withDice(0.99, () => worth.they('Three.'));
  assert.equal(worth.game.quickGiveUp!(), false, 'still worth a raise');
  withDice(0.99, () => worth.they('Twelve.'));
  assert.equal(worth.game.quickGiveUp!(), true);
  assert.equal(worth.game.quickRaise!(), null);
  // The thing it wants most is given up in words of its own, if at all.
  const loved = await afterSale(CHAIN, { A: 9 });
  withDice(0.99, () => loved.they('Eighteen.'));
  assert.equal(loved.game.quickGiveUp!(), false);
  // A bid it cannot afford has its own line (what it has left), not the two words.
  const broke = await afterSale(CHAIN, { A: 5 });
  withDice(0.99, () => broke.they('Twenty.'));
  assert.equal(broke.game.quickGiveUp!(), false);
  // A voice that calls its moves is never handed words.
  const called = play([], deck, { moveFirst: true });
  called.game.onAction({ kind: 'bid', amount: 19 });
  assert.equal(called.game.quickGiveUp!(), false);
  // The thing that would fill their board and end the bidding: it fights for that one.
  const table = seat([], { ...deck, style: 'draft' }, { ...CHAIN, ...inOrder }, writers());
  await settled();
  withDice(0.99, () => {
    table.begin();
    table.game.onCreatorSaid('One.', Date.now());
    table.game.onCohostSentence!('Take it.');
    for (let i = 0; i < 4 && table.state().itemNumber === 1; i++) table.wait(20_000);
    table.game.onCreatorSaid('Nineteen.', Date.now());
  });
  assert.deepEqual(table.state().highBid, { by: 'creator', amount: 19 });
  assert.equal(table.game.quickGiveUp!(), false);
});

test('when they bring their own life in the game waits: nothing is read or asked for until the hold is over, or four seconds of quiet end it', async () => {
  // Between two things: the reader, who would have come in at the first breath.
  const table = await afterSale(CHAIN);
  table.it('Two.');
  withDice(0.99, () => table.they('Take it.'));
  const read = table.read.length;
  table.game.pause!(25_000);
  table.quiet.ms = 1000;
  table.wait(10_000);
  assert.equal(table.read.length, read, 'the reader waits');
  table.quiet.ms = 4100;
  withDice(0.99, () => table.wait(100));
  assert.equal(table.read.length, read + 1, 'four seconds of quiet end the hold');
  // A bid of theirs it has not answered: it is not chased while they are telling it something.
  withDice(0.5, () => table.they('Three.'));
  table.game.pause!(25_000);
  const asked = table.asked.length;
  table.quiet.ms = 2000;
  table.wait(10_000);
  assert.equal(table.asked.length, asked);
  assert.equal(table.state().phase, 'bidding');
  // The hold is its own limit: twenty-five seconds on, the game goes on.
  withDice(0.5, () => table.wait(15_100));
  assert.match(table.asked.at(-1) ?? '', /^Their \$3 on Item B is still standing and you have not answered it\./);

  // After a sale to them: the line held for their word about the thing gives way, and nothing is asked.
  const sold = await afterSale(CHAIN, { A: 2 });
  sold.they('One.');
  sold.it('Two.');
  sold.they('Three.');
  sold.it('Take it.');
  assert.equal(sold.held('sale'), 'Item A went to them for $3. If they say something, answer it in a few words.');
  sold.game.pause!(25_000);
  assert.equal(sold.held('sale'), '');
  const live = await afterSale(LIVE, { A: 2 });
  live.they('One.');
  live.it('Two.');
  live.they('Three.');
  live.it('Take it.');
  live.game.pause!(25_000);
  live.quiet.ms = 2000;
  withDice(0.5, () => live.wait(5000));
  assert.ok(!live.asked.some((cue) => /nobody has said a word/.test(cue)));
  assert.equal(live.read.length, 1);

  // The leftovers wait too.
  const handing = withDice(0.99, () => play([], bunker, { order: ['a', 'b', 'c', 'd'] }));
  handing.game.onAction({ kind: 'bid', amount: 20 });
  handing.wait(4100);
  withDice(0.99, () => handing.wait(3000));
  assert.equal(handing.read.at(-1), 'Wi-Fi goes to Gremlin.');
  handing.game.pause!(25_000);
  handing.quiet.ms = 3000;
  handing.wait(6000);
  assert.equal(handing.read.at(-1), 'Wi-Fi goes to Gremlin.');
  handing.quiet.ms = 4100;
  handing.wait(100);
  assert.equal(handing.read.at(-1), 'A hot tub goes to Gremlin.');

  // What keeps a game from hanging still runs: a bid that has stood a minute goes at a breath.
  const stood = play();
  stood.cohostBids(2);
  stood.game.pause!(120_000);
  stood.quiet.ms = 700;
  stood.wait(59_000);
  assert.equal(stood.state().phase, 'bidding');
  stood.wait(1100);
  assert.equal(stood.state().phase, 'sold');
});

test('the reader leaves room for an answer to a voice at their microphone that has not been answered: 2.2 s on a voice that hears the room, 3 s on a chain', async () => {
  for (const [voice, room] of [[LIVE, 2200], [CHAIN, 3000]] as const) {
    const mic = { voiced: 0, quiet: 60_000 };
    const table = await afterSale(voice, {}, undefined, { creatorVoicedSinceItsLine: () => mic.voiced, micQuietFor: () => mic.quiet });
    table.it('Two.');
    withDice(0.1, () => table.they('Take it.')); // a cheap win nobody fought it for, and it says nothing: the reader would come at the first breath
    const read = table.read.length;
    // They have said something since, which the ears have not written down yet: it may be for the cohost.
    // (The reader came in on, or within 1.2 s of, talk aimed at the cohost 8 times in 46.)
    mic.voiced = 800;
    mic.quiet = 500;
    table.quiet.ms = 1000;
    table.wait(2100);
    assert.equal(table.read.length, read, 'a breath is not room for an answer');
    table.quiet.ms = room - 100;
    table.wait(100);
    assert.equal(table.read.length, read);
    table.quiet.ms = room + 50;
    withDice(0.99, () => table.wait(100));
    assert.equal(table.read.length, read + 1);

    // All of their voice has been read, and it was a move: nothing is owed to "Take it." but the next thing.
    const moved = await afterSale(voice, {}, undefined, { creatorVoicedSinceItsLine: () => mic.voiced, micQuietFor: () => mic.quiet });
    moved.it('Two.');
    withDice(0.1, () => moved.they('Take it.'));
    mic.voiced = 800;
    mic.quiet = 60_000;
    moved.quiet.ms = 1000;
    withDice(0.99, () => moved.wait(2100));
    assert.equal(moved.read.length, read + 1);
  }
});

// ---------- The mystery draft (2026-11-25, ranks 31 and 32, against ten muted drafts of The Last Picks) ----------

const mysteryDeck: Deck = { ...bunker, slots: 4, style: 'draft', secret: true, goal: 'surviving a zombie outbreak' };

/** The wants writer for the bunker's four things, A to D in order (5 where not given). */
const bunkerWriters = (wants: Parameters<typeof writers>[0] = {}) => ({
  think: async (system: string) => (/how much THIS player wants/.test(system) ? bunker.items.map((item, at) => `${item.name} | ${wants[(['A', 'B', 'C', 'D'] as const)[at]!] ?? 5} | it keeps the lights on`).join('\n') : null),
});
/** A mystery draft set up like afterSale's: the items in order, the writers answered, the first thing read with nothing dealt. */
async function mysteryTable(voice: GameOptions, wants: Parameters<typeof writers>[0] = {}, createDice?: number) {
  const notes: [string, string | undefined][] = [];
  const make = () => seat([], mysteryDeck, { ...voice, ...inOrder }, { ...bunkerWriters(wants), aside: (text, name) => void notes.push([text, name]) });
  const table = createDice === undefined ? make() : withDice(createDice, make);
  await settled();
  withDice(0.99, () => table.begin());
  table.lines.push('Here we go.');
  const they = (text: string) => table.game.onCreatorSaid(text, Date.now());
  const it = (text: string) => {
    table.lines.push(text);
    return table.game.onCohostSentence!(text);
  };
  const held = (name: string) => notes.findLast(([, kept]) => kept === name)?.[0];
  /** On to the next thing, with the dice given for its reveal. */
  const next = (dice: number) =>
    withDice(dice, () => {
      const item = table.state().itemNumber;
      for (let i = 0; i < 4 && table.state().itemNumber === item && table.state().phase !== 'finished'; i++) table.wait(20_000);
    });
  return { ...table, notes, they, it, held, next };
}
/** The cue that put a thing up, in a mystery draft. */
const putUp = (cues: string[], name: string) => cues.find((cue) => cue.startsWith(`The reader just put up: ${name}`)) ?? '';
/** The four lengths a line about a sale is dealt in the mystery draft. */
const SIZE = '(?:One sound or one word|Five words or fewer|One line, ten words or fewer|Let it run, three short sentences at most)';

test('the mystery draft has its own rules: the numbers of the muted drafts, and none of the build-off\'s that say the opposite', () => {
  const rules = play([], mysteryDeck, LIVE).game.rules;
  for (const said of [
    /- Bids are small and quick and mostly just the number\. Openers are tiny, a dollar is fine, and raises go a dollar at a time, a second apart, for as long as you both want the thing\. About half the things go to the first bid\. Once or twice a game one of you goes big on the thing you are sure is the prize\./,
    /An opening bid can be zero: the thing is yours for nothing unless they bid, and any dollar beats it\./,
    // (A verdict of its own, about a third of the time, since 2026-11-25: "a detail you love or hate" made
    // one onlooker's sentence on every thing, mostly its card said back, mystery-sonnet-scripted.)
    /- Before the first number, about a third of the time, your own verdict on the thing in five words or fewer, from yourself: never what its card says, which they can see\. Keen or curious far more often than dismissive, and never a put-down of a thing you then bid on\. The rest of the time, a sound or the number alone\./,
    // (Nothing "set aside": the words were said, "It was already set aside.", mystery-gemini-replay 147.7.)
    /- An item nobody bids on waits, and is handed out at the end\./,
    /Give it up the way it is done in this game: "You got it\." about half the time, "You can have it\." or "Take it\." the rest\. About half of them carry a doubt in the same breath, ten words or fewer: you do not know what it is for, or what better one of its kind you think is still coming\./,
    // (2026-11-25, rank 20 of the judged test games: "Okay, you're ahead. I'm just sore." to his claim just after the reveal.)
    /- Nobody has won until the last thing is read back\. If they claim it before then, name your best pick or say nobody knows yet, in one line\. The one concession, if it is yours, comes at the very end\./,
    /- Nobody knows what is good here\. Letting a thing go to their first bid is normal\./,
    /- Most of what you say is about the thing on the block and about your own lineup\./,
  ]) assert.match(rules, said);
  assert.doesNotMatch(rules, /SAY WHAT YOU ARE UP TO|The first thing said about a new item is a bid|Letting the creator take something good|That goes straight in my bunker|About one in seven carries|you may think out loud|under your hunch|your hunch says a better one|set aside|a detail of it you love or hate/);
  // The build-off keeps its own.
  const buildOff = play([], bunker, LIVE).game.rules;
  assert.match(buildOff, /SAY WHAT YOU ARE UP TO/);
  assert.match(buildOff, /Letting the creator take something good for a dollar or two is how you lose/);
  assert.doesNotMatch(buildOff, /You got it|Nobody knows what is good here|opening bid can be zero|Nobody has won until/);
  // Its private aim never needs the category: which two things are best, or which one they clearly want, nobody knows.
  for (let i = 0; i < 40; i++) assert.doesNotMatch(play([], mysteryDeck, LIVE).game.rules, /YOUR PRIVATE AIM THIS GAME: (?:get the two best|never let them have a bargain|get under their skin)/);
});

test('a mystery thing is put up in four parts and under ninety words: the thing with its card marked as theirs to see, the money, at most one ask for its hunch, and one dealt opening', () => {
  let withoutHunch = 0;
  let lines = 0;
  let cold = 0;
  let toldOnes = 0;
  // (A long card, as a deck writer may give one: nine words with the name.)
  const longCard: Deck = { ...mysteryDeck, items: [{ id: 'a', name: 'A stand-up comedian', blurb: 'Trying out new material on you, all night.' }, ...bunker.items.slice(1)] };
  for (const voice of [LIVE, CHAIN]) {
    for (let g = 0; g < 150; g++) {
      const table = play([], longCard, voice);
      const hunches: number[] = [];
      for (let at = 0; at < 4 && table.state().phase !== 'finished'; at++) {
        const name = table.state().current?.name ?? '';
        const cue = putUp(table.cues, name);
        assert.ok(cue, `no cue for ${name}`);
        assert.ok(words(cue) < 90, `${words(cue)} words: ${cue}`);
        // (Its card marked as on their screen, and no slot count, since 2026-11-25: the card was said back on
        // most things, and "that's three in my lineup" came of the count, mystery-sonnet-scripted 104.3.)
        assert.match(cue, /^The reader just put up: [^(.]+(?: \([^)]+; never say it back\))?\. You have \$\d+; they have \$\d+\. /);
        assert.doesNotMatch(cue, /slots filled|a detail you love or hate/);
        assert.doesNotMatch(cue, /Who wants|disgust|definitely|completely sure|category theory/);
        // (And on a live voice the hedge's two openings, meant to be said, since the review of 2026-11-25: the
        // line before a number is an opinion cue, see the test of that.)
        for (const said of quoted(cue)) assert.ok(['"Zero."', '"I\'ll start at zero."', ...(voice === LIVE ? ['"I think"', '"I feel like"'] : [])].includes(said), `quoted: ${said}`);
        // A line and an opener in one cue are two sentences, said so: a chain voice cuts a line to its first
        // sentence three times in four otherwise, and the number is the second.
        if (/[Oo]pen at/.test(cue) && /Before any number|Say what this draft might be|If this thing fits your hunch|exactly what this draft is/.test(cue) && voice === CHAIN) assert.match(cue, /[Tt]wo short sentences/);
        if (/Say what this draft might be|If this thing fits your hunch/.test(cue)) hunches.push(at);
        else {
          withoutHunch += 1;
          if (/Before any number/.test(cue)) lines += 1;
          if (/Unimpressed, and then you do not bid on it\./.test(cue)) cold += 1;
        }
        // Told and not asked only on a chain, and only when it has nothing to say before their number.
        if (table.told.includes(cue)) {
          toldOnes += 1;
          assert.equal(voice, CHAIN, cue);
          assert.doesNotMatch(cue, /Before any number|hunch|Open at|sound/);
        }
        // Each thing goes to one of them in turn, so that the boards fill as they would.
        if (at % 2 === 0) table.game.onAction({ kind: 'bid', amount: 1 });
        else table.cohostBids(1);
        table.game.onAction({ kind: 'sold' });
        for (let i = 0; i < 4 && table.state().itemNumber === at + 1 && table.state().phase !== 'finished'; i++) table.wait(20_000);
      }
      // Its hunch: asked on the first thing or the second, and once more from the third, two things on at least.
      assert.ok(hunches.length >= 1 && hunches.length <= 2, `hunch asked on ${hunches.join(', ')}`);
      assert.ok(hunches[0]! <= 1, `first hunch on thing ${hunches[0]! + 1}`);
      if (hunches.length === 2) assert.ok(hunches[1]! >= 2 && hunches[1]! - hunches[0]! >= 2, `second hunch on thing ${hunches[1]! + 1}`);
    }
  }
  // About a third get a line before any number, and a few of those are unimpressed, never on a thing it
  // then bids on. (Six in ten until 2026-11-25, on top of the hunch, prize and bait sentences: a line before
  // the number on 100, 100 and 83% of things in the test games of that day, against 59% in the muted drafts.)
  assert.ok(lines / withoutHunch > 0.22 && lines / withoutHunch < 0.5, `a line before any number on ${lines} of ${withoutHunch}`);
  assert.ok(cold > 0 && cold / lines < 0.3, `unimpressed ${cold} of ${lines}`);
  assert.ok(toldOnes > 20, `told ${toldOnes}`);
});

test('a thing it scores 3 or less goes to their first bid: said with the thing, opened at zero if at all, and given up in the words dealt for it', async () => {
  const live = await mysteryTable(LIVE, { A: 2 });
  const cue = putUp(live.cues, 'A doctor');
  assert.match(cue, /You do not care for this one: let their first bid have it\./);
  assert.doesNotMatch(cue, /Stop at about/);
  // Opened at all, it opens at zero: "mine unless you want it".
  let zeroes = 0;
  for (let i = 0; i < 60; i++) {
    const table = seat([], mysteryDeck, { ...LIVE, ...inOrder }, bunkerWriters({ A: 2 }));
    await settled();
    table.begin();
    const first = putUp(table.cues, 'A doctor');
    if (!/[Oo]pen at/.test(first)) continue;
    zeroes += 1;
    assert.match(first, /[Oo]pen at zero: say "Zero\."/);
  }
  assert.ok(zeroes > 15 && zeroes < 50, `opened ${zeroes} of 60, at zero`);
  // Their first bid has it: the order says so, and a chain's voice is handed the words dealt for it, or
  // its writer has them when a doubt rides on them.
  // (Their number said back as a question first is part of the words, about one in three of them: see
  // ECHO_SHARE. The voice's line is read a sentence at a time, as the socket hands it over.)
  const gave: string[] = [];
  for (let i = 0; i < 40; i++) {
    const chain = await mysteryTable(CHAIN, { A: 2 });
    chain.they('One.');
    assert.match(chain.held('bid') ?? '', /^Their \$1 on A doctor is the high bid\. You have \$20\. Let them have it: say (?:their number back as a question, then )?"(?:You got it\.|You can have it\.|Take it\.)"/);
    const quick = chain.game.quickLine!('One.');
    if (!quick) {
      assert.match(chain.held('bid') ?? '', /in the same breath, that you do not know what it is for, in ten words or fewer/);
      continue;
    }
    gave.push(quick.line);
    if (/^One\? /.test(quick.line)) assert.match(chain.held('bid') ?? '', /Let them have it: say their number back as a question, then "/);
    const moves = quick.line.split(/(?<=[.!?])\s+/).map((sentence) => chain.it(sentence));
    assert.deepEqual(moves.at(-1), { moved: 'take' });
    assert.ok(moves.slice(0, -1).every((move) => move === null), 'their number said back is no bid');
    assert.deepEqual(chain.state().players.creator.lineup.map((slot) => [slot.item.name, slot.price]), [['A doctor', 1]]);
  }
  assert.ok(gave.length > 8 && gave.length < 32, `handed the words ${gave.length} of 40`);
  assert.ok(gave.filter((line) => line.endsWith('You got it.')).length >= gave.length / 4, gave.join(' '));
  const echoes = gave.filter((line) => /^One\? (?:You got it\.|You can have it\.|Take it\.)$/.test(line)).length;
  assert.ok(echoes > 0 && echoes < gave.length * 0.7, `their number back on ${echoes} of ${gave.length}`);
  // A thing it wants is not given up to their dollar: the quick words there are a raise.
  const wanted = await mysteryTable(CHAIN, { A: 9 });
  wanted.they('One.');
  assert.equal(wanted.game.quickLine!('One.'), null);
});

test('with the category a secret an opening bid can be zero: unanswered it sells for nothing, any dollar beats it, and nowhere else is zero a bid', async () => {
  const live = await mysteryTable(LIVE);
  assert.deepEqual(live.it('Zero.'), { moved: 'zero' });
  assert.deepEqual(live.state().highBid, { by: 'cohost', amount: 0 });
  // Nobody is weighing it up, so nothing leans on them, and it goes as any unanswered bid does.
  const before = live.asked.length;
  withDice(0.5, () => live.wait(4900));
  assert.equal(live.state().phase, 'bidding');
  withDice(0.99, () => live.wait(200));
  assert.equal(live.state().phase, 'sold');
  assert.ok(!live.asked.slice(before).some((cue) => /They are thinking/.test(cue)), 'no lean on a zero');
  assert.deepEqual(live.state().players.cohost.lineup.map((slot) => [slot.item.name, slot.price]), [['A doctor', 0]]);
  assert.equal(live.state().players.cohost.budget, 20);
  assert.ok(live.sounds.includes('sale'), 'the sale sound');
  assert.match(live.cues.at(-1) ?? '', /^A doctor went to you for nothing\./);
  // Any dollar beats it.
  const beaten = await mysteryTable(LIVE);
  beaten.it("I'll start at zero.");
  beaten.they('One.');
  assert.deepEqual(beaten.state().highBid, { by: 'creator', amount: 1 });
  // The creator can open at zero too, and only open.
  const theirs = await mysteryTable(CHAIN);
  theirs.they('Zero.');
  assert.deepEqual(theirs.state().highBid, { by: 'creator', amount: 0 });
  assert.match(theirs.held('bid') ?? '', /^Their opening bid of zero on A doctor is the high bid\. You have \$20\. Go to \$1: /);
  const quick = theirs.game.quickRaise!();
  if (quick) assert.deepEqual(quick, { over: 0, to: 1 });
  const after = await mysteryTable(LIVE);
  after.they('Two.');
  after.they('Zero.');
  assert.equal(after.it('Zero.'), null);
  assert.deepEqual(after.state().highBid, { by: 'creator', amount: 2 });
  // In a build-off zero is never a bid, from either of them.
  const buildOff = await afterSale(LIVE);
  buildOff.they('Zero.');
  assert.equal(buildOff.it('Zero.'), null);
  assert.equal(buildOff.state().highBid, null);
});

test('"You got it." gives a thing up in the mystery draft, from either side, only where it can mean that', async () => {
  const given = await mysteryTable(LIVE);
  given.it('Two.');
  given.they('You got it.');
  assert.deepEqual(given.state().players.cohost.lineup.map((slot) => [slot.item.name, slot.price]), [['A doctor', 2]]);
  // With a number in it, it is not that; in a build-off the words are praise.
  const priced = await mysteryTable(LIVE);
  priced.it('Two.');
  priced.they('You got it for two.');
  assert.equal(priced.state().phase, 'bidding');
  const buildOff = await afterSale(LIVE);
  buildOff.it('Two.');
  buildOff.they('You got it.');
  assert.equal(buildOff.state().phase, 'bidding');
  // From the cohost, to their bid, with a doubt riding on it.
  const its = await mysteryTable(CHAIN);
  its.they('Three.');
  assert.deepEqual(its.it('You got it, no idea what that is.'), { moved: 'take' });
  assert.deepEqual(its.state().players.creator.lineup.map((slot) => [slot.item.name, slot.price]), [['A doctor', 3]]);
  const notIts = await afterSale(CHAIN);
  notIts.they('Three.');
  assert.equal(notIts.it('You got it.'), null);
  assert.equal(notIts.state().phase, 'bidding');
  // Said while it holds the bid, it is wrong about the board, and its line is written again.
  const holding = await mysteryTable(CHAIN);
  holding.it('Two.');
  assert.match(holding.game.vetLine!('You got it.') ?? '', /You hold the high bid on A doctor at \$2, so there is nothing for you to give up/);
});

test('once in about six games in ten it goes big on the thing its hunch says wins the draft: as high as $10 to $14, with one jump of three to five', async () => {
  let prizes = 0;
  for (let g = 0; g < 200; g++) {
    const table = await mysteryTable(CHAIN, { B: 9 });
    table.game.onAction({ kind: 'bid', amount: 1 });
    table.game.onAction({ kind: 'sold' });
    table.next(0.99);
    const cue = putUp(table.cues, 'Wi-Fi');
    assert.ok(cue, 'Wi-Fi put up');
    if (!/This is the one you want most in this draft/.test(cue)) continue;
    prizes += 1;
    // (Not "the one your hunch says wins the draft" since 2026-11-25: an ask about the category outside any count, rank 5.)
    assert.match(cue, /This is the one you want most in this draft\. Jump them by three to five dollars once, and go as high as \$1[0-4]\. You are sure\./);
    assert.doesNotMatch(cue, /Unimpressed|Stop at about/);
  }
  assert.ok(prizes > 90 && prizes < 150, `a prize in ${prizes} games of 200`);
  // In such a game: the jump once, then a dollar at a time, up to the number it was given.
  const table = await mysteryTable(CHAIN, { B: 9 }, 0.1);
  table.game.onAction({ kind: 'bid', amount: 1 });
  table.game.onAction({ kind: 'sold' });
  table.next(0.99);
  assert.match(putUp(table.cues, 'Wi-Fi'), /go as high as \$14\. You are sure\. Then wait for their number\.$/);
  withDice(0.99, () => table.they('Two.'));
  assert.match(table.held('bid') ?? '', /Jump to \$7: /);
  table.it('Seven.');
  withDice(0.99, () => table.they('Eight.'));
  assert.match(table.held('bid') ?? '', /Go to \$9: /);
  table.it('Nine.');
  withDice(0.99, () => table.they('Fourteen.'));
  assert.match(table.held('bid') ?? '', /Let them have it: /);
});

test('the mirror of the prize: once a game it runs them up on a thing it does not care for, lets it go at about $8, and owns up', async () => {
  const table = await mysteryTable(CHAIN, { B: 2, C: 2 }, 0.9); // (no prize this game)
  table.game.onAction({ kind: 'bid', amount: 1 });
  table.game.onAction({ kind: 'sold' });
  table.next(0.3);
  assert.match(putUp(table.cues, 'Wi-Fi'), /You do not care for this one, but if they bid on it, run them up a dollar at a time to about \$8 and then let it go\./);
  if (table.state().highBid?.by !== 'cohost') table.it('Zero.');
  table.they('One.');
  assert.match(table.held('bid') ?? '', /Go to \$2: /);
  for (const [mine, theirs] of [['Two.', 'Three.'], ['Four.', 'Five.'], ['Six.', 'Seven.']]) {
    table.it(mine!);
    table.they(theirs!);
  }
  assert.deepEqual(table.state().highBid, { by: 'creator', amount: 7 });
  table.it('Eight.');
  table.they('Nine.');
  assert.match(table.held('bid') ?? '', /Let them have it: /);
  assert.deepEqual(table.it('Take it.'), { moved: 'take' });
  assert.match(dealtLine(table), new RegExp(`^Wi-Fi went to them for \\$9 and nobody has said a word\\. You were only running it up so they would spend, and they did\\. ${SIZE}: tell them they are stuck with it, pleased with yourself\\.$`));
  // Once a game: the next thing it scores 3 or less goes to their first bid.
  table.next(0.3);
  const next = putUp(table.cues, 'A hot tub');
  assert.match(next, /You do not care for this one: let their first bid have it\./);
  assert.doesNotMatch(next, /run them up/);
});

test('a sale in the mystery draft is the fact and one beat at a dealt length, never a verdict on the thing, and one in five gets nothing', async () => {
  let asked = 0;
  let quiet = 0;
  let longOnes = 0;
  for (let g = 0; g < 200; g++) {
    const table = await mysteryTable(LIVE);
    table.it('Two.');
    for (let i = 0; i < 3 && table.state().phase === 'bidding'; i++) table.wait(4000);
    const cue = table.cues.find((c) => c.startsWith('A doctor went to you for $2.')) ?? '';
    assert.ok(cue, 'the sale cue');
    if (table.told.includes(cue)) {
      quiet += 1;
      assert.equal(cue, 'A doctor went to you for $2.');
      continue;
    }
    asked += 1;
    assert.ok(words(cue) < 60, `${words(cue)} words: ${cue}`);
    // (Never wondering out loud what it has just bought, since 2026-11-25, rank 19: with the reader heard
    // clearly it read as losing track of what it owns, "Wait, so did I actually win it?")
    // (Let run, the line is the win itself, with no sums and no reasons, since 2026-11-25: asked how glad
    // it was about the price at that length, it explained the price, "Got him, and that's three in my
    // lineup. I've got a dollar left, so I'm broke now...", mystery-sonnet-scripted 104.3.)
    if (/^A doctor went to you for \$2\. Let it run/.test(cue)) {
      longOnes += 1;
      assert.match(cue, /^A doctor went to you for \$2\. Let it run, three short sentences at most: (?:the win itself, how good it is to have it, its name again or a taunt at them|a groan at owning it at that price)\. No sums and no reasons\./);
      assert.doesNotMatch(cue, /down to \$|say so in passing/, 'no word on its money rides on it');
    } else assert.match(cue, new RegExp(`^A doctor went to you for \\$2\\. ${SIZE}: (?:how glad you are about the price|how sorry you are about the price)\\.`));
    assert.doesNotMatch(cue, /good one|did not want|run the thing|stuck with|Nobody fought you|If they ask why|Still on your mind|wonder out loud|just bought/);
  }
  assert.ok(quiet > 15 && quiet < 70, `nothing on ${quiet} of 200`);
  assert.ok(asked > 100, `asked on ${asked} of 200`);
  // (The long size is dealt one time in ten, on its own die: it came up on all three such sales in the
  // test games of 2026-11-25, and the judges asked whether the dice were shared. They are not.)
  assert.ok(longOnes > 2 && longOnes / asked < 0.2, `let run on ${longOnes} of ${asked}`);
  // A sale to them: a question about what they want the thing for, as the asker deals it, and never credit for a good buy.
  // (A chain's writer is handed only the fact for its answer to their next sentence, since 2026-11-25:
  // the question comes after that answer, or, with nobody saying a word, at the held line's moment.)
  let questions = 0;
  for (let g = 0; g < 100; g++) {
    const table = await mysteryTable(CHAIN, { A: 9 });
    table.game.onAction({ kind: 'bid', amount: 3 });
    table.game.onAction({ kind: 'sold' });
    assert.match(table.held('sale') ?? '', /^A doctor went to them for \$3\. If they say something, answer it in a few words\.$/);
    const before = table.asked.length;
    withDice(0.99, () => table.wait(2600));
    const asked = table.asked.slice(before);
    if (asked.some((cue) => /^A doctor is theirs for \$3 and nobody has said a word\. Ask them what they want A doctor for, six words or fewer, then stop\. Your next line is made from their answer\.$/.test(cue))) questions += 1;
    else assert.ok(!asked.some((cue) => /good one/.test(cue)), asked.join('\n'));
  }
  assert.ok(questions > 40 && questions < 80, `asked ${questions} of 100`);
});

test('in the mystery draft a bid is dealt from the muted drafts\' own pack of twenty: bare eleven, "I\'ll go" five, twice two, a doubt or a hunch two', async () => {
  const table = seat([], { ...mysteryDeck, budget: 100 }, inOrder, bunkerWriters({ A: 8 }));
  await settled();
  withDice(0.99, () => table.begin());
  const pack: string[] = [];
  for (let amount = 1; amount <= 20; amount++) {
    table.game.onAction({ kind: 'bid', amount });
    pack.push(/call place_bid and (.+?)\. Or give it up/.exec(table.asked.at(-1) ?? '')?.[1] ?? '');
  }
  const count = (form: string) => pack.filter((dealt) => dealt === form).length;
  assert.equal(count('say just the number'), 11);
  assert.equal(count('say "I\'ll go" and the number'), 5);
  assert.equal(count('say the number twice, in one breath'), 2);
  assert.equal(count('say the number first and, in the same breath, your hunch or a doubt about what the thing is for, in six words or fewer'), 2);
  // And every raise is a dollar: no jump but the prize's.
  assert.ok(table.asked.slice(-20).every((cue) => /Go to \$\d+: /.test(cue)), 'a dollar at a time');
});

// ---------- The end of the mystery draft, and the hunches (2026-11-25, ranks 14 and 15) ----------

/** A judge's reading of both boards: the creator's (A) plainly the better, its own priciest pick their worst. */
const CREATOR_BETTER = { better: 'A', best: { A: 'A doctor', B: 'A generator' }, worst: { A: 'Wi-Fi', B: 'A hot tub' }, guess: { A: '', B: '' } };
/**
 * A mystery draft of two slots for the creator to fill with the first two things (a doctor for $3,
 * Wi-Fi for $7), so that the hot tub and the generator are left to hand to the cohost. The careful
 * model answers with `judge` (null: no answer), and what it was asked is kept.
 */
async function endTable(voice: GameOptions, judge: Record<string, unknown> | null, createDice?: number, theDeck: Deck = mysteryDeck, extra: Partial<Set> = {}) {
  const judgeAsked: string[] = [];
  const notes: [string, string | undefined][] = [];
  const make = () =>
    seat([], { ...theDeck, slots: 2 }, { ...voice, ...inOrder, creatorName: 'Joel' }, {
      ...bunkerWriters(),
      thinkWell: async (_system, user) => (judgeAsked.push(user), judge ? `Here it is: ${JSON.stringify(judge)}` : null),
      aside: (text, name) => void notes.push([text, name]),
      ...extra,
    });
  const table = createDice === undefined ? make() : withDice(createDice, make);
  await settled();
  withDice(0.99, () => table.begin());
  const they = (text: string) => table.game.onCreatorSaid(text, Date.now());
  const it = (text: string) => (table.lines.push(text), table.game.onCohostSentence!(text));
  /** The creator buys the thing on the block by hand, and the reader goes on. */
  const buys = (amount: number) =>
    withDice(0.99, () => {
      const item = table.state().itemNumber;
      table.game.onAction({ kind: 'bid', amount });
      table.game.onAction({ kind: 'sold' });
      for (let i = 0; i < 6 && table.state().itemNumber === item && table.state().phase !== 'finished' && !table.read.includes('Joel, your list is done.'); i++) table.wait(20_000);
    });
  /** On to the end of the draft, the judge's answer in, a step at a time with the dice given. */
  const toTheEnd = async (dice: number, until: (cue: string) => boolean = (cue) => /^Both lineups have been read\./.test(cue)) => {
    await settled();
    withDice(dice, () => {
      for (let i = 0; i < 30 && !until(table.asked.at(-1) ?? ''); i++) table.wait(20_000);
    });
  };
  return { ...table, judgeAsked, notes, they, it, buys, toTheEnd };
}

test('the end of a mystery draft: whose list is done, each leftover by name, the category, both lineups read back with a reaction to most, and one line to end on', async () => {
  const table = await endTable(LIVE, CREATOR_BETTER);
  table.buys(3);
  table.buys(7);
  // The reader says whose list is done; nothing is handed yet, and the category is still a secret.
  assert.equal(table.read.at(-1), 'Joel, your list is done.');
  assert.equal(table.state().players.cohost.lineup.length, 0);
  assert.equal(table.state().goal, '');
  // The judge was asked once, with both boards as they will be, the cards, and that nobody guessed.
  assert.equal(table.judgeAsked.length, 1);
  assert.match(table.judgeAsked[0]!, /^Category: surviving a zombie outbreak\.\nBoard A: A doctor \(A real one, with a full kit\); Wi-Fi \(Works\. Nobody else is online\)\.\nBoard B: A hot tub \(Uses most of the water\); A generator\.\nA made no guess at the category\.\nB made no guess at the category\.\nReply as JSON: /);
  const from = table.read.length - 1;
  const askedFrom = table.asked.length;
  await table.toTheEnd(0.5);
  assert.deepEqual(table.read.slice(from), [
    'Joel, your list is done.',
    "Gremlin, you're left with a hot tub.",
    '...and a generator.',
    'The category was: surviving a zombie outbreak.',
    // The board the category flatters first, its worst overpay with its price, its best last; then the wrecked board, its worst last.
    'Joel, you got Wi-Fi.',
    'For seven dollars.',
    'And finally, a doctor.',
    'Gremlin, you got a generator.',
    'And finally, a hot tub.',
  ]);
  for (const line of table.read) assert.ok(table.game.lines.includes(line), `"${line}" was not prepared`);
  assert.deepEqual(table.asked.slice(askedFrom), [
    // One leftover gets a reaction, with its card; the first thing it is told leads with the bidding being over.
    'The bidding is over. The reader just handed you A generator. Three words or fewer about the thing itself: nobody knows the category yet.',
    // As the category line starts: one reaction to one pick, named by the judge.
    // (No category words in it either since 2026-11-25: the reveal line set the pattern the read-back copied.)
    'The category is out: surviving a zombie outbreak. One reaction, six words or fewer, about ONE pick: your best one for this, a generator, or their worst, Wi-Fi. No category words, no verdict, no theory, no reasons.',
    // (No category words since 2026-11-25, rank 18: "Bagpipes. In a lift." "Three pizzas in a lift.";
    // and its own disaster with how it came to own it, rank 19: here a leftover handed to it.)
    // (With the price, a reaction to the buy and never the sum, since the second round's rank 5: "You paid
    // six." to "For six dollars.", mystery-gemini-scripted 147.0.)
    // (No laugh asked of a voice that says it as a word, since the review of 2026-11-25: see WITHOUT_A_LAUGH.)
    'The reader: "Joel, you got Wi-Fi. For seven dollars.". One reaction, one to five words, to what was paid for THAT thing: a sound of disbelief at what they paid for it. Never the sum, no category words, no defence.',
    'The reader: "And finally, a doctor.". One reaction, one to five words, to THAT thing: grudging credit for their good one. No category words, no defence, no reason.',
    'The reader: "Gremlin, you got a generator.". One reaction, one to five words, to THAT thing: good or bad, in a friend\'s words, or its name said with feeling. No category words, no defence, no reason.',
    'The reader: "And finally, a hot tub.". It was handed to you at the end. One reaction, one to five words, to THAT thing: a groan at being stuck with it. No category words, no defence, no reason.',
    // Its board is plainly the worse: it owns it, naming its worst pick.
    'Both lineups have been read. Their lineup is the better one for this. Say so in six words or fewer, laughing at yourself, naming your worst pick, a hot tub. Defend nothing. If they rub it in, take it.',
  ]);
  const s = table.state();
  assert.equal(s.phase, 'finished');
  assert.equal(s.goal, 'surviving a zombie outbreak');
  assert.deepEqual(s.players.cohost.lineup.map((slot) => [slot.item.name, slot.price]), [['A hot tub', 0], ['A generator', 0]]);
  // And that is the end: nothing more is read or asked.
  const [reads, asks] = [table.read.length, table.asked.length];
  for (let i = 0; i < 5; i++) table.wait(20_000);
  assert.deepEqual([table.read.length, table.asked.length], [reads, asks]);
});

test('at the end of a mystery draft a leftover goes on the board as the reader names it, and the record marks it as handed out', async () => {
  const table = await endTable(CHAIN, CREATOR_BETTER);
  table.buys(3);
  table.buys(7);
  // (A chain's writer is told, with their next sentence, that the bidding is over.)
  assert.equal(table.told.at(-1), 'The bidding is over. Their list is done, and what is left is being handed out.');
  assert.equal(table.game.logEntry().handOut, undefined, 'the last sale is a sale');
  await settled();
  withDice(0.5, () => table.wait(20_000));
  assert.equal(table.read.at(-1), "Gremlin, you're left with a hot tub.");
  assert.equal(table.state().phase, 'sold');
  assert.equal(table.state().current?.name, 'A hot tub');
  assert.deepEqual(table.state().lastResult && [table.state().lastResult!.item.name, table.state().lastResult!.winner, table.state().lastResult!.price], ['A hot tub', 'cohost', 0]);
  assert.equal(table.game.logEntry().handOut, true);
  assert.equal(table.state().goal, '');
  assert.match(table.game.whereItStands!(), /^the bidding is over and the reader is handing out what is left: A hot tub has just gone to you for nothing/);
  // The one it is not asked about, it is told of, on a chain; the other is asked, with no lead.
  assert.equal(table.told.at(-1), 'The reader handed you A hot tub (Uses most of the water).');
  withDice(0.5, () => table.wait(20_000));
  assert.equal(table.asked.at(-1), 'The reader just handed you A generator. Three words or fewer about the thing itself: nobody knows the category yet.');
  // On a chain voice the reaction to the reveal opens on an acted sound, by the judge: their priciest pick is their worst.
  withDice(0.5, () => table.wait(20_000));
  assert.equal(table.read.at(-1), 'The category was: surviving a zombie outbreak.');
  assert.match(table.asked.at(-1) ?? '', /No category words, no verdict, no theory, no reasons\. Start it with \[laughs\]\.$/);
  // On a chain the price line keeps its laugh, as its voice makes the sound; on Gemini it is a sound of
  // disbelief (see the test above, and WITHOUT_A_LAUGH; review of 2026-11-25).
  await table.toTheEnd(0.5);
  assert.ok(table.asked.some((cue) => /to what was paid for THAT thing: a laugh at what they paid for it\./.test(cue)), table.asked.join('\n'));
});

test('with the judge late or no answer, the end of a mystery draft is played as close: both boards by name with the reveal, and the close ending', async () => {
  const table = await endTable(LIVE, null);
  table.buys(3);
  table.buys(7);
  await settled();
  // (The category waits for the judge, five seconds at most from when it was asked.)
  withDice(0.5, () => {
    table.wait(1000);
    table.wait(1000);
  });
  assert.equal(table.read.at(-1), '...and a generator.');
  withDice(0.5, () => table.wait(1000));
  assert.notEqual(table.read.at(-1), 'The category was: surviving a zombie outbreak.', 'not two seconds after the last leftover, nor five after the judge was asked');
  await table.toTheEnd(0.5, (cue) => /^The category is out/.test(cue));
  assert.equal(table.asked.at(-1), 'The category is out: surviving a zombie outbreak. You own: A hot tub, A generator. They own: A doctor, Wi-Fi. One reaction, six words or fewer, about ONE pick: your best one for this, or their worst. No category words, no verdict, no theory, no reasons.');
  await table.toTheEnd(0.5);
  assert.equal(table.asked.at(-1), 'Both lineups have been read. Call it close or claim it, one line; if they claim it too, one more line each, then leave it.');
  // With no judge the priciest thing is the most extreme one on its board, last, and its price is read after it.
  const back = table.read.slice(table.read.indexOf('The category was: surviving a zombie outbreak.') + 1);
  assert.ok(back.includes('For seven dollars.'));
  assert.equal(back[back.indexOf('For seven dollars.') - 1], 'And finally, Wi-Fi.');
});

test('its hunch is thrown back at it in the read-back, and their hunch, when the judge says they called it, is given to them', async () => {
  // (No worst pick on their board: a board of two whose both things are the judge's picks has no line left for it.)
  const table = await endTable(LIVE, { ...CREATOR_BETTER, worst: { A: '', B: 'A hot tub' }, guess: { A: 'right', B: 'wrong' } }, 0.1);
  // Asked for its hunch with the first thing (the coin says the first), it says it with its number.
  assert.match(putUp(table.cues, 'A doctor'), /Say what this draft might be, as a hunch/);
  table.it('Ooh, a doctor?');
  table.it('Is it a camping draft?');
  table.it('Zero.');
  // A bare question does not take the place of one that says it in words, and a bid is not a hunch.
  table.they('I think it is about surviving something.');
  table.they('I think you overpaid.'); // (about the other player: not a guess at the category)
  table.buys(3);
  table.buys(7);
  assert.match(table.judgeAsked[0] ?? '', /\nA's earlier guess at the category: "I think it is about surviving something\."\.\nB's earlier guess at the category: "Is it a camping draft\?"\.\n/);
  await table.toTheEnd(0.5);
  // The first line of its own board: own the hunch. The first of theirs: give them theirs, said on the doctor.
  assert.ok(table.asked.includes('You said this draft was "Is it a camping draft?". It was surviving a zombie outbreak. Own that in one line.'), table.asked.join('\n'));
  assert.ok(table.asked.includes('They called it on a doctor. Give them that in five words, sore.'), table.asked.join('\n'));
  // (Two lines at most after the last line of the read-back: its reaction to it, and the last line.)
  assert.match(table.asked.at(-2) ?? '', /^The reader: "And finally, a hot tub\."/);
});

test('once a game, after the second or third sale, it asks them what they think the draft is, and their answer is kept as their hunch', async () => {
  // (The coin for its own first hunch says the first thing, so its question comes after the second sale.)
  const table = await endTable(CHAIN, null, 0.1);
  table.buys(1);
  assert.doesNotMatch([...table.notes.filter(([, name]) => name === 'sale').map(([text]) => text), ...table.asked].join(' '), /what they think this draft is/);
  table.buys(1);
  // (A chain's writer is handed only the fact for its answer to their next sentence, since 2026-11-25:
  // nobody said a word, so the question was asked at the held line's moment.)
  const held = table.notes.findLast(([text, name]) => name === 'sale' && text)?.[0] ?? '';
  assert.equal(held, 'Wi-Fi went to them for $1. If they say something, answer it in a few words.');
  assert.ok(table.asked.includes('Wi-Fi is theirs for $1 and nobody has said a word. Ask them what they think this draft is, in six words or fewer, and stop. Your next line is made from their answer: steal it, or name the thing that breaks it.'), table.asked.join('\n'));
  let asked = 0;
  for (let g = 0; g < 30; g++) {
    const game = await endTable(LIVE, null, g % 2 ? 0.1 : 0.9);
    const before = game.cues.length;
    game.buys(1);
    game.buys(1);
    asked += game.cues.slice(before).filter((cue) => /Ask them what they think this draft is/.test(cue)).length + game.notes.filter(([text]) => /Ask them what they think this draft is/.test(text)).length;
  }
  // Two sales each: after the second, when the coin said so (half of them); never twice.
  assert.ok(asked >= 10 && asked <= 15, `asked in ${asked} games of 30`);
});

test('their answer to its question about the draft is their hunch, put to the judge', async () => {
  const table = await endTable(CHAIN, null, 0.1);
  table.buys(1);
  // Its own win is the second sale: its line is the question.
  withDice(0.99, () => {
    table.it('Two.');
    table.wait(9000);
  });
  assert.equal(table.asked.at(-1), 'Wi-Fi went to you for $2. Ask them what they think this draft is, in six words or fewer, and stop. Your next line is made from their answer: steal it, or name the thing that breaks it.');
  table.it('What do you reckon this draft is?');
  ahead += 100;
  table.they('A road trip.');
  // The reader goes on once they have answered, and the creator fills the board with the next thing.
  withDice(0.99, () => {
    for (let i = 0; i < 4 && table.state().itemNumber === 2; i++) table.wait(20_000);
  });
  assert.equal(table.state().current?.name, 'A hot tub');
  table.buys(3);
  assert.match(table.judgeAsked[0] ?? '', /\nA's earlier guess at the category: "A road trip\."\.\n/);
});

test('asked what the draft is, it answers straight: no idea before anything is read, its hunch after; and that answer is its hunch', async () => {
  const notes: string[] = [];
  const judgeAsked: string[] = [];
  const table = seat([], { ...mysteryDeck, slots: 1 }, { ...CHAIN, ...inOrder, creatorName: 'Joel' }, {
    ...bunkerWriters(),
    aside: (text) => void notes.push(text),
    thinkWell: async (_system, user) => (judgeAsked.push(user), null),
  });
  await settled();
  table.game.start();
  table.game.onCreatorSaid('What are we even drafting?', Date.now());
  assert.equal(notes.at(-1), 'They asked what you think this draft is. Nothing has been read yet: say you have no idea, in five words or fewer.');
  table.game.onCohostSentence!('No idea yet.');
  withDice(0.99, () => table.wait(3000));
  assert.equal(table.read[0], 'First up is a doctor.');
  // (Not twice for one question heard twice.)
  table.game.onCreatorSaid('What do you think this is for?', Date.now());
  assert.equal(notes.filter((note) => /asked what you think this draft is/.test(note)).length, 1);
  ahead += 7000;
  table.game.onCreatorSaid('What do you think this is for?', Date.now());
  assert.equal(notes.at(-1), 'They asked what you think this draft is. Answer at once with your current hunch and the thing it comes from, in one line.');
  table.game.onCohostSentence!('Feels like a hospital thing.');
  // The creator buys the doctor and fills the board: the end begins, and the judge has its hunch.
  withDice(0.99, () => {
    table.game.onAction({ kind: 'bid', amount: 2 });
    table.game.onAction({ kind: 'sold' });
    for (let i = 0; i < 6 && !judgeAsked.length; i++) table.wait(20_000);
  });
  assert.match(judgeAsked[0] ?? '', /\nB's earlier guess at the category: "Feels like a hospital thing\."\.\n/);
});

test('told to concede with the worse board, by the judge, it concedes naming its worst pick, and the last line is not asked for again', async () => {
  const table = await endTable(LIVE, CREATOR_BETTER);
  table.buys(3);
  table.buys(7);
  await table.toTheEnd(0.5, (cue) => /^The category is out/.test(cue));
  table.they('Just concede, mine is better.');
  assert.equal(table.context.at(-1), 'Concede now, in six words or fewer, naming your worst pick, a hot tub. Nothing after it.');
  await table.toTheEnd(0.5);
  for (let i = 0; i < 6; i++) withDice(0.5, () => table.wait(20_000));
  assert.ok(!table.asked.some((cue) => /^Both lineups have been read\./.test(cue)), 'it has conceded already');
  // With its own board the better one, "concede" is a point being settled, and it claims it at the end.
  const better = await endTable(LIVE, { ...CREATOR_BETTER, better: 'B' });
  better.buys(3);
  better.buys(7);
  await better.toTheEnd(0.5);
  assert.equal(better.asked.at(-1), 'Both lineups have been read. Claim it in one short line, naming their worst pick, Wi-Fi.');
  better.they('Just concede.');
  assert.match(better.context.at(-1) ?? '', /^They are settling a point about "surviving a zombie outbreak"\./);
});

test('the end of a mystery draft logs how the game was called, as a build-off does, so the pair record can count it', async () => {
  const run = async (judge: Record<string, unknown> | null, concede = false) => {
    const table = await endTable(LIVE, judge);
    table.buys(3);
    table.buys(7);
    await table.toTheEnd(0.5, (cue) => /^The category is out/.test(cue));
    // Nothing is called while the boards are still being read back.
    assert.equal(table.game.logEntry().verdict, undefined);
    if (concede) table.they('Just concede, mine is better.');
    await table.toTheEnd(0.5);
    for (let i = 0; i < 6; i++) withDice(0.5, () => table.wait(20_000));
    assert.equal(table.state().phase, 'finished');
    return table.game.logEntry().verdict;
  };
  // Its own board the worse: it is told to own it.
  assert.equal(await run(CREATOR_BETTER), 'conceded');
  // Its own board the better: it claims it.
  assert.equal(await run({ ...CREATOR_BETTER, better: 'B' }), 'claimed');
  // No judge: close, and it may call it either way, so nobody called it.
  assert.equal(await run(null), 'open');
  // Told to concede before the end, with the worse board: that was its last line.
  assert.equal(await run(CREATOR_BETTER, true), 'conceded');
});

test('when the creator reads the boards out himself, what he reads is left out of the reader\'s, and it reacts to it instead', async () => {
  const table = await endTable(LIVE, CREATOR_BETTER);
  table.buys(3);
  table.buys(7);
  await table.toTheEnd(0.5, (cue) => /^The category is out/.test(cue));
  // Before the read-back has begun, he reads his own board.
  // (The reaction goes with the last of the judge's picks he named.)
  table.they('Okay so I got Wi-Fi, and then a doctor.');
  assert.equal(table.asked.at(-1), 'They read out their doctor. One reaction, one to five words, to THAT thing: grudging credit for their good one. No category words, no defence, no reason.');
  // (One thing named in an argument is not a reading.)
  const asks = table.asked.length;
  table.they('Honestly a generator is useless here.');
  assert.equal(table.asked.length, asks);
  await table.toTheEnd(0.5);
  const back = table.read.slice(table.read.indexOf('The category was: surviving a zombie outbreak.') + 1);
  assert.deepEqual(back, ['Gremlin, you got a generator.', 'And finally, a hot tub.']);
  // Partway through, he reads the cohost's first thing: the next one is read as the first of its board.
  const again = await endTable(LIVE, CREATOR_BETTER);
  again.buys(3);
  again.buys(7);
  await again.toTheEnd(0.5, (cue) => /^The reader: "And finally, a doctor\."/.test(cue));
  again.they('And you got a generator, Gremlin.');
  await again.toTheEnd(0.5);
  const rest = again.read.slice(again.read.indexOf('And finally, a doctor.') + 1);
  assert.deepEqual(rest, ['Gremlin, you got a hot tub.']);
});

test('over many mystery drafts the end is always recorded beforehand, never two silent read-back lines running, and one last line', async () => {
  for (let g = 0; g < 60; g++) {
    const events: [string, string][] = [];
    const judge = g % 3 === 0 ? null : g % 3 === 1 ? CREATOR_BETTER : { ...CREATOR_BETTER, better: 'close' };
    const table = seat([], { ...mysteryDeck, slots: 1 + (g % 3), items: [...bunker.items, { id: 'e', name: 'A boat' }, { id: 'f', name: 'A map', blurb: 'Of somewhere else.' }] }, { ...(g % 2 ? LIVE : CHAIN), creatorName: g % 4 ? 'Joel' : '' }, {
      ...bunkerWriters(),
      thinkWell: async () => (judge ? JSON.stringify(judge) : null),
      read: (text) => (events.push(['read', text]), 0),
      cue: (text, respond) => void events.push([respond ? 'ask' : 'tell', text]),
    });
    await settled();
    table.begin();
    for (let i = 0; i < 80 && !events.some(([kind, text]) => kind === 'ask' && /^Both lineups have been read\./.test(text)); i++) {
      if (table.state().phase === 'bidding') {
        if (Math.random() < 0.5) table.game.onAction({ kind: 'bid', amount: 1 + Math.floor(Math.random() * 6) });
        else table.cohostBids(1 + Math.floor(Math.random() * 6));
        table.game.onAction({ kind: 'sold' });
      }
      await settled();
      table.wait(20_000);
    }
    const reads = events.filter(([kind]) => kind === 'read').map(([, text]) => text);
    for (const line of reads) assert.ok(table.game.lines.includes(line), `"${line}" was not prepared (game ${g})`);
    assert.equal(events.filter(([kind, text]) => kind === 'ask' && /^Both lineups have been read\./.test(text)).length, 1, `game ${g}: ${reads.join(' | ')}`);
    assert.equal(reads.filter((line) => /^The category was: /.test(line)).length, 1);
    // After the category: never two lines of the read-back running with nothing asked between them.
    const after = events.slice(events.findIndex(([kind, text]) => kind === 'read' && /^The category was: /.test(text)) + 1);
    let silent = 0;
    for (const [kind] of after) {
      if (kind === 'read') silent += 1;
      else if (kind === 'ask') silent = 0;
      assert.ok(silent <= 2, `game ${g}: ${after.map(([k, t]) => `${k}: ${t}`).join(' | ')}`);
    }
    // (A price line follows its thing at a breath, and is the one asked about: the item line before it is the one silence.)
    for (const [kind, text] of after) if (kind === 'ask') assert.ok(words(text) < 60, `${words(text)} words: ${text}`);
  }
});

// What the game hands back and when it speaks unasked (stage 3 of 2026-11-25): a boast of theirs, the
// bit of this game, the build recap, its own life, a line of its own after its purchase, and holding
// them to a number as a joke (ranks 29, 30, 23 and 50).

const BOAST_BACK = /they said "([^"]+)"\. It has just gone wrong: give them their own words back, once\./;

test('a boast of theirs is the game\'s to hold, one a game, and comes back once, the moment they lose the next thing they bid on', async () => {
  const table = await afterSale(LIVE);
  assert.equal(table.game.onJudged!('I always beat you at this game.', 'boast', Date.now()), true);
  // (One a game. Told the game holds one, the session holds no second one either.)
  assert.equal(table.game.onJudged!('Easy money, watch this.', 'boast', Date.now()), true);
  assert.equal(table.game.onJudged!('You bid like a scared accountant.', 'punchline', Date.now()), false, 'a funny line is the bit, not a boast');
  table.they('One.');
  table.it('Two.');
  withDice(0.99, () => table.they('Take it.'));
  const back = table.asked.at(-1) ?? '';
  assert.match(back, /^Item A went to you for \$2\. Just now, they said "I always beat you at this game"\. It has just gone wrong: give them their own words back, once\./);
  // Their words, eight at most, are the one ask: nothing about the price and no note for later rides on it.
  assert.doesNotMatch(back, /If they push back|If they ask why|Where you stand|Still on your mind|Three or four words/);
  table.next();
  table.they('One.');
  table.it('Two.');
  withDice(0.99, () => table.they('Take it.'));
  assert.equal(table.cues.filter((cue) => BOAST_BACK.test(cue)).length, 1, 'once a game');
  // A boast the session hands over after the game is not the game's.
  const ended = await afterSale(LIVE);
  ended.game.onAction({ kind: 'bid', amount: 20 });
  ended.wait(4100);
  withDice(0.1, () => {
    for (let i = 0; i < 12 && ended.state().phase !== 'finished'; i++) ended.wait(20_000);
  });
  assert.equal(ended.state().phase, 'finished');
  assert.equal(ended.game.onJudged!('I always win.', 'boast', Date.now()), false);
});

test('a boast that goes wrong on a price of theirs (40% of their money on one thing) is their words back after a sale to them, with the first word still theirs', async () => {
  const boasted = async (speaks: boolean) => {
    const table = seat([], deck, { ...LIVE, ...inOrder }, writers());
    await settled();
    assert.equal(table.game.onJudged!("I'm gonna crush you today, trust me.", 'boast', Date.now()), true);
    withDice(0.99, () => table.begin());
    table.game.onCreatorSaid('Eight.', Date.now());
    withDice(0.99, () => table.game.onCohostSentence!('Take it.'));
    const sent = table.cues.length;
    if (speaks) {
      table.wait(500);
      table.game.onCreatorSaid('Ha, that is mine now.', Date.now());
      table.wait(100);
      assert.ok(!table.asked.some((cue) => BOAST_BACK.test(cue)), 'not while they have the first word');
    }
    // Their word first; then, once it has answered them and it is quiet, their own boast.
    withDice(0.99, () => table.wait(2600));
    return { table, sent };
  };
  // Nobody says a word: the held line is their words, and it is not left to the dice.
  const silent = await boasted(false);
  assert.match(silent.table.asked.at(-1) ?? '', /^Item A went to them for \$8 and nobody has said a word\. At the start, they said "I'm gonna crush you today, trust me"\. It has just gone wrong/);
  const spoke = await boasted(true);
  assert.equal(spoke.table.cues[spoke.sent], 'Item A went to them for $8.', 'a live voice answering them is left the fact');
  assert.match(spoke.table.asked.at(-1) ?? '', /^Item A is theirs for \$8\. At the start, they said "I'm gonna crush you today, trust me"\. It has just gone wrong/);
});

test('a boast still held at the end of a build-off is settled by the boards: their words back when the cohost\'s is plainly better, owned with a sting when theirs is', async () => {
  const end = async (theirs: boolean) => {
    const table = seat([], deck, inOrder, writers({ A: 9, B: 9, C: 2, D: 2 }));
    await settled();
    table.game.onJudged!('I never lose at this.', 'boast', Date.now());
    withDice(0.99, () => {
      table.begin();
      for (let item = 0; item < 4; item++) {
        if ((item < 2) === theirs) table.game.onAction({ kind: 'bid', amount: 1 });
        else table.cohostBids(1);
        table.game.onAction({ kind: 'sold' });
        for (let i = 0; i < 4 && table.state().itemNumber === item + 1 && table.state().phase !== 'finished'; i++) table.wait(20_000);
      }
      for (let i = 0; i < 4 && table.state().phase !== 'finished'; i++) table.wait(20_000);
    });
    return table.asked.at(-1) ?? '';
  };
  // (Not "plainly the better one" since 2026-11-25: no cue says the persona's word for a lost game.)
  assert.equal(await end(false), 'The auction is over. You own: Item A, Item B. They own: Item C, Item D. Your board is the better one. At the start, they said "I never lose at this". It has just gone wrong: give them their own words back, once.');
  assert.equal(await end(true), 'The auction is over. You own: Item C, Item D. They own: Item A, Item B. At the start, they said "I never lose at this", and they called it: it stings. One line, eight words or fewer, starting with "I": they out-built you, and you mean it. No excuse, no reasons and no question.');
});

test('the bit of this game is their first funny line, brought back changed on a later sale to them and once more in the closing line, and no more', async () => {
  const table = await afterSale(CHAIN);
  assert.equal(table.game.onJudged!('You bid like a scared accountant.', 'punchline', Date.now()), false);
  // (A later funny line does not replace it.)
  table.game.onJudged!('That generator is basically a toaster.', 'punchline', Date.now());
  const clause = 'Earlier they said "You bid like a scared accountant". If it fits what just happened, bring it back in four words or fewer, changed; if not, leave it.';
  // Not seconds after the joke: a callback is from a while ago.
  table.they('Three.');
  withDice(0.99, () => table.it('Take it.'));
  assert.equal(table.held('sale'), 'Item A went to them for $3. If they say something, answer it in a few words.');
  table.next();
  ahead += 31_000;
  table.they('Three.');
  withDice(0.99, () => table.it('Take it.'));
  // Their second thing: their board by both its parts, with the bit riding on it. (Asked once it has
  // answered them, or when nobody says a word, since the review of 2026-11-25: see dealtLine.)
  assert.ok(dealtLine(table).startsWith(`Item B went to them for $3 and nobody has said a word. They now own Item A and Item B. Say the two of them as one thing, six words or fewer. ${clause}`));
  table.next();
  table.they('Three.');
  withDice(0.99, () => table.it('Take it.'));
  assert.doesNotMatch(dealtLine(table), /Earlier they said/, 'once mid-game');
  table.next();
  table.cohostBids(1);
  withDice(0.1, () => {
    for (let i = 0; i < 6 && table.state().phase !== 'finished'; i++) table.wait(20_000);
  });
  assert.equal(table.state().phase, 'finished');
  assert.ok((table.asked.at(-1) ?? '').endsWith(` ${clause}`), table.asked.at(-1));
  // (On a chain the held line is asked for when nobody says a word: one moment, with the closing line the
  // second. Its note for their next sentence is the fact alone since the review of 2026-11-25.)
  assert.equal(table.cues.filter((text) => text.includes('Earlier they said')).length, 2);
  assert.deepEqual(table.notes.filter(([text]) => text.includes('Earlier they said')), []);
});

test('with no funny line, the bit is their first odd purchase: a thing the cohost would not take for free, at the going rate or more', async () => {
  const table = await afterSale(CHAIN, { A: 2 });
  table.they('Six.');
  withDice(0.99, () => table.it('Take it.'));
  assert.doesNotMatch(dealtLine(table), /Earlier they paid/, 'not in its own sale');
  table.next();
  ahead += 31_000;
  table.they('Two.');
  withDice(0.99, () => table.it('Take it.'));
  assert.match(dealtLine(table), / Earlier they paid \$6 for Item A, which you would not have taken for free\. If it fits what just happened, bring it back in four words or fewer; if not, leave it\./);
});

test('its own life with a thing is said once, as the one ask, when it has just won the thing, and kept for the next game', async () => {
  // (About the thing since 2026-11-25: it shares "lights" with its reason. A life that shares no word
  // with the thing or its reason is dropped, see ofTheThing and the twelve test games of that day.)
  const life = 'I have left the lights on all night';
  const think = async (system: string, user: string) => {
    if (/how much THIS player wants/.test(system)) return ['Item A | 9 | it keeps the lights on | ' + `${life}.`, 'Item B | 5 | fine', 'Item C | 5 | fine', 'Item D | 5 | fine'].join('\n');
    return writers().think(system, user);
  };
  const table = await afterSale(LIVE, {}, undefined, { think });
  table.they('One.');
  table.it('Two.');
  withDice(0.99, () => table.they('Take it.'));
  const cue = table.asked.at(-1) ?? '';
  assert.match(cue, /^Item A went to you for \$2\. True of you, to bring up once in words of your own that start with "I": you have left the lights on all night\./);
  // It is the why already: no reason and no note ride on it, and nothing quoted.
  assert.doesNotMatch(cue, /If they ask why|If they push back|You won it after a fight|Nobody fought you/);
  assert.deepEqual(quoted(cue), ['"I"']);
  // Kept: the next game's writer is shown it (as the same fact, in new words).
  assert.equal(table.game.character!().wants['item a']?.lived, life);
  assert.equal(table.game.character!().wants['item b']?.lived, undefined, 'a thing with none keeps none');
  // A thing the writer decided nothing about this game keeps the one it came in with.
  const lived = 'I have one of those at home already.';
  const before = seat([], deck, { ...LIVE, ...inOrder, character: { who: 'Gremlin.', wants: { 'item a': { want: 6, why: 'fine', lived, at: '2026-11-25T00:00:00.000Z' } }, mood: null } });
  await settled();
  withDice(0.99, () => before.begin());
  before.game.onAction({ kind: 'bid', amount: 1 });
  before.game.onAction({ kind: 'sold' });
  assert.equal(before.game.character!().wants['item a']?.lived, lived);
});

test('after a thing it has bought, when they say nothing, it says one line of its own before the reader: never on two sales running, and twice a game it is its board by two of its parts', async () => {
  const spoke = { at: 0 };
  const table = await afterSale(LIVE, {}, undefined, { spokeAt: () => spoke.at, micQuietFor: () => 10_000 });
  // (A fought win: the reader would not move on at the first breath after it.)
  const fight = () => {
    table.they('One.');
    table.it('Two.');
    table.they('Three.');
    table.it('Four.');
    withDice(0.99, () => table.they('Take it.'));
  };
  fight();
  const sale = table.asked.length;
  const readBefore = table.read.length;
  // Its line about the sale is still to come: the reader waits, and nothing more is asked.
  table.wait(2000);
  assert.equal(table.asked.length, sale);
  assert.equal(table.read.length, readBefore);
  // It has said it, and it has been quiet a moment: one line of its own, marked as one it starts itself.
  spoke.at = Date.now();
  table.wait(1300);
  assert.equal(table.asked.length, sale + 1);
  // (What it still needs, and not what it just bought: right after its line about the sale that said the
  // same thing twice, "That one hurt." "I shouldn't have spent that.", auction-gemini-scripted 38.6, 2026-11-25.)
  assert.equal(table.asked.at(-1), 'Item A is yours and they have said nothing since. One line, eight words or fewer, about what you still need, starting with "I". Not a prod.');
  // The reader follows its line, not the sale.
  table.wait(2500);
  assert.equal(table.read.length, readBefore);
  table.next();
  // The very next sale has none.
  fight();
  spoke.at = Date.now() + 100;
  table.wait(1500);
  assert.ok(!/is yours and they have said nothing since/.test(table.asked.at(-1) ?? ''), table.asked.at(-1));
  table.next();
  // The one after: its board by two of its parts.
  fight();
  spoke.at = Date.now() + 100;
  table.wait(1500);
  assert.match(table.asked.at(-1) ?? '', /^Item C is yours and they have said nothing since\. You now own Item C and Item [AB]\. Say the two of them as one thing, six words or fewer, starting with "I"\.$/);
});

test('the line of its own is marked as one it starts itself, and is not sent once they have spoken', async () => {
  const marks: { text: string; unasked?: boolean | number; still?: () => boolean }[] = [];
  const spoke = { at: 0 };
  const extra: Partial<Set> = {
    spokeAt: () => spoke.at,
    micQuietFor: () => 10_000,
    cue: (text, respond, _delay, when) => void (respond && marks.push({ text, unasked: when?.unasked, still: when?.stillTrue })),
  };
  const table = await afterSale(CHAIN, {}, undefined, extra);
  table.they('One.');
  table.it('Two.');
  table.they('Three.');
  table.it('Four.');
  withDice(0.99, () => table.they('Take it.'));
  ahead += 500;
  spoke.at = Date.now();
  table.wait(1300);
  const own = marks.at(-1)!;
  assert.match(own.text, /^Item A is yours and they have said nothing since\./);
  assert.equal(own.unasked, 2500);
  assert.equal(own.still!(), true);
  ahead += 100;
  table.they('Okay, whatever.');
  assert.equal(own.still!(), false, 'they have spoken since: it is dropped unsent');
  // They speak first: there is no line of its own.
  const talked = await afterSale(CHAIN, {}, undefined, { ...extra, cue: (text, respond) => void (respond && marks.push({ text })) });
  const count = marks.length;
  talked.they('One.');
  talked.it('Two.');
  talked.they('Three.');
  talked.it('Four.');
  withDice(0.99, () => talked.they('Take it.'));
  ahead += 300;
  talked.they('Fine, have your stupid thing.');
  ahead += 200;
  spoke.at = Date.now();
  talked.wait(1300);
  assert.ok(marks.slice(count).every((mark) => !/they have said nothing since/.test(mark.text)));
});

test('a number they take back in the same breath stands, and once a game the cohost holds them to it as a joke, riding on its give-up', async () => {
  const table = await afterSale(CHAIN, { A: 3 });
  const began = Date.now();
  // The ears read "Seven." at their pause, and the line whole a moment later.
  table.game.onCreatorSaid('Seven.', began);
  assert.equal(table.state().highBid?.amount, 7);
  ahead += 600;
  table.game.onCreatorSaid('Seven. No, six.', began);
  assert.equal(table.state().highBid?.amount, 7, 'the board keeps what they said');
  const order = table.held('bid') ?? '';
  assert.match(order, /^They said seven and took it back, but their \$7 on Item A stands\. You have \$20\. /);
  assert.match(order, /give it up: say "Take it" and, in the same breath, that they cannot take their number back, as a joke, with no number in it, six words or fewer/);
  // The joke is its writer's: nothing is handed to the voice without it.
  assert.equal(table.game.quickRaise!(), null);
  assert.equal(table.game.quickGiveUp!(), false);
  assert.deepEqual(table.it('Take it, no take-backs.'), { moved: 'take' });
  // Once a game.
  table.next();
  const again = Date.now();
  table.game.onCreatorSaid('Five.', again);
  ahead += 600;
  table.game.onCreatorSaid('Five. Actually, never mind.', again);
  assert.doesNotMatch(table.held('bid') ?? '', /took it back/);
  // Not "Seven? No way.", and not when a number of its own has just failed to count (the muddle may be the game's).
  const groan = await afterSale(CHAIN, { A: 3 });
  const at = Date.now();
  groan.game.onCreatorSaid('Seven.', at);
  groan.game.onCreatorSaid('Seven? No way.', at);
  assert.doesNotMatch(groan.held('bid') ?? '', /took it back/);
  const muddle = await afterSale(CHAIN, { A: 3 });
  const from = Date.now();
  muddle.game.onCreatorSaid('Seven.', from);
  muddle.it('Five.');
  muddle.game.onCreatorSaid('Seven. No, six.', from);
  assert.doesNotMatch(muddle.held('bid') ?? '', /took it back/);
});

test('taken back after the thing has already gone to them, it is the one thing said about that sale; raising their own bid is held to them on the bid it answers with', async () => {
  const table = await afterSale(CHAIN, { A: 3 });
  const began = Date.now();
  table.game.onCreatorSaid('Seven.', began);
  withDice(0.99, () => table.it('Take it.'));
  assert.equal(table.state().phase, 'sold');
  ahead += 600;
  table.game.onCreatorSaid('Seven. Wait, never mind.', began);
  assert.equal(table.passing().at(-1), 'They said seven and took it back, but Item A is theirs for $7. Hold them to it, as a joke, with no number in it, six words or fewer.');
  assert.equal(table.held('sale'), '', 'the line held for the sale gives way');
  // Their own bid raised by them in a new line, with nothing said by the cohost since.
  const raised = await afterSale(CHAIN, { A: 9 });
  raised.game.onCreatorSaid('Five.', Date.now());
  ahead += 2000;
  raised.game.onCreatorSaid('Seven.', Date.now());
  assert.equal(raised.state().highBid?.amount, 7);
  const order = raised.held('bid') ?? '';
  assert.match(order, /^Their \$7 on Item A is the high bid\. They raised their own bid, with nobody against them\. You have \$20\. (?:Go|Jump) to \$\d+(?: to scare them off)?: say the number first and, in the same breath, that they just bid against themselves, as a joke, five words or fewer\./);
  assert.equal(raised.game.quickRaise!(), null);
  // Not when the cohost has said a line since their first bid: they may be answering something it said.
  const answered = await afterSale(CHAIN, { A: 9 }, undefined, { spokeAt: () => Date.now() });
  answered.game.onCreatorSaid('Five.', Date.now());
  ahead += 2000;
  answered.game.onCreatorSaid('Seven.', Date.now());
  assert.doesNotMatch(answered.held('bid') ?? '', /raised their own bid/);
  // On a live voice it is asked only if the cohost has not answered them in words already.
  const live = await afterSale(LIVE, { A: 9 });
  live.game.onCreatorSaid('Five.', Date.now());
  ahead += 2000;
  live.game.onCreatorSaid('Seven.', Date.now());
  assert.match(live.cues.at(-1) ?? '', /^They just raised their own bid to \$7 on Item A, with nobody bidding against them\. Your answer first, and in the same breath, that they just bid against themselves, as a joke, five words or fewer\.$/);
});

test('a mystery draft the cohost reads out itself is played to the plan made for the thing, not the build-off\'s "make them pay"', async () => {
  const table = withDice(0.99, () => seat([], { ...deck, style: 'draft', secret: true }, { ...LIVE, ...inOrder, cohostReads: true }, writers({ A: 2 })));
  await settled();
  withDice(0.99, () => table.begin());
  const cue = table.asked.find((text) => text.startsWith('The next item on your laptop is Item A')) ?? '';
  assert.match(cue, /You do not care for this one: let their first bid have it\. Let them open\./);
  assert.doesNotMatch(cue, /make them pay|Stop at about \$0/);
});

// Guessing out loud what is still to come, and collecting on it (rank 42, 2026-11-25), and asking the
// reader what exactly a thing is (rank 43).

/**
 * The wants writer (5 for every thing in `items`), and the small model that checks a thing against a
 * guess at what is still to come: YES for a thing whose name (and card) starts with one in `yes`, NO for
 * the rest, and no answer at all with `yes` null. What it was asked is kept.
 */
const guessing = (yes: string[] | null, items: { name: string }[] = deck.items) => {
  const asked: string[] = [];
  return {
    asked,
    think: async (system: string, user: string) => {
      if (!/still to come/.test(system)) return /how much THIS player wants/.test(system) ? items.map((item) => `${item.name} | 5 | it keeps the lights on`).join('\n') : null;
      asked.push(user);
      if (!yes) return null;
      const put = /^The thing just put up: (.+)\.$/m.exec(user)?.[1] ?? '';
      const answer = yes.some((name) => put.startsWith(name)) ? 'YES' : 'NO';
      return /Guess 2/.test(user) ? `1: ${answer}\n2: ${answer}` : answer;
    },
  };
};
/** A table like afterSale's, on any deck, with that small model, and the dice fixed for the game's own throws as it is set up if asked. */
async function guessTable(voice: GameOptions, judge: { think: Set['think'] }, theDeck: Deck = deck, extra: Partial<Set> = {}, createDice?: number) {
  const notes: [string, string | undefined][] = [];
  const make = () => seat([], theDeck, { ...voice, ...inOrder, order: theDeck.items.map((item) => item.id) }, { think: judge.think, aside: (text, name) => void notes.push([text, name]), ...extra });
  const table = createDice === undefined ? make() : withDice(createDice, make);
  await settled();
  withDice(0.99, () => table.begin());
  table.lines.push('Here we go.');
  const they = (text: string) => table.game.onCreatorSaid(text, Date.now());
  const it = (text: string) => {
    table.lines.push(text);
    return table.game.onCohostSentence!(text);
  };
  const held = (name: string) => notes.findLast(([, kept]) => kept === name)?.[0];
  /** Notes handed over for one answer only (no name), oldest first. */
  const passing = () => notes.filter(([text, name]) => !name && text).map(([text]) => text);
  const next = (dice = 0.99) =>
    withDice(dice, () => {
      const item = table.state().itemNumber;
      for (let i = 0; i < 4 && table.state().itemNumber === item && table.state().phase !== 'finished'; i++) table.wait(20_000);
    });
  /** The thing on the block goes to them at a dollar, by hand. */
  const toThem = () => withDice(0.99, () => (table.game.onAction({ kind: 'bid', amount: 1 }), table.game.onAction({ kind: 'sold' })));
  return { ...table, notes, they, it, held, passing, next, toThem };
}
// (With the category a secret, said as a hunch: the creator's decision 1, 2026-11-25. Without the words
// "hunch" and "draft" since the judged test games of that day, rank 5: "starting with "I think"" says it.)
// (In a build-off as a gamble since the second round's rank 25, 2026-11-25: "sure of yourself" came out as
// "I know a better specialist is coming." with none to come, auction-gemini-scripted 81.0.)
const GUESS_ASK = /You let this go (?:hoping something of the same kind and better is still coming\. Say what kind, in a few words, as a gamble you are taking or a question to yourself, starting with "I"|because something of the same kind and better is still coming\. Say what kind, in a few words, starting with "I think")\./;

test('after it gives a thing up it says what better kind of thing it is sure is still coming; the small model checks the things after it, and when one comes it says it knew and opens', async () => {
  const judge = guessing(['Item C']);
  const table = await guessTable(LIVE, judge);
  // The first thing it wins: nothing is asked about what is still to come.
  table.it('One.');
  withDice(0.99, () => table.game.onAction({ kind: 'sold' }));
  table.next();
  // The second it gives up, a thing it scored 5 with two still to come. Nobody says a word: its guess is the line.
  table.they('Three.');
  withDice(0.99, () => table.it('Take it.'));
  withDice(0.99, () => table.wait(2600));
  assert.match(table.asked.at(-1) ?? '', new RegExp(`^Item B went to them for \\$3 and nobody has said a word\\. ${GUESS_ASK.source}`));
  // A line that does not name what is coming is not the guess. The one that does is kept as said, and the
  // small model is asked about the next thing; nothing the cohost is told has named it.
  table.it('Fine by me.');
  assert.deepEqual(judge.asked, []);
  table.it("I know a better one's still coming.");
  assert.deepEqual(judge.asked, ['The thing just put up: Item C.\nDoes this item satisfy the guess "I know a better one\'s still coming", said as they let Item B go? YES or NO']);
  assert.ok(table.cues.every((cue) => !cue.includes('Item C')), 'no cue names a thing before it is read');
  await settled();
  table.next();
  // It came: said loud, and it opens, in place of the sound asked for with a thing.
  assert.match(table.asked.at(-1) ?? '', /^Next: Item C\. You \$19, them \$17\. You own: Item A\. They own: Item B\. It came: this is what you were sure was still coming when you let Item B go\. Say you knew, loudly, in three words, then open at \w+: .+\. Stop at about \$\d+\.$/);
  assert.equal(table.game.expectsCohostMove!(), true, 'its next line is its opener');
  // Settled: the small model is asked nothing more about it.
  table.toThem();
  table.next();
  assert.equal(judge.asked.length, 1);
  // On a chain the guess is the held line too, and no longer the note for its answer to their next
  // sentence: that note is the fact, and the guess is asked once it has answered them. (2026-11-25:
  // "Shut the hell up, Gremlin, you're trash and nobody asked." got "I think a real fighter's still
  // coming.", auction-sonnet-scripted 45.5.)
  const spoke = { at: 0 };
  const chain = await guessTable(CHAIN, guessing([]), deck, { spokeAt: () => spoke.at });
  chain.it('One.');
  withDice(0.99, () => chain.game.onAction({ kind: 'sold' }));
  chain.next();
  chain.they('Three.');
  withDice(0.99, () => chain.it('Take it.'));
  assert.equal(chain.held('sale'), 'Item B went to them for $3. If they say something, answer it in a few words.');
  const before = chain.asked.length;
  chain.wait(1000);
  chain.they("Shut the hell up, Gremlin, you're trash and nobody asked.");
  chain.wait(3000);
  assert.equal(chain.asked.length, before, 'its answer to them comes first');
  spoke.at = Date.now();
  chain.wait(100);
  assert.match(chain.asked.at(-1) ?? '', new RegExp(`^Item B is theirs for \\$3\\. ${GUESS_ASK.source}$`));
});

test('a guess that never comes is the line with the last thing, whoever wins it; no answer from the small model counts as no', async () => {
  const run = async (judge: ReturnType<typeof guessing>, lastToThem: boolean) => {
    const table = await guessTable(LIVE, judge);
    table.it('One.');
    withDice(0.99, () => table.game.onAction({ kind: 'sold' }));
    table.next();
    table.they('Three.');
    withDice(0.99, () => table.it('Take it.'));
    withDice(0.99, () => table.wait(2600));
    table.it("I'm saving up for a real one, it's coming.");
    await settled();
    table.next();
    // Not this one: put up as ever, with nothing about the guess in it.
    assert.match(table.cues.at(-1) ?? '', /^Next: Item C\./);
    assert.doesNotMatch(table.cues.at(-1) ?? '', /It came/);
    table.toThem();
    await settled();
    table.next();
    if (lastToThem) {
      table.toThem();
      withDice(0.99, () => table.wait(2600));
    } else {
      table.it('One.');
      withDice(0.99, () => table.game.onAction({ kind: 'sold' }));
    }
    return table;
  };
  // (Without "for nothing" since the second round's rank 25: "I let that chef pick go for nothing." of a
  // chef gone for $8, said in place of its line on winning the pizza guy, mystery-gemini-replay 150.5.)
  const NEVER = 'Earlier you let Item B go, hoping something better of its kind was still coming. It never came. Say so in one line.';
  const mine = await run(guessing(['Item A']), false);
  // With a thing it has won, its own line about the win comes first, and the guess once that is said.
  assert.match(mine.asked.at(-1) ?? '', /^Item D went to you for \$1\. Nobody fought you for it\. /);
  assert.doesNotMatch(mine.asked.at(-1) ?? '', /never came/);
  withDice(0.99, () => mine.wait(2600));
  assert.equal(mine.asked.at(-1), NEVER, 'the one ask');
  const theirs = await run(guessing(null), true);
  assert.ok((theirs.asked.at(-1) ?? '').startsWith(`Item D went to them for $1 and nobody has said a word. ${NEVER}`), theirs.asked.at(-1));
  assert.ok(theirs.cues.every((cue) => !/It came/.test(cue)), 'no answer is no');
  // Said once: the end of the game does not say it again.
  for (const table of [mine, theirs]) {
    withDice(0.99, () => {
      for (let i = 0; i < 4 && table.state().phase !== 'finished'; i++) table.wait(20_000);
    });
    assert.equal(table.state().phase, 'finished');
    assert.equal(table.cues.filter((cue) => cue.includes('It never came')).length, 1);
  }
});

test('it is asked for its guess twice a game at most, never while one of its own is open, and the second only once the first has come', async () => {
  const eight: Deck = { ...deck, items: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => ({ id, name: `Item ${id.toUpperCase()}` })) };
  const judge = guessing(['Item E', 'Item F'], eight.items);
  const table = await guessTable(LIVE, judge, { ...eight, slots: 8 });
  const guesses = () => table.asked.filter((cue) => GUESS_ASK.test(cue)).length;
  /** They bid, it gives the thing up, and once nobody has said a word it says this. Whether its guess was asked for. */
  const givesUp = async (line: string) => {
    const before = guesses();
    table.they('Three.');
    withDice(0.99, () => table.it('Take it.'));
    withDice(0.99, () => table.wait(2600));
    table.it(line);
    await settled();
    table.next();
    return guesses() > before;
  };
  table.toThem();
  table.next();
  // (Their second thing is their board by its two parts: see recapAsk.)
  assert.equal(await givesUp('Fine.'), false);
  assert.equal(await givesUp("I know a better one's coming."), true);
  assert.equal(await givesUp("I know a better one's coming."), false, 'not while its guess is open');
  // Item E came, and it went after it: a second guess may now be asked.
  assert.match(table.asked.find((cue) => cue.startsWith('Next: Item E.')) ?? '', /It came/);
  assert.equal(await givesUp('I bet a bigger one is still to come.'), true);
  assert.match(table.asked.find((cue) => cue.startsWith('Next: Item F.')) ?? '', /It came/);
  assert.equal(await givesUp("I'm waiting for a better one."), false, 'twice a game at most');
  assert.equal(judge.asked.length, 3, 'one question to the small model for each thing put up while a guess was open');
});

test('their own guess at what is still to come is held the way a boast is, and given back when it comes and when it never does', async () => {
  const run = async (yes: string[]) => {
    const judge = guessing(yes);
    const table = await guessTable(CHAIN, judge);
    table.they("I'm waiting for a better one, trust me.");
    // Not a boast: the game holds it, one a game, and the session tells the cohost nothing about it.
    assert.equal(table.game.onJudged!("I'm waiting for a better one, trust me.", 'boast', Date.now()), true);
    assert.equal(table.game.onJudged!("I'm hoping for a dog.", 'boast', Date.now()), true);
    assert.equal(judge.asked.length, 1);
    assert.equal(judge.asked[0], 'The thing just put up: Item B.\nDoes this item satisfy the guess "I\'m waiting for a better one, trust me"? YES or NO');
    for (let at = 0; at < 3; at++) {
      table.toThem();
      await settled();
      table.next();
    }
    return table;
  };
  const came = await run(['Item C']);
  assert.match(came.asked.find((cue) => cue.startsWith('Next: Item C.')) ?? '', /Back on Item A, they said "I'm waiting for a better one, trust me", and here it is\. Say they called it, four words or fewer, then wait for their number\. Stop at about \$\d+\.$/);
  const never = await run([]);
  never.toThem();
  // (On a chain as on a live voice, a line asked whoever speaks first comes after its answer to them,
  // or with nobody saying a word, at the held line's moment: the note for that answer is the fact. 2026-11-25.)
  assert.equal(never.held('sale'), 'Item D went to them for $1. If they say something, answer it in a few words.');
  withDice(0.99, () => never.wait(2600));
  assert.ok((never.asked.at(-1) ?? '').startsWith('Item D went to them for $1 and nobody has said a word. Back on Item A, they said "I\'m waiting for a better one, trust me". It never came: give them their own words back, once.'), never.asked.at(-1));
  // "I'm waiting for you" is about the game, not what is in it, and a guess in a question is no guess:
  // nothing is held, and the small model is asked nothing.
  const judge = guessing([]);
  const notOne = await guessTable(CHAIN, judge);
  notOne.they("I'm waiting for you to bid, buddy.");
  notOne.they('Is there gonna be a better one?');
  notOne.they("I'm waiting for the next one.");
  assert.deepEqual(judge.asked, []);
});

test('in the mystery draft a guess that comes is said as the thing is put up, and it goes after the thing', async () => {
  const judge = { think: async (system: string, user: string) => (/still to come/.test(system) ? (/put up: A hot tub/.test(user) ? 'YES' : 'NO') : bunkerWriters().think(system)) };
  const table = await guessTable(LIVE, judge, mysteryDeck, {}, 0.99);
  table.it('One.');
  withDice(0.99, () => table.game.onAction({ kind: 'sold' }));
  table.next();
  table.they('Three.');
  withDice(0.99, () => table.it('You got it.'));
  withDice(0.99, () => table.wait(2600));
  assert.match(table.asked.at(-1) ?? '', new RegExp(`^Wi-Fi went to them for \\$3 and nobody has said a word\\. ${GUESS_ASK.source}`));
  table.it('I bet a better one is still coming.');
  await settled();
  table.next();
  const put = putUp(table.cues, 'A hot tub');
  // (Not loudly, since 2026-11-25: loud is for a moment that has earned it, and "I knew it! One." was let
  // go at $6, mystery-gemini-scripted 97.5-109.2. It opens at three or more and goes to $8 or more, rank 4.)
  const came = /^The reader just put up: A hot tub \(Uses most of the water; never say it back\)\. You have \$19; they have \$17\. It came: this is what you were sure was still coming when you let Wi-Fi go\. Say you knew it, in three words, then open at (\w+)\. Stop at about \$(\d+)\.$/.exec(put);
  assert.ok(came, put);
  assert.ok(['three', 'four', 'five', 'six'].includes(came[1]!), `opens at ${came[1]}`);
  assert.ok(Number(came[2]) >= 8, `stops at $${came[2]}`);
  assert.ok(words(put) < 90);
  // Opened at a dollar by the dice, it still opens at three; and its order to answer their bid goes past their six.
  const low = await guessTable(LIVE, judge, mysteryDeck, {}, 0.99);
  low.it('One.');
  withDice(0.99, () => low.game.onAction({ kind: 'sold' }));
  low.next();
  low.they('Three.');
  withDice(0.99, () => low.it('You got it.'));
  withDice(0.99, () => low.wait(2600));
  low.it('I bet a better one is still coming.');
  await settled();
  low.next(0.3);
  assert.match(putUp(low.cues, 'A hot tub'), /Say you knew it, in three words, then open at three\. Stop at about \$\d+\.$/);
  low.it('Three.');
  low.they('Six.');
  assert.deepEqual(low.state().highBid, { by: 'creator', amount: 6 });
  assert.equal(low.game.quickLine!('Six.'), null, 'not given up to their six');
});

test('the reader has an answer for every thing with a card, recorded before the game, and only in a build-off whose every thing has one', () => {
  const carded: Deck = { ...bunker, items: [...bunker.items.slice(0, 3), { id: 'd', name: 'A generator', blurb: 'power, as long as the fuel lasts' }] };
  const { game } = play([], carded, LIVE);
  assert.ok(game.lines.includes('A real one, with a full kit.'));
  assert.ok(game.lines.includes('Power, as long as the fuel lasts.'), 'said as a sentence');
  assert.match(game.rules, /Asked what a thing is, the producer answers in a few words\./);
  assert.equal(play([], { ...carded, itemsPerGame: 3 }).game.lines.length, 3 + 3 + 3 * 2 + 1);
  for (const without of [bunker, { ...carded, style: 'draft', secret: true } as Deck]) {
    const other = play([], without, LIVE).game;
    assert.ok(!other.lines.includes('A real one, with a full kit.'));
    assert.doesNotMatch(other.rules, /Asked what a thing is/);
  }
});

const carded: Deck = { ...bunker, items: [...bunker.items.slice(0, 3), { id: 'd', name: 'A generator', blurb: 'Power, as long as the fuel lasts.' }] };

test('asked what the thing just read is, before any bid, the reader answers from its card, and the cohost is told the answer', async () => {
  const chain = await guessTable(CHAIN, guessing([]), carded);
  chain.they('Wait, how big is it?');
  assert.equal(chain.read.at(-1), 'A real one, with a full kit.');
  // (A word or two of its own on it, never the reader's words: "the telling word back" came out as the
  // reader's whole sentence, "Says he does, anyway. Five dollars.", auction-sonnet-scripted 38.2, 2026-11-25.)
  assert.equal(chain.passing().at(-1), 'They asked what A doctor is, and the reader has answered: "A real one, with a full kit." Leave it at that: a word or two on it at most, never its words, then wait for their number.');
  // Once a thing, and the same line heard again whole is the same question.
  chain.game.onCreatorSaid('Wait, how big is it?', Date.now() - 1);
  chain.they('Does it come with anything?');
  assert.equal(chain.read.filter((line) => line === 'A real one, with a full kit.').length, 1);
  // Not once there is a bid; not six seconds after the thing was read; not a question to the cohost.
  chain.toThem();
  chain.next();
  ahead += 6500;
  chain.they('What kind is it?');
  chain.toThem();
  chain.next();
  chain.they('You want this one?');
  chain.they('Are you gonna bid on that?');
  chain.game.onAction({ kind: 'bid', amount: 2 });
  chain.they('What is it?');
  assert.deepEqual(chain.read.filter((line) => !/^(?:The first thing|The next thing)/.test(line)), ['A real one, with a full kit.']);
  // A live voice is asked, unless it has answered them in words already.
  const live = await guessTable(LIVE, guessing([]), carded);
  live.they('What does it come with?');
  assert.equal(live.read.at(-1), 'A real one, with a full kit.');
  assert.match(live.asked.at(-1) ?? '', /^They asked what A doctor is, and the reader has answered: "A real one, with a full kit\." Leave it at that/);
  // Never over them: with their voice still on the microphone the reader waits, then answers.
  const mic = { quietMs: 0 };
  const waits = await guessTable(LIVE, guessing([]), carded, { micQuietFor: () => mic.quietMs });
  waits.they('How big is it?');
  assert.equal(waits.read.length, 1);
  mic.quietMs = 400;
  waits.wait(100);
  assert.equal(waits.read.at(-1), 'A real one, with a full kit.');
  // In the mystery draft nothing answers: the card would give the category away.
  const mystery = await guessTable(LIVE, guessing([]), { ...carded, style: 'draft', secret: true });
  mystery.they('How big is it?');
  assert.equal(mystery.read.length, 1);
});

test('once a game it asks the reader about a thing it is to open, and opens once the reader has answered its question', async () => {
  const spoke = { at: 0 };
  const table = await guessTable(CHAIN, { think: async (system: string) => bunkerWriters().think(system) }, carded, { spokeAt: () => spoke.at });
  table.toThem();
  table.next(0.1);
  const cue = table.asked.at(-1) ?? '';
  // (The one thing that changes the price, and the card comes only with the reader's answer: with it in
  // the cue, its question already had the answer, "Wait, does the doctor come with the kit, or do we
  // buy it?" of "A real one, with a full kit.", auction-haiku-scripted 64.5, 2026-11-25.)
  assert.match(cue, /^Next: Wi-Fi\. You \$20, them \$19\. You own: nothing yet\. They own: A doctor\. Ask the reader the one thing about it that would change what you would pay, six words or fewer\. When the reader has answered, react in a word or two of your own, never its sentence, then bid at once\. Stop at about \$\d+\.$/);
  assert.doesNotMatch(cue, /Open at|Nobody else is online|how big|which kind/);
  table.it('Does it come with a router?');
  // The reader waits for its line to be over.
  table.wait(500);
  assert.equal(table.read.at(-1), 'The next thing is Wi-Fi.');
  spoke.at = Date.now();
  withDice(0.99, () => table.wait(100));
  assert.equal(table.read.at(-1), 'Works. Nobody else is online.');
  assert.match(table.asked.at(-1) ?? '', /^The reader answered: "Works\. Nobody else is online\." Two short sentences: a word or two on what you just heard, never its words, then open at \w+: .+\.$/);
  assert.equal(table.game.expectsCohostMove!(), true);
  // Once a game.
  table.toThem();
  table.next(0.1);
  assert.doesNotMatch(table.asked.at(-1) ?? '', /Ask the reader/);
  assert.match(table.asked.at(-1) ?? '', /^Next: A hot tub .* Open at /);
  // Asked by them first, on the thing it was to ask about: answered once, and it opens with a number,
  // which on a chain is the whole line (a line cut to its first sentence would lose it).
  const first = await guessTable(CHAIN, { think: async (system: string) => bunkerWriters().think(system) }, carded);
  first.toThem();
  first.next(0.1);
  first.they('How big is it?');
  assert.equal(first.read.at(-1), 'Works. Nobody else is online.');
  assert.match(first.passing().at(-1) ?? '', /^They asked what Wi-Fi is, and the reader has answered: "Works\. Nobody else is online\." Leave it at that: open at \w+: .+\.$/);
  first.it('Does it come with a router?');
  first.wait(100);
  assert.equal(first.read.filter((line) => line === 'Works. Nobody else is online.').length, 1, 'answered once');
});

test('over many scripted games, guesses and the reader\'s answers keep to their limits, every line is recorded beforehand, and nothing the cohost is told names a thing before it is read', async () => {
  const six: Deck = {
    ...carded,
    items: [...carded.items, { id: 'e', name: 'A flamethrower', blurb: 'Loud, hot, short on fuel.' }, { id: 'f', name: 'A golden retriever', blurb: 'Loyal. Eats a lot.' }],
  };
  const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
  const say = (n: number) => `${WORDS[n - 1]![0]!.toUpperCase()}${WORDS[n - 1]!.slice(1)}.`;
  const bare = (name: string) => name.toLowerCase().replace(/^(?:a|an|the) /, '');
  const counted = { guesses: 0, came: 0, never: 0, answers: 0, asks: 0, onGiveUps: 0 };
  // (With the category a secret, on a chain, its guess rides on a give-up it is told to make, since
  // 2026-11-25, rank 8: such an order is a guess asked for, on the thing it names.)
  const RIDES = /Their \$\d+ on (.+?) is (?:the high bid|still standing)\b.* what better one of this kind you think is still coming/;
  for (const voice of [LIVE, CHAIN]) {
    for (let g = 0; g < 90; g++) {
      const secret = g % 3 === 2;
      const theDeck: Deck = secret ? { ...six, style: 'draft', secret: true, slots: 3 } : six;
      const read: string[] = [];
      const asked: string[] = [];
      const problems: string[] = [];
      const rode = new Set<string>();
      let game: ReturnType<typeof createGame> | null = null;
      const check = (text: string) => {
        const heard = read.join(' ').toLowerCase();
        for (const item of six.items) if (text.toLowerCase().includes(bare(item.name)) && !heard.includes(bare(item.name))) problems.push(`"${item.name}" named before it was read: ${text}`);
        const on = RIDES.exec(text)?.[1];
        if (on) rode.add(on);
      };
      const table = seat([], theDeck, voice, {
        read: (text) => (game && !game.lines.includes(text) && problems.push(`not recorded: ${text}`), read.push(text), 0),
        cue: (text, respond, _delay, when) => {
          if (when?.stillTrue && !when.stillTrue()) return;
          check(text);
          if (respond) asked.push(text);
        },
        aside: (text) => check(text),
        inform: (text) => check(text),
        think: async (system, user) =>
          /still to come/.test(system)
            ? Math.random() < 0.3 ? 'YES' : Math.random() < 0.5 ? 'NO' : null
            : /how much THIS player wants/.test(system)
              ? six.items.map((item) => `${item.name} | ${1 + Math.floor(Math.random() * 10)} | it keeps the lights on`).join('\n')
              : null,
      });
      game = table.game;
      await settled();
      table.begin();
      const they = (text: string) => table.game.onCreatorSaid(text, Date.now());
      const it = (text: string) => (table.lines.push(text), table.game.onCohostSentence!(text));
      let guessed = false;
      for (let at = 0; at < 260 && table.state().phase !== 'finished'; at++) {
        const s = table.state();
        const roll = Math.random();
        if (s.phase === 'bidding' && s.current) {
          if (!s.highBid && roll < 0.12) they('How big is it?');
          else if (!s.highBid && roll < 0.18) it('Does it come with anything?');
          else if (!guessed && roll < 0.22) (guessed = true), they("I'm waiting for a better one.");
          else if (s.highBid?.by === 'creator' && roll < 0.6) it(Math.random() < 0.6 ? (secret ? 'You got it.' : 'Take it.') : say(Math.min(20, s.highBid.amount + 1)));
          // (Now and then a jump of two: a guess rides on a give-up only at the price where it stops, not
          // past it, since 2026-11-25, and a creator who always climbs a dollar meets that price half as often.)
          else if (roll < 0.8 && (s.highBid?.amount ?? 0) < s.players.creator.budget) they(say(Math.min(s.players.creator.budget, (s.highBid?.amount ?? 0) + (Math.random() < 0.5 ? 1 : 2))));
          else if (!s.highBid && roll < 0.9) it('One.');
        } else if (s.phase === 'sold' && roll < 0.4) it("I know a better one's coming.");
        table.wait(400 + Math.random() * 3000);
        if (at % 4 === 0) await settled();
      }
      for (let at = 0; at < 30; at++) table.wait(5000);
      assert.deepEqual(problems, [], `game ${g}`);
      const count = (pattern: RegExp) => asked.filter((text) => pattern.test(text)).length;
      assert.ok(count(GUESS_ASK) <= 2, `game ${g}: its guess asked ${count(GUESS_ASK)} times`);
      if (!secret || voice !== CHAIN) assert.equal(rode.size, 0, `game ${g}: a guess on a give-up`);
      assert.ok(count(/It came: this is what you were sure/) <= count(GUESS_ASK) + rode.size, `game ${g}`);
      counted.onGiveUps += rode.size;
      assert.ok(count(/and here it is\. Say they called it/) + count(/It never came: give them their own words/) <= 1, `game ${g}`);
      assert.ok(count(/It never came\. Say so in one line\./) <= 1, `game ${g}`);
      assert.ok(count(/Ask the reader the one thing/) <= (secret ? 0 : 1), `game ${g}`);
      const answers = read.filter((line) => six.items.some((item) => answerOf(item) === line));
      assert.equal(new Set(answers).size, answers.length, `game ${g}: an answer read twice`);
      if (secret) assert.deepEqual(answers, [], `game ${g}: the mystery draft has no answers`);
      counted.guesses += count(GUESS_ASK);
      counted.came += count(/It came: this is what you were sure/);
      counted.never += count(/It never came/);
      counted.answers += answers.length;
      counted.asks += count(/Ask the reader the one thing/);
    }
  }
  // (The scripted players do enough for every part of it to come up. Not the guess on a give-up: since
  // the second round's rank 25 it rides only on a give-up at the price where it stops, which these random
  // players meet in about half the runs; the test of it in the mystery draft below deals it every time.)
  for (const [what, n] of Object.entries(counted)) if (what !== 'onGiveUps') assert.ok(n > 0, `${what} never came up`);
});
/** A card as the reader says it (the game's answerLine, for the test above). */
const answerOf = (item: { blurb?: string }) => {
  const card = (item.blurb ?? '').replace(/\s+/g, ' ').trim();
  const said = `${card.charAt(0).toUpperCase()}${card.slice(1)}`;
  return /[.!?]$/.test(said) ? said : `${said}.`;
};

// ---------- Found in review, 2026-11-25: each test below failed before its fix ----------

/**
 * A voice that hears the room, as the session sends it a cue that asks for a line: it waits out the
 * sentence they are saying, and leaves once they have stopped, unless it is no longer true by then (see
 * Set.cue and socket.ts). `go` is the moment they stop: what was waiting leaves, and is returned.
 */
function leaving() {
  const waiting: [string, Parameters<Set['cue']>[3]][] = [];
  const left: string[] = [];
  return {
    cue: ((text, respond, _delay, when) => void (respond && waiting.push([text, when]))) as Set['cue'],
    go: () => {
      for (const [text, when] of waiting.splice(0)) if (!when?.stillTrue || when.stillTrue()) left.push(text);
      return left;
    },
  };
}
/** Their line as a voice that hears the room hands it over: written down a few words at a time, every piece of it under the one start. */
const inPieces = (game: { onCreatorSaid(text: string, startedAt: number): void }, pieces: string[]) => {
  const began = Date.now();
  let soFar = '';
  for (const piece of pieces) game.onCreatorSaid((soFar += piece).trim(), began);
};

test('a line of theirs handed over a piece at a time is the whole line\'s: "I\'m waiting for" is no guess, and a real one is held in full (review A1)', async () => {
  // "I'm waiting for you to bid, buddy.": its first three words held as their guess at what is still to
  // come, put to the small model as each thing was put up, and handed back at the last sale.
  const judge = guessing([]);
  const table = await guessTable(LIVE, judge);
  inPieces(table.game, ["I'm", ' waiting', ' for', ' you to bid,', ' buddy.']);
  await settled();
  const asks = judge.asked.length;
  for (let at = 0; at < 4 && table.state().phase !== 'finished'; at++) {
    table.toThem();
    await settled();
    table.next();
  }
  withDice(0.99, () => {
    for (let i = 0; i < 4; i++) table.wait(20_000);
  });
  assert.equal(judge.asked.length, asks, 'nothing is held, so the small model is asked nothing as things are put up');
  assert.ok(![...table.cues, ...table.notes.map(([text]) => text)].some((cue) => /they said "I'm waiting/.test(cue)), 'no guess of theirs is handed back');
  // A real one, said the same way, is held as said, not as its first words.
  const held = await guessTable(LIVE, guessing([]));
  inPieces(held.game, ["I'm", ' waiting for', ' the generator,', ' trust me.']);
  await settled();
  for (let at = 0; at < 4 && held.state().phase !== 'finished'; at++) {
    held.toThem();
    await settled();
    held.next();
  }
  withDice(0.99, () => {
    for (let i = 0; i < 4; i++) held.wait(20_000);
  });
  assert.ok(held.cues.some((cue) => /they said "I'm waiting for the generator, trust me"\. It never came/.test(cue)), held.cues.join('\n'));
});

test('a curse heard in pieces is answered only if the whole line is the curse: "Damn," of "Damn, that was a steal!" is not (review A1)', async () => {
  const room = leaving();
  const glad = await afterSale(LIVE, {}, undefined, { cue: room.cue });
  glad.they('Three.');
  withDice(0.99, () => glad.it('Take it.'));
  assert.equal(glad.state().phase, 'sold');
  inPieces(glad.game, ['Damn,', ' that was', ' a steal!']);
  assert.ok(!room.go().some((cue) => /They are stuck with/.test(cue)), 'their joy was taken for a curse at a thing they are stuck with');
  // A curse and nothing else, in pieces, is still answered, once.
  const sore = leaving();
  const stuck = await afterSale(LIVE, {}, undefined, { cue: sore.cue });
  stuck.they('Three.');
  withDice(0.99, () => stuck.it('Take it.'));
  inPieces(stuck.game, ['Fuck', '.']);
  assert.equal(sore.go().filter((cue) => /They are stuck with Item A/.test(cue)).length, 1);
});

test('a number taken back is held to them only if the whole line takes it back: "Five. Wait," of "Five. Wait, six." is not, and the joke of the game is still to come (review A1)', async () => {
  const room = leaving();
  const table = await afterSale(LIVE, { A: 3 }, undefined, { cue: room.cue });
  inPieces(table.game, ['Five.', ' Wait,', ' six.']);
  assert.ok(!room.go().some((cue) => /took it back/.test(cue)), 'held to five, which they never took back');
  // Once a game, and this was not it: their own bid raised in a new line is held to them.
  ahead += 2000;
  table.game.onCreatorSaid('Seven.', Date.now());
  assert.ok(room.go().some((cue) => /^They just raised their own bid to \$7 on Item A/.test(cue)), 'the joke of the game is still to come');
});

test('the reader answers its own question when the question is the whole of its line: the line is over in the moment its last sentence is read (review A2)', async () => {
  const spoke = { at: 0 };
  const table = await guessTable(CHAIN, { think: async (system: string) => bunkerWriters().think(system) }, carded, { spokeAt: () => spoke.at });
  table.toThem();
  table.next(0.1);
  assert.match(table.asked.at(-1) ?? '', /Ask the reader the one thing about it/);
  // In the session the last sentence of a line is read as the line ends, and the line is marked over in
  // the same millisecond (socket.ts, 'cohost-done').
  const at = Date.now();
  const clock = Date.now;
  Date.now = () => at;
  try {
    table.it('Does it come with a router?');
    spoke.at = Date.now();
  } finally {
    Date.now = clock;
  }
  withDice(0.99, () => table.wait(100));
  assert.equal(table.read.at(-1), 'Works. Nobody else is online.');
  assert.match(table.asked.at(-1) ?? '', /^The reader answered: "Works\. Nobody else is online\."/);
});

test('its hunch is a sentence that says one: not a question to them, nor a word on the price or on them said after it (review A3)', async () => {
  const unsaid = await endTable(LIVE, null, 0.1);
  assert.match(putUp(unsaid.cues, 'A doctor'), /Say what this draft might be, as a hunch/);
  unsaid.it('Beach day stuff.');
  ahead += 4000;
  unsaid.it('You really want that one?');
  unsaid.buys(3);
  unsaid.buys(7);
  assert.match(unsaid.judgeAsked[0] ?? '', /\nB made no guess at the category\.\n/);
  for (const after of ["It's a steal at that price.", 'I think you want it.']) {
    const table = await endTable(LIVE, null, 0.1);
    table.it('A pool party?');
    ahead += 3000;
    table.it(after);
    table.buys(3);
    table.buys(7);
    assert.match(table.judgeAsked[0] ?? '', /\nB's earlier guess at the category: "A pool party\?"\.\n/, after);
  }
  // Put to them as what they think, it is its hunch all the same.
  const put = await endTable(LIVE, null, 0.1);
  put.it("You think it's camping?");
  put.buys(3);
  put.buys(7);
  assert.match(put.judgeAsked[0] ?? '', /\nB's earlier guess at the category: "You think it's camping\?"\.\n/);
});

test('their answer to a later question is not their hunch at the draft when the question about the draft was never answered (review A4)', async () => {
  const judgeAsked: string[] = [];
  const table = withDice(0.1, () =>
    seat([], mysteryDeck, { ...LIVE, ...inOrder, creatorName: 'Joel' }, { ...bunkerWriters(), thinkWell: async (_system, user) => (judgeAsked.push(user), null) }),
  );
  await settled();
  withDice(0.99, () => table.begin());
  const toThem = (dice = 0.99) => withDice(dice, () => (table.game.onAction({ kind: 'bid', amount: 1 }), table.game.onAction({ kind: 'sold' })));
  const next = () =>
    withDice(0.99, () => {
      const item = table.state().itemNumber;
      for (let i = 0; i < 6 && table.state().itemNumber === item && table.state().phase !== 'finished'; i++) table.wait(20_000);
    });
  toThem();
  next();
  // The second sale is its question about the draft. It is never put to them, and the reader goes on.
  toThem();
  next();
  assert.ok(table.asked.some((cue) => /Ask them what they think this draft is/.test(cue)));
  // The third deals a question of its own (what they want the thing for): asked, and answered.
  toThem(0.1);
  table.lines.push('What do you want a hot tub for?');
  table.game.onCohostSentence!('What do you want a hot tub for?');
  ahead += 100;
  table.game.onCreatorSaid('For my pool, obviously.', Date.now());
  next();
  toThem();
  for (let i = 0; i < 6 && !judgeAsked.length; i++) withDice(0.99, () => table.wait(20_000));
  assert.match(judgeAsked[0] ?? '', /\nA made no guess at the category\.\n/);
});

// ---------- The judged test games of 2026-11-25: the build-off, and what both auctions share ----------

type Marked = { text: string; respond: boolean; when: Parameters<Set['cue']>[3] };

test('on a live voice its line about its own win only reacts to their give-up: not asked once it has answered them, nor once they start a new line, and the fact is left', async () => {
  // (rank 1: "Take it for 7." got "You got it? Wait, so did I actually win it?" from the voice, and then the
  // sale cue's line on top of it, "What's actually in these boxes?", mystery-gemini-scripted 22.5-29.9.)
  const sent: Marked[] = [];
  const live = await afterSale(LIVE, {}, undefined, { cue: (text, respond, _delay, when) => void sent.push({ text, respond: !!respond, when }) });
  live.they('One.');
  live.it('Two.');
  live.they('Three.');
  live.it('Four.');
  withDice(0.99, () => live.they('Take it.'));
  const ask = sent.findLast((one) => one.respond)!;
  assert.match(ask.text, /^Item A went to you for \$4\. /);
  assert.equal(ask.when?.ifSilent, true, 'not asked once the voice has answered them in words of its own');
  assert.equal(ask.when?.stillTrue?.(), true);
  ahead += 300;
  live.they('Wait, what do you even want that for?');
  assert.equal(ask.when?.stillTrue?.(), false, 'they have started a new line: it is dropped unsent');
  assert.deepEqual(sent.at(-1), { text: 'Item A went to you for $4.', respond: false, when: undefined }, 'and the fact is left as a note');
  // A chain's writer is handed their sentence with it: nothing of this.
  const marks: Marked[] = [];
  const chain = await afterSale(CHAIN, {}, undefined, { cue: (text, respond, _delay, when) => void marks.push({ text, respond: !!respond, when }) });
  chain.they('One.');
  chain.it('Two.');
  chain.they('Three.');
  chain.it('Four.');
  withDice(0.99, () => chain.they('Take it.'));
  const chained = marks.findLast((one) => one.respond)!;
  assert.match(chained.text, /^Item A went to you for \$4\. /);
  assert.equal(chained.when, undefined);
});

test('its question about the draft, dropped on its own win because they started a new line, goes back in the deal; and it is not asked once they have said a hunch of their own', async () => {
  const sent: Marked[] = [];
  const table = withDice(0.1, () =>
    seat([], mysteryDeck, { ...LIVE, ...inOrder, creatorName: 'Joel' }, { ...bunkerWriters(), cue: (text, respond, _delay, when) => void sent.push({ text, respond: !!respond, when }) }),
  );
  await settled();
  withDice(0.99, () => table.begin());
  const next = () =>
    withDice(0.99, () => {
      const item = table.state().itemNumber;
      for (let i = 0; i < 6 && table.state().itemNumber === item && table.state().phase !== 'finished'; i++) table.wait(20_000);
    });
  withDice(0.99, () => (table.game.onAction({ kind: 'bid', amount: 1 }), table.game.onAction({ kind: 'sold' })));
  next();
  // Its own win is the second sale: its line is the question, and they start a line before it can leave.
  withDice(0.99, () => {
    table.game.onCohostSentence!('Two.');
    table.wait(9000);
  });
  const draft = (one: Marked) => one.respond && /Ask them what they think this draft is/.test(one.text);
  const first = sent.find(draft)!;
  assert.match(first.text, /^Wi-Fi went to you for \$2\. Ask them what they think this draft is/);
  ahead += 300;
  table.game.onCreatorSaid('Hold on, let me look at my board.', Date.now());
  assert.equal(first.when?.stillTrue?.(), false);
  next();
  // The next sale carries it, in its window.
  withDice(0.99, () => (table.game.onAction({ kind: 'bid', amount: 1 }), table.game.onAction({ kind: 'sold' })));
  withDice(0.99, () => table.wait(2600));
  assert.equal(sent.filter(draft).length, 2, sent.map((one) => one.text).join('\n'));

  // Once they have said what they think the draft is, it has their hunch to steal or break, and does not ask.
  // (rank 1: "What's your guess for this draft?" after "Yeah, we're doing a restaurant...", mystery-gemini-replay 85.5-112.5.)
  let asked = 0;
  for (let g = 0; g < 10; g++) {
    const game = await endTable(LIVE, null, 0.1);
    game.buys(1);
    game.they("I think we're doing a camping draft.");
    game.buys(1);
    asked += game.asked.filter((cue) => /Ask them what they think this draft is/.test(cue)).length;
  }
  assert.equal(asked, 0);
});

test('a word on its money rides only on a line about the price, and the bit of the game only on a line it is asked for', async () => {
  // (rank 1: "You just bid to make me pay. I have six dollars, but a dog is a must.", an accusation, its
  // money and its want in one line, auction-gemini-scripted 69.8.)
  const accused = await afterSale(LIVE);
  accused.they('One.');
  accused.it('Two.');
  accused.they('Three.');
  accused.it('Fifteen.');
  withDice(0.99, () => accused.they('Take it.'));
  assert.match(accused.asked.at(-1) ?? '', /^Item A went to you for \$15\. They ran you up on it and dropped out\. Accuse them of it in five words or fewer\./);
  assert.doesNotMatch(accused.asked.at(-1) ?? '', /You are down to/);
  // Over what it meant to pay, the line is about the price, and its money rides on it.
  const dear = await afterSale(LIVE);
  dear.they('Twelve.');
  dear.it('Fifteen.');
  withDice(0.99, () => dear.they('Take it.'));
  assert.match(dear.asked.at(-1) ?? '', /^Item A went to you for \$15\. That is more than you meant to pay\. Say so in six words or fewer, starting with "I"\. You are down to \$5: say so in passing\./);

  // Their odd purchase is the bit of the game. On a chain it no longer rides on the note for its answer
  // to their next sentence when nothing is asked: that answer is theirs.
  const notes: [string, string | undefined][] = [];
  const table = seat([], deck, { ...CHAIN, ...inOrder }, { ...writers({ A: 2, B: 5, C: 5, D: 5 }), aside: (text, name) => void notes.push([text, name]) });
  await settled();
  withDice(0.99, () => table.begin());
  const sell = (to: 'creator' | 'cohost', amount: number) =>
    withDice(0.99, () => {
      const item = table.state().itemNumber;
      if (to === 'creator') table.game.onAction({ kind: 'bid', amount });
      else table.cohostBids(amount);
      table.game.onAction({ kind: 'sold' });
      for (let i = 0; i < 6 && table.state().itemNumber === item && table.state().phase !== 'finished'; i++) table.wait(4000);
    });
  sell('creator', 5); // a thing it would not have taken for free, at the going rate: the bit
  sell('cohost', 1);
  sell('creator', 1); // their board by both its parts, within half a minute of the bit: no callback yet
  ahead += 31_000;
  sell('creator', 1); // nothing of its own to say about it: a note for its answer, and only that
  const saleNotes = notes.filter(([text, name]) => name === 'sale' && text).map(([text]) => text);
  assert.equal(saleNotes.at(-1), 'Item D went to them for $1. If they say something, answer it in a few words.');
  assert.ok(saleNotes.every((note) => !/Earlier they paid/.test(note)), saleNotes.join('\n'));
});

test('bids that collide are not refereed: a number of theirs under its own is most likely said over it, and its own bid over itself is laughed off', async () => {
  // (rank 3: "Two doesn't beat five.", "It's on you.", "Forget that. Still at one.": the cue's and the
  // rule's own words, in auction-sonnet-scripted 40.6 and auction-gemini-replay 14.2, 59.1, 2026-11-25.)
  const { game, cohostBids } = withDice(0.99, () => play([], deck, { moveFirst: true }));
  cohostBids(5);
  // (Its own number said back as its own, once a thing, since the second round's rank 5: "you already
  // hold" came out as "That's not a bid, I'm at six." and "The bid's already at six." four times on one
  // thing, auction-sonnet-replay 121.2 and auction-gemini-replay 52.9-72.7.)
  const low = game.onCohostMove('creator_bid', { amount: 2 }) as { result?: string };
  assert.equal(low.result, 'They said $2 over you, and you had already said $5. Say your own number back to them as yours, in a few words of your own. Do not bid again.');
  assert.deepEqual(quoted(low.result ?? ''), []);
  assert.doesNotMatch(low.result ?? '', /hold|beat|not a bid|high bid/);
  // A second on the same thing has nothing more to say about it.
  const again = game.onCohostMove('creator_bid', { amount: 3 }) as { result?: string };
  assert.equal(again.result, 'They said a number under yours again. You have said yours already: nothing about it this time, and no number.');
  // The rule says it the same way, in the first person, with nothing quoted, and none of the words it said
  // back named: a word named gets said.
  const rules = play().game.rules;
  assert.match(rules, /When they say a number under the one you hold, they most likely talked over you: say your own number back to them as yours, in a few words, the way you would across a table, and nothing about theirs\. Once on a thing; after that, let it go by\./);
  assert.doesNotMatch(rules, /doesn't beat|does not beat the high bid|is not a bid|Say so plainly|where it stands in a few words/);
  // On a chain, a second number of theirs under its own on the same thing, in a line of their own, is
  // let go by: its writer is told so with that line. The first is the rule's to answer.
  const chain = await afterSale(CHAIN);
  chain.it('Four.');
  ahead += 500;
  const began = Date.now();
  chain.game.onCreatorSaid('Two.', began);
  assert.ok(!chain.passing().some((note) => /under yours again/.test(note)), 'the first is the rule\'s');
  chain.game.onCreatorSaid('Two.', began); // (the same line again as the ears finish it: one line)
  assert.ok(!chain.passing().some((note) => /under yours again/.test(note)));
  ahead += 500;
  chain.they('Three.');
  assert.equal(chain.passing().filter((note) => /under yours again/.test(note)).length, 1);
  assert.match(chain.passing().at(-1) ?? '', /^They said a number under yours again\. You have said yours already: a word or a laugh this time, or nothing, and no number\.$/);
  assert.deepEqual(chain.state().highBid, { by: 'cohost', amount: 4 });
  // Its own number over its own bid, with nothing from them: laughed off, and no quoted line to say.
  const live = await afterSale(LIVE);
  live.it('Four.');
  ahead += 500;
  live.they('Hmm, let me think about that.');
  const refused = live.it('Six.') as { refused?: string } | null;
  assert.equal(refused?.refused, 'You already hold the bid on Item A at $4 and they have not bid, so your six does not count. They heard you: laugh it off in a few words of your own, as bidding against yourself. Never raise your own bid.');
  assert.deepEqual(live.state().highBid, { by: 'cohost', amount: 4 });
});

test('after its own win it says one thing: no regret at the limit it was told it could go to, its own weighed choice owned, and no second line about the same buy', async () => {
  // (rank 10: "That one hurt." then "I shouldn't have spent that.", auction-gemini-scripted 38.6-41.0;
  // "Do I really need a doctor that bad?" "Six." "I didn't mean to pay six for a doctor.",
  // auction-haiku-scripted 73.3-80.7.)
  const atLimit = await afterSale(LIVE);
  atLimit.it('One.');
  atLimit.they('Eleven.');
  atLimit.it('Twelve.');
  const limit = Number(/Stop at about \$(\d+)/.exec(atLimit.cues.find((cue) => /^Next: Item A/.test(cue)) ?? '')?.[1]);
  assert.equal(limit, 12, 'it was told it could go to twelve');
  withDice(0.99, () => atLimit.they('Take it.'));
  assert.match(atLimit.asked.at(-1) ?? '', /^Item A went to you for \$12\. You won it after a fight\./);
  assert.doesNotMatch(atLimit.asked.at(-1) ?? '', /more than you meant to pay/);
  // It weighed their bid out loud and went over it: the choice is owned.
  const weighed = await afterSale(CHAIN, { A: 6 });
  withDice(0.1, () => weighed.they('Twelve.'));
  assert.match(weighed.held('bid') ?? '', /Think out loud first/);
  assert.equal(weighed.it('Is it worth thirteen to me?'), null);
  assert.deepEqual(weighed.it('Thirteen.'), { moved: 'thirteen' });
  withDice(0.99, () => weighed.they('Take it.'));
  assert.equal(weighed.asked.at(-1), 'Item A went to you for $13. You weighed it out loud and went for it. Own the choice in five words or fewer, starting with "I".');
  // Asked again for an answer it never weighed, it is not that.
  const unweighed = await afterSale(CHAIN, { A: 6 });
  withDice(0.9, () => unweighed.they('Twelve.'));
  withDice(0.99, () => unweighed.wait(2600)); // its answer is asked for, not weighed
  unweighed.it('Thirteen.');
  withDice(0.99, () => unweighed.they('Take it.'));
  assert.doesNotMatch(unweighed.asked.at(-1) ?? '', /You weighed it out loud/);
  // After a line about the price or being stuck there is no line of its own about it as well.
  const spoke = { at: 0 };
  const dear = await afterSale(LIVE, {}, undefined, { spokeAt: () => spoke.at, micQuietFor: () => 10_000 });
  dear.they('Twelve.');
  dear.it('Fifteen.');
  withDice(0.99, () => dear.they('Take it.'));
  assert.match(dear.asked.at(-1) ?? '', /That is more than you meant to pay/);
  const sale = dear.asked.length;
  spoke.at = Date.now() + 100;
  dear.wait(1500);
  dear.wait(1500);
  assert.ok(dear.asked.slice(sale).every((cue) => !/is yours and they have said nothing since/.test(cue)), 'no line of its own after it');
  // (A win it fought for under its limit still gets one: see the test of the line of its own.)
});

test('on a live voice one opinion asked for in three is asked for as one, twice a game at most, and never on a chain', () => {
  // (rank 12: the creator's decision 1, one opinion in three hedged the way the hosts hedge. Gemini
  // drops a rule it is only told: none of its opinions were hedged in two auctions, 2026-11-25.)
  const many: Deck = { ...deck, items: Array.from({ length: 18 }, (_, at) => ({ id: `i${at}`, name: `Thing ${at + 1}` })) };
  const handOut = (voice: GameOptions) => {
    const table = withDice(0.99, () => play([], many, { ...voice, order: many.items.map((item) => item.id) }));
    table.game.onAction({ kind: 'bid', amount: 20 }); // it cannot beat it, and everything else is handed out
    table.wait(4100);
    withDice(0.99, () => {
      for (let i = 0; i < 40 && table.state().phase !== 'finished'; i++) table.wait(3000);
    });
    return table.asked.filter((cue) => /The reader just handed you/.test(cue));
  };
  const live = handOut(LIVE);
  assert.ok(live.length >= 8, `${live.length} handed to it`);
  const hedged = live.map((cue) => / as your opinion \("I think" or "I feel like"\)\.$/.test(cue));
  assert.deepEqual(hedged.slice(0, 8), [false, true, false, false, true, false, false, false]);
  assert.equal(hedged.filter(Boolean).length, 2);
  const chain = handOut(CHAIN);
  assert.ok(chain.length >= 8 && chain.every((cue) => !/as your opinion/.test(cue)));
});

test('about one opener in four in a build-off has a word on the thing first, by how much it wants it, never its reason; not on a thing it does not want', async () => {
  // (rank 17: every opener was a bare number, "I'll go one." "Two." "Five dollars.", in the test games of
  // 2026-11-25; the hosts open with a quick take, "Big. I'll go one dollar." ikxi9ExEA7M 2.0.)
  // (No direction word in the middle since the second round's rank 16: "not bothered" was dealt for any
  // want under 7, and its bidding then went to $6 on the thing, "Just a dog. I'll go one." and then
  // "Let's go! He's perfect.", auction-gemini-scripted 108.4-120.4.)
  const take = /Open at \w+: say a word or two of your own on the thing(, keen on it)?, then "I'll go" and the number\./;
  let opened = 0;
  let took = 0;
  for (let i = 0; i < 400; i++) {
    const cue = play([], deck, LIVE).cues.at(-1) ?? '';
    if (!/Open at/.test(cue)) continue;
    opened += 1;
    const at = take.exec(cue);
    if (!at) continue;
    took += 1;
    assert.equal(at[1], undefined, 'a thing it scores in the middle gets no direction word');
    assert.doesNotMatch(cue, /not bothered/);
  }
  assert.ok(took / opened > 0.15 && took / opened < 0.35, `a take on ${took} of ${opened} openers`);
  // A thing it wants badly: keen; a chain says it as two short sentences, the number the second.
  const keen = seat([], deck, { ...CHAIN, ...inOrder }, writers({ A: 9 }));
  await settled();
  withDice(0.8, () => keen.begin());
  assert.match(keen.asked.at(-1) ?? '', /Open at \w+: two short sentences: a word or two of your own on the thing, keen on it, then "I'll go" and the number\./);
  assert.ok(!(keen.asked.at(-1) ?? '').includes('it keeps the lights on'), 'never its reason');
  // A thing it does not want: it opens only to make them pay, and that is the one thing said with it.
  for (let i = 0; i < 40; i++) {
    const cold = seat([], deck, { ...LIVE, ...inOrder }, writers({ A: 2 }));
    await settled();
    withDice(0.05, () => cold.begin());
    assert.doesNotMatch(cold.cues.at(-1) ?? '', /a word or two of your own on the thing/);
  }
});

test('the build-off rules quote no line and say nothing of the viewers, and no cue or rule says "plainly"', () => {
  // (rank 22: "That goes straight in my bunker." and "We'll see what the viewers think." came back as
  // written, auction-gemini-replay 123.7 and 277.2; rank 23: "Yeah, I plainly lost this round.",
  // mystery-gemini-replay 199.1, the persona's word in its own line, 2026-11-25.)
  const rules = play([], bunker).game.rules;
  assert.match(rules, /\n- Goal: build the best lineup\.\n/);
  assert.match(rules, /\n- Most of what you say is about the thing on the block and about what YOU are building\.\n/);
  assert.doesNotMatch(rules, /straight in my bunker|I only need one more big one|Viewers decide|plainly/);
  assert.doesNotMatch(play([], mysteryDeck).game.rules, /plainly/);
});

// ---------- The mystery draft in the judged test games of 2026-11-25 (ranks 4, 5, 8, 18, 19, 20, 28, 32) ----------

test('in the mystery draft what it says of a thing matches what it pays: keen only on one it plays past their first bid, and a claim to know the draft opens at three or more and goes to $8 (rank 4)', async () => {
  // ("Oh, Shrek. I need an ogre in my lineup." "I'll go three." "Take it.", mystery-gemini-scripted 0.0-6.0;
  // "I think I know what this draft is. One." then "You got it." at $4, mystery-sonnet-scripted 95.6-104.4.)
  let notKeen = 0;
  let claims = 0;
  for (let g = 0; g < 200; g++) {
    const table = seat([], mysteryDeck, { ...LIVE, ...inOrder }, bunkerWriters({ A: 2, B: 5, C: 9, D: 9 }));
    await settled();
    table.begin();
    for (let at = 0; at < 4 && table.state().phase !== 'finished'; at++) {
      const cue = putUp(table.cues, table.state().current?.name ?? '');
      assert.ok(cue, 'put up');
      if (/You do not care for this one: let their first bid have it\.|If they open on it, let them have it/.test(cue) && /Before any number/.test(cue)) {
        notKeen += 1;
        assert.doesNotMatch(cue, /Keen or curious/, cue);
        assert.match(cue, /Curious, no more: not one you are after\.|Unimpressed, and then you do not bid on it\./, cue);
      }
      const claim = /[Oo]pen at (\w+): tell them you think you know what this draft is, then the number, in two short sentences\.(?: Stop at about \$(\d+)\.)?/.exec(cue);
      if (claim) {
        claims += 1;
        assert.ok(!['zero', 'one', 'two'].includes(claim[1]!), cue);
        if (claim[2]) assert.ok(Number(claim[2]) >= 8, cue);
        // It opens, they come in at six, and it goes on: its money follows what it said.
        const opener = ['three', 'four', 'five'].indexOf(claim[1]!) + 3;
        if (opener >= 3 && opener <= 5) {
          table.cohostBids(opener);
          table.game.onAction({ kind: 'bid', amount: 6 });
          assert.match(table.asked.at(-1) ?? '', /Their \$6 on .+ is the high bid\. You have \$\d+\. Go to \$7: /);
        }
      }
      table.game.onAction({ kind: 'bid', amount: (table.state().highBid?.amount ?? 0) + 1 });
      table.game.onAction({ kind: 'sold' });
      for (let i = 0; i < 4 && table.state().itemNumber === at + 1 && table.state().phase !== 'finished'; i++) table.wait(20_000);
    }
  }
  assert.ok(notKeen > 10, `curious, no more, on ${notKeen}`);
  assert.ok(claims > 3, `a claim in ${claims} games`);
  // Collected on, a guess is checked for the same kind of thing and clearly better; in a build-off as ever.
  const systems: string[] = [];
  const asking = { think: async (system: string) => (/still to come/.test(system) ? (systems.push(system), 'NO') : bunkerWriters().think(system)) };
  for (const theDeck of [mysteryDeck, bunker]) {
    const table = await guessTable(CHAIN, asking, theDeck, {}, 0.99);
    table.they("I'm waiting for a better one, trust me.");
    await settled();
  }
  assert.equal(systems.length, 2);
  assert.match(systems[0]!, /that same kind of thing, and clearly better than the thing they let go, if they let one go\. Reply YES or NO/);
  assert.equal(systems[1], 'A player in an auction game said that a certain kind of thing was still to come. Say whether the thing just put up is what they meant. Reply YES or NO and nothing else.');
});

test('in the mystery draft three asks a game are about what the draft is, all of them counted together; its first line on a thing is about the thing itself (rank 5)', async () => {
  // (8 of its 26 lines before the end were about the category in mystery-sonnet-scripted, three theories
  // in four things; a host in the muted drafts says about one.)
  const ABOUT_IT = 'Say what this draft might be|If this thing fits your hunch|tell them you think you know what this draft is|that you have no idea what it is for|Ask them what they think this draft is';
  const eight: Deck = { ...mysteryDeck, items: [...bunker.items, ...['A boat', 'A map', 'A tent', 'A radio'].map((name, at) => ({ id: `x${at}`, name }))] };
  const wants = { think: async (system: string) => (/how much THIS player wants/.test(system) ? eight.items.map((item) => `${item.name} | ${1 + Math.floor(Math.random() * 10)} | it keeps the lights on`).join('\n') : null) };
  let capped = 0;
  for (let g = 0; g < 150; g++) {
    const table = seat([], eight, LIVE, wants);
    await settled();
    table.begin();
    for (let at = 0; at < 12 && table.state().phase !== 'finished'; at++) {
      if (table.state().phase === 'bidding') {
        if (Math.random() < 0.5) table.game.onAction({ kind: 'bid', amount: 1 });
        else table.cohostBids(1);
        table.game.onAction({ kind: 'sold' });
      }
      for (let i = 0; i < 4 && table.state().phase === 'sold'; i++) table.wait(20_000);
    }
    const asks = table.cues.flatMap((cue) => cue.match(new RegExp(ABOUT_IT, 'g')) ?? []).length;
    assert.ok(asks <= 3, `game ${g}: ${asks} asks about the draft\n${table.cues.filter((cue) => new RegExp(ABOUT_IT).test(cue)).join('\n')}`);
    if (asks === 3) capped += 1;
    // Its line before any number is about the thing, never what it would do with it under its hunch.
    for (const cue of table.cues) assert.doesNotMatch(cue, /under your hunch|that you cannot see what it is for|your hunch says/);
  }
  assert.ok(capped > 10, `the three used up in ${capped} games of 150`);
  const lined = table4Line();
  // (A verdict of its own since the second round's rank 9: "a detail you love or hate" made one onlooker's
  // sentence on every thing, mostly its card said back, "Trying out new material on me. That sounds like a
  // long night." of the card "Trying out new material on you.", mystery-sonnet-scripted.)
  assert.match(lined, /Before any number, your own verdict on it, five words or fewer, said from yourself as a player who likes it or does not: never what its card says\./);
  // (It names no word to keep out: a word named in a cue gets said, 2026-11-25. Nor any slang to say.)
  assert.doesNotMatch(lined, /not the draft|\bmid\b|a detail you love or hate/);

  /** A thing put up with a line before any number. */
  function table4Line(): string {
    for (let i = 0; i < 100; i++) {
      const cue = play([], mysteryDeck, LIVE).cues.find((one) => /Before any number/.test(one));
      if (cue) return cue;
    }
    return '';
  }
});

test('the line before a number in the mystery draft is an opinion cue: hedged on a live voice as the others are, never on a chain, and the cue stays under ninety words (rank 22, review of 2026-11-25)', async () => {
  // (Gemini hedged 4.8 lines in 100 against the hosts' 9.6 in the mystery test games; most of its opinions
  // are in this line now, and it was never counted as one.)
  const lines = async (voice: GameOptions) => {
    const table = await mysteryTable(voice, {}, 0.99);
    const out: string[] = [];
    for (let item = 0; item < 6 && table.state().phase !== 'finished'; item++) {
      const cue = table.cues.findLast((one) => one.startsWith('The reader just put up: '));
      if (cue && !out.includes(cue) && /Before any number/.test(cue)) out.push(cue);
      table.game.onAction({ kind: 'bid', amount: 1 });
      table.game.onAction({ kind: 'sold' });
      table.next(0.3);
    }
    return out;
  };
  const live = await lines(LIVE);
  assert.ok(live.length >= 2, `${live.length} lines before a number`);
  assert.ok(live.some((cue) => cue.includes('your own verdict on it, as your opinion ("I think" or "I feel like"), five words or fewer')), live.join('\n'));
  for (const cue of live) assert.ok(cue.split(/\s+/).length < 90, `${cue.split(/\s+/).length} words: ${cue}`);
  for (const cue of await lines(CHAIN)) assert.doesNotMatch(cue, /as your opinion/);
});

test('in the mystery draft a point is made once: no doubt on its give-up after a line on the thing, and its guess at what is still coming rides on the give-up, never asked again after the sale (rank 8)', async () => {
  // ("I don't really see what this one is for." "Two." "You can have it. I don't know what it's for.", and
  // "Take it. My hunch says a better one is coming." then "I think a better entertainer is coming.",
  // mystery-gemini-scripted 76.5-82.9 and 63.3-68.8.)
  for (let i = 0; i < 30; i++) {
    const notes: [string, string | undefined][] = [];
    const table = seat([], mysteryDeck, { ...CHAIN, ...inOrder }, { ...bunkerWriters({ A: 2 }), aside: (text, name) => void notes.push([text, name]) });
    await settled();
    withDice(0.3, () => table.begin()); // (a line before any number, and an opener of zero)
    const cue = putUp(table.cues, 'A doctor');
    assert.match(cue, /Two short sentences\. Before any number, .+ Curious, no more: not one you are after\. Then open at zero: say "Zero\."\.?$/);
    table.game.onCohostSentence!('Zero.');
    table.game.onCreatorSaid('One.', Date.now());
    const order = notes.findLast(([, name]) => name === 'bid')?.[0] ?? '';
    assert.match(order, /Let them have it: /);
    assert.doesNotMatch(order, /do not know what it is for/);
  }
  // On a chain, where the order to answer reaches it in time, the guess rides on a give-up it is told to
  // make, when one is due; said in the same breath or the next, it is kept, and nothing is asked after.
  for (const said of [["You got it, I think a better one's still coming."], ['You got it.', "I think a better one's still coming."]]) {
    const judge = guessing([], bunker.items);
    const table = await guessTable(CHAIN, { think: async (system, user) => (/still to come/.test(system) ? judge.think(system, user) : bunkerWriters().think(system)) }, mysteryDeck, { spokeAt: () => 0 }, 0.99);
    table.it('One.');
    withDice(0.99, () => table.game.onAction({ kind: 'sold' }));
    table.next();
    table.they('Seven.');
    assert.match(table.held('bid') ?? '', /^Their \$7 on Wi-Fi is the high bid\. You have \$19\. Let them have it: say "(?:You got it\.|You can have it\.|Take it\.)" and, in the same breath, what better one of this kind you think is still coming, a few words, starting with "I think"\.$/);
    assert.equal(table.game.quickLine!('Seven.'), null, "its writer's line");
    const moves = said.map((sentence) => table.it(sentence));
    assert.deepEqual(moves[0], { moved: 'take' });
    assert.equal(table.state().players.creator.lineup.at(-1)?.item.name, 'Wi-Fi');
    await settled();
    assert.equal(judge.asked.length, 1, said.join(' '));
    assert.match(judge.asked[0]!, /Does this item satisfy the guess "I think a better one's still coming", said as they let Wi-Fi go\?/);
    const before = table.asked.length;
    withDice(0.99, () => table.wait(2600));
    assert.ok(table.asked.slice(before).every((cue) => !GUESS_ASK.test(cue)), table.asked.slice(before).join('\n'));
  }
  // A voice that hears the room is not reached in time: it is asked after the sale, as before, unless it
  // said its guess with its give-up anyway, and then that is its guess.
  const live = await guessTable(LIVE, { think: async (system) => (/still to come/.test(system) ? 'NO' : bunkerWriters().think(system)) }, mysteryDeck, {}, 0.99);
  live.it('One.');
  withDice(0.99, () => live.game.onAction({ kind: 'sold' }));
  live.next();
  live.they('Seven.');
  withDice(0.99, () => live.it('You can have it, I bet a bigger one is still coming.'));
  assert.equal(live.state().phase, 'sold');
  const before = live.asked.length;
  withDice(0.99, () => live.wait(2600));
  assert.ok(live.asked.slice(before).every((cue) => !GUESS_ASK.test(cue)), live.asked.slice(before).join('\n'));
});

test('the read-back of a mystery draft: its own pick groaned at as one it chose and paid for, and a thing worded for a person is a joke it has none of (ranks 19 and 32)', async () => {
  // ("Gremlin, you got Bear Grylls." "Wait, did I? My bad.", after it opened on him at six itself,
  // mystery-gemini-scripted 152.0; "Twelve hours. With my ex.", mystery-sonnet-scripted 153.5.)
  const judge = { better: 'A', best: { A: 'Wi-Fi', B: 'A generator' }, worst: { A: 'A hot tub', B: 'A doctor' }, guess: { A: '', B: '' } };
  const table = await endTable(LIVE, judge);
  table.it('Two.');
  withDice(0.99, () => {
    for (let i = 0; i < 3 && table.state().phase === 'bidding'; i++) table.wait(4000);
    for (let i = 0; i < 4 && table.state().itemNumber === 1; i++) table.wait(20_000);
  });
  assert.deepEqual(table.state().players.cohost.lineup.map((slot) => [slot.item.name, slot.price]), [['A doctor', 2]]);
  table.buys(3);
  table.buys(7);
  await table.toTheEnd(0.5);
  assert.ok(
    table.asked.includes('The reader: "And finally, a doctor.". You chose it and paid $2 for it. One reaction, one to five words, to THAT thing: a groan at your own pick. No category words, no defence, no reason.'),
    table.asked.join('\n'),
  );
  // (No read-back ask says the category again.)
  assert.ok(table.asked.filter((cue) => cue.startsWith('The reader: ')).every((cue) => !cue.includes('zombie')), table.asked.join('\n'));
  // A thing worded for a person, handed to it and read back as its worst.
  const ex: Deck = { ...mysteryDeck, items: [...bunker.items.slice(0, 3), { id: 'd', name: 'Your ex', blurb: 'Still texts at 2am.' }] };
  const exes = await endTable(LIVE, { better: 'A', best: { A: 'A doctor', B: 'A hot tub' }, worst: { A: 'Wi-Fi', B: 'Your ex' }, guess: { A: '', B: '' } }, undefined, ex);
  exes.buys(3);
  exes.buys(7);
  await exes.toTheEnd(0.5);
  // (Said outright since the second round's rank 20: with "that is the joke" it still said "Twelve hours.
  // With her." of Your ex, mystery-sonnet-scripted 167.6.)
  assert.ok(exes.asked.includes('The bidding is over. The reader just handed you Your ex (Still texts at 2am). Three words or fewer about the thing itself: nobody knows the category yet. You do not have one: say so, or groan at being handed one.'), exes.asked.join('\n'));
  assert.ok(exes.asked.some((cue) => /^The reader: "[^"]*Your ex\.?"\. It was handed to you at the end\. .+ You do not have one: say so, or groan at being handed one\.$/.test(cue)), exes.asked.join('\n'));
  // On their board it is only theirs. (The things go up in the order of their ids: Your ex first.)
  const first: Deck = { ...ex, items: [{ ...ex.items[3]!, id: 'a' }, { ...ex.items[0]!, id: 'd' }, ...ex.items.slice(1, 3)] };
  const theirs = await endTable(LIVE, { better: 'A', best: { A: 'Your ex', B: 'A hot tub' }, worst: { A: 'Wi-Fi', B: 'A doctor' }, guess: { A: '', B: '' } }, undefined, first);
  theirs.buys(3);
  theirs.buys(7);
  await theirs.toTheEnd(0.5);
  assert.deepEqual(theirs.state().players.creator.lineup.map((slot) => slot.item.name), ['Your ex', 'Wi-Fi']);
  assert.ok(theirs.asked.some((cue) => /Your ex/.test(cue)), theirs.asked.join('\n'));
  assert.ok(theirs.asked.every((cue) => !/You do not have one/.test(cue)), theirs.asked.join('\n'));
  // Read out by him from his own board, it is still his board's. (Since 2026-11-25: "They read out Your
  // ex." with no owner read as the cohost's own ex, the rank 32 fault of the test games.)
  const himself = await endTable(LIVE, { better: 'A', best: { A: 'Your ex', B: 'A hot tub' }, worst: { A: 'Wi-Fi', B: 'A doctor' }, guess: { A: '', B: '' } }, undefined, first);
  himself.buys(3);
  himself.buys(7);
  await himself.toTheEnd(0.5, (cue) => /^The category is out/.test(cue));
  himself.they('Okay so I got Wi-Fi, and then Your ex.');
  assert.match(himself.asked.at(-1) ?? '', /^They read out Your ex, on their board\. One reaction/);
  assert.doesNotMatch(himself.asked.at(-1) ?? '', /You do not have one/);
});

test('in the mystery draft their number is said back as a question before about one give-up in four, and that is no bid, on any voice (rank 28)', async () => {
  // ("I'll go three." "Take it.", mystery-gemini-scripted 5.1-6.0: none of its give-ups reacted to his
  // number; the hosts do it in 9 of 10 Shorts, "Seven? You can have it, you can have it.")
  // (Here half the pack carries a doubt, which a line on the thing would have taken off: one in six.)
  let echoed = 0;
  let given = 0;
  for (let i = 0; i < 150; i++) {
    const table = await mysteryTable(LIVE, { A: 2 });
    table.they('Three.');
    const order = table.held('bid') ?? '';
    assert.match(order, /Let them have it: /);
    given += 1;
    if (/say their number back as a question, then "(?:You got it\.|You can have it\.|Take it\.)"/.test(order)) {
      echoed += 1;
      assert.doesNotMatch(order, /in the same breath/);
      // What the voice then says, a sentence at a time: the number is no bid, the words give it up.
      assert.equal(table.game.vetLine!('Three?'), null);
      assert.equal(table.it('Three?'), null);
      assert.deepEqual(table.state().highBid, { by: 'creator', amount: 3 });
      assert.deepEqual(table.it('You got it.'), { moved: 'take' });
    }
  }
  assert.ok(echoed / given > 0.07 && echoed / given < 0.3, `their number back on ${echoed} of ${given}`);
  // Written down as one, with a comma or with its question mark, it is the give-up too, and not a bid.
  for (const line of ['Three? You got it.', 'Three, you can have it.']) {
    const table = await mysteryTable(CHAIN, { A: 2 });
    table.they('Three.');
    assert.equal(table.game.vetLine!(line), null, line);
    assert.deepEqual(table.it(line), { moved: 'take' }, line);
  }
  // Said back as a question within its hunch's ten seconds, it is not its hunch.
  const hunched = await endTable(LIVE, null, 0.1);
  assert.match(putUp(hunched.cues, 'A doctor'), /Say what this draft might be/);
  hunched.they('One.');
  hunched.it('One?');
  hunched.it('You got it.');
  withDice(0.99, () => {
    for (let i = 0; i < 4 && hunched.state().itemNumber === 1; i++) hunched.wait(20_000);
  });
  hunched.buys(3);
  assert.match(hunched.judgeAsked[0] ?? '', /\nB made no guess at the category\.\n/);
  // A chain's writer is told so, in the mystery draft only.
  assert.match(spokenByAVoice('mystery-draft'), /Their own number said back as a question, just before you give the thing up, is not a bid\./);
  assert.doesNotMatch(spokenByAVoice('blind-auction'), /said back as a question/);
});

// ---------- The second round of judged test games, 2026-11-25: the auction's part of the talk between moves ----------

test('it asks the reader in about one build-off in five; a live voice asks and stops, and a number said with its question waits for the answer (second round, rank 17)', async () => {
  // (Its question to the reader was dealt in every build-off and was the blind reader's surest tell; the
  // hosts ask in about one Short in five. On Gemini the question and its opener came in one breath, and
  // the reader never answered: "What kind of doctor is she? One." "2.", auction-gemini-scripted 58.0-63.4.)
  let asking = 0;
  const games = 400;
  for (let g = 0; g < games; g++) {
    const table = play([], carded, { ...LIVE, order: ['a', 'b', 'c', 'd'] });
    for (let at = 0; at < 4 && table.state().phase === 'bidding'; at++) {
      table.game.onAction({ kind: 'bid', amount: 1 });
      table.game.onAction({ kind: 'sold' });
      for (let i = 0; i < 4 && table.state().itemNumber === at + 1 && table.state().phase !== 'finished'; i++) table.wait(20_000);
    }
    if (table.cues.some((cue) => /Ask the reader the one thing/.test(cue))) asking += 1;
  }
  assert.ok(asking / games > 0.08 && asking / games < 0.33, `asked the reader in ${asking} of ${games} games`);
  // On a live voice: the question, and stop. No opener rides on it.
  const spoke = { at: 0 };
  const live = await guessTable(LIVE, { think: async (system: string) => bunkerWriters().think(system) }, carded, { spokeAt: () => spoke.at });
  live.toThem();
  live.next(0.1);
  const cue = live.asked.at(-1) ?? '';
  assert.match(cue, /^Next: Wi-Fi\. You \$20, them \$19\. You own: nothing yet\. They own: A doctor\. Ask the reader the one thing about it that would change what you would pay, six words or fewer, and stop there: no number until the reader has answered\. Stop at about \$\d+\./);
  assert.doesNotMatch(cue, /bid at once|Open at/);
  // It ends its turn on a number all the same: held, not on the board, until the reader has answered.
  live.it('Does it come with a router?');
  assert.equal(live.it('One.'), null);
  assert.equal(live.state().highBid, null);
  spoke.at = Date.now();
  withDice(0.99, () => live.wait(100));
  assert.equal(live.read.at(-1), 'Works. Nobody else is online.');
  assert.deepEqual(live.state().highBid, { by: 'cohost', amount: 1 });
  // It has said its number: it is told, not asked for an opener on top of it.
  assert.equal(live.told.at(-1), 'The reader answered: "Works. Nobody else is online." Your one is on the board now.');
  assert.ok(!live.asked.some((asked) => /^The reader answered/.test(asked)));
  // Their bid lands first: theirs stands, and the number it said under it is gone.
  const beaten = await guessTable(LIVE, { think: async (system: string) => bunkerWriters().think(system) }, carded, { spokeAt: () => 0 });
  beaten.toThem();
  beaten.next(0.1);
  beaten.it('Does it come with a router?');
  beaten.it('One.');
  beaten.they('Two.');
  withDice(0.99, () => beaten.wait(100));
  assert.deepEqual(beaten.state().highBid, { by: 'creator', amount: 2 });
  assert.ok(!beaten.read.includes('Works. Nobody else is online.'), 'no answer once a bid is in');
});

test('a thing nobody bid on in the mystery draft is not put to a live voice at all, and a chain is told it in words that are not the engine\'s (second round, rank 5)', async () => {
  // ("It was already set aside." 35 s later, mystery-gemini-replay 147.7: the note was how the words got in.)
  for (const voice of [LIVE, CHAIN]) {
    const table = await mysteryTable(voice);
    const [cues, told] = [table.cues.length, table.told.length];
    table.game.onAction({ kind: 'sold' });
    assert.equal(table.state().phase, 'sold');
    if (voice === LIVE) assert.equal(table.cues.length, cues, 'nothing is sent');
    else assert.deepEqual(table.told.slice(told), ['Nobody wanted A doctor. Not a word about it.']);
    assert.ok(table.cues.every((cue) => !/set aside/.test(cue)));
    assert.equal(table.game.whereItStands!(), 'nobody took A doctor');
  }
});

test('a bare filler word as its whole word on a thing as it is read is noted for the next one, quietly, once a thing and twice a game (second round, rank 9)', () => {
  // ("Okay." on a guy who knows karate and on a home cinema, auction-gemini-replay 131.0 and 157.5.)
  const table = withDice(0.9, () => play([], deck, LIVE));
  assert.match(table.asked.at(-1) ?? '', /A reaction to the thing as it lands/);
  const told = table.told.length;
  assert.equal(table.game.onCohostSentence!('Okay.'), null);
  assert.deepEqual(table.told.slice(told), ['Your word on that thing as it was read out was only filler. On the next one, a real reaction to the thing.']);
  table.game.onCohostSentence!('Hmm.');
  assert.equal(table.told.length, told + 1, 'once a thing');
  // A real reaction, or a word once a bid is in, is nothing of the kind.
  const real = withDice(0.9, () => play([], deck, LIVE));
  const before = real.told.length;
  real.game.onCohostSentence!('Ooh, karate.');
  real.game.onAction({ kind: 'bid', amount: 1 });
  real.game.onCohostSentence!('Okay.');
  assert.equal(real.told.length, before);
  // The words it is not to say are nowhere in a cue or the rules.
  assert.ok([...table.cues, table.game.rules].every((text) => !/\bokay\b|\bhmm\b/i.test(text)));
});

test('let run, its line on a win in the mystery draft is the win itself, and no word on its money rides on it (second round, rank 19)', async () => {
  // ("Got him, and that's three in my lineup. I've got a dollar left, so I'm broke now...", mystery-sonnet-scripted 104.3.)
  const table = await mysteryTable(LIVE, { A: 9 });
  table.it('Five.');
  withDice(0.95, () => {
    for (let i = 0; i < 3 && table.state().phase === 'bidding'; i++) table.wait(4000);
  });
  assert.match(table.asked.at(-1) ?? '', /^A doctor went to you for \$5\. Let it run, three short sentences at most: the win itself, how good it is to have it, its name again or a taunt at them\. No sums and no reasons\.$/);
  // Bought dear, it groans at owning it, and still no sum.
  const dear = await mysteryTable(LIVE, { A: 9 });
  dear.it('Fourteen.');
  withDice(0.95, () => {
    for (let i = 0; i < 3 && dear.state().phase === 'bidding'; i++) dear.wait(4000);
  });
  assert.match(dear.asked.at(-1) ?? '', /^A doctor went to you for \$14\. Let it run, three short sentences at most: a groan at owning it at that price\. No sums and no reasons\.$/);
  assert.doesNotMatch(dear.asked.at(-1) ?? '', /down to \$/, 'its money waits for the next cue');
});

test('its guess at what is still to come: not after a give-up their bid forced past its stop, settled with the first thing handed out, and with a last sale it could not afford (second round, rank 25)', async () => {
  // ("You got it." at $8 over its $6 stop, then "I think a better chef is still coming.", mystery-gemini-replay
  // 41.9-53.8; "I know a better specialist is coming." never settled as the game ended on a hand-out,
  // auction-gemini-scripted 81.0.)
  const eight: Deck = { ...deck, items: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => ({ id, name: `Item ${id.toUpperCase()}` })) };
  const asks = async (their: string) => {
    const table = await guessTable(LIVE, guessing([], eight.items), { ...eight, slots: 8 });
    table.toThem();
    table.next();
    table.toThem();
    table.next();
    table.they(their);
    withDice(0.99, () => table.it('Take it.'));
    withDice(0.99, () => table.wait(2600));
    return table.asked.some((cue) => GUESS_ASK.test(cue));
  };
  // (It stops at about $3 on these: see walkAway. At its stop the give-up is its choice; past it, the price's.)
  assert.equal(await asks('Three.'), true);
  assert.equal(await asks('Five.'), false);

  // Open as they run out of money with things left: said with the first thing handed out, once.
  const out = await guessTable(LIVE, guessing([]));
  out.it('One.');
  withDice(0.99, () => out.game.onAction({ kind: 'sold' }));
  out.next();
  out.they('Three.');
  withDice(0.99, () => out.it('Take it.'));
  withDice(0.99, () => out.wait(2600));
  out.it("I know a better one's still coming.");
  await settled();
  out.next();
  out.they('Seventeen.');
  withDice(0.99, () => out.it('Take it.'));
  assert.equal(out.state().players.creator.budget, 0);
  withDice(0.99, () => {
    for (let i = 0; i < 4 && !out.read.some((line) => / goes to /.test(line)); i++) out.wait(20_000);
  });
  assert.equal(out.read.at(-1), 'Item D goes to Gremlin.');
  assert.equal(out.asked.at(-1), 'The bidding is over. The reader just handed you Item D. Earlier you let Item B go, hoping something better of its kind was still coming. It never came. Say so in one line.');
  withDice(0.99, () => {
    for (let i = 0; i < 4 && out.state().phase !== 'finished'; i++) out.wait(20_000);
  });
  assert.equal(out.cues.filter((cue) => /It never came/.test(cue)).length, 1);

  // The last thing goes to a bid of theirs it could not afford: the guess is still settled, as the line held for after it.
  const dear = await guessTable(LIVE, guessing([]));
  dear.it('Twelve.');
  withDice(0.99, () => dear.game.onAction({ kind: 'sold' }));
  dear.next();
  dear.they('Three.');
  withDice(0.99, () => dear.it('Take it.'));
  withDice(0.99, () => dear.wait(2600));
  dear.it("I know a better one's still coming.");
  await settled();
  dear.next();
  dear.toThem();
  await settled();
  dear.next();
  dear.they('Nine.');
  withDice(0.99, () => {
    for (let i = 0; i < 3 && dear.state().phase === 'bidding'; i++) dear.wait(4100);
  });
  assert.deepEqual(dear.state().players.creator.lineup.map((slot) => slot.item.name), ['Item B', 'Item C', 'Item D']);
  withDice(0.99, () => dear.wait(2600));
  assert.ok(dear.asked.some((cue) => /^Item D went to them for \$9 and nobody has said a word\. Earlier you let Item B go, hoping something better of its kind was still coming\. It never came\./.test(cue)), dear.asked.join('\n'));
});

test('asked who won after a build-off that called nothing, it is told the boards: not plainly beaten, it claims it or calls it close; and the record keeps how the game was called (second round, rank 26)', () => {
  // ("Who's winning now, huh?" got "Honestly? I think you're winning." with its board not plainly beaten,
  // and 17 s later "I still can't believe you got the water purifier. Who buys that?", auction-haiku-scripted.)
  const finished = (roll: number) => {
    const table = play([], deck, LIVE);
    // (The dice deal the form of the last line: a third claim it, a third tease one thing of theirs.)
    withDice(roll, () => {
      for (let at = 0; at < 4 && table.state().phase === 'bidding'; at++) {
        if (at % 2 === 0) table.game.onAction({ kind: 'bid', amount: 2 });
        else table.cohostBids(2);
        table.game.onAction(at % 2 === 0 ? { kind: 'sold' } : { kind: 'let-go' });
        for (let i = 0; i < 4 && table.state().itemNumber === at + 1 && table.state().phase !== 'finished'; i++) table.wait(20_000);
      }
      for (let i = 0; i < 4 && table.state().phase !== 'finished'; i++) table.wait(20_000);
    });
    assert.equal(table.state().phase, 'finished');
    return table;
  };
  const teased = finished(0.5);
  assert.match(teased.asked.at(-1) ?? '', /^The auction is over\. .+ as a joke about living with it\. No verdict\./);
  assert.equal(teased.game.logEntry().verdict, 'open');
  teased.game.onCreatorSaid("Who's winning now, huh?", Date.now());
  assert.equal(teased.context.at(-1), 'They asked who won. Neither board plainly beat the other: claim it, or call it close, in one line, and stand by that for the rest of the talk.');
  // Once: the second time it has its own answer to stand by.
  const told = teased.context.length;
  teased.game.onCreatorSaid('So who is winning?', Date.now() + 5000);
  assert.equal(teased.context.length, told);
  // A game it has claimed already is called: nothing more is said to it.
  const claimed = finished(0.1);
  assert.equal(claimed.game.logEntry().verdict, 'claimed');
  const before = claimed.context.length;
  claimed.game.onCreatorSaid("Who's winning now, huh?", Date.now());
  assert.equal(claimed.context.length, before);
});

// ---------- Moving the game on (2026-11-27: a fan on the microphone, and a draft whose end crawled) ----------

/** The producer's ears as a live set has them, and not on a line: where the room is loud they say whether anyone is mid-sentence (see requestDue). */
const earsOff = { earsOn: () => true, earsBusy: () => false };

test('asked for the next one in a room that never goes quiet, the reader comes 2.5 s on, whatever the microphone says; asked again, on the first breath', () => {
  const { game, state, read, cohostBids, wait, quiet } = play([], deck, {}, earsOff);
  cohostBids(7);
  game.onAction({ kind: 'let-go' });
  assert.equal(state().phase, 'sold');
  const before = read.length;
  quiet.ms = 0; // a fan's rumble: the room is never quiet (2026-11-27T19-46-20)
  wait(5000);
  assert.equal(read.length, before);
  game.onCreatorSaid("What's the next item?", Date.now() - 1200);
  wait(2000);
  assert.equal(read.length, before, 'it gives the room a moment first');
  wait(600);
  assert.equal(read.length, before + 1, 'and then goes');
  assert.equal(state().phase, 'bidding');

  // While the ears are on a line it does not come in: that may be them going on in the same breath, and
  // the reader does not talk over anyone mid-sentence. Ten seconds on it goes whatever the ears say...
  const busy = play([], deck, {}, { earsOn: () => true, earsBusy: () => true, micQuietFor: () => 0 });
  busy.cohostBids(7);
  busy.game.onAction({ kind: 'let-go' });
  busy.quiet.ms = 0;
  const from = busy.read.length;
  busy.game.onCreatorSaid('The producer is stuck.', Date.now() - 1000);
  busy.wait(4600);
  assert.equal(busy.read.length, from, 'not over someone the ears may still be hearing');
  busy.wait(5600);
  assert.equal(busy.read.length, from + 1, 'and never past ten seconds');
  // ...and once they are off it, with the room as loud as ever, 2.5 s on.
  const ears = { on: true };
  const off = play([], deck, {}, { earsOn: () => true, earsBusy: () => ears.on, micQuietFor: () => 0 });
  off.cohostBids(7);
  off.game.onAction({ kind: 'let-go' });
  off.quiet.ms = 0;
  const at = off.read.length;
  off.game.onCreatorSaid('The producer is stuck.', Date.now() - 1000);
  ears.on = false;
  off.wait(2000);
  assert.equal(off.read.length, at);
  off.wait(600);
  assert.equal(off.read.length, at + 1);

  // Asked a second time, in a line of its own: on the first half second of quiet, with no second's wait.
  const twice = play();
  twice.cohostBids(7);
  twice.game.onAction({ kind: 'let-go' });
  twice.quiet.ms = 0;
  const first = twice.read.length;
  twice.game.onCreatorSaid('Why is the game so slow?', Date.now() - 1000);
  twice.wait(300);
  assert.equal(twice.read.length, first);
  // (The same line heard again whole is not a second request.)
  twice.game.onCreatorSaid('Why is the game so slow?', Date.now() - 1300);
  twice.wait(100);
  assert.equal(twice.read.length, first);
  twice.game.onCreatorSaid('Next item please.', Date.now() - 100);
  twice.wait(100);
  assert.equal(twice.read.length, first, 'not while the room is still loud: they may be going on in the same breath');
  twice.quiet.ms = 600;
  twice.wait(100);
  assert.equal(twice.read.length, first + 1);

  // A second request heard from the middle of a line still going on is not a pause: "Come on. Next one.
  // I'm bored of this sword..." (the ears pass on each sentence they settle, as they hear it).
  const breath = { busy: false };
  const going = play([], deck, {}, { earsOn: () => true, earsBusy: () => breath.busy, micQuietFor: () => 0 });
  going.cohostBids(7);
  going.game.onAction({ kind: 'let-go' });
  going.quiet.ms = 0;
  const goingFrom = going.read.length;
  going.game.onCreatorSaid('Next one.', Date.now() - 600);
  going.wait(300);
  breath.busy = true;
  going.game.onCreatorSaid('Next one.', Date.now() - 100);
  going.wait(100);
  assert.equal(going.read.length, goingFrom, 'not over them mid-sentence');
  // Once the ears say they are done, it goes.
  breath.busy = false;
  going.game.onCreatorSaid("Come on. Next one. I'm bored of this sword.", Date.now() - 2500);
  going.wait(1000);
  assert.equal(going.read.length, goingFrom, 'their words were written a moment ago');
  going.wait(600);
  assert.equal(going.read.length, goingFrom + 1);
});

test("the cohost's own call for the next one moves a thing that is settled, and never one still up for a bid", () => {
  const { game, state, read, cohostBids, wait, quiet } = play([], deck, {}, earsOff);
  cohostBids(3);
  const open = read.length;
  quiet.ms = 0;
  game.onCohostSaid!("Let's keep going.");
  wait(3000);
  assert.equal(state().phase, 'bidding', 'mid-bidding it is talk');
  assert.equal(read.length, open);
  // (And so is theirs: the session has the cohost answer "Hurry up." mid-bid, see Game.takesRequest.)
  assert.equal(game.takesRequest!('Hurry up.'), false);
  game.onAction({ kind: 'let-go' });
  assert.equal(state().phase, 'sold');
  assert.equal(game.takesRequest!('Hurry up.'), true);
  wait(4000);
  assert.equal(read.length, open, 'the room is not quiet: nothing yet');
  game.onCohostSaid!("I'm ready for the next one.");
  wait(2600);
  assert.equal(read.length, open + 1);
  assert.equal(state().phase, 'bidding');
  // Its call after theirs is a second request: on the first breath after it, with no second's wait.
  cohostBids(4);
  game.onAction({ kind: 'let-go' });
  const settledNow = read.length;
  game.onCreatorSaid('Next one.', Date.now() - 600);
  wait(200);
  assert.equal(read.length, settledNow);
  game.onCohostSaid!('Yeah, next one.');
  quiet.ms = 600;
  wait(100);
  assert.equal(read.length, settledNow + 1);
});

test("the cohost's call for the next one gives way to their answer: the reader waits as it would have, and never on the first breath after them", () => {
  // A quiet room, ears on. (In a check of the fix it came in 0.6 s after their three-second answer to
  // "Enjoy watching me win that one. Next one.", before the ears had written it down.)
  const room = { voiced: 0, micQuiet: 60_000, busy: false };
  const { game, read, cohostBids, wait, quiet } = play([], deck, {}, { earsOn: () => true, earsBusy: () => room.busy, micQuietFor: () => room.micQuiet, creatorVoicedSinceItsLine: () => room.voiced });
  cohostBids(7);
  game.onAction({ kind: 'let-go' });
  const before = read.length;
  quiet.ms = 0;
  game.onCohostSaid!('Enjoy watching me win that one. Next one.');
  wait(300);
  // They answer it at once, for three seconds.
  for (let i = 0; i < 30; i++) {
    Object.assign(room, { voiced: room.voiced + 100, micQuiet: 0, busy: true });
    wait(100);
  }
  assert.equal(read.length, before);
  // They stop. The ears are still on it for half a second, and their room is quiet.
  for (let ms = 100; ms <= 500; ms += 100) {
    Object.assign(room, { micQuiet: ms });
    quiet.ms = ms;
    wait(100);
  }
  assert.equal(read.length, before, 'not on the first half second of quiet after them');
  room.busy = false;
  game.onCreatorSaid('No way, that was a steal for you.', Date.now() - 3600);
  quiet.ms = room.micQuiet = 1500;
  wait(1000);
  assert.equal(read.length, before, 'their answer is owed its own');
  // It answers them; then a pause, and the next thing.
  Object.assign(room, { voiced: 0, micQuiet: 6000 });
  quiet.ms = 0;
  wait(2500);
  quiet.ms = 2600;
  wait(100);
  assert.equal(read.length, before + 1);
});

test('a line the words do not take for a request is put to the quick model while the game waits on nobody, and its yes moves the game', async () => {
  const judged: string[] = [];
  const table = play([], deck, {}, {
    ...earsOff,
    think: async (system, user) => (system === MOVES_ON_JUDGE ? (judged.push(user), /"What's the next item you're not/.test(user) ? 'YES' : 'NO') : null),
  });
  const { game, state, read, cohostBids, wait, quiet } = table;
  quiet.ms = 0;
  // Up for a bid, nothing is put to it.
  game.onCreatorSaid('Can you pass or bid?', Date.now());
  cohostBids(7);
  game.onAction({ kind: 'let-go' });
  const before = read.length;
  // Trash talk with the word in it is asked about, and is no request.
  game.onCreatorSaid('What are you going to hack next?', Date.now() - 1500);
  await settled();
  wait(3000);
  assert.equal(read.length, before);
  // A noise the transcriber made of the room is not asked about at all.
  game.onCreatorSaid('Thank you.', Date.now() - 800);
  game.onCreatorSaid("What's the next item you're not making a bid are you can you pass or bet bid", Date.now() - 4000);
  await settled();
  assert.deepEqual(judged, ['The creator said: "What are you going to hack next?"', `The creator said: "What's the next item you're not making a bid are you can you pass or bet bid"`]);
  wait(2600);
  assert.equal(read.length, before + 1);
  assert.equal(state().phase, 'bidding');
});

test('after a sale in a room that never goes quiet the next item comes 20 s on, unless the ears say someone is still mid-sentence', () => {
  const noisy = { earsOn: () => true, earsBusy: () => true, micQuietFor: () => 0 };
  const { game, read, cohostBids, wait, quiet } = play([], deck, {}, noisy);
  cohostBids(7);
  game.onAction({ kind: 'let-go' });
  const before = read.length;
  quiet.ms = 0;
  wait(19_000);
  assert.equal(read.length, before);
  wait(1500);
  assert.equal(read.length, before + 1, 'it was 60 s, and then a breath that never came');

  // With words of theirs still being written down, it waits for them to stop.
  const talking = play([], deck, {}, noisy);
  talking.cohostBids(7);
  talking.game.onAction({ kind: 'let-go' });
  talking.quiet.ms = 0;
  const from = talking.read.length;
  for (let s = 0; s < 24; s++) {
    talking.game.onCreatorSaid('So my cousin has a bunker like that one.', Date.now() - 1500);
    talking.wait(1000);
  }
  assert.equal(talking.read.length, from, 'never over someone mid-sentence');
  // (The ears still on a line twenty seconds after their last words is the room: his own have run 14 s.)
  talking.wait(18_500);
  assert.equal(talking.read.length, from);
  talking.wait(1500);
  assert.equal(talking.read.length, from + 1);

  // In a quiet room an argument runs its course: 20 s on, a breath after a line of the cohost's is not
  // the end of it (his comeback can be 0.7 s away), as it was not before 2026-11-27.
  const room = { micQuiet: 60_000 };
  const arguing = play([], deck, {}, { earsOn: () => true, earsBusy: () => false, micQuietFor: () => room.micQuiet });
  arguing.cohostBids(7);
  arguing.game.onAction({ kind: 'let-go' });
  const was = arguing.read.length;
  arguing.quiet.ms = 0;
  arguing.wait(21_000);
  arguing.quiet.ms = 700;
  arguing.wait(100);
  assert.equal(arguing.read.length, was);
  arguing.quiet.ms = 2600;
  arguing.wait(100);
  assert.equal(arguing.read.length, was + 1, 'a real pause');
});

test('without ears (switched off, or no transcriber here) a loud microphone is someone talking: nothing is read over it, asked for or not', () => {
  // (A session always has the earsBusy hook, and without ears it is only ever false: that said nobody
  // was mid-sentence while he argued, and the reader came in 20 s after the sale.)
  const deaf = { earsOn: () => false, earsBusy: () => false, micQuietFor: () => 0 };
  const { game, read, cohostBids, wait, quiet } = play([], deck, {}, deaf);
  cohostBids(7);
  game.onAction({ kind: 'let-go' });
  const before = read.length;
  quiet.ms = 0; // he argues without a pause, and the voice service writes his turn only when it ends
  wait(30_000);
  assert.equal(read.length, before);
  game.onCreatorSaid("What's the next item?", Date.now() - 1000);
  wait(9000);
  assert.equal(read.length, before, 'a request waits for quiet where nothing can say he has stopped');
  quiet.ms = 600;
  wait(100);
  assert.equal(read.length, before + 1);
});

test('the end of a mystery draft is one reaction a line: once one of them has reacted and the other answered, the next comes on a short breath, and "who else?" brings it at once', async () => {
  const spoke = { at: 0 };
  const table = await endTable(LIVE, CREATOR_BETTER, undefined, mysteryDeck, { spokeAt: () => spoke.at });
  table.buys(3);
  table.buys(7);
  assert.equal(table.read.at(-1), 'Joel, your list is done.');
  await settled();
  table.quiet.ms = 0;
  table.wait(1500);
  // Its reaction, and then theirs to it.
  spoke.at = Date.now();
  table.wait(1500);
  assert.equal(table.read.at(-1), 'Joel, your list is done.');
  table.they('Yeah, and you get the leftovers.');
  table.quiet.ms = 900;
  table.wait(1000);
  assert.equal(table.read.at(-1), 'Joel, your list is done.', 'not while their words may still be going on');
  table.wait(600);
  // (It waited for 1.6 s of quiet, or 3 s after a line of theirs, before: 16 to 19 s a line in 2026-11-27T19-39-08.)
  assert.equal(table.read.at(-1), "Gremlin, you're left with a hot tub.", 'a short breath after the answer');
  // "Who else?" asks for the next leftover.
  table.quiet.ms = 600;
  table.wait(100);
  table.they('Okay, who else?');
  table.wait(1100);
  assert.equal(table.read.at(-1), '...and a generator.');
  // A reaction and nobody answering it: the next once they have had their chance to.
  table.wait(100);
  spoke.at = Date.now();
  table.quiet.ms = 1400;
  table.wait(100);
  assert.equal(table.read.at(-1), '...and a generator.');
  table.quiet.ms = 2100;
  withDice(0.5, () => table.wait(2100));
  assert.equal(table.read.at(-1), 'The category was: surviving a zombie outbreak.');
});

test('in a room that never goes quiet the end of a mystery draft is not held on the microphone: the ears say when nobody is mid-sentence', async () => {
  const table = await endTable(LIVE, CREATOR_BETTER, undefined, mysteryDeck, { earsOn: () => true, earsBusy: () => true, micQuietFor: () => 0 });
  table.buys(3);
  table.buys(7);
  await settled();
  table.quiet.ms = 0;
  const started = Date.now();
  const over = () => /^Both lineups have been read\./.test(table.asked.at(-1) ?? '');
  // Nine lines: the old clock gave each eighteen seconds in such a room.
  withDice(0.5, () => {
    for (let i = 0; i < 200 && table.read.at(-1) !== 'Gremlin, you got a generator.'; i++) table.wait(250);
  });
  assert.equal(table.read.at(-1), 'Gremlin, you got a generator.');
  // Their words are being written down: nothing is read over them.
  const reads = table.read.length;
  for (let s = 0; s < 8; s++) {
    table.they('So we have the doctor and the Wi-Fi and honestly that is a team.');
    withDice(0.5, () => table.wait(1000));
  }
  assert.equal(table.read.length, reads);
  withDice(0.5, () => {
    for (let i = 0; i < 200 && !over(); i++) table.wait(250);
  });
  assert.ok(over(), table.read.join('\n'));
  assert.ok(Date.now() - started < 60_000, `${Date.now() - started} ms`);
});

test('"who else?" at the end of a mystery draft does not jump the wait for the judge: the category waits for its picks, as the read-back for its order', async () => {
  // (In a check of the fix, "Okay, who else?" a second after each line read five lines in nine seconds,
  // the reveal naming no picks and the read-back in the boards' order: "I got the rock who else",
  // 2026-11-27T19-39-08 t=248.1, came at exactly that point.)
  const table = await endTable(LIVE, null);
  table.buys(3);
  table.buys(7);
  assert.equal(table.read.at(-1), 'Joel, your list is done.');
  const asked = Date.now(); // the judge was asked as that was read, and has not answered
  table.quiet.ms = 0;
  const whoElse = () => {
    table.wait(100);
    table.they('Okay, who else?');
    table.quiet.ms = 600;
    table.wait(1100);
    table.quiet.ms = 0;
  };
  whoElse();
  assert.equal(table.read.at(-1), "Gremlin, you're left with a hot tub.");
  whoElse();
  assert.equal(table.read.at(-1), '...and a generator.');
  whoElse();
  assert.ok(Date.now() - asked < 5000);
  assert.equal(table.read.at(-1), '...and a generator.', 'the category waits for the judge');
  table.quiet.ms = 600;
  for (let i = 0; i < 30 && Date.now() - asked < 5100; i++) table.wait(100);
  withDice(0.5, () => table.wait(100));
  assert.match(table.read.at(-1) ?? '', /^The category was: /, 'and the request then brings it');
});
