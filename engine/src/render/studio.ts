import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { SoundCue } from '@yapped/shared';
import { repoRoot } from '../config.js';
import { ffmpeg } from '../ffmpeg.js';
import { writeAvatarFrames } from './avatar.js';
import { audioSegment, captionsOnOutputClock, type RenderOptions } from './render.js';
import { buildAss, during, onOutput, soundFiles } from './speaker.js';

/**
 * The studio layout: the creator and the cohost at one desk, in one room, in one shot.
 *
 * The speaker layout cuts between two worlds (a real, dim room and a cartoon den), so the viewer never
 * sees one of them react to the other, and every cut says they are not in the same place. The channels
 * to beat sit two people side by side at a desk under bright, even light, with mics on arms and a
 * plain wall with a few shelves. This is that room: a painted plate of an empty studio, the creator
 * cut out of their own camera and seated on the left, the cohost's puppet on the right, and the desk
 * drawn over the pair of them so they sit behind it. The game's board is on the front of the desk.
 *
 * The creator is cut out on this machine (scripts/cutout.py), from the stretches the Short uses only.
 */
const W = 1080;
const H = 1920;
const FPS = 30;
/** The plate is 1024 by 1792; grown to the frame's height and slid up so the desk's front edge clears the board. */
const PLATE = { lift: 75, deskBack: 937, fill: '0x1b1b1d' };
/** Where each of them sits: how wide they are drawn and where their top-left corner goes. */
const SEAT = { creator: { w: 540, x: 0, y: 70 }, cohost: { w: 760, x: 350, y: 310 } };
/** A camera on its side shows the creator in the middle of a wide picture: drawn wider, and slid left so they sit in their half. */
const WIDE_SEAT = { w: 1010, middleX: 285, bottom: 1010 };
const BUILD = { size: 330, y: 1376, creatorX: 102, cohostX: 648 };

