import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuctionState, Deck, RankingState } from '@yapped/shared';
import { createGame, type Set } from '../src/game/game.js';
import { ANCHOR, ANSWER_ROOM_CHAIN, WANTS_START, WINDS_DOWN, asksForNext, firstItemDue, givingGround, judgedMovesOn, madeOfNoise, mayAskMovesOn, nextIsLastWord, nextItemDue, requestDue } from '../src/game/player.js';

// The games read the clock, so the tests own it: time only moves when a test says so.
const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;

const auction: Deck = {
  id: 'test-auction',
  title: 'Test bunker',
  format: 'blind-auction',
  goal: 'the best bunker',
  budget: 20,
  slots: 2,
  items: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: `Item ${id.toUpperCase()}` })),
};
const ranking: Deck = {
  id: 'test-ranking',
  title: 'Blind ranking: test things',
  format: 'blind-ranking',
  topic: 'test things, best to worst',
  slots: 3,
  items: ['a', 'b', 'c'].map((id) => ({ id, name: `Thing ${id.toUpperCase()}` })),
} as Deck;

function play(deck: Deck) {
  const read: string[] = [];
  const cues: string[] = [];
  const shown: string[] = [];
  const quiet = { ms: 60_000 };
  const set: Set = {
    announce: () => undefined,
    read: (text) => (read.push(text), 0),
    sound: (name) => shown.push(`sound:${name}`),
    cue: (text) => cues.push(text),
    publish: () => shown.push('board'),
    recentLines: () => ['Ready to lose?'],
    interject: (text) => cues.push(text),
    creatorTalkingFor: () => 0,
    quietFor: () => quiet.ms,
    pace: () => 1,
    judgeBid: async () => null,
  };
  const game = createGame(deck, set, 'Gremlin', [], { moveFirst: true });
  game.start();
  const wait = (ms: number) => {
    ahead += ms;
    game.tick();
  };
  return { game, read, cues, shown, quiet, wait };
}

test('the creator asking for the next item is heard as that, and other uses of the words are not', () => {
  for (const said of ['All right, next one.', "All right, buddy, let's go to the next one.", 'Alright, next.', "All right, let's go next. That sounds scary.", 'I messed up there, but whatever. Next one.', "What's next?", "Okay, let's move on.", 'Keep it moving.']) {
    assert.ok(asksForNext(said), said);
  }
  for (const said of ['Next time I am taking it.', 'He is sitting next to you.', "I'd rather fly than have super strength.", 'I pass.', "Let's go!", 'Bro, if you hack my app, I will delete you.', 'You are next.', 'What are you going to hack next?', 'I will get you on the next one.', 'Keep going.', 'Keep it going.']) {
    assert.ok(!asksForNext(said), said);
  }
  for (const said of ["All right, buddy, let's go.", "Okay, let's start.", "I'm ready."]) assert.ok(WANTS_START.test(said), said);
});

test('the reader comes in at the first breath when asked, and never over someone', () => {
  const base = { pace: 1, after: 3000, gap: 2500, atLatest: 60_000 };
  // Left alone, it waits for a real silence.
  assert.equal(nextItemDue({ ...base, since: 10_000, quiet: 1000, askedAt: 0 }), false);
  assert.equal(nextItemDue({ ...base, since: 10_000, quiet: 2600, askedAt: 0 }), true);
  // Asked, half a second of quiet is enough, however soon after the sale. (A request a second and a half
  // old: one 2.5 s old goes whatever the room, see requestDue.)
  const asked = Date.now() - 1500;
  assert.equal(nextItemDue({ ...base, since: 1000, quiet: 300, askedAt: asked }), false);
  assert.equal(nextItemDue({ ...base, since: 1000, quiet: 600, askedAt: asked }), true);
  // Someone is talking: not even at its latest moment. It takes the first breath after that, and only
  // stops waiting for one a good while later.
  assert.equal(nextItemDue({ ...base, since: 61_000, quiet: 0, askedAt: 0 }), false);
  assert.equal(nextItemDue({ ...base, since: 61_000, quiet: 700, askedAt: 0 }), true);
  assert.equal(nextItemDue({ ...base, since: 81_000, quiet: 0, askedAt: 0 }), true);
  // The first item: after the opening line and a pause, or as soon as there is a breath once told to start.
  assert.equal(firstItemDue({ since: 3000, quiet: 800, pace: 1, askedAt: 0, opened: true, atLatest: 12_000 }), false);
  assert.equal(firstItemDue({ since: 3000, quiet: 800, pace: 1, askedAt: asked, opened: true, atLatest: 12_000 }), true);
  assert.equal(firstItemDue({ since: 13_000, quiet: 0, pace: 1, askedAt: 0, opened: true, atLatest: 12_000 }), false);
  assert.equal(firstItemDue({ since: 13_000, quiet: 650, pace: 1, askedAt: 0, opened: true, atLatest: 12_000 }), true);
});

