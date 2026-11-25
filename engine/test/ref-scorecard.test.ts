import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readGame } from '../scripts/game-log.js';
import { cacheFileFor, judgeGame, readLabels, type Ask } from '../scripts/line-judge.js';
import { answerGaps, modeOf, movement, namedEarly, recitedLines, score, SESSION, sessionRows, targetOf, THEIRS, verdictOf } from '../scripts/scorecard-rows.js';
import {
  advertWords,
  asksHisGuess,
  asksWhatTheDraftIs,
  butOrThough,
  categorySentences,
  collectsOnAGuess,
  guessesWhatIsComing,
  hedges,
  isBareMove,
  opensOnI,
  rushesHim,
  saidAsAGuess,
  saidSure,
  saysASum,
  sentencesIn,
  sharedRun,
  startsOnQuestion,
  weighsOutLoud,
} from '../scripts/talk-measures.js';

/** The scorecard reads logs off disk, so the games here are written to one: small made-up sessions with every time chosen. */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorecard-'));
/** The name the engine gives every log made here (it names a log after the moment it began), and that moment: the studio stamps a reply's first sound by the wall clock. */
const NAME = '2026-11-25T10-00-00-000Z';
const BEGAN = Date.parse('2026-11-25T10:00:00.000Z');
/** One game a folder, so each can carry the engine's name. */
function log(events: Record<string, unknown>[], name = NAME): string {
  const file = path.join(fs.mkdtempSync(path.join(dir, 'game-')), `${name}.jsonl`);
  fs.writeFileSync(file, events.map((event) => JSON.stringify(event)).join('\n') + '\n');
  return file;
}
let replies = 0;
/** A line of the cohost's: sent at `at`, first heard a tenth of a second later by the studio's clock. */
const says = (at: number, text: string) => {
  const reply = ++replies;
  return [
    { t: at, type: 'cohost-start', reply, latencyMs: null },
    { t: at, from: 'creator', type: 'played', reply, atEpochMs: BEGAN + Math.round((at + 0.1) * 1000) },
    { t: at + 0.5, type: 'cohost-said', text },
  ];
};
/** A line of his, from his first sound to his last. The ears write it down 0.8 s after he stops: half a second of quiet, then 0.3 s of reading. */
const hears = (from: number, to: number, text: string) => [
  { t: Math.round((to + 0.8) * 10) / 10, type: 'ears-heard', text, timing: { ms: 300, audio: Math.round((to - from + 0.6) * 1000), quiet: 500, behind: 300 } },
];
const reads = (t: number, text: string, ms = 1500) => ({ t, type: 'reader', text, ms });
const board = (t: number, phase: string, itemNumber: number, item: string | undefined, extra: Record<string, unknown> = {}) => ({
  t,
  type: 'game',
  format: 'blind-auction',
  title: 'Build your bunker',
  phase,
  itemNumber,
  ...(item ? { item } : {}),
  secret: false,
  highBid: null,
  lastResult: null,
  ...extra,
});

const OPENING_CUE = 'PRODUCER: Open with one short line about how they bid like it is somebody else\'s money, in words of your own.';

/** A build-off of three things: one it wins and crows over, one it gives him, one nobody bids on, which the reader then hands to him by name. */
function buildOff(): string {
  replies = 0;
  return log([
    { t: 0, type: 'model', model: 'chain-test' },
    board(0, 'intro', 0, undefined),
    { t: 0.2, type: 'sent', kind: 'asked', text: OPENING_CUE },
    ...says(1, "You bid like it is somebody else's money."),
    reads(10, 'First up: A generator.'),
    board(10, 'bidding', 1, 'A generator'),
    ...hears(12, 12.5, 'Two dollars.'),
    board(13.3, 'bidding', 1, 'A generator', { highBid: { by: 'creator', amount: 2 } }),
    ...says(14.3, 'Three.'),
    board(14.5, 'bidding', 1, 'A generator', { highBid: { by: 'cohost', amount: 3 } }),
    // (The board sells at his first pause, before the ears have written the line down at 17.2: by the
    // order of written lines he would be the first voice after his own give-up.)
    ...hears(16, 16.4, 'You can have it.'),
    board(16.9, 'sold', 1, 'A generator', { lastResult: { item: 'A generator', winner: 'cohost', price: 3 } }),
    ...says(18, "That's a steal."),
    ...hears(20, 21, 'Why do you even want a generator?'),
    ...says(22.5, 'I think it keeps the lights on.'),
    reads(30, 'Next: A doctor.'),
    board(30, 'bidding', 2, 'A doctor', { lastResult: { item: 'A generator', winner: 'cohost', price: 3 } }),
    ...says(31, "I'll go one dollar, he looks tired."),
    board(31.6, 'bidding', 2, 'A doctor', { highBid: { by: 'cohost', amount: 1 } }),
    ...hears(33, 33.4, 'Two.'),
    board(34.2, 'bidding', 2, 'A doctor', { highBid: { by: 'creator', amount: 2 } }),
    ...says(35.2, 'Take it.'),
    board(35.6, 'sold', 2, 'A doctor', { lastResult: { item: 'A doctor', winner: 'creator', price: 2 } }),
    ...hears(36, 37, "Let's go, I needed him."),
    ...says(38.5, 'You spent two dollars on a guy with no kit.'),
    reads(50, 'Next: Wi-Fi.'),
    board(50, 'bidding', 3, 'Wi-Fi', { lastResult: { item: 'A doctor', winner: 'creator', price: 2 } }),
    board(60, 'sold', 3, 'Wi-Fi'),
    board(70, 'finished', 3, undefined, {
      lineups: { creator: [{ item: 'A doctor', price: 2 }, { item: 'Wi-Fi', price: 0 }], cohost: [{ item: 'A generator', price: 3 }] },
    }),
    reads(70, 'Wi-Fi goes to Joel.'),
    reads(72, "That's the auction."),
    ...says(74, 'I think I won, Joel.'),
    { t: 80, type: 'usage', sessionSec: 80, spokeSec: 10, cost: { usd: 0.02 } },
  ]);
}

test('a bare bid or give-up is told from talk the way the studies told them', () => {
  for (const line of ['Six.', "I'll go five bucks.", 'Take it.', 'Fine, take it.', 'Take it. It is all yours.', 'You got it.', 'Three? Four.', 'Okay, $4.']) assert.ok(isBareMove(line), line);
  for (const line of ["Five. Food's food.", "Take it for five. I don't need it.", 'Take it, I am saving.', 'One dollar. Whatever.', 'Ten years of food.']) assert.ok(!isBareMove(line), line);
});

test('the shape of a line: its sentences, its first word, a hedge, an advert word, a but', () => {
  assert.equal(sentencesIn('Okay, that is fair. But I need it.'), 2);
  assert.equal(sentencesIn('He is a man with no powers'), 1);
  for (const line of ["I'm cooked.", 'I think I won.', 'My dog would eat that.']) assert.ok(opensOnI(line), line);
  assert.ok(!opensOnI('You are cooked.'));
  assert.ok(hedges('I think that is the best one.') && hedges("I don't know, I just like it.") && !hedges('That is the best one.'));
  assert.ok(advertWords('It is absolutely massive.') && !advertWords('It is big.'));
  assert.ok(butOrThough('Fair, but I still win.') && !butOrThough('A button is useless.'));
  assert.ok(startsOnQuestion('Am I a human?') && !startsOnQuestion('Interesting. Am I a human?'));
});

test('a sum said in passing is read by the words around the number', () => {
  for (const line of ["I've got seven left.", 'You already spent nine on rice.', 'I would have paid $9 for that.', 'Eight bucks of nothing.']) assert.ok(saysASum(line), line);
  for (const line of ['Ten years of food.', 'Two of them are useless.', 'He lasts for ten years.', 'One more thing.']) assert.ok(!saysASum(line), line);
});

