import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Cut, Timeline } from '@yapped/shared';
import type { SessionEvent } from '../src/render/autoedit.js';
import type { Unit } from '../src/render/moments.js';
import { asidesOf, chooseParts, fitGame, fitRound, playedFromLines, type PartFit, type RoundShort } from '../src/render/whole-game.js';

// Joel's verdict of 2026-12-07: "the picks are not cohesive and full ... the clips can run to 3 mins. we cut
// context that made the game and banter work". A game is now one Short when it fits, gives up whole
// exchanges between items before anything else, and is otherwise cut into parts of whole items.

type Line = [Unit['speaker'], number, string, number?];
const unitsOf = (lines: Line[]): Unit[] => lines.map(([speaker, at, text, sec = 1.2]) => ({ speaker, startSec: at, endSec: at + sec, text })).sort((a, b) => a.startSec - b.startSec);
const timeline = (durationSec: number) => ({ durationSec, tracks: [] }) as unknown as Timeline;
const ITEM_SEC = 40;

/**
 * An auction of `count` items, each: the read, two bids, sold, a reaction exchange, then (after a pause)
 * an aside between items whose length grows with the item, then the next read. A mic check before it,
 * "Yeah." inside it, a set-talk line in item 2, and an ending after the last sale.
 */
function auction(count: number) {
  const events: Record<string, unknown>[] = [{ t: 1, type: 'game', format: 'blind-auction', title: 'Build your bunker', phase: 'intro', itemNumber: 0 }];
  const lines: Line[] = [['creator', 2, 'Can you hear me now?', 1.2], ['cohost', 4, 'Loud and clear, Joel.', 1.2]];
  for (let n = 0; n < count; n++) {
    const t = 10 + n * ITEM_SEC;
    events.push({ t, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: n + 1, item: `Thing ${n + 1}` });
    lines.push(['producer', t + 0.2, n === 0 ? `First up: Thing ${n + 1}.` : `Next: Thing ${n + 1}.`, 1.2]);
    lines.push(['cohost', t + 2, 'Three.', 0.5], ['creator', t + 3, 'Yeah.', 0.4], ['creator', t + 4, 'Four.', 0.5]);
    events.push({ t: t + 6, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: n + 1, item: `Thing ${n + 1}` });
    lines.push(['cohost', t + 7, 'Damn it, I wanted that one badly.', 1.6], ['creator', t + 9, 'Too slow for me, buddy.', 1.4]);
    if (n === 1) lines.push(['creator', t + 12.5, 'Hold on, my mic is acting up again.', 1.6]);
    // Talk during the bidding, which is the item's own.
    lines.push(['cohost', t + 2.6, 'That thing is worth nothing to you at all.', 0.3], ['creator', t + 4.8, 'It is worth everything to me, I promise you that right now.', 0.9]);
    if (n < count - 1) {
      // The aside between this item and the next, after a pause: a line each, as long as item n says (2 + n s).
      lines.push(['creator', t + 20, `Talking about lunch again, part ${n + 1} of it.`, 1 + n / 2], ['cohost', t + 21.5 + n / 2, 'You always talk about lunch.', 1 + n / 2]);
    }
  }
  const end = 10 + (count - 1) * ITEM_SEC + 6;
  lines.push(['producer', end + 13, "That's the auction.", 1.2], ['cohost', end + 15, 'I still built the better bunker.', 1.6], ['creator', end + 17.2, 'No chance, mine wins easily.', 1.6]);
  events.push({ t: end + 12, type: 'game', format: 'blind-auction', phase: 'finished' });
  return { events: events as unknown as SessionEvent[], units: unitsOf(lines), durationSec: end + 40 };
}

const textOf = (units: Unit[], kept: number[]) => kept.map((i) => units[i]!.text);
/** How long beats play: every line inside them, at its length, and every pause between lines up to a second. */
const measure = (units: Unit[]) => playedFromLines(units);

test('a game under the limit is one Short, one stretch, keeping every line but the talk about the set', () => {
  const { events, units, durationSec } = auction(10);
  const parts = fitGame(units, events, measure(units), timeline(durationSec), { capSec: 1000 })!;
  assert.equal(parts.length, 1);
  const [whole] = parts;
  const said = textOf(units, whole!.kept);
  // (The game opens on the first read: the mic check before it is the call, not the video.)
  assert.equal(said[0], 'First up: Thing 1.');
  assert.ok(!said.includes('Hold on, my mic is acting up again.'), 'set talk goes');
  assert.equal(said.filter((text) => text === 'Yeah.').length, 10, 'a "Yeah." inside the game stays');
  assert.equal(said.filter((text) => /lunch/.test(text)).length, units.filter((unit) => /lunch/.test(unit.text)).length, 'the talk between items stays');
  assert.equal(whole!.dropped.length, 0);
  // One stretch: one beat, with only the set talk cut out of it.
  assert.equal(whole!.beats.length, 2);
});