test('in an auction, "next" from the creator brings the reader in at the first breath of an argument', () => {
  const { game, read, quiet, wait } = play(auction);
  wait(3000); // the first item is read
  game.onCohostMove('place_bid', { amount: 3 });
  game.onAction({ kind: 'let-go' });
  assert.equal((game.state() as AuctionState).phase, 'sold');
  const before = read.length;
  quiet.ms = 0; // the two of them are arguing
  wait(8000);
  assert.equal(read.length, before, 'the reader leaves an argument alone');
  game.onCreatorSaid('All right, next one.', Date.now());
  wait(300);
  assert.equal(read.length, before, 'and does not read over whoever is still talking');
  quiet.ms = 600; // a breath
  wait(100);
  assert.equal(read.length, before, 'it gives the cohost a moment to get a word in first');
  wait(700);
  assert.equal(read.length, before + 1, 'asked, it takes the first breath');
  // The rules tell the cohost who reads the items, and that "next" is not for it.
  assert.match(game.rules, /THE PRODUCER IS A THIRD VOICE/);
});

test("a bid of the cohost's that was never said is taken off the board, and can be made again", () => {
  const { game, wait } = play(auction);
  wait(3000);
  const state = () => game.state() as AuctionState;
  assert.equal((game.onCohostMove('place_bid', { amount: 2 }) as { ok: boolean }).ok, true);
  assert.deepEqual(state().highBid, { by: 'cohost', amount: 2 });
  const note = game.retract!();
  assert.match(note ?? '', /never heard/);
  assert.equal(state().highBid, null);
  // Nothing more to take back.
  assert.equal(game.retract!(), null);
  // Said after all, the same bid is made again.
  assert.equal((game.onCohostMove('place_bid', { amount: 2 }) as { ok: boolean }).ok, true);
  assert.deepEqual(state().highBid, { by: 'cohost', amount: 2 });
  // Once the creator has answered a bid it was heard, and it stands.
  game.onAction({ kind: 'bid', amount: 3 });
  assert.equal(game.retract!(), null);
  assert.deepEqual(state().highBid, { by: 'creator', amount: 3 });
  // A counter-bid that was never said goes back to the creator's bid, not to nothing.
  game.onCohostMove('place_bid', { amount: 4 });
  assert.match(game.retract!() ?? '', /high bid is \$3, held by the creator/);
  assert.deepEqual(state().highBid, { by: 'creator', amount: 3 });
  // The same bid twice is not a failed bid.
  game.onCohostMove('place_bid', { amount: 4 });
  assert.equal((game.onCohostMove('place_bid', { amount: 4 }) as { ok: boolean }).ok, true);
});

test("a rank of the cohost's that was never said comes back off its board, until the creator has placed too", () => {
  const { game, wait } = play(ranking);
  wait(3000);
  const state = () => game.state() as RankingState;
  assert.equal((game.onCohostMove('place_item', { rank: 2 }) as { ok: boolean }).ok, true);
  assert.equal(state().placed.cohost, 2);
  assert.match(game.retract!() ?? '', /never heard/);
  assert.equal(state().placed.cohost, null);
  assert.equal(state().boards.cohost[1], null);
  // Placed again and answered by the creator's own rank, it is locked for good.
  game.onCohostMove('place_item', { rank: 2 });
  game.onAction({ kind: 'place', rank: 1 });
  assert.equal(state().phase, 'placed');
  assert.equal(game.retract!(), null);
  // The same rank twice is not a failed move.
  assert.equal((game.onCohostMove('place_item', { rank: 2 }) as { ok: boolean }).ok, true);
});

