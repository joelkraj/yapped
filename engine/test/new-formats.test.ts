import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { AuctionDeck, AuctionState, Deck, DuelDeck, DuelState, RankingDeck, RankingState } from '@yapped/shared';
import { readTaste, spokenRank } from '../src/game/blind-ranking.js';
import { assemble } from '../src/game/deck-writer.js';
import { check, decksDir, summarise } from '../src/game/decks.js';
import { createGame, type Set } from '../src/game/game.js';
import { exactGuess } from '../src/game/secret-duel.js';
import { numbersIn, spokenValue } from '../src/game/spoken.js';

// The games read the clock, so the tests own it: time only moves when a test says so.
const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;

/** A game on a silent set, with the opening line said and the first item or round under way. */
function play<S>(deck: Deck) {
  const said: string[] = [];
  const read: string[] = [];
  const cues: { text: string; respond: boolean }[] = [];
  const lines = ['Ready to lose?'];
  const set: Set = {
    announce: (text) => said.push(text),
    read: (text) => (read.push(text), 0),
    sound: () => undefined,
    cue: (text, respond) => cues.push({ text, respond: !!respond }),
    publish: () => undefined,
    recentLines: () => lines,
    interject: (text) => cues.push({ text, respond: true }),
    creatorTalkingFor: () => 0,
    quietFor: () => 60_000,
    pace: () => 1,
    judgeBid: async () => null,
  };
  const game = createGame(deck, set, 'Gremlin');
  game.start();
  ahead += 3000;
  game.tick();
  const wait = (ms: number) => {
    ahead += ms;
    game.tick();
  };
  // A line the creator begins a moment after whatever was just read out.
  const creatorSays = (text: string) => {
    ahead += 50;
    game.onCreatorSaid(text, Date.now());
  };
  const move = (name: string, args: Record<string, unknown> = {}) => game.onCohostMove(name, args) as { ok: boolean; result?: string; reason?: string };
  return { game, state: () => game.state() as S, log: () => game.logEntry() as Record<string, any>, said, read, cues, lines, wait, creatorSays, move };
}

const things = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `item-${i}`, name: `Item ${String.fromCharCode(65 + i)}` }));

// ---------- The draft ----------

const draft = (extra: Partial<AuctionDeck> = {}): AuctionDeck => ({ id: 'test-draft', title: 'Test draft', format: 'blind-auction', goal: 'the best test lineup', budget: 20, slots: 2, style: 'draft', items: things(6), ...extra });

test('in a draft, a full board is done and the other player gets what is left for nothing', () => {
  const { game, state, wait } = play<AuctionState>(draft());
  // The creator buys the first two items and fills their board.
  for (let i = 0; i < 2; i++) {
    game.onAction({ kind: 'bid', amount: 1 });
    game.onAction({ kind: 'sold' });
    wait(20_000); // the cohost's line about a sale to them is held for them to speak first...
    wait(20_000); // ...and then the reader goes on
  }
  // (What is left is handed out one thing at a time, by name, and then the reader closes the game.)
  for (let i = 0; i < 6 && state().phase !== 'finished'; i++) wait(20_000);
  assert.equal(state().players.creator.lineup.length, 2);
  assert.equal(state().phase, 'finished', 'with one board full there is nothing left to bid on');
  assert.equal(state().players.cohost.lineup.length, 2, 'the cohost is handed enough to fill its board, and no more');
  assert.ok(state().players.cohost.lineup.every((slot) => slot.price === 0));
});

test('in a draft, a full board cannot bid', () => {
  const { game, state, move } = play<AuctionState>(draft({ slots: 1, items: things(4) }));
  assert.equal(move('place_bid', { amount: 2 }).ok, true);
  game.onAction({ kind: 'sold' });
  assert.equal(state().players.cohost.lineup.length, 1);
  assert.equal(state().phase, 'sold');
});