test('a line that came out of its cue shares four words with it, unless they are small words, the name of the thing, or his own', () => {
  const cue = 'PRODUCER: A ten-year food supply is on the table. They said: "that thing is a total waste of my money". Say one line about how they bid like it is somebody else\'s money.';
  assert.equal(sharedRun("You bid like it's somebody else's money.", cue), 'bid like it is');
  assert.equal(sharedRun('That is not on the list.', 'PRODUCER: say that this is not on the menu for it.'), null);
  assert.equal(sharedRun('A ten-year food supply? Mine.', cue, ['A ten-year food supply']), null);
  assert.ok(sharedRun('A ten-year food supply? Mine.', cue));
  assert.equal(sharedRun('A total waste of my money? You wish.', cue, ['That thing is a total waste of my money.']), null);
});

test('a log is read with two clocks: where a line falls in the order of things, and its first and last sound', () => {
  const game = readGame(buildOff());
  const his = game.lines.find((line) => line.text === 'Why do you even want a generator?')!;
  assert.equal(his.t, 21.8);
  assert.ok(Math.abs(his.from - 20) < 0.01 && Math.abs(his.to! - 21) < 0.01, `${his.from} to ${his.to}`);
  const its = game.lines.find((line) => line.text === 'I think it keeps the lights on.')!;
  assert.equal(its.t, 22.5);
  assert.ok(Math.abs(its.from - 22.6) < 0.01, String(its.from));
  assert.ok(game.timed);
  assert.equal(game.cues.length, 1);
  assert.equal(modeOf(game), 'auction');
});

test('a sentence the producer took for the room is not a line of his, and a renamed log falls back on its own clock', () => {
  replies = 0;
  const file = log(
    [
      board(0, 'intro', 0, undefined),
      ...says(1, 'Hello.'),
      { t: 5, type: 'ears-heard', text: 'Thank you.', timing: { ms: 200, audio: 900, quiet: 500, behind: 200 } },
      { t: 5, type: 'trace', what: 'ears: took "Thank you." for the room, not the creator' },
      ...hears(7, 8, 'Hello to you.'),
    ],
    'renamed',
  );
  const game = readGame(file);
  assert.deepEqual(game.lines.filter((line) => line.who === 'creator').map((line) => line.text), ['Hello to you.']);
  assert.equal(game.lines.find((line) => line.who === 'cohost')!.from, 1);
});

test('a silent note is searched for in its lines once the log holds it, and his own sentences sent as text are not cues', () => {
  replies = 0;
  const game = readGame(
    log([
      board(0, 'intro', 0, undefined),
      { t: 1, type: 'sent', kind: 'asked', text: 'PRODUCER: Say hello in a few words of your own.' },
      ...says(2, 'Hello, you.'),
      { t: 5, type: 'sent', kind: 'note', text: 'You want the dog more than anything: big fire, and you are the one holding it.' },
      // (A chain voice is sent his sentence as text: it is not a cue, and saying his words back is not reciting.)
      { t: 8, type: 'sent', kind: 'asked', text: 'I would rather have bullets than a flamethrower' },
      ...says(9, 'Big fire, and you are the one holding it? No. Bullets rather than a flamethrower, he says.'),
    ]),
  );
  assert.deepEqual(recitedLines(game).map((one) => one.run), ['big fire and you']);
  assert.equal(score(game)['words of cue per asked line'], 10);
});

test('the build-off rows: what was bid, what was said after a sale and by whom first, what went unbid, what was handed out by name', () => {
  const game = readGame(buildOff());
  const rows = score(game, undefined, 'Joel');
  assert.deepEqual(Object.keys(rows), ['game', ...Object.keys(THEIRS.auction), '$ an hour']);
  const expected: Record<string, number | string> = {
    // (Five lines of his: under the six that mark a log as a real session.)
    game: 'chain-test (scripted)',
    'its lines that are a bare bid or give-up %': 25,
    'bids of 3 words or fewer %': 50,
    'bids said "I\'ll go" %': 50,
    'bids that carry more than the number %': 50,
    'give-ups that are "take it/him" %': 100,
    'its openers at $1 %': 100,
    'bids an item': 2,
    'items nobody bid on %': 33,
    'a bid answered in ms': 1200,
    'its lines after a sale': 2,
    'sales with nothing said after %': 0,
    'winner speaks first after a sale %': 100,
    'he speaks first after his wins %': 100,
    'leftovers read out by name %': 100,
    'one sentence %': 100,
    'opens on I %': 50,
    'a hedge, lines in 100': 33.3,
    'advert words, lines in 100': 0,
    'sums said in passing': 1,
    'lines with his name': 1,
    'words in its verdict': 5,
    'words in its last line': 5,
    'words of cue per asked line': 21,
    'lines that share four words with their cue': 1,
    'his last sound to its first sound, s': 1.7,
    '$ an hour': 0.9,
  };
  for (const [row, value] of Object.entries(expected)) assert.equal(rows[row], value, row);
  // The rows that wait on a judgement are blank without one.
  for (const row of ['a real question to him %', 'bluff talk %', 'agreeing, and no but %', 'crowing %', 'regret %', 'own life or taste %', 'contested items it weighs a bid on %', 'his questions answered on the point %']) assert.equal(rows[row], '', row);
  assert.deepEqual(recitedLines(game).map((one) => one.line.text), ["You bid like it is somebody else's money."]);
  assert.deepEqual(answerGaps(game).map((gap) => Math.round(gap * 10) / 10), [1.9, 1.7, 1.6, 1.9, 1.6]);
});

/** A stand-in for the small model: it marks a line by a word in it, and counts how often it was asked. */
function standIn(): { ask: Ask; calls: () => number } {
  let calls = 0;
  const ask: Ask = async (_system, user) => {
    calls += 1;
    const line = /THE LINE: "(.*)"$/m.exec(user)?.[1] ?? '';
    const asked = /The creator had just said: ".*\?"/.test(user);
    return JSON.stringify({
      question: false,
      bluff: line.includes('guy with no kit'),
      agree: false,
      crow: line.includes('steal'),
      regret: false,
      own: false,
      weighs: false,
      he_asked: asked,
      answered: asked,
      hunch: line.includes('camping') ? 'hedged' : line.includes('It is cars') ? 'sure' : 'no',
    });
  };
  return { ask, calls: () => calls };
}

test('with a judgement the blank rows fill, each line is asked once, and a second run asks nothing', async () => {
  const cacheDir = fs.mkdtempSync(path.join(dir, 'kept-'));
  const game = readGame(buildOff());
  const first = standIn();
  const done = await judgeGame(game, 'auction', first.ask, { cacheDir });
  // Six lines of talk; "Three." and "Take it." are bare moves and are not asked about.
  assert.equal(first.calls(), 6);
  assert.deepEqual([done.asked, done.kept, done.unanswered, done.skipped], [6, 0, 0, 0]);
  const rows = score(game, done.judged, 'Joel');
  assert.equal(rows['crowing %'], 16.7);
  assert.equal(rows['bluff talk %'], 16.7);
  assert.equal(rows['a real question to him %'], 0);
  assert.equal(rows['its real questions a minute'], 0);
  // His one question ("Why do you even want a generator?") belongs to the line that came after it, and to no other.
  assert.equal(rows['his questions answered on the point %'], 100);
  assert.equal([...done.judged.values()].filter((labels) => labels.answers !== 'none').length, 1);
  assert.ok(fs.existsSync(path.join(cacheDir, `${NAME}.judged.json`)));

  // The same game read again (another copy of the log, with the engine's name for it): every answer is in the file.
  const second = standIn();
  const replayed = readGame(buildOff());
  const again = await judgeGame(replayed, 'auction', second.ask, { cacheDir });
  assert.equal(second.calls(), 0);
  assert.deepEqual([again.asked, again.kept], [0, 6]);
  assert.equal(score(replayed, again.judged, 'Joel')['crowing %'], 16.7);
});

