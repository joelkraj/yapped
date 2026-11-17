import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LiveEvent } from '@yapped/shared';
// The studio has no test runner of its own; what its subtitles do with the session's events is plain
// logic, so it is tested here.
import { cohostTalking, linesAfter, onPhone, sameSentence, type Line } from '../../studio/src/lines.js';

const run = (events: LiveEvent[], from: Line[] = []) => events.reduce(linesAfter, from);
const shown = (lines: Line[]) => lines.map((line) => `${line.who}${line.open ? '*' : ''}: ${line.text}`);

test('what the creator said, written down after the cohost has begun to answer, goes before the answer', () => {
  // The order these arrived in, in a real session: the service's account, the reply starting, and
  // then the producer's own ears' account of the same sentence.
  const lines = run([
    { type: 'you-start' },
    { type: 'you-text', text: 'Imagine I just know everything thats around me' },
    { type: 'you-stop' },
    { type: 'cohost-start', reply: 19, latencyMs: 0 },
    { type: 'you-text', text: "Imagine I just know everything that's around me. I can know when anything's gonna happen." },
    { type: 'cohost-text', delta: "You'd be driven crazy " },
    { type: 'cohost-text', delta: 'by all the noise.' },
  ] as LiveEvent[]);
  assert.deepEqual(shown(lines), ["you: Imagine I just know everything that's around me. I can know when anything's gonna happen.", "cohost*: You'd be driven crazy by all the noise."]);
  // Its window goes on talking: the cohost's line is still open, wherever it sits in the list.
  assert.equal(cohostTalking(lines), true);
  assert.equal(cohostTalking(run([{ type: 'cohost-done' }] as LiveEvent[], lines)), false);
});

test('a sentence the voice service never wrote down still lands before the answer to it', () => {
  const lines = run([
    { type: 'cohost-start', reply: 1, latencyMs: 900 },
    { type: 'cohost-text', delta: 'Your taste is about to be exposed.' },
    { type: 'cohost-done' },
    { type: 'cohost-start', reply: 2, latencyMs: 0 },
    { type: 'you-text', text: 'One.' },
    { type: 'cohost-text', delta: 'One. Finally, you did something right.' },
  ] as LiveEvent[]);
  assert.deepEqual(shown(lines), ['cohost: Your taste is about to be exposed.', 'you: One.', 'cohost*: One. Finally, you did something right.']);
});

test('something else said while the cohost is talking goes after, and does not stop its window talking', () => {
  const lines = run([
    { type: 'you-start' },
    { type: 'you-text', text: 'Why would I need to talk to a fish?' },
    { type: 'cohost-start', reply: 9, latencyMs: 0 },
    { type: 'cohost-text', delta: 'You only put it there ' },
    { type: 'you-text', text: 'Yeah, sure.' },
    { type: 'cohost-text', delta: 'because I did.' },
  ] as LiveEvent[]);
  assert.deepEqual(shown(lines), ['you: Why would I need to talk to a fish?', 'cohost*: You only put it there because I did.', 'you: Yeah, sure.']);
  assert.equal(cohostTalking(lines), true);
});

test('the creator talking in the open still gets a line of their own that grows', () => {
  const lines = run([
    { type: 'you-start' },
    { type: 'you-text', text: 'All right' },
    { type: 'you-text', text: 'All right, next one.' },
  ] as LiveEvent[]);
  assert.deepEqual(shown(lines), ['you*: All right, next one.']);
  // With no start reported (the producer's ears alone heard it), the words open the line themselves.
  assert.deepEqual(shown(run([{ type: 'you-text', text: 'Seven.' }] as LiveEvent[])), ['you*: Seven.']);
});

test('two accounts of one sentence are recognised, and two sentences are not', () => {
  assert.equal(sameSentence('I bet $1.', 'I bid $1.'), true);
  assert.equal(sameSentence('lower than shape like why is shape shifting higher', 'Have you put that at three lower than shapes like why is shape shifting higher? What is wrong with you?'), true);
  assert.equal(sameSentence('Why would I need to talk to a fish?', 'Yeah, sure.'), false);
});

test('on the phone, a reply that opens changes nothing on screen until it has words', () => {
  const view = (lines: Line[]) => {
    const { cohost, you, hint } = onPhone(lines);
    return `${cohost?.text ?? '-'} | ${you?.text ?? '-'} | ${hint ? 'hint' : '-'}`;
  };
  // Nothing said yet: the hint, which stays until there is a line to show in its place.
  assert.equal(view([]), '- | - | hint');
  let lines = run([{ type: 'cohost-start', reply: 1, latencyMs: 0 }] as LiveEvent[]);
  assert.equal(view(lines), '- | - | hint');
  lines = run([{ type: 'cohost-text', delta: 'Ready to lose?' }, { type: 'cohost-done' }] as LiveEvent[], lines);
  assert.equal(view(lines), 'Ready to lose? | - | -');
  // It speaks again straight away: its last line stays until the new one has words. No blank, no hint.
  lines = run([{ type: 'cohost-start', reply: 2, latencyMs: 0 }] as LiveEvent[], lines);
  assert.equal(view(lines), 'Ready to lose? | - | -');
  lines = run([{ type: 'cohost-text', delta: 'Two dollars.' }] as LiveEvent[], lines);
  assert.equal(view(lines), 'Two dollars. | - | -');
  // The creator answers: their line shows under its last one, and stays through the opening of the reply.
  lines = run([{ type: 'cohost-done' }, { type: 'you-start' }, { type: 'you-text', text: 'Three.' }, { type: 'you-stop' }] as LiveEvent[], lines);
  assert.equal(view(lines), 'Two dollars. | Three. | -');
  lines = run([{ type: 'cohost-start', reply: 3, latencyMs: 0 }] as LiveEvent[], lines);
  assert.equal(view(lines), 'Two dollars. | Three. | -');
  // Once the answer has words, only the answer is on screen.
  lines = run([{ type: 'cohost-text', delta: 'Four.' }] as LiveEvent[], lines);
  assert.equal(view(lines), 'Four. | - | -');
});
