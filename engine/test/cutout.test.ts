import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { creatorShotTop, matteShape, shownShape, whyNotSeated, type MatteShape } from '../src/render/cutout.js';

const SIDE = 64;
/** A matte frame with the person filling rows `from` to `to` (exclusive), columns `left` to `right`. */
const frame = (from: number, to: number, left = 20, right = 44) => {
  const out = new Uint8Array(SIDE * SIDE);
  for (let row = from; row < to; row++) for (let col = left; col < right; col++) out[row * SIDE + col] = 255;
  return out;
};

test('a phone recording stored on its side is shown upright, so the studio does not take it for a wide camera', () => {
  // (e1f767, 2026-11-16: ffprobe says 1920,1080 with a -90 turn. Taken as wide, the cut-out was drawn
  // 1920 by 3414 in a wide seat, and the desk showed an empty wall or the dark top of the picture.)
  assert.deepEqual(shownShape('1920,1080,-90'), { width: 1080, height: 1920 });
  assert.deepEqual(shownShape('1920,1080\n-90\n'), { width: 1080, height: 1920 });
  assert.deepEqual(shownShape('1920,1080,270'), { width: 1080, height: 1920 });
  assert.deepEqual(shownShape('3840,2160'), { width: 3840, height: 2160 });
  assert.deepEqual(shownShape('3840,2160,180'), { width: 3840, height: 2160 });
});

test('where the person is in the matte: run off the top, their top and bottom, their middle', () => {
  const cut = matteShape([frame(1, 64), frame(0, 64), frame(2, 64)], SIDE);
  assert.equal(cut.cutAtTop, 1);
  assert.equal(cut.bottom, 1);
  assert.ok(Math.abs(cut.middle - 0.5) < 0.02);
  const sitting = matteShape([frame(12, 64), frame(10, 64), frame(11, 64)], SIDE);
  assert.equal(sitting.cutAtTop, 0);
  assert.ok(Math.abs(sitting.top - 11 / 64) < 0.001);
  const head = matteShape([frame(10, 40), frame(12, 42), frame(11, 41)], SIDE);
  assert.ok(Math.abs(head.bottom - 41 / 64) < 0.001);
  // An empty frame says nothing about where they are.
  assert.equal(matteShape([new Uint8Array(SIDE * SIDE), frame(10, 64)], SIDE).bottom, 1);
});

const portrait = { x: 20, y: 60, w: 420, h: 747 };
const wide = { x: -215, y: 355, w: 900, h: 506 };
const shape = (over: Partial<MatteShape>): MatteShape => ({ cutAtTop: 0, top: 0.1, bottom: 1, middle: 0.5, ...over });

test('a cut-out that keeps the face and loses a dark shirt is not seated at the desk: the head would float', () => {
  // (e1f767 upright: the model kept the face and dropped the black T-shirt in the dark room; the lowest
  // row it kept was 0.84 to 0.88 of the picture, 136 to 160 px above Who Am I's desk.)
  const why = whyNotSeated(shape({ top: 0.19, bottom: 0.86 }), portrait, 850, null);
  assert.match(why ?? '', /float/);
  // A body that reaches the desk is seated (the keyed cameras, and b5596f).
  assert.equal(whyNotSeated(shape({ bottom: 1 }), wide, 799, null), null);
  // (b6e509: the shirt is lost too, but the camera is close, so the chin is at the desk.)
  assert.equal(whyNotSeated(shape({ cutAtTop: 1, top: 0, bottom: 0.78 }), wide, 799, null), null);
});

test('a cut-out the model lost the person in too often is not seated either', () => {
  assert.match(whyNotSeated(shape({}), wide, 799, { frames: 1000, covered: 300 }) ?? '', /lost the creator in 30%/);
  assert.equal(whyNotSeated(shape({}), wide, 799, { frames: 1000, covered: 40 }), null);
});

test("the creator's close shot starts at the top of the camera when their head runs off it", () => {
  // (b5596f: the close camera cuts his hair flat at the top. The shot started at 205, 150 rows above the
  // camera, so the flat edge showed and his face fell behind the game's title at 930.)
  assert.equal(creatorShotTop(205, wide, shape({ cutAtTop: 1, top: 0 })), 355);
  assert.equal(creatorShotTop(205, wide, shape({ cutAtTop: 0.2 })), 205);
  // Never higher than the shot was designed: a camera whose top is above the shot leaves it alone.
  assert.equal(creatorShotTop(206, portrait, shape({ cutAtTop: 1 })), 206);
});

test("the matte's own rules hold over lost frames, firm up the model's grey and fade a cut-off head (cutout.py)", (t) => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const script = path.join(here, '..', 'scripts', 'cutout_test.py');
  const probe = spawnSync('python', ['-c', 'import cv2, numpy'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    t.skip('python with cv2 and numpy is not on this machine');
    return;
  }
  const run = spawnSync('python', [script], { encoding: 'utf8', cwd: path.dirname(script) });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
});