test('a line the model gives nothing usable for is asked twice, left out and not kept; a limit holds the spending', async () => {
  const cacheDir = fs.mkdtempSync(path.join(dir, 'kept-'));
  let calls = 0;
  const deaf: Ask = async () => ((calls += 1), 'I cannot say.');
  const done = await judgeGame(readGame(buildOff()), 'auction', deaf, { cacheDir, limit: 2 });
  assert.equal(calls, 4);
  assert.deepEqual([done.judged.size, done.unanswered, done.skipped], [0, 2, 4]);
  const next = standIn();
  await judgeGame(readGame(buildOff()), 'auction', next.ask, { cacheDir });
  assert.equal(next.calls(), 6);
});

test('the small model\'s reply is read whatever it wraps it in, and the question of an answer is two plain ones', () => {
  assert.deepEqual(readLabels('```json\n{"question": true, "he_asked": true, "answered": false}\n```'), { question: true, bluff: false, agree: false, crow: false, regret: false, own: false, weighs: false, answers: 'no', hunch: 'no' });
  assert.equal(readLabels('{"he_asked": false, "answered": true}')!.answers, 'none');
  assert.equal(readLabels('{"hunch": "hedged"}')!.hunch, 'hedged');
  assert.equal(readLabels('no idea'), null);
  assert.equal(readLabels(null), null);
});

test('the mystery draft rows: single bids, a word before the first bid, zero as an opener, the reveal and the read-back', async () => {
  replies = 0;
  const secret = { secret: true, title: 'Mystery $20 draft' };
  const file = log([
    { t: 0, type: 'model', model: 'chain-test' },
    board(0, 'intro', 0, undefined, secret),
    reads(10, 'First up is a tent.'),
    board(10, 'bidding', 1, 'A tent', secret),
    ...says(11, 'I think it is camping stuff. Zero.'),
    board(11.8, 'bidding', 1, 'A tent', { ...secret, highBid: { by: 'cohost', amount: 0 } }),
    ...hears(13, 13.5, 'You got it.'),
    board(14.3, 'sold', 1, 'A tent', { ...secret, lastResult: { item: 'A tent', winner: 'cohost', price: 0 } }),
    reads(20, 'Next up is a sports car.'),
    board(20, 'bidding', 2, 'A sports car', { ...secret, lastResult: { item: 'A tent', winner: 'cohost', price: 0 } }),
    ...hears(21, 21.4, 'Four.'),
    board(22.2, 'bidding', 2, 'A sports car', { ...secret, highBid: { by: 'creator', amount: 4 } }),
    ...says(23, 'It is cars. Five.'),
    board(23.6, 'bidding', 2, 'A sports car', { ...secret, highBid: { by: 'cohost', amount: 5 } }),
    ...hears(25, 25.5, 'Six.'),
    board(26.3, 'bidding', 2, 'A sports car', { ...secret, highBid: { by: 'creator', amount: 6 } }),
    ...says(27, 'You got it.'),
    board(27.4, 'sold', 2, 'A sports car', { ...secret, lastResult: { item: 'A sports car', winner: 'creator', price: 6 } }),
    board(40, 'finished', 2, undefined, { ...secret, lineups: { creator: [{ item: 'A sports car', price: 6 }], cohost: [{ item: 'A tent', price: 0 }] } }),
    reads(60, 'The category was: things for a road trip.', 3000),
    ...says(64, 'The car. Obviously.'),
    reads(66, 'Joel, you got a sports car.'),
    ...says(68, 'Fine.'),
    ...says(70, 'You win that.'),
  ]);
  const game = readGame(file);
  assert.equal(modeOf(game), 'mystery');
  const cacheDir = fs.mkdtempSync(path.join(dir, 'kept-'));
  const { judged } = await judgeGame(game, 'mystery', standIn().ask, { cacheDir });
  const rows = score(game, judged, 'Joel');
  assert.deepEqual(Object.keys(rows), ['game', ...Object.keys(THEIRS.mystery), '$ an hour']);
  const expected: Record<string, number | string> = {
    'give-ups that are "you got it" %': 100,
    'its openers at $0 %': 100,
    'items it speaks on before a bid %': 50,
    'bids an item': 3,
    'items sold on a single bid %': 50,
    'items nobody bid on %': 0,
    'highest price': 6,
    'hunch lines': 2,
    'hunches hedged or asked %': 50,
    'advert words, lines in 100': 20,
    'the category line to its first words, s': 1.1,
    'its lines after the last read-back line': 2,
    'words in its last line': 3,
  };
  for (const [row, value] of Object.entries(expected)) assert.equal(rows[row], value, row);
});

test('the Who Am I rows: counts and give-ups said, bare answers, the wait between cards, its moves and its wrong names', () => {
  replies = 0;
  const who = (t: number, phase: string, guesser: string | null, extra: Record<string, unknown> = {}) => ({
    t,
    type: 'game',
    format: 'who-am-i',
    style: 'turns',
    title: 'Guess your Marvel character',
    phase,
    guesser,
    cards: null,
    questions: { creator: 0, cohost: 0 },
    tally: { creator: [], cohost: [] },
    guess: null,
    ...extra,
  });
  const hulk = [{ card: 'Hulk', questions: 3, gaveUp: false }];
  const file = log([
    { t: 0, type: 'model', model: 'gemini' },
    who(0, 'intro', null),
    reads(9, 'Guess your Marvel character.'),
    who(10, 'asking', 'creator', { cards: { creator: 'Hulk', cohost: null } }),
    ...hears(11, 12, 'Am I green?'),
    who(12.8, 'asking', 'creator', { cards: { creator: 'Hulk', cohost: null }, questions: { creator: 1, cohost: 0 } }),
    ...says(13, 'Yes.'),
    ...hears(15, 16, 'Am I strong?'),
    ...says(17, 'Yeah. That is two questions so far, guess or give up.'),
    ...hears(20, 21, 'Am I Hulk?'),
    who(21.8, 'solved', 'creator', { cards: { creator: 'Hulk', cohost: null }, questions: { creator: 3, cohost: 0 }, tally: { creator: hulk, cohost: [] } }),
    ...says(22.5, 'Yes! Next question?'),
    reads(40, "Gremlin's turn."),
    who(40, 'asking', 'cohost', { cards: { creator: null, cohost: 'Thor' }, tally: { creator: hulk, cohost: [] } }),
    ...says(41, 'Do I fly?'),
    ...hears(42.5, 43, 'Yes.'),
    ...says(45, 'Okay. Am I a god?'),
    ...hears(46.5, 47, 'Yes.'),
    ...says(49, 'Am I Loki?'),
    who(49.2, 'asking', 'cohost', { cards: { creator: null, cohost: 'Thor' }, guess: { name: 'Loki', right: false }, tally: { creator: hulk, cohost: [] } }),
    ...hears(50.5, 51, 'No.'),
    ...says(52, 'Am I Odin?'),
    ...hears(53.5, 54, 'No.'),
    ...says(55, 'Am I Thor?'),
    who(55.2, 'asking', 'cohost', { cards: { creator: null, cohost: 'Thor' }, guess: { name: 'Thor', right: true }, tally: { creator: hulk, cohost: [] } }),
    ...hears(56, 56.4, 'Yes.'),
    who(57.2, 'finished', 'cohost', { cards: { creator: null, cohost: 'Thor' }, tally: { creator: hulk, cohost: [{ card: 'Thor', questions: 5, gaveUp: false }] } }),
  ]);
  const game = readGame(file);
  assert.equal(modeOf(game), 'who');
  const rows = score(game);
  assert.deepEqual(Object.keys(rows), ['game', ...Object.keys(THEIRS.who), '$ an hour']);
  const expected: Record<string, number | string> = {
    // (From the first card going on, at 10.)
    'first move at, s': 2.8,
    'its answers that are the bare word %': 50,
    'lines that say a count of questions': 1,
    'lines that say give up': 1,
    'cards given up': 0,
    'lines that invite the next question': 1,
    'his right guess to its first sound, s': 1.6,
    'words in its line after his right guess': 3,
    'its moves to a solve': 5,
    'wrong names a card': 2,
    'its questions that start on the question %': 80,
    'words in its question': 3,
    'seconds between cards': 18.2,
  };
  for (const [row, value] of Object.entries(expected)) assert.equal(rows[row], value, row);
});

