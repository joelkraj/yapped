import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EditDecision } from '@yapped/shared';
import { boardGeometry, boardRow, formatGuess, settleBoards } from '../src/render/board.js';
import { buildAss, captionWord } from '../src/render/speaker.js';
import { cameraWasOff, captionLines, chaptersFor, emptyOpeningSec, gameEndSec, openingStartSec, pausesBefore } from '../src/episode.js';
import type { SessionEvent } from '../src/render/autoedit.js';
import type { Unit } from '../src/render/moments.js';
import type { Word } from '../src/render/words.js';

type Boards = NonNullable<EditDecision['boards']>;
const names = { creator: 'Joel', cohost: 'Gremlin' };
const edit = (extra: Partial<EditDecision>) => ({ id: 't', title: 'T', cuts: [{ startSec: 0, endSec: 30 }], captions: [], names, ...extra }) as EditDecision;
const ranked = (labels: (string | null)[]) => labels.map((label, i) => ({ label: label ?? 'OPEN', meta: `#${i + 1}` }));

test('13dad1: a ranking with every place filled on both sides shows the final state, not "LOCK IT IN"', () => {
  const full = ['PewDiePie', 'Mark Rober', 'Cocomelon', 'Jake Paul', "Ryan's World"];
  const board = {
    startSec: 0,
    endSec: 10,
    mode: 'ranking',
    title: 'YouTubers, best to worst',
    progress: 'PICK 5 / 5',
    center: { label: 'Mark Rober', meta: 'LOCK IT IN' },
    sides: { creator: { name: 'Joel', stat: '5 / 5 LOCKED', slots: ranked(full) }, cohost: { name: 'Gremlin', stat: '5 / 5 LOCKED', slots: ranked([...full].reverse()) } },
  } as unknown as Boards[number];
  const [settled] = settleBoards([board]);
  assert.equal(settled!.center, undefined);
  assert.equal(settled!.final, true);
  const ass = buildAss(edit({ boards: [board] }), []);
  assert.doesNotMatch(ass, /LOCK IT IN/);
  assert.match(ass, /FINAL RANKINGS/);
  // One still open: the game is still on.
  const open = { ...board, sides: { ...board.sides, creator: { ...board.sides.creator, slots: ranked([...full.slice(0, 4), null]) } } } as Boards[number];
  assert.equal(settleBoards([open])[0]!.center?.meta, 'LOCK IT IN');
});

test('b7c11c: a guess in a game played for money is written as money', () => {
  assert.equal(formatGuess('120000', true), '$120,000');
  assert.equal(formatGuess('25000', true), '$25,000');
  assert.equal(formatGuess('2500000', true), '$2.5 million');
  assert.equal(formatGuess('20', true), '$20');
  assert.equal(formatGuess('A chip', true), 'A chip');
  assert.equal(formatGuess('70', false), '70');
  const board = {
    startSec: 0,
    endSec: 10,
    mode: 'duel',
    title: 'Guess the salary',
    sides: {
      creator: { name: 'Joel', slots: [{ label: '$18k', meta: 'SECRET' }, { label: '120000', meta: 'GUESS' }] },
      cohost: { name: 'Gremlin', slots: [{ label: '$2 million', meta: 'SECRET' }, { label: '20', meta: 'GUESS' }] },
    },
  } as unknown as Boards[number];
  const ass = buildAss(edit({ boards: [board] }), []);
  assert.match(ass, /\$120,000/);
  assert.doesNotMatch(ass, /120000/);
  assert.match(ass, /\$2 MILLION/);
});

test('board names on a phone: at least 34 px for five a side and for a top ten, inside their half of the safe frame', () => {
  const five = boardGeometry([{ sides: { creator: { slots: ranked(['a', 'b', 'c', 'd', 'e']) }, cohost: { slots: ranked(['a', 'b', 'c', 'd', 'e']) } } }] as unknown as Boards);
  const ten = boardGeometry([{ sides: { creator: { slots: ranked(Array(10).fill('x')) }, cohost: { slots: ranked(Array(10).fill('x')) } } }] as unknown as Boards);
  for (let i = 0; i < 5; i++) {
    const row = boardRow('cohost', i, five.cohost);
    assert.ok(row.minSize >= 34);
    assert.ok(row.rowH >= row.minSize, `row ${row.rowH} px for ${row.minSize} px names`);
    // The cohost's half: 470 to 880, inside the 910 px a phone leaves clear of its own buttons.
    assert.ok(row.labelX + row.labelW <= 880 && row.labelX >= 470);
  }
  for (let i = 0; i < 10; i++) {
    const row = boardRow('creator', i, ten.creator);
    assert.ok(row.minSize >= 34, `a top ten's names at ${row.minSize} px`);
    assert.ok(row.rowH >= 36, `a top ten's rows ${row.rowH} px`);
    assert.ok(row.size >= 34 && row.size <= row.rowH);
    assert.ok(row.labelX + row.labelW <= 450);
  }
});

