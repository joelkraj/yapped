import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { creatorShotTop, EARLY_SHARE, FLOAT_ALLOWED, SAMPLE_FRAMES, SHOULDERS_NEEDED, matteFrames, matteShape, MATTE_SAMPLES_A_SECOND, shownShape, whyNotSeated, whyNotSeatedEarly, type MatteShape } from '../src/render/cutout.js';
import { creatorSeat, sampleFrames } from '../src/render/studio.js';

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
  // (b6e509: the shirt is lost too, but the camera is close, so the chin is near the desk: the float line
  // alone passes it. The shoulders check below is what catches it.)
  assert.equal(whyNotSeated(shape({ cutAtTop: 1, top: 0, bottom: 0.78 }), wide, 799, null), null);
});

/** A head: a wide skull narrowing to a chin, `chin` rows down, with nothing under it but a loose patch (a shirt's logo). */
const headFrame = (chin: number, patch = false) => {
  const out = new Uint8Array(SIDE * SIDE);
  for (let row = 0; row < chin; row++) {
    const half = Math.round(13 - Math.max(0, row - chin / 2) * (10 / (chin / 2)));
    for (let col = 32 - half; col < 32 + half; col++) out[row * SIDE + col] = 255;
  }
  if (patch) for (let row = chin + 3; row < chin + 9; row++) for (let col = 26; col < 31; col++) out[row * SIDE + col] = 255;
  return out;
};
/** A body: a head on shoulders wider than it, down to the bottom of the camera. */
const bodyFrame = () => {
  const out = new Uint8Array(SIDE * SIDE);
  for (let row = 8; row < SIDE; row++) {
    const half = row < 36 ? 10 : 22;
    for (let col = 32 - half; col < 32 + half; col++) out[row * SIDE + col] = 255;
  }
  return out;
};

test('a head with no shoulders under it is not seated, even when a loose patch or a close chin reaches the desk', () => {
  // (Review, 2026-12-05: 37c146's i-dare Short and b6e509's flowers Short stayed in the studio as a head
  // ending at the chin over an empty wall, with 37c146's shirt logo floating on its own above the desk:
  // the float line passed them, the logo or a close chin being near enough the desk.)
  const head = matteShape([headFrame(44, true), headFrame(45, true), headFrame(44, true)], SIDE);
  assert.ok(head.bottom > 0.8, `the patch carries the bottom down: ${head.bottom}`);
  assert.ok(head.shoulders! < SHOULDERS_NEEDED, `${head.shoulders}`);
  assert.match(whyNotSeated(head, wide, 799, null) ?? '', /not their shoulders/);
  // A close head whose chin is at the bottom of the camera.
  const close = matteShape([headFrame(64), headFrame(64)], SIDE);
  assert.match(whyNotSeated(close, wide, 799, null) ?? '', /not their shoulders/);
  // Shoulders as wide as the head or wider: seated.
  const body = matteShape([bodyFrame(), bodyFrame()], SIDE);
  assert.ok(body.shoulders! >= 1, `${body.shoulders}`);
  assert.equal(whyNotSeated(body, wide, 799, null), null);
  // The measured mattes (v2, 2 frames a second, 2026-12-05) sit either side of the line with room:
  // e1f767 0.43 to 0.50, b6e509 0.42 to 0.46, 37c146 0.23 against b5596f 0.78 to 0.90, 0130bf, 41a022,
  // d7678f, f9340e and 6b90ef 0.90 to 0.96.
  assert.ok(SHOULDERS_NEEDED - 0.5 >= 0.1 && 0.78 - SHOULDERS_NEEDED >= 0.1);
});