test('a game over the limit gives up whole exchanges between items, and nothing from an item, the setup or the ending', () => {
  const { events, units, durationSec } = auction(6);
  const played = measure(units);
  const full = fitGame(units, events, played, timeline(durationSec), { capSec: 1000 })![0]!;
  const asides = asidesOf(units, events).filter((aside) => aside.droppable);
  assert.equal(asides.length, 5, 'one aside after each item but the last');
  const longest = [...asides].sort((a, b) => b.endSec - b.startSec - (a.endSec - a.startSec));
  // Room for the game without its two longest asides, not without one.
  const cap = full.playedSec - (longest[0]!.endSec - longest[0]!.startSec) - (longest[1]!.endSec - longest[1]!.startSec) + 1;
  const parts = fitGame(units, events, played, timeline(durationSec), { capSec: cap })!;
  assert.equal(parts.length, 1, 'it still fits as one Short');
  const [one] = parts;
  assert.ok(one!.playedSec <= cap);
  // Two exchanges, each whole (which two is pinned below: the fewest words that make it fit).
  assert.equal(one!.dropped.length, 2);
  for (const lines of one!.dropped) assert.ok(asides.some((aside) => aside.lines.join() === lines.join()), 'a whole exchange');
  const said = textOf(units, one!.kept);
  for (const text of ['First up: Thing 1.', 'Three.', 'Four.', 'Damn it, I wanted that one badly.', 'Too slow for me, buddy.', "That's the auction.", 'No chance, mine wins easily.']) assert.ok(said.includes(text), text);
  assert.equal(said.filter((text) => text === 'Four.').length, 6, 'every move stays');
  assert.equal(said.filter((text) => /^(First up|Next):/.test(text)).length, 6, 'every read stays');
});

test('a game still over the limit is cut into the fewest parts of whole items, as even as they can be', () => {
  const { events, units, durationSec } = auction(7);
  const played = measure(units);
  const full = fitGame(units, events, played, timeline(durationSec), { capSec: 1000 })![0]!;
  const cap = full.playedSec * 0.6;
  const parts = fitGame(units, events, played, timeline(durationSec), { capSec: cap })!;
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.map((part) => [part.from, part.to]), [[0, parts[0]!.to], [parts[0]!.to + 1, 6]]);
  for (const part of parts) assert.ok(part.playedSec <= cap, `${part.playedSec} > ${cap}`);
  // (Which of the two-part splits is chosen is pinned below, on chooseParts.)
  // Part 2 opens on its first item's read, and the last part runs to the game's real ending.
  const second = textOf(units, parts[1]!.kept);
  assert.equal(second[0], `Next: Thing ${parts[1]!.from + 1}.`);
  const read = units.findIndex((unit) => unit.text === `Next: Thing ${parts[1]!.from + 1}.`);
  assert.ok(parts[1]!.beats[0]!.startSec <= units[read]!.startSec && parts[1]!.beats[0]!.startSec > units[read - 1]!.endSec, 'it starts just before the read, never in the line before');
  assert.ok(second.includes("That's the auction.") && second.at(-1) === 'No chance, mine wins easily.');
  // Part 1 opens with the setup and ends on the talk after its last item, which fits in it.
  const first = textOf(units, parts[0]!.kept);
  assert.equal(first[0], 'First up: Thing 1.');
  assert.equal(first.at(-1), 'You always talk about lunch.');
  assert.equal(parts[0]!.dropped.length, 0);
  // Every item is in one part or the other, whole.
  assert.equal([...first, ...second].filter((text) => text === 'Four.').length, 7);
});

