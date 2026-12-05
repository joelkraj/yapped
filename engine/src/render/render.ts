import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Caption, Cut, EditDecision, Label, Shape, Timeline, TrackRef } from '@yapped/shared';
import { ffmpeg } from '../ffmpeg.js';
import { graphFromFile } from '../editing/graph.js';
import { writeAvatarFrames } from './avatar.js';

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Layout {
  width: number;
  height: number;
  creator: Box;
  cohost: Box;
  captionY: number;
  captionSize: number;
}

/** Where each element sits, per output shape. Landscape is added with long-form. */
export const LAYOUTS: Record<Shape, Layout> = {
  vertical: {
    width: 1080,
    height: 1920,
    creator: { x: 0, y: 0, w: 1080, h: 960 },
    cohost: { x: 0, y: 960, w: 1080, h: 960 },
    captionY: 960,
    captionSize: 76,
  },
  square: {
    width: 1080,
    height: 1080,
    creator: { x: 0, y: 0, w: 1080, h: 540 },
    cohost: { x: 0, y: 540, w: 1080, h: 540 },
    captionY: 540,
    captionSize: 60,
  },
};

const FPS = 30;
const COHOST_PANEL = '0x241a3a';
const BACKGROUND = '0x0f1115';
const COHOST_CAPTION = '&HE55D9B&'; // ASS colours are blue-green-red

/**
 * The last step of every Short's sound: a look-ahead limiter, so no Short leaves here over -1 dBTP.
 * The mix adds the mic, the cohost and the effects at full level (`normalize=0`) and the evaluation
 * measured true peaks up to +1.4 dBTP (2026-12, `0130bf` who-2). The ceiling is -2 dBFS on samples
 * because the peaks between samples and the AAC encode add some: at -1.5 dBFS the 424877 whole game still measured -0.8 dBTP after encoding.
 * `level=0` stops it raising quiet Shorts to the ceiling: it only takes peaks off.
 */
export const SHORT_LIMITER = 'alimiter=limit=0.79:level=0:latency=1:attack=5:release=60';

/**
 * How a Short's sound is encoded. At 192k ffmpeg's AAC put back up to 1.9 dB over the limiter on the clipped
 * mic in `0130bf` (a -2.0 dBFS mix came out at -0.3 dBTP); at 256k the same mix came out at -1.8 dBTP.
 */
export const SHORT_AUDIO = ['-c:a', 'aac', '-b:a', '256k'];

/**
 * Mix the Short's sound sources into `[label]`, at full level and unlimited. The mix is written as float
 * samples (`MIX_AUDIO`), so nothing over full scale is lost, and `finishLoudness` then brings the whole
 * Short to the target loudness and puts the limiter last.
 */
export function shortMix(sources: string[], label = 'aout'): string {
  if (sources.length <= 1) return `${sources[0] ?? '[ca]'}anull[${label}]`;
  return `${sources.join('')}amix=inputs=${sources.length}:duration=first:normalize=0[${label}]`;
}

/**
 * How loud every Short and episode is, integrated over the whole video. The evaluation (2026-12) measured
 * Shorts from -11.0 to -17.1 LUFS, so one Short sounded twice as loud as the next; the platforms play
 * around -14, and so does every Short now.
 */
export const LOUDNESS_TARGET = -14;
/** The highest true peak allowed out of the encoder. */
export const TRUE_PEAK_CEILING = -1;
/** The mix before loudness: float samples in Matroska, so a mix over full scale is not clipped on the way. */
export const MIX_AUDIO = ['-c:a', 'pcm_f32le'];

export interface Loudness {
  /** Integrated loudness, LUFS. */
  integrated: number;
  /** True peak, dBTP. */
  truePeak: number;
}

/** Read the summary ffmpeg's ebur128 filter prints: integrated loudness and true peak. */
export function parseEbur128(stderr: string): Loudness {
  const summary = stderr.slice(stderr.lastIndexOf('Summary:'));
  const integrated = Number(/I:\s+(-?[\d.]+|-inf)\s+LUFS/.exec(summary)?.[1]);
  const truePeak = Number(/Peak:\s+(-?[\d.]+|-inf)\s+dBFS/.exec(summary)?.[1]);
  return { integrated: Number.isFinite(integrated) ? integrated : -70, truePeak: Number.isFinite(truePeak) ? truePeak : -70 };
}

