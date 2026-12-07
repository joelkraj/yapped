import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';

/**
 * What the studio needs to know about the creator's camera and the matte cut out of it, before it seats
 * them at the desk: which way up the picture is, where in it the person is, and whether the cut-out kept
 * enough of them to be shown.
 *
 * (Written 2026-12-05 after the final set: in e1f767 the studio showed an empty desk or a black blob for
 * Joel, because a phone recording stored on its side was taken for a wide camera; in b5596f, whose camera
 * is close, his solo shots showed the top of his head with his face behind the board's title, and the
 * edge of his cut-out showed in Gremlin's shots.)
 */

/** Bump when scripts/cutout.py makes a different matte, so a matte made by the old one is made again. */
export const CUTOUT_VERSION = 2;

/**
 * The size a camera is shown at, from ffprobe's `width,height[,rotation]` for its first video stream.
 * A phone stores a portrait picture as a wide one with a quarter turn in its side data, and ffmpeg
 * turns it upright when it reads it: the shape that matters is the turned one.
 */
export function shownShape(probe: string): { width: number; height: number } {
  const numbers = probe
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter((part) => part !== '' && Number.isFinite(Number(part)))
    .map(Number);
  const [width = 0, height = 0, rotation = 0] = numbers;
  const quarter = Math.abs(Math.round(rotation / 90)) % 2 === 1;
  return quarter ? { width: height, height: width } : { width, height };
}

/** The camera's shape as it will be read, turned upright. */
export function cameraShape(file: string): { width: number; height: number } {
  const out = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:stream_side_data=rotation', '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout ?? '';
  return shownShape(out);
}

/** Where the person is in the matte, over the frames sampled. Rows and columns are 0 to 1 of the picture. */
export interface MatteShape {
  /** The share of frames in which the person runs off the top of the camera. */
  cutAtTop: number;
  /** The middle (median) top of the person, 0 at the top of the picture. */
  top: number;
  /** The middle lowest row that is still the person. */
  bottom: number;
  /** The middle of the person, left to right. */
  middle: number;
  /**
   * How wide the lowest quarter of the person is against their widest row (the middle over frames): about
   * 1 or more for a body (shoulders as wide as the head or wider), well under for a head that narrows to a
   * chin with nothing below it. Unset when not measured.
   */
  shoulders?: number;
}

/** How much of a row has to be the person for the row to count as theirs. */
const ROW_KEPT = 0.04;

/** The value `share` of the way up the values (0.5 the middle one), 0 for none. */
const atShare = (values: number[], share: number) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!;
};

/**
 * Where the person is, from frames of the matte at `side` by `side` (one byte a pixel, 0 to 255): the
 * middle frame's value of each measure, or the value `share` of the way up them.
 */
export function matteShape(frames: Uint8Array[], side: number, share = 0.5): MatteShape {
  const tops: number[] = [];
  const bottoms: number[] = [];
  const middles: number[] = [];
  const shoulders: number[] = [];
  let cut = 0;
  for (const frame of frames) {
    let first = -1;
    let last = -1;
    let weight = 0;
    let along = 0;
    const widths: number[] = [];
    for (let row = 0; row < side; row++) {
      let kept = 0;
      for (let col = 0; col < side; col++) {
        const value = frame[row * side + col]! / 255;
        if (value > 0.5) kept++;
        weight += value;
        along += value * col;
      }
      widths.push(kept);
      if (kept / side >= ROW_KEPT) {
        if (first < 0) first = row;
        last = row;
      }
    }
    if (first < 0) continue;
    // (cutout.py fades the top few rows in, so a head run off the top starts a row or two down.)
    if (first <= Math.floor(side * 0.035)) cut++;
    tops.push(first / side);
    bottoms.push((last + 1) / side);
    middles.push(weight ? along / weight / side : 0.5);
    const rows = widths.slice(first, last + 1);
    const widest = Math.max(...rows);
    const tail = rows.slice(-Math.max(2, Math.round(rows.length / 4)));
    shoulders.push(widest ? tail.reduce((sum, n) => sum + n, 0) / tail.length / widest : 0);
  }
  return { cutAtTop: frames.length ? cut / frames.length : 0, top: atShare(tops, share), bottom: atShare(bottoms, share), middle: atShare(middles, share), ...(shoulders.length ? { shoulders: atShare(shoulders, share) } : {}) };
}

/** How many frames of the matte a second the studio looks at to judge where the person is. */
export const MATTE_SAMPLES_A_SECOND = 2;

