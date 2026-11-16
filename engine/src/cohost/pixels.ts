import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ffmpeg } from '../ffmpeg.js';

/**
 * The few picture operations the cohost maker needs, on plain RGBA bytes: cut a character out of its
 * flat background, find what changed between two pictures, and lay only that change onto the first.
 * ffmpeg reads and writes the files, so there is nothing else to install.
 */

export interface Picture {
  w: number;
  h: number;
  /** RGBA, row by row. */
  data: Buffer;
}

/** A grey picture the same size as its Picture: 0 is none, 255 is all. */
export type Mask = Uint8Array;

async function scratch<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'yapped-art-'));
  try {
    return await work(dir);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

/** Read any image the model returns (PNG or JPEG) as a square of `size` pixels. */
export function decode(image: Buffer, size: number, height = size): Promise<Picture> {
  return scratch(async (dir) => {
    const file = path.join(dir, image[0] === 0xff ? 'in.jpg' : 'in.png');
    await fsp.writeFile(file, image);
    const { stdout } = await ffmpeg(['-i', file, '-vf', `scale=${size}:${height}:flags=lanczos`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
    if (stdout.length !== size * height * 4) throw new Error('the picture could not be read');
    return { w: size, h: height, data: stdout };
  });
}

export function encode(picture: Picture, file: string): Promise<void> {
  return scratch(async (dir) => {
    const raw = path.join(dir, 'out.raw');
    await fsp.writeFile(raw, picture.data);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${picture.w}x${picture.h}`, '-i', raw, '-frames:v', '1', '-update', '1', file]);
  });
}

/**
 * Which pixels are the flat background: everything connected to the edge of the picture that is close
 * in colour to the corners. Returns how solid each pixel should be (0 for background), with the pixels
 * along the character's edge faded by how far they are from the background colour.
 */
export function cutOut(picture: Picture, tolerance = 48): Mask {
  const { w, h, data } = picture;
  const corners = [0, w - 1, (h - 1) * w, h * w - 1];
  const bg = [0, 1, 2].map((c) => corners.reduce((sum, i) => sum + data[i * 4 + c]!, 0) / corners.length);
  const far = (i: number) => Math.max(Math.abs(data[i * 4]! - bg[0]!), Math.abs(data[i * 4 + 1]! - bg[1]!), Math.abs(data[i * 4 + 2]! - bg[2]!));
  const alpha = new Uint8Array(w * h).fill(255);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  const visit = (i: number) => {
    if (alpha[i] === 255 && far(i) <= tolerance) {
      alpha[i] = 0;
      queue[tail++] = i;
    }
  };
  for (let x = 0; x < w; x++) {
    visit(x);
    visit((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    visit(y * w);
    visit(y * w + w - 1);
  }
  while (head < tail) {
    const i = queue[head++]!;
    const x = i % w;
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < w * (h - 1)) visit(i + w);
  }
  // Background caught inside the character (the gap between a raised arm and the head) never touches
  // the edge of the picture. It is told from a dark part of the character, a pupil say, by what
  // surrounds it: the white sticker border, not a drawn outline.
  // Much stricter than the flood from the edge: the character's own dark outlines are close to a dark
  // background in colour, and a caught patch must not leak along them.
  const ISLAND = 10;
  const seen = new Uint8Array(w * h);
  for (let start = 0; start < w * h; start++) {
    if (alpha[start] === 0 || seen[start] || far(start) > ISLAND) continue;
    const region: number[] = [start];
    seen[start] = 1;
    let light = 0;
    let edge = 0;
    for (let at = 0; at < region.length; at++) {
      const i = region[at]!;
      const x = i % w;
      for (const next of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < w * (h - 1) ? i + w : -1]) {
        if (next < 0 || seen[next]) continue;
        if (alpha[next] !== 0 && far(next) <= ISLAND) {
          seen[next] = 1;
          region.push(next);
        } else if (alpha[next] !== 0) {
          edge += 1;
// A hard edge leaves a thin dark ring just outside the background, so look a few pixels past
          // it: beyond a caught patch is the white border.
          const step = next - i;
          const past = next + step * 3;
          const inRow = Math.abs(step) !== 1 || Math.floor(past / w) === Math.floor(next / w);
          const at = past >= 0 && past < w * h && inRow ? past : next;
          if (Math.min(data[at * 4]!, data[at * 4 + 1]!, data[at * 4 + 2]!) > 200) light += 1;
        }
      }
    }
    // Big, and mostly ringed by white: a pupil the colour of the background is small, and shading on
    // dark clothes is ringed by the clothes.
    if (region.length >= w * h * 0.0015 && edge > 0 && light / edge > 0.5) for (const i of region) alpha[i] = 0;
  }
  // The rim: a pixel touching the background is part character, part background.
  const out = alpha.slice();
  for (let i = 0; i < w * h; i++) {
    if (alpha[i] === 0) continue;
    const x = i % w;
    const touches = (x > 0 && alpha[i - 1] === 0) || (x < w - 1 && alpha[i + 1] === 0) || (i >= w && alpha[i - w] === 0) || (i < w * (h - 1) && alpha[i + w] === 0);
    if (touches) out[i] = Math.min(255, Math.round((far(i) / 140) * 255));
  }
  return out;
}

/** Where two pictures differ: the biggest change in any one colour, over a threshold. */
export function changed(a: Picture, b: Picture, threshold = 40): Mask {
  const mask = new Uint8Array(a.w * a.h);
  for (let i = 0; i < mask.length; i++) {
    const d = Math.max(Math.abs(a.data[i * 4]! - b.data[i * 4]!), Math.abs(a.data[i * 4 + 1]! - b.data[i * 4 + 1]!), Math.abs(a.data[i * 4 + 2]! - b.data[i * 4 + 2]!));
    mask[i] = d > threshold ? 255 : 0;
  }
  return mask;
}

/** Slide a window of `radius` along rows, then columns, keeping the smallest, largest or average value. */
function sweep(mask: Mask, w: number, h: number, radius: number, kind: 'min' | 'max' | 'mean'): Mask {
  const pass = (src: Mask, across: boolean): Mask => {
    const out = new Uint8Array(src.length);
    const lines = across ? h : w;
    const length = across ? w : h;
    for (let line = 0; line < lines; line++) {
      for (let at = 0; at < length; at++) {
        let best = kind === 'min' ? 255 : 0;
        let sum = 0;
        let n = 0;
        for (let k = Math.max(0, at - radius); k <= Math.min(length - 1, at + radius); k++) {
          const v = src[across ? line * w + k : k * w + line]!;
          if (kind === 'min') best = Math.min(best, v);
          else if (kind === 'max') best = Math.max(best, v);
          else {
            sum += v;
            n += 1;
          }
        }
        out[across ? line * w + at : at * w + line] = kind === 'mean' ? Math.round(sum / n) : best;
      }
    }
    return out;
  };
  return pass(pass(mask, true), false);
}

/**
 * Tidy a "what changed" mask into one soft patch: drop the specks (noise along outlines), grow what is
 * left so the whole feature is covered, and feather its edge.
 */
export function patch(mask: Mask, w: number, h: number, grow = 12): Mask {
  return sweep(sweep(sweep(mask, w, h, 2, 'min'), w, h, grow, 'max'), w, h, 3, 'mean');
}

/** The box around everything in a mask, or null if it is empty. */
export function boxOf(mask: Mask, w: number, h: number): { x: number; y: number; w: number; h: number } | null {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]! < 128) continue;
    const x = i % w;
    const y = (i - x) / w;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** `base` with `other` showing through where the mask says, and `alpha` as its transparency. */
export function blend(base: Picture, other: Picture, mask: Mask, alpha: Mask): Picture {
  const data = Buffer.alloc(base.data.length);
  for (let i = 0; i < mask.length; i++) {
    const m = mask[i]! / 255;
    for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round(base.data[i * 4 + c]! * (1 - m) + other.data[i * 4 + c]! * m);
    data[i * 4 + 3] = alpha[i]!;
  }
  return { w: base.w, h: base.h, data };
}