/** Measure a file's (first) sound track. */
export async function measureLoudness(file: string): Promise<Loudness> {
  const { stderr } = await ffmpeg(['-nostats', '-i', file, '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-']);
  return parseEbur128(stderr);
}

/**
 * The gain that brings a mix to the target: one fixed number for the whole video, so the level never moves
 * within it (ffmpeg's one-pass loudnorm rides the gain up and down, which pumps). Kept within +-20 dB, and
 * nothing at all for a track with no measurable sound.
 */
export function loudnessGain(integrated: number, target = LOUDNESS_TARGET): number {
  if (!Number.isFinite(integrated) || integrated <= -60) return 0;
  return Math.max(-20, Math.min(20, target - integrated));
}

/**
 * The finishing chain: the fixed gain, then the look-ahead limiter, with its ceiling lowered by `lowerDb` if a
 * first encode still went over. The limiter runs at four times the sample rate (`OVERSAMPLE`), so it also
 * catches the peaks between samples. At 48 kHz it did not: on the clipped mic of the 6b90ef episode a
 * -2 dBFS limit came out at +0.6 dBTP, the ceiling was lowered to make up, every dB lowered took about a
 * unit of loudness with it, and the episode was left at -15.9 LUFS with +6.7 dB of gain on the record
 * (measured 2026-12-05 on the mix rebuilt from the copy).
 */
export function finishChain(gainDb: number, lowerDb = 0): string {
  const limiter = lowerDb > 0 ? SHORT_LIMITER.replace(/limit=([\d.]+)/, (_, limit: string) => `limit=${(Number(limit) * 10 ** (-lowerDb / 20)).toFixed(3)}`) : SHORT_LIMITER;
  return `volume=${gainDb.toFixed(2)}dB,aresample=${OVERSAMPLE},${limiter},aresample=48000`;
}

/** The rate the limiter works at: four times 48 kHz. */
export const OVERSAMPLE = 192000;

/**
 * The next gain to try, from what the gains tried so far (at one limiter ceiling) gave. On a mix whose
 * loud parts are already at the limiter (a hard-clipped mic: 41a022's peaks at 0 dBFS, -12 LUFS on its own),
 * a dB more gain comes out as a third of a unit louder or less, and stepping the gain by the shortfall
 * alone stopped four tries later a unit short (41a022 and d7678f at -15.0). So the step is the shortfall over
 * how much louder the last step actually made it (never counted as less than a tenth), up to 30 dB in all.
 */
export function nextLoudnessGain(tried: { gain: number; integrated: number }[], target = LOUDNESS_TARGET): number {
  const last = tried.at(-1);
  if (!last) return 0;
  const short = target - last.integrated;
  const before = tried.at(-2);
  let slope = 1;
  if (before && Math.abs(last.gain - before.gain) > 0.05) slope = (last.integrated - before.integrated) / (last.gain - before.gain);
  slope = Math.max(0.1, Math.min(1, slope));
  return Math.max(-20, Math.min(MOST_GAIN_DB, last.gain + short / slope));
}

/** The most gain the finishing pass will put on: past this a mix is too quiet to be anything but noise. */
const MOST_GAIN_DB = 30;

/**
 * The second pass over a rendered mix: measure it, bring it to the target loudness with one gain, limit it,
 * and encode the sound once, the picture copied as it is. If the encode still has a true peak over the
 * ceiling, it is made again with the limiter that much lower; if the limiter then took the loudness more
 * than half a unit off the target, the one gain is corrected and it is made again. Returns the finished
 * file's loudness.
 */