test('5718f1 and cae512: no separator and no other script in a caption', () => {
  assert.equal(captionWord('•'), '');
  assert.equal(captionWord('不客气。'), '');
  assert.equal(captionWord('west.'), 'west.');
  assert.equal(captionWord("Ryan's"), "Ryan's");
  const ass = buildAss(
    edit({
      captions: [
        { startSec: 1, endSec: 3, text: 'They are all out west. •', speaker: 'cohost' },
        { startSec: 4, endSec: 5, text: '不客气。', speaker: 'cohost' },
      ],
    }),
    [],
  );
  assert.doesNotMatch(ass, /•|不客气/);
  assert.equal(ass.split('\n').filter((line) => line.includes(',Cap,')).length, 1);
  const words: Word[] = [
    { text: 'west.', startSec: 1, endSec: 1.3, speaker: 'cohost' },
    { text: '•', startSec: 1.3, endSec: 1.3, speaker: 'cohost' },
    { text: 'Oregon', startSec: 1.5, endSec: 1.9, speaker: 'cohost' },
    { text: '不客气。', startSec: 5, endSec: 6, speaker: 'cohost' },
  ];
  const lines = captionLines(words);
  assert.deepEqual(lines.map((line) => line.text), ['west. Oregon']);
});

test('7506d8: the game\'s end is not a chapter called "Item 11"', () => {
  const lot = (t: number, itemNumber: number, item?: string, phase = 'bidding') => ({ t, type: 'game', itemNumber, ...(item ? { item } : {}), phase });
  const chapters = chaptersFor([lot(20, 1, 'Hawkeye'), lot(60, 2, 'Black Widow'), lot(100, 3, 'Thor'), lot(146, 11, undefined, 'finished')], 0, 192);
  assert.ok(!chapters.some((chapter) => /^Item \d+$/.test(chapter.title)), JSON.stringify(chapters));
  assert.equal(chapters.at(-1)!.title, 'The result');
});

test('37c146: a black and blank-wall opening is trimmed; a picture from the start is not', () => {
  const look = (t: number, low: number, high: number, edges: number) => ({ t, low, high, dif: 5, edges });
  // Measured on the 37c146 camera: black (15..15), wall (110..135, edges 0.4), then the room (31..167, edges 9.6).
  const opening = [look(0, 15, 15, 0), look(1, 15, 15, 0), look(2, 110, 135, 0.42), look(3, 109, 135, 0.53), look(4.25, 31, 166, 9.6), look(5, 33, 167, 9)];
  assert.equal(emptyOpeningSec(opening), 4.25);
  assert.equal(emptyOpeningSec([look(0, 31, 166, 10), look(1, 33, 167, 10)]), 0);
  assert.equal(emptyOpeningSec([look(0, 15, 15, 0), look(40, 31, 166, 10)]), 15);
  // A dark room with Joel in it is not empty: 6b90ef (15..51, edges 5) and b6e509 (16..47, edges 0.56).
  assert.equal(emptyOpeningSec([look(0, 15, 51, 5.07), look(1, 15, 51, 5.07)]), 0);
  assert.equal(emptyOpeningSec([look(0, 16, 47, 0.56), look(1, 16, 47, 1.37)]), 0);
});

test('7506d8: a camera that showed one still card the whole session is said to have been off', () => {
  // 7506d8's keyframes, 3.7 s apart: the one after the first faded in (2.39), the other 51 unchanged, the brightness steady.
  const still = Array.from({ length: 53 }, (_, i) => ({ t: i * 3.66, low: 38, high: 53, dif: i === 1 ? 2.39 : 0, avg: i === 0 ? 40 : 44.2 }));
  assert.equal(cameraWasOff(still), true);
  const room = still.map((look, i) => ({ ...look, dif: i % 4 === 0 ? 0.5 : 10, avg: 44 + (i % 5) }));
  assert.equal(cameraWasOff(room), false);
  // A dark, still room whose looks rarely change much is still a room: its brightness moves.
  const dark = still.map((look, i) => ({ ...look, avg: 30 + (i % 7) * 0.7 }));
  assert.equal(cameraWasOff(dark), false);
});

