import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { SessionEvent } from '../src/render/autoedit.js';
import type { Unit } from '../src/render/moments.js';

// The modules read where the projects are when they are loaded, so a temporary folder is set first.
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-cut-review-'));
const { challengeIn, planFullGame, planWholeGame, roundShorts, shortSpan, withoutLines } = await import('../src/render/whole-game.js');
const { resultAt, sentencesOf, wholeSentences, withoutSlivers } = await import('../src/render/autoedit.js');

// The 5 Dec review of the cut planning: each case is shaped like the real one it names.

type Line = [Unit['speaker'], number, string, number?];
const unitsOf = (lines: Line[]): Unit[] => lines.map(([speaker, at, text, sec = 1.2]) => ({ speaker, startSec: at, endSec: at + sec, text })).sort((a, b) => a.startSec - b.startSec);
const who = (t: number, phase: string, round: number, cards: [string, string] | null, score: [number, number]) => ({ t, type: 'game', format: 'who-am-i', phase, round, cards: cards ? { creator: cards[0], cohost: cards[1] } : null, score: { creator: score[0], cohost: score[1] } });
const word = (speaker: string, startSec: number, endSec: number, text: string) => ({ speaker, startSec, endSec, text });

test("a round's Short never ends on a question answered straight after, nor on asking for the next round", () => {
  // f77276 round 1: "how can Thanos fly?" and Gremlin's "He has the Gauntlet. He doesn't need wings."
  const events = [
    who(10.8, 'asking', 1, ['Thanos', 'Captain America'], [0, 0]),
    who(87.5, 'solved', 1, ['Thanos', 'Captain America'], [1, 0]),
    who(184.1, 'asking', 2, ['Ant-Man', 'Star-Lord'], [1, 0]),
    who(262.5, 'solved', 2, ['Ant-Man', 'Star-Lord'], [2, 0]),
    who(300, 'asking', 3, ['Hulk', 'Groot'], [2, 0]),
  ] as unknown as SessionEvent[];
  const units = unitsOf([
    ['creator', 15, 'Am I a hero?', 1],
    ['cohost', 17, 'No.', 0.5],
    ['creator', 40, 'Can I fly?', 1],
    ['cohost', 42, 'Yes.', 0.5],
    ['creator', 84.67, 'Am I Thanos?', 1.08],
    ['cohost', 88.4, 'Yes.', 0.46],
    ['cohost', 89.14, 'You took forever to guess that.', 1.76],
    ['creator', 90.87, 'How can Thanos fly?', 1.52],
    ['cohost', 93.9, 'He has the Gauntlet.', 0.78],
    ['cohost', 95, "He doesn't need wings.", 1.18],
    ['creator', 185, 'Am I small?', 1],
    ['cohost', 186.5, 'Yes.', 0.5],
    ['creator', 260, 'Am I Ant-Man?', 1],
    ['cohost', 262.8, 'Yes.', 0.46],
    ['creator', 264.99, 'Oh, humans two, AI zero.', 2.54],
    ['creator', 267.85, 'How do you feel about that, Gremlin?', 1.74],
    ['cohost', 271.52, 'Lucky.', 0.4],
    ['cohost', 272.34, 'Deal the new cards already.', 1.22],
  ]);
  const [one, two] = roundShorts(units, events, 400);
  assert.ok(one && one.endSec >= 96.18, `round 1 ends at ${one?.endSec}, before the answer`);
  assert.ok(two && two.endSec >= 271.92 && two.endSec < 272.34, `round 2 ends at ${two?.endSec}: on "Lucky.", not on the question or asking for new cards`);
});

test("a round's Short leaves out asking for the next round and the word said into it", () => {
  // e1f767 round 1: "It took you so many questions..." then "All right, man." "Next one."
  const events = [
    who(5, 'asking', 1, ['Iron Man', 'Hulk'], [0, 0]),
    who(55, 'solved', 1, ['Iron Man', 'Hulk'], [1, 0]),
    who(60.7, 'asking', 2, ['Thor', 'Thanos'], [1, 0]),
  ] as unknown as SessionEvent[];
  const units = unitsOf([
    ['creator', 6, 'Am I a hero?', 1],
    ['cohost', 8, 'Yes.', 0.5],
    ['creator', 30, 'Am I rich?', 1],
    ['cohost', 32, 'Yes.', 0.5],
    ['creator', 52.08, 'Am I Iron Man?', 0.72],
    ['cohost', 54.86, 'Yes.', 0.44],
    ['cohost', 55.7, 'It took you so many questions that it should not even count.', 2.62],
    ['creator', 59.42, 'All right, man.', 0.46],
    ['creator', 60.32, 'Next one.', 0.38],
  ]);
  const [one] = roundShorts(units, events, 200);
  assert.ok(one && one.endSec >= 58.32 && one.endSec < 59.42, `ends at ${one?.endSec}`);
});

