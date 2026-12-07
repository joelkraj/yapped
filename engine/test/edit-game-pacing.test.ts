import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Cut } from '@yapped/shared';

// The edit's modules read where the projects are when they are loaded, so a temporary folder is set first.
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-game-pacing-'));
const { editStyle, PACING, planCuts, sentencesOf, wholeSentences } = await import('../src/render/autoedit.js');

// Joel's verdict of 2026-12-07: "alot of words are cut out ... we cut context that made the game and banter
// work". The game style is the default edit: it keeps a breath between lines, the edges of every word and
// the rest of a sentence, and leaves the length to whole exchanges and parts (whole-game.ts).

type Said = { text: string; startSec: number; endSec: number; speaker: 'creator' | 'cohost' };
function line(speaker: Said['speaker'], from: number, text: string, each = 0.3): Said[] {
  return text.split(' ').map((word, i) => ({ text: word, startSec: from + i * each, endSec: from + (i + 1) * each - 0.02, speaker }));
}
const covered = (cuts: Cut[], at: number) => cuts.some((cut) => at >= cut.startSec && at <= cut.endSec);
const played = (cuts: Cut[]) => cuts.reduce((sum, cut) => sum + (cut.endSec - cut.startSec), 0);

test('the game style is the edit unless another is asked for', () => {
  const was = process.env.YAPPED_EDIT_STYLE;
  try {
    delete process.env.YAPPED_EDIT_STYLE;
    assert.equal(editStyle(), 'game');
    process.env.YAPPED_EDIT_STYLE = '';
    assert.equal(editStyle(), 'game');
    assert.equal(editStyle('tight'), 'tight');
    assert.equal(editStyle('moment'), 'moment');
    assert.ok(PACING.game.longestGap > PACING.tight.longestGap);
  } finally {
    if (was === undefined) delete process.env.YAPPED_EDIT_STYLE;
    else process.env.YAPPED_EDIT_STYLE = was;
  }
});

test('a breath of 0.7 s between a question and its answer stays in the game style', () => {
  const words = [...line('creator', 10, 'Is that a four?'), ...line('cohost', 11.9, 'It is a four.')];
  const spoke = { creator: [{ startSec: 10, endSec: 11.18 }], cohost: [{ startSec: 11.9, endSec: 13.08 }] };
  const game = planCuts([{ startSec: 9.9, endSec: 13.2 }], spoke, [], 60, { words, style: 'game' });
  assert.equal(game.length, 1, JSON.stringify(game));
  assert.ok(covered(game, 11.5), 'the pause plays');
  // (The fast cut takes it out.)
  const tight = planCuts([{ startSec: 9.9, endSec: 13.2 }], spoke, [], 60, { words, style: 'tight' });
  assert.ok(!covered(tight, 11.5), JSON.stringify(tight));
});

test('in the game style a word the loudness missed keeps its edges, and a line its lead-in', () => {
  // "go five" is under the mic's loudness; Gremlin's answer starts 5 s later.
  const words = [...line('creator', 10, 'I would go five'), ...line('cohost', 16, 'Take it then.')];
  const spoke = { creator: [{ startSec: 10, endSec: 10.6 }], cohost: [{ startSec: 16, endSec: 16.9 }] };
  const five = words[3]!;
  const game = planCuts([{ startSec: 9.9, endSec: 17 }], spoke, [], 60, { words, style: 'game' });
  assert.equal(game.length, 2, JSON.stringify(game));
  assert.ok(game[0]!.endSec >= five.endSec + PACING.game.wordPad[1], `the cut ends ${game[0]!.endSec}, the word ${five.endSec}`);
  assert.ok(game[1]!.startSec <= 16 - PACING.game.wordPad[0], `the answer starts at ${game[1]!.startSec}`);
  const tight = planCuts([{ startSec: 9.9, endSec: 17 }], spoke, [], 60, { words, style: 'tight' });
  assert.ok(tight[0]!.endSec < five.endSec + PACING.game.wordPad[1] && tight[1]!.startSec > 16 - PACING.game.wordPad[0], JSON.stringify(tight));
});

test('in the game style a sentence cut 3 s short is finished, not left as a fragment', () => {
  const words = line('creator', 10, 'So the thing about this whole bunker plan is that nobody ever thinks about the water supply at all.', 0.4);
  const sentences = sentencesOf(words);
  const cut = [{ startSec: 9.9, endSec: 14.1 }];
  const finished = wholeSentences(cut, sentences, [], 60, { finishSec: PACING.game.finishSec, keep: true });
  assert.ok(covered(finished, words.at(-1)!.endSec - 0.05), JSON.stringify(finished));
  // (With the fast cut's 2.5 s it is not.)
  assert.ok(!covered(wholeSentences(cut, sentences, [], 60), words.at(-1)!.endSec - 0.05));
});