test('"next" and nothing else, said with an item still open, walks away from it', async () => {
  const { CALLS_NEXT } = await import('../src/game/player.js');
  for (const said of ['All right, next.', 'Alright buddy, next one.', 'Next one', "All right, buddy, let's go to the next one.", 'Skip it.', "Okay, let's move on."]) assert.ok(CALLS_NEXT.test(said), said);
  for (const said of ['The next one better be food.', 'I messed up there, but whatever. Next one.', "I don't read the next one, the producer does.", 'Three.']) assert.ok(!CALLS_NEXT.test(said), said);

  // Nobody has bid: the item is set aside at once, and the reader moves on.
  const quietOne = play(auction);
  quietOne.wait(3000);
  // Said the moment the item is read, it is the request that brought this item in, heard a second time.
  quietOne.game.onCreatorSaid('All right, next.', Date.now());
  assert.equal((quietOne.game.state() as AuctionState).phase, 'bidding');
  quietOne.quiet.ms = 0;
  quietOne.wait(7000);
  quietOne.game.onCreatorSaid('All right, next.', Date.now());
  assert.equal((quietOne.game.state() as AuctionState).phase, 'sold');
  assert.equal((quietOne.game.state() as AuctionState).players.creator.lineup.length + (quietOne.game.state() as AuctionState).players.cohost.lineup.length, 0);

  // The cohost's bid is standing: it can have it.
  const bidOn = play(auction);
  bidOn.wait(3000);
  bidOn.game.onCohostMove('place_bid', { amount: 2 });
  bidOn.quiet.ms = 0;
  bidOn.wait(7000);
  bidOn.game.onCreatorSaid('Okay, next one.', Date.now());
  assert.equal((bidOn.game.state() as AuctionState).phase, 'sold');
  assert.equal((bidOn.game.state() as AuctionState).players.cohost.lineup.length, 1);

  // The creator's own bid is standing: "next" does not give it away.
  const mine = play(auction);
  mine.wait(3000);
  mine.game.onAction({ kind: 'bid', amount: 2 });
  mine.game.onCreatorSaid('Next.', Date.now());
  assert.deepEqual((mine.game.state() as AuctionState).highBid, { by: 'creator', amount: 2 });
});

test('the cohost is always asked about an item the moment it is read, whoever goes first', () => {
  // It cannot hear the reader. Only noted, the news waited for the next thing that was asked, and
  // until then it thought nothing had been read ("Waiting on you to name something").
  const asked: boolean[] = [];
  const set: Set = {
    announce: () => undefined,
    read: () => 0,
    sound: () => undefined,
    cue: (text, respond) => void (/just read out the next one|^Next: /.test(text) && asked.push(respond === true)),
    publish: () => undefined,
    recentLines: () => ['Ready to lose?'],
    interject: () => undefined,
    creatorTalkingFor: () => 0,
    quietFor: () => 60_000,
    pace: () => 1,
    judgeBid: async () => null,
  };
  for (const deck of [ranking, auction]) {
    const game = createGame(deck, set, 'Gremlin', [], { moveFirst: true });
    game.start();
    ahead += 3000;
    game.tick();
  }
  assert.deepEqual(asked, [true, true]);
  // And so is a live voice that bids by saying so, whatever the dice say, ten items running.
  for (let i = 0; i < 10; i++) {
    const game = createGame(auction, set, 'Gremlin', [], { moveFirst: true, spokenMoves: true });
    game.start();
    ahead += 3000;
    game.tick();
  }
  assert.equal(asked.length, 12);
  assert.ok(asked.every(Boolean));
});

test('a move whose line has started stands, and a give-up said out loud without the move is one', () => {
  const { game, wait } = play(auction);
  wait(3000);
  const state = () => game.state() as AuctionState;
  game.onCohostMove('place_bid', { amount: 2 });
  game.settle!(); // its line has started
  assert.equal(game.retract!(), null);
  assert.deepEqual(state().highBid, { by: 'cohost', amount: 2 });
  // The creator goes over it. The cohost says "take it" and makes no move: the words are the move.
  game.onAction({ kind: 'bid', amount: 3 });
  game.onCohostSaid!('Take it for five.');
  assert.equal(state().phase, 'bidding');
  assert.deepEqual(state().highBid, { by: 'creator', amount: 3 });
  game.onCohostSaid!('Fine. Take it for three.');
  assert.equal(state().phase, 'sold');
  assert.equal(state().players.creator.lineup.length, 1);
  // Talk that only has the words in it is not a give-up.
  const other = play(auction);
  other.wait(3000);
  other.game.onAction({ kind: 'bid', amount: 3 });
  other.game.onCohostSaid!("I'm not going to let you take it.");
  assert.equal((other.game.state() as AuctionState).phase, 'bidding');
  // Mentioning a budget is not a higher bid, even if the cohost echoes that number in a handover.
  other.game.onCohostMove('place_bid', { amount: 4 });
  other.game.onCreatorSaid('I still have six dollars left.', Date.now());
  other.game.onCohostSaid!('Take it for six.');
  assert.deepEqual((other.game.state() as AuctionState).highBid, { by: 'cohost', amount: 4 });
  // A bid of the creator's that only ties the cohost's is not a bid, and the cohost is told to say where
  // it already is, in words of its own (not a referee's "Two doesn't beat two.": 2026-11-25).
  const tie = play(auction);
  tie.wait(3000);
  tie.game.onCohostMove('place_bid', { amount: 2 });
  // (Its own number said back as its own since 2026-11-25: "you already hold" came out as the engine's words, rank 5.)
  assert.equal((tie.game.onCohostMove('creator_bid', { amount: 2 }) as { result?: string }).result, 'They said $2 over you, and you had already said $2. Say your own number back to them as yours, in a few words of your own. Do not bid again.');
});

