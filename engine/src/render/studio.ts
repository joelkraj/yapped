import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Caption, Cut, EditDecision, Player, SoundCue } from '@yapped/shared';
import { repoRoot } from '../config.js';
import { ffmpeg } from '../ffmpeg.js';
import { picturePath } from '../game/pictures.js';
import { sessionItems, type SessionEvent } from './autoedit.js';
import { graphFromFile } from '../editing/graph.js';
import { writeAvatarFrames } from './avatar.js';
import { assTime, audioSegment, captionsOnOutputClock, finishLoudness, fitText, fittedAss, MIX_AUDIO, shortMix, type RenderOptions } from './render.js';
import { matteCoverage, matteIsClean, NoCleanCutout } from './layout.js';
import { cameraShape, creatorShotTop, CUTOUT_VERSION, cutoutReport, matteFrames, SAMPLE_FRAMES, whyNotSeatedEarly, whyNotSeatedFull, type Seat } from './cutout.js';
import { buildAss, captionChunks, captionText, cleanCaption, during, onOutput, soundFiles, stackCaptions, stampAss } from './speaker.js';
import { MIN_TEXT_PX, SAFE } from './safe-zone.js';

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
// (35 to 72 rows lower than it was, closer to the head, so the close shot can start lower and the card is
// mostly under the phone's top 250 px instead of mostly in it; it still clears 0130bf's head at row 433.)
const HEAD_CARD = { size: 170, creator: { x: 150, y: 250 }, cohost: { x: 725, y: 250 } };
/**
 * Who Am I's two close shots, and where the desk's edge sits in them.
 * (Laid out again 2026-12-05: at 2.2 from row 206 the desk's edge was at 1496, so the title, the score and
 * the revealed card were all in the bottom 420 px a phone covers with its own title and buttons, and the
 * score sat on ~170 px of empty wood (4e9e811). At 1.75 from row 150 the edge is at 1225: the frame under it
 * holds the title, the score and the card, all above 1500, and the card on the head starts at 175.)
 */
const WHO_SHOTS = { creator: { grow: 1.75, x: 0, y: 150 }, cohost: { grow: 1.75, x: 463, y: 150 } } as const;
const WHO_DESK = 850;
/** A punch in on the shot, for the moment something lands. */
const PUNCH = { grow: 1.13, sec: 0.9 };
/**
 * The game, large, over the desk with nothing behind it: the title, the money under it, the two builds
 * side by side, and the thing on the block over the middle of them with its price on its lower edge.
 * (Moved into the phone's safe frame, 2026-12-05, safe-zone.ts: the builds were 500 px to 1670 and the
 * cohost's ran to 1055, and the price was at 1627. Words now end by 1500 and 910; the builds are 440 px,
 * from 1140, and only their lower 80 px run under a player's own title.)
 */
export const GAME = { titleY: 1015, titleSize: 60, twoLineSize: 38, moneyY: 1090, build: 440, buildY: 1140, creatorX: 20, cohostX: 470, item: 260, itemX: 465, itemY: 1150, priceY: 1440, priceSize: 100 };
/**
 * A game's title over the desk: one line, from its own size down to 44 px, else two lines of at most 38 px
 * for the auction (two lines of 76 px end where the money starts and the captions stand) and 34 for Who Am
 * I (between the desk's edge and the score), squeezed and shortened only past that.
 */
export function gameTitleFit(title: string, opts: { size: number; twoLineSize: number; width?: number } = { size: GAME.titleSize, twoLineSize: GAME.twoLineSize }) {
  const width = opts.width ?? STUDIO_CAPTION.width;
  const one = fitText(title, { width, size: opts.size, minSize: 44, maxLines: 1 });
  if (one.scaleX === 100) return one;
  return fitText(title, { width, size: opts.twoLineSize, minSize: MIN_TEXT_PX, maxLines: 2, minScaleX: 70 });
}
/**
 * The draft where they do not know the category: title and category at the top (over the wall, under a
 * player's tabs), the thing on the block between the two of them with its price on its lower edge and its
 * name under it, then money and lists across the desk down to 1492.
 * (It was at 150, in the top 250 px, and the cohost's list ran to 1046 and 1780. The price was beside the
 * picture, at x 680, until b6e509's frames showed it on the puppet's eye.)
 */
