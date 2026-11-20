import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Cut, Player, SoundCue } from '@yapped/shared';
import { repoRoot } from '../config.js';
import { ffmpeg } from '../ffmpeg.js';
import { picturePath } from '../game/pictures.js';
import { sessionItems, type SessionEvent } from './autoedit.js';
import { writeAvatarFrames } from './avatar.js';
import { assTime, audioSegment, captionsOnOutputClock, type RenderOptions } from './render.js';
import { buildAss, during, onOutput, soundFiles } from './speaker.js';

/**
 * The studio layout: the creator and the cohost at one desk, in one room.
 *
 * The speaker layout cuts between two worlds (a real, dim room and a cartoon den), so the viewer never
 * sees one of them react to the other. This is one room: a painted plate of an empty studio, the
 * creator cut out of their own camera and seated on the left, the cohost's puppet on the right, and the
 * desk drawn over the pair of them so they sit behind it.
 *
 * What is on screen is what the channel to beat puts on screen in a build-off, and nothing more
 * (watched frame by frame, 2026-11-20): the game's title, each player's money under it, the two builds
 * side by side and large, and the thing being bid on in the middle with its price over it, which goes
 * when it is sold. The shot is the two of them, cutting in to whoever is talking and back.
 *
 * The creator is cut out on this machine (scripts/cutout.py), from the stretches the Short uses only.
 */
const W = 1080;
const H = 1920;
const FPS = 30;
/** The plate, 1024 by 1792, grown to the frame's width: the wall down to under its shelves, then the desk straight after. */
// (Only a strip of the desk's top is kept: the room is for the two of them, and the front of the desk for the game.)
const PLATE = { grow: W / 1024, wallRows: 815, deskRow: 1043, frontRow: 1100, rows: 1792, fill: '0x1b1b1d' };
const WALL_H = Math.round(PLATE.wallRows * PLATE.grow);
const DESK_FROM = Math.round(PLATE.deskRow * PLATE.grow);
const DESK_H = Math.round((PLATE.rows - PLATE.deskRow) * PLATE.grow);
const PANEL_TOP = WALL_H + Math.round((PLATE.frontRow - PLATE.deskRow) * PLATE.grow);
/** Where each of them sits on the stage (the part of the frame above the desk). */
const SEAT = { creator: { w: 480, x: 20, y: 60 }, cohost: { w: 860, x: 290, y: WALL_H - 705 } };
/** A camera on its side shows the creator in the middle of a wide picture: drawn wider, and slid left so they sit in their half. */
const WIDE_SEAT = { w: 1160, middleX: 290, below: 80 };
/** The solo shots: the piece of the stage each is cut from, grown to fill it. */
const SOLO: Record<Player, { x: number; y: number; w: number; h: number }> = { creator: { x: 0, y: WALL_H - 566, w: 710, h: 566 }, cohost: { x: 370, y: WALL_H - 566, w: 710, h: 566 } };
const SOLO_MIN_SEC = 1.1;
/** The game, on the front of the desk. */
const GAME = { titleY: PANEL_TOP + 52, moneyY: PANEL_TOP + 118, build: 480, buildY: PANEL_TOP + 165, creatorX: 40, cohostX: 560, item: 270, priceDrop: 150 };
const CAPTION_Y = WALL_H - 62;
const GREEN = '&H4BE03B&';
const WHITE = '&HFFFFFF&';
const LOUD: Partial<Record<SoundCue['name'], number>> = { pop: 0.9, bid: 0.8, sale: 1, reveal: 0.8, win: 0.9 };

