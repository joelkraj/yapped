import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuctionState, Deck } from '@yapped/shared';
import { createAsker } from '../src/cohost/chemistry.js';
import { createGame, type GameOptions, type Set } from '../src/game/game.js';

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

test('the reader names the game with the first thing, from the deck\'s own title, and the next thing plainly; a secret category is read as it was', () => {
  const titled = play([], { ...bunker, title: 'Build your doomsday bunker' }, { order: ['a', 'b', 'c', 'd'] });
  // (A thing's article sits in lower case in the middle of the reader's sentence; nothing else is touched.)
  assert.equal(titled.read[0], 'The first thing going in your doomsday bunker is a doctor.');
  titled.game.onAction({ kind: 'bid', amount: 1 });
  titled.game.onAction({ kind: 'sold' });
  for (let i = 0; i < 3 && titled.read.length < 2; i++) titled.wait(20_000);
  assert.equal(titled.read[1], 'The next thing is Wi-Fi.');
  for (const line of titled.read) assert.ok(titled.game.lines.includes(line), line);
  const mystery = play([], { ...bunker, style: 'draft', secret: true }, { order: ['a', 'b', 'c', 'd'] });
  assert.equal(mystery.read[0], 'First up: A doctor.');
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

  // With the category a secret a thing nobody wants is still set aside, and it may still say so.
  const mystery = withDice(0.9, () => play([], { ...deck, style: 'draft', secret: true }, CHAIN));
  withDice(0.9, () => mystery.wait(7100));
  assert.match(mystery.asked.at(-1) ?? '', /^Nobody has bid on Item [A-D] yet\. If you want it, open at \w+: say .* say two or three words of disgust instead and leave it\.$/);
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
  // Handed to the cohost: one line of five words about how that sits with it, the card with the
  // thing (a leftover has never been put to it before). The first says the bidding is over.
  const mine = asked.filter((cue) => /The reader just handed you/.test(cue));
  assert.deepEqual(mine, [
    'The bidding is over. The reader just handed you Wi-Fi (Works. Nobody else is online). It will do: say so in five words or fewer.',
    'The reader just handed you A hot tub (Uses most of the water). It will do: say so in five words or fewer.',
  ]);
  // Handed to the creator: the cohost is told, and one time in two asked for a tease or a laugh.
  assert.ok(told.includes('They were handed A generator.'));
  const teased = handedOut(0.1);
  assert.ok(teased.asked.includes('They were handed A generator. Tease them about it in five words or fewer, or laugh.'));
  // Nothing in any of it can be said back as a line, and nothing asks who built it better.
  for (const cue of [...cues, ...teased.cues].filter((one) => /handed/.test(one))) {
    assert.deepEqual(quoted(cue), [], cue);
    assert.ok(words(cue) <= 30, cue);
  }
  assert.ok(![...read, ...cues, ...teased.read, ...teased.cues].some((line) => /built it better|belongs with the viewers|comments/i.test(line)));
});