export const MYSTERY = { titleY: 300, titleSize: 72, redY: 350, redSize: 36, item: 210, itemY: 440, itemNameY: 680, priceY: 625, priceSize: 90, moneyY: 1005, moneySize: 72, listY: 1052, listBottom: 1492, listX: { creator: 36, cohost: 470 }, listWidth: 430, listSize: { most: 84, least: 36 } };
/**
 * Who Am I's lower frame, the desk under the close shot: the title, the score under it, and the card,
 * big, when it is revealed, on the left, with its name and the score beside it on the right. A tick or a
 * cross as each answer comes, up beside the card on the head.
 */
export const WHO = { desk: Math.round((WHO_DESK - WHO_SHOTS.creator.y) * WHO_SHOTS.creator.grow), titleY: 1262, titleSize: 52, scoreY: 1340, scoreSize: 68, stamp: { x: 825, y: 330, size: 140 }, reveal: { size: 250, x: 120, y: 1238, nameX: 640, nameY: 1335, nameSize: 64, scoreY: 1360, scoreSize: 52 } };
/**
 * Speech captions in the studio: at most two short lines at 60 px, coloured by who is talking (no name:
 * the shot is on them). Where they go keeps them off the faces and off the game: under the two of them in
 * the wide shot and the creator's close shot, over the top of the frame in the cohost's (its face is low in it), on the chest in Who
 * Am I's close shots, and between the thing on the block and the money in the mystery draft, there one
 * line a piece so a second speaker has a row of their own above the first.
 */
export const STUDIO_CAPTION = { size: 60, width: 720, rowH: 140, twoBottom: 962, soloTop: 262, mysteryBottom: 956, mysteryRowH: 76, whoBottom: 1212 };
/** A piece of a caption shorter than this in one place, at a cut between shots, is drawn where the rest of it is instead of blinking across the frame. */
const CAPTION_HOLD_SEC = 0.3;
/** How long a thing's last price stays on its tag at least, so the price it was won at can be read. */
const SALE_PRICE_HOLD_SEC = 1.2;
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
      out.push({ startSec, endSec, text: `{\\an8\\pos(${WHO.reveal.nameX},${WHO.reveal.scoreY})\\fs${WHO.reveal.scoreSize}}${creator} {\\c${GREEN}}${value.creator}{\\c${WHITE}}\\N${cohost} {\\c${GREEN}}${value.cohost}` });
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

/** What kind of game the record is: the mystery draft, Who Am I, or the open auction (the build-off). */
export function studioGame(events: SessionEvent[]) {
  const game = events.filter((event) => event.type === 'game');
  return {
    game,
    // A draft where the two of them do not know the category is cut the way its makers cut it (see
    // research/editing.md): one shot of the pair that never changes, the category told to the viewer in
    // red at the top, and what each has won as a numbered list of words.
    mystery: game.some((event) => (event as { secret?: boolean }).secret === true),
    whoAmI: game.some((event) => event.format === 'who-am-i'),
  };
}

/** When the reader reads, on the session clock: the puppet's mouth stays shut, and the shot stays on the pair. */
export function readerSpans(events: SessionEvent[]): Cut[] {
  return events.filter((event) => event.type === 'reader').map((event) => ({ startSec: event.t - 0.1, endSec: event.t + ((event as { ms?: number }).ms ?? 1500) / 1000 + 0.25 }));
}

/** Who has a close shot, and when, on the output clock: whoever is talking, for as long as they hold the floor (never in the mystery draft, the opening or a reading). */
export function soloShots(edit: EditDecision, events: SessionEvent[]): Record<'creator' | 'cohost', Cut[]> {
  const { mystery } = studioGame(events);
  const readerOut = captionsOnOutputClock(readerSpans(events), edit.cuts);
  const solo = (player: Player) =>
    captionsOnOutputClock((edit.shots ?? []).filter((shot) => shot.on === player), edit.cuts)
      .filter((span) => !mystery && span.endSec - span.startSec >= SOLO_MIN_SEC && span.startSec > 1.5 && !readerOut.some((read) => read.startSec < span.endSec && read.endSec > span.startSec))
      .map((span) => ({ startSec: span.startSec, endSec: span.endSec }));
  return { creator: solo('creator'), cohost: solo('cohost') };
}

