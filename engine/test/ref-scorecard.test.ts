import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readGame } from '../scripts/game-log.js';
import { judgeGame, readLabels, type Ask } from '../scripts/line-judge.js';
import { answerGaps, modeOf, recitedLines, score, THEIRS } from '../scripts/scorecard-rows.js';
import { advertWords, butOrThough, hedges, isBareMove, opensOnI, saysASum, sentencesIn, sharedRun, startsOnQuestion } from '../scripts/talk-measures.js';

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
    'first move at, s': 12.8,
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