test('in a draft, a broke player takes what the other decides to keep or dump on them', () => {
  const { game, state, wait, creatorSays, cues } = play<AuctionState>(draft({ slots: 3, items: things(6) }));
  // The cohost spends everything on the first item.
  game.onCohostMove('place_bid', { amount: 20 });
  wait(2600); // a bid nobody can answer is said first, and sold a beat later
  assert.equal(state().players.cohost.budget, 0);
  wait(20_000);
  assert.equal(state().phase, 'choosing');
  assert.equal(state().chooser, 'creator');
  assert.match(cues.at(-1)!.text, /THEY decide/);
  creatorSays('Nah, you can have it.');
  assert.equal(state().players.cohost.lineup.length, 2, 'dumped on the cohost');
  wait(20_000);
  assert.equal(state().phase, 'choosing');
  creatorSays("I'm keeping that one.");
  assert.equal(state().players.creator.lineup.length, 1);
  assert.equal(state().players.creator.budget, 20, 'kept for nothing');
});

test('when the creator is broke, the cohost decides with keep_it and give_it', () => {
  const { game, state, wait, move } = play<AuctionState>(draft({ slots: 3, items: things(6) }));
  game.onAction({ kind: 'bid', amount: 20 });
  wait(4100); // a bid the cohost cannot beat: it says so first, and the thing goes a beat later
  assert.equal(state().players.creator.budget, 0);
  wait(20_000);
  assert.equal(state().chooser, 'cohost');
  assert.equal(move('creator_chose', { choice: 'keep' }).ok, true);
  assert.equal(state().phase, 'choosing', 'the creator cannot decide for the cohost');
  assert.equal(move('give_it').ok, true);
  assert.equal(state().players.creator.lineup.length, 2);
  wait(20_000);
  assert.equal(move('keep_it').ok, true);
  assert.equal(state().players.cohost.lineup.length, 1);
});

test('a secret category is kept from the studio and the cohost until the reveal, and is in the recording throughout', () => {
  const { game, state, log, wait, read, cues } = play<AuctionState>(draft({ secret: true, goal: 'role models' }));
  assert.equal(state().secret, true);
  assert.equal(state().goal, '');
  assert.doesNotMatch(state().title, /role models/i);
  assert.doesNotMatch(game.rules, /role models/i);
  assert.match(game.rules, /CATEGORY IS A SECRET/);
  assert.equal(log().category, 'role models', 'the viewer is shown it from the start');
  assert.ok(cues.every((cue) => !/role models/i.test(cue.text)));
  for (let i = 0; i < 12 && state().phase !== 'finished'; i++) {
    if (state().phase === 'bidding') game.onAction({ kind: 'bid', amount: 1 });
    wait(20_000);
  }
  // (The studio, and the cohost, have the category from the reader's line on: the cohost is asked for one
  // reaction as the line starts, and its voice waits behind the reader's. The read-back follows.)
  assert.equal(state().phase, 'finished');
  assert.equal(state().goal, 'role models');
  assert.equal(read.at(-1), 'The category was: role models.');
  assert.ok(game.lines.includes(read.at(-1)!), 'the reveal is recorded beforehand like every other line');
  assert.match(cues.at(-1)!.text, /^The category is out: role models\. /);
  assert.equal(cues.at(-1)!.respond, true);
  assert.equal(cues.filter((cue) => /role models/.test(cue.text)).length, 1, 'nothing told it before the reveal');
  assert.doesNotMatch(cues.at(-1)!.text, /defend them anyway with a straight face|go for their worst pick|want their vote|Compare your actual guess/);
  // Every line of the end, the read-back and the last ask, is one the reader has recorded.
  for (let i = 0; i < 20 && read.filter((line) => /^(?:.+, )?(?:Y|y)ou got |^Then |^And finally, /.test(line)).length < 2; i++) wait(20_000);
  for (let i = 0; i < 20 && !/^Both lineups have been read\./.test(cues.at(-1)!.text); i++) wait(20_000);
  for (const line of read) assert.ok(game.lines.includes(line), `"${line}" was not prepared`);
  assert.match(cues.at(-1)!.text, /^Both lineups have been read\. Call it close or claim it, one line; if they claim it too, one more line each, then leave it\.$/);
});

test('the old lineup style is unchanged: slots are only a guide', () => {
  const { game, state, wait } = play<AuctionState>(draft({ style: undefined, slots: 1, items: things(4) }));
  for (let i = 0; i < 3; i++) {
    game.onAction({ kind: 'bid', amount: 1 });
    game.onAction({ kind: 'sold' });
    wait(20_000); // (held for them to speak first, then the reader goes on)
    wait(20_000);
  }
  assert.equal(state().players.creator.lineup.length, 3);
});

