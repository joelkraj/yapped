import assert from 'node:assert/strict';
import { test } from 'node:test';
// The studio has no test runner of its own; this is plain logic, so it is tested here.
import { HOLD_FOR_MS, RESUME_AFTER_QUIET_MS, holdStep, holdsReply, type Held } from '../../studio/src/hold.js';

/** Feed a held reply a stretch of microphone, 20 ms at a time: so long of the creator's voice, then quiet. Returns what became of it, and when. */
function after(talkMs: number, quietMs = 2000): { end: 'resume' | 'drop' | 'wait'; atMs: number } {
  const held: Held = { talkMs: 0, quietMs: 0 };
  let at = 0;
  for (; at < talkMs + quietMs; at += 20) {
    const step = holdStep(held, at < talkMs, 20);
    if (step !== 'wait') return { end: step, atMs: at + 20 };
  }
  return { end: 'wait', atMs: at };
}

test('a reply talked over as it begins is held, and one that has been sounding a while is cut off', () => {
  // Both real cases: the reply had sounded for 0.67 s when their voice stopped it.
  assert.ok(holdsReply(0.67, false));
  assert.ok(holdsReply(0.2, false));
  // They heard two seconds of it and answered: that is an interruption.
  assert.ok(!holdsReply(2.0, false));
  // Held once already and talked over again: it is not held a second time.
  assert.ok(!holdsReply(0.67, true));
});

test('one trailing word and the held reply starts again; a new sentence and it is dropped', () => {
  // "authentically": about a quarter of a second more of their voice after the reply stopped, then quiet.
  const tail = after(260);
  assert.equal(tail.end, 'resume');
  assert.equal(tail.atMs, 260 + RESUME_AFTER_QUIET_MS); // back a third of a second after their last sound, not four seconds
  // "You're just using my logic.": a sentence of its own, a second and a half more. The reply answered
  // what came before it, so it is dropped, and the cohost answers the new sentence instead.
  const sentence = after(1500);
  assert.equal(sentence.end, 'drop');
  assert.ok(sentence.atMs <= HOLD_FOR_MS + 40);
  // A breath between two words is not the end: quiet shorter than the wait does not start it again.
  const held: Held = { talkMs: 0, quietMs: 0 };
  for (let i = 0; i < 5; i++) assert.equal(holdStep(held, true, 20), 'wait');
  for (let i = 0; i < 10; i++) assert.equal(holdStep(held, false, 20), 'wait'); // 200 ms of breath
  assert.equal(holdStep(held, true, 20), 'wait');
  assert.equal(held.quietMs, 0);
  // Nothing at all after it stopped: it starts again as soon as the quiet is long enough.
  assert.deepEqual(after(0), { end: 'resume', atMs: RESUME_AFTER_QUIET_MS });
});