test('the cohost does not bid against itself, and a pass has to be what the creator said', () => {
  // The move comes before the words here, so a raise over its own bid is simply not made.
  const { game, wait } = play(auction);
  wait(3000);
  const state = () => game.state() as AuctionState;
  game.onCohostMove('place_bid', { amount: 2 });
  const low = game.onCohostMove('creator_bid', { amount: 1 }) as { ok: boolean; result?: string };
  assert.match(low.result ?? '', /^They said \$1 over you, and you had already said \$2\. Say your own number back to them as yours/);
  const raise = game.onCohostMove('place_bid', { amount: 3 }) as { ok: boolean; reason?: string };
  assert.equal(raise.ok, false);
  assert.match(raise.reason ?? '', /already hold the high bid/);
  assert.deepEqual(state().highBid, { by: 'cohost', amount: 2 });

  // They said "one" (too low to count) and the voice service reported it as giving up: not a pass.
  game.onCreatorSaid('One.', Date.now());
  const pass = game.onCohostMove('creator_pass', {}) as { ok: boolean; result?: string };
  assert.match(pass.result ?? '', /did not give it up/);
  assert.equal(state().phase, 'bidding');
  assert.deepEqual(state().highBid, { by: 'cohost', amount: 2 });

  // What they said was not a number: the report stands, and the item is the cohost's.
  game.onCreatorSaid('Fine, whatever, you can keep that thing.', Date.now());
  game.onCohostMove('creator_pass', {});
  assert.equal(state().phase, 'sold');
  assert.equal(state().players.cohost.lineup.length, 1);
});

test('how to take an argument is for the answer about to be given, not for the next cue', () => {
  const asides: string[] = [];
  const cues: string[] = [];
  const set: Set = {
    announce: () => undefined,
    read: () => 0,
    sound: () => undefined,
    cue: (text) => cues.push(text),
    aside: (text) => asides.push(text),
    publish: () => undefined,
    recentLines: () => ['Ready to lose?'],
    interject: () => undefined,
    creatorTalkingFor: () => 0,
    quietFor: () => 60_000,
    pace: () => 1,
    judgeBid: async () => null,
  };
  const game = createGame(auction, set, 'Gremlin', [], { moveFirst: true });
  game.start();
  ahead += 3000;
  game.tick();
  // (A line aimed at the cohost itself, "You're just an AI.", is no pushback on a thing since 2026-11-25:
  // it is the session's to answer, teased back or laughed off. See blind-auction.test.ts.)
  game.onCreatorSaid("No, there's no way you can beat me. You're just an AI.", Date.now());
  assert.equal(asides.length, 0);
  game.onCreatorSaid("No, there's no way that thing is any good.", Date.now() + 10_000);
  assert.equal(asides.length, 1);
  // (One plain line or the point given up: it used to be handed five sentences on how to argue.)
  assert.equal(asides[0], 'They pushed back: "No, there\'s no way that thing is any good.". One plain line back, five words or so. Or, if they are right, say so in six words or fewer with no "but" in the line.');
  assert.ok(!cues.some((cue) => /pushed back/.test(cue)));
});

test('what winds an argument down, and what is just part of it', () => {
  for (const said of ['Anyway.', 'All right then.', 'Okay, moving on.', 'Whatever, anyway.', 'Fine then, buddy.']) assert.ok(WINDS_DOWN.test(said), said);
  // "Whatever." and "All right, buddy." were said in the middle of an argument that ran another twenty seconds.
  for (const said of ['Whatever.', 'All right, buddy.', 'Okay.', 'Fine.', 'Sure.', 'Anyway, you are wrong about water.']) assert.ok(!WINDS_DOWN.test(said), said);
});