// ---------- Guessing Scale Battle ----------

const foods: DuelDeck = {
  id: 'test-scale',
  title: 'Scale test',
  format: 'scale-battle',
  noun: 'food',
  rounds: 2,
  items: [
    { id: 'pho', name: 'Pho' },
    { id: 'sushi', name: 'Sushi' },
    { id: 'hot-dog', name: 'A hot dog', aliases: ['Hot dog', 'Hotdog'] },
    { id: 'pizza', name: 'Pizza' },
  ],
};
/** A food in the deck that is neither player's secret this round. */
const neither = (secrets: { creator: string; cohost: string }) => foods.items.find((item) => item.name !== secrets.creator && item.name !== secrets.cohost)!.name;

test('in the scale battle each player is shown their own secret and never the other one', () => {
  const { state, log, cues } = play<DuelState>(foods);
  const { creator, cohost } = log().secrets as { creator: string; cohost: string };
  assert.equal(state().phase, 'guessing');
  assert.equal(state().secrets.creator?.name, creator, 'the creator has to answer for their own');
  assert.equal(state().secrets.cohost, null);
  const dealt = cues.at(-1)!.text;
  assert.ok(dealt.includes(`YOUR secret food this round is: ${cohost}`));
  assert.ok(!dealt.includes(creator), 'the cohost is never told the creator\'s secret');
});

test('the creator naming the cohost\'s secret wins the round, and the cohost is told', () => {
  const { state, log, creatorSays, cues, wait } = play<DuelState>(foods);
  const { cohost } = log().secrets;
  creatorSays(`Okay. ${cohost.replace(/^A /, '')}?`);
  assert.equal(state().phase, 'solved');
  assert.equal(state().score.creator, 1);
  assert.equal(state().secrets.cohost?.name, cohost, 'both secrets are out once the round is over');
  wait(3000);
  assert.match(cues.at(-1)!.text, /They said your secret/);
});

test('a duel it plainly lost ends on one line that says so, with no excuse and no biased verdict', () => {
  // (Until 2026-11-25 the last round lost was handed an excuse and then a biased verdict on the whole
  // game. The creator's decision: when it is over and it plainly lost, it says so in one line and means it.)
  const { state, log, creatorSays, cues, wait } = play<DuelState>(foods);
  creatorSays(`Okay. ${log().secrets.cohost.replace(/^A /, '')}?`);
  wait(3000);
  // Behind with a round still to play, it is sore and has its excuse.
  assert.match(cues.at(-1)!.text, /^They said your secret\. .*Your excuse this time/);
  wait(5000);
  assert.equal(state().round, 2);
  creatorSays(`Okay. ${log().secrets.cohost.replace(/^A /, '')}?`);
  assert.equal(state().phase, 'finished');
  wait(3000);
  const last = cues.at(-1)!.text;
  assert.match(last, /You have won 0, they have won 2\. It is over and you plainly lost: after giving them the hundred, say so in one line, eight words or fewer, and mean it\. No excuse in it, no summary, no sign-off\./);
  assert.doesNotMatch(last, /Your excuse|biased verdict|ONE sore line|eating you/);
  // Nor the blow-up the losing has built up: "you are furious" after "mean it" asked for both. (Review of 2026-11-25.)
  assert.doesNotMatch(last, /furious|getting to you|losing it/);
});

test('rating what the creator named is recorded, and reporting the secret itself ends the round', () => {
  const a = play<DuelState>(foods);
  const wrong = neither(a.log().secrets);
  assert.match(a.move('rate_theirs', { thing: wrong, score: 35 }).result!, /got 35/);
  assert.deepEqual(a.state().tries.creator, [{ text: wrong, score: 35 }]);
  const b = play<DuelState>(foods);
  assert.match(b.move('rate_theirs', { thing: b.log().secrets.cohost, score: 100 }).result!, /That is your secret/);
  assert.equal(b.state().score.creator, 1);
});