test('the floating-head line sits between the sessions that float and the ones that are seated, with room either side', () => {
  // (Review, 2026-12-05: at 60 px, b6e509's samurai Short passed by 3 px, and read at 2 frames a second
  // its lasagna Short, chin on the desk in its render, stopped 64 px above and would have fallen back.)
  assert.equal(whyNotSeated(shape({ cutAtTop: 1, top: 0, bottom: 0.75 }), wide, 799, null), null);
  assert.equal(whyNotSeated(shape({ cutAtTop: 1, top: 0, bottom: 0.766 }), wide, 799, null), null);
  // e1f767's closest, 160 px above Who Am I's desk, still floats.
  assert.match(whyNotSeated(shape({ top: 0.19, bottom: 0.844 }), portrait, 850, null) ?? '', /stops 160 px above/);
  // The line itself: a third of the way into the gap from the seated side, and well short of e1f767.
  const seated = 799 - (wide.y + 0.75 * wide.h);
  const floating = 850 - (portrait.y + 0.844 * portrait.h);
  assert.ok(FLOAT_ALLOWED - seated >= 30 && floating - FLOAT_ALLOWED >= 30, `${seated} / ${FLOAT_ALLOWED} / ${floating}`);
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

test("Who Am I's creator close shot stays as designed, so the card over the head stays in it", () => {
  // (Review, 2026-12-05: moved to a wide camera's top, 355, the shot showed about 66 px of the 170 px
  // card drawn at room row 215, and the desk rose from row 1417 to about 1089. No Who Am I session so
  // far has a camera that cuts the head off, so no render showed it.)
  const cutOff = shape({ cutAtTop: 1, top: 0 });
  assert.equal(creatorShotTop(206, wide, cutOff, { y: 215 }), 206);
  // The board games, with no card, still move it.
  assert.equal(creatorShotTop(205, wide, cutOff), 355);
});

test('where the person is is judged on frames all through the matte, not only its key frames', async (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) {
    t.skip('ffmpeg is not on this machine');
    return;
  }
  // (Review, 2026-12-05: key frames only gave 2 frames for 37c146's i-dare Short, so one moment decided
  // whether it fell back to the speaker layout.) A 10 s matte with one key frame, as x264 writes a short one:
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matte-'));
  const matte = path.join(dir, 'matte.mp4');
  const made = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=128x128:r=30:d=10', '-c:v', 'libx264', '-g', '1000', '-pix_fmt', 'yuv420p', matte]);
  assert.equal(made.status, 0, String(made.stderr));
  const frames = await matteFrames(matte, 64);
  assert.ok(frames.length >= 10 * MATTE_SAMPLES_A_SECOND - 1, `${frames.length} frames`);
  assert.equal(matteShape(frames, 64).bottom, 1);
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

test('the early check sends a Short away only when more than two thirds of the sampled frames fail, and leaves the rest to the full check', () => {
  // (b6e509, e1f767, 37c146 and fc1d12, 2026-12-06: 75% or more of 24 sampled frames fail where the full
  // check fails; b5596f's close camera fails on 29 to 58% of them and its full check goes either way.)
  const sample = (heads: number, bodies: number) => [...Array.from({ length: heads }, () => headFrame(64)), ...Array.from({ length: bodies }, bodyFrame)];
  assert.match(whyNotSeatedEarly(sample(24, 0), SIDE, wide, 799) ?? '', /not their shoulders/);
  assert.match(whyNotSeatedEarly(sample(18, 6), SIDE, wide, 799) ?? '', /not their shoulders/);
  // More than two thirds (17 of 24, 3 of 3) is sent away; exactly two thirds (16 of 24, 2 of 3) is not.
  assert.match(whyNotSeatedEarly(sample(17, 7), SIDE, wide, 799) ?? '', /not their shoulders/);
  assert.equal(whyNotSeatedEarly(sample(16, 8), SIDE, wide, 799), null);
  assert.match(whyNotSeatedEarly(sample(3, 0), SIDE, wide, 799) ?? '', /not their shoulders/);
  assert.equal(whyNotSeatedEarly(sample(2, 1), SIDE, wide, 799), null);
  // 14 of 24 (58%, b5596f's does-10-years Short, which the full check seats): no early answer.
  assert.equal(whyNotSeatedEarly(sample(14, 10), SIDE, wide, 799), null);
  assert.equal(whyNotSeatedEarly(sample(0, 24), SIDE, wide, 799), null);
  // Nothing sampled is no answer either: the full check decides.
  assert.equal(whyNotSeatedEarly([], SIDE, wide, 799), null);
  // A head floating well above the desk in most frames.
  const floating = Array.from({ length: 24 }, (_, i) => (i < 20 ? frame(12, 40, 10, 54) : bodyFrame()));
  assert.match(whyNotSeatedEarly(floating, SIDE, portrait, 850) ?? '', /float/);
  assert.ok(EARLY_SHARE > 0.58 && EARLY_SHARE < 0.75);
});

test('the early check samples YAPPED_CUTOUT_SAMPLE frames, 24 when blank, none when 0', () => {
  const before = process.env.YAPPED_CUTOUT_SAMPLE;
  try {
    delete process.env.YAPPED_CUTOUT_SAMPLE;
    assert.equal(sampleFrames(), SAMPLE_FRAMES);
    process.env.YAPPED_CUTOUT_SAMPLE = '0';
    assert.equal(sampleFrames(), 0);
    process.env.YAPPED_CUTOUT_SAMPLE = '40';
    assert.equal(sampleFrames(), 40);
    process.env.YAPPED_CUTOUT_SAMPLE = 'lots';
    assert.equal(sampleFrames(), SAMPLE_FRAMES);
  } finally {
    if (before === undefined) delete process.env.YAPPED_CUTOUT_SAMPLE;
    else process.env.YAPPED_CUTOUT_SAMPLE = before;
  }
  // The seat the early and full checks share: a wide camera low in the middle, a tall one at the left.
  assert.deepEqual(creatorSeat({ width: 1920, height: 1080 }), wide);
  assert.deepEqual(creatorSeat({ width: 1080, height: 1920 }), portrait);
});

test('cutout.py --sample mattes that many frames spread over the video, small and two a second, for the early check', async (t) => {
  const probe = spawnSync('python', ['-c', 'import cv2, numpy'], { encoding: 'utf8' });
  if (probe.status !== 0 || spawnSync('ffmpeg', ['-version']).status !== 0) {
    t.skip('python with cv2 and numpy, or ffmpeg, is not on this machine');
    return;
  }
  // A camera that keys its own background to black (so no model is loaded): a grey person on black, 4 s.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sample-'));
  const cam = path.join(dir, 'cam.mp4');
  const made = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=30:d=4', '-vf', 'drawbox=x=220:y=60:w=200:h=300:color=0x808080:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', cam]);
  assert.equal(made.status, 0, String(made.stderr));
  const here = path.dirname(fileURLToPath(import.meta.url));
  const out = path.join(dir, 'sample.mp4');
  const run = spawnSync('python', [path.join(here, '..', 'scripts', 'cutout.py'), cam, out, '--sample', '6'], { encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}
${run.stderr}`);
  const report = JSON.parse(fs.readFileSync(`${out}.json`, 'utf8'));
  assert.deepEqual(report, { sample: true, keyed: true, frames: 6, of: 120 });
  const size = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'csv=p=0', out], { encoding: 'utf8' }).stdout.trim();
  assert.equal(size, '256,144,2/1');
  const frames = await matteFrames(out, 64);
  assert.equal(frames.length, 6);
  // The person is kept, down to the bottom of the picture, in every frame.
  const where = matteShape(frames, 64);
  assert.ok(where.bottom > 0.95 && where.top > 0.1 && where.top < 0.25, JSON.stringify(where));
});