export async function finishLoudness(mixFile: string, outFile: string, opts: { cwd?: string; audio?: string[]; target?: number } = {}): Promise<Loudness> {
  const target = opts.target ?? LOUDNESS_TARGET;
  const before = await measureLoudness(mixFile);
  let gain = loudnessGain(before.integrated, target);
  let lower = 0;
  let after: Loudness = before;
  // The gains tried at the present ceiling, and what each came out at.
  let tried: { gain: number; integrated: number }[] = [];
  for (let attempt = 0; attempt < 8; attempt++) {
    await ffmpeg(['-i', mixFile, '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', '-af', finishChain(gain, lower), ...(opts.audio ?? SHORT_AUDIO), '-ar', '48000', '-movflags', '+faststart', outFile], { cwd: opts.cwd });
    after = await measureLoudness(outFile);
    const over = after.truePeak > TRUE_PEAK_CEILING;
    const off = before.integrated > -60 && Math.abs(after.integrated - target) > 0.5;
    if (!over && !off) break;
    if (over) {
      lower += after.truePeak - TRUE_PEAK_CEILING + 0.3;
      tried = [];
    } else {
      tried.push({ gain, integrated: after.integrated });
      gain = nextLoudnessGain(tried, target);
    }
  }
  // The ceiling wins over the target: a last make with the limiter lower still, if it was over.
  if (after.truePeak > TRUE_PEAK_CEILING) {
    lower += after.truePeak - TRUE_PEAK_CEILING + 0.5;
    await ffmpeg(['-i', mixFile, '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', '-af', finishChain(gain, lower), ...(opts.audio ?? SHORT_AUDIO), '-ar', '48000', '-movflags', '+faststart', outFile], { cwd: opts.cwd });
    after = await measureLoudness(outFile);
  }
  // What was done, next to the video (studio.loudness.json, speaker.loudness.json, episode.loudness.json).
  const record = mixFile.replace(/\.mix\.mkv$/, '.loudness.json');
  if (record !== mixFile) await fsp.writeFile(record, JSON.stringify({ before, gainDb: Number(gain.toFixed(2)), limiterLoweredDb: Number(lower.toFixed(2)), after }, null, 2));
  return after;
}

/**
 * Advance widths of Arial Black (the board and caption font), per 1000 em, for the characters 32 to 126.
 * Read off C:/Windows/Fonts/ariblk.ttf. libass sizes a font so its ascent plus descent is the font size,
 * which for Arial Black is 1.41 em: one em is the size over 1.41.
 */
const ARIAL_BLACK = [
  333, 333, 500, 660, 667, 1000, 889, 278, 389, 389, 556, 660, 333, 333, 333, 278, 667, 667, 667, 667, 667, 667, 667, 667, 667, 667, 333, 333, 660, 660, 660, 611, 740, 778, 778, 778, 778, 722, 667, 833, 833, 389,
  667, 833, 667, 944, 833, 833, 722, 833, 778, 722, 722, 833, 778, 1000, 778, 778, 722, 389, 278, 389, 660, 500, 333, 667, 667, 667, 667, 667, 389, 667, 667, 333, 333, 667, 333, 1000, 667, 667, 667, 667, 444, 611,
  444, 667, 611, 944, 667, 611, 556, 389, 278, 389, 660,
];
const ARIAL_BLACK_EMS = 1.41;

/** How wide a line of Arial Black is at this size, in pixels of the frame. */
export function textWidth(text: string, size: number): number {
  let ems = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    ems += code >= 32 && code <= 126 ? ARIAL_BLACK[code - 32]! / 1000 : ch === '…' ? 1 : 0.8;
  }
  return (ems * size) / ARIAL_BLACK_EMS;
}

export interface FittedText {
  lines: string[];
  size: number;
  /** Horizontal squeeze, in percent: 100 unless the smallest size on the most lines still did not fit. */
  scaleX: number;
}

/** The best way to break words into `count` lines: the split whose widest line is narrowest. */
function splitLines(words: string[], count: number, size: number): string[] {
  if (count <= 1 || words.length <= 1) return [words.join(' ')];
  let best: string[] = [words.join(' ')];
  let bestWidth = Infinity;
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    const width = Math.max(...lines.map((line) => textWidth(line, size)));
    if (width < bestWidth) {
      best = lines;
      bestWidth = width;
    }
  }
  return best;
}