const run = (cmd: string, args: string[]) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} stopped with ${code}`))));
  });

/** Stretches of the session during which something about the game held, from its record: merged where it did not change. */
function held<T>(game: SessionEvent[], endSec: number, of: (event: SessionEvent) => T | null): (Cut & { value: T })[] {
  const out: (Cut & { value: T; key: string })[] = [];
  game.forEach((event, i) => {
    const value = of(event);
    const until = game[i + 1]?.t ?? endSec;
    if (value === null || until <= event.t) return;
    const key = JSON.stringify(value);
    const last = out.at(-1);
    if (last && last.key === key && Math.abs(last.endSec - event.t) < 0.01) last.endSec = until;
    else out.push({ startSec: event.t, endSec: until, value, key });
  });
  return out;
}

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
  const names = edit.names ?? { creator: 'Me', cohost: 'Cohost' };
  const events = (await fsp.readFile(path.join(projectDir, timeline.events ?? 'events/session.jsonl'), 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SessionEvent);
  const game = events.filter((event) => event.type === 'game');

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

  // 2. The cohost's puppet, its mouth moved by its own voice, and shut while the reader reads on the same track.
  const reading = events.filter((event) => event.type === 'reader').map((event) => ({ startSec: event.t - 0.1, endSec: event.t + ((event as { ms?: number }).ms ?? 1500) / 1000 + 0.25 }));
  const motion = await writeAvatarFrames({ dir: opts.avatarDir, voiceFile: path.join(projectDir, voice.file), voiceOffsetSec: voice.offsetSec, cuts: edit.cuts, poses: edit.poses ?? [], fps: FPS, listFile: path.join(outDir, 'studio.avatar.txt'), silent: reading });
  if (!motion) throw new Error(`no cohost art in ${opts.avatarDir}`);

  // 3. What is written on the screen: the words as they are said, the title, the money, and the price on the thing being bid on.
  const items = await sessionItems(projectDir);
  const title = String(game.find((event) => event.title)?.title ?? edit.title).replace(/[{}\\]/g, '').toUpperCase();
  const money = held(game, timeline.durationSec, (event) => (event.budgets ? { creator: event.budgets.creator ?? 0, cohost: event.budgets.cohost ?? 0 } : null));
  const onBlock = held(game, timeline.durationSec, (event) => (event.phase === 'bidding' && event.item ? { item: event.item, price: event.highBid?.amount ?? 0 } : null));
  const lines: string[] = [];
  const add = (start: number, end: number, style: string, text: string) => lines.push(`Dialogue: 1,${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}`);
  add(0, total, 'GameTitle', `{\\pos(${W / 2},${GAME.titleY})\\fs${title.length > 30 ? 50 : title.length > 22 ? 60 : 70}}${title}`);
  for (const span of captionsOnOutputClock(money, edit.cuts)) {
    add(span.startSec, span.endSec, 'GameMoney', `{\\pos(${W / 2},${GAME.moneyY})}${names.creator}: {\\c${GREEN}}$${span.value.creator}{\\c${WHITE}}      ${names.cohost}: {\\c${GREEN}}$${span.value.cohost}`);
  }
  const itemY = GAME.buildY + (GAME.build - GAME.item) / 2;
  for (const span of captionsOnOutputClock(onBlock, edit.cuts)) {
    if (span.value.price > 0) add(span.startSec, span.endSec, 'GamePrice', `{\\pos(${W / 2},${itemY + GAME.priceDrop})\\fscx70\\fscy70\\t(0,90,\\fscx100\\fscy100)}$${span.value.price}`);
  }
  const base = buildAss({ ...edit, boards: [], labels: [], stamps: [], hook: undefined }, [], false).replaceAll(`\\pos(${W / 2},1050)`, `\\pos(${W / 2},${CAPTION_Y})`);
  const styled = base
    .replace(
      '[Events]',
      [
        'Style: GameTitle,Impact,70,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,1,0,1,5,2,5,20,20,0,1',
        'Style: GameMoney,Impact,58,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,1,0,1,4,2,5,20,20,0,1',
        `Style: GamePrice,Impact,150,&H00${GREEN.slice(2, 8)},&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,8,3,5,0,0,0,1`,
        '',
        '[Events]',
      ].join('\n'),
    )
    .trimEnd();
  await fsp.writeFile(path.join(outDir, 'studio.ass'), `${styled}\n${lines.join('\n')}\n`);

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

  // The stage: the wall, and the two of them in front of it. The desk goes on afterwards, over them.
  graph.push(`[0:v]scale=${W}:-2,setsar=1,fps=${FPS},split=2[pa][pb]`);
  graph.push(`[pa]crop=${W}:${WALL_H}:0:0[wall]`);
  graph.push(`[pb]crop=${W}:${DESK_H}:0:${DESK_FROM}[desk]`);
  graph.push(`[2:v]format=gray,gblur=sigma=2.2[mt]`);
  graph.push(`[1:v][mt]alphamerge,scale=${wide ? WIDE_SEAT.w : SEAT.creator.w}:-2[me]`);
  graph.push(`[3:v]fps=${FPS},format=rgba,scale=${SEAT.cohost.w}:-1[puppet]`);
  graph.push(`[wall][me]overlay=x=${wide ? WIDE_SEAT.middleX - WIDE_SEAT.w / 2 : SEAT.creator.x}:y=${wide ? WALL_H + WIDE_SEAT.below - wideH : SEAT.creator.y}:eof_action=repeat[w1]`);
  graph.push(`[w1][puppet]overlay=x=${SEAT.cohost.x}:y='${SEAT.cohost.y}+5*sin(2*PI*t/2.8)':eof_action=repeat[stage]`);
  // The shot: the two of them, cutting in to whoever has the floor for more than a moment, and back.
  const solo = (player: Player) =>
    captionsOnOutputClock((edit.shots ?? []).filter((shot) => shot.on === player), edit.cuts)
      .filter((span) => span.endSec - span.startSec >= SOLO_MIN_SEC && span.startSec > 1.5)
      .map((span) => ({ startSec: span.startSec, endSec: span.endSec }));
  graph.push('[stage]split=3[two][sc][sh]');
  graph.push(`[sc]crop=${SOLO.creator.w}:${SOLO.creator.h}:${SOLO.creator.x}:${SOLO.creator.y},scale=${W}:${WALL_H}[solocreator]`);
  graph.push(`[sh]crop=${SOLO.cohost.w}:${SOLO.cohost.h}:${SOLO.cohost.x}:${SOLO.cohost.y},scale=${W}:${WALL_H}[solocohost]`);
  graph.push(`[two][solocreator]overlay=enable='${during(solo('creator'))}'[t1]`);
  graph.push(`[t1][solocohost]overlay=enable='${during(solo('cohost'))}'[top]`);
  graph.push(`color=c=${PLATE.fill}:s=${W}x${H}:r=${FPS}:d=${total.toFixed(3)}[floor]`);
  graph.push('[floor][top]overlay=x=0:y=0:shortest=1[f1]');
  graph.push(`[f1][desk]overlay=x=0:y=${WALL_H}[f2]`);
  let layer = 'f2';
  const overlay = (input: string, place: string, enable?: string) => {
    const out = `p${graph.length}`;
    graph.push(`[${layer}][${input}]overlay=${place}${enable ? `:enable='${enable}'` : ''}:eof_action=pass[${out}]`);
    layer = out;
  };
  // The two builds, side by side and large.
  for (const build of edit.builds ?? []) {
    const file = path.join(projectDir, build.file);
    const spans = captionsOnOutputClock([{ startSec: build.startSec, endSec: build.endSec }], edit.cuts);
    if (!fs.existsSync(file) || !spans.length) continue;
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', total.toFixed(3), '-i', file);
    const input = next++;
    const inner = GAME.build - 12;
    graph.push(`[${input}:v]format=rgba,crop=iw*0.9:ih*0.9,scale=${inner}:${inner}:force_original_aspect_ratio=increase,crop=${inner}:${inner},pad=${GAME.build}:${GAME.build}:6:6:${build.player === 'creator' ? '0x3FD0FF' : '0xFF8A1F'}[build${input}]`);
    overlay(`build${input}`, `x=${build.player === 'creator' ? GAME.creatorX : GAME.cohostX}:y=${GAME.buildY}`, during(spans));
  }
  // The thing being bid on, in the middle, over the builds, until it is sold.
  const pictured = new Map<string, Cut[]>();
  for (const span of onBlock) {
    const picture = items.find((item) => item.name.toLowerCase() === span.value.item.toLowerCase())?.picture;
    if (picture) pictured.set(picture, [...(pictured.get(picture) ?? []), { startSec: span.startSec, endSec: span.endSec }]);
  }
  for (const [picture, spans] of pictured) {
    const file = picturePath(picture);
    const shown = captionsOnOutputClock(spans, edit.cuts);
    if (!file || !fs.existsSync(file) || !shown.length) continue;
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', total.toFixed(3), '-i', file);
    const input = next++;
    const inner = GAME.item - 16;
    graph.push(`[${input}:v]format=rgba,scale=${inner}:${inner}:force_original_aspect_ratio=increase,crop=${inner}:${inner},pad=${GAME.item}:${GAME.item}:8:8:white[item${input}]`);
    overlay(`item${input}`, `x=${(W - GAME.item) / 2}:y=${itemY}`, during(shown));
  }
  graph.push(`[${layer}]subtitles=studio.ass[v]`);

  // The sounds: a pop as a thing comes up, a ring on each bid, and the sale.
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
      graph.push(`[${name}${i}]adelay=${Math.round(cue.at * 1000)}:all=1,volume=${LOUD[name] ?? 0.6}[${name}d${i}]`);
      mixed.push(`[${name}d${i}]`);
    });
  }
  graph.push(mixed.length > 1 ? `${mixed.join('')}amix=inputs=${mixed.length}:duration=first:normalize=0[aout]` : '[ca]anull[aout]');

  const outFile = path.join(outDir, 'studio.mp4');
  await fsp.writeFile(path.join(outDir, 'studio.graph.txt'), graph.join(';\n'));
  await ffmpeg([...inputs, '-filter_complex', graph.join(';'), '-map', '[v]', '-map', '[aout]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-c:a', 'aac', '-b:a', '192k', '-t', total.toFixed(3), '-movflags', '+faststart', outFile], { cwd: outDir });
  return outFile;
}