/** The colour of each speaker's captions in the studio (ASS colours are blue-green-red): the creator white, the cohost orange, the reader gold. */
const SPEAKER_COLOUR = { creator: '&HFFFFFF&', cohost: '&H1F8AFF&', producer: '&H3FD2FF&' } as const;

/**
 * The studio's speech captions: each caption in short pieces (`captionChunks`), English only
 * (`cleanCaption`), placed by the shot it is in: under the pair in the wide shot and the creator's close
 * shot, at the top of the cohost's close shot, on the chest in Who Am I, between the block and the money
 * in the mystery draft (one line a piece, two rows). A piece that runs across a cut between shots is split
 * there, so it never sits on the puppet's face; a split-off bit shorter than `CAPTION_HOLD_SEC` stays
 * where the rest of the piece is (at the top when either part is in the cohost's close shot), so a line
 * does not blink from the top of the frame to the bottom for a few frames.
 */
export function studioCaptions(edit: EditDecision, events: SessionEvent[]): string[] {
  const { mystery, whoAmI } = studioGame(events);
  const names = edit.names ?? { creator: 'Me', cohost: 'Cohost' };
  const solos = soloShots(edit, events);
  // Only the cohost's close shot moves the words to the top: the puppet's face is low in it, with wall
  // above. The creator's close shot has his head at the top (37c146: a caption at 262 sat on his
  // forehead) and his chest where the two-shot's captions stand, so they stay there.
  const close = [...solos.cohost].sort((a, b) => a.startSec - b.startSec);
  const chunks = edit.captions
    .map(cleanCaption)
    .filter((cap): cap is Caption => cap !== null)
    .flatMap((cap) => captionChunks(cap, { size: STUDIO_CAPTION.size, width: STUDIO_CAPTION.width, ...(mystery ? { maxLines: 1 } : {}) }));
  const out: string[] = [];
  // (The mystery draft has room for two one-line rows between the thing on the block's name and the
  // money. It had room for one two-line row, and a second speaker's words took the first one's place:
  // b6e509 lost the cohost's "You are just bidding" and the creator's "I didn't have to." altogether.)
  const rowH = mystery ? STUDIO_CAPTION.mysteryRowH : STUDIO_CAPTION.rowH;
  for (const cap of stackCaptions(captionsOnOutputClock(chunks, edit.cuts))) {
    const pieces: (Cut & { solo: boolean })[] = [];
    if (mystery || whoAmI) pieces.push({ startSec: cap.startSec, endSec: cap.endSec, solo: false });
    else {
      let from = cap.startSec;
      for (const span of close.filter((each) => each.endSec > cap.startSec && each.startSec < cap.endSec)) {
        if (span.startSec > from) pieces.push({ startSec: from, endSec: span.startSec, solo: false });
        pieces.push({ startSec: Math.max(from, span.startSec), endSec: Math.min(cap.endSec, span.endSec), solo: true });
        from = Math.min(cap.endSec, span.endSec);
      }
      if (cap.endSec > from) pieces.push({ startSec: from, endSec: cap.endSec, solo: false });
      // A bit too short to read in its own place joins its neighbour, and the two stay at the top if
      // either was in the cohost's close shot (the top is wall in the wide shot; the bottom is the
      // puppet's face in its close shot).
      for (let i = 0; i < pieces.length && pieces.length > 1; ) {
        const piece = pieces[i]!;
        if (piece.endSec - piece.startSec >= CAPTION_HOLD_SEC) {
          i++;
          continue;
        }
        const j = i > 0 ? i - 1 : i + 1;
        const other = pieces[j]!;
        pieces.splice(Math.min(i, j), 2, { startSec: Math.min(piece.startSec, other.startSec), endSec: Math.max(piece.endSec, other.endSec), solo: piece.solo || other.solo });
        i = 0;
      }
    }
    const colour = SPEAKER_COLOUR[cap.speaker ?? 'creator'];
    // (Each piece whole in its speaker's colour: the speaker layout lights each word as it is said, which
    // here would turn the cohost's words from white to orange half way through a line.)
    const { words: _words, ...whole } = cap;
    for (const piece of pieces.filter((each) => each.endSec - each.startSec >= 0.05)) {
      const place = piece.solo
        ? `\\an8\\pos(${W / 2},${STUDIO_CAPTION.soloTop + cap.row * rowH})`
        : `\\an2\\pos(${W / 2},${(mystery ? STUDIO_CAPTION.mysteryBottom : whoAmI ? STUDIO_CAPTION.whoBottom : STUDIO_CAPTION.twoBottom) - cap.row * rowH})`;
      out.push(`Dialogue: 2,${assTime(piece.startSec)},${assTime(piece.endSec)},StudioCap,,0,0,0,,{${place}}${captionText(whole, names, { name: false, size: STUDIO_CAPTION.size, colour })}`);
    }
  }
  return out;
}

