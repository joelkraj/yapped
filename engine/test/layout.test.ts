import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matteIsClean, MISSES_ALLOWED, whyNotStudio } from '../src/render/layout.js';

const ready = { formats: ['blind-auction'], hasCamera: true, hasPuppet: true, hasRoom: true };

test('a draft or a card game with a puppet, a room and a camera is rendered in the studio', () => {
  assert.equal(whyNotStudio(ready), null);
  assert.equal(whyNotStudio({ ...ready, formats: ['who-am-i'] }), null);
});

test('anything the studio cannot show falls back, and says why', () => {
  assert.match(whyNotStudio({ ...ready, hasPuppet: false })!, /no puppet/);
  assert.match(whyNotStudio({ ...ready, hasRoom: false })!, /no studio/);
  assert.match(whyNotStudio({ ...ready, hasCamera: false })!, /no camera/);
  assert.match(whyNotStudio({ ...ready, formats: [] })!, /no game/);
  assert.match(whyNotStudio({ ...ready, formats: ['blind-ranking'] })!, /blind-ranking/);
  assert.match(whyNotStudio({ ...ready, asked: 'Speaker' })!, /asked for/);
});

test('a matte that holds a person-sized share of the frame throughout is clean', () => {
  // (A camera with its background already blacked out, 2026-11-20: 36 to 40 percent on every frame.)
  assert.equal(matteIsClean([0.36, 0.38, 0.38, 0.39, 0.4, 0.37, 0.38, 0.36]).clean, true);
  // (Leaning in and back, 2026-11-21: 22 to 44 percent.)
  assert.equal(matteIsClean([0.22, 0.29, 0.44, 0.3, 0.27, 0.31, 0.29, 0.25, 0.33, 0.28]).clean, true);
  // One bad frame in twenty is not a bad cut-out.
  assert.equal(matteIsClean([...Array<number>(19).fill(0.35), 0.01]).clean, true);
});

test('a matte the creator comes and goes in is not', () => {
  // (A dim recording the model could not read, 2026-11-17: a middle of 11 percent, down to 2.)
  const dim = matteIsClean([0.02, 0.04, 0.11, 0.54, 0.05, 0.12, 0.03, 0.11, 0.06, 0.2]);
  assert.equal(dim.clean, false);
  assert.match(dim.why, /missing from/);
  assert.match(matteIsClean([0.95, 0.97, 0.93, 0.4]).why, /told from the room/);
  assert.equal(matteIsClean([]).clean, false);
  // Since 2026-12-07 (speaker when in doubt) more than one frame in twenty missing is not clean: two in
  // twenty (10%) was, and is not now.
  assert.equal(MISSES_ALLOWED, 0.05);
  assert.equal(matteIsClean([...Array<number>(18).fill(0.35), 0.01, 0.01]).clean, false);
});