test('the cohost\'s try takes the number the creator gives it, and the right one wins when they answer', () => {
  const { state, log, creatorSays, move, cues } = play<DuelState>(foods);
  const secrets = log().secrets as { creator: string; cohost: string };
  const wrong = neither(secrets);
  assert.equal(move('i_named', { thing: wrong }).ok, true);
  creatorSays('Uh, that is like a forty. Forty-five.');
  assert.deepEqual(state().tries.cohost, [{ text: wrong, score: 45 }]);
  assert.match(move('i_named', { thing: wrong }).result!, /already tried/);
  assert.equal(move('i_named', { thing: secrets.cohost }).ok, false, 'it may not name its own secret');
  assert.equal(move('i_named', { thing: secrets.creator }).ok, true);
  assert.equal(state().phase, 'guessing', 'the moment belongs to the creator: nothing happens until they answer');
  creatorSays('Oh come on. A hundred.');
  assert.equal(state().score.cohost, 1);
  assert.match(cues.at(-1)!.text, /You got it/);
});

test('a try the creator never answers is asked about once, and a right one is settled by the producer', () => {
  const { state, log, move, wait, cues } = play<DuelState>(foods);
  const secrets = log().secrets as { creator: string; cohost: string };
  move('i_named', { thing: neither(secrets) });
  wait(8000);
  assert.match(cues.at(-1)!.text, /have not rated/);
  move('i_named', { thing: secrets.creator });
  wait(8000);
  wait(8000);
  assert.equal(state().score.cohost, 1);
});

// From the two games of 2026-11-19 in which it named two things a turn, one of them made up.
const snacks: DuelDeck = { ...foods, id: 'test-snacks', noun: 'snack', rounds: 1, items: ['Funyuns', 'Nachos', 'Beef jerky', 'Slim Jim', 'Pretzels', 'Doritos', 'Pop-Tarts'].map((name) => ({ id: name.toLowerCase(), name })) };

test('rating what they named hands the cohost the one thing it names, already recorded', () => {
  const { state, log, creatorSays, move } = play<DuelState>(snacks);
  const secrets = log().secrets as { creator: string; cohost: string };
  creatorSays('Is it a chip?');
  const rated = move('rate_theirs', { thing: 'a chip', score: 70 }) as { ok: boolean; result?: string; mustSay?: string[] };
  const named = state().tries.cohost.at(-1)!.text;
  assert.match(rated.result!, /a chip got 70/);
  assert.ok(rated.result!.includes(`"${named}"`), 'the name comes back with the move, so there is only one to say');
  assert.ok(rated.result!.includes('"seventy"'), 'and its number comes first');
  assert.ok(rated.mustSay!.length > 0 && rated.mustSay!.every((word) => named.toLowerCase().includes(word)));
  assert.ok(named !== secrets.cohost, 'it is never handed its own secret');
  assert.equal(state().tries.cohost.length, 1);
  // Their number is for that one.
  creatorSays('Uh, thirty.');
  assert.deepEqual(state().tries.cohost, [{ text: named, score: 30 }]);
});

test('a turn each: given a number and no name, the cohost does not name again', () => {
  const { state, creatorSays, move, wait } = play<DuelState>(snacks);
  creatorSays('Is it a chip?');
  move('rate_theirs', { thing: 'a chip', score: 70 });
  creatorSays('Thirty.');
  assert.match(move('my_next_guess').result!, /THEIR go to name one/);
  assert.equal(state().tries.cohost.length, 1);
  // While its own name is unrated, rating theirs hands it nothing new.
  const b = play<DuelState>(snacks);
  b.creatorSays('Is it a chip?');
  b.move('rate_theirs', { thing: 'a chip', score: 70 });
  b.creatorSays('How about Takis?');
  assert.match(b.move('rate_theirs', { thing: 'Takis', score: 60 }).result!, /name nothing new/);
  assert.equal(b.state().tries.cohost.length, 1);
  assert.equal(b.state().tries.creator.length, 2);
  // When nobody does anything for a long while, the producer gives it a go out of turn.
  wait(1);
});