test('of the splits with the fewest parts, the one whose longest part is shortest is chosen', () => {
  // Five items playing 10, 10, 10, 10, 40 s: two parts, and [0-3 | 4] (40, 40) beats [0-2 | 3-4] (30, 50).
  const sec = [10, 10, 10, 10, 40];
  const fit = (from: number, to: number): PartFit => {
    const playedSec = sec.slice(from, to + 1).reduce((a, b) => a + b, 0);
    return { from, to, beats: [] as Cut[], kept: [], dropped: [], playedSec, fits: playedSec <= 50 };
  };
  const parts = chooseParts(5, fit)!;
  assert.deepEqual(parts.map((part) => [part.from, part.to]), [[0, 3], [4, 4]]);
  // And never more parts than it needs: three only when two do not fit (10, 10, 10, 10, 30 s in 30 s parts).
  const short = [10, 10, 10, 10, 30];
  const three = chooseParts(5, (from, to) => {
    const playedSec = short.slice(from, to + 1).reduce((a, b) => a + b, 0);
    return { from, to, beats: [] as Cut[], kept: [], dropped: [], playedSec, fits: playedSec <= 30 };
  })!;
  assert.equal(three.length, 3);
  assert.ok(three.every((part) => part.playedSec <= 30));
  // None when one item alone is over.
  assert.equal(chooseParts(5, (from, to) => ({ ...fit(from, to), fits: fit(from, to).playedSec <= 20 })), null);
});

test('a round over the limit is cut into parts of whole questions, not left without a Short', () => {
  // fc1d12 round 3 played 262 s from its start to its result.
  const lines: Line[] = [['cohost', 1, 'Guess your video game. Fewest questions wins.', 2.5]];
  for (let k = 0; k < 12; k++) {
    const t = 5 + k * 20;
    lines.push(['creator', t, `Am I game number ${k + 1}?`, 1.5], ['cohost', t + 2, 'No, not even close.', 1.2]);
    lines.push(['creator', t + 6, 'Okay this is getting long, I think I know it.', 2.5], ['cohost', t + 9, 'You do not know it at all.', 2]);
  }
  lines.push(['creator', 250, 'Am I Pac-Man?', 1.2], ['cohost', 251.5, 'Yes, finally, Pac-Man.', 1.5]);
  const units = unitsOf(lines);
  const round: RoundShort = { id: 'round-3', label: 'Round 3', startSec: 0.5, endSec: 254, units: units.map((_, i) => i), creatorCard: 'Pac-Man', cohostCard: 'Skyrim' };
  const played = measure(units);
  const whole = played([{ startSec: round.startSec, endSec: round.endSec }]);
  const parts = fitRound(units, round, played, 300, whole * 0.55)!;
  assert.ok(parts && parts.length >= 2, 'it is cut into parts');
  for (const part of parts) assert.ok(part.playedSec <= whole * 0.55);
  const said = parts.flatMap((part) => textOf(units, part.kept));
  // Every question and its answer is in a part.
  for (const unit of units.filter((each) => /\?$/.test(each.text))) assert.ok(said.includes(unit.text), unit.text);
  assert.equal(said.filter((text) => text === 'No, not even close.').length, 12);
  assert.equal(textOf(units, parts.at(-1)!.kept).at(-1), 'Yes, finally, Pac-Man.');
  // Each later part opens on a question.
  for (const part of parts.slice(1)) assert.match(textOf(units, part.kept)[0]!, /\?$/);
});

/** Every line from the game's first read to its end that is in no part and was not given up as a whole exchange or as set talk. */
function inNoPart(units: Unit[], parts: PartFit[]) {
  const kept = new Set(parts.flatMap((part) => [...part.kept, ...part.dropped.flat()]));
  const from = units.findIndex((unit) => unit.text === 'First up: Thing 1.');
  return units.map((unit, i) => ({ unit, i })).filter(({ unit, i }) => i >= from && !kept.has(i) && !/mic is acting up/.test(unit.text)).map(({ unit }) => unit.text);
}

test('nothing said between two parts is left out of both (2026-12-07 review: 13dad1 lost its whole Jake Paul argument there)', () => {
  const { events, units, durationSec } = auction(7);
  const played = measure(units);
  const full = fitGame(units, events, played, timeline(durationSec), { capSec: 1000 })![0]!;
  for (const share of [0.4, 0.5, 0.6]) {
    const parts = fitGame(units, events, played, timeline(durationSec), { capSec: full.playedSec * share })!;
    assert.ok(parts.length >= 2, `${parts.length} part at ${share}`);
    assert.deepEqual(inNoPart(units, parts), [], `at ${share} of the game`);
  }
});

