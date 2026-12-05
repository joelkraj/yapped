import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Cut } from '@yapped/shared';

// The edit's modules read where the projects are when they are loaded, so a temporary folder is set first.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-results-holds-'));
process.env.YAPPED_PROJECTS = root;
const { buildEdit, planCuts, quietestAt, resultAt, unwrittenLines, wholeWords } = await import('../src/render/autoedit.js');

// What the editorial evaluation of 4-5 Dec found in the cutter, on Joel's recordings re-edited offline
// (docs/studio/editorial-eval.md, group 1). Each case is the shape of a real one, reduced.

type Said = { text: string; startSec: number; endSec: number; speaker: 'creator' | 'cohost' };
/** Words, one after another from `from`, each `each` seconds long. */
function line(speaker: Said['speaker'], from: number, text: string, each = 0.3): Said[] {
  return text.split(' ').map((word, i) => ({ text: word, startSec: from + i * each, endSec: from + (i + 1) * each - 0.02, speaker }));
}
const inside = (at: number, words: Said[]) => words.find((word) => word.startSec < at - 0.02 && word.endSec > at + 0.02);
const edges = (cuts: Cut[]) => cuts.flatMap((cut) => [cut.startSec, cut.endSec]);

test('the closing hold stops before the next word, when the last beat was cut in the middle of a breath', () => {
  // Jake Paul (13dad1, 19 Nov): the beat ended inside a long breath of the cohost's; the hold looked only
  // for speech that started after the end, found none, and ran on four seconds to end inside "Ryan".
  const words = [...line('cohost', 10, 'Jake Paul still lacks the substance of real talent.'), ...line('cohost', 13.2, 'We agree to disagree, you put Ryan at four and Jake at five')];
  const spoke = { creator: [], cohost: [{ startSec: 9.95, endSec: 17.2 }] };
  const cuts = planCuts([{ startSec: 9.9, endSec: 12.6 }], spoke, [], 60, { words });
  const end = cuts.at(-1)!.endSec;
  assert.ok(end < 13.2, `the Short ends at ${end.toFixed(2)} s, after the next sentence began at 13.2 s`);
  assert.equal(inside(end, words), undefined, `the Short ends inside "${inside(end, words)?.text}"`);
  // And it still finishes the sentence the beat was in: "talent." ends at 12.68 s.
  assert.ok(end >= 12.68, `the Short ends at ${end.toFixed(2)} s, before "talent." is finished`);
});

test('a beat that stops mid-breath is not carried on into a new question', () => {
  // The penthouse Short (b7c11c, 18 Nov) was carried on into "Do you make under thirty thousand?" and
  // ended on the question, unanswered.
  const words = [...line('cohost', 20, 'That is pathetic.'), ...line('cohost', 21.0, 'Do you make under thirty thousand?')];
  const spoke = { creator: [], cohost: [{ startSec: 19.95, endSec: 22.85 }] };
  const cuts = planCuts([{ startSec: 19.9, endSec: 20.95 }], spoke, [], 60, { words });
  const end = cuts.at(-1)!.endSec;
  assert.ok(end <= 21.0, `the Short ends at ${end.toFixed(2)} s, inside the question that starts at 21.0 s`);
});

test('a beat is not widened back into a stretch with no words in it', () => {
  // The samurai Short (6b90ef, 27 Nov) was widened back a second and a half into sound with no word in
  // it, and opened on three frames of an empty desk: its first word came at 3.15 s, not 1.65 s.
  const words = line('cohost', 12, 'First up, a samurai sword.');
  // (The room behind the creator's mic is loud right up to and across where the beat starts.)
  const noisy = { creator: [{ startSec: 9, endSec: 11.9 }], cohost: [{ startSec: 11.95, endSec: 13.5 }] };
  const cuts = planCuts([{ startSec: 11.5, endSec: 13.5 }], noisy, [], 60, { words });
  assert.ok(cuts[0]!.startSec >= 11.45, `the Short opens at ${cuts[0]!.startSec.toFixed(2)} s, before the beat, on no words`);
});

test('no cut starts or ends inside a word', () => {
  // ecd0db ended 0.02 s into "you.", e1f767 0.29 s into "The whole": the loudness of a quiet word ends
  // before the word does.
  const words = [...line('creator', 5, 'I am telling you.'), ...line('creator', 7, 'The whole thing is rigged.')];
  const spoke = { creator: [{ startSec: 5, endSec: 5.92 }, { startSec: 7, endSec: 7.4 }], cohost: [] };
  const cuts = planCuts([{ startSec: 4.9, endSec: 6.2 }, { startSec: 6.95, endSec: 7.45 }], spoke, [], 60, { words });
  for (const at of edges(cuts)) assert.equal(inside(at, words), undefined, `an edge at ${at.toFixed(2)} s is inside "${inside(at, words)?.text}"`);
  assert.ok(cuts[0]!.endSec >= 6.18, '"you." is kept whole');
  // An edge that would have to move too far leaves the word out whole instead.
  const moved = wholeWords([{ startSec: 1, endSec: 2.1 }], [{ text: 'enormously', startSec: 2, endSec: 3.5 }], 60);
  assert.equal(moved[0]!.endSec <= 2.0 + 1e-9, true);
});

