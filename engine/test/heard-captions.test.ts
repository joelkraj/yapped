import test from 'node:test';
import assert from 'node:assert/strict';
import type { LiveEvent } from '@yapped/shared';
import { captionGate } from '../../studio/src/heard-captions.js';
import { cohostTalking, linesAfter, type Line } from '../../studio/src/lines.js';

/**
 * The studio's subtitles and the cohost's moving mouth (an open line, see cohostTalking) as the creator
 * hears the reply: the engine's events go through the caption gate and then into the lines on screen, as
 * live-session.ts does. Reply 2 of the bunker draft: "Knew it." (0.7 s) then "Then let's see how you
 * handle it." (0.9 s), arriving in a burst well before it plays.
 */
function screen() {
  let lines: Line[] = [];
  const gate = captionGate((event) => (lines = linesAfter(lines, event)));
  return {
    gate,
    get cohost() {
      return lines.filter((line) => line.who === 'cohost').map((line) => line.text);
    },
    get talking() {
      return cohostTalking(lines);
    },
  };
}

/** The reply as the engine sends a chain voice's: each sentence's words just ahead of its first sound. */
function arrives(s: ReturnType<typeof screen>, at: number) {
  s.gate.take({ type: 'cohost-start', reply: 2, latencyMs: 400 }, null, at);
  s.gate.take({ type: 'cohost-text', delta: 'Knew it.', atMs: 0 }, null, at);
  s.gate.sound(700);
  s.gate.take({ type: 'cohost-text', delta: " Then let's see how you handle it.", atMs: 700 }, null, at);
  s.gate.sound(900);
  s.gate.take({ type: 'cohost-done' }, null, at);
}

test('a sentence goes on screen when its sound is heard, and the line closes when the voice stops', () => {
  const s = screen();
  arrives(s, 0);
  // All of it has arrived; none of it is playing yet (the player starts it 100 ms on).
  assert.deepEqual(s.cohost, ['']);
  assert.equal(s.talking, true);
  s.gate.tick(null, 50);
  assert.deepEqual(s.cohost, ['']);
  s.gate.tick(10, 110);
  assert.deepEqual(s.cohost, ['Knew it.']);
  s.gate.tick(690, 790);
  assert.deepEqual(s.cohost, ['Knew it.']);
  s.gate.tick(705, 805);
  assert.deepEqual(s.cohost, ["Knew it. Then let's see how you handle it."]);
  // Its last word is still sounding: the mouth still moves.
  s.gate.tick(1500, 1600);
  assert.equal(s.talking, true);
  s.gate.tick(1600, 1700);
  assert.equal(s.talking, false);
  assert.equal(s.gate.waiting, 0);
});

test('cut off before its second sentence sounded: that sentence is never a subtitle', () => {
  const s = screen();
  arrives(s, 0);
  s.gate.tick(500, 600);
  assert.deepEqual(s.cohost, ['Knew it.']);
  // The creator talks over it: the studio stops it and closes its line (you-start).
  s.gate.cut();
  s.gate.take({ type: 'you-start' }, 500, 600);
  for (let t = 600; t < 4000; t += 40) s.gate.tick(t - 100, t);
  assert.deepEqual(s.cohost, ['Knew it.']);
  assert.equal(s.talking, false);
});

test('cut off while its words were still arriving: what comes after the cut is not shown, and the end closes the line', () => {
  const s = screen();
  s.gate.take({ type: 'cohost-start', reply: 3, latencyMs: 400 }, null, 0);
  s.gate.take({ type: 'cohost-text', delta: 'Six.', atMs: 0 }, null, 0);
  s.gate.sound(400);
  s.gate.tick(450, 550);
  s.gate.cut();
  // (The studio drops words that arrive after a cut; the end of the reply still comes.)
  s.gate.take({ type: 'cohost-done' }, 450, 600);
  assert.deepEqual(s.cohost, ['Six.']);
  assert.equal(s.talking, false);
});

test('a voice whose words do not say where they sound has them shown as they arrive, as before', () => {
  const s = screen();
  s.gate.take({ type: 'cohost-start', reply: 1, latencyMs: 300 }, null, 0);
  s.gate.take({ type: 'cohost-text', delta: 'Bold of you' }, null, 0);
  s.gate.sound(1000);
  s.gate.take({ type: 'cohost-text', delta: ' to open with that.' }, null, 10);
  assert.deepEqual(s.cohost, ['Bold of you to open with that.']);
  s.gate.take({ type: 'cohost-done' }, null, 20);
  assert.equal(s.talking, false);
});

test('a reply whose sound never plays does not leave the mouth moving, and its words are not shown', () => {
  const s = screen();
  arrives(s, 0);
  for (let t = 0; t < 3500; t += 40) s.gate.tick(null, t);
  assert.equal(s.talking, true, 'still within the time it would have taken to play');
  for (let t = 3500; t < 4000; t += 40) s.gate.tick(null, t);
  assert.equal(s.talking, false);
  assert.deepEqual(s.cohost, ['']);
});

test('the next reply starting puts out what was waiting from the last one first, in order', () => {
  const s = screen();
  arrives(s, 0);
  s.gate.tick(100, 200);
  s.gate.take({ type: 'cohost-start', reply: 3, latencyMs: 200 }, null, 300);
  s.gate.take({ type: 'cohost-text', delta: 'Six.', atMs: 0 } as LiveEvent, null, 300);
  s.gate.sound(400);
  s.gate.tick(50, 400);
  assert.deepEqual(s.cohost, ["Knew it. Then let's see how you handle it.", 'Six.']);
});