test('the newer word lists: hurrying him, a guess at what is to come and its payoff, the category, his question about it, a bid weighed', () => {
  for (const line of ['Hurry up.', 'Come on, bid.', 'In or out?', 'Just guess.', 'Guess or give up.', 'Ten seconds left.', 'Still thinking?']) assert.ok(rushesHim(line), line);
  for (const line of ['Take your hat off.', 'I bid five.', 'Out of my way, I want it.', 'I am thinking about it.']) assert.ok(!rushesHim(line), line);
  for (const line of ["I'm saving for the big stuff.", 'A better one is still coming.', "There's gonna be a car.", "I'm holding out for a weapon."]) assert.ok(guessesWhatIsComing(line), line);
  for (const line of ["I'm saving my money.", 'Coming through!', 'Take it.']) assert.ok(!guessesWhatIsComing(line), line);
  for (const line of ['Called it.', 'I knew it!', 'It never came. Threw it away for nothing.']) assert.ok(collectsOnAGuess(line), line);
  assert.ok(!collectsOnAGuess('I want it.'));
  // Lines from the real mystery drafts of 2026-11-21.
  assert.deepEqual(categorySentences("It's a survival draft. I'm buying gear."), ["It's a survival draft."]);
  assert.deepEqual(categorySentences('Oh, it\'s definitely worst dates ever.'), ["Oh, it's definitely worst dates ever."]);
  assert.deepEqual(categorySentences("Two dollars. You really need that constant performance?"), []);
  assert.ok(saidAsAGuess('Is this a camping draft?') && saidAsAGuess('I think it is a road trip draft.') && !saidAsAGuess("It's a survival draft."));
  assert.ok(saidSure("It's definitely silent films.") && !saidSure('Maybe a fight draft?'));
  for (const line of ['What are we even drafting?', 'What do you think the category is about?', "What's the category?", "What's your guess?"]) assert.ok(asksWhatTheDraftIs(line), line);
  assert.ok(!asksWhatTheDraftIs('What are you doing with a tent?'));
  assert.ok(asksHisGuess('What do you think this draft is?') && !asksHisGuess('Is this a camping draft.'));
  assert.ok(weighsOutLoud('Do I need it that much?') && weighsOutLoud('Is it worth seven?') && weighsOutLoud('If I spend now, I am broke.') && !weighsOutLoud('I think it is worth it.'));
});

test('every reference cell is read for its aim, and a row is marked close, off or far the way a reader would', () => {
  // A cell a reader can read and this cannot would be a row with no verdict, silently.
  for (const table of [...Object.values(THEIRS), SESSION]) for (const [row, cell] of Object.entries(table)) if (cell !== '') assert.ok(targetOf(cell), `${row}: ${cell}`);
  assert.deepEqual(targetOf(5), { about: 5 });
  assert.deepEqual(targetOf(0), { most: 0, strict: false });
  assert.deepEqual(targetOf('(aim: under 60)'), { most: 60, strict: true });
  assert.deepEqual(targetOf('72 (aim: 90)'), { about: 90 });
  assert.deepEqual(targetOf('50 (44-55)'), { low: 44, high: 55 });
  assert.deepEqual(targetOf('10 or more (7 Shorts in 10)'), { least: 10 });
  assert.deepEqual(targetOf('8 or fewer'), { most: 8, strict: false });
  assert.deepEqual(targetOf('0.2 (aim: 1 or more)'), { least: 1 });
  assert.deepEqual(targetOf('10 (13 with echoes)'), { about: 10 });
  assert.equal(targetOf(''), null);
  const cases: [string, number | string, number | string, string][] = [
    ['words a line', 5, 5, 'close'],
    ['words a line', 5, 9, 'off'],
    ['words a line', 5, 12, 'far'],
    // A share is noise within five points, and far only past ten.
    ['opens on I %', 25, 21, 'close'],
    ['opens on I %', 25, 8, 'far'],
    ['lines of 3 words or fewer %', 33, 39, 'close'],
    ['winner speaks first after a sale %', 79, 63, 'off'],
    ['agreeing, then a but %', 0.2, 2.8, 'close'],
    // A count moves a whole thing at a time: one over an aim is off, two is far.
    ['lines with his name', '1 (aim: 2 or fewer)', 2, 'close'],
    ['lines with his name', '1 (aim: 2 or fewer)', 3, 'off'],
    ['lines with his name', '1 (aim: 2 or fewer)', 5, 'far'],
    ['lines that say give up', 0, 1, 'off'],
    ['lines that say give up', 0, 2, 'far'],
    ['words of cue per asked line', '(aim: under 60)', 309, 'far'],
    ['its share of the talk %', '50 (44-55)', 58, 'close'],
    ['its share of the talk %', '50 (44-55)', 67, 'off'],
    ['highest price', '10 or more (7 Shorts in 10)', 12, 'close'],
    ['highest price', '10 or more (7 Shorts in 10)', 4, 'far'],
    ['his last sound to its first sound, s', 1, 1.2, 'close'],
    ['his last sound to its first sound, s', 1, 1.63, 'off'],
    ['his last sound to its first sound, s', 1, 3.59, 'far'],
    // A list is read by its middle value.
    ['seconds between cards', '(aim: under 8)', '5, 25.8, 30', 'far'],
    ['a hedge, lines in 100', 8.2, '', ''],
    ['its share of the talk %', '', 56, ''],
  ];
  for (const [row, cell, value, verdict] of cases) assert.equal(verdictOf(row, cell, value), verdict, `${row} ${cell} ${value}`);
  assert.equal(movement('words of cue per asked line', '(aim: under 60)', 309, 120), 'nearer');
  assert.equal(movement('words of cue per asked line', '(aim: under 60)', 315, 309), '');
  assert.equal(movement('opens on I %', 25, 21, 8), 'further');
  assert.equal(movement('opens on I %', 25, 21, 23), '');
  assert.equal(movement('price', 5, 5, ''), '');
});

