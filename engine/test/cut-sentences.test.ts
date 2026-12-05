import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Cut } from '@yapped/shared';

// The edit's modules read where the projects are when they are loaded, so a temporary folder is set first.
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-cut-sentences-'));
const { planCuts, sentencesOf, splitSentences, wholeSentences } = await import('../src/render/autoedit.js');

// The 5 Dec cut audit: every cut of every Short and whole game of the 19 evaluation sessions, re-cut on
// copies, checked for an edge inside a word or a sentence kept in part. Before: 103 sentences split, most
// of them words the tracks' loudness missed. Each case below is the shape of a real one, reduced.

type Said = { text: string; startSec: number; endSec: number; speaker: 'creator' | 'cohost' };
function line(speaker: Said['speaker'], from: number, text: string, each = 0.3): Said[] {
  return text.split(' ').map((word, i) => ({ text: word, startSec: from + i * each, endSec: from + (i + 1) * each - 0.02, speaker }));
}
const kept = (cuts: Cut[], word: { startSec: number; endSec: number }) => cuts.some((cut) => (word.startSec + word.endSec) / 2 >= cut.startSec && (word.startSec + word.endSec) / 2 <= cut.endSec);

test('a word said under the loudness the tracks are read by is not cut out as silence', () => {
  // f9340e whole game: "All right, I'll go" kept and "five", the bid, dropped; Gremlin's "Take" kept without "it.".
  const words = [...line('creator', 48.5, "All right, I'll go"), { text: 'five.', startSec: 49.88, endSec: 50.31, speaker: 'creator' as const }, ...line('cohost', 50.4, 'Take it.')];
  // The mic's loudness has the first four words only; the voice track has "Take" only.
  const spoke = { creator: [{ startSec: 48.5, endSec: 49.7 }], cohost: [{ startSec: 50.4, endSec: 50.7 }] };
  const cuts = planCuts([{ startSec: 48.4, endSec: 51.2 }], spoke, [], 60, { words });
  for (const word of words) assert.ok(kept(cuts, word), `"${word.text}" (${word.startSec}-${word.endSec}) is cut out: ${JSON.stringify(cuts)}`);
  assert.deepEqual(splitSentences(cuts, sentencesOf(words)), []);
});

test("the reader's line on the cohost's track is a sentence of its own", () => {
  // b5596f: Gremlin's reply is broken off by the reader ("superior line of - Next, a ten-year food supply.").
  const words = [...line('cohost', 189.8, "You're just jealous of my superior line"), ...line('cohost', 192.14, 'Next, a ten-year food supply.')];
  const reader = [{ startSec: 191.96 + 0.2, endSec: 193.8 }];
  const sentences = sentencesOf(words, reader);
  assert.equal(sentences.length, 2);
  assert.equal(sentences[1]!.map((w) => w.text).join(' '), 'Next, a ten-year food supply.');
});

test('a sentence split by a cut edge is finished when little of it is missing, or most of it was kept', () => {
  const words = [...line('cohost', 10, 'No, but every old cartoon ever made.'), ...line('creator', 14, 'I guess.')];
  const sentences = sentencesOf(words);
  // The cut kept "No, but every" and stopped.
  const cuts = wholeSentences([{ startSec: 9.9, endSec: 10.85 }, { startSec: 13.9, endSec: 14.7 }], sentences);
  for (const word of words) assert.ok(kept(cuts, word), `"${word.text}" is still cut out`);
  assert.deepEqual(splitSentences(cuts, sentences), []);
});

test('a fragment of a long sentence the cut otherwise leaves out is taken out, not finished', () => {
  // 41a022 whole game: a beat reached in and kept "food" alone out of "food in the can is not gonna help you".
  const long = line('creator', 157.36, 'food in the can is not gonna help you at all, believe me, it really is not', 0.4);
  const before = line('cohost', 150, 'Eight dollars on that fooled me.');
  const words = [...before, ...long];
  const sentences = sentencesOf(words);
  const cuts = wholeSentences([{ startSec: 149.9, endSec: 152.0 }, { startSec: 157.3, endSec: 157.77 }], sentences);
  assert.ok(!kept(cuts, long[0]!), 'the lone "food" is still in');
  assert.ok(kept(cuts, before[0]!) && kept(cuts, before.at(-1)!), 'the sentence before it was lost');
  assert.deepEqual(splitSentences(cuts, sentences), []);
});

