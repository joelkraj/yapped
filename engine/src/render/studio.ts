import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Cut, EditDecision, Player, SoundCue } from '@yapped/shared';
import { repoRoot } from '../config.js';
import { ffmpeg } from '../ffmpeg.js';
import { picturePath } from '../game/pictures.js';
import { sessionItems, type SessionEvent } from './autoedit.js';
import { graphFromFile } from '../editing/graph.js';
import { writeAvatarFrames } from './avatar.js';
import { assTime, audioSegment, captionsOnOutputClock, finishLoudness, fitText, MIX_AUDIO, shortMix, type RenderOptions } from './render.js';
import { matteCoverage, matteIsClean, NoCleanCutout } from './layout.js';
import { cameraShape, creatorShotTop, CUTOUT_VERSION, cutoutReport, matteFrames, matteShape, whyNotSeated } from './cutout.js';
import { buildAss, during, onOutput, soundFiles, stampAss } from './speaker.js';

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
const PLATE = { grow: W / 1024, wallRows: 758, deskRow: 952, woodRows: 140, fill: '0xc9a877' };
const WALL_H = Math.round(PLATE.wallRows * PLATE.grow);
const DESK_FROM = Math.round(PLATE.deskRow * PLATE.grow);
/**
 * The desk is its wooden top and nothing else, running from under the two of them to the bottom of the
 * frame, the way a table does from a camera a little above it. The dark front it had was half the
 * picture, and the game sat on it like a board with a background.
 */
const WOOD_H = Math.round(PLATE.woodRows * PLATE.grow);
const DESK_H = 1140;
/** Where each of them sits on the stage (the part of the frame above the desk). */
// (With clear wall between them: his shoulder was over its ear.)
const SEAT = { creator: { w: 420, x: 20, y: 60 }, cohost: { w: 660, x: 480, y: WALL_H - 541 } };
/** A camera on its side shows the creator in the middle of a wide picture: drawn wider, and slid left so they sit in their half. */
const WIDE_SEAT = { w: 900, middleX: 235, below: 62 };
/**
 * The shots. The camera is never moved in the room: each shot is a piece of the same picture of the two
 * of them at the desk, grown to fill the frame, and built at that size from the sources so that a
 * close shot is as sharp as the wide one. `x` and `y` are the piece's top-left corner in the wide shot.
 */
const SHOTS = {
  two: { grow: 1.18, x: 82, y: 110 },
  creator: { grow: 1.9, x: 0, y: 205 },
  cohost: { grow: 1.9, x: 512, y: 175 },
} as const;
type ShotName = keyof typeof SHOTS;
const SOLO_MIN_SEC = 0.9;
/** Who Am I: the card over each head, in the wide shot's own measure (it is grown with the shot). */
const HEAD_CARD = { size: 170, creator: { x: 150, y: 215 }, cohost: { x: 725, y: 178 } };
/** Who Am I's two close shots, and where the desk's edge sits in them (lower than the wide shot's, so more of each of them shows). */
const WHO_SHOTS = { creator: { grow: 2.2, x: 0, y: 206 }, cohost: { grow: 2.2, x: 565, y: 170 } } as const;
const WHO_DESK = 850;
/** A punch in on the shot, for the moment something lands. */
const PUNCH = { grow: 1.13, sec: 0.9 };
/** The game, large and in the middle of the frame, over the shot with nothing behind it. */
// (Set 100 px lower, 2026-12-05: the builds ended at 1570 and the lower 18% of the frame was empty wood in
// 37c146 and 41a022. They now end at 1670, where a Shorts player's own title and buttons begin.)
export const GAME = { titleY: 1030, moneyY: 1112, build: 500, buildY: 1170, creatorX: 25, cohostX: 555, item: 290, priceDrop: 352 };
/** The draft where they do not know the category: title and category at the top, the thing on the block under them, money and lists across the pair. */
// (The lists were 50 px and stopped a third of the way down the desk, with the lower ~55% of the frame
// empty wood, and "Final Reveal" sat on the creator's face at 520. Now the lists grow to fill the desk down
// to `listBottom`, and "Final Reveal" sits on the desk's back edge, under the two of them.)
export const MYSTERY = { titleY: 150, item: 250, itemY: 330, moneyY: 1000, moneySize: 80, listY: 1080, listBottom: 1780, listX: { creator: 36, cohost: 556 }, listWidth: 490, listSize: { most: 84, least: 44 }, revealY: 885 };
/**
 * Who Am I's lower frame, the desk under the close shot: the title, the score under it, a tick or a cross
 * as each answer comes, and the card itself, big, when it is revealed (title and score step aside for it).
 */
// (The score was 56 px over a strip of desk with ~170 px of empty wood under it, 0130bf. It was made 72 and
// set at 1700, which put it at 1664-1736, inside the band from 1670 the builds stop at for a Shorts player's
// own title and buttons. Title and score now sit just under the desk's edge, the score at 68 ending by 1670,
// and the title at most 60.)
export const WHO = { titleY: 1556, titleSize: 60, scoreY: 1630, scoreSize: 68, besideX: 365, stamp: { x: 870, y: 1410, size: 170 }, reveal: { size: 300, y: 1440, nameY: 1800 } };
/** The music under it all, and how loud each sound is against the voices. */
// (The channel to beat uses none, and the bed made for this was wrong for it: off unless asked for with YAPPED_MUSIC.)
const MUSIC_VOLUME = Number(process.env.YAPPED_MUSIC ?? 0) || 0;
/**
 * The one sound the channel to beat uses: a short, bright bell when a thing is won, and nothing else.
 * Measured off their soundtrack (a spectrogram, 2026-11-20): three steady partials at about 2.2, 4.85
 * and 7.75 kHz for six tenths of a second, at every sale and at no bid; no music, no pop, no whoosh.
 * Two models asked to listen said there was a cash register on every bid and a music bed, and a third
 * said there were no effects at all: none of them is to be believed about sound.
 */