test('a whole game over three minutes keeps its pauses: the game style never squeezes under its floor', () => {
  // 100 lines with a second between each: 247 s, and no line or pause in it is anyone's to take out here
  // (whole-game.ts drops whole exchanges or makes parts before a game gets to the edit over the limit).
  const words: Said[] = [];
  const spans: { startSec: number; endSec: number; k: number }[] = [];
  for (let k = 0; k < 100; k++) {
    const t = 5 + k * 2.48;
    words.push(...line(k % 2 ? 'cohost' : 'creator', t, 'one two three four five.'));
    spans.push({ startSec: t, endSec: t + 1.48, k });
  }
  const spoke = { creator: spans.filter((span) => span.k % 2 === 0), cohost: spans.filter((span) => span.k % 2 === 1) };
  const beat = [{ startSec: 4.9, endSec: 5 + 100 * 2.48 }];
  const game = planCuts(beat, spoke, [], 300, { words, style: 'game' });
  assert.equal(game.length, 1, 'every pause plays');
  assert.ok(played(game) > 240, String(played(game)));
  // The fast cut squeezes them out to get under the limit.
  const tight = planCuts(beat, spoke, [], 300, { words, style: 'tight' });
  assert.ok(played(tight) < played(game) - 30, String(played(tight)));
  assert.ok(PACING.game.squeeze.every((gap) => gap >= 0.5));
});

test('a Short opening just after a finished sentence does not open on it (f77276, 2026-12-07 review)', () => {
  // Joel's "No." (to a question the Short leaves out) ends 0.2 s before the beat, inside one stretch of his
  // sound with the "Am I Black Widow?" the Short opens on.
  const words = [
    { text: 'No.', startSec: 412.43, endSec: 412.57, speaker: 'creator' as const },
    ...line('creator', 412.91, 'Am I Black Widow?', 0.35),
    ...line('cohost', 416.98, 'Yes.'),
  ];
  const spoke = { creator: [{ startSec: 412.4, endSec: 414.33 }], cohost: [{ startSec: 416.98, endSec: 417.34 }] };
  for (const style of ['game', 'tight'] as const) {
    const cuts = planCuts([{ startSec: 412.76, endSec: 417.6 }], spoke, [], 500, { words, style });
    assert.ok(!covered(cuts, 412.5), `${style}: it opens on "No." at ${cuts[0]!.startSec}`);
    assert.ok(covered(cuts, 412.95), `${style}: "Am" is kept`);
  }
  // A line still being said where the beat opens is still taken in from its start.
  const going = [...line('creator', 411.9, 'I think I am Black Widow?', 0.3), ...line('cohost', 416.98, 'Yes.')];
  const cuts = planCuts([{ startSec: 412.76, endSec: 417.6 }], { creator: [{ startSec: 411.9, endSec: 413.7 }], cohost: [{ startSec: 416.98, endSec: 417.34 }] }, [], 500, { words: going, style: 'game' });
  assert.ok(covered(cuts, 411.95), 'the line in progress opens from its first word');
});

test("a part opening on the reader's line does not take in the cohost's line just before it on the same track (b5596f, 2026-12-07 review)", () => {
  // Gremlin's jab runs right up to the read, on his own voice track, with no stop written between them.
  const words = [...line('cohost', 189.86, "You're just jealous of my superior line", 0.32), ...line('cohost', 192.17, 'Next, a ten-year food supply.', 0.28), ...line('creator', 194.14, 'Ten-year food supply.', 0.4)];
  const spoke = { creator: [{ startSec: 194.14, endSec: 195.4 }], cohost: [{ startSec: 189.8, endSec: 193.7 }] };
  // (In the recording the reader's span began 0.2 s early, inside Gremlin's last word, so that word and the
  // read were one "sentence", and finishing it took the jab in.)
  for (const readerFrom of [192.17, 191.9]) {
    const reader = [{ startSec: readerFrom, endSec: 193.61 }];
    for (const style of ['game', 'tight'] as const) {
      const cuts = planCuts([{ startSec: 192.16, endSec: 196 }], spoke, reader, 400, { words, style });
      assert.ok(!covered(cuts, 191.5), `${style}, reader from ${readerFrom}: it opens at ${cuts[0]!.startSec}, in Gremlin's line before the part`);
      assert.ok(covered(cuts, 192.3), `${style}: the read is kept`);
    }
  }
  // A beat that opens well into a sentence still gets the start of it.
  const mid = planCuts([{ startSec: 191.2, endSec: 196 }], spoke, [{ startSec: 192.17, endSec: 193.61 }], 400, { words, style: 'game' });
  assert.ok(covered(mid, 189.95), `it opens at ${mid[0]!.startSec}`);
});
