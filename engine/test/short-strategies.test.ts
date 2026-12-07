import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { SessionEvent } from '../src/render/autoedit.js';
import type { Unit } from '../src/render/moments.js';

// The modules read where the projects are when they are loaded, so a temporary folder is set first.
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-strategies-'));
const { challengesOf, challengeStrategy, gameItems, planWholeGame, roundShorts, shortSpan } = await import('../src/render/whole-game.js');
const { noShorts, strategyOf } = await import('../src/produce.js');

// The 5 Dec work on the three kinds of Short (a moment, a complete challenge, an extended challenge), and on
// the 7 of the 19 evaluation sessions that had no Short without a model. Each case is shaped like the real one.

type Line = [Unit['speaker'], number, string, number?];
const unitsOf = (lines: Line[]): Unit[] => lines.map(([speaker, at, text, sec = 1.2]) => ({ speaker, startSec: at, endSec: at + sec, text })).sort((a, b) => a.startSec - b.startSec);
const who = (t: number, phase: string, round: number, cards: [string, string] | null, score: [number, number]) => ({ t, type: 'game', format: 'who-am-i', phase, round, cards: cards ? { creator: cards[0], cohost: cards[1] } : null, score: { creator: score[0], cohost: score[1] } });

test('a challenge is complete when it plays up to 100 s, extended past that, and never either when it did not reach its result', () => {
  assert.equal(challengeStrategy(81, true), 'complete-challenge');
  assert.equal(challengeStrategy(166, true), 'extended-challenge');
  // 37c146: the session stopped on the fifth item.
  assert.equal(challengeStrategy(82, false), 'moment');
});

test("a cut is called a challenge only when it holds a round from its start to its result, whatever the picker said", () => {
  const challenges = [{ startSec: 10, resultSec: 52, label: 'round 1' }];
  // The picker said complete challenge, but the cut starts half way through the round.
  const half = strategyOf({ beats: [{ startSec: 30, endSec: 60 }], strategy: 'complete-challenge' }, challenges, 30);
  assert.equal(half.strategy, 'moment');
  assert.match(half.note ?? '', /does not hold a round from its start to its result/);
  // From the cards going on to the guess and the reaction, jumps between: a complete challenge.
  assert.equal(strategyOf({ beats: [{ startSec: 9.5, endSec: 30 }, { startSec: 40, endSec: 58 }] }, challenges, 64).strategy, 'complete-challenge');
  // A whole game the session stopped in is never a complete challenge.
  const stopped = strategyOf({ beats: [{ startSec: 0, endSec: 90 }], whole: true, complete: false }, [], 82);
  assert.equal(stopped.strategy, 'moment');
  assert.match(stopped.note ?? '', /stopped before its result/);
  // A length outside the kind's band is said, never cut to.
  assert.match(strategyOf({ beats: [{ startSec: 0, endSec: 200 }], whole: true, complete: true }, [], 25).note ?? '', /plays 25 s, outside the 30 to 100 s/);
  // (2026-12-07: a complete challenge from 30 s, and a moment as long as its context needs, up to 175 s.)
  assert.equal(strategyOf({ beats: [{ startSec: 0, endSec: 200 }], whole: true, complete: true }, [], 49).note, undefined);
  assert.equal(strategyOf({ beats: [{ startSec: 100, endSec: 220 }] }, [], 120).note, undefined);
  assert.match(strategyOf({ beats: [{ startSec: 100, endSec: 300 }] }, [], 190).note ?? '', /plays 190 s, outside the 15 to 175 s of a moment/);
});