const SOUND_FILES: Partial<Record<SoundCue['name'], string>> = { sale: 'ding.wav' };
const SOUNDS_USED: SoundCue['name'][] = ['sale', 'win'];
const CAPTION_Y = 800;
const GREEN = '&H4BE03B&';
const WHITE = '&HFFFFFF&';
// (Who Am I's yes and no sit under the voices, a mark on the answer and not a second voice: measured on e1f767
// (2026-12), speech there averages about -20 dB; the buzzer at 0.25 averages -24.7 dB over its 0.3 s, and the ding,
// which dies away fast, peaks at -18 dBFS at 0.8. See whoAmIStampSounds.)
const LOUD: Partial<Record<SoundCue['name'], number>> = { sale: 0.55, win: 0.6, ding: 0.8, buzzer: 0.25 };

/**
 * Where a moment of the session lands in the Short. The cut keeps the talk and drops the gaps, and a
 * sale or a reveal is often in a gap: every sale's sound was being thrown away. A moment that was cut
 * out is moved to the start of the next stretch kept, if that is soon, or the end of the one before.
 */
function nearOutput(atSec: number, cuts: Cut[]): number | null {
  const inside = onOutput(atSec, cuts);
  if (inside !== null) return inside;
  let out = 0;
  for (const [i, cut] of cuts.entries()) {
    if (cut.startSec > atSec) {
      const before = cuts[i - 1];
      if (cut.startSec - atSec <= 4) return out + 0.05;
      return before && atSec - before.endSec <= 1.5 ? Math.max(0, out - 0.05) : null;
    }
    out += cut.endSec - cut.startSec;
  }
  return null;
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];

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

/**
 * A mystery draft's won list, one numbered row per slot, each name fitted to its half of the frame:
 * smaller, then over two lines (the second indented under the first), and cut short only past that.
 * The rows were cut at 17 characters before ("A stand-up comedi", "Your childhood te").
 */
export function mysteryList(won: string[], slots: number, width = MYSTERY.listWidth, size = 50): string {
  return Array.from({ length: slots }, (_, i) => {
    const number = `${i + 1}. `;
    const name = (won[i] ?? '').replace(/[{}\\]/g, '').trim();
    if (!name) return size === 50 ? number : `{\\fs${size}}${number}`;
    // The number takes its own room on the first line (60 px at 50).
    const fit = fitText(name, { width: width - Math.round(size * 1.2), size, minSize: Math.round(size * 0.68), maxLines: 2 });
    const squeeze = fit.scaleX < 100 ? `\\fscx${fit.scaleX}` : '';
    return `{\\fs${fit.size}${squeeze}}${number}${fit.lines.join(`\\N\\h\\h\\h\\h`)}{\\fs${size}\\fscx100}`;
  }).join('\\N');
}

/**
 * The largest list size at which both players' lists, as long as they get, fit between the list's top and
 * the bottom of the desk: every slot a row, a long name over two. One size for the whole Short, so the rows
 * do not change size as things are won.
 */
export function mysteryListSize(lists: string[][], slots: number, room = MYSTERY.listBottom - MYSTERY.listY, width = MYSTERY.listWidth): number {
  for (let size = MYSTERY.listSize.most; size > MYSTERY.listSize.least; size -= 2) {
    // Every name at this very size, on one line or two, unsqueezed: rows of one size, not a big empty row next to a shrunk name.
    let whole = true;
    const rows = (won: string[]) =>
      Array.from({ length: slots }, (_, i) => {
        const name = (won[i] ?? '').replace(/[{}\\]/g, '').trim();
        if (!name) return 1;
        const fit = fitText(name, { width: width - Math.round(size * 1.2), size, minSize: size, maxLines: 2 });
        if (fit.scaleX < 100 || fit.lines.some((line) => line.endsWith('…'))) whole = false;
        return fit.lines.length;
      }).reduce((sum, n) => sum + n, 0);
    const tallest = Math.max(slots, ...lists.map(rows));
    // A row of Arial Black is about its size tall.
    if (whole && tallest * size * 1.02 <= room) return size;
  }
  return MYSTERY.listSize.least;
}

/** Who Am I: each card over a head for as long as it is that player's card, from the edit's labels (the first held from the start, the last to the end). */
export function whoAmICards(labels: NonNullable<EditDecision['labels']>, durationSec: number): { player: Player; picture: string; spans: Cut[] }[] {
  const sorted = [...labels].sort((a, b) => a.startSec - b.startSec);
  const out = new Map<string, { player: Player; picture: string; spans: Cut[] }>();
  sorted.forEach((label, i) => {
    const startSec = i === 0 ? 0 : label.startSec;
    const endSec = i === sorted.length - 1 ? Math.max(label.endSec, durationSec) : Math.max(label.endSec, sorted[i + 1]!.startSec);
    for (const player of ['creator', 'cohost'] as Player[]) {
      const picture = player === 'creator' ? label.creatorPicture : label.cohostPicture;
      if (!picture) continue;
      const found = out.get(`${player}|${picture}`) ?? { player, picture, spans: [] };
      const last = found.spans.at(-1);
      if (last && Math.abs(last.endSec - startSec) < 0.01) last.endSec = endSec;
      else found.spans.push({ startSec, endSec });
      out.set(`${player}|${picture}`, found);
    }
  });
  return [...out.values()];
}