test('f9340e: the episode ends with the game and its closing exchange, before the talk turns to the set', () => {
  const ev = (t: number, extra: Record<string, unknown>) => ({ t, type: 'game', format: 'blind-auction', ...extra }) as unknown as SessionEvent;
  const events = [ev(5, { phase: 'bidding', itemNumber: 1, item: 'Pizza' }), ev(20, { phase: 'sold', itemNumber: 1, item: 'Pizza' }), ev(30, { phase: 'finished', itemNumber: 2 })];
  const unit = (speaker: Unit['speaker'], startSec: number, endSec: number, text: string): Unit => ({ speaker, startSec, endSec, text });
  const units = [
    unit('producer', 4.6, 6, 'First up: pizza.'),
    unit('creator', 7, 9, 'Two dollars.'),
    unit('cohost', 10, 12, 'Three.'),
    unit('producer', 30.2, 32, "That's the auction."),
    unit('creator', 33, 35, 'I won that easily.'),
    unit('cohost', 35.5, 37.5, 'You overpaid for cheese.'),
    unit('creator', 45, 47, "It's kind of sluggish, the app."),
    unit('cohost', 47.5, 49, 'Blame the developer.'),
  ];
  const end = gameEndSec(units, events, 50);
  assert.ok(end >= 37.5 && end < 45, `ends at ${end}`);
  // No talk about the set after the game: the end stays.
  assert.equal(gameEndSec(units.slice(0, 6), events, 40), 40);
});

test('studio boards use the lower frame: bunker builds end just past the safe frame, the Who Am I score is large and inside it', async () => {
  const { GAME, WHO } = await import('../src/render/studio.js');
  // (They ended at 1650 to 1700 until 2026-12-05; the bottom 420 px are a phone's own title and buttons.
  // The builds are pictures, so their lowest 80 px may run under them; the price on the block may not.)
  assert.ok(GAME.buildY + GAME.build >= 1500 && GAME.buildY + GAME.build <= 1600, `builds end at ${GAME.buildY + GAME.build}`);
  assert.ok(GAME.priceY + GAME.priceSize / 2 <= 1500, `price ends at ${GAME.priceY + GAME.priceSize / 2}`);
  assert.ok(WHO.scoreSize >= 64);
  // The Who Am I score ends above the phone's own controls, under the title.
  assert.ok(WHO.scoreY + WHO.scoreSize / 2 <= 1500, `score ends at ${WHO.scoreY + WHO.scoreSize / 2}`);
  assert.ok(WHO.titleY + WHO.titleSize / 2 < WHO.scoreY - WHO.scoreSize / 2, 'title and score overlap');
});

test('b7c11c: a number heard in pieces is captioned whole', () => {
  const words: Word[] = [
    { text: 'over', startSec: 1, endSec: 1.2, speaker: 'creator' },
    { text: '200', startSec: 1.2, endSec: 1.5, speaker: 'creator' },
    { text: ',000?', startSec: 1.5, endSec: 1.8, speaker: 'creator' },
    { text: '2', startSec: 3, endSec: 3.2, speaker: 'creator' },
    { text: ',500', startSec: 3.2, endSec: 3.4, speaker: 'creator' },
    { text: ',000?', startSec: 3.4, endSec: 3.7, speaker: 'creator' },
  ];
  assert.deepEqual(captionLines(words).map((line) => line.text), ['over 200,000?', '2,500,000?']);
});

test('ecd0db: a game the whole-game rules do not cut still ends before the talk about the set', () => {
  const ev = (t: number) => ({ t, type: 'game', format: 'scale-battle', phase: 'guessing' }) as unknown as SessionEvent;
  const unit = (speaker: Unit['speaker'], startSec: number, endSec: number, text: string): Unit => ({ speaker, startSec, endSec, text });
  const units = [unit('creator', 100, 101, 'Corn chips.'), unit('creator', 120, 121, 'Bacon jerky.'), unit('cohost', 122, 124, 'Stop stalling and give me a number.'), unit('creator', 128, 129, 'We need to fix this.')];
  const end = gameEndSec(units, [ev(10), ev(121.1)], 130);
  assert.ok(end >= 124 && end < 128, `ends at ${end}`);
});

test('f9340e: the episode never ends between two words of one breath', () => {
  // f9340e's last minute as heard: "All right." runs straight on into "We need to fix this" (334.57 both),
  // and the episode was cut at 334.57, between the two words.
  const ev = (t: number, extra: Record<string, unknown>) => ({ t, type: 'game', format: 'blind-auction', ...extra }) as unknown as SessionEvent;
  const events = [ev(300, { phase: 'bidding', itemNumber: 4, item: 'The Rock' }), ev(329.6, { phase: 'finished', itemNumber: 5 })];
  const unit = (speaker: Unit['speaker'], startSec: number, endSec: number, text: string): Unit => ({ speaker, startSec, endSec, text });
  const units = [
    unit('cohost', 326.12, 326.48, 'Huh?'),
    unit('cohost', 326.67, 327.58, 'I lost you there.'),
    unit('cohost', 328.08, 328.72, 'Oh no.'),
    unit('producer', 329.65, 330.62, 'And finally, the Rock.'),
    unit('cohost', 330.89, 332.38, "Okay, the Rock's good."),
    unit('creator', 334.19, 334.57, 'All right.'),
    unit('creator', 334.57, 338.07, 'We need to fix this interaction between the producer me and gremlin.'),
    unit('creator', 338.68, 340.29, "It's kind of sluggish"),
  ];
  const end = gameEndSec(units, events, 341.4);
  // In the pause after "Okay, the Rock's good.", clear of the next word.
  assert.ok(end > 332.38 && end <= 334.19 - 0.2, `ends at ${end}`);
  for (const one of units) assert.ok(one.endSec <= end || one.startSec >= end, `cut inside "${one.text}" at ${end}`);
});