/** A build-off of five things with every newer row in it: a lean that lands on his bid, a bid weighed, a question the reader answers, two things set aside, and two hand-outs under the last item's number. */
function buildOffToTheEnd(): string {
  replies = 0;
  const generator = { item: 'A generator', winner: 'cohost', price: 3 };
  const dog = { item: 'A dog', winner: 'cohost', price: 2 };
  return log([
    { t: 0, type: 'model', model: 'chain-test' },
    board(0, 'intro', 0, undefined),
    reads(10, 'The first thing going in your bunker is a generator.'),
    board(10, 'bidding', 1, 'A generator'),
    ...says(11, "I'll go one dollar."),
    board(11.6, 'bidding', 1, 'A generator', { highBid: { by: 'cohost', amount: 1 } }),
    // Its bid has stood 3.4 s, and its line begins as he says his.
    ...says(15, 'This one is mine, you know.'),
    ...hears(15.2, 15.6, 'Two.'),
    board(16.8, 'bidding', 1, 'A generator', { highBid: { by: 'creator', amount: 2 } }),
    ...says(18, 'Do I really need a generator?'),
    ...says(19.5, 'Three.'),
    board(20, 'bidding', 1, 'A generator', { highBid: { by: 'cohost', amount: 3 } }),
    // (A memory that names a thing of this deck the reader has not read yet.)
    { t: 20.5, type: 'sent', kind: 'asked', text: 'PRODUCER: Something you remember: you once bought a lamp for nine dollars. Say one line.' },
    // (A chain voice's passing note, logged both ways at once: it is one note.)
    { t: 20.6, type: 'trace', what: 'chain: with this answer only: PRODUCER: The lamp is still to come.' },
    { t: 20.6, type: 'sent', kind: 'note', text: 'PRODUCER: The lamp is still to come.' },
    ...hears(22, 22.4, 'Take it.'),
    board(23.4, 'sold', 1, 'A generator', { lastResult: generator }),
    ...says(24, "I'm saving for the big stuff that is still coming."),
    reads(30, 'The next thing is a dog.'),
    board(30, 'bidding', 2, 'A dog', { lastResult: generator }),
    ...hears(31, 32, 'Wait, what kind of dog is it?'),
    reads(33.5, 'A big guard dog.', 1200),
    ...says(35, "I'll go two."),
    board(35.6, 'bidding', 2, 'A dog', { highBid: { by: 'cohost', amount: 2 } }),
    ...hears(38, 38.5, 'You can have it.'),
    board(39.3, 'sold', 2, 'A dog', { lastResult: dog }),
    reads(45, 'The next thing is a radio.'),
    board(45, 'bidding', 3, 'A radio', { lastResult: dog }),
    ...says(46.5, 'Called it.'),
    ...says(50, 'Come on, bid.'),
    // He walks away from this one himself...
    ...hears(52, 52.5, 'Next.'),
    board(53.5, 'sold', 3, 'A radio'),
    // ...and nobody says a word about this one.
    reads(60, 'The next thing is a lamp.'),
    board(60, 'bidding', 4, 'A lamp'),
    board(75, 'sold', 4, 'A lamp'),
    reads(78, 'The next thing is a tent.'),
    board(78, 'bidding', 5, 'A tent'),
    ...hears(79, 79.5, 'One dollar.'),
    board(80.3, 'bidding', 5, 'A tent', { highBid: { by: 'creator', amount: 1 } }),
    ...says(81, 'Take it.'),
    board(81.5, 'sold', 5, 'A tent', { lastResult: { item: 'A tent', winner: 'creator', price: 1 } }),
    // (Asked for its line before he had had his moment.)
    { t: 81.7, type: 'sent', kind: 'asked', text: 'PRODUCER: The tent went to them for $1. Tease them about it.' },
    ...hears(82, 82.5, 'Nice.'),
    // The leftovers, handed out one at a time under the last item's number (blind-auction.ts handNext).
    reads(90, 'A radio goes to Joel.'),
    board(90, 'sold', 5, 'A radio', { handOut: true, lastResult: { item: 'A radio', winner: 'creator', price: 0 } }),
    ...says(92, 'Enjoy your radio.'),
    reads(96, 'A lamp goes to Gremlin.'),
    board(96, 'sold', 5, 'A lamp', { handOut: true, lastResult: { item: 'A lamp', winner: 'cohost', price: 0 } }),
    reads(102, "That's the auction."),
    board(102, 'finished', 5, undefined, {
      lineups: {
        creator: [{ item: 'A tent', price: 1 }, { item: 'A radio', price: 0 }],
        cohost: [{ item: 'A generator', price: 3 }, { item: 'A dog', price: 2 }, { item: 'A lamp', price: 0 }],
      },
    }),
    ...says(104, 'I won.'),
  ]);
}

test('the build-off to its end: hand-outs left out of the last sale, a reaction to each, a lean on his move, a bid weighed, the reader asked, a thing named before its read', () => {
  const game = readGame(buildOffToTheEnd());
  const rows = score(game, undefined, 'Joel');
  const expected: Record<string, number | string> = {
    // The tent's sale is followed by his "Nice." alone: "Enjoy your radio." is the hand-out's, not the sale's.
    'its lines after a sale': 0,
    'he speaks first after his wins %': 100,
    'cues asked within 2.5 s of his win': 1,
    'sales with nothing said after %': 33,
    'leftovers read out by name %': 100,
    'hand-outs it has a line on %': 50,
    'words in its line on a hand-out': 3,
    'things set aside without his say-so': 1,
    'leans on its bid that land on his move': 1,
    'lines that weigh a bid out loud': 1,
    'of those, its move within 4 s %': 100,
    'guesses at what is still to come': 1,
    'guesses it collected on %': 100,
    'things the reader answered a question about': 1,
    'reader answers followed by the first bid %': 100,
    "his question to the reader's answer, s": 1.5,
    'its questions to the reader': 0,
    'lines that rush him': 1,
    'cues that name a thing before it is read': 2,
  };
  for (const [row, value] of Object.entries(expected)) assert.equal(rows[row], value, row);
  assert.deepEqual(namedEarly(game).map((cue) => `${cue.t} ${cue.name}`), ['20.5 A lamp', '20.6 A lamp']);
});

test('the mystery draft to its end: leftovers named before the category, the read-back and its reactions, the hunches by its words, a guess at what is to come', () => {
  replies = 0;
  const secret = { secret: true, title: 'Mystery $20 draft' };
  const game = readGame(
    log([
      { t: 0, type: 'model', model: 'chain-test' },
      board(0, 'intro', 0, undefined, secret),
      ...hears(2, 3, 'What are we even drafting?'),
      ...says(4.5, 'No idea yet.'),
      reads(10, 'First up is a tent.'),
      board(10, 'bidding', 1, 'A tent', secret),
      ...says(11, 'Is this a camping draft? Zero.'),
      board(11.8, 'bidding', 1, 'A tent', { ...secret, highBid: { by: 'cohost', amount: 0 } }),
      ...hears(13, 13.5, 'You got it.'),
      board(14.3, 'sold', 1, 'A tent', { ...secret, lastResult: { item: 'A tent', winner: 'cohost', price: 0 } }),
      ...says(15, 'What do you think this draft is?'),
      reads(20, 'Next up is a sports car.'),
      board(20, 'bidding', 2, 'A sports car', secret),
      ...says(21, "It's definitely cars. Five."),
      board(21.6, 'bidding', 2, 'A sports car', { ...secret, highBid: { by: 'cohost', amount: 5 } }),
      ...hears(23, 23.4, 'Six.'),
      board(24.2, 'bidding', 2, 'A sports car', { ...secret, highBid: { by: 'creator', amount: 6 } }),
      ...says(25, 'You got it. A better one is still coming.'),
      board(25.4, 'sold', 2, 'A sports car', { ...secret, lastResult: { item: 'A sports car', winner: 'creator', price: 6 } }),
      reads(30, 'Next up is a boat.'),
      board(30, 'bidding', 3, 'A boat', secret),
      ...says(31, 'Called it. Two.'),
      board(31.6, 'bidding', 3, 'A boat', { ...secret, highBid: { by: 'cohost', amount: 2 } }),
      ...hears(33, 33.4, 'You got it.'),
      board(34.2, 'sold', 3, 'A boat', { ...secret, lastResult: { item: 'A boat', winner: 'cohost', price: 2 } }),
      // The end as rank 14 has it: the done line, a leftover by name (with no handOut mark: the reader's next line ends the boat's sale all the same).
      reads(40, 'Joel, your list is done.'),
      reads(42, "Gremlin, you're left with a map."),
      board(42, 'sold', 3, 'A map', { ...secret, lastResult: { item: 'A map', winner: 'cohost', price: 0 } }),
      ...says(43, 'A map. Great.'),
      reads(46, 'The category was: things for a road trip.', 3000),
      ...says(50, 'The car. Obviously.'),
      reads(52, 'Joel, you got a sports car.'),
      ...says(53, 'Fine.'),
      reads(55, 'For six dollars.'),
      ...says(56, 'Robbery.'),
      reads(58, 'Gremlin, you got a tent.'),
      reads(60, 'Then a boat.'),
      reads(62, 'And finally, a map.'),
      ...says(63, 'I win that.'),
      ...says(66, 'Mine is better.'),
      board(70, 'finished', 3, undefined, { ...secret, lineups: { creator: [{ item: 'A sports car', price: 6 }], cohost: [{ item: 'A tent', price: 0 }, { item: 'A boat', price: 2 }, { item: 'A map', price: 0 }] } }),
    ]),
  );
  const rows = score(game, undefined, 'Joel');
  const expected: Record<string, number | string> = {
    // The car's sale and the boat's get no word before the reader's next line ("A map. Great." is the leftover's).
    'sales with nothing said after %': 67,
    'leftovers read out by name %': 100,
    'hunch lines, by its words': 2,
    'of those, hedged or asked %': 50,
    'of those, said sure (definitely, clearly)': 1,
    'of those, ten words or fewer %': 100,
    'of those, with a number or a reaction %': 100,
    'words in its answer to "what are we drafting"': 3,
    'the same, before the first thing is read': 3,
    'its questions about his guess': 1,
    'guesses at what is still to come': 1,
    'guesses it collected on %': 100,
    'the category line to its first words, s': 1.1,
    'words in its line on the reveal': 3,
    'read-back lines': 5,
    'things read back by name %': 100,
    'read-back lines it reacts to %': 60,
    'words in a read-back reaction': 1,
    'read-back lines two running with no word from it': 1,
    'its lines after the last read-back line': 2,
    'words in its last line': 3,
    'cues that name a thing before it is read': 0,
  };
  for (const [row, value] of Object.entries(expected)) assert.equal(rows[row], value, row);
});