test('the creator may try the very thing the cohost tried on them', () => {
  const { state, creatorSays, move } = play<DuelState>(snacks);
  creatorSays('Chips?');
  move('rate_theirs', { thing: 'chips', score: 50 });
  const named = state().tries.cohost[0]!.text;
  creatorSays(`Ten. Uh, ${named}.`);
  assert.match(move('rate_theirs', { thing: named, score: 20 }).result!, /got 20/);
  // Reported with nobody having said it, it is still the cohost's own.
  const b = play<DuelState>(snacks);
  b.creatorSays('Chips?');
  b.move('rate_theirs', { thing: 'chips', score: 50 });
  const own = b.state().tries.cohost[0]!.text;
  b.creatorSays('Ten.');
  assert.match(b.move('rate_theirs', { thing: own, score: 10 }).result!, /one YOU named/);
});

test('a number given to a thing by name is for that thing', () => {
  const { state, creatorSays, move } = play<DuelState>(snacks);
  creatorSays('Chips?');
  move('rate_theirs', { thing: 'chips', score: 50 });
  const first = state().tries.cohost[0]!.text;
  creatorSays('Sixty. Candy?');
  move('rate_theirs', { thing: 'candy', score: 5 });
  const second = state().tries.cohost[1]!.text;
  creatorSays(`Sixty, wait. ${second} is like a zero, not a sixty. ${first} was forty.`);
  assert.deepEqual(state().tries.cohost, [{ text: first, score: 40 }, { text: second, score: 0 }]);
});

// ---------- Guess the Number ----------

const ages: DuelDeck = { id: 'test-number', title: 'Guess the age', format: 'guess-number', noun: 'age', rounds: 1, questions: ['What is your bedtime at this age?'], items: [{ id: 'a', name: '12', value: 12 }, { id: 'b', name: '125', value: 125 }] };

test('an exact guess is told apart from a question about a range', () => {
  assert.equal(exactGuess('Are you forty-two?'), 42);
  assert.equal(exactGuess('Okay. Is it 150k?'), 150_000);
  assert.equal(exactGuess("I'm going with a hundred and twenty-five."), 125);
  assert.equal(exactGuess('Twelve?'), 12);
  assert.equal(exactGuess('Are you over fifty?'), null);
  assert.equal(exactGuess('Are you between 40 and 50?'), null);
  assert.equal(exactGuess('Are you older than twelve?'), null);
  assert.equal(exactGuess('Twelve.'), null, 'a bare number that is not asked is an answer, not a guess');
  assert.equal(exactGuess('What car would you drive?'), null);
});

test('amounts of any size are read the way they are said', () => {
  assert.equal(spokenValue('$42k'), 42_000);
  assert.equal(spokenValue('forty-two thousand dollars'), 42_000);
  assert.equal(spokenValue('150,000'), 150_000);
  assert.equal(spokenValue('2 million'), 2_000_000);
  assert.equal(spokenValue('a hundred and fifty grand'), 150_000);
  assert.equal(spokenValue('125 years old'), 125);
  assert.equal(spokenValue('a nice car'), null);
  assert.deepEqual(numbersIn('Uh, thirty. No, forty-five.'), [30, 45]);
});

test('in Guess the Number a range question does not win, and the exact number does', () => {
  const { state, log, creatorSays } = play<DuelState>(ages);
  const mine = Number(log().secrets.cohost);
  creatorSays(`Are you over ${mine}?`);
  creatorSays(`Are you under ${mine + 1}?`);
  assert.equal(state().phase, 'guessing');
  creatorSays(`Are you ${mine}?`);
  assert.equal(state().phase, 'finished');
  assert.equal(state().score.creator, 1);
});

test('the cohost reports the creator\'s exact guesses, and makes its own', () => {
  const { state, log, move, creatorSays, game } = play<DuelState>(ages);
  const secrets = { creator: Number(log().secrets.creator), cohost: Number(log().secrets.cohost) };
  assert.match(game.rules, /bedtime/, 'the deck\'s questions reach the cohost');
  assert.match(move('creator_guessed', { number: 77 }).result!, /not your number/);
  assert.deepEqual(state().tries.creator, [{ text: '77', score: null }]);
  assert.equal(move('guess_their_number', { number: secrets.cohost }).ok, false, 'it may not guess its own number');
  assert.equal(move('guess_their_number', { number: 50 }).ok, true);
  creatorSays('No.');
  assert.equal(state().phase, 'guessing');
  assert.equal(move('guess_their_number', { number: secrets.creator }).ok, true);
  creatorSays('Yeah. Yeah, I am.');
  assert.equal(state().score.cohost, 1);
});