/** Who Am I: each time a card is given away, solved or given up, the card, and when the next round starts (null if none does). */
export function whoAmIReveals(game: SessionEvent[]): { atSec: number; card: string; untilSec: number | null }[] {
  const out: { atSec: number; card: string; untilSec: number | null }[] = [];
  let before = '';
  game.forEach((event, i) => {
    const result = event.lastResult;
    const key = result ? JSON.stringify(result) : '';
    if ((event.phase === 'solved' || event.phase === 'finished') && result && key !== before) {
      const winner = typeof result.winner === 'string' ? result[result.winner] : undefined;
      const card = [winner, result.creator, result.cohost].find((each): each is string => typeof each === 'string' && !!each);
      const next = game.slice(i + 1).find((later) => later.phase === 'asking');
      if (card) out.push({ atSec: event.t, card, untilSec: next ? next.t : null });
    }
    before = key || before;
  });
  return out;
}

/**
 * Who Am I's score as it stands at each moment, on the output clock. Under the title while a round is on;
 * while a card is revealed, beside it on the left (the tick or cross is on the right), so the score the
 * solve made is on screen. It used to be hidden for the whole reveal, and the solve comes with the reveal:
 * the score only ever showed before it, and e1f767's "Joel's win" Short read 0-0 throughout.
 */
export function whoAmIScoreRows(score: (Cut & { value: { creator: number; cohost: number } })[], reveals: Cut[], names: { creator: string; cohost: string }): (Cut & { text: string })[] {
  const out: (Cut & { text: string })[] = [];
  const creator = names.creator.toUpperCase().replace(/[{}\\]/g, '');
  const cohost = names.cohost.toUpperCase().replace(/[{}\\]/g, '');
  for (const span of score) {
    const { value } = span;
    for (const part of besides([span], reveals)) out.push({ ...part, text: `{\\pos(${W / 2},${WHO.scoreY})\\fs${WHO.scoreSize}}${creator} {\\c${GREEN}}${value.creator}{\\c${WHITE}}   ${cohost} {\\c${GREEN}}${value.cohost}` });
    for (const reveal of reveals) {
      let startSec = Math.max(span.startSec, reveal.startSec);
      let endSec = Math.min(span.endSec, reveal.endSec);
      if (endSec - startSec < 0.05) continue;
      // A sliver of the span outside the reveal too short for its own row under the title (besides drops
      // under 0.05 s) goes to this row, so the score does not blink off between a solve and its reveal.
      if (startSec > span.startSec && startSec - span.startSec < 0.05) startSec = span.startSec;
      const tail = span.endSec - endSec;
      if (tail > 0 && tail < 0.05 && !reveals.some((next) => next.startSec >= endSec && next.startSec < span.endSec)) endSec = span.endSec;
      out.push({ startSec, endSec, text: `{\\an6\\pos(${WHO.besideX},${WHO.reveal.y + WHO.reveal.size / 2})\\fs56}${creator} {\\c${GREEN}}${value.creator}{\\c${WHITE}}\\N${cohost} {\\c${GREEN}}${value.cohost}` });
    }
  }
  return out.sort((a, b) => a.startSec - b.startSec);
}

/**
 * Who Am I's yes and no sounds, one at each tick or cross drawn, on the output clock: the speaker layout's
 * ding and buzzer. A yes that wins the round is left to the win sound already there (within 0.6 s).
 */
export function whoAmIStampSounds(stamps: NonNullable<EditDecision['stamps']>, cuts: Cut[], winsAt: number[]): { name: 'ding' | 'buzzer'; at: number }[] {
  const out: { name: 'ding' | 'buzzer'; at: number }[] = [];
  for (const stamp of stamps) {
    const at = onOutput(stamp.atSec, cuts);
    if (at === null) continue;
    if (stamp.kind === 'yes' && winsAt.some((win) => Math.abs(win - at) <= 0.6)) continue;
    out.push({ name: stamp.kind === 'yes' ? 'ding' : 'buzzer', at });
  }
  return out;
}