test('Who Am I from the game events: a flat guess counted from the board, the first move from the deal, hints, a cue that names its own card', () => {
  replies = 0;
  const who = (t: number, phase: string, guesser: string | null, extra: Record<string, unknown> = {}) => ({
    t,
    type: 'game',
    format: 'who-am-i',
    style: 'turns',
    title: 'Guess your Marvel character',
    phase,
    guesser,
    cards: null,
    questions: { creator: 0, cohost: 0 },
    tally: { creator: [], cohost: [] },
    guess: null,
    hints: { creator: 0, cohost: 0 },
    ...extra,
  });
  const thor = { cards: { creator: null, cohost: 'Thor' } };
  const hulk = { cards: { creator: 'Hulk', cohost: null } };
  const solved = { cohost: [{ card: 'Thor', questions: 3, gaveUp: false }] };
  const rows = score(
    readGame(
      log([
        { t: 0, type: 'model', model: 'gemini' },
        who(0, 'intro', null),
        // (No reader line: the title is the cohost's, and the card goes on.)
        ...says(2, 'Guess your Marvel character. Fewest questions wins.'),
        who(5, 'asking', 'cohost', thor),
        { t: 6, type: 'sent', kind: 'asked', text: 'PRODUCER: A card is on your head. Ask your first question.' },
        ...says(7, 'Do I have a hammer?'),
        who(7.5, 'asking', 'cohost', { ...thor, questions: { creator: 0, cohost: 1 } }),
        ...hears(9, 9.4, 'Yes.'),
        { t: 12, type: 'sent', kind: 'asked', text: 'PRODUCER: You are Thor, but do not say it yet.' },
        ...says(13, "I'm Loki."),
        who(13.6, 'asking', 'cohost', { ...thor, questions: { creator: 0, cohost: 2 }, guess: { name: 'Loki', right: false } }),
        ...hears(15, 15.4, 'No.'),
        who(20, 'asking', 'cohost', { ...thor, questions: { creator: 0, cohost: 2 }, hints: { creator: 0, cohost: 1 } }),
        ...says(28, 'Am I Thor?'),
        who(28.4, 'asking', 'cohost', { ...thor, questions: { creator: 0, cohost: 3 }, guess: { name: 'Thor', right: true }, hints: { creator: 0, cohost: 1 } }),
        who(30, 'solved', 'cohost', { ...thor, tally: { creator: [], ...solved } }),
        who(35, 'asking', 'creator', { ...hulk, tally: { creator: [], ...solved } }),
        ...hears(36, 37, 'Am I green?'),
        who(37.8, 'asking', 'creator', { ...hulk, questions: { creator: 1, cohost: 0 }, tally: { creator: [], ...solved } }),
        ...says(38.5, 'Yes. Hurry up.'),
        who(45, 'asking', 'creator', { ...hulk, questions: { creator: 1, cohost: 0 }, hints: { creator: 2, cohost: 0 }, tally: { creator: [], ...solved } }),
        ...hears(50, 50.5, 'Am I Hulk?'),
        who(51.3, 'finished', 'creator', { ...hulk, tally: { creator: [{ card: 'Hulk', questions: 2, gaveUp: false }], ...solved } }),
      ]),
    ),
  );
  const expected: Record<string, number | string> = {
    'first move at, s': 2.5,
    'wrong names a card': 1,
    'its moves to a solve': 3,
    'hints he was given': 2,
    'hints it asked for': 1,
    'cues that name the card on its head': 1,
    'lines that rush him': 1,
    'cards given up': 0,
  };
  for (const [row, value] of Object.entries(expected)) assert.equal(rows[row], value, row);
});

