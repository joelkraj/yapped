import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelChooser, type WindowInput } from '../src/editing/long-select.js';
import type { LlmProvider } from '../src/llm/llm.js';
import { proposedShorts, reviewVerdict, sentenceRanges, withVerdict, type Unit } from '../src/render/moments.js';

const quiet = () => {
  const lines: string[] = [];
  return { lines, log: (line: string) => lines.push(line) };
};

test("a picker's ranges keep what is a sentence range and leave out the rest, saying why", () => {
  const { lines, log } = quiet();
  assert.deepEqual(sentenceRanges([[2, 4], [6, '7'], [1, 'x'], 'nine', [30, 40], { for: 3 }, 5, [8, 3]], 20, 'cut', log), [[2, 4], [6, 7], [5, 5], [3, 8]]);
  assert.equal(lines.length, 4, lines.join('\n'));
  // One pair on its own, and a range reaching past the end, cut back to it.
  assert.deepEqual(sentenceRanges([3, 7], 20, 'cut', log), [[3, 7]]);
  assert.deepEqual(sentenceRanges([[15, 25]], 20, 'cut', log), [[15, 19]]);
  // Nothing at all is no range and nothing to say.
  const before = lines.length;
  assert.deepEqual(sentenceRanges(undefined, 20, 'cut', log), []);
  assert.deepEqual(sentenceRanges(null, 20, 'cut', log), []);
  assert.equal(lines.length, before);
});

test('one malformed proposal is left out and the others are kept', () => {
  // b5596f (5 Dec): one proposal's ranges were not a list of pairs, the step threw, and every Short the
  // paid answer proposed was lost.
  const { lines, log } = quiet();
  const answer = {
    shorts: [
      { title: 'Good one', stake: 'Who wins', why: 'it lands', strategy: 'complete-challenge', ranges: [[0, 3]] },
      { title: 'Broken', ranges: { for: [1, 2] } },
      'not a short',
      { title: 'No ranges' },
      { title: 42, ranges: [[5, 6], [7, 'eight']], strategy: 'a new kind' },
    ],
  };
  const shorts = proposedShorts(answer, 10, log);
  assert.deepEqual(shorts.map((short) => short.title), ['Good one', '42']);
  assert.equal(shorts[0]!.strategy, 'complete-challenge');
  assert.equal(shorts[1]!.strategy, undefined);
  assert.deepEqual(shorts[1]!.ranges, [[5, 6]]);
  assert.ok(lines.some((line) => /Broken/.test(line)) && lines.some((line) => /No ranges/.test(line)) && lines.some((line) => /not a Short/.test(line)), lines.join('\n'));
  // Shorts that are not a list are none, said so; no shorts at all is none, said nothing.
  assert.deepEqual(proposedShorts({ shorts: { for: 1 } }, 10, log), []);
  assert.deepEqual(proposedShorts({}, 10, log), []);
  assert.deepEqual(proposedShorts(null, 10, log), []);
});

test("a reviewer's verdict keeps what is usable", () => {
  const { lines, log } = quiet();
  const verdict = reviewVerdict({ hook: 7, payoff: '8', clarity: 'great', conflict: 14, premise: 6, end_at: 'later', setup: [2, 'x'], drop: 5, post: 'true', note: 7 }, 20, 'cut', log)!;
  assert.equal(verdict.hook, 7);
  assert.equal(verdict.payoff, 8);
  assert.equal(verdict.clarity, 0);
  assert.equal(verdict.conflict, 0);
  assert.equal(verdict.premise, 6);
  assert.equal(verdict.coherent, undefined);
  assert.equal(verdict.endAt, null);
  assert.equal(verdict.setup, null);
  assert.deepEqual(verdict.drop, [[5, 5]]);
  assert.equal(verdict.post, true);
  assert.equal(verdict.note, '');
  assert.ok(lines.length >= 4, lines.join('\n'));
  // Not an object at all is no verdict.
  assert.equal(reviewVerdict('fine', 20, 'cut', log), null);
  assert.equal(reviewVerdict([1, 2], 20, 'cut', log), null);
  // A drop given as a list with a bad entry keeps the good ones.
  assert.deepEqual(reviewVerdict({ drop: [[3, 4], ['a', 'b'], [30, 31]] }, 20, 'cut', log)!.drop, [[3, 4]]);
});

test("a verdict's changes are made to the cut", () => {
  const verdict = { hook: 7, payoff: 7, clarity: 7, conflict: 7, endAt: 8, setup: [2, 3] as [number, number], drop: [[5, 5]] as [number, number][], post: true, note: '' };
  assert.deepEqual(withVerdict([4, 5, 6, 7, 8, 9, 10], verdict).sort((a, b) => a - b), [2, 3, 4, 6, 7, 8]);
  // A setup from after the cut's start, or a long one, is no setup.
  assert.deepEqual(withVerdict([4, 5], { ...verdict, endAt: null, drop: [], setup: [0, 9] }).sort((a, b) => a - b), [4, 5]);
});

test("a long show's window keeps the picker's strategy, and a malformed proposal costs only itself", async () => {
  const units: Unit[] = Array.from({ length: 12 }, (_, i) => ({ speaker: i % 2 ? 'cohost' : 'creator', startSec: i * 3, endSec: i * 3 + 2.5, text: `Line ${i} is here.` }));
  const answers = [
    JSON.stringify({ shorts: [{ title: 'Bad', ranges: 'everything' }, { title: 'The challenge', stake: 'Can he', why: 'it is whole', strategy: 'extended-challenge', ranges: [[0, 5]] }] }),
    JSON.stringify({ hook: 8, payoff: 8, clarity: 8, conflict: 8, premise: 8, coherent: 8, end_at: null, setup: null, drop: 'none', post: true, note: 'fine' }),
  ];
  const llm: LlmProvider = { name: 'test', complete: async () => ({ text: answers.shift() ?? '{}', firstTokenMs: 0, totalMs: 0, costUsd: 0 }) };
  const input = {
    index: { title: 'Show' },
    segment: { title: 'Part one', kind: 'game', windows: [{}] },
    window: { id: 'w1', n: 1, startSec: 0 },
    units,
    context: [],
    notes: [],
    happened: [],
    marked: units.map(() => false),
    names: { creator: 'Joel', cohost: 'Gremlin' },
    channel: 'main',
  } as unknown as WindowInput;
  const proposals = await modelChooser(llm)(input);
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0]!.title, 'The challenge');
  assert.equal(proposals[0]!.strategy, 'extended-challenge');
  assert.ok(proposals[0]!.units.includes(0) && proposals[0]!.units.includes(5));
});