test("finishing a sentence takes in another speaker's word said across its edge, and the sentence that word is in", () => {
  // 41a022: Joel's "What are you talking about?" starts under the end of Gremlin's "kitties, dogs, Joel."
  const gremlin = [
    { text: 'kitties', startSec: 159.96, endSec: 160.6, speaker: 'cohost' as const },
    { text: 'dogs', startSec: 160.81, endSec: 161.24, speaker: 'cohost' as const },
    { text: 'Joel.', startSec: 161.69, endSec: 162.12, speaker: 'cohost' as const },
  ];
  const joel = line('creator', 162.03, 'What are you talking about?', 0.25);
  const sentences = sentencesOf([...gremlin, ...joel]);
  const cuts = wholeSentences([{ startSec: 162.14, endSec: 163.5 }], sentences);
  assert.ok(kept(cuts, joel[0]!), '"What" is still cut out');
  assert.deepEqual(splitSentences(cuts, sentences), []);
});

test('a sentence is never finished into a stretch the creator left out', () => {
  const words = line('creator', 10, 'I really think that this one is the best of them all');
  const out = [{ startSec: 11.5, endSec: 14 }];
  const cuts = wholeSentences([{ startSec: 9.9, endSec: 11.4 }], sentencesOf(words), out);
  assert.ok(cuts.every((cut) => cut.endSec <= 11.5), `a cut reaches into what was left out: ${JSON.stringify(cuts)}`);
});

test('a result rings only when the Short has begun by then and keeps some of its round', async () => {
  const { roundKept } = await import('../src/render/autoedit.js');
  // f77276: the Short opens at 416.7 s, a second after the win at 415.6 s.
  assert.equal(roundKept(415.6, 360, [{ startSec: 416.7, endSec: 421 }]), false);
  // 6b90ef samurai: the stretch with "Take it." opens at 42.97 s and the sale is at 42.98 s.
  assert.equal(roundKept(42.98, 35, [{ startSec: 13, endSec: 19 }, { startSec: 42.97, endSec: 44 }]), true);
  // A round whose every line was left out, between two kept stretches, is not kept.
  assert.equal(roundKept(162, 155, [{ startSec: 100, endSec: 150 }, { startSec: 166, endSec: 180 }]), false);
});

test("a Short's first frame shows the board of its first line, not the item before it", async () => {
  const { openOnFirstItem } = await import('../src/render/autoedit.js');
  const frame = (startSec: number, endSec: number, label?: string, final = false) => ({ startSec, endSec, mode: 'auction' as const, title: 'BUNKER', ...(label ? { center: { label } } : {}), sides: { creator: { name: 'Joel', slots: [] }, cohost: { name: 'Gremlin', slots: [] } }, final });
  // b6e509: the Short opens 0.16 s before "Next: a pet tiger." on the firm handshake's board.
  const boards = [frame(0, 285, 'A firm handshake'), frame(285, 304.08, 'A firm handshake'), frame(304.08, 313, 'A pet tiger'), frame(313, 400, 'A pet tiger')];
  const words = [{ text: 'Next,', startSec: 304.24, endSec: 304.5, speaker: 'cohost' }, { text: 'a', startSec: 304.5, endSec: 304.6, speaker: 'cohost' }];
  const out = openOnFirstItem(boards, [{ startSec: 303.92, endSec: 310 }], words);
  const shown = out.find((f) => 303.92 >= f.startSec && 303.92 < f.endSec);
  assert.equal(shown?.center?.label, 'A pet tiger');
  // Later changes are left as they are.
  assert.equal(out.at(-1)!.startSec, 313);
  // A Short that opens on its item already up is left alone.
  assert.deepEqual(openOnFirstItem(boards, [{ startSec: 305, endSec: 310 }], [{ text: 'Two.', startSec: 305.3, endSec: 305.6, speaker: 'creator' }]), boards);
});