test("the session's own record: cue handling, the quick model's judgements, memory, silences with no game on, a chain voice's clock", () => {
  replies = 0;
  const game = readGame(
    log([
      { t: 0, type: 'model', model: 'chain-sonnet' },
      { t: 0.1, type: 'session', persona: 'gremlin', deck: 'bunker', title: 'Build your bunker' },
      { t: 1, type: 'memory-opening', ids: ['a'], texts: ['You and Joel argued about pineapple on pizza for ten minutes last week.'] },
      ...says(2, 'Hello.'),
      ...hears(3, 4, 'Hi there.'),
      // Sixteen seconds of nobody before the game: one silence. Then a memory said back in its own words.
      ...says(20, 'We argued about pineapple on pizza for ten minutes, remember?'),
      board(30, 'intro', 0, undefined),
      { t: 31, type: 'trace', what: 'chain: first sound 900 ms after it was asked, first word at 500 ms, first sentence at 700 ms (sonnet)' },
      { t: 32, type: 'trace', what: 'chain: first sound 1100 ms after it was asked, first word at 600 ms, first sentence at 900 ms (sonnet)' },
      { t: 33, type: 'trace', what: 'chain: its first sound waited 200 ms for its last line to be over and 300 ms for their voice to stop' },
      { t: 34, type: 'trace', what: 'chain: left out "As an AI" (a slip)' },
      { t: 35, type: 'trace', what: 'chain: took their name out of "Joel, no."' },
      { t: 36, type: 'trace', what: 'chain: with this answer only: You want the dog. | Their bid is five.' },
      { t: 37, type: 'trace', what: 'chain: "wait" came under its own line and is not answered' },
      { t: 38, type: 'trace', what: 'chain: a sentence of it was wrong about the board, so the line is written once more (Six.)' },
      { t: 39, type: 'trace', verdict: 'caught', what: 'they caught the cohost out ("you said that twice"): told to own it' },
      { t: 40, type: 'trace', verdict: 'life', what: 'they brought their own life in ("my dog")' },
      { t: 41, type: 'trace', verdict: 'boast', what: 'they staked themselves on something ("I will win"): the game holds it, to give back if it fails' },
      { t: 42, type: 'memory-answer', id: 'b', text: 'You asked Joel "how was work" and they said: "long day"' },
      { t: 43, type: 'trace', what: 'it said "you are cooked" as it has in earlier sessions on this deck: told to find new words' },
      { t: 44, type: 'trace', what: 'a cue waits for the answer to their question to begin: "x"' },
      { t: 45, type: 'trace', what: 'nothing came back in 1200 ms: asking for the line (reaction)' },
      // (The second judging's rows, 2026-11-25.)
      { t: 45.1, type: 'trace', what: 'recited an example: "I wanted you to pay."' },
      { t: 45.2, type: 'trace', what: 'it said "I have one dollar" again, or near enough: told it is spent' },
      { t: 45.3, type: 'trace', what: 'teased about being an AI ("Okay, clanker."): told to tease back or laugh at itself' },
      { t: 45.4, type: 'trace', what: 'this shot gets the roast' },
      { t: 45.5, type: 'trace', what: 'this shot gets the roast' },
      { t: 45.6, type: 'trace', what: 'this shot gets the reversal, not the roast' },
      ...says(46, 'You want the dog, and their bid is five.'),
      board(50, 'finished', 0, undefined),
      ...says(51, 'Good game.'),
      ...says(56, 'So.'),
      // Twenty-three seconds of nobody, twenty of them with the game over: one silence. It opens a thread.
      { t: 75, type: 'initiative', kind: 'own', quietMs: 9000 },
      ...says(80, 'Anyway, I watched a film last night.'),
    ]),
  );
  assert.deepEqual(game.session, { persona: 'gremlin', deck: 'bunker', title: 'Build your bunker' });
  const rows = sessionRows(game);
  const expected: Record<string, number | string> = {
    'cues swallowed and asked again': '',
    'cues waiting for its answer to his question': 1,
    'lines asked for after 1.2 s of nothing': 1,
    'times he caught it out': 1,
    'times he brought his own life in': 1,
    'boasts of his held': 1,
    'his answers kept about him': 1,
    'his own life kept about him': 0,
    'memories handed to it': 1,
    'lines that share six words with a memory': 1,
    'lines it has said in its earlier sessions on this deck': 1,
    'lines that are a quoted example': 1,
    'sentences said again': 1,
    'AI teases told to tease back': 1,
    'shots roasted': 2,
    'shots reversed': 1,
    // Thirty seconds before the game, and from 60 to the end of the log at 80.5.
    'minutes with no game on': 0.8,
    'silences over 10 s with no game on': 2,
    'threads it started with no game on': '1 (own 1)',
    'chain: first sound after it was asked, ms': 1100,
    'chain: first word, ms': 600,
    'chain: first sentence, ms': 900,
    'chain: its first sound waited for its last line, ms': 200,
    'chain: its first sound waited for his voice, ms': 300,
    'chain: sentences left out': 1,
    'chain: his name taken out': 1,
    'chain: notes passed with one answer only': 2,
    'chain: his lines under its own, not answered': 1,
    'chain: lines written again for the board': 1,
  };
  for (const [row, value] of Object.entries(expected)) assert.equal(rows[row], value, row);
  assert.deepEqual(Object.keys(rows), ['game', ...Object.keys(SESSION)]);
  // A passing note (only ever in its trace) said back word for word is caught like a cue.
  assert.deepEqual(recitedLines(game).map((one) => one.run), ['you want the dog']);
});

test('in a log from before the check, a quoted example said back is found from what it was shown at start (second judging of 2026-11-25, rank 1)', () => {
  replies = 0;
  const game = readGame(
    log([
      { t: 0, type: 'model', model: 'gemini' },
      { t: 0.5, type: 'trace', what: 'shown at start: first read "Six." "Take it."; examples When they made a good buy: "I hate that that was smart." | When opening bid: "I\'ll go four." | When you only bid it up, owning up after: "I didn\'t even want it. I wanted you to pay."; planted Hi. / Hey.' },
      ...says(10, 'I hate that that was smart.'),
      ...says(20, "I'll go four."),
      ...says(30, "Honestly? I didn't even want it. I wanted you to pay."),
      ...says(40, 'That one was smart of you, I hate it.'),
    ]),
  );
  // Two said back; the bid is a move, and the last is its own words.
  assert.equal(sessionRows(game)['lines that are a quoted example'], 2);
});

test('a run that asks nothing leaves the kept answers as they were, and a new answer is added to them', async () => {
  const cacheDir = fs.mkdtempSync(path.join(dir, 'kept-'));
  const game = readGame(buildOff());
  await judgeGame(game, 'auction', standIn().ask, { cacheDir });
  const file = cacheFileFor(game.file, cacheDir);
  // An answer to a question this log no longer asks (a reworded definition, a line read differently).
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  kept.lines.older = { question: true, bluff: false, agree: false, crow: false, regret: false, own: false, weighs: false, answers: 'none', hunch: 'no' };
  fs.writeFileSync(file, JSON.stringify(kept));
  const before = fs.readFileSync(file, 'utf8');
  const again = await judgeGame(readGame(buildOff()), 'auction', standIn().ask, { cacheDir, limit: 0 });
  assert.equal(again.asked, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  // A longer game: its new line is asked and kept, and the older answer stays.
  replies = 100;
  const longer = readGame(log([...fs.readFileSync(game.file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)), ...says(90, 'One more thing about that generator.')]));
  const third = await judgeGame(longer, 'auction', standIn().ask, { cacheDir });
  assert.equal(third.asked, 1);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).lines.older);
});

/**
 * A bunker build-off (a draft) where he walks away from one thing and spends everything on two others,
 * so the game puts the next two to the cohost to keep or dump (blind-auction.ts offer()): the reader
 * names each as its board goes up ("The next thing is ..."), at the same moment. The one he walked away
 * from is handed out by name at the end. Then "That's the auction.", its claim (or, in the ending that
 * asks for nothing, no line at all), and the talk that goes on once the game is over (2026-11-25).
 */
function keepOrDump(claim = true): string {
  replies = 0;
  const draft = { style: 'draft' };
  return log([
    { t: 0, type: 'model', model: 'chain-test' },
    board(0, 'intro', 0, undefined, draft),
    reads(10, 'The first thing going in your bunker is a generator.'),
    board(10, 'bidding', 1, 'A generator', draft),
    ...hears(11, 11.5, 'Ten.'),
    board(12.3, 'bidding', 1, 'A generator', { ...draft, highBid: { by: 'creator', amount: 10 } }),
    ...says(13, 'Take it.'),
    board(13.5, 'sold', 1, 'A generator', { ...draft, lastResult: { item: 'A generator', winner: 'creator', price: 10 } }),
    reads(20, 'The next thing is a tent.'),
    board(20, 'bidding', 2, 'A tent', draft),
    ...hears(21, 21.4, 'Next.'),
    board(22.5, 'sold', 2, 'A tent', draft),
    reads(30, 'The next thing is a doctor.'),
    board(30, 'bidding', 3, 'A doctor', draft),
    ...hears(31, 31.5, 'Ten.'),
    board(32.3, 'bidding', 3, 'A doctor', { ...draft, highBid: { by: 'creator', amount: 10 } }),
    ...says(33, 'Take it.'),
    board(33.5, 'sold', 3, 'A doctor', { ...draft, lastResult: { item: 'A doctor', winner: 'creator', price: 10 } }),
    // He is out of money with slots still open: the cohost keeps or dumps what comes up next.
    reads(40, 'The next thing is a radio.'),
    board(40, 'choosing', 4, 'A radio', { ...draft, chooser: 'cohost' }),
    ...says(42, 'Mine.'),
    board(42.6, 'sold', 4, 'A radio', { ...draft, lastResult: { item: 'A radio', winner: 'cohost', price: 0 } }),
    reads(50, 'The next thing is a lamp.'),
    board(50, 'choosing', 5, 'A lamp', { ...draft, chooser: 'cohost' }),
    ...says(52, 'Enjoy the lamp.'),
    board(52.6, 'sold', 5, 'A lamp', { ...draft, lastResult: { item: 'A lamp', winner: 'creator', price: 0 } }),
    // The thing he walked away from, handed out by name under the last item's number.
    reads(60, 'A tent goes to Gremlin.'),
    board(60, 'sold', 5, 'A tent', { ...draft, handOut: true, lastResult: { item: 'A tent', winner: 'cohost', price: 0 } }),
    ...says(62, 'A tent. Fine.'),
    reads(68, "That's the auction."),
    board(68, 'finished', 5, undefined, {
      ...draft,
      lineups: {
        creator: [{ item: 'A generator', price: 10 }, { item: 'A doctor', price: 10 }, { item: 'A lamp', price: 0 }],
        cohost: [{ item: 'A radio', price: 0 }, { item: 'A tent', price: 0 }],
      },
    }),
    ...(claim ? says(70, 'I won.') : []),
    // The game is over. After a quiet he brings something else up, and it answers with a story of its own.
    ...hears(80, 82, 'Anyway, what did you get up to today?'),
    ...says(83, 'Honestly I spent the whole afternoon arguing with a toaster about whether bread has feelings.'),
    { t: 95, type: 'usage', sessionSec: 95, spokeSec: 10, cost: { usd: 0.01 } },
  ]);
}