/**
 * Frames of a matte at `side` by `side`, `MATTE_SAMPLES_A_SECOND` of them a second, evenly through it.
 * (Key frames only, as it was, gave 2 to 60 frames a matte, as few as 2 for a 20 s Short, so whether a
 * Short fell back to the speaker layout hung on one or two moments: a median of 2 takes the higher one.
 * Reading every frame costs about 9 s for a 171 s whole game, against a render of hours.)
 */
export function matteFrames(matte: string, side = 64): Promise<Uint8Array[]> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-v', 'error', '-threads', '2', '-i', matte, '-vf', `fps=${MATTE_SAMPLES_A_SECOND},scale=${side}:${side},format=gray`, '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', reject);
    child.on('exit', () => {
      const all = Buffer.concat(chunks);
      const out: Uint8Array[] = [];
      for (let from = 0; from + side * side <= all.length; from += side * side) out.push(new Uint8Array(all.subarray(from, from + side * side)));
      resolve(out);
    });
  });
}

/** What scripts/cutout.py says about the frames the model lost the person in, if it said anything. */
export function cutoutReport(matte: string): { frames: number; covered: number; longestHeld: number; keyed: boolean } | null {
  try {
    return JSON.parse(fs.readFileSync(`${matte}.json`, 'utf8'));
  } catch {
    return null;
  }
}

/** The share of frames the model may lose the person in (each covered by the last good one) before the cut-out is called bad. */
const COVERED_ALLOWED = 0.25;
/**
 * How far above the desk the bottom of the cut-out may stop, in the room's rows, before the creator is a
 * head floating over it. (Measured at 2 frames a second, 2026-12-05: b6e509, a close camera whose chin
 * sits on the desk in its renders, stops 41 to 65 px above it; e1f767, a head over an empty desk, stops
 * 148 to 195 px above. It was 100, between them; 70 since 2026-12-07, when in doubt the speaker layout
 * (Joel: "speaker layout over floating head"): b6e509's 65 still passes, anything nearer e1f767 does not.)
 */
export const FLOAT_ALLOWED = 70;

/**
 * How wide the bottom of the cut-out must be against its widest row for it to be a body and not a head.
 * (Measured 2026-12-05 on the v2 mattes: b5596f 1.1 and 0130bf 1.9, shirts kept; e1f767 0.4, 37c146 0.2
 * and b6e509 0.35, the face kept and the shirt dropped, so a head over the desk with no neck under it.
 * The float check alone passed 37c146 and b6e509: a loose patch of shirt (37c146's logo) or a close
 * camera's chin reached near enough the desk.)
 */
// (0.65 until 2026-12-07; 0.8 since, speaker when in doubt: b5596f's 1.1 and 0130bf's 1.9 still pass.)
export const SHOULDERS_NEEDED = 0.8;

/**
 * The share of a Short's frames that must be seated for the studio layout (2026-12-07, Joel: "speaker
 * layout over floating head"). The full check judges the frame this far from the worst, not the middle
 * one: at 0.9 the Short goes to the speaker layout when more than a tenth of its frames would show a
 * floating head. (It was the middle frame, so a cut-out that failed in 49% of its frames was seated.)
 */
export const SEATED_SHARE = 0.9;

/** The full check on a matte's frames: null when at least SEATED_SHARE of them are seated, or why not. */
export function whyNotSeatedFull(frames: Uint8Array[], side: number, seat: Seat, deskRow: number, report: { frames: number; covered: number } | null): { why: string | null; shape: MatteShape } {
  const shape = matteShape(frames, side, 1 - SEATED_SHARE);
  return { why: whyNotSeated(shape, seat, deskRow, report), shape };
}

