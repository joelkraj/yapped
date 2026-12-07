import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionEvent } from '../src/render/autoedit.js';
import { HOUSEKEEPING, repair, setOrCallTalk, withVerdict, type Moment, type ReviewVerdict, type Unit } from '../src/render/moments.js';
import { planFullGame, withContext } from '../src/render/whole-game.js';

// Joel, 2026-12-07: "a lot of words are cut out and the picks are not cohesive and full ... we cut context
// that made the game and banter work". A picked moment is one stretch with what it needs before it.

type Line = [Unit['speaker'], number, string, number?];
const unitsOf = (lines: Line[]): Unit[] => lines.map(([speaker, at, text, sec = 1.2]) => ({ speaker, startSec: at, endSec: at + sec, text })).sort((a, b) => a.startSec - b.startSec);
const momentOf = (units: Unit[], kept: number[]): Moment => ({ id: 'm', title: 'A moment', stake: '', why: '', units: kept, beats: kept.map((i) => ({ startSec: units[i]!.startSec - 0.1, endSec: units[i]!.endSec + 0.2 })) });
const textOf = (units: Unit[], kept: number[]) => kept.map((i) => units[i]!.text);
const noEvents = [] as SessionEvent[];

/** f77276 at about 410 s: Gremlin's guess, Joel's "No.", his own guess, and the argument after it. */
function argument() {
  return unitsOf([
    ['creator', 398, 'This is taking forever, man.', 1.4],
    ['cohost', 406, 'Am I Thanos?', 0.9],
    ['creator', 407.6, 'No.', 0.4],
    ['creator', 408.5, 'Am I Black Widow?', 1.1],
    ['cohost', 410.2, 'Yes. You finally got one.', 1.6],
    ['creator', 412.5, 'Yeah.', 0.4],
    ['creator', 415.6, 'Hold on, can you hear me? My mic cut out.', 2],
    ['creator', 418, 'Three to nothing, I am just better than you.', 2.2],
    ['cohost', 421, 'You got lucky three times in a row.', 1.8],
    ['creator', 423.5, 'Lucky? Admit it.', 1.2],
    ['cohost', 425.5, 'Never. It was luck.', 1.4],
  ]);
}

test('withContext puts back every line between the first and the last kept, apart from talk about the set', () => {
  const units = argument();
  // The picker kept "No.", Joel's guess and the end of the argument, and skipped the rest.
  const kept = [2, 3, 10];
  const out = withContext(momentOf(units, kept), units, noEvents, 500);
  const said = textOf(units, out.units);
  for (const text of ['Yes. You finally got one.', 'Yeah.', 'Three to nothing, I am just better than you.', 'You got lucky three times in a row.', 'Lucky? Admit it.']) assert.ok(said.includes(text), text);
  assert.ok(!said.includes('Hold on, can you hear me? My mic cut out.'), 'the mic check stays out');
  assert.deepEqual(out.context!.restored.map((i) => units[i]!.text), ['Yes. You finally got one.', 'Yeah.', 'Three to nothing, I am just better than you.', 'You got lucky three times in a row.', 'Lucky? Admit it.']);
  // Its beats hold every kept line, and none of the mic check.
  const inBeats = (unit: Unit) => out.beats.some((beat) => beat.startSec <= unit.startSec && beat.endSec >= unit.endSec);
  for (const i of out.units) assert.ok(inBeats(units[i]!), units[i]!.text);
  assert.ok(!out.beats.some((beat) => beat.startSec < units[6]!.endSec - 0.1 && beat.endSec > units[6]!.startSec + 0.1), 'the mic check is not in a beat');
});

test('a moment opening on an answer opens on the question it answers', () => {
  const units = argument();
  const out = withContext(momentOf(units, [2, 3, 4]), units, noEvents, 500);
  assert.equal(units[out.units[0]!]!.text, 'Am I Thanos?');
  assert.deepEqual(out.context!.opened.map((i) => units[i]!.text), ['Am I Thanos?']);
  // ...and not further back than that: "This is taking forever" is no question, and eight seconds before.
  assert.ok(!textOf(units, out.units).includes('This is taking forever, man.'));
});