test('how it sits with the cohost to be handed a thing follows what it wanted of it, and a channel with no name set is "you"', async () => {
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
  const mine = table.asked.filter((cue) => /The reader just handed you/.test(cue));
  assert.match(mine[0]!, /handed you Wi-Fi \(Works\. Nobody else is online\)\. You did not want it: say so in five words or fewer\.$/);
  assert.match(mine[1]!, /handed you A hot tub \(Uses most of the water\)\. You wanted it all along: say so in five words or fewer\.$/);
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

test('the last beat of a build-off is dealt in three forms, by name and with nothing quoted: a claim, a tease about one thing of theirs, or nothing new', async () => {
  const facts = 'The auction is over. You own: Wi-Fi, A hot tub. They own: A doctor, A generator.';
  // One game in three it claims the game. (Every scripted game after 25 November ended on the line the
  // old cue quoted, "I think I won.")
  const claim = handedOut(0.1);
  assert.equal(claim.asked.at(-1), `${facts} One line, eight words or fewer, starting with "I": that you won. No reasons and no question.`);
  // One in three it teases one thing on their board, the one it wanted least, with that thing's card.
  const tease = handedOut(0.5);
  assert.equal(tease.asked.at(-1), `${facts} One line, eight words or fewer, about ONE thing on their board, A doctor (A real one, with a full kit), as a joke about living with it. No verdict.`);
  // One in three it is asked for nothing new: what it said about the last thing handed out was its
  // last line. It is still told the game is over and who has what, with no line asked for.
  const nothing = handedOut([0.1, 0.99]);
  assert.match(nothing.asked.at(-1) ?? '', /^They were handed A generator\. Tease them about it/);
  assert.ok(!nothing.asked.some((cue) => /The auction is over/.test(cue)));
  assert.deepEqual(nothing.context, [facts]);
  // (Only when it was asked for a line about that last thing: otherwise the game would end on the reader.)
  const unasked = handedOut(0.99);
  assert.match(unasked.asked.at(-1) ?? '', /^The auction is over\. .* that you won\. No reasons and no question\.$/);
  assert.deepEqual(unasked.context, []);
  for (const table of [claim, tease, nothing]) {
    assert.equal(table.read.at(-1), "That's the auction.");
    assert.deepEqual(table.sounds.slice(-1), ['reveal']);
    const last = table.asked.at(-1) ?? '';
    assert.ok(words(last) <= 60, `${words(last)} words`);
    assert.ok(quoted(last).every((said) => said === '"I"'), last);
    assert.doesNotMatch(last, /Private notes|Call it the way players do|If they claim it too|keep your vote|argue/);
  }
  // Plainly out-built, by what it wanted of each thing itself: it claims or owns it, whatever the dice.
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
  assert.equal(beaten.asked.at(-1), 'The auction is over. You own: Item C, Item D. They own: Item A, Item B. One line, eight words or fewer, starting with "I": that you won, or, since they out-built you, that you are beaten. No reasons and no question.');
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
      assert.match(reveal, /Fixes lifts for a living/);
      assert.match(reveal, /If your board solves the problem better, say you won/);
      assert.match(reveal, /If theirs plainly does, say that/);
      assert.match(reveal, /you do not weigh both boards out loud/);
      assert.match(reveal, /Compare your actual guess to the reveal/);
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
  // With the category a secret: three items, the one hand-out line and the reveal.
  assert.equal(play([], { ...deck, itemsPerGame: 3, style: 'draft', secret: true }).game.lines.length, 5);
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
  assert.match(cues.at(-1) ?? '', /give it up the way people do: "Take it\." most times; about one time in three with the price in it \("Take it for seventeen\."\) or four words of why/);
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
  assert.deepEqual([...dealt].sort(), ['Ask them what they are thinking', 'Say how much you want this one', 'Say what else that money could buy them', 'Say what you will do with it once it is yours', 'Tell them what it would cost them now, starting with "You"']);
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
  // A hello and one thing of its own about the game, with no subject or shape dealt. (A dozen subjects
  // of trash talk were dealt, and came back nearly as written: "Joel, you panic every time a price goes
  // up, don't you?" None of 80 reference Shorts opens on trash talk.)
  const hello = 'Say hello the way you would at the start of a call, and one thing about today\'s game (Test deck) that you are after or dreading, starting with "I". Eight words or fewer. Nothing about their money and no item: none has been read out.';
  for (let i = 0; i < 20; i++) assert.equal(play().cues[0], hello);
  assert.deepEqual(quoted(hello), ['"I"']);
  // With the category a secret nothing is asked before the game: the reader's first item is the first sound.
  const mystery = seat([], { ...deck, style: 'draft', secret: true }, LIVE);
  mystery.game.start();
  assert.deepEqual(mystery.cues, []);
  mystery.wait(700);
  assert.deepEqual(mystery.read, []);
  mystery.wait(200);
  assert.match(mystery.read[0] ?? '', /^First up: Item [A-D]\.$/);
  assert.match(mystery.cues[0] ?? '', /^Next: Item [A-D]\. /);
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
  assert.match(wait, /^Next: Item [A-D]\. You \$20, them \$20\. Let them open\. When you raise: say [^.]+\. Stop at about \$12\. One small sound or one word of your own at most, then wait for their number\.$/);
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
    else assert.match(cue, / One small sound or one word of your own at most, then wait for their number\.$/);
  }
  // About one item in eight gets a word before its first bid in the reference Shorts: two in ten here.
  assert.ok(sizedUp / waited > 0.08 && sizedUp / waited < 0.35, `sized up ${sizedUp} of ${waited}`);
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
  // The mystery draft keeps its line with every item, on every voice: its theory rides on that line.
  for (let i = 0; i < 40; i++) {
    const mystery = play([], { ...deck, style: 'draft', secret: true }, CHAIN);
    assert.ok(mystery.asked.includes(mystery.cues.at(-1) ?? ''));
  }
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
  assert.match(cold.cue, /them \$20\. You do not want this; bid once if it is going under \$4, to make them pay, and you may say that is what you are doing, and if they end up with it, own up that you never wanted it\. Let them open\. When you raise: say [^.]+\. Stop at about \$4\. One small sound/);
  assert.doesNotMatch(cold.cue, /why you need this one/);
  // ...and a chain is told that with the order itself.
  const chained = await first(1, CHAIN);
  assert.equal(chained.cue, 'Next: Item A. You $20, them $20. You do not want this; bid once if it is going under $4, to make them pay, and if they end up with it, own up that you never wanted it. Let them open. Stop at about $4.');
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
  assert.match(forced.cues.at(-1) ?? '', /You do not want this; you are opening only to make them pay, and you may say that is what you are doing, and if they end up with it, own up that you never wanted it\. Open at one: say "I'll go" and the number\. Stop at about \$4\.$/);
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
  const { game } = play([], bunker, { order: ['a', 'b', 'c', 'd'] }, { aside: (text) => void asides.push(text) });
  game.onAction({ kind: 'bid', amount: 3 });
  game.onAction({ kind: 'sold' });
  // ("Your doctor is useless without supplies", three times, of "a real one, with a full kit".)
  game.onCreatorSaid('No, my doctor is not trash, he heals people.', Date.now());
  assert.match(asides.at(-1) ?? '', /^They pushed back on A doctor: "No, my doctor is not trash, he heals people\."\. One plain claim about what the thing is.* All that is known about A doctor: A real one, with a full kit\.$/);
  game.onCreatorSaid('Nah, come on, that is garbage.', Date.now() + 1);
  assert.equal(asides.at(-1), 'They came back again. Your last word on A doctor: a short one, or a laugh, and leave it.');
});

test('a sale to the cohost is one clause of what happened and one beat, asked at once; a sale to the creator asks for nothing yet', async () => {
  const table = seat([], deck, inOrder, writers());
  await settled();
  const { game, asked, cues, lines, cohostBids, wait } = table;
  table.begin();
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
  assert.match(said.order, /^Their \$1 on Item A is the high bid\. You have \$20\. Go to \$2: say the number and, in the same breath, that you are only here to make them pay, in five words or fewer\./);
  assert.equal(said.table.game.quickRaise!(), null);
  assert.deepEqual(said.table.game.onCohostSentence!('Two, just making you pay.'), { moved: 'two' });
  // Once a game: the next thing it does not want, the same dice, and it is not dealt again.
  said.table.game.onCreatorSaid('Take it.', Date.now());
  withDice(0.5, () => said.table.wait(20_000));
  assert.match(said.table.cues.at(-1) ?? '', /^Next: Item B\. .*You do not want this/);
  assert.doesNotMatch(said.theyOpen(0.1), /make them pay/);
  // And the other half of the time it is a bid like any other, with no reason for needing the thing on it.
  const plain = (await unwanted(0.9)).order;
  assert.doesNotMatch(plain, /make them pay|why you need this one/);
  // Past what the thing is worth to it there is no bid to ride on: it gives the thing up.
  const dear = await unwanted(0.9);
  dear.table.game.onCohostSentence!('Two.');
  withDice(0.1, () => dear.table.game.onCreatorSaid('Four.', Date.now()));
  assert.match(orders.at(-1) ?? '', /^Their \$4 on Item A is the high bid\..*That is past what it is worth to you \(about \$4\): give it up unless you love it\.$/);
  assert.doesNotMatch(orders.at(-1) ?? '', /make them pay/);
});

test('a live voice is told with the item that it may say what it is doing with the price: on two items at most, and not once it has', async () => {
  const offer = /, to make them pay, and you may say that is what you are doing, /;
  const all = { A: 2, B: 2, C: 2, D: 2 };
  const quiet = seat([], deck, { ...LIVE, ...inOrder }, writers(all));
  await settled();
  withDice(0.5, () => quiet.begin());
  assert.match(quiet.cues.at(-1) ?? '', offer);
  for (const offered of [true, false]) {
    quiet.game.onAction({ kind: 'sold' }); // nobody bid on it
    withDice(0.5, () => quiet.wait(20_000));
    assert.equal(offer.test(quiet.cues.at(-1) ?? ''), offered);
    assert.match(quiet.cues.at(-1) ?? '', /You do not want this; bid once if it is going under \$4, to make them pay/);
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
  assert.match(theirs.asked.at(-1) ?? '', /^Next: Item [A-D]\. You \$20, them \$6\. You own: nothing yet\. They own: Item [A-D]\. They are down to \$6: you may tell them what they have left\. Let them open\. Stop at about \$\d+\. Then wait for their number\.$/);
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
  assert.match(asked.at(-1) ?? '', /^Item [A-D] is theirs for \$2 and nobody has said a word\. Ask them one thing you actually want to know about them and Item [A-D]: whether they have really had one, used one, or would know what to do with it\. Six words or fewer, then stop\. Your next line is made from their answer\.$/);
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
  once(/YOUR PRIVATE AIM THIS GAME: .+\. Play for it\. About twice a game say out loud what is being done with a price, the way players do: that you are only bidding to make them pay, or that they are only bidding to make you pay\. Only when it is true\. When it works, own up afterwards, once\./);
  assert.doesNotMatch(rules, /Never announce it/);
  // Bids: one in seven carries words, raises go up a dollar, two or three bids between them.
  once(/About one in seven carries a few words: why you need it, or what they are up to\. Opening bids run from one to five dollars and raises go up a dollar, with the odd jump to scare them off\. Most things sell for about five dollars after two or three bids between you\. Two bids from you on one thing is the usual; a third only for the one you want most\./);
  assert.doesNotMatch(rules, /four in ten|nobody climbs a dollar at a time|echo|For that\? Six\?|"Nine\?"/);
  // Giving up, said one way; and the rule every cue leans on stays.
  once(/GIVING IT UP is how most items end: "Take it\." \(or "Take him\."\), sometimes with the price \("Take it for five\."\) or a few words after it\./);
  assert.doesNotMatch(rules, /in your own words\. The board shows the price|Leave the price on the board/);
  once(/Never bid twice in a row\. Once you hold the high bid, numbers are off limits until the creator has bid\./);
  // Money and plans are talk, by the shape of the sentence, with no line to say back.
  once(/MONEY IS TALK\. About three times a game say a sum out loud the way players do, in four ways only/);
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
  const sayable = (said: string) => ['"I\'ll go"', '"dollars"', '"dollar"', '"bucks"', '"Take it."', '"I"', '"but"', '"have"', '"got"', '"gone to"', '"Do I"', '"Is it"', '"If I"', '"You"'].includes(said) || /^"Take it for [a-z-]+\."$/.test(said);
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
  assert.equal(cue, 'Item A went to them for $3 and nobody has said a word. You never wanted it: you were only bidding to make them pay, and it worked. Own up in six words or fewer, pleased with yourself: what you were doing, not what the thing is. Once.');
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
    lines.push(table.held('sale') ?? '');
    table.next();
  }
  assert.deepEqual(lines.map((line) => /You never wanted it: you were only bidding to make them pay, and it worked\./.test(line)), [true, false, true, false]);
  assert.match(lines[1]!, /^Item B went to them for \$3\. If they say something, answer it in a few words\.$/);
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
  assert.equal(behind.held('sale'), 'Item B went to them for $3 and you wanted it. If they gloat, one sore word.');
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
    return table.held('sale');
  };
  assert.equal(await level(0.9), 'Item B went to them for $3. You fought for it and lost. Run the thing or the price down in one line, eight words or fewer, as someone who plainly wanted it.');
  assert.equal(await level(0.1), 'Item B went to them for $3 and you wanted it. If they gloat, one sore word.');
});

