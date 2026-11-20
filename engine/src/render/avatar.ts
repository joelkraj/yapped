import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Cut, PoseChange } from '@yapped/shared';

/** The pose shown when the edit does not say. */
export const DEFAULT_POSE = 'smug';

/** How loud the voice has to be, as a share of full scale, for the mouth to be open. */
const MOUTH_OPENS_AT = 0.035;
/** The longest the mouth stays open without closing, so held vowels still look like talking. */
const LONGEST_OPEN_FRAMES = 4;
/** A burst of speech after this much quiet makes the body hop. */
const HOP_AFTER_QUIET_SEC = 0.3;
/** Blinks: how long the eyes stay shut, and the gap between blinks (a range, so it does not look mechanical). */
const BLINK_FRAMES = 3;
const BLINK_GAP_SEC: [number, number] = [2.2, 5.5];

/** The poses there is art for: `<pose>-closed.png` and `<pose>-open.png` in the avatar folder. */
export function posesIn(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const files = new Set(fs.readdirSync(dir));
  return [...files]
    .filter((file) => file.endsWith('-closed.png') && files.has(file.replace('-closed.png', '-open.png')))
    .map((file) => file.replace('-closed.png', ''));
}

/** A WAV file's samples as loudness (0 to 1) per window of `windowSec`. 16-bit PCM only. */
export async function loudness(file: string, windowSec: number): Promise<number[]> {
  const buf = await fsp.readFile(file);
  let at = 12;
  let channels = 1;
  let rate = 48000;
  let data: Buffer | null = null;
  while (at + 8 <= buf.length) {
    const id = buf.toString('ascii', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(at + 10);
      rate = buf.readUInt32LE(at + 12);
      if (buf.readUInt16LE(at + 22) !== 16) throw new Error(`${path.basename(file)} is not 16-bit audio`);
    } else if (id === 'data') {
      // A recording that was still being written can claim more data than the file holds.
      data = buf.subarray(at + 8, Math.min(buf.length, at + 8 + size));
      break;
    }
    at += 8 + size + (size % 2);
  }
  if (!data) throw new Error(`${path.basename(file)} has no audio in it`);
  const perWindow = Math.max(1, Math.round(rate * windowSec));
  const frames = Math.floor(data.length / 2 / channels);
  const out: number[] = [];
  for (let from = 0; from < frames; from += perWindow) {
    let sum = 0;
    const to = Math.min(frames, from + perWindow);
    for (let i = from; i < to; i++) {
      const sample = data.readInt16LE(i * 2 * channels) / 32768;
      sum += sample * sample;
    }
    out.push(Math.sqrt(sum / (to - from)));
  }
  return out;
}

export interface AvatarOptions {
  /** Folder of pose art. */
  dir: string;
  /** The cohost's voice, which moves the mouth. */
  voiceFile: string;
  /** Where the voice track starts on the session clock. */
  voiceOffsetSec: number;
  cuts: Cut[];
  poses: PoseChange[];
  fps: number;
  /** Where to write the frame list for ffmpeg's concat reader. */
  listFile: string;
  /** Stretches of the session where the voice track is not the cohost talking (the reader reads on the same track): its mouth stays shut. */
  silent?: Cut[];
}

/** When the body should move, on the finished video's clock. */
export interface AvatarMotion {
  /** A burst of speech starts: the body hops. */
  hops: number[];
  /** The pose changes: the body punches in, and shakes if the new pose is angry. */
  changes: { atSec: number; pose: string }[];
}

/**
 * Work out which picture of the cohost is on screen for every frame of the finished video, and write
 * it as a list ffmpeg can read as a video.
 *
 * The pose comes from the edit (the last pose change at or before that moment of the session). The
 * mouth comes from the cohost's own voice: open while it is loud, closed while it is not, and never
 * open for long without a blink shut, which is what makes two mouth shapes read as talking.
 *
 * Blinks need `<pose>-blink.png` (mouth shut, eyes shut). They happen every few seconds while the
 * mouth is shut, at the same moments in every render of the same edit.
 *
 * Returns when the body should move, or null when there is no art to show.
 */
export async function writeAvatarFrames(opts: AvatarOptions): Promise<AvatarMotion | null> {
  const known = posesIn(opts.dir);
  if (!known.length) return null;
  const blinks = new Set(known.filter((pose) => fs.existsSync(path.join(opts.dir, `${pose}-blink.png`))));
  const fallback = known.includes(DEFAULT_POSE) ? DEFAULT_POSE : known[0]!;
  const window = 1 / opts.fps;
  const loud = await loudness(opts.voiceFile, window);
  const changes = [...opts.poses].sort((a, b) => a.atSec - b.atSec);

  const frames: string[] = [];
  const motion: AvatarMotion = { hops: [], changes: [] };
  let open = 0;
  let quiet = HOP_AFTER_QUIET_SEC;
  let lastPose = '';
  // A fixed seed, so the blinks land in the same places every time this edit is rendered.
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const gap = () => Math.round((BLINK_GAP_SEC[0] + random() * (BLINK_GAP_SEC[1] - BLINK_GAP_SEC[0])) * opts.fps);
  let untilBlink = gap();
  let blinking = 0;
  for (const cut of opts.cuts) {
    const count = Math.round((cut.endSec - cut.startSec) * opts.fps);
    for (let i = 0; i < count; i++) {
      const t = cut.startSec + i * window;
      const out = frames.length * window;
      const wanted = changes.filter((change) => change.atSec <= t).at(-1)?.pose ?? fallback;
      const pose = known.includes(wanted) ? wanted : fallback;
      if (pose !== lastPose) {
        if (lastPose) motion.changes.push({ atSec: out, pose });
        lastPose = pose;
      }
      const hushed = (opts.silent ?? []).some((span) => t >= span.startSec && t < span.endSec);
      const level = hushed ? 0 : (loud[Math.floor((t - opts.voiceOffsetSec) / window)] ?? 0);
      const loudNow = level >= MOUTH_OPENS_AT;
      if (loudNow && quiet >= HOP_AFTER_QUIET_SEC) motion.hops.push(out);
      quiet = loudNow ? 0 : quiet + window;
      open = loudNow && open < LONGEST_OPEN_FRAMES ? open + 1 : 0;
      if (blinking === 0 && --untilBlink <= 0) {
        blinking = BLINK_FRAMES;
        untilBlink = gap();
      }
      const eyesShut = blinking > 0 && open === 0 && blinks.has(pose);
      if (blinking > 0) blinking -= 1;
      frames.push(`${pose}-${eyesShut ? 'blink' : open > 0 ? 'open' : 'closed'}.png`);
    }
  }
  if (!frames.length) return null;

  // Runs of the same picture become one entry. The concat reader wants the last file named twice.
  const lines: string[] = ['ffconcat version 1.0'];
  const quoted = (file: string) => `file '${path.join(opts.dir, file).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
  let run = 1;
  for (let i = 1; i <= frames.length; i++) {
    if (frames[i] === frames[i - 1]) run += 1;
    else {
      lines.push(quoted(frames[i - 1]!), `duration ${(run * window).toFixed(6)}`);
      run = 1;
    }
  }
  lines.push(quoted(frames.at(-1)!));
  await fsp.writeFile(opts.listFile, `${lines.join('\n')}\n`);
  return motion;
}