test("the first auctions, recorded before the game said its format, are read as auctions", () => {
  // 7506d8 (14 Nov): budgets, lineups and items, no format.
  const events = [
    { t: 1, type: 'game', phase: 'intro', itemNumber: 0, budgets: { creator: 100, cohost: 100 }, lineups: { creator: [], cohost: [] } },
    { t: 9.5, type: 'game', phase: 'bidding', itemNumber: 1, item: 'Hawkeye', budgets: { creator: 100, cohost: 100 }, lineups: { creator: [], cohost: [] } },
    { t: 30, type: 'game', phase: 'sold', itemNumber: 1, item: 'Hawkeye', budgets: { creator: 94, cohost: 100 }, lineups: { creator: ['Hawkeye'], cohost: [] } },
    { t: 31, type: 'game', phase: 'bidding', itemNumber: 2, item: 'Thor', budgets: { creator: 94, cohost: 100 }, lineups: { creator: ['Hawkeye'], cohost: [] } },
    { t: 60, type: 'game', phase: 'sold', itemNumber: 2, item: 'Thor', budgets: { creator: 94, cohost: 70 }, lineups: { creator: ['Hawkeye'], cohost: ['Thor'] } },
    { t: 62, type: 'game', phase: 'finished', itemNumber: 3, budgets: { creator: 94, cohost: 70 }, lineups: { creator: ['Hawkeye'], cohost: ['Thor'] } },
  ] as unknown as SessionEvent[];
  const game = gameItems(events)!;
  assert.equal(game.format, 'blind-auction');
  assert.deepEqual(game.items.map((item) => item.name), ['Hawkeye', 'Thor']);
  assert.equal(challengesOf(events)[0]!.resultSec, 60);
});

test('a ranking, which never says it is finished, has its result when its last item is placed; a list never solved has none', () => {
  const ranking = [
    { t: 4, type: 'game', format: 'blind-ranking', phase: 'intro', itemNumber: 0 },
    { t: 16, type: 'game', format: 'blind-ranking', phase: 'placing', itemNumber: 1, item: 'LeBron James' },
    { t: 26, type: 'game', format: 'blind-ranking', phase: 'placed', itemNumber: 1, item: 'LeBron James' },
    { t: 30, type: 'game', format: 'blind-ranking', phase: 'placing', itemNumber: 2, item: 'Kobe Bryant' },
    { t: 88.5, type: 'game', format: 'blind-ranking', phase: 'placed', itemNumber: 2, item: 'Kobe Bryant' },
  ] as unknown as SessionEvent[];
  assert.equal(challengesOf(ranking)[0]!.resultSec, 88.5);
  // 5718f1: the first list solved, the second stopped in.
  const lists = [
    { t: 13.3, type: 'game', format: 'top-ten', phase: 'guessing', guesser: 'creator', list: 'biggest states in America by size' },
    { t: 92.9, type: 'game', format: 'top-ten', phase: 'solved', guesser: 'creator', list: 'biggest states in America by size' },
    { t: 104.8, type: 'game', format: 'top-ten', phase: 'guessing', guesser: 'cohost', list: 'biggest cities in America by population' },
  ] as unknown as SessionEvent[];
  assert.deepEqual(challengesOf(lists).map((c) => c.resultSec), [92.9, null]);
});

test('Who Am I played both at once is cut a round at a time, from the cards going on to the guess and what is said after it', () => {
  // f77276: round 1 from the cards to Joel's "Am I Thanos?", round 2 stopped in when the session ended.
  const events = [
    who(0.7, 'intro', 0, null, [0, 0]),
    who(10.8, 'asking', 1, ['Thanos', 'Captain America'], [0, 0]),
    who(87.5, 'solved', 1, ['Thanos', 'Captain America'], [1, 0]),
    who(184.1, 'asking', 2, ['Ant-Man', 'Star-Lord'], [1, 0]),
  ] as unknown as SessionEvent[];
  const units = unitsOf([
    ['cohost', 11.5, 'Guess your Marvel character. Fewest questions wins.', 2.5],
    ['creator', 15, 'Am I a hero?', 1],
    ['cohost', 17, 'No.', 0.5],
    ['creator', 40, 'Can I fly?', 1],
    ['cohost', 42, 'Kind of.', 1],
    ['creator', 86, 'Am I Thanos?', 1.2],
    ['cohost', 87.6, 'Yes, you got it.', 1.2],
    ['creator', 89.5, 'Humans one, AI zero.', 1.5],
    ['cohost', 100, 'Next cards.', 1],
    ['creator', 185, 'Am I small?', 1],
    ['cohost', 186.5, 'Yes.', 0.5],
    ['creator', 190, 'Am I Ant-Man?', 1],
  ]);
  const rounds = roundShorts(units, events, 200);
  assert.equal(rounds.length, 1, 'the round the session stopped in is not a challenge');
  assert.equal(rounds[0]!.creatorCard, 'Thanos');
  assert.ok(rounds[0]!.startSec <= 11.5 && rounds[0]!.startSec >= 10, `starts at ${rounds[0]!.startSec}`);
  assert.ok(rounds[0]!.endSec >= 91 && rounds[0]!.endSec < 100, `ends at ${rounds[0]!.endSec}`);
});