test('a question to them is dealt for a sale to them, put to them once they have had their say, and the reader waits for the answer', async () => {
  const question = 'Ask them one thing you actually want to know about them and Item A: whether they have really had one, used one, or would know what to do with it. Six words or fewer, then stop. Your next line is made from their answer.';
  const asks = async (voice: GameOptions) => {
    const table = await afterSale(voice);
    table.they('Three.');
    withDice(0.1, () => table.it('Take it.')); // the first sale of a game can deal one
    return table;
  };
  // A chain's writer has it for its answer to their next sentence.
  assert.equal((await asks(CHAIN)).held('sale'), `Item A is theirs for $3. ${question}`);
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

test('a bid of theirs it cannot afford to answer is not sold in silence: it says so, with its money in the line, and the thing goes a beat later', async () => {
  const spoke = { at: 0 };
  const live = await afterSale(LIVE, { A: 9 }, undefined, { spokeAt: () => spoke.at });
  live.they('Twenty.');
  assert.equal(live.state().phase, 'bidding', 'it used to sell in the same instant, with nothing said or shown');
  // Asked at once, with no notes: the loser's line is the event. The shape asked for is the one that reads as talk.
  assert.equal(live.asked.at(-1), 'They bid $20 and you have $20: you cannot beat it, so Item A is theirs. Say exactly that, sore, in six words or fewer. Start with "I" and put your money after "have" or "got" (never the number first). It is the one you wanted most, and it shows. It is their last dollar.');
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
  assert.equal(chain.held('bid'), 'They bid $20 and you have $20: you cannot beat it, so Item A is theirs. Say exactly that, sore, in six words or fewer. Start with "I" and put your money after "have" or "got" (never the number first). It is their last dollar.');
  assert.equal(chain.game.quickRaise!(), null);
  assert.match(chain.game.vetLine!('Twenty-one.') ?? '', /^Their \$20 on Item A is more than you can beat with \$20: no bid from you\. Say what you have, starting with "I"\.$/);
  chain.wait(3900);
  assert.equal(chain.state().phase, 'bidding');
  chain.wait(200);
  assert.equal(chain.state().phase, 'sold');
  assert.equal(chain.held('bid'), '', 'there is no bid left to answer');
});

test('what it says when it has won follows how it won: stuck, run up, under its limit, over it, after a fight', async () => {
  // Stuck with a thing it was only bidding up: the best moment in the format, with no line to say.
  const stuck = await afterSale(LIVE, { A: 2, B: 2 });
  stuck.they('One.');
  stuck.it('Two.');
  withDice(0.99, () => stuck.they('Take it.'));
  assert.equal(stuck.asked.at(-1), 'Item A went to you for $2. You were only bidding it up to make them pay, they dropped out, and now it is yours. Say so in five words or fewer, annoyed at yourself, starting with "I".');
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
  assert.equal(live.game.whereItStands!(), 'you hold the high bid on Item A, $4: it is theirs to beat or let go');
  // ("Okay, why did you just double bid four dollars?": 33 of its 496 recorded lines were wrong about the game.)
  live.they('Okay, why did you just double bid four dollars?');
  assert.equal(live.asked.at(-1), 'They asked where it stands: you hold the high bid on Item A, $4: it is theirs to beat or let go. Tell them that in a few words, and nothing else.');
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
  assert.equal(chain.game.whereItStands!(), 'Item A has gone to them for $3, and nothing is on the block until the next thing is read');
  // The ways it is asked, in the recorded games.
  for (const said of ['Who has it?', 'I said three.', "Why'd you go nine?", 'Did you just bid?', "What's the bid?", 'Wait, what do you mean?', 'Are you gonna bid or what']) {
    const table = await afterSale(LIVE);
    table.it('Four.');
    table.they(said);
    assert.match(table.asked.at(-1) ?? '', /^They asked where it stands: you hold the high bid on Item A, \$4: /, said);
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
  assert.match(vet('Take it.') ?? '', /^You hold the high bid on Item A at \$6, so there is nothing for you to give up: it is theirs to beat or let go\./);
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
  assert.match(table.held('sale') ?? '', /Own up in six words or fewer/);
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
  const weigh = 'Their $12 on Item A is close to your limit. Think out loud first: one line, eight words or fewer, about the money or what might still come, as a question to yourself that starts with "Do I", "Is it" or "If I". Your answer is not in this line: you will be asked for it next.';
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
  assert.equal(table.it('Do I really go thirteen for this?'), null);
  assert.deepEqual(table.state().highBid, { by: 'creator', amount: 12 });
  assert.deepEqual(quoted(weigh), ['"Do I"', '"Is it"', '"If I"']);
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
  assert.equal(asked.asked.at(-1), 'You have thought out loud. Now your answer to their $12 on Item A. You have $20. Go to $13: say just the number. Or give it up the way people do: "Take it." most times; about one time in three with the price in it ("Take it for twelve.") or four words of why.');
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
  assert.match(live.asked.at(-1) ?? '', /^You have thought out loud\. Now your answer to their \$12 on Item A\. You have \$20\. Go to \$13: say just the number\. Or give it up the way people do: /);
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
  assert.match(sold.held('sale') ?? '', /Own up/);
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
