import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Cut } from '@yapped/shared';
import type { SessionEvent } from '../src/render/autoedit.js';
import type { Unit } from '../src/render/moments.js';

// The edit's modules read where the projects are when they are loaded, so a temporary folder is set first.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-endings-'));
process.env.YAPPED_PROJECTS = root;
const { buildEdit, planCuts, resultAt, shortEdges, POST_ROLL_SEC, RESULT_GAP_SEC } = await import('../src/render/autoedit.js');
const { holdAfter, shortSpan, FINAL_BOARD_HOLD_SEC } = await import('../src/render/whole-game.js');

// What the final set of the editorial evaluation (5 Dec, docs/studio/editorial-eval.md §11) still got
// wrong at the edges of a cut, each on the shape of the real case, reduced.

type Said = { text: string; startSec: number; endSec: number; speaker: 'creator' | 'cohost' };
/** Words, one after another from `from`, each `each` seconds long. */
function line(speaker: Said['speaker'], from: number, text: string, each = 0.3): Said[] {
  return text.split(' ').map((word, i) => ({ text: word, startSec: from + i * each, endSec: from + (i + 1) * each - 0.02, speaker }));
}
const endOf = (words: Said[]) => words.at(-1)!.endSec;
const inside = (at: number, words: Said[]) => words.find((word) => word.startSec < at - 0.02 && word.endSec > at + 0.02);
/** The sound of the words, as the edit hears it: one stretch per run of words. */
const soundOf = (words: Said[]) => {
  const spans: Cut[] = [];
  for (const word of [...words].sort((a, b) => a.startSec - b.startSec)) {
    const last = spans.at(-1);
    if (last && word.startSec - last.endSec < 0.25) last.endSec = Math.max(last.endSec, word.endSec);
    else spans.push({ startSec: word.startSec, endSec: word.endSec });
  }
  return spans;
};
const spokeOf = (words: Said[]) => ({ creator: soundOf(words.filter((w) => w.speaker === 'creator')), cohost: soundOf(words.filter((w) => w.speaker === 'cohost')) });

test('a Short ends a short post-roll after its last word, not two and a half seconds of near silence', () => {
  // 41a022 flamethrower, d7678f dog and water, 0130bf, 5718f1, 13dad1 Ryan's World, 424877 Iverson: 1.5 to
  // 3 s of the gated mic's digital silence after the last word.
  const words = line('cohost', 10, 'You are not getting in here.');
  const cuts = planCuts([{ startSec: 9.9, endSec: 12 }], spokeOf(words), [], 60, { words });
  const tail = cuts.at(-1)!.endSec - endOf(words);
  assert.ok(tail <= POST_ROLL_SEC + 0.01, `${tail.toFixed(2)} s after the last word`);
  assert.ok(tail >= 0.5, `${tail.toFixed(2)} s after the last word is no pause`);
});

test('a laugh after the last word is held: the reaction is the post-roll', () => {
  const words = line('cohost', 10, 'You are not getting in here.');
  const spoke = { creator: [{ startSec: 12.2, endSec: 13.6 }], cohost: soundOf(words) };
  const cuts = planCuts([{ startSec: 9.9, endSec: 12 }], spoke, [], 60, { words });
  assert.ok(cuts.at(-1)!.endSec >= 13.6, `ends at ${cuts.at(-1)!.endSec.toFixed(2)}, inside the laugh`);
});

test('a last line run straight on into a short one takes it in and ends in the pause after it', () => {
  // b5596f whole game: cut at the end of "tub.", the next word 0.1 s later.
  const first = line('creator', 20, "I don't care for the hot tub.");
  const next = line('creator', endOf(first) + 0.1, 'I would rather have a flamethrower.');
  const after = line('cohost', endOf(next) + 1.6, 'I outbid you on purpose.');
  const words = [...first, ...next, ...after];
  const cuts = planCuts([{ startSec: 19.9, endSec: endOf(first) + 0.05 }], spokeOf(words), [], 60, { words });
  const end = cuts.at(-1)!.endSec;
  assert.ok(end >= endOf(next) && end < after[0]!.startSec, `ends at ${end.toFixed(2)}; "flamethrower." ends at ${endOf(next).toFixed(2)}`);
  assert.equal(inside(end, words), undefined);
});

test('a question run on to is taken in only with its answer', () => {
  // d7678f whole game: "You have no food." "Are you gonna eat the dog?" said in one breath, then Gremlin's
  // "No! I'm not eating the dog!" The cut had ended inside "food." with "Are" under it.
  const a = line('creator', 300, 'You have no food.');
  const q = line('creator', endOf(a) + 0.01, 'Are you gonna eat the dog?');
  const no = line('cohost', endOf(q) + 2, 'No!');
  const not = line('cohost', endOf(no) + 0.35, "I'm not eating the dog!");
  const more = line('cohost', endOf(not) + 0.3, 'Okay, that is a real hole in my plan and yours too.');
  const words = [...a, ...q, ...no, ...not, ...more];
  const cuts = planCuts([{ startSec: 299.9, endSec: endOf(a) + 0.01 }], spokeOf(words), [], 400, { words });
  const end = cuts.at(-1)!.endSec;
  assert.ok(end >= endOf(not) && end < more[0]!.startSec, `ends at ${end.toFixed(2)}; the answer ends at ${endOf(not).toFixed(2)}`);
});