test('a taken-back bid is not asked for twice, and the order to answer a bid is taken back when it is answered', () => {
  const asides: [string, string | undefined][] = [];
  const set: Set = {
    announce: () => undefined,
    read: () => 0,
    sound: () => undefined,
    cue: () => undefined,
    aside: (text, name) => void asides.push([text, name]),
    publish: () => undefined,
    recentLines: () => ['Ready to lose?'],
    interject: () => undefined,
    creatorTalkingFor: () => 0,
    quietFor: () => 60_000,
    pace: () => 1,
    judgeBid: async () => null,
  };
  const game = createGame(auction, set, 'Gremlin', [], { moveFirst: true });
  game.start();
  ahead += 3000;
  game.tick();
  // Said out loud, the bid's order to answer rides along under a name...
  game.onCreatorSaid('I bid three.', Date.now());
  assert.match(asides.at(-1)![0], /^Their \$3 on Item [A-D] is the high bid\./);
  assert.equal(asides.at(-1)![1], 'bid');
  // ...a newer bid replaces it (same name)...
  game.onCreatorSaid('Five.', Date.now());
  assert.match(asides.at(-1)![0], /^Their \$5 on Item [A-D] is the high bid\./);
  // ...and the cohost's own bid takes it back: nothing left telling it to bid.
  game.onCohostMove('place_bid', { amount: 6 });
  assert.deepEqual(asides.at(-1), ['', 'bid']);
  // A give-up that is refused says what a line would sound like if it claimed the item was given up.
  const refused = game.onCohostMove('let_it_go', {}) as { ok: boolean; claims?: string[] };
  assert.equal(refused.ok, false);
  assert.ok(refused.claims?.includes('take it'));
});

test('asked for the next one and then still talking, the reader waits for a real pause', () => {
  assert.ok(nextIsLastWord('All right, next one.'));
  assert.ok(nextIsLastWord('I messed up there, but whatever. Next one.'));
  assert.ok(!nextIsLastWord("Alright, let's go next. You lost the plot. There's no way that vending machine beats 10 years of food."));
  const base = { pace: 1, after: 3000, gap: 2500, atLatest: 60_000, since: 2000, askedAt: Date.now() - 1500 };
  // A plain request: the first half second of quiet.
  assert.equal(nextItemDue({ ...base, quiet: 600 }), true);
  // A request followed by more talk: not on a breath in the middle of their case...
  assert.equal(nextItemDue({ ...base, quiet: 600, soft: true }), false);
  // ...but once they have really stopped.
  assert.equal(nextItemDue({ ...base, quiet: 1600, soft: true }), true);
});

test('with spoken bids the cohost bids by saying the number, and talk with a number in it is not a bid', () => {
  const cues: string[] = [];
  const set: Set = {
    announce: () => undefined,
    read: () => 0,
    sound: () => undefined,
    cue: (text) => cues.push(text),
    publish: () => undefined,
    recentLines: () => ['Ready to lose?'],
    interject: () => undefined,
    creatorTalkingFor: () => 0,
    quietFor: () => 60_000,
    pace: () => 1,
    judgeBid: async () => null,
  };
  const game = createGame(auction, set, 'Gremlin', [], { moveFirst: true, spokenMoves: true });
  // Nothing to call for a bid, and the rules say so.
  assert.ok(!game.tools.some((tool) => ['place_bid', 'creator_bid', 'creator_pass', 'let_it_go'].includes(tool.name)));
  assert.match(game.rules, /YOU BID BY SAYING IT/);
  assert.doesNotMatch(game.rules, /call place_bid|creator_bid/);
  game.start();
  ahead += 3000;
  game.tick();
  assert.ok(!cues.some((cue) => /place_bid|let_it_go/.test(cue)), 'no cue tells it to call anything');
  const state = () => game.state() as AuctionState;
  // The creator opens; the cohost answers out loud.
  game.onCreatorSaid('I bid two.', Date.now());
  assert.equal(game.onCohostSentence!('Two?'), null, 'their number asked back is not a bid');
  assert.deepEqual(game.onCohostSentence!('Four dollars.'), { moved: 'four' });
  assert.deepEqual(state().highBid, { by: 'cohost', amount: 4 });
  // Holding the bid, a number it says is talk.
  assert.equal(game.onCohostSentence!('Three.'), null);
  assert.equal(game.onCohostSentence!("Three doesn't beat four."), null);
  assert.deepEqual(state().highBid, { by: 'cohost', amount: 4 });
  // The creator goes over it; a bid it cannot pay is refused, and it is told why.
  game.onCreatorSaid('Six.', Date.now());
  const broke = game.onCohostSentence!('Fifty.') as { refused?: string };
  assert.match(broke.refused ?? '', /more than the \$20 left/);
  assert.deepEqual(state().highBid, { by: 'creator', amount: 6 });
  // Giving it up is said, too.
  assert.match((game.onCohostSentence!('Take it for seven.') as { refused: string }).refused, /standing bid is \$6/);
  assert.deepEqual(state().highBid, { by: 'creator', amount: 6 });
  assert.equal(state().players.creator.lineup.length, 0);
  assert.deepEqual(game.onCohostSentence!('Take it for six.'), { moved: 'take' });
  assert.equal(state().phase, 'sold');
  assert.equal(state().players.creator.lineup.length, 1);
  // Without the option the game takes nothing from its words.
  const called = createGame(auction, set, 'Gremlin', [], { moveFirst: true });
  called.start();
  ahead += 3000;
  called.tick();
  assert.equal(called.onCohostSentence?.('Four dollars.') ?? null, null);
});