/**
 * Fit a name to its column: the largest size from `size` down to `minSize` at which it fits on one line,
 * then on up to `maxLines`; if not even then, squeezed sideways down to `minScaleX`; and only past that,
 * each line cut short with an ellipsis. Every line is measured against the column, never the frame,
 * so two columns' names can no longer run into each other.
 */
export function fitText(text: string, opts: { width: number; size: number; minSize: number; maxLines?: number; minScaleX?: number }): FittedText {
  const words = text.replace(/[{}\\]/g, '').trim().split(/\s+/).filter(Boolean);
  const maxLines = Math.max(1, opts.maxLines ?? 1);
  const minScaleX = opts.minScaleX ?? 75;
  if (!words.length) return { lines: [''], size: opts.size, scaleX: 100 };
  for (let size = opts.size; size >= opts.minSize; size--) {
    for (let count = 1; count <= maxLines; count++) {
      const lines = splitLines(words, count, size);
      if (Math.max(...lines.map((line) => textWidth(line, size))) <= opts.width) return { lines, size, scaleX: 100 };
    }
  }
  const size = opts.minSize;
  const lines = splitLines(words, maxLines, size);
  const widest = Math.max(...lines.map((line) => textWidth(line, size)));
  const squeeze = Math.floor((opts.width / widest) * 100);
  if (squeeze >= minScaleX) return { lines, size, scaleX: squeeze };
  // Cut each line that is still too wide at the narrowest squeeze, keeping as much as fits.
  const room = (opts.width * 100) / minScaleX;
  const cut = lines.map((line) => {
    if (textWidth(line, size) <= room) return line;
    let kept = line;
    while (kept.length > 1 && textWidth(`${kept.trimEnd()}…`, size) > room) kept = kept.slice(0, -1);
    return `${kept.trimEnd()}…`;
  });
  return { lines: cut, size, scaleX: minScaleX };
}

/** A fitted name as ASS text: its size and squeeze, its lines broken with \N. */
export function fittedAss(fit: FittedText): string {
  return `{\\fs${fit.size}${fit.scaleX < 100 ? `\\fscx${fit.scaleX}` : ''}}${fit.lines.join('\\N')}`;
}