test('a last line run straight on into a long one ends on the sentence before, which a pause follows', () => {
  // 41a022: Gremlin's reply ends "Who do you think wins?" and Joel starts a 14 s answer 0.03 s later.
  const runs = line('cohost', 378.6, 'And your generator dies when the fuel runs out.');
  const sweat = line('cohost', endOf(runs) + 0.32, "So I'm not sweating it.");
  const wins = line('cohost', endOf(sweat) + 0.18, 'Who do you think wins?');
  const joel = line('creator', endOf(wins) + 0.03, 'I think I win because I have a generator and a doctor and you can die from anything at all down there');
  const words = [...runs, ...sweat, ...wins, ...joel];
  const cuts = planCuts([{ startSec: 378.5, endSec: endOf(wins) + 0.02 }], spokeOf(words), [], 420, { words });
  const end = cuts.at(-1)!.endSec;
  assert.ok(end >= endOf(sweat) && end < wins[0]!.startSec, `ends at ${end.toFixed(2)}; "it." ends at ${endOf(sweat).toFixed(2)}, "Who" starts at ${wins[0]!.startSec.toFixed(2)}`);
});

test('a result between two kept stretches rings where the next one starts, and results that land together ring once', () => {
  // d7678f golden retriever: sold 1.5 s after the deciding line and 2.4 s before the next kept line.
  assert.ok(Math.abs(resultAt(274.39, [{ startSec: 269, endSec: 272.86 }, { startSec: 276.78, endSec: 280 }])! - 276.8) < 1e-9);
  assert.ok(Math.abs(resultAt(274.39, [{ startSec: 269, endSec: 272.86 }, { startSec: 276.78, endSec: 280 }], 264.8)! - 276.8) < 1e-9);
});

test('a result is not rung across a long left-out stretch, nor when its own round was cut', () => {
  // 6b90ef samurai Short (review, 5 Dec): three sales from 85-110 s back rang 0.02 s into Joel's "I might
  // have to end the game.", and the fog machine, sold 4 s before a kept stretch with its round all cut.
  assert.ok(RESULT_GAP_SEC <= 30);
  assert.equal(resultAt(209.66, [{ startSec: 193.92, endSec: 203.75 }, { startSec: 319.11, endSec: 320.72 }], 195), null);
  assert.equal(resultAt(161.94, [{ startSec: 40, endSec: 47.86 }, { startSec: 166.06, endSec: 170 }]), null);
  assert.equal(resultAt(161.94, [{ startSec: 150, endSec: 155 }, { startSec: 166.06, endSec: 170 }], 156), null, 'its round began after the last kept stretch');
  // f9340e Snoop Dogg: a whole game left out 24 s after the deciding line, and it still rings.
  assert.ok(Math.abs(resultAt(150.07, [{ startSec: 140, endSec: 148.06 }, { startSec: 172.2, endSec: 175 }], 120)! - 172.22) < 1e-9);
});