test('ecd0db: "this game mode is broken" is talk about the set, and a line said over the cut keeps it out', () => {
  const ev = (t: number) => ({ t, type: 'game', format: 'scale-battle', phase: 'guessing' }) as unknown as SessionEvent;
  const unit = (speaker: Unit['speaker'], startSec: number, endSec: number, text: string): Unit => ({ speaker, startSec, endSec, text });
  // As heard: Gremlin's last guess, then Joel's complaint with Gremlin's taunt said over it.
  const units = [
    unit('cohost', 117.83, 119.85, 'That score is an absolute insult.'),
    unit('cohost', 120.41, 121.13, 'Bacon jerky.'),
    unit('creator', 125.27, 127.47, 'Alright, this this game mode is broken.'),
    unit('cohost', 125.62, 127.38, 'Stop stalling and give me a number.'),
    unit('creator', 127.71, 128.63, 'We need to fix this.'),
  ];
  const end = gameEndSec(units, [ev(10), ev(121.1)], 130.3);
  assert.ok(end > 121.13 && end < 125.27 - 0.2, `ends at ${end}`);
  // Two players talking over each other leave no pause between them.
  assert.deepEqual(pausesBefore([unit('creator', 0, 2, 'a'), unit('cohost', 1.9, 3, 'b'), unit('creator', 3.1, 4, 'c')], 4), []);
  assert.deepEqual(pausesBefore([unit('creator', 0, 2, 'a'), unit('cohost', 2.5, 3, 'b')], 4), [{ from: 2, to: 2.5 }, { from: 3, to: 4 }]);
});

test('b7c11c, 41a022 and 37c146: a trimmed opening starts in a pause, a moment before the first word', () => {
  const at = (startSec: number, endSec: number) => ({ startSec, endSec });
  // b7c11c: from 2.9 s, black until 3.9, and Gremlin's first word at 3.9: the start was on its onset.
  const b7 = openingStartSec(2.9, 3.9, [at(3.9, 4.22), at(4.22, 4.4)]);
  assert.ok(b7 < 3.9 - 0.2 && b7 > 2.9, `b7c11c starts at ${b7}`);
  // 41a022: from 0.52, the picture at 1.52, "Joel," at 1.52.
  const a4 = openingStartSec(0.52, 1.52, [at(1.52, 1.86), at(2.23, 2.5)]);
  assert.ok(a4 < 1.52 - 0.2 && a4 >= 0.52, `41a022 starts at ${a4}`);
  // 37c146: the picture shows at 6.55, in the pause after Gremlin's line (ending 6.25): kept.
  assert.equal(openingStartSec(2.8, 6.55, [at(3.8, 6.25), at(7.87, 9.35)]), 6.55);
  // A picture that shows in the middle of a line: on to the pause after it, never into a word.
  const mid = openingStartSec(0, 5, [at(3.8, 4.5), at(4.5, 6.25), at(7.87, 9.35)]);
  assert.ok(mid >= 6.25 && mid <= 7.87 - 0.2, `starts at ${mid}`);
  // A short pause: no further back than the end of the word before.
  assert.equal(openingStartSec(0, 5.05, [at(4, 5), at(5.15, 6)]), 5);
});

test("5718f1: a top-ten board's names are at least 34 px and fit their column", () => {
  const states = ['Alaska', 'California', 'Texas', 'Florida', 'Hawaii', 'Montana', 'Nevada', 'Oregon', 'Washington', 'Colorado'];
  const board = { startSec: 0, endSec: 10, mode: 'ranking', title: 'States, best to worst', sides: { creator: { name: 'Joel', slots: ranked(states) }, cohost: { name: 'Gremlin', slots: ranked([...states].reverse()) } } } as unknown as Boards[number];
  const ass = buildAss(edit({ boards: [board] }), []);
  const names = ass.split('\n').filter((line) => line.includes('BoardSlot') && line.includes('&HFFFFFF&'));
  assert.equal(names.length, 20);
  for (const line of names) {
    const name = line.slice(line.lastIndexOf('{'));
    const size = Number(/\\fs(\d+)/.exec(name)![1]);
    assert.ok(size >= 34, `${name} at ${size} px`);
    assert.ok(!name.includes('…'), `cut short: ${name}`);
  }
});