export function assTime(sec: number): string {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

/** Captions and labels are timed on the session clock; cuts remove time, so remap them. */
export function captionsOnOutputClock<T extends { startSec: number; endSec: number }>(captions: T[], cuts: Cut[]): T[] {
  const out: T[] = [];
  let outStart = 0;
  for (const cut of cuts) {
    for (const cap of captions) {
      const start = Math.max(cap.startSec, cut.startSec);
      const end = Math.min(cap.endSec, cut.endSec);
      if (end - start < 0.05) continue;
      out.push({ ...cap, startSec: outStart + (start - cut.startSec), endSec: outStart + (end - cut.startSec) });
    }
    outStart += cut.endSec - cut.startSec;
  }
  return out;
}

function buildAss(layout: Layout, captions: Caption[], labels: Label[] = []): string {
  const clean = (text: string) => text.replace(/[{}]/g, '').replace(/\r?\n/g, '\\N');
  const small = Math.round(layout.captionSize * 0.62);
  const labelLines = labels.flatMap((label) => {
    const when = `${assTime(label.startSec)},${assTime(label.endSec)}`;
    const { creator, cohost } = layout;
    return [
      label.creator ? `Dialogue: 0,${when},Default,,0,0,0,,{\\an8\\pos(${creator.x + creator.w / 2},${creator.y + Math.round(creator.h * 0.05)})\\fs${small}}${clean(label.creator)}` : '',
      label.cohost ? `Dialogue: 0,${when},Default,,0,0,0,,{\\an5\\pos(${cohost.x + cohost.w / 2},${cohost.y + Math.round(cohost.h * 0.93)})\\fs${Math.round(layout.captionSize * 0.62)}\\c${COHOST_CAPTION}}${clean(label.cohost)}` : '',
    ].filter(Boolean);
  });
  const lines = captions.map((cap) => {
    const text = cap.text.replace(/[{}]/g, '').replace(/\r?\n/g, '\\N');
    const colour = cap.speaker === 'cohost' ? `\\c${COHOST_CAPTION}` : '';
    return `Dialogue: 0,${assTime(cap.startSec)},${assTime(cap.endSec)},Default,,0,0,0,,{\\pos(${layout.width / 2},${layout.captionY})${colour}}${text}`;
  });
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${layout.width}`,
    `PlayResY: ${layout.height}`,
    'WrapStyle: 0',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,Arial,${layout.captionSize},&H00FFFFFF,&H000000FF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,6,2,5,60,60,60,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...labelLines,
    ...lines,
    '',
  ].join('\n');
}

/**
 * The fade at each end of every piece of sound a cut keeps. The mics sit at about -110 dBFS between words
 * (digital silence, as recorded), so a cut that lands on a word, or on room noise next to that silence,
 * joined the next piece with a step: a click, or a hole where the floor drops out at once. A short fade at
 * each end takes the step off without adding any sound: 10 ms in, 20 ms out (the out a little longer, so
 * the tail of a word dies away instead of stopping). Never more than a quarter of a very short piece.
 */
export const CUT_FADE = { inSec: 0.01, outSec: 0.02 };

/** Cut one audio track on the session clock, keeping it aligned even if the track starts late, with a short fade at each end. */
export function audioSegment(input: number, track: TrackRef, cut: Cut, label: string, pad: boolean): string {
  const start = cut.startSec - track.offsetSec;
  const end = cut.endSec - track.offsetSec;
  const length = cut.endSec - cut.startSec;
  const steps = [`atrim=start=${Math.max(0, start).toFixed(4)}:end=${Math.max(0, end).toFixed(4)}`, 'asetpts=PTS-STARTPTS'];
  if (start < 0) steps.push(`adelay=${Math.round(-start * 1000)}:all=1`);
  steps.push('aformat=sample_rates=48000:channel_layouts=stereo');
  const fadeIn = Math.min(CUT_FADE.inSec, length / 4);
  const fadeOut = Math.min(CUT_FADE.outSec, length / 4);
  // (The fade in starts where the cut does, after any delay for a track that starts late: a late track's
  // own first sound is not faded, only the edge of the piece.)
  if (fadeIn > 0) steps.push(`afade=t=in:st=0:d=${fadeIn.toFixed(4)}`);
  if (fadeOut > 0) steps.push(`afade=t=out:st=${Math.max(0, length - fadeOut).toFixed(4)}:d=${fadeOut.toFixed(4)}`);
  if (pad) steps.push('apad');
  return `[${input}:a]${steps.join(',')}[${label}]`;
}

export interface RenderOptions {
  projectDir: string;
  timeline: Timeline;
  edit: EditDecision;
  shape: Shape;
  /** A still image for the cohost panel, when there is no pose art. */
  avatarFile?: string;
  /** Folder of pose art (`<pose>-closed.png`, `<pose>-open.png`). The avatar changes pose with the edit and its mouth moves with the voice. */
  avatarDir?: string;
}

/**
 * Compose one Short from the separately recorded tracks: creator camera,
 * cohost panel, mixed audio and captions. Returns the output file path.
 */
export async function renderShort(opts: RenderOptions): Promise<string> {
  const { projectDir, timeline, edit, shape } = opts;
  const layout = LAYOUTS[shape];
  const track = (id: string) => timeline.tracks.find((t) => t.id === id);
  const cam = track('creator-cam');
  const mic = track('creator-mic');
  const voice = track('cohost-voice');
  if (!cam || !mic) throw new Error('timeline needs creator-cam and creator-mic tracks');
  if (edit.cuts.length === 0) throw new Error('edit has no cuts');

  const outDir = path.join(projectDir, 'edits', edit.id);
  await fsp.mkdir(outDir, { recursive: true });
  const assName = `${shape}.ass`;
  await fsp.writeFile(path.join(outDir, assName), buildAss(layout, captionsOnOutputClock(edit.captions, edit.cuts), captionsOnOutputClock(edit.labels ?? [], edit.cuts)));

  const inputs = ['-i', path.join(projectDir, cam.file), '-i', path.join(projectDir, mic.file)];
  let voiceInput = -1;
  let avatarInput = -1;
  let next = 2;
  if (voice) {
    inputs.push('-i', path.join(projectDir, voice.file));
    voiceInput = next++;
  }
  let posed = false;
  if (opts.avatarDir && voice) {
    posed = !!(await writeAvatarFrames({
      dir: opts.avatarDir,
      voiceFile: path.join(projectDir, voice.file),
      voiceOffsetSec: voice.offsetSec,
      cuts: edit.cuts,
      poses: edit.poses ?? [],
      fps: FPS,
      listFile: path.join(outDir, `${shape}.avatar.txt`),
    }));
  }
  if (posed) {
    inputs.push('-f', 'concat', '-safe', '0', '-i', `${shape}.avatar.txt`);
    avatarInput = next++;
  } else if (opts.avatarFile) {
    inputs.push('-i', opts.avatarFile);
    avatarInput = next++;
  }

  const { creator, cohost } = layout;
  const graph: string[] = [];
  const concatInputs: string[] = [];
  edit.cuts.forEach((cut, i) => {
    const vStart = Math.max(0, cut.startSec - cam.offsetSec).toFixed(4);
    const vEnd = Math.max(0, cut.endSec - cam.offsetSec).toFixed(4);
    graph.push(
      `[0:v]trim=start=${vStart}:end=${vEnd},setpts=PTS-STARTPTS,fps=${FPS},` +
        `scale=${creator.w}:${creator.h}:force_original_aspect_ratio=increase,crop=${creator.w}:${creator.h},setsar=1[v${i}]`,
    );
    if (voice) {
      graph.push(audioSegment(1, mic, cut, `m${i}`, false));
      graph.push(audioSegment(voiceInput, voice, cut, `h${i}`, true));
      graph.push(`[m${i}][h${i}]amix=inputs=2:duration=first:normalize=0[a${i}]`);
    } else {
      graph.push(audioSegment(1, mic, cut, `a${i}`, false));
    }
    concatInputs.push(`[v${i}][a${i}]`);
  });
  graph.push(`${concatInputs.join('')}concat=n=${edit.cuts.length}:v=1:a=1[cv][ca]`);

  graph.push(
    `color=c=${BACKGROUND}:s=${layout.width}x${layout.height}:r=${FPS},` +
      `drawbox=x=${cohost.x}:y=${cohost.y}:w=${cohost.w}:h=${cohost.h}:color=${COHOST_PANEL}:t=fill[bg]`,
  );
  graph.push(`[bg][cv]overlay=${creator.x}:${creator.y}:shortest=1[s1]`);
  let last = 's1';
  if (avatarInput >= 0) {
    // It breathes a little, so a held pose is not a still picture.
    const bob = posed ? '+7*sin(2*PI*t/2.8)' : '';
    graph.push(`[${avatarInput}:v]${posed ? `fps=${FPS},` : ''}scale=-1:${Math.round(cohost.h * 0.86)},format=rgba[av]`);
    graph.push(`[s1][av]overlay=x=${cohost.x}+(${cohost.w}-w)/2:y=${cohost.y}+(${cohost.h}-h)/2-${Math.round(cohost.h * 0.03)}${bob}:eof_action=repeat[s2]`);
    last = 's2';
  }
  // The caption file is referenced by bare name (ffmpeg runs inside outDir),
  // which avoids escaping drive letters and spaces inside the filter string.
  graph.push(`[${last}]subtitles=${assName}[v]`);
  graph.push(shortMix(['[ca]']));

  const outFile = path.join(outDir, `${shape}.mp4`);
  const mixFile = path.join(outDir, `${shape}.mix.mkv`);
  await ffmpeg(
    [
      ...inputs,
      ...(await graphFromFile(graph, path.join(outDir, `${shape}.graph.txt`))),
      '-map', '[v]', '-map', '[aout]',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(FPS),
      ...MIX_AUDIO,
      mixFile,
    ],
    { cwd: outDir },
  );
  await finishLoudness(mixFile, outFile, { cwd: outDir });
  await fsp.unlink(mixFile).catch(() => undefined);
  return outFile;
}