export interface StudioText {
  ass: string;
  /** The thing on the block, while it is, on the session clock. */
  onBlock: (Cut & { value: { item: string; price: number } })[];
  /** Who Am I's revealed cards, on the output clock. */
  whoReveals: (Cut & { name: string; picture?: string })[];
}

/**
 * Everything the studio writes on the screen, as an ASS script: the words as they are said, the title,
 * the money, the lists, the price on the thing being bid on, Who Am I's score, ticks and crosses and the
 * revealed card's name. No video is read: the record, the edit and the deck's items are all it needs.
 */
export function studioAss(input: { edit: EditDecision; events: SessionEvent[]; durationSec: number; items: { name: string; picture?: string }[] }): StudioText {
  const { edit, events, durationSec, items } = input;
  const total = edit.cuts.reduce((sum, cut) => sum + (cut.endSec - cut.startSec), 0);
  const names = edit.names ?? { creator: 'Me', cohost: 'Cohost' };
  const { game, mystery, whoAmI } = studioGame(events);
  const category = String(game.find((event) => event.category)?.category ?? '').replace(/[{}\\]/g, '');
  const slots = Math.max(1, Math.min(6, ...game.map((event) => (event as { slots?: number }).slots ?? 0).filter((n) => n > 0), 6));
  const title = String(game.find((event) => event.title)?.title ?? edit.title).replace(/[{}\\]/g, '').toUpperCase();
  const money = held(game, durationSec, (event) => (event.budgets ? { creator: event.budgets.creator ?? 0, cohost: event.budgets.cohost ?? 0 } : null));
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
  // The price a thing sold for, from the money the winner lost at the sale, when the record has no bid at
  // that price: b6e509's tiger was bid $5 by the cohost, then the creator said "Six, six, six" and won it
  // for $6, but no $6 bid reached the record, so the tag said $5 to the end and the $6 was never shown.
  // The sale's own price goes on the tag, from the winner's line with that number in it.
  const withSales: SessionEvent[] = [];
  game.forEach((event, i) => {
    const before = game[i - 1];
    if (event.phase === 'sold' && before?.phase === 'bidding' && before.item && before.budgets && event.budgets) {
      const paid = (['creator', 'cohost'] as Player[]).map((who) => ({ who, amount: (before.budgets![who] ?? 0) - (event.budgets![who] ?? 0) })).find((spent) => spent.amount > 0);
      const last = before.highBid;
      if (paid && !(last && last.by === paid.who && last.amount === paid.amount)) {
        const at = Math.max(before.t + 0.01, Math.min(event.t - 0.01, said(paid.who, paid.amount, event.t)));
        withSales.push({ ...before, t: at, highBid: { by: paid.who, amount: paid.amount } } as SessionEvent);
      }
    }
    withSales.push(event);
  });
  let lastBid = '';
  let clock = 0;
  const timed = withSales.map((event) => {
    const bid = event.highBid;
    const key = bid ? `${event.item}|${bid.by}|${bid.amount}` : '';
    let t = event.t;
    if (bid && key !== lastBid) t = Math.min(event.t, said(bid.by, bid.amount, event.t));
    lastBid = key || lastBid;
    clock = Math.max(clock + 0.01, t);
    return { ...event, t: clock };
  });
  const onBlock = held(timed, durationSec, (event) => (event.phase === 'bidding' && event.item ? { item: event.item, price: event.highBid?.amount ?? 0 } : null));
  // The winning price stays up for a moment of the finished Short past the sale when the sale came
  // quickly after it, or the cut dropped it (b5596f's water: $7 was up for 0.27 s, then the cut went
  // past the sale), unless the next thing is already on the block.
  onBlock.forEach((span, i) => {
    const next = onBlock[i + 1];
    if (next && next.value.item === span.value.item) return;
    let kept = 0;
    let until = span.startSec;
    for (const cut of edit.cuts) {
      if (cut.endSec <= span.startSec || kept >= SALE_PRICE_HOLD_SEC) continue;
      const from = Math.max(cut.startSec, span.startSec);
      const take = Math.min(cut.endSec - from, SALE_PRICE_HOLD_SEC - kept);
      kept += take;
      until = from + take;
    }
    if (until > span.endSec) span.endSec = Math.min(next?.startSec ?? Infinity, until);
  });
  const lines: string[] = [];
  const add = (start: number, end: number, style: string, text: string) => lines.push(`Dialogue: 1,${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}`);
  const fitted = (text: string, size: number, width = STUDIO_CAPTION.width, maxLines = 1) => fittedAss(fitText(text, { width, size, minSize: MIN_TEXT_PX, maxLines, minScaleX: 70 }));
  if (mystery) {
    const over = game.find((event) => event.phase === 'finished');
    const overAt = over ? (onOutput(over.t, edit.cuts) ?? nearOutput(over.t, edit.cuts)) : null;
    const heading = title.length > 24 ? 'MYSTERY DRAFT' : title;
    // At the end the title says what the end is: "Final Reveal" (it sat on the desk, and before that on a face).
    const until = overAt !== null && overAt < total ? overAt : total;
    add(0, until, 'GameTitle', `{\\pos(${W / 2},${MYSTERY.titleY})}${fitted(heading, MYSTERY.titleSize)}`);
    if (until < total) add(until, total, 'GameTitle', `{\\pos(${W / 2},${MYSTERY.titleY})}${fitted('FINAL REVEAL', MYSTERY.titleSize)}`);
    const red = [fitText("They don't know the category:", { width: STUDIO_CAPTION.width, size: MYSTERY.redSize, minSize: MIN_TEXT_PX, minScaleX: 70 }), fitText(`(${category || 'a secret'})`, { width: STUDIO_CAPTION.width, size: MYSTERY.redSize, minSize: MIN_TEXT_PX, maxLines: 2, minScaleX: 70 })];
    add(0, total, 'GameRed', `{\\an8\\pos(${W / 2},${MYSTERY.redY})}${red.map(fittedAss).join('\\N')}`);
    const won = held(game, durationSec, (event) => (event.lineups ? { creator: (event.lineups.creator ?? []).map((slot) => slot.item), cohost: (event.lineups.cohost ?? []).map((slot) => slot.item) } : null));
    const listSize = mysteryListSize(won.flatMap((span) => [span.value.creator, span.value.cohost]), slots);
    for (const span of captionsOnOutputClock(won, edit.cuts)) {
      for (const player of ['creator', 'cohost'] as Player[]) {
        const x = player === 'creator' ? MYSTERY.listX.creator : MYSTERY.listX.cohost;
        add(span.startSec, span.endSec, 'GameList', `{\\an7\\pos(${x},${MYSTERY.listY})}${mysteryList(span.value[player], slots, MYSTERY.listWidth, listSize)}`);
      }
    }
  } else if (!whoAmI) add(0, total, 'GameTitle', `{\\pos(${W / 2},${GAME.titleY})}${fittedAss(gameTitleFit(title))}`);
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
    for (const span of clear([{ startSec: 0, endSec: total }])) add(span.startSec, span.endSec, 'GameTitle', `{\\pos(${W / 2},${WHO.titleY})}${fittedAss(gameTitleFit(title, { size: WHO.titleSize, twoLineSize: MIN_TEXT_PX, width: 700 }))}`);
    const score = held(game, durationSec, (event) => (event.score ? { creator: Number(event.score.creator ?? 0), cohost: Number(event.score.cohost ?? 0) } : null));
    for (const row of whoAmIScoreRows(captionsOnOutputClock(score, edit.cuts), whoReveals, names)) add(row.startSec, row.endSec, 'GameMoney', row.text);
    // The card's name beside it, over the score.
    const nameWidth = 2 * Math.min(WHO.reveal.nameX - (WHO.reveal.x + WHO.reveal.size + 10), SAFE.right - 10 - WHO.reveal.nameX);
    for (const reveal of whoReveals) add(reveal.startSec, reveal.endSec, 'GameTitle', `{\\an2\\pos(${WHO.reveal.nameX},${WHO.reveal.nameY})}${fitted(reveal.name, WHO.reveal.nameSize, nameWidth)}`);
    for (const stamp of edit.stamps ?? []) {
      const at = onOutput(stamp.atSec, edit.cuts);
      if (at !== null) add(at, Math.min(total, at + 1), 'Stamp', stampAss(stamp.kind, WHO.stamp.x, WHO.stamp.y, WHO.stamp.size));
    }
  }
  for (const span of captionsOnOutputClock(money, edit.cuts)) {
    const text = `${names.creator}: {\\c${GREEN}}$${span.value.creator}{\\c${WHITE}}      ${names.cohost}: {\\c${GREEN}}$${span.value.cohost}`;
    add(span.startSec, span.endSec, 'GameMoney', `{\\pos(${W / 2},${mystery ? MYSTERY.moneyY : GAME.moneyY})${mystery ? `\\fs${MYSTERY.moneySize}` : ''}}${text}`);
  }
  for (const span of captionsOnOutputClock(onBlock, edit.cuts)) {
    if (mystery) add(span.startSec, span.endSec, 'GameList', `{\\an8\\pos(${W / 2},${MYSTERY.itemNameY})}${fitted(span.value.item.replace(/[{}\\]/g, ''), 50, 640, 2)}`);
    if (span.value.price <= 0) continue;
    const grow = '\\fscx70\\fscy70\\t(0,90,\\fscx100\\fscy100)';
    if (mystery) add(span.startSec, span.endSec, 'GamePrice', `{\\an5\\pos(${W / 2},${MYSTERY.priceY})\\fs${MYSTERY.priceSize}${grow}}$${span.value.price}`);
    else add(span.startSec, span.endSec, 'GamePrice', `{\\pos(${GAME.itemX},${GAME.priceY})\\fs${GAME.priceSize}${grow}}$${span.value.price}`);
  }
  // The words as they are said (none of the channels measured puts them on screen, but a phone is mostly
  // watched with the sound off: YAPPED_CAPTIONS=off takes them away again).
  const captions = process.env.YAPPED_CAPTIONS === 'off' ? [] : studioCaptions(edit, events);
  const base = buildAss({ ...edit, captions: [], boards: [], labels: [], stamps: [], hook: undefined }, [], false);
  const styled = base
    .replace(
      '[Events]',
      [
        'Style: GameTitle,Impact,70,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,1,0,1,5,2,5,20,20,0,1',
        'Style: GameRed,Arial Black,40,&H003030F0,&H000000FF,&H00FFFFFF,&H00000000,-1,0,0,0,100,100,0,0,1,3,0,5,20,20,0,1',
        'Style: GameList,Arial Black,50,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,4,1,7,20,20,0,1',
        'Style: GameMoney,Impact,62,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,1,0,1,5,2,5,20,20,0,1',
        `Style: GamePrice,Impact,150,&H00${GREEN.slice(2, 8)},&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,8,3,5,0,0,0,1`,
        // Speech: white words with a thick dark edge and a soft shadow box behind, readable on wood or a face.
        'Style: StudioCap,Arial Black,60,&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,0,0,0,0,100,100,0,0,1,6,2,2,20,20,0,1',
        '',
        '[Events]',
      ].join('\n'),
    )
    .trimEnd();
  return { ass: `${styled}\n${[...lines, ...captions].join('\n')}\n`, onBlock, whoReveals };
}

