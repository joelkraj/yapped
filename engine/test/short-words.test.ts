import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { judgeShortWord, readSpan, voiceTrail, VOICED_MS } from '../src/live/short-words.js';
import { onlyStockPhrase, roomScrap } from '../src/live/socket.js';
import type { EarsTiming } from '../src/live/ears.js';

/**
 * Every stock-phrase reading the ears made in the four live logs of 2026-11-27, with the studio's
 * you-start and you-stop around them (copied from projects/_live-logs; the originals are only read).
 * The studio's word on a voice then was loudness alone, and took the fan's rumble for talk: as evidence
 * of a voice it is the most generous there is, which is the hard case for this decision.
 */
type Entry = { log: string; line: number; t: number; type: string; text?: string; timing?: EarsTiming };
const here = path.dirname(fileURLToPath(import.meta.url));
const entries: Entry[] = fs
  .readFileSync(path.join(here, 'fixtures', '2026-11-27-stock-words.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line) as Entry);

/** Each reading with how much of its own stretch the studio heard as a voice. */
function replay() {
  const out: { entry: Entry; voicedMs: number }[] = [];
  for (const log of new Set(entries.map((entry) => entry.log))) {
    const trail = voiceTrail(10 * 60_000);
    let talking: number | null = null;
    for (const entry of entries.filter((one) => one.log === log)) {
      const at = entry.t * 1000;
      if (entry.type === 'you-start') talking = at;
      else if (entry.type === 'you-stop') {
        if (talking !== null) trail.voiced(talking, at);
        talking = null;
      } else {
        // A stretch still going when the reading came counts up to it.
        if (talking !== null) trail.voiced(talking, at);
        const span = readSpan(at, entry.timing);
        out.push({ entry, voicedMs: trail.voicedMs(span.from, span.to) });
      }
    }
  }
  return out;
}

test('the stray "you" of 2026-11-27T22-05-56 (line 41): voiced but read at -0.94, it is the room, where the old rule let it through', () => {
  const stray = replay().find(({ entry }) => entry.log === '2026-11-27T22-05-56' && entry.line === 41)!;
  assert.equal(stray.entry.text, 'you');
  // The studio heard a voice under it (you-start 9.1, you-stop 10.2), so the old exemption applied.
  assert.ok(stray.voicedMs >= VOICED_MS, `${stray.voicedMs} ms of voice`);
  assert.equal(roomScrap(stray.entry.text!, stray.entry.timing, true), false, 'the old rule kept it');
  assert.deepEqual(judgeShortWord(true, stray.entry.timing, stray.voicedMs), { keep: false, reason: 'unsure-voiced', voicedMs: stray.voicedMs });
});

test('replayed over every stock reading of 2026-11-27: his own Okays are kept, and the room\'s "you"s and "Thank you."s are not, even with the rumble taken for a voice', () => {
  const all = replay();
  assert.ok(all.length >= 35, `${all.length} readings`);
  // His: small.en's "Okay"s, among them the soft -0.53 of 21-11-16 t=63 and 22-05-56 t=163.
  const his = all.filter(({ entry }) => entry.timing?.by === 'small.en' && /^okay/i.test(entry.text!));
  assert.ok(his.length >= 5);
  for (const { entry, voicedMs } of his) assert.equal(judgeShortWord(true, entry.timing, voicedMs).keep, true, `${entry.log} t=${entry.t} "${entry.text}" at ${entry.timing?.logprob}`);
  assert.ok(his.some(({ entry, voicedMs }) => entry.timing?.logprob === -0.53 && voicedMs >= VOICED_MS), 'the soft Okay is kept for the voice under it');
  // The room: the readings by medium that evening were the rumble, a breath, or the cohost in the mic.
  // With no voice in their stretch, as the microphone's own test now hears the rumble, every one goes.
  const room = all.filter(({ entry }) => entry.timing?.by === 'medium');
  assert.ok(room.length >= 30);
  for (const { entry } of room) assert.equal(judgeShortWord(true, entry.timing, 0).keep, false, `${entry.log} t=${entry.t} "${entry.text}" at ${entry.timing?.logprob}`);
  // With the studio's old loudness taken for a voice, the stray of 22-05-56 and the rest still go but
  // for five of 19-46-20's rumble read at -0.53 to -0.6: those lean on the microphone's test.
  const kept = room.filter(({ entry, voicedMs }) => judgeShortWord(true, entry.timing, voicedMs).keep);
  assert.ok(kept.length <= 5, kept.map(({ entry }) => `${entry.t} ${entry.text}`).join(', '));
  for (const { entry } of kept) {
    assert.equal(entry.log, '2026-11-27T19-46-20');
    assert.ok(entry.timing!.logprob! >= -0.6);
  }
});

test('never every "you": a sure one is kept with or without a voice, an unsure one over a voice is kept, and only an unsure one with none in its stretch goes', () => {
  assert.equal(judgeShortWord(onlyStockPhrase('you'), { logprob: -0.3 }, 0).keep, true);
  assert.equal(judgeShortWord(onlyStockPhrase('You.'), { logprob: -0.55 }, 400).keep, true);
  assert.equal(judgeShortWord(onlyStockPhrase('you'), { logprob: -0.55 }, 40).keep, false, 'a blip is not a voice');
  assert.equal(judgeShortWord(onlyStockPhrase('you'), { logprob: -0.55 }, 0).reason, 'unsure-unvoiced');
  assert.equal(judgeShortWord(onlyStockPhrase('you'), { logprob: -0.94 }, 1100).reason, 'unsure-voiced');
  assert.equal(judgeShortWord(onlyStockPhrase('Okay.'), { nothing: true }, 800).keep, false);
  // Ears that say nothing of how sure they were are left to the tests after this one, as before.
  assert.equal(judgeShortWord(onlyStockPhrase('you'), {}, 0).reason, 'no-confidence');
});

test('short replies with more than a stock word in them are never judged here, however unsure the reading', () => {
  for (const said of ['yeah you', 'you did', 'You did.', 'you?', 'Seven.', '3', 'you can have it']) {
    assert.equal(judgeShortWord(onlyStockPhrase(said), { logprob: -1.2 }, 0).keep, true, said);
  }
});

test("a reading's own stretch: voice before it began or after its last sound does not count", () => {
  const trail = voiceTrail();
  const now = 100_000;
  const timing = { audio: 800, quiet: 500, behind: 100 };
  const span = readSpan(now, timing);
  // Its last sound was quiet + behind before it arrived.
  assert.equal(span.to, now - 600 + 200);
  trail.voiced(span.from - 3000, span.from - 100); // an earlier line of his
  assert.equal(trail.voicedMs(span.from, span.to), 0);
  trail.voiced(span.to - 300, span.to - 100);
  trail.voiced(span.to - 100, span.to - 80); // blocks that follow on are one stretch
  assert.equal(trail.voicedMs(span.from, span.to), 220);
  trail.voiced(span.to + 50, now); // the next line, begun after it
  assert.equal(trail.voicedMs(span.from, span.to), 220);
});