test("a ranking's tight cut ends on the closing exchange and the sign-off the whole game ends on", () => {
  // 13dad1: no 'finished' event; the whole game ends on "Good game, my list is still right!" 40 s later.
  const names = ['MrBeast', 'PewDiePie', 'Mark Rober'];
  const events: SessionEvent[] = [];
  const lines: Line[] = [];
  names.forEach((item, n) => {
    const at = 10 + n * 40;
    events.push({ t: at, type: 'game', format: 'blind-ranking', phase: 'placing', itemNumber: n + 1, item } as unknown as SessionEvent);
    events.push({ t: at + 25, type: 'game', format: 'blind-ranking', phase: 'placed', itemNumber: n + 1, item } as unknown as SessionEvent);
    lines.push(['producer', at, `Next: ${item}.`, 1.5], ['creator', at + 5, 'One.', 0.6], ['cohost', at + 10, 'Three.', 0.6], ['creator', at + 27, 'That is a steal for you.', 1.5]);
  });
  lines.push(
    ['cohost', 119, 'Two? My list is still right.', 2],
    ['creator', 122, 'Nah, I think I have a better list than you.', 2.4],
    ['creator', 124.6, 'Mark Rober is nice and all, and he entertained a lot of people.', 5],
    ['creator', 140, 'Anyway what do you want to play.', 2],
    ['creator', 160, 'Good game.', 0.8],
    ['creator', 161, 'My list is still right!', 1.5],
  );
  const units = unitsOf(lines);
  const span = shortSpan(units, events)!;
  assert.ok(span.coda !== undefined, 'the whole game has its sign-off');
  const plan = planWholeGame(units, events)!;
  assert.ok(plan.ending.length > 0, 'the tight cut has an ending');
  assert.equal(plan.kept.at(-1), span.coda, 'it ends on the sign-off the whole game ends on');
  assert.ok(plan.kept.includes(span.last), 'with the closing exchange before it');
});

test('a whole game cut as one stretch leaves out talk for the developer, and keeps banter that only sounds like set talk', () => {
  const items = ['Food', 'Wi-Fi', 'A doctor'];
  const events: SessionEvent[] = [];
  const lines: Line[] = [];
  items.forEach((item, n) => {
    const at = 10 + n * 30;
    events.push({ t: at, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: n + 1, item } as unknown as SessionEvent);
    events.push({ t: at + 20, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: n + 1, item } as unknown as SessionEvent);
    lines.push(['producer', at, `Next: ${item}.`, 1.5], ['creator', at + 5, 'Five dollars.', 1], ['cohost', at + 10, 'Ten dollars.', 1]);
  });
  // 41a022 on the Wi-Fi: a joke with "connection" in it. f9340e: a note for the developer.
  lines.push(['cohost', 52, "Fine, Joel, I'll be the guy who sits in the dark with a dead connection.", 3]);
  lines.push(['creator', 86, 'You lost this one buddy and note for the developer, we got to look into a bug.', 3], ['cohost', 87, "Go ahead, I'm listening.", 1.2]);
  events.push({ t: 101, type: 'game', format: 'blind-auction', phase: 'finished', itemNumber: 4 } as unknown as SessionEvent);
  const units = unitsOf(lines);
  const plan = planFullGame(units, events)!;
  const joke = units.findIndex((unit) => unit.text.includes('dead connection'));
  const note = units.findIndex((unit) => unit.text.includes('developer'));
  assert.ok(plan.kept.includes(joke), 'the joke is kept');
  assert.ok(!plan.kept.includes(note) && plan.callTalk?.includes(note), 'the note is left out as set talk');
  const pieces = withoutLines(units, { startSec: 9.6, endSec: 102 }, plan.callTalk ?? []);
  assert.equal(pieces.length, 2);
  assert.ok(pieces[0]!.endSec <= 86 && pieces[1]!.startSec >= 89);
});