test('a thing put to the cohost to keep or dump was named as it went up: it is no leftover, and a real one still counts', () => {
  const rows = score(readGame(keepOrDump()), undefined, 'Joel');
  // The radio and the lamp were offered, not handed out; the tent was handed out, by name, and it had a line on it.
  assert.equal(rows['leftovers read out by name %'], 100);
  assert.equal(rows['hand-outs it has a line on %'], 100);
  assert.equal(rows['words in its line on a hand-out'], 3);
});

test("the build-off's end rows read the game's last beat, not the talk that goes on after it", () => {
  const rows = score(readGame(keepOrDump()), undefined, 'Joel');
  assert.equal(rows['words in its last line'], 2);
  assert.equal(rows['words in its verdict'], 2);
  // The ending that asks for nothing (rank 26): no verdict, and its last line is its word on the last thing handed out.
  const quiet = score(readGame(keepOrDump(false)), undefined, 'Joel');
  assert.equal(quiet['words in its verdict'], '');
  assert.equal(quiet['words in its last line'], 3);
});

test("in a real session logged without the ears' timing, his long line after the game is no silence before it", () => {
  replies = 0;
  // (Before 2026-11-25 the ears logged no timing: his line is in the log when it was written down, once he had stopped.)
  const heard = (t: number, text: string) => ({ t, type: 'ears-heard', text });
  const rows = score(
    readGame(
      log([
        { t: 0, type: 'model', model: 'gemini' },
        board(0, 'intro', 0, undefined),
        reads(10, 'The first thing going in your bunker is a generator.'),
        board(10, 'bidding', 1, 'A generator'),
        heard(12, 'Two.'),
        board(12.2, 'bidding', 1, 'A generator', { highBid: { by: 'creator', amount: 2 } }),
        ...says(13, 'Three.'),
        board(13.5, 'bidding', 1, 'A generator', { highBid: { by: 'cohost', amount: 3 } }),
        heard(15, 'Four.'),
        board(15.2, 'bidding', 1, 'A generator', { highBid: { by: 'creator', amount: 4 } }),
        ...says(16, 'Take it.'),
        board(16.5, 'sold', 1, 'A generator', { lastResult: { item: 'A generator', winner: 'creator', price: 4 } }),
        heard(18.5, 'Nice.'),
        reads(30, 'The next thing is a doctor.'),
        board(30, 'bidding', 2, 'A doctor'),
        ...says(31, "I'll go one."),
        board(31.5, 'bidding', 2, 'A doctor', { highBid: { by: 'cohost', amount: 1 } }),
        heard(34, 'You can have him.'),
        board(34.2, 'sold', 2, 'A doctor', { lastResult: { item: 'A doctor', winner: 'cohost', price: 1 } }),
        reads(68, "That's the auction."),
        board(68, 'finished', 2, undefined, { lineups: { creator: [{ item: 'A generator', price: 4 }], cohost: [{ item: 'A doctor', price: 1 }] } }),
        // He talks from about the end of the closing line; the ears write it down at 77, once he has stopped.
        heard(77, 'Okay so honestly I think my generator is the best thing anybody bought in this whole game today.'),
        ...says(77.5, 'I won, easy.'),
        heard(95, 'Anyway, what did you eat today?'),
        ...says(96, 'Nothing, I am a puppet made of foam.'),
      ]),
    ),
    undefined,
    'Joel',
  );
  assert.equal(rows['words in its verdict'], 3);
  assert.equal(rows['words in its last line'], 3);
});

test("the mystery draft's end rows read the game's last beat, not the talk that goes on after it", () => {
  replies = 0;
  const secret = { secret: true, title: 'Mystery $20 draft', style: 'draft' };
  const game = readGame(
    log([
      { t: 0, type: 'model', model: 'chain-test' },
      board(0, 'intro', 0, undefined, secret),
      reads(10, 'First up is a tent.'),
      board(10, 'bidding', 1, 'A tent', secret),
      ...says(11, 'Zero.'),
      board(11.8, 'bidding', 1, 'A tent', { ...secret, highBid: { by: 'cohost', amount: 0 } }),
      ...hears(13, 13.5, 'You got it.'),
      board(14.3, 'sold', 1, 'A tent', { ...secret, lastResult: { item: 'A tent', winner: 'cohost', price: 0 } }),
      reads(20, 'Next up is a sports car.'),
      board(20, 'bidding', 2, 'A sports car', secret),
      ...hears(21, 21.4, 'Six.'),
      board(22.2, 'bidding', 2, 'A sports car', { ...secret, highBid: { by: 'creator', amount: 6 } }),
      ...says(23, 'You got it.'),
      board(23.4, 'sold', 2, 'A sports car', { ...secret, lastResult: { item: 'A sports car', winner: 'creator', price: 6 } }),
      // The game shows 'finished' from the category line on (blind-auction.ts blindStep), and the read-back follows.
      reads(30, 'The category was: things for a road trip.', 3000),
      board(30, 'finished', 2, undefined, { ...secret, ending: 'reveal', lineups: { creator: [{ item: 'A sports car', price: 6 }], cohost: [{ item: 'A tent', price: 0 }] } }),
      ...says(34, 'The car. Obviously.'),
      reads(37, 'Joel, you got a sports car.'),
      reads(40, 'Gremlin, you got a tent.'),
      ...says(41.5, 'Fine, you win.'),
      // The talk goes on after the game (9 to 84 s of it in the real sessions).
      ...hears(55, 57, 'So what did you do today?'),
      ...says(58, 'Nothing much, I was reorganising my entire collection of rubber ducks by colour.'),
      ...hears(62, 63, 'Rubber ducks?'),
      ...says(64, 'Forty-two of them, and every single one has a name.'),
    ]),
  );
  const rows = score(game, undefined, 'Joel');
  assert.equal(rows['words in its last line'], 3);
  assert.equal(rows['its lines after the last read-back line'], 1);
});

test('a blind transcript takes out whatever name the log gives, as it is written', () => {
  const script = fileURLToPath(new URL('../scripts/as-transcript.ts', import.meta.url));
  for (const name of ['Joel :)', 'J.R.']) {
    replies = 0;
    const file = log([
      { t: 0, type: 'model', model: 'chain-test' },
      { t: 0.1, type: 'names', creator: name, cohost: 'Gremlin' },
      board(0.2, 'intro', 0, undefined),
      ...says(1, `Nice try, ${name} you are cooked.`),
      ...hears(3, 4, 'Says you, Gremlin.'),
    ]);
    const run = spawnSync(process.execPath, ['--import', 'tsx', script, file, '--blind', 'X'], { encoding: 'utf8', windowsHide: true });
    assert.equal(run.status, 0, `${name}: ${run.stderr}`);
    assert.ok(run.stdout.includes('Nice try, [name] you are cooked.') && run.stdout.includes('Says you, [name].'), `${name}: ${run.stdout}`);
  }
});