const run = (cmd: string, args: string[]) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} stopped with ${code}`))));
  });

export async function renderStudioShort(opts: RenderOptions & { soundDir: string; studioDir: string; say?: (line: string) => void }): Promise<string> {
  const { projectDir, timeline, edit } = opts;
  const say = opts.say ?? (() => undefined);
  const track = (id: string) => timeline.tracks.find((t) => t.id === id);
  const cam = track('creator-cam');
  const mic = track('creator-mic');
  const voice = track('cohost-voice');
  if (!cam || !mic || !voice) throw new Error('the studio layout needs the camera, the mic and the cohost voice');
  if (!opts.avatarDir) throw new Error('the studio layout needs the cohost as it sits at the desk');
  const plate = path.join(opts.studioDir, 'plate.png');
  if (!fs.existsSync(plate)) throw new Error(`no studio at ${plate}`);
  const outDir = path.join(projectDir, 'edits', edit.id);
  await fsp.mkdir(outDir, { recursive: true });
  const total = edit.cuts.reduce((sum, cut) => sum + (cut.endSec - cut.startSec), 0);

  // (Which way up the camera is: a phone on its end, or a webcam on its side.)
  const shape = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', path.join(projectDir, cam.file)], { encoding: 'utf8' }).stdout.trim().split(',').map(Number);
  const wide = (shape[0] ?? 0) > (shape[1] ?? 1);
  const wideH = wide ? Math.round((WIDE_SEAT.w * (shape[1] ?? 9)) / (shape[0] ?? 16) / 2) * 2 : 0;
  // 1. The camera, cut to the Short's own stretches, and nothing else: this is what gets cut out.
  const camCut = path.join(outDir, 'studio.cam.mp4');
  const matte = path.join(outDir, 'studio.matte.mp4');
  const key = JSON.stringify([edit.cuts, wide]);
  const keyFile = path.join(outDir, 'studio.cuts.json');
  const fresh = fs.existsSync(camCut) && fs.existsSync(matte) && fs.existsSync(keyFile) && (await fsp.readFile(keyFile, 'utf8')) === key;
  if (!fresh) {
    const parts = edit.cuts.map((cut, i) => `[0:v]trim=start=${Math.max(0, cut.startSec - cam.offsetSec).toFixed(4)}:end=${Math.max(0, cut.endSec - cam.offsetSec).toFixed(4)},setpts=PTS-STARTPTS,fps=${FPS},scale=${wide ? '1280:-2' : '720:1280:force_original_aspect_ratio=increase,crop=720:1280'},setsar=1[v${i}]`);
    await ffmpeg(['-i', path.join(projectDir, cam.file), '-filter_complex', `${parts.join(';')};${edit.cuts.map((_, i) => `[v${i}]`).join('')}concat=n=${edit.cuts.length}:v=1:a=0[v]`, '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', String(FPS), camCut]);
    say(`cutting the creator out of ${total.toFixed(0)} seconds of camera (on this machine: a few minutes)`);
    await run('python', [path.join(repoRoot, 'engine', 'scripts', 'cutout.py'), camCut, matte]);
    await fsp.writeFile(keyFile, key);
  }

  // 2. The cohost's puppet, its mouth moved by its own voice.
  await fsp.writeFile(path.join(outDir, 'studio.ass'), buildAss(edit, [], false));
  const motion = await writeAvatarFrames({ dir: opts.avatarDir, voiceFile: path.join(projectDir, voice.file), voiceOffsetSec: voice.offsetSec, cuts: edit.cuts, poses: edit.poses ?? [], fps: FPS, listFile: path.join(outDir, 'studio.avatar.txt') });
  if (!motion) throw new Error(`no cohost art in ${opts.avatarDir}`);

  const inputs = ['-loop', '1', '-framerate', String(FPS), '-t', total.toFixed(3), '-i', plate, '-i', camCut, '-i', matte, '-f', 'concat', '-safe', '0', '-i', 'studio.avatar.txt', '-i', path.join(projectDir, mic.file), '-i', path.join(projectDir, voice.file)];
  let next = 6;
  const graph: string[] = [];
  const joined: string[] = [];
  edit.cuts.forEach((cut, i) => {
    graph.push(audioSegment(4, mic, cut, `m${i}`, false));
    graph.push(audioSegment(5, voice, cut, `h${i}`, true));
    graph.push(`[m${i}][h${i}]amix=inputs=2:duration=first:normalize=0[a${i}]`);
    joined.push(`[a${i}]`);
  });
  graph.push(`${joined.join('')}concat=n=${edit.cuts.length}:v=0:a=1[ca]`);

  // The room, slid up so the front of the desk is free for the board, and the desk kept to draw over them.
  graph.push(`[0:v]scale=-2:${H},crop=${W}:${H}:(iw-${W})/2:0,crop=${W}:${H - PLATE.lift}:0:${PLATE.lift},pad=${W}:${H}:0:0:${PLATE.fill},setsar=1,fps=${FPS},split=2[room][room2]`);
  graph.push(`[room2]crop=${W}:${H - PLATE.deskBack}:0:${PLATE.deskBack}[desk]`);
  // The creator, cut out with a soft edge; the cohost, breathing a little.
  graph.push(`[2:v]format=gray,gblur=sigma=2.2[mt]`);
  graph.push(`[1:v][mt]alphamerge,scale=${wide ? WIDE_SEAT.w : SEAT.creator.w}:-2[me]`);
  graph.push(`[3:v]fps=${FPS},format=rgba,scale=${SEAT.cohost.w}:-1[puppet]`);
  graph.push(`[room][me]overlay=x=${wide ? WIDE_SEAT.middleX - WIDE_SEAT.w / 2 : SEAT.creator.x}:y=${wide ? WIDE_SEAT.bottom - wideH : SEAT.creator.y}:eof_action=repeat[s1]`);
  graph.push(`[s1][puppet]overlay=x=${SEAT.cohost.x}:y='${SEAT.cohost.y}+5*sin(2*PI*t/2.8)':eof_action=repeat[s2]`);
  graph.push(`[s2][desk]overlay=x=0:y=${PLATE.deskBack}[s3]`);
  let layer = 's3';
  const overlay = (input: string, place: string, enable?: string) => {
    const out = `p${graph.length}`;
    graph.push(`[${layer}][${input}]overlay=${place}${enable ? `:enable='${enable}'` : ''}:eof_action=pass[${out}]`);
    layer = out;
  };
  // A build-off's two builds, on the front of the desk under each of them.
  for (const build of edit.builds ?? []) {
    const file = path.join(projectDir, build.file);
    const spans = captionsOnOutputClock([{ startSec: build.startSec, endSec: build.endSec }], edit.cuts);
    if (!fs.existsSync(file) || !spans.length) continue;
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', total.toFixed(3), '-i', file);
    const input = next++;
    const inner = BUILD.size - 12;
    graph.push(`[${input}:v]format=rgba,crop=iw*0.86:ih*0.86,scale=${inner}:${inner}:force_original_aspect_ratio=increase,crop=${inner}:${inner},pad=${BUILD.size}:${BUILD.size}:6:6:${build.player === 'creator' ? '0x3FD0FF' : '0xFF8A1F'}[build${input}]`);
    overlay(`build${input}`, `x=${build.player === 'creator' ? BUILD.creatorX : BUILD.cohostX}:y=${BUILD.y}`, during(spans));
  }
  graph.push(`[${layer}]subtitles=studio.ass[v]`);

  const files = await soundFiles(opts.soundDir);
  const cues = (edit.sounds ?? []).map((cue) => ({ name: cue.name, at: onOutput(cue.atSec, edit.cuts) })).filter((cue): cue is { name: SoundCue['name']; at: number } => cue.at !== null);
  const mixed: string[] = ['[ca]'];
  for (const name of Object.keys(files) as SoundCue['name'][]) {
    const mine = cues.filter((cue) => cue.name === name);
    if (!mine.length) continue;
    inputs.push('-i', files[name]);
    const input = next++;
    graph.push(`[${input}:a]asplit=${mine.length}${mine.map((_, i) => `[${name}${i}]`).join('')}`);
    mine.forEach((cue, i) => {
      graph.push(`[${name}${i}]adelay=${Math.round(cue.at * 1000)}:all=1,volume=0.4[${name}d${i}]`);
      mixed.push(`[${name}d${i}]`);
    });
  }
  graph.push(mixed.length > 1 ? `${mixed.join('')}amix=inputs=${mixed.length}:duration=first:normalize=0[aout]` : '[ca]anull[aout]');

  const outFile = path.join(outDir, 'studio.mp4');
  await fsp.writeFile(path.join(outDir, 'studio.graph.txt'), graph.join(';\n'));
  await ffmpeg([...inputs, '-filter_complex', graph.join(';'), '-map', '[v]', '-map', '[aout]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-c:a', 'aac', '-b:a', '192k', '-t', total.toFixed(3), '-movflags', '+faststart', outFile], { cwd: outDir });
  return outFile;
}
