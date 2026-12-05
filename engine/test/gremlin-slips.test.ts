import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getPersona, slipIn, slipNote } from '../src/cohost/persona.js';

/**
 * What the Gremlin review of 2026-12-04 (research/gremlin-review.md) found slipping past the checks on
 * its finished lines, in its own words from his recorded sessions: lines about the pace of the game
 * that are no banned phrase, and lines that say how the game or the model works. Each is told after
 * the line, by kind and never by its words, like every other slip.
 */

test('lines about the pace of the game are caught as moving him along, in the words it really used', async () => {
  const persona = await getPersona('gremlin');
  for (const line of [
    // 2026-11-27T19-46-20, while the game had stalled (t=112 to 255).
    "No worries, we've got plenty of time.",
    "Let's keep going.",
    "I'm ready for the next one.",
    "Yeah, let's just wait a second.",
    "Let's just wait a second.",
    // Earlier sessions.
    'Stop stalling and read the next one.',
    'Bring on the next one.',
    "Yeah, let's keep it moving.",
    "Seriously, I'm just sitting here waiting for the next one.",
    'Take your time.',
    'Hurry up, Joel.',
  ]) {
    assert.equal(slipIn(line, persona)?.kind, 'hurry', line);
  }
});

test('lines with the same words that are not about the pace are not slips', async () => {
  const persona = await getPersona('gremlin');
  for (const line of [
    "Fine, let's go next.",
    'Give me a second.',
    'I can wait for a better one.',
    "I'm waiting for the good one.",
    "Let's go! That's mine.",
    'Keep going, I love watching you lose money.',
    "I've got time for a dog, not a lasagne.",
    'The next one better be a dog.',
    'Wait, what kind?',
    "I'm saving my money for the next one.",
    'Six. I am not moving on this.',
  ]) {
    assert.equal(slipIn(line, persona), null, line);
  }
});

test('lines that say how the game or the model works are a slip of their own, with a note that sends it to the thing', async () => {
  const persona = await getPersona('gremlin');
  // 2026-11-17T15-44-25, three times (t=27, 47 and 129): its tool working said out loud.
  assert.equal(slipIn('To make the thought process simpler, no further moves are required here.', persona)?.kind, 'narrates');
  assert.equal(slipIn('No more moves are needed from me.', persona)?.kind, 'narrates');
  assert.equal(slipIn('As the cohost, I have to bid.', persona)?.kind, 'narrates');
  for (const line of ["I'm not moving. Six.", 'Those are the rules, Joel. Mine.', 'My move. Seven.', 'I think my process is fine.']) assert.equal(slipIn(line, persona), null, line);
  const note = slipNote('narrates');
  assert.match(note, /what you think of the thing/);
  // (The note names the kind of slip and never the words, so they are not put back in its head.)
  assert.doesNotMatch(note, /thought process|further moves|required/i);
});

test("none of the persona's own example lines is caught by the new checks", async () => {
  const persona = await getPersona('gremlin');
  const examples = [...persona.spokenExamples, ...Object.values((persona as { gameExamples?: Record<string, string[]> }).gameExamples ?? {}).flat()].map((line) => line.replace(/^\[[^\]]*\]\s*/, ''));
  assert.ok(examples.length > 50);
  const caught = examples.filter((line) => ['hurry', 'narrates'].includes(slipIn(line, persona)?.kind ?? ''));
  assert.deepEqual(caught, []);
});