test('a moment opening on a guess said straight after its own bare answer opens on the question that answer answers (f77276, 2026-12-07 review)', () => {
  // The real pick opened on Joel's "Am I Black Widow?", 0.3 s after his "No." to Gremlin's "Am I Thanos?";
  // the edit took the "No." in and the Short opened on it without the question.
  const units = unitsOf([
    ['cohost', 402.56, 'No.', 0.3],
    ['cohost', 403.32, 'Am I human?', 0.76],
    ['creator', 406.19, 'No.', 0.18],
    ['creator', 407.13, 'Am I Hawkeye?', 0.76],
    ['cohost', 410.06, 'No.', 0.28],
    ['cohost', 410.8, 'Am I Thanos?', 0.98],
    ['creator', 412.43, 'No.', 0.14],
    ['creator', 412.91, 'Am I Black Widow?', 1.42],
    ['cohost', 416.98, 'Yes.', 0.36],
    ['cohost', 417.68, 'You got really lucky with that guess.', 1.8],
  ]);
  const out = withContext(momentOf(units, [7, 8, 9]), units, noEvents, 500);
  assert.deepEqual(textOf(units, out.units).slice(0, 3), ['Am I Thanos?', 'No.', 'Am I Black Widow?']);
  assert.deepEqual(out.context!.opened.map((i) => units[i]!.text), ['Am I Thanos?', 'No.']);
  // ...and no further: Gremlin's "No." before "Am I Thanos?" answers a question asked 2.2 s before it.
  assert.ok(!textOf(units, out.units).includes('Am I Hawkeye?'));
});

test("a reaction keeps the reader's line it reacts to, and a moment in an item opens on that item's read", () => {
  // b6e509: "Two dollars." kept without "$3?" and the lasagne read.
  const units = unitsOf([
    ['producer', 100.2, 'Next: A homemade lasagne.', 1.6],
    ['cohost', 103, 'Three.', 0.4],
    ['creator', 108, 'Lasagne is my thing, honestly.', 1.4],
    ['cohost', 114, 'That lasagne is going to be cold by the time it gets to you.', 3],
    ['creator', 118, 'Two dollars.', 0.6],
    ['cohost', 119.5, 'Fine, have it, it is yours.', 1.5],
  ]);
  const events = [
    { t: 60, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: 1, item: 'A teddy bear' },
    { t: 70, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 1, item: 'A teddy bear' },
    { t: 100, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: 2, item: 'A homemade lasagne' },
    { t: 121, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 2, item: 'A homemade lasagne' },
    { t: 140, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: 3, item: 'A sword' },
  ] as unknown as SessionEvent[];
  const out = withContext(momentOf(units, [4, 5]), units, events, 200);
  assert.equal(units[out.units[0]!]!.text, 'Next: A homemade lasagne.', textOf(units, out.units).join(' | '));
  assert.equal(out.units.length, 6);

  // With no game item around it, a reader's line within six seconds is still put in.
  const plain = unitsOf([['producer', 10, 'Now: who would win in a fight?', 2], ['creator', 15, 'Obviously me, no question.', 1.5], ['cohost', 17, 'You would not last a minute.', 1.6]]);
  assert.equal(withContext(momentOf(plain, [1, 2]), plain, noEvents, 60).units[0], 0);
});

test('a moment the item read is more than thirty seconds before does not reach back to it', () => {
  const units = unitsOf([
    ['producer', 100.2, 'Next: A homemade lasagne.', 1.6],
    ['cohost', 110, 'Three.', 0.4],
    ['creator', 140, 'I just love that dish so much, man.', 2],
    ['cohost', 143, 'You love every dish.', 1.2],
  ]);
  const events = [
    { t: 100, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: 1, item: 'A homemade lasagne' },
    { t: 150, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 1, item: 'A homemade lasagne' },
  ] as unknown as SessionEvent[];
  const out = withContext(momentOf(units, [2, 3]), units, events, 200);
  assert.equal(units[out.units[0]!]!.text, 'I just love that dish so much, man.');
});

test('a moment that would run past three minutes with its context is flagged, never cut short', () => {
  const lines: Line[] = [];
  for (let k = 0; k < 80; k++) lines.push([k % 2 ? 'cohost' : 'creator', k * 2.5, `Line number ${k} of a very long argument.`, 2.2]);
  const units = unitsOf(lines);
  const out = withContext(momentOf(units, [0, 79]), units, noEvents, 300);
  assert.equal(out.units.length, 80, 'every line is in it');
  assert.ok(out.context!.tooLong, `plays ${out.context!.playedSec} s`);
  assert.ok(out.context!.playedSec > 175);
  const short = withContext(momentOf(units, [0, 10]), units, noEvents, 300);
  assert.equal(short.context!.tooLong, false);
});