/** A 16-bit mono WAV that is loud inside the given stretches and silent elsewhere. */
function wav(durationSec: number, loud: Cut[]): Buffer {
  const rate = 8000;
  const n = Math.round(durationSec * rate);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const on = loud.some((span) => t >= span.startSec && t < span.endSec);
    data.writeInt16LE(on ? Math.round(Math.sin(t * 2 * Math.PI * 220) * 9000) : 0, i * 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVE', 8);
  head.write('fmt ', 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

test('two sales cut out of one gap ring once as the Short comes back, not stacked', async () => {
  // The 6b90ef samurai Short: three items land on the board at once; their sounds must not pile up.
  const dir = path.join(root, '2026-11-27-19-46-20-stack');
  for (const sub of ['tracks', 'events']) await fsp.mkdir(path.join(dir, sub), { recursive: true });
  const words = [...line('creator', 2.05, 'Fine, I will let it go.', 0.32), ...line('cohost', 14.05, 'Sold to me for one dollar.', 0.32)];
  await fsp.writeFile(path.join(dir, 'tracks', 'creator-mic.wav'), wav(20, [{ startSec: 2, endSec: 4 }]));
  await fsp.writeFile(path.join(dir, 'tracks', 'cohost-voice.wav'), wav(20, [{ startSec: 14, endSec: 16 }]));
  const timeline = { durationSec: 20, tracks: [{ id: 'creator-mic', kind: 'audio', file: 'tracks/creator-mic.wav', offsetSec: 0 }, { id: 'cohost-voice', kind: 'audio', file: 'tracks/cohost-voice.wav', offsetSec: 0 }], events: 'events/session.jsonl' };
  await fsp.writeFile(path.join(dir, 'timeline.json'), JSON.stringify(timeline));
  await fsp.writeFile(path.join(dir, 'events', 'words.json'), JSON.stringify(words));
  const events = [
    { t: 1, type: 'game', format: 'blind-auction', phase: 'bidding', item: 'A', budgets: { creator: 20, cohost: 20 } },
    { t: 7, type: 'sound', name: 'sale' },
    { t: 7, type: 'game', format: 'blind-auction', phase: 'sold', item: 'A', budgets: { creator: 20, cohost: 19 } },
    { t: 9, type: 'sound', name: 'sale' },
    { t: 9, type: 'game', format: 'blind-auction', phase: 'sold', item: 'B', budgets: { creator: 19, cohost: 19 } },
  ];
  await fsp.writeFile(path.join(dir, 'events', 'session.jsonl'), events.map((event) => JSON.stringify(event)).join('\n') + '\n');
  const edit = await buildEdit({ projectDir: dir, timeline: timeline as never, id: 'stack', title: 'x', beats: [{ startSec: 1.9, endSec: 4.2 }, { startSec: 13.9, endSec: 16.5 }], names: { creator: 'Joel', cohost: 'Gremlin' }, avatarDir: path.join(dir, 'no-art') });
  const sales = (edit.sounds ?? []).filter((cue) => cue.name === 'sale');
  assert.equal(sales.length, 1, JSON.stringify(sales));
  assert.ok(edit.cuts.some((cut) => sales[0]!.atSec >= cut.startSec && sales[0]!.atSec <= cut.endSec));
});

test('a Short opens a little before its first word, with the board already drawn', () => {
  const words = line('cohost', 13.74, 'First up is a samurai sword.');
  const speech = soundOf(words);
  // 6b90ef samurai: the cut opened at 12.09 s, the game drew its board at 12.57 s, the first word at 13.74 s.
  const late = shortEdges([{ startSec: 12.09, endSec: 16 }], { speech, words, changes: [12.57], durationSec: 400 });
  assert.ok(late[0]!.startSec >= 12.57, `opens at ${late[0]!.startSec.toFixed(2)}, before the board is drawn`);
  assert.ok(late[0]!.startSec >= 13.74 - 0.6 && late[0]!.startSec <= 13.74 - 0.15, `opens at ${late[0]!.startSec.toFixed(2)}`);
  // A cut that opens on its first word, with room before it: a little of that room.
  const tight = shortEdges([{ startSec: 13.74, endSec: 16 }], { speech, words, changes: [12.57], durationSec: 400 });
  assert.ok(13.74 - tight[0]!.startSec >= 0.25, `opens ${(13.74 - tight[0]!.startSec).toFixed(2)} s before the first word`);
});

test('a Short whose first word follows another at once opens on a moment of the room from just before', () => {
  // d7678f dog: Gremlin's "easy" runs straight into the reader's "Next: a golden retriever."
  const easy = line('cohost', 262, 'beat it or I am soaking in soup easy');
  const next = line('cohost', endOf(easy) + 0.01, 'Next a golden retriever.');
  const quiet = line('creator', 250, 'I will pass.');
  const words = [...quiet, ...easy, ...next];
  const speech = soundOf(words);
  const cuts = shortEdges([{ startSec: next[0]!.startSec, endSec: endOf(next) + 0.8 }], { speech, words, changes: [], durationSec: 400 });
  assert.equal(cuts.length, 2, JSON.stringify(cuts));
  const pad = cuts[0]!;
  assert.ok(pad.endSec <= next[0]!.startSec && pad.endSec - pad.startSec >= 0.25, JSON.stringify(pad));
  assert.ok(!speech.some((span) => span.startSec < pad.endSec && pad.startSec < span.endSec), 'nobody is heard in it');
});

test('the moment of the room a Short opens on shows the board its first line is about', () => {
  // Review, 5 Dec: the d7678f dog Short opened on the hot tub's card and an old budget, the b5596f whole
  // game on an empty board before its first card, then each jumped to the board of the first word.
  const easy = line('cohost', 262, 'beat it or I am soaking in soup easy');
  const next = line('cohost', endOf(easy) + 0.01, 'Next a golden retriever.');
  const quiet = line('creator', 250, 'I will pass.');
  const words = [...quiet, ...easy, ...next];
  const speech = soundOf(words);
  const cut = { startSec: next[0]!.startSec, endSec: endOf(next) + 0.8 };
  // The board changed at 255 s: the room is taken from after it.
  const after = shortEdges([cut], { speech, words, changes: [255], durationSec: 400 });
  assert.equal(after.length, 2, JSON.stringify(after));
  assert.ok(after[0]!.startSec >= 255, JSON.stringify(after[0]));
  // The board changed inside the run of words before the first one: no room with that board, no pad.
  const none = shortEdges([cut], { speech, words, changes: [263], durationSec: 400 });
  assert.equal(none.length, 1, JSON.stringify(none));
  assert.equal(none[0]!.startSec, cut.startSec);
});

test('a Short that cannot pause after its last word is held over a moment of the room after it', () => {
  const said = line('cohost', 10, 'You are not getting in here.');
  const more = line('creator', endOf(said) + 0.05, 'Watch me.');
  const words = [...said, ...more];
  const speech = soundOf(words);
  const cuts = shortEdges([{ startSec: 9.9, endSec: endOf(said) + 0.03 }], { speech, words, changes: [], durationSec: 60 });
  assert.equal(cuts.length, 2, JSON.stringify(cuts));
  const pad = cuts[1]!;
  assert.ok(pad.startSec >= endOf(more) && pad.endSec - pad.startSec >= 0.5, JSON.stringify(pad));
});

// The whole game's end, by its sentences.
type Line = [Unit['speaker'], number, string, number?];
const unitsOf = (lines: Line[]): Unit[] => lines.map(([speaker, at, text, sec = 1.2]) => ({ speaker, startSec: at, endSec: at + sec, text })).sort((a, b) => a.startSec - b.startSec);
function auction(after: Line[]) {
  const events: Record<string, unknown>[] = [{ t: 10, type: 'game', format: 'blind-auction', title: 'Bunker build', phase: 'intro', itemNumber: 0 }];
  const lines: Line[] = [];
  ['A flamethrower', 'A doctor', 'A generator'].forEach((name, n) => {
    const t = 12 + n * 30;
    events.push({ t, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: n + 1, item: name });
    lines.push(['producer', t, `Next: ${name}.`, 1.4], ['creator', t + 3, 'One dollar.', 0.8], ['cohost', t + 5, 'Take it.', 0.6]);
    events.push({ t: t + 7, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: n + 1, item: name });
  });
  events.push({ t: 100, type: 'game', format: 'blind-auction', phase: 'finished', itemNumber: 3 });
  lines.push(['producer', 100.1, "That's the auction.", 0.8], ['producer', 101.2, 'Who built it better?', 0.7], ...after);
  return { events: events as unknown as SessionEvent[], units: unitsOf(lines) };
}

test("the closing reply is kept to its end by sentence, not stopped by a ten-second cap", () => {
  // 41a022: Gremlin restates the reader's question, answers it in four sentences; the cap stopped it
  // before "So I'm not sweating it." Joel then talks for fourteen seconds.
  const { events, units } = auction([
    ['cohost', 102.3, "Okay, the reader's asking, who built it better?", 3],
    ['cohost', 105.7, 'Honest answer, Joel.', 1.1],
    ['cohost', 107.6, 'My food lasts ten years, and your generator dies when the fuel runs out.', 4.3],
    ['cohost', 112.2, "So I'm not sweating it.", 1.44],
    ['cohost', 113.82, 'Who do you think wins?', 1.08],
    ['creator', 114.93, 'I think I win, I got a generator, a doctor, you can die from anything.', 14.3],
  ]);
  const span = shortSpan(units, events)!;
  assert.equal(units[span.last]!.text, "So I'm not sweating it.");
});

test("a whole game's sign-off said after the talk moved on is its last line, and its final board is held over the room", () => {
  // 13dad1: "Good game, my list is still right!" 40 s after the last rank, after "next game, see ya".
  const { events, units } = auction([
    ['cohost', 102.3, 'My list is still right.', 1.3],
    ['creator', 104.2, 'Nah, I have a better list than you.', 2.2],
    ['creator', 106.8, 'PewDiePie entertained way more people.', 3.9],
    ['creator', 125, "All right, let's get on to the next game, see ya.", 3.1],
    ['cohost', 129.2, 'Good game.', 0.7],
    ['cohost', 130.2, 'My list is still right!', 1.2],
  ]);
  const span = shortSpan(units, events)!;
  assert.equal(units[span.codaFirst!]!.text, 'Good game.');
  assert.equal(units[span.coda!]!.text, 'My list is still right!');
  // The hold: the first stretch with nobody in it after the end, as long as the hold.
  const hold = holdAfter(131.4, 140, [{ startSec: 131.5, endSec: 132 }], [])!;
  assert.ok(hold.startSec >= 132 && Math.abs(hold.endSec - hold.startSec - FINAL_BOARD_HOLD_SEC) < 1e-9, JSON.stringify(hold));
  assert.equal(holdAfter(139, 140, [], []), null);
});