test('talk between parts that does not fit at the end of one part opens the next', () => {
  // Two items, the first long and the second short; the first part fits only without the talk after it.
  const lines: Line[] = [['producer', 1, 'First up: Thing 1.']];
  for (let k = 0; k < 10; k++) lines.push(['cohost', 3 + k * 2.5, `${k + 3}.`, 0.5], ['creator', 4 + k * 2.5, `I want it, ${k + 4}.`, 1]);
  lines.push(['cohost', 30, 'Damn it, I wanted that one badly.', 1.6], ['creator', 32, 'Too slow for me, buddy.', 1.4]);
  lines.push(['creator', 40, 'So what did you have for lunch today, honestly?', 3], ['cohost', 43.5, 'A sandwich, the same as every day.', 3]);
  lines.push(['producer', 52, 'Next: Thing 2.'], ['cohost', 54, 'Five.', 0.5], ['creator', 55, 'Six.', 0.5]);
  lines.push(['creator', 59, 'Yes, I got it.', 1.2], ['producer', 63, "That's the auction."], ['cohost', 65, 'I still won.', 1.2]);
  const units = unitsOf(lines);
  const events = [
    { t: 0.5, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: 1, item: 'Thing 1' },
    { t: 29, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 1, item: 'Thing 1' },
    { t: 51.5, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: 2, item: 'Thing 2' },
    { t: 58, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 2, item: 'Thing 2' },
    { t: 62.5, type: 'game', format: 'blind-auction', phase: 'finished' },
  ] as unknown as SessionEvent[];
  const played = measure(units);
  const p1 = played([{ startSec: 0.5, endSec: 33.6 }]);
  // Room for part 1 without the lunch talk (and for part 2 with it); not with it, nor for both items in one.
  const cap = p1 + 1;
  assert.ok(played([{ startSec: 0.5, endSec: 46.7 }]) > cap && played([{ startSec: 39.5, endSec: 67 }]) <= cap);
  const parts = fitGame(units, events, played, timeline(70), { capSec: cap })!;
  assert.equal(parts.length, 2);
  assert.equal(textOf(units, parts[0]!.kept).at(-1), 'Too slow for me, buddy.');
  assert.equal(textOf(units, parts[1]!.kept)[0], 'So what did you have for lunch today, honestly?');
  assert.deepEqual(inNoPart(units, parts), []);
});

test('a game just over the limit gives up the fewest words that bring it in, not its longest talk (2026-12-07 review: 731f3d lost 46 words to save a second)', () => {
  const { events, units, durationSec } = auction(6);
  const played = measure(units);
  const full = fitGame(units, events, played, timeline(durationSec), { capSec: 1000 })![0]!;
  const asides = asidesOf(units, events).filter((aside) => aside.droppable);
  const shortest = [...asides].sort((a, b) => a.endSec - a.startSec - (b.endSec - b.startSec))[0]!;
  const parts = fitGame(units, events, played, timeline(durationSec), { capSec: full.playedSec - 1 })!;
  assert.equal(parts.length, 1);
  assert.deepEqual(parts[0]!.dropped, [shortest.lines], 'one exchange, the shortest that does it');
});

test("the talk between the game's end and its sign-off is kept when there is room for it, and jumped over when not (13dad1, 2026-12-07 review)", () => {
  const { events, units: base, durationSec } = auction(3);
  const end = Math.max(...base.map((unit) => unit.endSec));
  const units = [
    ...base,
    ...unitsOf([
      ['creator', end + 6, 'Mark Rober is nice and all, but PewDiePie entertained way more people.', 3],
      ['cohost', end + 10, 'He builds incredible things that actually educate and inspire.', 3],
      ['creator', end + 20, 'all', 0.3],
      ['creator', end + 21, "right let's get on to the next game, see ya", 2.5],
      ['cohost', end + 25, 'Good game.', 0.8],
      ['cohost', end + 26, 'My list is still right!', 1.2],
    ]),
  ];
  const played = measure(units);
  const roomy = fitGame(units, events, played, timeline(durationSec + 40), { capSec: 1000 })!;
  assert.equal(roomy.length, 1);
  const said = textOf(units, roomy[0]!.kept);
  assert.ok(said.includes('He builds incredible things that actually educate and inspire.'), 'the argument before the sign-off stays');
  assert.ok(!said.some((text) => /next game|^all$/.test(text)), 'moving on to the next game does not');
  assert.equal(said.at(-1), 'My list is still right!');
  // With no room for the argument, the Short jumps to the sign-off as before.
  const jumped = played(fitGame(units, events, played, timeline(durationSec + 40), { capSec: 1000 })![0]!.beats) - 4;
  const tight = fitGame(units, events, played, timeline(durationSec + 40), { capSec: jumped })!;
  const tightSaid = tight.flatMap((part) => textOf(units, part.kept));
  assert.ok(!tightSaid.includes('He builds incredible things that actually educate and inspire.'));
  assert.equal(tightSaid.at(-1), 'My list is still right!');
});