test('the reader leaves room for an answer when the creator spoke last', () => {
  for (const said of ["All right, let's have the next one.", "Let's grab the next one.", 'Skip to the next one.']) assert.ok(asksForNext(said), said);
  assert.ok(!asksForNext('I will take the next one for five.'));
  const at = { since: 60_000, pace: 1, askedAt: 0, after: 2000, gap: 900, atLatest: 60_000 };
  // A breath is enough after the cohost; after the creator, the voice needs time to start.
  assert.ok(nextItemDue({ ...at, quiet: 1000 }));
  assert.ok(!nextItemDue({ ...at, quiet: 1000, owed: true }));
  assert.ok(nextItemDue({ ...at, quiet: 2300, owed: true }));
  // How much room depends on the voice: a writer and a voice in a chain take 2.2 to 3.3 s to start, so three seconds.
  assert.ok(!nextItemDue({ ...at, quiet: 2300, owed: true, room: ANSWER_ROOM_CHAIN }));
  assert.ok(nextItemDue({ ...at, quiet: 3100, owed: true, room: ANSWER_ROOM_CHAIN }));
  assert.ok(nextItemDue({ ...at, quiet: 1000, room: ANSWER_ROOM_CHAIN }), 'and only when an answer is owed');
});

test('the shape of a line is dealt, so a game has fragments, a sound now and then, and no shape twice running by rule', () => {
  const dealt = Array.from({ length: 40 }, () => `${ANCHOR}`);
  const count = (pattern: RegExp) => dealt.filter((line) => pattern.test(line)).length;
  // Packs of nine: four whole sentences, two fragments and one each of the rest in every pack. (Forty
  // in a row is three or four whole packs and the ends of two more, since other tests have drawn from it.)
  const within = (n: number, low: number, high: number, what: string) => assert.ok(n >= low && n <= high, `${what}: ${n}`);
  within(count(/a short whole sentence, no noise/), 14, 21, 'whole sentences');
  within(count(/not a whole sentence\. A fragment/), 6, 11, 'fragments');
  within(count(/one or two words and nothing more/), 3, 6, 'a word or two');
  within(count(/for once: a sound first/), 3, 6, 'a sound first');
  within(count(/two short sentences: what you think, then why\./), 3, 6, 'two sentences');
  // A sentence started and dropped half way is no longer dealt: asked for on purpose it came out
  // staged in 4 of the 7 times it was read, and a faked hesitation makes a voice sound more fake.
  // The real one is a bid weighed out loud, which the auction asks for.
  assert.equal(count(/drop it half way|second sharper than the first/), 0);
  // Not every line the same any more: under half are the tidy whole sentence.
  assert.ok(count(/a short whole sentence, no noise/) <= 20);
  // What never changes rides on every one of them.
  assert.ok(dealt.every((line) => /^Talk like a friend on a call, in plain words\./.test(line) && !/never apologise|never just go along/i.test(line)));
  // What each line is about is dealt as well: mostly the game, the thing and itself; a jab two times
  // in ten; and one in ten it is with them, on a line that does not end by telling it never to go along.
  // (The game three in ten and the thing two, since 2026-11-25: money, strategy and what is still to
  // come is 28% of the reference hosts' talk, and was 15% of the cohost's.)
  const about = (pattern: RegExp) => dealt.filter((line) => pattern.test(line)).length;
  within(about(/: the game\./), 9, 15, 'about the game');
  within(about(/: the thing itself\./), 6, 10, 'about the thing');
  within(about(/: you\. How the last few seconds went for you/), 6, 10, 'about itself');
  within(about(/: them\. One jab/), 6, 10, 'a jab');
  within(about(/for once you are with them/), 3, 5, 'with them');
  assert.ok(dealt.filter((line) => /for once you are with them/.test(line)).every((line) => /No jab/.test(line)));
  assert.ok(dealt.every((line) => /A number or a rank you have to say is said first/.test(line)));
});