/** Where the creator sits in the wide shot: the cut-out's left edge, its top, and its size, in the room's pixels. */
export interface Seat {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Whether the cut-out, seated where it is, can be shown: null when it can, or why not in plain words.
 * The creator is lost when the model lost them in too many frames, or when what it kept of them stops
 * well above the desk, so their head would float over it: a dark shirt in a dark room is not kept by
 * the model (e1f767, 2026-11-16: the face kept, the black T-shirt gone).
 */
export function whyNotSeated(shape: MatteShape, seat: Seat, deskRow: number, report: { frames: number; covered: number } | null): string | null {
  if (report && report.frames > 0 && report.covered / report.frames > COVERED_ALLOWED) {
    return `the cut-out lost the creator in ${Math.round((report.covered / report.frames) * 100)}% of its frames`;
  }
  const bottom = seat.y + shape.bottom * seat.h;
  if (bottom < deskRow - FLOAT_ALLOWED) {
    return `the cut-out keeps the creator's head but not their body (it stops ${Math.round(deskRow - bottom)} px above the desk), so they would float over it`;
  }
  if (shape.shoulders !== undefined && shape.shoulders < SHOULDERS_NEEDED) {
    return `the cut-out keeps the creator's head but not their shoulders (its lowest part is ${Math.round(shape.shoulders * 100)}% as wide as its widest), so a head would float at the desk`;
  }
  return null;
}

/**
 * Where a close shot of the creator starts, from the top: the shot as designed, moved down to the top
 * of the camera when the creator's head runs off it. Their face then sits where the shot means it to,
 * above the game's title, and the flat line the camera's edge cuts across their hair is out of the shot.
 *
 * `headCard` is set when something is drawn over the creator's head in the room (Who Am I's card): the
 * shot then stays as designed. Moved down to a wide camera's top (355 against 206) it would show about
 * 66 px of the 170 px card, which is the whole game, and lift the desk from row 1417 to about 1089.
 */
export function creatorShotTop(designed: number, seat: Seat, shape: MatteShape, headCard?: { y: number }): number {
  if (headCard || shape.cutAtTop < 0.5) return designed;
  return Math.max(designed, Math.round(seat.y));
}

/** How many frames of the camera the early check mattes, spread evenly over the Short, when nothing says otherwise. */
export const SAMPLE_FRAMES = 24;

/**
 * The early check sends a Short away when more than this share of the sampled frames fail: more than 4 of
 * 24 since 2026-12-07 (it was more than two thirds, 17 of 24).
 *
 * Why it changed: the policy is now speaker when in doubt (Joel, 2026-12-07: "speaker layout over floating
 * head"), and the full check wants 90% of the frames seated (SEATED_SHARE). b5596f's near-half mattes,
 * which the two-thirds share left to the full check, now go to the speaker layout from the sample. Its
 * reasoning before is kept below, for the record.
 *
 * Why there: the full check goes by the middle frame of the full matte, so it fails when more than half
 * of the full matte's frames fail. If exactly half did, 17 or more of 24 frames picked from them would
 * fail 3% of the time by chance (16 or more: 8%), so a sample this bad is a full check that fails, not a
 * coin toss that landed badly. (Frames close in time fail together, which makes chance runs likelier; the
 * margin is kept for that.)
 *
 * Measured 2026-12-06 on the 102 studio mattes of the Phase 3 scratch copies, 24 frames each, counting
 * each frame failed or not by the same rules: where the full check fails on b6e509, e1f767, 37c146 and
 * fc1d12 (36 mattes) 75% or more of the sampled frames fail, and where it passes outside b5596f at most
 * 38% do. b5596f's close camera swings between shoulders kept and lost from moment to moment, and its
 * full mattes are themselves near half and half: does-10-years passes with 50% of the full matte's frames
 * failing (58% of the sample), i-just-wanted-you-to-overpay fails with 52% (46% of the sample) and
 * did-gremlin-just-hand fails with 60% (46%). No share of a sample can tell those apart, so the early
 * check leaves them to the full check, which still runs. Picked without b5596f, any share from 0.38 to
 * 0.75 fitted the rest, and a share just above the passing ones would have sent does-10-years away: that
 * is why the share is set by the chance argument above and not by the measured gap.
 */
export const EARLY_SHARE = 1 / 6;

/**
 * The same check made on a few frames matted before the full cut-out (scripts/cutout.py --sample): null
 * when nothing is clearly wrong with them, so the full cut-out is made and checked again, or why the
 * creator cannot be seated, so the Short goes to the speaker layout without it. It speaks only when more
 * than a sixth of the frames fail (`EARLY_SHARE`), where the full check wants nine in ten seated: a Short it
 * lets through is still checked in full. The sample has no frames the model lost and had covered, so
 * only where the cut-out stops and how wide its bottom is are judged.
 */
export function whyNotSeatedEarly(frames: Uint8Array[], side: number, seat: Seat, deskRow: number): string | null {
  if (!frames.length) return null;
  // (More than a sixth: 5 of 24, 1 of 3. Judged by the value of the 5th worst frame, which is below the bar
  // exactly when 5 or more frames are.)
  const failing = Math.floor(frames.length * EARLY_SHARE) + 1;
  return whyNotSeated(matteShape(frames, side, (failing - 0.5) / frames.length), seat, deskRow, null);
}