test('a theory about their secret is said as the hunch it is', () => {
  // (Both duels said "wrong and certain" until 2026-11-25: the creator's decision is that an opinion is
  // said the way the hosts say one. The guess itself is a move, and stays sure.)
  for (const deck of [foods, ages]) {
    const { game } = play<DuelState>(deck);
    assert.doesNotMatch(game.rules, /wrong and certain/);
    assert.match(game.rules, /as a hunch/);
  }
});

// ---------- Blind ranking ----------

const ranking: RankingDeck = { id: 'test-rank', title: 'Blind ranking: tests', format: 'blind-ranking', topic: 'tests, best to worst', slots: 3, items: things(5) };

test('a spoken rank is read, and talk with a number in it is not', () => {
  assert.equal(spokenRank('Number three.', 5), 3);
  assert.equal(spokenRank("I'm putting him at two.", 5), 2);
  assert.equal(spokenRank('That goes at like four.', 5), 4);
  assert.equal(spokenRank('Easy. One.', 5), 1);
  assert.equal(spokenRank('Dead last.', 5), 5);
  assert.equal(spokenRank("That's my number one.", 5), 1);
  assert.equal(spokenRank('Second. No, third.', 5), 3);
  assert.equal(spokenRank('Should I put him at one?', 5), null);
  assert.equal(spokenRank("I'm not putting that at two.", 5), null);
  assert.equal(spokenRank("It's one of the best ones on here.", 5), null);
  assert.equal(spokenRank('That one is trash.', 5), null);
  assert.equal(spokenRank('Number nine.', 5), null, 'there is no rank nine on a board of five');
});

test('each item is locked in by both players before the next is read, and nothing moves', () => {
  const { game, state, creatorSays, move, wait, read, said, cues } = play<RankingState>(ranking);
  assert.equal(state().phase, 'placing');
  assert.equal(state().itemNumber, 1);
  const first = state().current!.name;
  creatorSays('Number two.');
  assert.equal(state().boards.creator[1]?.name, first);
  assert.equal(state().phase, 'placing', 'the cohost has not placed yet');
  assert.match(cues.at(-1)!.text, /They locked/);
  assert.equal(move('place_item', { rank: 1 }).ok, true);
  assert.equal(state().phase, 'placed');
  wait(20_000);
  assert.equal(state().itemNumber, 2);
  // The second item: the cohost commits first, and a taken rank is refused for both.
  assert.equal(move('place_item', { rank: 1 }).ok, false);
  assert.equal(move('place_item', { rank: 3 }).ok, true);
  assert.equal(move('place_item', { rank: 2 }).ok, false, 'once placed, it cannot be placed again');
  creatorSays('Number two.');
  assert.match(said.at(-1)!, /Rank 2 already has/);
  assert.equal(move('creator_placed', { rank: 1 }).ok, true);
  assert.equal(state().boards.creator[0]?.name, state().current!.name);
  wait(20_000);
  game.onAction({ kind: 'place', rank: 3 });
  move('place_item', { rank: 2 });
  wait(20_000);
  assert.equal(state().phase, 'finished');
  assert.ok(state().boards.creator.every(Boolean) && state().boards.cohost.every(Boolean));
  assert.equal(read.length, 4); // three items and the closing question
  assert.equal(read.at(-1), "That's all of them. Whose list is right?");
  for (const line of read) assert.ok(game.lines.includes(line));
});

test('being called a robot is teasing, not an insult: it builds no anger', () => {
  // (Until 2026-11-25 "you're a robot" counted as an insult in every game. The creator's decision: being
  // teased about being an AI is teased back or laughed off.)
  const told = (line: string) => {
    const { creatorSays, move } = play<RankingState>(ranking);
    for (let i = 0; i < 4; i++) creatorSays(line);
    creatorSays('Number two.');
    return move('place_item', { rank: 1 }).result!;
  };
  assert.match(told("You're an idiot."), /It is getting to you/);
  assert.doesNotMatch(told("You're a robot."), /It is getting to you/);
  assert.doesNotMatch(told("You're a bot."), /It is getting to you/);
});

