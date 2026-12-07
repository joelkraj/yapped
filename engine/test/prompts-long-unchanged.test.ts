import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PICK, PICK_SHORT, REVIEW, REVIEW_SHORT } from '../src/render/moments.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const here = path.dirname(fileURLToPath(import.meta.url));

test('the long-form prompts are byte for byte what they were before the 2026-12-07 short prompts', () => {
  // (Hashes of PICK and REVIEW at 2116ea0. A long recording's windows are long-form's: they are not changed.)
  assert.equal(sha(PICK), '96e06789db429cf811013e3616ed5e835dba93ad5de3b4b19ce396c63a1bc28a');
  assert.equal(sha(REVIEW), '68f94f6c1a2b580d4d65b8fd1f3a16589479e7c475bc689afff59dde8d918666');
});

test('a short session is picked with the short prompts: one unbroken stretch, the game whole first, a solo moment only when great', () => {
  assert.doesNotMatch(PICK_SHORT, /Skip sentences freely/);
  assert.match(PICK_SHORT, /A pick is one unbroken stretch: every line between its first and last stays, apart from talk about the mic, the call or a glitch\./);
  assert.match(PICK_SHORT, /The best Short is usually a whole round or challenge from its setup to its result and the reaction, up to three minutes\./);
  assert.match(PICK_SHORT, /Propose a solo moment only when it is absolutely great/);
  assert.match(PICK_SHORT, /END on the strongest line, after the reaction to it/);
  assert.doesNotMatch(PICK_SHORT, /about 15 to 45 seconds/);
  assert.match(REVIEW_SHORT, /- drop: runs of sentences inside the cut that are only talk about the mic, the call or a glitch\. Nothing else may be dropped\./);
  assert.match(REVIEW_SHORT, /It may never cut the reaction to a result/);
  assert.match(REVIEW_SHORT, /put back whatever a viewer needs to follow the first line \(the question, the item read, the joke's setup\), however long/);
  assert.match(REVIEW_SHORT, /8 or more for hook and payoff means you would post this alone, out of the game/);
  // pickMoments asks with the short prompts, and long-select with the long ones.
  const moments = fs.readFileSync(path.join(here, '..', 'src', 'render', 'moments.ts'), 'utf8');
  const pick = moments.slice(moments.indexOf('export async function pickMoments'));
  assert.match(pick, /content: PICK_SHORT \+ taste\(channel\)/);
  assert.match(pick, /content: REVIEW_SHORT \}/);
  assert.doesNotMatch(pick, /content: PICK \+|content: REVIEW \}/);
  const long = fs.readFileSync(path.join(here, '..', 'src', 'editing', 'long-select.ts'), 'utf8');
  assert.match(long, /content: PICK \+ WINDOW_NOTE/);
  assert.match(long, /content: REVIEW \}/);
});