test('now and then it can lose an argument or dig in: never the first of a game, and not often', () => {
  const rolls = (values: number[]) => {
    const left = [...values];
    return () => left.shift() ?? 0.5;
  };
  const plan = givingGround(rolls([0.1, 0.1, 0.1, 0.9, 0.9, 0.5]));
  assert.equal(plan.next(), ''); // the first disagreement is argued as it always was
  // (A point given up is the whole line: six words, and no "but".)
  assert.equal(plan.next(), ' This is one you can lose: if they make the better case, say so in six words or fewer, with no "but".');
  assert.match(plan.next(), /This is one you can lose/);
  assert.equal(plan.next(), ''); // it has lost two: no more
  assert.match(plan.next(), /personal favourites/);
  assert.equal(plan.next(), ''); // and dug in once
  assert.equal(plan.next(), '');
});

test("the requests of 2026-11-27 are heard as requests, the cohost's calls too, and trash talk with the words in it is not", () => {
  for (const said of [
    "What's the next item?",
    "What's the next item? You're not making a bid, are you? Can you pass or bid?",
    "All right, let's see what's the last item what do we wait what are we waiting on?",
    'What are we waiting for?',
    'Why is the game so slow?',
    'The producer is stuck.',
    'Can we go?',
    'Hurry up.',
    'Next item please.',
    "What is going on with the producer I can't wait here all day I might have to end the game",
    // The cohost's own, when it moves the game (see onCohostSaid in blind-auction.ts).
    'Next one.',
    "Let's keep going.",
    "I'm ready for the next one.",
    "Let's see the next one.",
  ]) {
    assert.ok(asksForNext(said), said);
  }
  // "Who else?" only while things are being handed out or read back.
  assert.ok(asksForNext('I got the rock who else', { handOut: true }));
  assert.ok(!asksForNext('I got the rock who else'));
  for (const said of ['You are next.', 'What are you going to hack next?', 'what are you going to do with a flamethrower next to all that food', 'What are you waiting for?', "Yeah, let's just wait a second.", "No worries, we've got plenty of time.", "We're gonna get it, just hang on.", 'Okay, make a bid.', 'Who else would pay that?', 'Can we go back to the pizza?']) {
    assert.ok(!asksForNext(said, { handOut: true }), said);
  }
  // Said last, a request is a plain one; "who else" too.
  assert.ok(nextIsLastWord('Why is the game so slow?'));
  assert.ok(nextIsLastWord('I got the rock who else', { handOut: true }));
  // What the quick model is shown: a short line, or one with a word a request rides on, and never a noise.
  assert.ok(madeOfNoise('you') && madeOfNoise('Thank you.') && !madeOfNoise('Okay, make a bid.'));
  assert.ok(mayAskMovesOn('Uh, hello? Are you there?'));
  assert.ok(mayAskMovesOn("What's the next item you're not making a bid are you can you pass or bet bid"));
  assert.ok(!mayAskMovesOn('you') && !mayAskMovesOn('Nice.') && !mayAskMovesOn('I really think the pizza guy is the best person to have with you all day'));
  assert.ok(judgedMovesOn('YES') && judgedMovesOn('Yes.') && !judgedMovesOn('NO') && !judgedMovesOn(null));
});