test('a question nobody answers is not a turn of a round: no part opens on it (2026-12-07 review)', () => {
  const lines: Line[] = [['cohost', 1, 'Guess your video game. Fewest questions wins.', 2.5]];
  for (let k = 0; k < 8; k++) {
    const t = 5 + k * 20;
    lines.push(['creator', t, `Am I game number ${k + 1}?`, 1.5], ['cohost', t + 2, 'No, not even close.', 1.2]);
    // A rhetorical question in the talk after each answer, nobody answering it.
    lines.push(['creator', t + 6, 'Why do you keep saying the same thing over and over again?', 2.5], ['creator', t + 12, 'Okay, fine, next one.', 1.5]);
  }
  lines.push(['creator', 170, 'Am I Pac-Man?', 1.2], ['cohost', 171.5, 'Yes, finally, Pac-Man.', 1.5]);
  const units = unitsOf(lines);
  const round: RoundShort = { id: 'round-3', label: 'Round 3', startSec: 0.5, endSec: 174, units: units.map((_, i) => i), creatorCard: 'Pac-Man', cohostCard: 'Skyrim' };
  const played = measure(units);
  const whole = played([{ startSec: round.startSec, endSec: round.endSec }]);
  for (const share of [0.4, 0.55, 0.7]) {
    const parts = fitRound(units, round, played, 200, whole * share)!;
    assert.ok(parts.length >= 2);
    for (const part of parts.slice(1)) assert.match(textOf(units, part.kept)[0]!, /^Am I /, `at ${share}`);
  }
});

test('a game whose first read has a line said across it opens on the exchange that line ends (b5596f, 2026-12-07 review)', () => {
  const lines: Line[] = [
    ['creator', 0, 'Can you hear me now?', 1.2],
    ['cohost', 3.54, 'Your bunker is going to be trash.', 2.2],
    ['creator', 5.8, "No, there's no way with you.", 1.45],
    ['creator', 8.39, "You're just an AI", 0.9],
    ['cohost', 11.32, 'You built me to outperform you, buddy.', 2.1],
    ['producer', 12.52, 'First up: A water purifier.', 1.8],
    ['cohost', 15, 'Two.', 0.5], ['creator', 16, 'Three.', 0.5],
    ['cohost', 20, 'Take it, I do not want it.', 1.5],
    ['producer', 30, 'Next: A flamethrower.', 1.5], ['creator', 32, 'Five.', 0.5], ['cohost', 33, 'Six.', 0.5],
    ['creator', 37, 'Fine, you win that one.', 1.5],
    ['producer', 45, 'Next: A dog.', 1.2], ['creator', 47, 'Seven.', 0.5],
    ['cohost', 50, 'Enjoy your dog.', 1.2], ['producer', 55, "That's the auction.", 1.2], ['cohost', 57, 'I built the better bunker.', 1.5],
  ];
  const units = unitsOf(lines);
  const events = [
    { t: 12, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: 1, item: 'A water purifier' },
    { t: 18, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 1, item: 'A water purifier' },
    { t: 29.5, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: 2, item: 'A flamethrower' },
    { t: 35, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 2, item: 'A flamethrower' },
    { t: 44.5, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: 3, item: 'A dog' },
    { t: 48, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 3, item: 'A dog' },
    { t: 54.5, type: 'game', format: 'blind-auction', phase: 'finished' },
  ] as unknown as SessionEvent[];
  const [whole] = fitGame(units, events, measure(units), timeline(70), { capSec: 1000 })!;
  const said = textOf(units, whole!.kept);
  assert.equal(said[0], 'Your bunker is going to be trash.');
  assert.ok(said.includes("You're just an AI"));
  assert.ok(!said.includes('Can you hear me now?'), 'the mic check before it stays out');
  // A game with nothing said across its first read still opens on the read.
  const plain = units.filter((unit) => unit.text !== 'You built me to outperform you, buddy.');
  const [read] = fitGame(plain, events, measure(plain), timeline(70), { capSec: 1000 })!;
  assert.equal(textOf(plain, read!.kept)[0], 'First up: A water purifier.');
});
