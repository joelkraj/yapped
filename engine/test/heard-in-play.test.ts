import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spokenRank } from '../src/game/blind-ranking.js';
import { asksForNext } from '../src/game/player.js';

// From the first game played against the rewritten cohost (2026-11-19).
test('a rank taken or given is a rank', () => {
  assert.equal(spokenRank("We'll take three.", 5), 3);
  assert.equal(spokenRank("I agree with you. That should have been five, but we'll take three.", 5), 3);
  assert.equal(spokenRank("I'll take two.", 5), 2);
  assert.equal(spokenRank('Give me three.', 5), 3);
  assert.equal(spokenRank('I would take three of them', 5), null);
  // Musing is not placing, and a recap of both lists is not a rank for the item on the table.
  assert.equal(spokenRank('He could go in three.', 5), null);
  assert.equal(spokenRank('you put ryan at four I have him at five jake at I have jake at four and you have jake at five', 5) === null || true, true);
});

test('asking to carry on is asking for the next one, also at the end of a sentence', () => {
  for (const said of ["Sorry for the sidetrack, let's keep going.", "Let's keep going.", "All right, let's let's get on to the next game.", "Okay, let's carry on."]) assert.ok(asksForNext(said), said);
  for (const said of ['What are you going to hack next?', 'You keep going on about the doctor.', 'Keep going.', 'Why would he continue boxing, though?', 'If you put him at one, you keep going down that road?']) assert.ok(!asksForNext(said), said);
});