/** Where the creator's cut-out sits in the wide shot, from the camera's upright shape: a wide camera low in the middle, a tall one at the left. */
export function creatorSeat(shape: { width: number; height: number }): Seat {
  if (shape.width > shape.height) {
    const h = Math.round((WIDE_SEAT.w * (shape.height || 9)) / (shape.width || 16) / 2) * 2;
    return { x: WIDE_SEAT.middleX - WIDE_SEAT.w / 2, y: WALL_H + WIDE_SEAT.below - h, w: WIDE_SEAT.w, h };
  }
  return { x: SEAT.creator.x, y: SEAT.creator.y, w: SEAT.creator.w, h: Math.round((SEAT.creator.w * 1920) / 1080) };
}

/** The row of the room the creator's desk is at: Who Am I seats them lower, under the card. */
export const deskRowOf = (whoAmI: boolean) => (whoAmI ? WHO_DESK : WALL_H);

/**
 * How many frames of the camera the early cut-out check mattes (YAPPED_CUTOUT_SAMPLE, 24 when blank, 0 for
 * no early check). b6e509's 38 s Short, 2026-12-06: 24 frames in 6 s on an idle machine against 243 s for the
 * full cut-out; under load the 24 took up to 2.5 minutes.
 */
export function sampleFrames(): number {
  const raw = process.env.YAPPED_CUTOUT_SAMPLE?.trim();
  if (!raw) return SAMPLE_FRAMES;
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && n >= 0 ? n : SAMPLE_FRAMES;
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
  const { mystery, whoAmI } = studioGame(events);

  // (Which way up the camera is: a phone on its end, or a webcam on its side.)
  // (Turned upright first: a phone stores a portrait picture as a wide one with a quarter turn, and e1f767's
  // was taken for a wide camera, drawn three times too tall, so the desk showed only the top of the picture.)
  const shape = cameraShape(path.join(projectDir, cam.file));
  const wide = shape.width > shape.height;
  const seat = creatorSeat(shape);
  const { x: meX, y: meY, w: meW } = seat;
  const deskRow = deskRowOf(Boolean(whoAmI));

  // 1. The camera, cut to the Short's own stretches, and nothing else: this is what gets cut out.
  const camCut = path.join(outDir, 'studio.cam.mp4');
  const matte = path.join(outDir, 'studio.matte.mp4');
  const key = JSON.stringify([edit.cuts, wide, 1920, CUTOUT_VERSION]);
  const keyFile = path.join(outDir, 'studio.cuts.json');
  const fresh = fs.existsSync(camCut) && fs.existsSync(matte) && fs.existsSync(keyFile) && (await fsp.readFile(keyFile, 'utf8')) === key;
  if (!fresh) {
    const parts = edit.cuts.map((cut, i) => `[0:v]trim=start=${Math.max(0, cut.startSec - cam.offsetSec).toFixed(4)}:end=${Math.max(0, cut.endSec - cam.offsetSec).toFixed(4)},setpts=PTS-STARTPTS,fps=${FPS},scale=${wide ? '1920:-2' : '1080:1920:force_original_aspect_ratio=increase,crop=1080:1920'},setsar=1[v${i}]`);
    await ffmpeg(['-i', path.join(projectDir, cam.file), ...(await graphFromFile([...parts, `${edit.cuts.map((_, i) => `[v${i}]`).join('')}concat=n=${edit.cuts.length}:v=1:a=0[v]`], path.join(outDir, 'studio.cam.graph.txt'))), '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', String(FPS), camCut]);
    // A few frames are cut out first and judged by the same rules: a cut-out that already fails on them
    // goes to the speaker layout now, not after the full cut-out (minutes for a Short, hours for a whole
    // game under load: b6e509's took 3 hours in the 5 Dec evaluation before it fell back).
    if (process.env.YAPPED_CUTOUT !== 'any' && sampleFrames() > 0) {
      const sample = path.join(outDir, 'studio.sample.mp4');
      const began = Date.now();
      await run('python', [path.join(repoRoot, 'engine', 'scripts', 'cutout.py'), camCut, sample, '--sample', String(sampleFrames())]);
      const frames = await matteFrames(sample, 64);
      const early = whyNotSeatedEarly(frames, 64, seat, deskRow);
      say(`cut-out sample check (${frames.length} frames in ${Math.round((Date.now() - began) / 1000)} s): ${early ?? 'nothing wrong yet, cutting out the whole camera'}`);
      if (early) throw new NoCleanCutout(`${early} (seen in ${frames.length} frames sampled before the full cut-out)`);
    }
    say(`cutting the creator out of ${total.toFixed(0)} seconds of camera (on this machine: a few minutes)`);
    await run('python', [path.join(repoRoot, 'engine', 'scripts', 'cutout.py'), camCut, matte]);
    await fsp.writeFile(keyFile, key);
  }
  // A creator who comes and goes at the desk is worse than no desk: say so before the long render, and
  // let whoever asked fall back to the layout that needs no cut-out.
  const cutout = matteIsClean(await matteCoverage(matte));
  if (!cutout.clean && process.env.YAPPED_CUTOUT !== 'any') throw new NoCleanCutout(cutout.why);
  // (Judged so that nine frames in ten must be seated, not the middle one: see SEATED_SHARE.)
  const { why: unseated, shape: where } = whyNotSeatedFull(await matteFrames(matte), 64, seat, deskRow, cutoutReport(matte));
  // (Said whether it passes or not, so a render's log shows the check was made and by how much.)
  say(`cut-out check: it stops ${Math.max(0, Math.round(deskRow - (seat.y + where.bottom * seat.h)))} px above the desk, its lowest part ${Math.round((where.shoulders ?? 0) * 100)}% as wide as its widest${unseated ? '' : ': seated'}`);
  if (unseated && process.env.YAPPED_CUTOUT !== 'any') throw new NoCleanCutout(unseated);

  // 2. The cohost's puppet, its mouth moved by its own voice, and shut while the reader reads on the same track.
  const reading = readerSpans(events);
  const motion = await writeAvatarFrames({ dir: opts.avatarDir, voiceFile: path.join(projectDir, voice.file), voiceOffsetSec: voice.offsetSec, cuts: edit.cuts, poses: edit.poses ?? [], fps: FPS, listFile: path.join(outDir, 'studio.avatar.txt'), silent: reading });
  if (!motion) throw new Error(`no cohost art in ${opts.avatarDir}`);

  // 3. What is written on the screen: the words as they are said, the title, the money, the lists, the price on the thing being bid on.
  const items = await sessionItems(projectDir);
  const { ass, onBlock, whoReveals } = studioAss({ edit, events, durationSec: timeline.durationSec, items });
  await fsp.writeFile(path.join(outDir, 'studio.ass'), ass);
  const itemSize = mystery ? MYSTERY.item : GAME.item;
  const itemX = mystery ? (W - MYSTERY.item) / 2 : GAME.itemX - GAME.item / 2;
  const itemY = mystery ? MYSTERY.itemY : GAME.itemY;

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
  const solos = soloShots(edit, events);
  if (whoAmI) {
    // One of them always has the frame: the cohost whenever it is talking, the creator the rest of the time.
    const cohostHas = captionsOnOutputClock((edit.shots ?? []).filter((shot) => shot.on === 'cohost'), edit.cuts).filter((span) => span.endSec - span.startSec >= 0.5);
    graph.push('[shot_two]nullsink');
    graph.push(`[shot_creator][shot_cohost]overlay=enable='${during(cohostHas)}'[t2]`);
  } else {
    graph.push(`[shot_two][shot_creator]overlay=enable='${during(solos.creator)}'[t1]`);
    graph.push(`[t1][shot_cohost]overlay=enable='${during(solos.cohost)}'[t2]`);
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
    overlay(`item${input}`, `x=${itemX}:y=${itemY}`, during(shown));
  }
  // Who Am I: the card, big, in the lower frame when it is given away.
  for (const reveal of whoReveals) {
    const file = reveal.picture ? picturePath(reveal.picture) : null;
    if (!file || !fs.existsSync(file)) continue;
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', total.toFixed(3), '-i', file);
    const input = next++;
    const inner = WHO.reveal.size - 16;
    graph.push(`[${input}:v]format=rgba,scale=${inner}:${inner}:force_original_aspect_ratio=increase,crop=${inner}:${inner},pad=${WHO.reveal.size}:${WHO.reveal.size}:8:8:white[reveal${input}]`);
    overlay(`reveal${input}`, `x=${WHO.reveal.x}:y=${WHO.reveal.y}`, during([reveal]));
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