test('a request is not held by a room that never goes quiet: 2.5 s on, two more while the ears are on a line, at once when asked again, never over its own voice', () => {
  const ago = (ms: number) => Date.now() - ms;
  // (Where the ears say nobody is mid-sentence: inFlow false.)
  const room = { quiet: 0, inFlow: false };
  assert.equal(requestDue({ ...room, askedAt: ago(2000) }), false);
  assert.equal(requestDue({ ...room, askedAt: ago(2600) }), true);
  assert.equal(requestDue({ ...room, askedAt: ago(2600), earsBusy: true }), false);
  assert.equal(requestDue({ ...room, askedAt: ago(4600), earsBusy: true }), true);
  assert.equal(requestDue({ ...room, askedAt: ago(5000), sounding: true }), false);
  // Not even its last resort over a voice of the set's: the cohost's line still playing.
  assert.equal(requestDue({ ...room, askedAt: ago(10_100), sounding: true }), false);
  assert.equal(requestDue({ ...room, askedAt: ago(100), again: true }), true);
  // Asked again with them still mid-sentence by the ears, or in a room that cannot say, it waits for a breath.
  assert.equal(requestDue({ quiet: 0, inFlow: true, askedAt: ago(100), again: true }), false);
  assert.equal(requestDue({ quiet: 0, askedAt: ago(100), again: true }), false);
  assert.equal(requestDue({ quiet: 600, inFlow: true, askedAt: ago(100), again: true }), true);
  // A soft one leaves the cohost room to answer the case, counted from their last words.
  assert.equal(requestDue({ ...room, askedAt: ago(7000), soft: true, wordsAt: ago(3000) }), false);
  assert.equal(requestDue({ ...room, askedAt: ago(7000), soft: true, wordsAt: ago(6100) }), true);
  // Someone the ears say is mid-sentence is not read over: a request and then more talk in one breath.
  assert.equal(requestDue({ quiet: 0, inFlow: true, askedAt: ago(4600), earsBusy: true }), false);
  assert.equal(requestDue({ quiet: 0, inFlow: true, askedAt: ago(10_100) }), true, 'short of a last resort');
  // A game that cannot tell (it says nothing of its ears or its voices) waits for quiet, as before 2026-11-27.
  assert.equal(requestDue({ quiet: 0, askedAt: ago(30_000) }), false);
  assert.equal(requestDue({ quiet: 600, askedAt: ago(1500) }), true);
  // Past its latest moment the next item no longer waits on the level: only on someone mid-sentence by
  // the ears, or its own voice. A set that cannot tell waits for a breath, as it always did.
  const base = { pace: 1, after: 3000, gap: 2500, atLatest: 20_000, askedAt: 0 };
  assert.equal(nextItemDue({ ...base, since: 21_000, quiet: 0 }), false);
  assert.equal(nextItemDue({ ...base, since: 21_000, quiet: 0, inFlow: true }), false);
  assert.equal(nextItemDue({ ...base, since: 21_000, quiet: 0, inFlow: false }), true);
  assert.equal(nextItemDue({ ...base, since: 21_000, quiet: 0, inFlow: false, sounding: true }), false);
  assert.equal(nextItemDue({ ...base, since: 4000, sold: 21_000, quiet: 0, inFlow: false }), true, 'counted from the sale');
  // Its last resort, twenty seconds after that, is never taken over the cohost's own line.
  assert.equal(nextItemDue({ ...base, since: 4000, sold: 41_000, quiet: 0 }), true);
  assert.equal(nextItemDue({ ...base, since: 4000, sold: 41_000, quiet: 0, sounding: true }), false);
  // A sooner moment for the ears alone: where the level cannot say, they decide from it; where it can (a
  // quiet room, no `inFlow`), a breath 20 s into an argument is not its end, and the old backstop holds.
  const auction = { ...base, atLatest: 60_000, earsLatest: 20_000, since: 4000, sold: 21_000 };
  assert.equal(nextItemDue({ ...auction, quiet: 0, inFlow: false }), true);
  assert.equal(nextItemDue({ ...auction, quiet: 0, inFlow: true }), false);
  assert.equal(nextItemDue({ ...auction, quiet: 700 }), false);
  assert.equal(nextItemDue({ ...auction, quiet: 700, sold: 61_000 }), true);
});

test('where no producer acts on a request, only a plain call for the next one is said to it: "Hurry up." and a complaint are talk', () => {
  for (const said of ['Next one.', "What's next?", "Let's keep going.", "What's the next item?", 'Next item please.']) assert.ok(asksForNext(said, { plain: true }), said);
  // (2026-11-21T01-07-14 t=86.7 in Who Am I, answered "Relax, I'm putting it on.")
  for (const said of ['Pull your card put your card on your head. Hurry up', 'Next next card. Why is it taking so long?', 'Can we go?', 'Bid already, I can\'t wait all day.', "Let's get going.", 'I got the rock who else']) {
    assert.ok(!asksForNext(said, { plain: true }), said);
  }
});