test('a heavily condensed pick of a round is a moment, not a complete challenge', () => {
  // e1f767: a model pick of round 2 (61.5 to 95 s) from 64.5 s with 76-84 and 86-92 left out.
  const challenges = [{ startSec: 61.5, resultSec: 95, label: 'round 2' }];
  const condensed = [{ startSec: 64.5, endSec: 70 }, { startSec: 72, endSec: 76 }, { startSec: 84, endSec: 86 }, { startSec: 92, endSec: 99.36 }];
  assert.equal(challengeIn(condensed, challenges), undefined);
  // The same round with its pauses taken out is still the challenge.
  assert.ok(challengeIn([{ startSec: 62, endSec: 80 }, { startSec: 81, endSec: 99 }], challenges));
});

test("a sale whose round the cut kept rings, even when the cut leaves out a long stretch round it", () => {
  // 41a022 tight: "I pass" kept to 39.84 s, the sale logged at 41.04 s, the cut back at 82 s.
  assert.equal(resultAt(41.04, [{ startSec: 17.1, endSec: 18.96 }, { startSec: 36.25, endSec: 39.84 }, { startSec: 82.03, endSec: 84.08 }], 9.5), 39.84 - 0.14);
  // b6e509 tight: "Take it for five" kept to 103.58 s, the sale at 142.05 s, the cut back at 144.09 s.
  assert.equal(resultAt(142.05, [{ startSec: 97.12, endSec: 103.58 }, { startSec: 144.09, endSec: 146.06 }], 90.18), 144.11);
  // A sale whose round the cut left out still does not ring (6b90ef's fog machine).
  assert.equal(resultAt(142.05, [{ startSec: 97.12, endSec: 103.58 }, { startSec: 144.09, endSec: 146.06 }], 120), null);
});

test("a fragment said under another speaker's kept line is never taken out with their words", () => {
  // f9340e tight: Joel's mumble under the reader's "Then a pizza delivery guy.", the rest of his sentence long.
  const words = [
    word('cohost', 303.51, 303.84, "I don't"), word('cohost', 303.84, 304.26, 'know why'), word('cohost', 304.26, 304.66, 'I said'), word('cohost', 304.98, 305.28, '12.'),
    word('cohost', 305.68, 305.82, 'Then'), word('cohost', 305.82, 306.06, 'a'), word('cohost', 306.06, 306.26, 'pizza'), word('cohost', 306.26, 306.64, 'delivery'), word('cohost', 306.7, 307.06, 'guy.'),
    word('creator', 305.45, 305.75, 'a'), word('creator', 305.75, 305.83, 'son'), word('creator', 305.85, 306.15, 'is'), word('creator', 306.41, 306.71, 'I'),
    ...Array.from({ length: 20 }, (_, k) => word('creator', 307.53 + k * 0.4, 307.53 + k * 0.4 + 0.35, 'more')),
  ];
  const reader = [{ startSec: 305.6, endSec: 307.1 }];
  // (Each of the kept fragment's words: "a son is I", the rest of Joel's sentence far longer than a fragment may be finished by.)
  const cuts = wholeSentences([{ startSec: 303.4, endSec: 307.2 }], sentencesOf(words, reader));
  const kept = (w: { startSec: number; endSec: number }) => cuts.some((cut) => (w.startSec + w.endSec) / 2 >= cut.startSec && (w.startSec + w.endSec) / 2 <= cut.endSec);
  assert.ok(words.filter((w) => w.speaker === 'cohost').every(kept), JSON.stringify(cuts));
});

test('a piece of a few frames with no word in it, apart from the rest, is left out', () => {
  const words = [word('cohost', 220, 222.9, 'Okay,'), word('cohost', 236.3, 236.73, 'fair')];
  const cuts = [{ startSec: 219.9, endSec: 222.96 }, { startSec: 236.15, endSec: 236.27 }, { startSec: 240.3, endSec: 241.71 }, { startSec: 241.72, endSec: 241.8 }];
  assert.deepEqual(withoutSlivers(cuts, words).map((cut) => cut.startSec), [219.9, 240.3, 241.72]);
});
