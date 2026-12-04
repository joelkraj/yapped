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

/** Cut one audio track on the session clock, keeping it aligned even if the track starts late. */
export function audioSegment(input: number, track: TrackRef, cut: Cut, label: string, pad: boolean): string {
  const start = cut.startSec - track.offsetSec;
  const end = cut.endSec - track.offsetSec;
  const steps = [`atrim=start=${Math.max(0, start).toFixed(4)}:end=${Math.max(0, end).toFixed(4)}`, 'asetpts=PTS-STARTPTS'];
  if (start < 0) steps.push(`adelay=${Math.round(-start * 1000)}:all=1`);
  steps.push('aformat=sample_rates=48000:channel_layouts=stereo');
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

  const outFile = path.join(outDir, `${shape}.mp4`);
  await ffmpeg(
    [
      ...inputs,
      ...(await graphFromFile(graph, path.join(outDir, `${shape}.graph.txt`))),
      '-map', '[v]', '-map', '[ca]',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(FPS),
      '-c:a', 'aac', '-b:a', '192k',
      '-movflags', '+faststart',
      outFile,
    ],
    { cwd: outDir },
  );
  return outFile;
}