test('a game result logged just after the deciding line rings at the end of that line', () => {
  const cuts = [{ startSec: 1, endSec: 4.14 }, { startSec: 6.9, endSec: 9 }];
  // Logged 0.86 s after the cut: it rings where the line ends, not in the silence that was cut out.
  assert.ok(Math.abs(resultAt(5, cuts)! - 4) < 1e-9);
  // Inside the cut: where it is.
  assert.equal(resultAt(2, cuts), 2);
  // Just before a cut starts, with something kept before it: as that cut starts.
  assert.ok(Math.abs(resultAt(6.5, [{ startSec: 1, endSec: 3 }, { startSec: 6.9, endSec: 9 }])! - 6.92) < 1e-9);
  // Before the first cut (its deciding line is not in the Short): no sound.
  assert.equal(resultAt(0.7, cuts), null);
  // Further inside the Short, between two kept stretches: as the next one starts, where the board shows it
  // (5 Dec: the golden retriever and Snoop Dogg sales fell in gaps the cut took out, and had no sound).
  assert.ok(Math.abs(resultAt(6.0, [{ startSec: 1, endSec: 3 }, { startSec: 8, endSec: 9 }])! - 8.02) < 1e-9);
  // After the last: no sound.
  assert.equal(resultAt(11, [{ startSec: 1, endSec: 3 }, { startSec: 8, endSec: 9 }]), null);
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

test('a sale logged in a silence the cut takes out still rings in the Short', async () => {
  // The 17 Nov whole game (37c146): "I'll let it go." and then, 0.67 s after the last word, the sale.
  // The cut took the silence out, and the bell with it: 1 bell for 3 sales.
  const dir = path.join(root, '2026-11-17-15-44-25-bell');
  for (const sub of ['tracks', 'events']) await fsp.mkdir(path.join(dir, sub), { recursive: true });
  await fsp.writeFile(path.join(dir, 'tracks', 'creator-mic.wav'), wav(14, [{ startSec: 2, endSec: 4 }]));
  await fsp.writeFile(path.join(dir, 'tracks', 'cohost-voice.wav'), wav(14, [{ startSec: 7, endSec: 9 }]));
  const timeline = { durationSec: 14, tracks: [{ id: 'creator-mic', kind: 'audio', file: 'tracks/creator-mic.wav', offsetSec: 0 }, { id: 'cohost-voice', kind: 'audio', file: 'tracks/cohost-voice.wav', offsetSec: 0 }], events: 'events/session.jsonl' };
  await fsp.writeFile(path.join(dir, 'timeline.json'), JSON.stringify(timeline));
  const words = [...line('creator', 2.05, 'Fine, I will let it go.', 0.32), ...line('cohost', 7.05, 'Sold to me for one dollar.', 0.32)];
  await fsp.writeFile(path.join(dir, 'events', 'words.json'), JSON.stringify(words));
  const item = 'A karate guy';
  const events = [
    { t: 1, type: 'game', format: 'blind-auction', phase: 'bidding', item, budgets: { creator: 20, cohost: 20 }, highBid: { by: 'cohost', amount: 1 } },
    { t: 4.8, type: 'sound', name: 'sale' },
    { t: 4.8, type: 'game', format: 'blind-auction', phase: 'sold', item, budgets: { creator: 20, cohost: 19 }, highBid: null },
  ];
  await fsp.writeFile(path.join(dir, 'events', 'session.jsonl'), events.map((event) => JSON.stringify(event)).join('\n') + '\n');
  const edit = await buildEdit({ projectDir: dir, timeline: timeline as never, id: 'bell', title: 'x', beats: [{ startSec: 1.5, endSec: 10 }], names: { creator: 'Joel', cohost: 'Gremlin' }, avatarDir: path.join(dir, 'no-art') });
  // The silence between the lines is out.
  assert.ok(!edit.cuts.some((cut) => cut.startSec < 5 && cut.endSec > 6.5), JSON.stringify(edit.cuts));
  const sale = (edit.sounds ?? []).filter((cue) => cue.name === 'sale');
  assert.equal(sale.length, 1, 'the sale rings');
  // At the end of the line that decided it, inside the cut.
  assert.ok(edit.cuts.some((cut) => sale[0]!.atSec >= cut.startSec && sale[0]!.atSec <= cut.endSec));
  assert.ok(sale[0]!.atSec > 3.5 && sale[0]!.atSec < 4.2, `the sale rings at ${sale[0]!.atSec}`);
});

// The review of dde92af (5 Dec): widening by the words alone lost lines local Whisper never wrote.

test('a bid the transcript missed, between two kept beats, stays in the Short', () => {
  // The 6b90ef whole game (27 Nov): Gremlin "Three.", Joel "Four." (loud on the mic at 38.4-38.7 s, logged
  // at 39.9 s, not in words.json), Gremlin "Five.". The whole-game beats skip the unwritten bid, and the
  // Short went "Three." straight to "Five.".
  const words = [...line('cohost', 37.6, 'Three.', 0.39), ...line('cohost', 40.49, 'Five.', 0.43), ...line('creator', 41.23, 'Seven okay', 0.4)];
  // (The creator's mic carries the room, so it reads as one long stretch of sound.)
  const spoke = { creator: [{ startSec: 24.83, endSec: 41.67 }], cohost: [{ startSec: 37.61, endSec: 37.94 }, { startSec: 40.2, endSec: 40.89 }] };
  const beats = [{ startSec: 32.75, endSec: 38.29 }, { startSec: 40.34, endSec: 44.05 }];
  const events = [{ t: 37.531, type: 'cohost-reply', text: 'Three.', durationSec: 0.84 }, { t: 39.908, type: 'you-text', text: 'Four.' }, { t: 40.025, type: 'you-text', text: 'four' }, { t: 40.173, type: 'cohost-reply', text: 'Five.', durationSec: 1.08 }];
  const logged = unwrittenLines(events, words, spoke);
  assert.equal(logged.length, 1, `only the unwritten bid: ${JSON.stringify(logged)}`);
  assert.equal(logged[0]!.speaker, 'creator');
  assert.ok(logged[0]!.startSec <= 38.4 && logged[0]!.endSec >= 38.7, `the bid is placed at ${logged[0]!.startSec}-${logged[0]!.endSec}`);
  const kept = (cuts: Cut[], from: number, to: number) => cuts.some((cut) => cut.startSec <= from && cut.endSec >= to);
  assert.ok(!kept(planCuts(beats, spoke, [], 400, { words }), 38.4, 38.7), 'without the log the bid is cut (the dde92af behaviour)');
  assert.ok(kept(planCuts(beats, spoke, [], 400, { words, logged }), 38.4, 38.7), 'with it the bid is kept');
});

test('a line the session log has is not unwritten when the transcript has it, or when nothing was heard', () => {
  const spoke = { creator: [{ startSec: 10, endSec: 11 }], cohost: [] };
  // Written: no extra line.
  assert.deepEqual(unwrittenLines([{ t: 12, type: 'you-text', text: 'Four.' }], line('creator', 10.2, 'Four.'), spoke), []);
  // Silence on the creator's mic where it would have been said: nothing to keep.
  assert.deepEqual(unwrittenLines([{ t: 20, type: 'you-text', text: 'Four.' }], [], spoke), []);
  // A gap too long to be one exchange is not bridged.
  const logged = unwrittenLines([{ t: 12, type: 'you-text', text: 'Four.' }], [], { creator: [{ startSec: 10, endSec: 11 }], cohost: [] });
  const cuts = planCuts([{ startSec: 5, endSec: 9.5 }, { startSec: 14, endSec: 16 }], { creator: [{ startSec: 5, endSec: 9.4 }, { startSec: 10, endSec: 11 }, { startSec: 14.1, endSec: 15.9 }], cohost: [] }, [], 60, { words: [], logged });
  assert.ok(!cuts.some((cut) => cut.startSec < 10.5 && cut.endSec > 10.5), JSON.stringify(cuts));
});

test('a beat that opens on a word the transcript timed late opens where its sound starts', () => {
  // Gremlin's "Six." (6b90ef) is on the voice track from 82.68 s, written at 83.16 s; the beat opened at
  // 83.01 s, on the middle of the word.
  const words = [...line('creator', 80.97, 'five', 0.43), ...line('cohost', 83.16, 'six', 0.36), ...line('creator', 83.73, 'Eight.', 0.46)];
  const spoke = { creator: [{ startSec: 81.43, endSec: 118.56 }], cohost: [{ startSec: 82.68, endSec: 83.24 }] };
  const cuts = planCuts([{ startSec: 79.49, endSec: 81.7 }, { startSec: 83.01, endSec: 84.49 }], spoke, [], 400, { words });
  const opening = cuts.find((cut) => cut.endSec > 83.5)!;
  assert.ok(opening.startSec <= 82.68, `the cut with "six" opens at ${opening.startSec.toFixed(2)} s, after its sound starts at 82.68 s`);
  // The creator's mic carrying the room for half a minute is not a word's onset (the samurai case above).
});

test('two words that run into each other are parted where the sound dips', () => {
  // d7678f (25 Nov): "food." written to end at 303.64 s where "Are" starts; on the mic the dip is at 303.61.
  const levels = [-7, -6, -7, -9, -9, -11, -12, -15, -17, -19, -19, -24, -20, -18, -16, -17, -17].map((db) => 10 ** (db / 20));
  const at = quietestAt([{ offsetSec: 303.5, loud: levels }, { offsetSec: 0, loud: [] }], 303.56, 303.66);
  assert.ok(Math.abs(at - 303.62) < 0.006, `stops at ${at}`);
});