test("a round's Short keeps the reaction being said where it would stop to its end, but never into the next round", () => {
  // fc1d12 round 2: Joel's "I was this close to eSports..." under Gremlin's "Called it.".
  const events = [
    who(111.8, 'asking', 2, ['Wii Sports', 'Rocket League'], [1, 0]),
    who(166.4, 'solved', 2, ['Wii Sports', 'Rocket League'], [1, 1]),
    who(190, 'asking', 3, ['Pac-Man', 'Skyrim'], [1, 1]),
  ] as unknown as SessionEvent[];
  const units = unitsOf([
    ['creator', 112, 'Am I a sports game?', 1.5],
    ['cohost', 114, 'Yes.', 0.5],
    ['creator', 130, 'Am I old?', 1],
    ['cohost', 140, 'Not really.', 1],
    ['cohost', 163.2, 'Am I Rocket League?', 1.5],
    ['creator', 165, 'Yes, damn, I was this close to Wii Sports, one more question away.', 9],
    ['cohost', 166.7, 'Called it.', 0.7],
    ['producer', 190.5, 'Round three.', 1],
  ]);
  const [round] = roundShorts(units, events, 200);
  assert.ok(round && round.endSec >= 174, `ends at ${round?.endSec}`);
  assert.ok(round.endSec < 189.5);
});

test("a whole game's tight cut ends on the closing exchange the whole game ends on, not a question with its answer left out", () => {
  // 41a022: the tight cut ended on Gremlin's "Okay, the reader's asking, who built it better?".
  const items = ['A generator', 'A doctor', 'Canned food'];
  const events: SessionEvent[] = [];
  const lines: Line[] = [];
  items.forEach((item, n) => {
    const at = 10 + n * 40;
    events.push({ t: at, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: n + 1, item } as unknown as SessionEvent);
    events.push({ t: at + 25, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: n + 1, item } as unknown as SessionEvent);
    events.push({ t: at, type: 'reader', text: `Next: ${item}.` } as unknown as SessionEvent);
    lines.push(['producer', at, `Next: ${item}.`, 1.5], ['creator', at + 5, 'Five dollars.', 1], ['cohost', at + 10, 'Ten dollars.', 1], ['creator', at + 20, 'Twelve.', 1], ['cohost', at + 27, "That's a steal for you.", 1.5]);
  });
  events.push({ t: 131, type: 'game', format: 'blind-auction', phase: 'finished', itemNumber: 4 } as unknown as SessionEvent);
  events.push({ t: 131, type: 'reader', text: "That's the auction. Who built it better?" } as unknown as SessionEvent);
  lines.push(
    ['producer', 131, "That's the auction. Who built it better?", 1.5],
    ['cohost', 133, "Okay, the reader's asking, who built it better?", 2],
    ['creator', 135.5, 'I did, I have a doctor.', 2],
    ['cohost', 138, "Doctor's good, Joel. I'll give you that.", 2],
  );
  const units = unitsOf(lines);
  const plan = planWholeGame(units, events)!;
  const last = units[plan.kept.at(-1)!]!;
  assert.ok(!last.text.endsWith('?'), `ends on "${last.text}"`);
  assert.equal(plan.kept.at(-1), shortSpan(units, events)!.last, 'it ends where the whole game ends');
  assert.ok(plan.kept.includes(units.findIndex((unit) => unit.text === 'I did, I have a doctor.')), "Joel's answer is in");
});

test('a session with no Short says when its game never reached a result', () => {
  // b7c11c: Guess the Number, one guessing phase and no result.
  const events = [
    { t: 2.7, type: 'game', format: 'guess-number', phase: 'intro' },
    { t: 12.7, type: 'game', format: 'guess-number', phase: 'guessing', round: 1 },
    { t: 163.7, type: 'game', format: 'guess-number', phase: 'guessing', round: 1 },
  ] as unknown as SessionEvent[];
  assert.match(noShorts(false, events), /never reached a result, so it has no complete challenge in it/);
});