test('a misheard rank can be taken back off the creator\'s board', () => {
  const { game, state, creatorSays } = play<RankingState>(ranking);
  creatorSays('Number one.');
  game.onAction({ kind: 'undo' });
  assert.deepEqual(state().boards.creator, [null, null, null]);
  assert.equal(state().placed.creator, null);
  game.onAction({ kind: 'place', rank: 3 });
  assert.equal(state().placed.creator, 3);
});

// ---------- Decks ----------

test('every deck in the repo is valid', () => {
  for (const file of fs.readdirSync(decksDir).filter((f) => f.endsWith('.json'))) {
    const deck = JSON.parse(fs.readFileSync(path.join(decksDir, file), 'utf8')) as Deck;
    assert.equal(check(deck, file).id, file.slice(0, -5));
  }
});

test('a secret deck gives nothing away in the list the studio sees', () => {
  const summary = summarise(draft({ id: 'mystery-ab12', secret: true, goal: 'role models', title: 'Mystery $20 draft' }));
  assert.doesNotMatch(JSON.stringify(summary), /role models/);
  assert.ok(!('items' in summary));
});

test('the writer\'s reply becomes a deck with the fixed settings for its format', () => {
  const reply = (body: object) => `Here you go:\n${JSON.stringify(body)}`;
  const ten = Array.from({ length: 10 }, (_, i) => ({ name: `Thing ${i}`, blurb: 'A thing.', aliases: i === 0 ? ['The first thing'] : [] }));
  const mystery = assemble({ format: 'blind-auction', secret: true }, reply({ goal: 'role models', items: ten }), 'mystery-ab12') as AuctionDeck;
  assert.deepEqual([mystery.budget, mystery.slots, mystery.itemsPerGame, mystery.style, mystery.secret], [20, 4, 8, 'draft', true]);
  assert.equal(mystery.items[0]!.id, 'thing-0');
  assert.deepEqual(mystery.items[0]!.aliases, ['The first thing']);
  const numbers = assemble({ format: 'guess-number', theme: 'age' }, reply({ noun: 'age', questions: ['Bedtime?'], items: [4, 12, 42, 125].map((n) => ({ name: String(n), value: n })) }), 'number-age-ab12') as DuelDeck;
  assert.deepEqual(numbers.items.map((item) => item.value), [4, 12, 42, 125]);
  const rank = assemble({ format: 'blind-ranking', theme: 'cereal' }, reply({ topic: 'cereals, best to worst', items: ten }), 'rank-cereal-ab12') as RankingDeck;
  assert.equal(rank.title, 'Blind ranking: Cereals');
  assert.throws(() => assemble({ format: 'who-am-i', theme: 'x' }, reply({ noun: 'x', items: ten.slice(0, 2) }), 'who-x-ab12'), /too few/);
  assert.throws(() => assemble({ format: 'who-am-i', theme: 'x' }, 'Sorry, I cannot.', 'who-x-ab12'), /wrong shape/);
});

test('a rank said first, with the reasons after it in one breath, is the rank', () => {
  // Said in a real game; the "don't" in the reasons made the sentence a refusal and the rank was asked for again.
  assert.equal(spokenRank("Three I'm pretty sure you can turn it off I don't know what you're talking about", 5), 3);
  assert.equal(spokenRank('Two because it is useless and you know it', 5), 2);
  assert.equal(spokenRank('Okay four, it is not that good', 5), 4);
  // A number that opens talk is not a rank.
  for (const line of ['One I would never pick', "Three I don't think so", 'One thing about that is wrong', 'Two of those are trash', "Three times I told you I don't care", 'Five guys is not even on the list']) assert.equal(spokenRank(line, 5), null, line);
});

test('the cohost\'s own order is read from a numbered list, and only a whole one counts', () => {
  const names = ['Time travel', 'Glowing in the dark', 'Shape-shifting'];
  assert.deepEqual(readTaste('1. Shape-shifting\n2) Time travel\n3. glowing in the dark (pointless)', names), ['Shape-shifting', 'Time travel', 'Glowing in the dark']);
  assert.equal(readTaste('1. Shape-shifting\n2. Time travel', names), null);
  assert.equal(readTaste(null, names), null);
});