/** The parts of these stretches outside the others. */
function besides(spans: Cut[], away: Cut[]): Cut[] {
  let out = spans.map((span) => ({ ...span }));
  for (const gap of away) {
    out = out.flatMap((span) => {
      if (gap.endSec <= span.startSec || gap.startSec >= span.endSec) return [span];
      return [
        ...(gap.startSec > span.startSec ? [{ startSec: span.startSec, endSec: gap.startSec }] : []),
        ...(gap.endSec < span.endSec ? [{ startSec: gap.endSec, endSec: span.endSec }] : []),
      ];
    });
  }
  return out.filter((span) => span.endSec - span.startSec >= 0.05);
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
  // A draft where the two of them do not know the category is cut the way its makers cut it (see
  // research/editing.md): one shot of the pair that never changes, the category told to the viewer in
  // red at the top, and what each has won as a numbered list of words.
  const mystery = game.some((event) => (event as { secret?: boolean }).secret === true);
  const whoAmI = game.some((event) => event.format === 'who-am-i');
  const category = String(game.find((event) => event.category)?.category ?? '').replace(/[{}\\]/g, '');
  const slots = Math.max(1, Math.min(6, ...game.map((event) => (event as { slots?: number }).slots ?? 0).filter((n) => n > 0), 6));

  // (Which way up the camera is: a phone on its end, or a webcam on its side.)
  // (Turned upright first: a phone stores a portrait picture as a wide one with a quarter turn, and e1f767's
  // was taken for a wide camera, drawn three times too tall, so the desk showed only the top of the picture.)
  const shape = cameraShape(path.join(projectDir, cam.file));
  const wide = shape.width > shape.height;
  const wideH = wide ? Math.round((WIDE_SEAT.w * (shape.height || 9)) / (shape.width || 16) / 2) * 2 : 0;

  // 1. The camera, cut to the Short's own stretches, and nothing else: this is what gets cut out.
  const camCut = path.join(outDir, 'studio.cam.mp4');
  const matte = path.join(outDir, 'studio.matte.mp4');
  const key = JSON.stringify([edit.cuts, wide, 1920, CUTOUT_VERSION]);
  const keyFile = path.join(outDir, 'studio.cuts.json');
  const fresh = fs.existsSync(camCut) && fs.existsSync(matte) && fs.existsSync(keyFile) && (await fsp.readFile(keyFile, 'utf8')) === key;
  if (!fresh) {
    const parts = edit.cuts.map((cut, i) => `[0:v]trim=start=${Math.max(0, cut.startSec - cam.offsetSec).toFixed(4)}:end=${Math.max(0, cut.endSec - cam.offsetSec).toFixed(4)},setpts=PTS-STARTPTS,fps=${FPS},scale=${wide ? '1920:-2' : '1080:1920:force_original_aspect_ratio=increase,crop=1080:1920'},setsar=1[v${i}]`);
    await ffmpeg(['-i', path.join(projectDir, cam.file), ...(await graphFromFile([...parts, `${edit.cuts.map((_, i) => `[v${i}]`).join('')}concat=n=${edit.cuts.length}:v=1:a=0[v]`], path.join(outDir, 'studio.cam.graph.txt'))), '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', String(FPS), camCut]);
    say(`cutting the creator out of ${total.toFixed(0)} seconds of camera (on this machine: a few minutes)`);
    await run('python', [path.join(repoRoot, 'engine', 'scripts', 'cutout.py'), camCut, matte]);
    await fsp.writeFile(keyFile, key);
  }
  // A creator who comes and goes at the desk is worse than no desk: say so before the long render, and
  // let whoever asked fall back to the layout that needs no cut-out.
  const cutout = matteIsClean(await matteCoverage(matte));
  if (!cutout.clean && process.env.YAPPED_CUTOUT !== 'any') throw new NoCleanCutout(cutout.why);
  const meW = wide ? WIDE_SEAT.w : SEAT.creator.w;
  const meH = wide ? wideH : Math.round((meW * 1920) / 1080);
  const meX = wide ? WIDE_SEAT.middleX - WIDE_SEAT.w / 2 : SEAT.creator.x;
  const meY = wide ? WALL_H + WIDE_SEAT.below - wideH : SEAT.creator.y;
  const seat = { x: meX, y: meY, w: meW, h: meH };
  const where = matteShape(await matteFrames(matte), 64);
  const unseated = whyNotSeated(where, seat, whoAmI ? WHO_DESK : WALL_H, cutoutReport(matte));
  if (unseated && process.env.YAPPED_CUTOUT !== 'any') throw new NoCleanCutout(unseated);

  // 2. The cohost's puppet, its mouth moved by its own voice, and shut while the reader reads on the same track.
  const reading = events.filter((event) => event.type === 'reader').map((event) => ({ startSec: event.t - 0.1, endSec: event.t + ((event as { ms?: number }).ms ?? 1500) / 1000 + 0.25 }));
  const motion = await writeAvatarFrames({ dir: opts.avatarDir, voiceFile: path.join(projectDir, voice.file), voiceOffsetSec: voice.offsetSec, cuts: edit.cuts, poses: edit.poses ?? [], fps: FPS, listFile: path.join(outDir, 'studio.avatar.txt'), silent: reading });
  if (!motion) throw new Error(`no cohost art in ${opts.avatarDir}`);

  // 3. What is written on the screen: the words as they are said, the title, the money, and the price on the thing being bid on.
  const items = await sessionItems(projectDir);
  const title = String(game.find((event) => event.title)?.title ?? edit.title).replace(/[{}\\]/g, '').toUpperCase();
  const money = held(game, timeline.durationSec, (event) => (event.budgets ? { creator: event.budgets.creator ?? 0, cohost: event.budgets.cohost ?? 0 } : null));
  // A bid reaches the game's record about a second after it is said, and the cut drops the silence in
  // between: the price on screen changed a line late, or not at all, and its sound went with it. So each
  // bid is moved back to the words that made it: the bidder's own line with that number in it.
  const said = (by: Player, amount: number, at: number): number => {
    const forms = [String(amount), `$${amount}`, NUMBER_WORDS[amount] ?? ''].filter(Boolean);
    const line = edit.captions
      .filter((cap) => (cap.speaker ?? 'creator') === by && cap.startSec >= at - 4 && cap.startSec <= at + 0.4)
      .filter((cap) => cap.text.toLowerCase().replace(/[^a-z0-9$ ]/g, ' ').split(/\s+/).some((word) => forms.includes(word)))
      .at(-1);
    return line ? line.startSec + 0.12 : at - 0.9;
  };
  let lastBid = '';
  let clock = 0;
  const bidAt: number[] = [];
  const timed = game.map((event) => {
    const bid = event.highBid;
    const key = bid ? `${event.item}|${bid.by}|${bid.amount}` : '';
    let t = event.t;
    if (bid && key !== lastBid) {
      t = Math.min(event.t, said(bid.by, bid.amount, event.t));
      bidAt.push(Math.max(clock + 0.01, t));
    }
    lastBid = key || lastBid;
    clock = Math.max(clock + 0.01, t);
    return { ...event, t: clock };
  });
  const onBlock = held(timed, timeline.durationSec, (event) => (event.phase === 'bidding' && event.item ? { item: event.item, price: event.highBid?.amount ?? 0 } : null));
  const lines: string[] = [];
  const add = (start: number, end: number, style: string, text: string) => lines.push(`Dialogue: 1,${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}`);
  if (mystery) {
    add(0, total, 'GameTitle', `{\\pos(${W / 2},${MYSTERY.titleY})\\fs84}${title.length > 24 ? 'MYSTERY DRAFT' : title}`);
    add(0, total, 'GameRed', `{\\pos(${W / 2},${MYSTERY.titleY + 86})}They don't know the category:\\N(${category || 'a secret'})`);
    const won = held(game, timeline.durationSec, (event) => (event.lineups ? { creator: (event.lineups.creator ?? []).map((slot) => slot.item), cohost: (event.lineups.cohost ?? []).map((slot) => slot.item) } : null));
    const listSize = mysteryListSize(won.flatMap((span) => [span.value.creator, span.value.cohost]), slots);
    for (const span of captionsOnOutputClock(won, edit.cuts)) {
      for (const player of ['creator', 'cohost'] as Player[]) {
        const x = player === 'creator' ? MYSTERY.listX.creator : MYSTERY.listX.cohost;
        add(span.startSec, span.endSec, 'GameList', `{\\an7\\pos(${x},${MYSTERY.listY})}${mysteryList(span.value[player], slots, MYSTERY.listWidth, listSize)}`);
      }
    }
    const over = game.find((event) => event.phase === 'finished');
    const overAt = over ? onOutput(over.t, edit.cuts) ?? nearOutput(over.t, edit.cuts) : null;
    if (overAt !== null && overAt < total) add(overAt, total, 'GameTitle', `{\\pos(${W / 2},${MYSTERY.revealY})\\fs92}Final Reveal`);
  } else if (!whoAmI) add(0, total, 'GameTitle', `{\\pos(${W / 2},${GAME.titleY})\\fs${title.length > 30 ? 50 : title.length > 22 ? 60 : 70}}${title}`);
  // Who Am I's lower frame: the title and the score, a tick or a cross at each answer, and the card, big, when it is revealed.
  const whoReveals: (Cut & { name: string; picture?: string })[] = [];
  if (whoAmI) {
    for (const reveal of whoAmIReveals(game)) {
      const at = onOutput(reveal.atSec, edit.cuts) ?? nearOutput(reveal.atSec, edit.cuts);
      if (at === null || at >= total) continue;
      const next = reveal.untilSec === null ? null : (onOutput(reveal.untilSec, edit.cuts) ?? nearOutput(reveal.untilSec, edit.cuts));
      const endSec = next !== null && next > at + 1 ? next : total;
      const picture = items.find((item) => item.name.toLowerCase() === reveal.card.toLowerCase())?.picture;
      whoReveals.push({ startSec: at, endSec, name: reveal.card.replace(/[{}\\]/g, '').toUpperCase(), ...(picture ? { picture } : {}) });
    }
    const clear = (spans: Cut[]) => besides(spans, whoReveals);
    for (const span of clear([{ startSec: 0, endSec: total }])) add(span.startSec, span.endSec, 'GameTitle', `{\\pos(${W / 2},${WHO.titleY})\\fs${Math.min(WHO.titleSize, title.length > 30 ? 50 : title.length > 22 ? 60 : 70)}}${title}`);
    const score = held(game, timeline.durationSec, (event) => (event.score ? { creator: Number(event.score.creator ?? 0), cohost: Number(event.score.cohost ?? 0) } : null));
    for (const row of whoAmIScoreRows(captionsOnOutputClock(score, edit.cuts), whoReveals, names)) add(row.startSec, row.endSec, 'GameMoney', row.text);
    for (const reveal of whoReveals) add(reveal.startSec, reveal.endSec, 'GameTitle', `{\\pos(${W / 2},${WHO.reveal.nameY})\\fs64}${reveal.name}`);
    for (const stamp of edit.stamps ?? []) {
      const at = onOutput(stamp.atSec, edit.cuts);
      if (at !== null) add(at, Math.min(total, at + 1), 'Stamp', stampAss(stamp.kind, WHO.stamp.x, WHO.stamp.y, WHO.stamp.size));
    }
  }
  for (const span of captionsOnOutputClock(money, edit.cuts)) {
    add(span.startSec, span.endSec, 'GameMoney', `{\\pos(${W / 2},${mystery ? MYSTERY.moneyY : GAME.moneyY})${mystery ? `\\fs${MYSTERY.moneySize}` : ''}}${names.creator}: {\\c${GREEN}}$${span.value.creator}{\\c${WHITE}}      ${names.cohost}: {\\c${GREEN}}$${span.value.cohost}`);
  }
  const itemSize = mystery ? MYSTERY.item : GAME.item;
  const itemY = mystery ? MYSTERY.itemY : GAME.buildY + (GAME.build - GAME.item) / 2;
  for (const span of captionsOnOutputClock(onBlock, edit.cuts)) {
    if (mystery) add(span.startSec, span.endSec, 'GameList', `{\\an8\\pos(${W / 2},${itemY + itemSize + 8})}${span.value.item.replace(/[{}\\]/g, '')}`);
    if (span.value.price > 0) add(span.startSec, span.endSec, 'GamePrice', `{\\pos(${W / 2},${itemY + (mystery ? itemSize + 110 : GAME.priceDrop)})\\fscx70\\fscy70\\t(0,90,\\fscx100\\fscy100)}$${span.value.price}`);
  }
  // (None of the channels measured puts the words on screen. YAPPED_CAPTIONS=on puts ours back.)
  const base = buildAss({ ...edit, captions: process.env.YAPPED_CAPTIONS === 'on' ? edit.captions : [], boards: [], labels: [], stamps: [], hook: undefined }, [], false, { captionY: CAPTION_Y });
  const styled = base
    .replace(
      '[Events]',
      [
        'Style: GameTitle,Impact,70,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,1,0,1,5,2,5,20,20,0,1',
        'Style: GameRed,Arial Black,40,&H003030F0,&H000000FF,&H00FFFFFF,&H00000000,-1,0,0,0,100,100,0,0,1,3,0,5,20,20,0,1',
        'Style: GameList,Arial Black,50,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,4,1,7,20,20,0,1',
        'Style: GameMoney,Impact,62,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,1,0,1,5,2,5,20,20,0,1',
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

  // The room in pieces: the wall, the two of them, and the desk that goes over them.
  const names3 = Object.keys(SHOTS) as ShotName[];
  const each = (label: string) => names3.map((name) => `[${label}_${name}]`).join('');
  graph.push(`[0:v]scale=${W}:-2,setsar=1,fps=${FPS},split=2[pa][pb]`);
  graph.push(`[pa]crop=${W}:${WALL_H}:0:0,split=3${each('wall')}`);
  graph.push(`[pb]crop=${W}:${WOOD_H}:0:${DESK_FROM},scale=${W}:${DESK_H},split=3${each('desk')}`);
  graph.push(`[2:v]format=gray,gblur=sigma=3[mt]`);
  graph.push(`[1:v][mt]alphamerge,split=3${each('me')}`);
  graph.push(`[3:v]fps=${FPS},format=rgba,split=3${each('puppet')}`);
  const even = (n: number) => Math.round(n / 2) * 2;
  // Who Am I: the card over the head of whoever it is on. It is part of the room, so it is in every
  // shot at that shot's size, and the one wearing it is the only one who cannot see it.
  const cards: { input: number; player: Player; spans: Cut[] }[] = [];
  const carded = new Map<string, { player: Player; picture: string; spans: Cut[] }>();
  for (const label of edit.labels ?? []) {
    for (const player of ['creator', 'cohost'] as Player[]) {
      const picture = player === 'creator' ? label.creatorPicture : label.cohostPicture;
      if (!picture) continue;
      const found = carded.get(`${player}|${picture}`) ?? { player, picture, spans: [] };
      found.spans.push({ startSec: label.startSec, endSec: label.endSec });
      carded.set(`${player}|${picture}`, found);
    }
  }
  // Who Am I: the card over each head is that player's card at that moment, round by round (it was the
  // first card of the session throughout, so rounds 2 and 3 showed the wrong ones).
  if (whoAmI) {
    carded.clear();
    for (const card of whoAmICards(edit.labels ?? [], timeline.durationSec)) carded.set(`${card.player}|${card.picture}`, card);
  }
  for (const { player, picture, spans } of carded.values()) {
    const file = picturePath(picture);
    const shown = captionsOnOutputClock(spans, edit.cuts);
    if (!file || !fs.existsSync(file) || !shown.length) continue;
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', total.toFixed(3), '-i', file);
    const input = next++;
    graph.push(`[${input}:v]format=rgba,scale=300:300:force_original_aspect_ratio=increase,crop=300:300,pad=324:324:12:12:white,split=3${names3.map((name) => `[card${input}_${name}]`).join('')}`);
    cards.push({ input, player, spans: shown });
  }
  // Who Am I has no board, and its makers never show the pair together: it is one close shot or the
  // other, each filling the frame, with the card over the head and the desk low in the picture.
  for (const name of names3) {
    const designed = whoAmI && name !== 'two' ? WHO_SHOTS[name] : SHOTS[name];
    // (The creator's close shot starts at the top of their camera when their head runs off it: b5596f's
    // showed the top of his head, his face behind the game's title. Not in Who Am I, whose card over the
    // head would be pushed out of the shot.)
    const shot = name === 'creator' ? { ...designed, y: creatorShotTop(designed.y, seat, where, whoAmI ? HEAD_CARD.creator : undefined) } : designed;
    const deskAt = whoAmI ? WHO_DESK : WALL_H;
    const g = shot.grow;
    const at = (x: number, y: number) => `x=${Math.round((x - shot.x) * g)}:y=${Math.round((y - shot.y) * g)}`;
    // (A close shot's wall is a little soft, the way a lens leaves what is behind someone.)
    graph.push(`color=c=${PLATE.fill}:s=${W}x${H}:r=${FPS}:d=${total.toFixed(3)}[floor_${name}]`);
    graph.push(`[wall_${name}]scale=${even(W * g)}:${even(WALL_H * g)}${g > 1 ? ',gblur=sigma=5' : ''}[wall2_${name}]`);
    graph.push(`[me_${name}]scale=${even(meW * g)}:-2[me2_${name}]`);
    graph.push(`[puppet_${name}]scale=${even(SEAT.cohost.w * g)}:-1[puppet2_${name}]`);
    graph.push(`[desk_${name}]scale=${even(W * g)}:${even(DESK_H * g)}[desk2_${name}]`);
    graph.push(`[floor_${name}][wall2_${name}]overlay=${at(0, 0)}:shortest=1[a_${name}]`);
    // (The cohost's close shot is the cohost's: a wide camera's cut-out reached into it, a sliver of the
    // creator and the flat edge of their camera at the left of the frame.)
    if (name === 'cohost') graph.push(`[me2_${name}]nullsink`, `[a_${name}]null[b_${name}]`);
    else graph.push(`[a_${name}][me2_${name}]overlay=${at(meX, meY)}:eof_action=repeat[b_${name}]`);
    graph.push(`[b_${name}][puppet2_${name}]overlay=x=${Math.round((SEAT.cohost.x - shot.x) * g)}:y='${Math.round((SEAT.cohost.y - shot.y) * g)}+${(5 * g).toFixed(1)}*sin(2*PI*t/2.8)':eof_action=repeat[c_${name}]`);
    let stage = `c_${name}`;
    for (const card of cards) {
      const place = card.player === 'creator' ? HEAD_CARD.creator : HEAD_CARD.cohost;
      graph.push(`[card${card.input}_${name}]scale=${even(HEAD_CARD.size * g)}:-1[card2_${card.input}_${name}]`);
      graph.push(`[${stage}][card2_${card.input}_${name}]overlay=${at(place.x, place.y)}:enable='${during(card.spans)}'[cd_${card.input}_${name}]`);
      stage = `cd_${card.input}_${name}`;
    }
    graph.push(`[${stage}][desk2_${name}]overlay=${at(0, deskAt)}[shot_${name}]`);
  }
  // Who has the frame: the two of them to begin with and while the reader reads; otherwise whoever is
  // talking, for as long as they hold the floor.
  const readerOut = captionsOnOutputClock(reading, edit.cuts);
  const solo = (player: Player) =>
    captionsOnOutputClock((edit.shots ?? []).filter((shot) => shot.on === player), edit.cuts)
      .filter((span) => !mystery && span.endSec - span.startSec >= SOLO_MIN_SEC && span.startSec > 1.5 && !readerOut.some((read) => read.startSec < span.endSec && read.endSec > span.startSec))
      .map((span) => ({ startSec: span.startSec, endSec: span.endSec }));
  if (whoAmI) {
    // One of them always has the frame: the cohost whenever it is talking, the creator the rest of the time.
    const cohostHas = captionsOnOutputClock((edit.shots ?? []).filter((shot) => shot.on === 'cohost'), edit.cuts).filter((span) => span.endSec - span.startSec >= 0.5);
    graph.push('[shot_two]nullsink');
    graph.push(`[shot_creator][shot_cohost]overlay=enable='${during(cohostHas)}'[t2]`);
  } else {
    graph.push(`[shot_two][shot_creator]overlay=enable='${during(solo('creator'))}'[t1]`);
    graph.push(`[t1][shot_cohost]overlay=enable='${during(solo('cohost'))}'[t2]`);
  }
  // A punch in when a thing is sold, and wherever the edit asked for one.
  const sold = (edit.sounds ?? []).filter((cue) => cue.name === 'sale').map((cue) => nearOutput(cue.atSec, edit.cuts)).filter((at): at is number => at !== null).map((at) => ({ startSec: at, endSec: at + PUNCH.sec }));
  const punches = mystery ? [] : [...sold, ...captionsOnOutputClock(edit.zooms ?? [], edit.cuts)];
  const pw = even(W * PUNCH.grow);
  const ph = even(H * PUNCH.grow);
  graph.push('[t2]split=2[plain][topunch]');
  graph.push(`[topunch]scale=${pw}:${ph},crop=${W}:${H}:${(pw - W) / 2}:${Math.round((ph - H) * 0.3)}[punched]`);
  graph.push(`[plain][punched]overlay=enable='${during(punches)}'[f2]`);
  let layer = 'f2';
  const overlay = (input: string, place: string, enable?: string) => {
    const out = `p${graph.length}`;
    graph.push(`[${layer}][${input}]overlay=${place}${enable ? `:enable='${enable}'` : ''}:eof_action=pass[${out}]`);
    layer = out;
  };
  // The two builds, side by side and large, straight on the shot.
  for (const build of mystery ? [] : (edit.builds ?? [])) {
    const file = path.join(projectDir, build.file);
    const spans = captionsOnOutputClock([{ startSec: build.startSec, endSec: build.endSec }], edit.cuts);
    if (!fs.existsSync(file) || !spans.length) continue;
    // (Cut out of their backgrounds they did not hold: the stage went and a glass was left. Whole, with a thin edge.)
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', total.toFixed(3), '-i', file);
    const input = next++;
    const inner = GAME.build - 8;
    graph.push(`[${input}:v]format=rgba,crop=iw*0.92:ih*0.92,scale=${inner}:${inner}:force_original_aspect_ratio=increase,crop=${inner}:${inner},pad=${GAME.build}:${GAME.build}:4:4:white[build${input}]`);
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
    const inner = itemSize - 16;
    graph.push(`[${input}:v]format=rgba,scale=${inner}:${inner}:force_original_aspect_ratio=increase,crop=${inner}:${inner},pad=${itemSize}:${itemSize}:8:8:white[item${input}]`);
    overlay(`item${input}`, `x=${(W - itemSize) / 2}:y=${itemY}`, during(shown));
  }
  // Who Am I: the card, big, in the lower frame when it is given away.
  for (const reveal of whoReveals) {
    const file = reveal.picture ? picturePath(reveal.picture) : null;
    if (!file || !fs.existsSync(file)) continue;
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', total.toFixed(3), '-i', file);
    const input = next++;
    const inner = WHO.reveal.size - 16;
    graph.push(`[${input}:v]format=rgba,scale=${inner}:${inner}:force_original_aspect_ratio=increase,crop=${inner}:${inner},pad=${WHO.reveal.size}:${WHO.reveal.size}:8:8:white[reveal${input}]`);
    overlay(`reveal${input}`, `x=${(W - WHO.reveal.size) / 2}:y=${WHO.reveal.y}`, during([reveal]));
  }
  graph.push(`[${layer}]subtitles=studio.ass[v]`);

  // The sounds: a pop as a thing comes up, a cash register on each bid, a whoosh and a thud as it lands,
  // and light music low under all of it (made once: scripts/make-sounds.ts).
  const made = path.join(repoRoot, 'engine', 'assets', 'sounds');
  const files = await soundFiles(opts.soundDir);
  const results = (edit.sounds ?? []).filter((cue) => SOUNDS_USED.includes(cue.name)).map((cue) => ({ name: cue.name, at: nearOutput(cue.atSec, edit.cuts) })).filter((cue): cue is { name: SoundCue['name']; at: number } => cue.at !== null);
  // Who Am I draws a tick or a cross at each answer: each gets its sound, as in the speaker layout.
  const answers = whoAmI ? whoAmIStampSounds(edit.stamps ?? [], edit.cuts, results.filter((cue) => cue.name === 'win').map((cue) => cue.at)) : [];
  const cues: { name: SoundCue['name']; at: number }[] = [...results, ...answers].sort((a, b) => a.at - b.at);
  const mixed: string[] = ['[ca]'];
  for (const name of Object.keys(files) as SoundCue['name'][]) {
    // (The same sentence is heard twice by the game now and then: two rings on top of each other are one.)
    const mine = cues.filter((cue) => cue.name === name).filter((cue, i, all) => i === 0 || cue.at - all[i - 1]!.at > 0.25);
    if (!mine.length) continue;
    const own = SOUND_FILES[name] ? path.join(made, SOUND_FILES[name]!) : '';
    inputs.push('-i', own && fs.existsSync(own) ? own : files[name]);
    const input = next++;
    graph.push(`[${input}:a]aformat=sample_rates=48000:channel_layouts=stereo,asplit=${mine.length}${mine.map((_, i) => `[${name}${i}]`).join('')}`);
    mine.forEach((cue, i) => {
      graph.push(`[${name}${i}]adelay=${Math.round(cue.at * 1000)}:all=1,volume=${LOUD[name] ?? 0.6}[${name}d${i}]`);
      mixed.push(`[${name}d${i}]`);
    });
  }
  const music = path.join(made, 'music.mp3');
  if (MUSIC_VOLUME > 0 && fs.existsSync(music)) {
    inputs.push('-stream_loop', '-1', '-i', music);
    const input = next++;
    graph.push(`[${input}:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${total.toFixed(3)},volume=${MUSIC_VOLUME},afade=t=in:d=0.4,afade=t=out:st=${Math.max(0, total - 1.2).toFixed(3)}:d=1.2[bed]`);
    mixed.push('[bed]');
  }
  graph.push(shortMix(mixed));

  const outFile = path.join(outDir, 'studio.mp4');
  // Rendered under another name and renamed when whole: a render cut off by a restart left an empty
  // studio.mp4 behind (2026-11-24), which is a Short to anything that only looks at the name.
  const partFile = path.join(outDir, 'studio.part.mp4');
  const mixFile = path.join(outDir, 'studio.mix.mkv');
  await ffmpeg([...inputs, ...(await graphFromFile(graph, path.join(outDir, 'studio.graph.txt'))), '-map', '[v]', '-map', '[aout]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-r', String(FPS), ...MIX_AUDIO, '-t', total.toFixed(3), mixFile], { cwd: outDir });
  // Every Short at the same loudness, the limiter last (render.ts).
  await finishLoudness(mixFile, partFile, { cwd: outDir });
  await fsp.unlink(mixFile).catch(() => undefined);
  await fsp.rename(partFile, outFile);
  return outFile;
}
