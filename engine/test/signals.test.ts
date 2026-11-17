import assert from 'node:assert/strict';
import { test } from 'node:test';
import { heat, signalNote, signalsFor } from '../src/render/signals.js';
import { openingWord, repair, type Unit } from '../src/render/moments.js';

const line = (speaker: 'creator' | 'cohost', startSec: number, endSec: number) => ({ speaker, startSec, endSec });
/** Loudness per 50 ms: quiet everywhere, loud between two times. */
const levels = (seconds: number, loud: [number, number][] = []) =>
  Array.from({ length: seconds * 20 }, (_, i) => (loud.some(([a, b]) => i / 20 >= a && i / 20 < b) ? 0.6 : 0.05 + (i % 7) * 0.005));

test('a laugh marks the line before it, even when the creator laughs while talking', () => {
  const lines = [line('creator', 0, 2), line('cohost', 3, 5), line('creator', 6, 9), line('cohost', 30, 32)];
  const flat = { values: levels(40), offsetSec: 0 };
  // Laughs straight after the cohost's line at 5 s.
  let s = signalsFor(lines, { creator: flat, cohost: flat }, [{ text: 'laughs', startSec: 5.6, endSec: 6, speaker: 'creator' }], []);
  assert.deepEqual(s.map((x) => x.laugh), [false, true, false, false]);
  // Laughs in the middle of their own line: it is the cohost's line before that was funny.
  s = signalsFor(lines, { creator: flat, cohost: flat }, [{ text: 'laughing', startSec: 7.5, endSec: 8, speaker: 'creator' }], []);
  assert.deepEqual(s.map((x) => x.laugh), [false, true, false, false]);
  // A sigh is not a laugh.
  s = signalsFor(lines, { creator: flat, cohost: flat }, [{ text: 'sighs', startSec: 5.6, endSec: 6, speaker: 'creator' }], []);
  assert.ok(s.every((x) => !x.laugh));
});

test('loud is loud for that speaker, and two signals together are hot', () => {
  const lines = Array.from({ length: 12 }, (_, i) => line(i % 2 ? 'cohost' : 'creator', i * 4, i * 4 + 2));
  const creator = { values: levels(60, [[8, 10]]), offsetSec: 0 };
  const cohost = { values: levels(60), offsetSec: 0 };
  const s = signalsFor(lines, { creator, cohost }, [], [9.5]);
  assert.equal(s[2]!.loud, true);
  assert.equal(s[2]!.won, true);
  assert.equal(heat(s[2]!), 2);
  assert.match(signalNote(s[2]!, 'Joel'), /HOT: said loud, round won here/);
  assert.equal(s.filter((x) => x.loud).length, 1);
});

test('fast back-and-forth is many changes of speaker close together', () => {
  const quick = [0, 1, 2, 3, 4, 5].map((i) => line(i % 2 ? 'cohost' : 'creator', i, i + 0.8));
  const slow = [20, 30].map((t, i) => line(i ? 'cohost' : 'creator', t, t + 2));
  const flat = { values: levels(40), offsetSec: 0 };
  const s = signalsFor([...quick, ...slow], { creator: flat, cohost: flat }, [], []);
  assert.equal(s[2]!.fast, true);
  assert.equal(s[6]!.fast, false);
});

const unit = (speaker: 'creator' | 'cohost', startSec: number, text: string): Unit => {
  const words = text.split(' ').map((w, i) => ({ text: w, startSec: startSec + i * 0.3, endSec: startSec + i * 0.3 + 0.25, speaker }));
  return { speaker, startSec, endSec: words.at(-1)!.endSec, text, words };
};

test('a stretch opens past "so" and "and", but not past a real first word', () => {
  assert.equal(openingWord(unit('creator', 10, 'So and Thanos can fly?')), 10.6);
  assert.equal(openingWord(unit('creator', 10, 'Thanos can fly?')), 10);
  assert.equal(openingWord(unit('creator', 10, 'So yeah')), 10);
});

test('a cut does not end on a line that trails off with a comma', () => {
  const units = [unit('cohost', 0, 'You are wrong.'), unit('creator', 2, 'I think,'), unit('creator', 4.5, 'he cannot fly.'), unit('cohost', 7, 'He can.')];
  assert.deepEqual(repair(units, [0, 1]), [0, 1, 2]);
});

test('a word Whisper stretched back into a silence is given a believable start', async () => {
  const { trimStart } = await import('../src/render/words.js');
  // "All" given 0.54 s: it starts no earlier than 0.36 s before it ends.
  assert.equal(Math.round(trimStart('All', 1.01, 1.55) * 100) / 100, 1.19);
  // A word of ordinary length is left alone.
  assert.equal(trimStart("let's", 1.61, 1.89), 1.61);
  // A long word may take longer.
  assert.equal(trimStart('superpowers', 5.0, 5.8), 5.0);
});

test('a word said to start in the silence before it is moved to where its sound begins', async () => {
  const { snapToSound } = await import('../src/render/words.js');
  // Loudness every 10 ms: quiet, then speech from 0.50 s to 1.00 s, quiet, speech again from 2.00 s.
  const levels = Array.from({ length: 300 }, (_, i) => ((i >= 50 && i < 100) || i >= 200 ? 0.2 : 0.001));
  const starts = snapToSound(
    [
      { start: 0.2, end: 0.9 }, // given a start 0.3 s before any sound
      { start: 0.6, end: 0.9 }, // already inside the sound: left alone
      { start: 1.4, end: 2.4 }, // starts in the gap, sound comes at 2.0
      { start: 1.1, end: 1.3 }, // no sound inside it at all: left alone
    ],
    levels,
  );
  assert.deepEqual(starts.map((s) => Math.round(s * 100) / 100), [0.5, 0.6, 2, 1.1]);
});