test("the reviewer's drop takes out only talk about the set; its end and setup keep the words", () => {
  const units = argument();
  const kept = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const verdict: ReviewVerdict = { hook: 8, payoff: 8, clarity: 8, conflict: 8, endAt: null, setup: null, drop: [[5, 5], [6, 6]], post: true, note: '' };
  const out = withVerdict(kept, verdict, { units }).sort((a, b) => a - b);
  assert.ok(out.includes(5), '"Yeah." is dialogue and stays');
  assert.ok(!out.includes(6), 'the mic check goes');
  // An end that would cut away the answer to the line it ends on is not made.
  assert.deepEqual(withVerdict(kept, { ...verdict, drop: [], endAt: 1 }, { units }).sort((a, b) => a - b), kept);
  // Nor one that would cut away a game result after it.
  assert.deepEqual(withVerdict(kept, { ...verdict, drop: [], endAt: 8 }, { units, results: [424] }).sort((a, b) => a - b), kept);
  // One that cuts nothing of that is made.
  assert.deepEqual(withVerdict(kept, { ...verdict, drop: [], endAt: 8 }, { units }).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
  // A setup is put back however long it is.
  const long = withVerdict([9, 10], { ...verdict, drop: [], setup: [0, 8] }, { units }).sort((a, b) => a - b);
  assert.equal(long.length, 11);
  // A long recording's windows keep the rule before.
  assert.ok(!withVerdict(kept, verdict).includes(5));
});

test('repair keeps a "Yeah." and a bare answer inside a pick, and trims only its ends', () => {
  const units = argument();
  // The picker skipped "Yeah." (and the mic check) between its lines.
  const out = repair(units, [3, 4, 7, 8], { keepInside: true });
  assert.deepEqual(out, [3, 4, 5, 7, 8], textOf(units, out).join(' | '));
  // Opening on a grunt or a bare answer to nothing still is not allowed.
  assert.deepEqual(repair(units, [5, 7, 8], { keepInside: true }), [7, 8]);
});

test('false housekeeping: "Deal." as an answer, a move under set talk, and banter about a dead connection are kept', () => {
  assert.ok(!HOUSEKEEPING.test('Deal.'));
  assert.ok(!HOUSEKEEPING.test('Deal, take it for five.'));
  assert.ok(HOUSEKEEPING.test('Deal the new cards already.'));
  assert.ok(HOUSEKEEPING.test("Let's do a new deal."));
  const units = unitsOf([
    ['creator', 10, 'Note for the developer, the mic glitches every round.', 6],
    ['cohost', 11, 'Five.', 0.5],
    ['cohost', 12.5, 'Go ahead, I am listening.', 1.2],
    ['cohost', 20, "Fine, Joel, I'll be the guy who sits in the dark with a dead connection.", 3],
    ['creator', 24, 'Hello?', 0.5],
    ['creator', 25, 'Are you there?', 0.8],
  ]);
  const off = setOrCallTalk(units).map((i) => units[i]!.text);
  assert.ok(off.includes('Note for the developer, the mic glitches every round.'));
  assert.ok(!off.includes('Five.'), 'a bid said under set talk is the game');
  assert.ok(off.includes('Go ahead, I am listening.'), 'an answer said under it goes with it');
  assert.ok(!off.some((text) => /dead connection/.test(text)), 'banter that only sounds like set talk stays');
  assert.ok(off.includes('Hello?') && off.includes('Are you there?'));
});

test('a whole game keeps its filler and "next one" lines: only set and call talk goes', () => {
  const events = [{ t: 1, type: 'game', format: 'blind-ranking', phase: 'intro', itemNumber: 0 }] as Record<string, unknown>[];
  const lines: Line[] = [];
  ['A', 'B', 'C'].forEach((name, n) => {
    const t = 5 + n * 20;
    events.push({ t, type: 'game', format: 'blind-ranking', phase: 'placing', itemNumber: n + 1, item: name });
    lines.push(['producer', t + 0.2, `Next: ${name}.`, 1], ['cohost', t + 2, 'Five.', 0.4], ['creator', t + 3, 'Okay.', 0.4], ['creator', t + 4, 'Next one.', 0.6]);
    events.push({ t: t + 5, type: 'game', format: 'blind-ranking', phase: 'placed', itemNumber: n + 1, item: name });
    lines.push(['cohost', t + 6, 'Way too high, Joel.', 1]);
  });
  const units = unitsOf(lines);
  const plan = planFullGame(units, events as unknown as SessionEvent[], Infinity)!;
  const said = textOf(units, plan.kept);
  assert.equal(said.filter((text) => text === 'Okay.').length, 3);
  assert.ok(said.includes('Next one.'));
});
