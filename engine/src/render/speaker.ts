import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Caption, Cut, EditDecision, GameBoardFrame, Player, Shot, SoundCue } from '@yapped/shared';
import { ffmpeg } from '../ffmpeg.js';
import { picturePath } from '../game/pictures.js';
import { POP_SEC } from './autoedit.js';
import { boardGeometry, boardRow, ROW_TEXT, settleBoards, slotMeta } from './board.js';
import { MIN_TEXT_PX } from './safe-zone.js';
import { graphFromFile } from '../editing/graph.js';
import { writeAvatarFrames } from './avatar.js';
import { assTime, audioSegment, captionsOnOutputClock, finishLoudness, fitText, fittedAss, MIX_AUDIO, shortMix, textWidth, type RenderOptions } from './render.js';

// The speaker layout, 1080 by 1920. Whoever is talking has the frame and the other one sits in a corner
// on the left, clear of the buttons a Shorts player draws down the right-hand side.
//
// (Laid out again 2026-12-05 for a phone's safe part of the frame, safe-zone.ts: no words a viewer must read
// in the top 250 px, the bottom 420 px or the right 170 px. The board ran to 1715 and its right-hand side to
// 1040, the corner card's name was 17 to 22 px and the big card started at 40, under a player's own tabs.)
const W = 1080;
const H = 1920;
const FPS = 30;
const ZOOM = 1.15;
/**
 * Speech captions: short lines, never more than two, at 60 px under a 38 px name. Their bottom edge is
 * fixed: on the board's top edge when there is a board (the camera's picture is above it, so the face is
 * too), in the lower third when there is none (the face is in the middle of a full-frame camera). A second
 * speaker talking over the first stands on top of them.
 *
 * Their middle and width: right of the corner sticker and inset (top left with a board, lower left
 * without), so a second speaker's row never stands on them. While a tick or a cross is up they keep to the
 * left of it (`lane.stamped`): the stamp stands at the right-hand end of the caption's own row.
 */
export const CAPTION = {
  size: 60,
  nameSize: 38,
  width: 720,
  maxLines: 2,
  x: 540,
  rowH: 180,
  bottom: { board: 885, plain: 1480 },
  lane: { board: { x: 608, width: 584 }, plain: { x: 610, width: 580 }, stamped: { board: { x: 513, width: 380 }, plain: { x: 515, width: 380 } } },
};
/**
 * A tick or a cross: at the right-hand end of the caption row, off the faces. (It stood at y 600 or 900,
 * which a review found on the creator's mouth or eye and on the cohost's face, b7c11c and e1f767; before
 * that at 1420, on the chin, and at 1030, over the board's rows.)
 */
/** How long a tick or a cross stays up. */
const STAMP_SEC = 1;
export const STAMP = { x: 812, size: 160, y: { board: 805, plain: 1400 } };
const AVATAR_BIG = { plain: 1180, board: 1000 };
/**
 * The other one, small, in the corner of the shot: the cohost's sticker in the creator's, the creator's
 * inset in the cohost's. Without a board, in the lower left corner, standing on the safe frame's bottom
 * edge (it was moved up to 700 for the safe frame, onto the side of the creator's face, e1f767).
 */
export const STICKER = { x: 6, size: { plain: 300, board: 300 }, y: { plain: 1200, board: 255 } };
export const INSET = { plain: { x: 24, y: 1008, w: 270, h: 480 }, board: { x: 18, y: 255, w: 240, h: 426 } };
/**
 * The card on a player's head, as the game is played in a room: one white card, the picture on it and
 * the name under the picture, sitting over the head of whoever has the frame. The other player's card is
 * there too, small, over their corner, so a viewer always knows who is who, and that neither can see
 * their own.
 */
export const CARD = { w: 340, y: 260, edge: 10, band: 80 };
export const SMALL_CARD = { w: 200, edge: 6, band: 72 };
/** Where the corner player's small card sits: over the cohost's sticker in the creator's shot, over the creator's inset in the cohost's. */
export const cornerCard = (shotOf: Player, hasBoard: boolean) => {
  const mode = hasBoard ? 'board' : 'plain';
  const inset = INSET[mode];
  return shotOf === 'creator'
    ? { x: STICKER.x + (STICKER.size[mode] - SMALL_CARD.w) / 2, y: Math.max(250, STICKER.y[mode] - SMALL_CARD.w - SMALL_CARD.band + 46) }
    : { x: inset.x + (inset.w + 12 - SMALL_CARD.w) / 2, y: Math.max(250, inset.y - SMALL_CARD.w - SMALL_CARD.band - 14) };
};
/** The cohost's den: where the chalkboard is, so the score can be written on it either side of the card. */
const BOARD = { left: 317, right: 787, y: 345 };
/** Body motion: how high a hop goes and how long it takes, how far a mood change punches in, how hard a shake is. */
const HOP = { px: 22, sec: 0.18, minGap: 0.45 };
const PUNCH = { grow: 0.08, sec: 0.16 };
const SHAKE = { px: 14, sec: 0.4, poses: ['outraged', 'shocked'] };

/** A picture that pops up when a thing is named: its width once grown, and where its middle sits (where a card on the head would be). */
export const POP_PICTURE = { size: 420, middleY: 470, growSec: 0.12 };
/** A player's build, in place of the rows: where it sits on each side of the board, and how big it comes up when something is added. */
const BUILD = { size: 330, creatorX: 80, cohostX: 510, pop: 420, popSec: 1.3 };
/**
 * The board: a dark panel across the safe part of the frame, under the camera's picture. With a board the
 * camera fills the frame down to the panel only, so the face is above it (it filled the frame and the
 * board covered the creator's lower face, 424877).
 */
export const PANEL = { top: 900, bottom: 1495, x: 20, w: 880, mid: 460, camH: 900, side: { creator: 245, cohost: 675 }, sideW: 400 };
/** The opening title: as large as fits the safe width on two lines, its middle at `y`. */
const HOOK = { y: 520, width: 720, size: 112, minSize: 64, subSize: 64 };

// ASS colours are blue-green-red.
const WHITE = '&HFFFFFF&';
const COLOUR = { creator: '&HFFD03F&', cohost: '&H1F8AFF&', producer: '&H3FD2FF&', yes: '&H4BE03B&', no: '&H303BFF&', title: '&H3FD2FF&' };
const SAYS_YES = /^(yes|yeah|yep|yup|correct)[.,!?]*$/i;
const SAYS_NO = /^(no|nope|nah|wrong)[.,!?]*$/i;

/** Where a moment of the session lands in the finished video, or null if it was cut out. */
export function onOutput(atSec: number, cuts: Cut[]): number | null {
  let out = 0;
  for (const cut of cuts) {
    if (atSec >= cut.startSec && atSec < cut.endSec) return out + (atSec - cut.startSec);
    out += cut.endSec - cut.startSec;
  }
  return null;
}

/** "between(t,a,b)+between(t,c,d)": true during any of these stretches of the finished video. */
export function during(spans: { startSec: number; endSec: number }[]): string {
  return spans.length ? spans.map((span) => `between(t,${span.startSec.toFixed(3)},${span.endSec.toFixed(3)})`).join('+') : '0';
}

/**
 * A caption word as it is drawn: Latin letters, digits and their punctuation only, or nothing if none of it is a word:
 * not a separator from the reply's text ("•", 5718f1), not a reply in another script (cae512's Gremlin
 * said "不客气。" live, and the Short burned it; the captions are English).
 */
export function captionWord(text: string): string {
  const latin = text.replace(/[^\p{Script=Latin}\p{N}\p{P}\p{Sc}\s'’-]/gu, '').replace(/[•·●▪◦]/g, '').trim();
  return /[\p{Script=Latin}\p{N}]/u.test(latin) ? latin : '';
}

/** A caption with only its words: each word as `captionWord` draws it, and none at all if nothing is left. */
export function cleanCaption<T extends Caption>(cap: T): T | null {
  const words = cap.words?.map((word) => ({ ...word, text: captionWord(word.text) })).filter((word) => word.text);
  const text = cap.text.split(/\s+/).map(captionWord).filter(Boolean).join(' ');
  if (!text && !words?.length) return null;
  return { ...cap, text, ...(cap.words ? { words } : {}) };
}

/** A piece of a caption short enough to read at a glance: its words, already broken into lines. */
export interface CaptionChunk extends Caption {
  lines: string[];
  /** Set only for a piece that had to be made smaller to fit (one very long word): its size and squeeze. */
  fit?: { size: number; scaleX: number };
}

/**
 * A caption cut into pieces of at most two lines at the caption size inside `width`: a long sentence is
 * shown a piece at a time, each piece while its own words are said (from the words' times when the caption
 * has them, else in proportion to its letters). A single word too wide for a line is squeezed by the line's
 * own fit, never cut.
 */
export function captionChunks(cap: Caption, opts: { size?: number; width?: number; maxLines?: number } = {}): CaptionChunk[] {
  const size = opts.size ?? CAPTION.size;
  const width = opts.width ?? CAPTION.width;
  const maxLines = opts.maxLines ?? CAPTION.maxLines;
  const timed0 = cap.words?.length ? cap.words.map((word) => ({ ...word, text: word.text.replace(/[{}\\]/g, '').trim() })).filter((word) => word.text) : null;
  const texts0 = timed0 ? timed0.map((word) => word.text) : cap.text.replace(/[{}\\]/g, '').split(/\s+/).filter(Boolean);
  // A word too long for a line even made smaller and squeezed to 70% (a web address, a run of hyphens,
  // the transcriber's junk) is broken with a hyphen into parts that fit a line, each with its share of
  // the word's time: it was squeezed down to 30% wide.
  const parts = (word: string): string[] => {
    if (textWidth(word, Math.round(size * 0.8)) * 0.7 <= width) return [word];
    const out: string[] = [];
    let rest = word;
    while (textWidth(rest, size) > width) {
      let n = rest.length - 1;
      while (n > 1 && textWidth(`${rest.slice(0, n)}-`, size) > width) n--;
      out.push(`${rest.slice(0, n)}-`);
      rest = rest.slice(n);
    }
    return [...out, rest];
  };
  const timed = timed0
    ? timed0.flatMap((word) => {
        const pieces = parts(word.text);
        if (pieces.length === 1) return [word];
        const letters = pieces.reduce((sum, piece) => sum + piece.length, 0);
        let at = word.startSec;
        return pieces.map((piece) => {
          const startSec = at;
          at += ((word.endSec - word.startSec) * piece.length) / letters;
          return { ...word, text: piece, startSec, endSec: at };
        });
      })
    : null;
  const texts = timed ? timed.map((word) => word.text) : texts0.flatMap(parts);
  if (!texts.length) return [];
  const fits = (words: string[]) => {
    const fit = fitText(words.join(' '), { width, size, minSize: size, maxLines });
    return fit.scaleX === 100 && fit.lines.length <= maxLines ? fit.lines : null;
  };
  const groups: number[][] = [];
  let current: number[] = [];
  texts.forEach((_, i) => {
    if (current.length && !fits([...current, i].map((n) => texts[n]!))) {
      groups.push(current);
      current = [];
    }
    current.push(i);
  });
  if (current.length) groups.push(current);
  // Without the words' own times, each piece's share of the caption's time is its share of the letters.
  const letters = texts.map((text) => text.length + 1);
  const total = letters.reduce((sum, n) => sum + n, 0);
  const span = cap.endSec - cap.startSec;
  const startOf = (group: number[], g: number): number => {
    if (g === 0) return cap.startSec;
    if (timed) return timed[group[0]!]!.startSec;
    return cap.startSec + (span * letters.slice(0, group[0]!).reduce((sum, n) => sum + n, 0)) / total;
  };
  return groups.map((group, g) => {
    const words = group.map((n) => texts[n]!);
    const startSec = Math.max(cap.startSec, startOf(group, g));
    const endSec = g + 1 < groups.length ? Math.max(startSec + 0.05, startOf(groups[g + 1]!, g + 1)) : cap.endSec;
    const plain = fits(words);
    const squeezed = plain ? null : fitText(words.join(' '), { width, size, minSize: Math.round(size * 0.8), maxLines, minScaleX: 70 });
    const lines = plain ?? squeezed!.lines;
    const fit = squeezed ? { fit: { size: squeezed.size, scaleX: squeezed.scaleX } } : {};
    return { ...cap, startSec, endSec: Math.max(startSec + 0.05, endSec), text: words.join(' '), lines, ...fit, ...(timed ? { words: group.map((n) => timed[n]!) } : {}) };
  });
}

/** A caption piece as ASS text: the speaker's name small over its lines, each word lit as it is said. No wrapping but its own. */
export function captionText(cap: CaptionChunk, names: { creator: string; cohost: string }, opts: { name?: boolean; size?: number; colour?: string } = {}): string {
  const size = opts.size ?? CAPTION.size;
  const colour = opts.colour ?? WHITE;
  const clean = (word: string) => word.replace(/[{}\\]/g, '');
  // Where each line ends, counted in words.
  const breaks = new Set<number>();
  let count = 0;
  for (const line of cap.lines.slice(0, -1)) {
    count += line.split(/\s+/).filter(Boolean).length;
    breaks.add(count);
  }
  const join = (parts: string[]) => parts.map((part, i) => (i > 0 ? (breaks.has(i) ? '\\N' : ' ') : '') + part).join('');
  const words = cap.words?.length
    ? join(
        cap.words.map((word, i, all) => {
          const next = all[i + 1];
          const until = next?.startSec ?? word.endSec + 0.08;
          const centiseconds = Math.max(1, Math.round((until - word.startSec) * 100));
          return `{\\k${centiseconds}}${clean(word.text)}`;
        }),
      )
    : join(cap.text.split(/\s+/).filter(Boolean).map((word) => (SAYS_YES.test(word) ? `{\\c${COLOUR.yes}}${clean(word)}{\\c${colour}}` : SAYS_NO.test(word) ? `{\\c${COLOUR.no}}${clean(word)}{\\c${colour}}` : clean(word))));
  const who = cap.speaker ?? 'creator';
  const name = who === 'producer' ? 'PRODUCER' : names[who].toUpperCase();
  const head = opts.name === false ? '' : `{\\fs${CAPTION.nameSize}\\c${COLOUR[who]}}${clean(name)}\\N`;
  const fit = cap.fit ? `\\fs${Math.min(size, cap.fit.size)}${cap.fit.scaleX < 100 ? `\\fscx${cap.fit.scaleX}` : ''}` : `\\fs${size}`;
  return `{\\q2}${head}{${fit}\\c${colour}}${words}`;
}

/**
 * Two people talking over each other: each caption gets a row of its own instead of both being drawn on
 * one spot (the evaluation found 11 to 12 such pairs per whole game, unreadable: "Oltwo n."). Row 0 is
 * the usual place; a caption that starts while row 0 is still up goes to row 1, above it. A caption that
 * would overlap the one before by less than `minStack` seconds just ends that one a moment early, so a
 * hand-over between speakers does not flash a second row. A third speaker at once ends the oldest.
 */
export function stackCaptions<T extends { startSec: number; endSec: number }>(captions: T[], minStack = 0.3, single?: (cap: T) => boolean): (T & { row: number })[] {
  const rows: (T & { row: number })[] = [];
  const up: ((T & { row: number }) | undefined)[] = [undefined, undefined];
  for (const cap of [...captions].sort((a, b) => a.startSec - b.startSec)) {
    // (`single`: a caption with no room for a second row, which takes the first one's place instead.)
    const limit = single?.(cap) ? Infinity : minStack;
    for (const held of up) if (held && held.endSec > cap.startSec && held.endSec - cap.startSec < limit) held.endSec = cap.startSec;
    let row = up.findIndex((held) => !held || held.endSec <= cap.startSec);
    if (row < 0) {
      row = up[0]!.startSec <= up[1]!.startSec ? 0 : 1;
      up[row]!.endSec = cap.startSec;
    }
    const placed = { ...cap, row };
    up[row] = placed;
    rows.push(placed);
  }
  return rows.filter((cap) => cap.endSec - cap.startSec >= 0.05);
}

/** Where a caption row is drawn: row 0 stands on `bottomY`, row 1 stands on top of it, both with their middle at `x`. */
export function captionPlace(row: number, bottomY: number, x: number = CAPTION.x): string {
  return `\\an2\\pos(${x},${bottomY - row * CAPTION.rowH})`;
}

/** A tick or a cross, drawn as a shape on a 100-unit square so no machine needs a font with one in it. */
export function stampAss(kind: 'yes' | 'no', x: number, y: number, size: number): string {
  const shape = kind === 'yes' ? 'm 0 58 l 14 44 36 64 86 6 100 20 38 92' : 'm 14 0 l 50 36 86 0 100 14 64 50 100 86 86 100 50 64 14 100 0 86 36 50 0 14';
  const scale = (share: number) => Math.round(size * share);
  return `{\\pos(${x},${y})\\c${COLOUR[kind]}\\fscx${scale(0.4)}\\fscy${scale(0.4)}\\t(0,110,\\fscx${scale(1.18)}\\fscy${scale(1.18)})\\t(110,200,\\fscx${scale(1)}\\fscy${scale(1)})\\p1}${shape}{\\p0}`;
}

/**
 * The board's title, whole, across the panel: one line as large as fits, else two lines at 34, squeezed
 * before it is ever cut short. (The progress tag used to sit in the top-right corner beside it, at 27 px
 * and past the right edge of the safe frame; it is now on the line under the title.)
 */
export function boardTitleFit(title: string) {
  const width = PANEL.w - 40;
  const one = fitText(title, { width, size: 43, minSize: MIN_TEXT_PX });
  if (one.scaleX === 100) return one;
  return fitText(title, { width, size: MIN_TEXT_PX, minSize: MIN_TEXT_PX, maxLines: 2 });
}

/** The line under the board's title: what is being played for, its note, and how far the game has got. */
export function boardCenterFit(board: Pick<GameBoardFrame, 'center' | 'progress'>) {
  const text = [board.center?.label, board.center?.meta, board.progress].map((part) => (part ?? '').replace(/[{}\\]/g, '').trim().toUpperCase()).filter(Boolean).join('  •  ');
  return text ? fitText(text, { width: PANEL.w - 40, size: MIN_TEXT_PX, minSize: MIN_TEXT_PX, maxLines: 2, minScaleX: 70 }) : null;
}

/**
 * Where everything on the board goes, the same for every board of a Short so nothing moves as the game
 * goes on: the title (one line or two), the line under it, the two names with their stats, the rows, and
 * the footer at the bottom.
 */
export function panelLayout(boards: Pick<GameBoardFrame, 'title' | 'center' | 'progress' | 'footer'>[]) {
  const titleH = Math.max(43, ...boards.map((board) => {
    const fit = boardTitleFit(board.title.toUpperCase());
    return fit.lines.length * fit.size;
  }));
  const centerH = Math.max(0, ...boards.map((board) => {
    const fit = boardCenterFit(board);
    return fit ? fit.lines.length * fit.size : 0;
  }));
  const titleY = PANEL.top + 10;
  const centerY = titleY + titleH + 8;
  const namesY = centerY + centerH + (centerH ? 10 : 0);
  const footer = boards.some((board) => !!board.footer);
  const rowsTop = namesY + 38 + MIN_TEXT_PX + 12;
  const footerY = PANEL.bottom - 8;
  const rowsBottom = footer ? footerY - MIN_TEXT_PX - 10 : PANEL.bottom - 8;
  return { titleY, centerY, namesY, rowsTop, rowsBottom, footerY };
}

export function buildAss(edit: EditDecision, shots: Shot[], den = false, opts: { captionBottom?: number } = {}): string {
  const names = edit.names ?? { creator: 'Me', cohost: 'Cohost' };
  const hasBoard = (edit.boards?.length ?? 0) > 0;
  const pop = '\\fscx82\\fscy82\\t(0,80,\\fscx100\\fscy100)';
  const lines: string[] = [];
  const add = (start: number, end: number, style: string, text: string) => lines.push(`Dialogue: 0,${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}`);

  // What is on each card, over the head of whoever has the frame.
  const tags: { startSec: number; endSec: number; text: string; carded: boolean; corner?: Player }[] = [];
  const other = (player: Player): Player => (player === 'creator' ? 'cohost' : 'creator');
  const pictured = (label: NonNullable<EditDecision['labels']>[number], player: Player) => !!(player === 'creator' ? label.creatorPicture : label.cohostPicture);
  for (const shot of shots) {
    for (const label of edit.labels ?? []) {
      const startSec = Math.max(shot.startSec, label.startSec);
      const endSec = Math.min(shot.endSec, label.endSec);
      if (endSec - startSec <= 0.05) continue;
      const text = label[shot.on];
      if (text) tags.push({ startSec, endSec, text, carded: pictured(label, shot.on) });
      // The one in the corner has a card too: its name goes on the small card over them.
      const theirs = label[other(shot.on)];
      if (theirs && pictured(label, other(shot.on))) tags.push({ startSec, endSec, text: theirs, carded: true, corner: shot.on });
    }
  }
  const hookEnds = edit.hook ? (edit.hook.sec ?? 2.5) : 0;
  const popped = (edit.pops ?? [])
    .map((pop) => onOutput(pop.atSec, edit.cuts))
    .filter((at): at is number => at !== null)
    .map((at) => ({ startSec: at, endSec: at + POP_SEC }))
    .sort((a, b) => a.startSec - b.startSec);
  /** What the card says: the thing on it, not whose it is (the card is on their head). */
  const nameOn = (text: string) => text.replace(/[{}\\]/g, '').split(/\r?\n/).filter(Boolean).at(-1) ?? '';
  const bigName = (name: string) => `{\\pos(${W / 2},${CARD.y + CARD.w + CARD.band / 2 - 2})}${fittedAss(fitText(name, { width: CARD.w - 24, size: 52, minSize: MIN_TEXT_PX, maxLines: 2 }))}`;
  for (const tag of captionsOnOutputClock(tags, edit.cuts)) {
    if (!tag.carded) {
      add(tag.startSec, tag.endSec, 'Card', `{\\an8\\pos(${W / 2},${CARD.y})}${tag.text.replace(/[{}\\]/g, '').replace(/\r?\n/g, '\\N')}`);
      continue;
    }
    const start = Math.max(tag.startSec, hookEnds);
    if (tag.endSec <= start) continue;
    const name = nameOn(tag.text).toUpperCase();
    if (!tag.corner) {
      // The big card steps aside while a big picture is up, and its name goes with it.
      let from = start;
      for (const pop of popped.filter((each) => each.endSec > start && each.startSec < tag.endSec)) {
        if (pop.startSec > from) add(from, pop.startSec, 'CardName', bigName(name));
        from = Math.max(from, pop.endSec);
      }
      if (tag.endSec > from) add(from, tag.endSec, 'CardName', bigName(name));
      continue;
    }
    // (The small card's name was 17 to 22 px: the card is bigger now, and its name at least 34.)
    const at = cornerCard(tag.corner, hasBoard);
    add(start, tag.endSec, 'CardName', `{\\pos(${Math.round(at.x + SMALL_CARD.w / 2)},${Math.round(at.y + SMALL_CARD.w + SMALL_CARD.band / 2)})}${fittedAss(fitText(name, { width: SMALL_CARD.w - 12, size: 40, minSize: MIN_TEXT_PX, maxLines: 2, minScaleX: 70 }))}`);
  }

  // The score, chalked on the board in the cohost's den either side of its card, while the cohost has the frame.
  if (den) {
    const chalk: { startSec: number; endSec: number; text: string }[] = [];
    for (const shot of shots.filter((each) => each.on === 'cohost')) {
      for (const label of edit.labels ?? []) {
        const startSec = Math.max(shot.startSec, label.startSec);
        const endSec = Math.min(shot.endSec, label.endSec);
        if (label.score && endSec - startSec > 0.05) chalk.push({ startSec, endSec, text: `${label.score.creator}|${label.score.cohost}` });
      }
    }
    const hookUntil = edit.hook ? (edit.hook.sec ?? 2.5) : 0;
    for (const span of captionsOnOutputClock(chalk, edit.cuts)) {
      const start = Math.max(span.startSec, hookUntil);
      if (span.endSec <= start) continue;
      const [mine, theirs] = span.text.split('|');
      add(start, span.endSec, 'Chalk', `{\\pos(${BOARD.left},${BOARD.y})}{\\fs40}${names.creator.toUpperCase()}\\N{\\fs130}${mine}`);
      add(start, span.endSec, 'Chalk', `{\\pos(${BOARD.right},${BOARD.y})}{\\fs40}${names.cohost.toUpperCase()}\\N{\\fs130}${theirs}`);
    }
  }

  // The words as they are said, a short piece at a time.
  const captionBottom = opts.captionBottom ?? (hasBoard ? CAPTION.bottom.board : CAPTION.bottom.plain);
  const mode = hasBoard ? 'board' : 'plain';
  // (A caption said while a tick or a cross is up keeps to the left of it, the whole caption so its pieces do not jump.)
  const stampedAt = (edit.stamps ?? []).map((stamp) => ({ startSec: stamp.atSec, endSec: stamp.atSec + STAMP_SEC }));
  const shown = edit.captions
    .map(cleanCaption)
    .filter((cap): cap is Caption => cap !== null)
    .flatMap((cap) => {
      const stamped = stampedAt.some((span) => span.endSec > cap.startSec && span.startSec < cap.endSec);
      const lane = stamped ? CAPTION.lane.stamped[mode] : CAPTION.lane[mode];
      return captionChunks(cap, { width: lane.width }).map((chunk) => ({ ...chunk, x: lane.x }));
    });
  // With a board, a second row stands where a big picture pops up: while one is up, a second speaker's
  // words take the first one's place instead.
  const poppedUp = (cap: { startSec: number; endSec: number }) => hasBoard && popped.some((span) => span.endSec > cap.startSec && span.startSec < cap.endSec);
  for (const cap of stackCaptions(captionsOnOutputClock(shown, edit.cuts), undefined, poppedUp)) add(cap.startSec, cap.endSec, 'Cap', `{${captionPlace(cap.row, captionBottom, cap.x)}${pop}}${captionText(cap, names)}`);

  // A fixed, format-aware board: the camera can cut underneath it without making the viewer rebuild state.
  const short = (text: string, limit = 18) => {
    const clean = text.replace(/[{}\\]/g, '').trim();
    return clean.length <= limit ? clean : `${clean.slice(0, limit - 1).trimEnd()}…`;
  };
  const settled = settleBoards(edit.boards ?? []);
  const panel = panelLayout(settled);
  const geometry = boardGeometry(settled);
  for (const player of ['creator', 'cohost'] as Player[]) geometry[player] = { ...geometry[player], rowsTop: panel.rowsTop, rowsBottom: panel.rowsBottom };
  for (const board of captionsOnOutputClock(settled, edit.cuts)) {
    add(board.startSec, board.endSec, 'BoardTitle', `{\\an8\\pos(${PANEL.mid},${panel.titleY})}${fittedAss(boardTitleFit(board.title.toUpperCase()))}`);
    const center = boardCenterFit(board);
    if (center) add(board.startSec, board.endSec, 'BoardCenter', `{\\an8\\pos(${PANEL.mid},${panel.centerY})}${fittedAss(center)}`);
    for (const player of ['creator', 'cohost'] as Player[]) {
      const side = board.sides[player];
      const x = PANEL.side[player === 'cohost' ? 'cohost' : 'creator'];
      const stat = side.stat ? `\\N${fittedAss(fitText(side.stat.toUpperCase(), { width: PANEL.sideW, size: MIN_TEXT_PX, minSize: MIN_TEXT_PX, minScaleX: 70 })).replace('}', `\\c${WHITE}}`)}` : '';
      add(board.startSec, board.endSec, player === 'creator' ? 'BoardCreator' : 'BoardCohost', `{\\an8\\pos(${x},${panel.namesY})}${fittedAss(fitText(side.name.toUpperCase(), { width: PANEL.sideW, size: 38, minSize: MIN_TEXT_PX }))}${stat}`);
      if (board.sealed === player) {
        // A padlock beside "RANK SEALED", drawn as a shape on a 100-unit square so no machine needs a
        // font with one in it: the body, and the shackle over it.
        add(board.startSec, board.endSec, 'Stamp', `{\\an7\\pos(${x - 180},${panel.namesY + 40})\\c${COLOUR[player]}\\fscx30\\fscy30\\bord2\\shad0\\p1}m 12 44 l 88 44 88 100 12 100 m 26 44 l 26 30 b 26 -8 74 -8 74 30 l 74 44 60 44 60 30 b 60 10 40 10 40 30 l 40 44{\\p0}`);
      }
      // (With the builds painted, the picture is the lineup: no row of names under it.)
      if (edit.builds?.length) continue;
      side.slots.slice(0, 10).forEach((slot, i) => {
        const row = boardRow(player, i, geometry[player]);
        // Each name has the rest of its row: smaller, then on two lines when the row is tall enough for them,
        // then squeezed, and cut short only as a last resort.
        const label = slot.label === 'OPEN' ? 'OPEN' : slot.label.toUpperCase();
        const oneLine = fitText(label, { width: row.labelW, size: row.size, minSize: row.minSize, maxLines: 1, minScaleX: 70 });
        const twoSize = Math.min(row.size, Math.floor((row.rowH - 2) / 2));
        const fit = oneLine.scaleX < 100 && twoSize >= row.minSize ? fitText(label, { width: row.labelW, size: twoSize, minSize: row.minSize, maxLines: 2, minScaleX: 70 }) : oneLine;
        if (slot.meta) add(board.startSec, board.endSec, 'BoardSlot', `{\\an4\\pos(${row.metaX},${row.middleY})\\fs${ROW_TEXT.meta}\\c${COLOUR[player]}}${short(slotMeta(slot.meta), 9)}`);
        add(board.startSec, board.endSec, slot.label === 'OPEN' ? 'BoardOpen' : 'BoardSlot', `{\\an4\\pos(${row.labelX},${row.middleY})\\c${WHITE}}${fittedAss(fit)}`);
      });
    }
    if (board.footer) add(board.startSec, board.endSec, 'BoardFooter', `{\\an2\\pos(${PANEL.mid},${panel.footerY})}${fittedAss(fitText(board.footer.toUpperCase(), { width: PANEL.w - 40, size: MIN_TEXT_PX, minSize: MIN_TEXT_PX, minScaleX: 70 }))}`);
  }

  for (const stamp of edit.stamps ?? []) {
    const at = onOutput(stamp.atSec, edit.cuts);
    if (at === null) continue;
    add(at, at + STAMP_SEC, 'Stamp', stampAss(stamp.kind, STAMP.x, hasBoard ? STAMP.y.board : STAMP.y.plain, STAMP.size));
  }

  if (edit.hook) {
    const until = edit.hook.sec ?? 2.5;
    const title = fitText(edit.hook.text.replace(/[{}\\]/g, '').toUpperCase(), { width: HOOK.width, size: HOOK.size, minSize: HOOK.minSize, maxLines: 2 });
    const sub = edit.hook.sub ? `\\N{\\c${WHITE}}${fittedAss(fitText(edit.hook.sub.replace(/[{}\\]/g, ''), { width: HOOK.width, size: HOOK.subSize, minSize: 40, maxLines: 1 }))}` : '';
    add(0, until, 'Title', `{\\q2\\pos(${W / 2},${HOOK.y})${pop}}${fittedAss(title)}${sub}`);
  }

  const style = 'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding';
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    'WrapStyle: 0',
    '',
    '[V4+ Styles]',
    style,
    'Style: Cap,Arial Black,60,&H00FFFFFF,&H003FD2FF,&H00000000,&H96000000,0,0,0,0,100,100,0,0,1,8,2,5,70,70,60,1',
    // A white box with black words: reads as a card.
    'Style: Card,Arial Black,50,&H00000000,&H000000FF,&H00FFFFFF,&H00FFFFFF,0,0,0,0,100,100,0,0,3,14,0,8,60,60,60,1',
    // The name written on a card: black, no outline, centred on its point.
    'Style: CardName,Arial Black,52,&H00000000,&H000000FF,&H00FFFFFF,&H00FFFFFF,-1,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1',
    `Style: Title,Arial Black,112,&H003FD2FF,&H000000FF,&H00000000,&H96000000,0,0,0,0,100,100,0,0,1,9,3,5,50,50,60,1`,
    // Chalk on the den's board: soft white, a faint smudge instead of a hard outline.
    'Style: Chalk,Comic Sans MS,60,&H20F4F4F4,&H000000FF,&H60303030,&H00000000,-1,0,0,0,100,100,2,0,1,2,0,5,0,0,0,1',
    'Style: BoardTitle,Arial Black,43,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,4,1,8,0,0,0,1',
    'Style: BoardSmall,Arial Black,27,&H00C0C0C0,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,3,0,8,0,0,0,1',
    'Style: BoardCenter,Arial Black,34,&H003FD2FF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,4,1,8,0,0,0,1',
    `Style: BoardCreator,Arial Black,38,&H00${COLOUR.creator.slice(2)},&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,4,1,8,0,0,0,1`,
    `Style: BoardCohost,Arial Black,38,&H00${COLOUR.cohost.slice(2)},&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,4,1,8,0,0,0,1`,
    'Style: BoardSlot,Arial Black,24,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,3,0,8,0,0,0,1',
    'Style: BoardOpen,Arial Black,24,&H00888888,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,8,0,0,0,1',
    'Style: BoardFooter,Arial Black,34,&H003FD2FF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,4,1,5,0,0,0,1',
    `Style: Stamp,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H96000000,0,0,0,0,100,100,0,0,1,10,3,5,0,0,0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...lines,
    '',
  ].join('\n');
}

/** The sound effects, made once with ffmpeg so the repo carries no audio files. */
const SOUNDS: Record<SoundCue['name'], string[]> = {
  ding: ['-f', 'lavfi', '-i', 'sine=f=1568:d=0.5', '-f', 'lavfi', '-i', 'sine=f=2349:d=0.5', '-filter_complex', 'amix=inputs=2:normalize=0,afade=t=out:st=0.02:d=0.46:curve=exp,volume=0.9'],
  buzzer: ['-f', 'lavfi', '-i', 'sine=f=98:d=0.38', '-f', 'lavfi', '-i', 'sine=f=147:d=0.38', '-filter_complex', 'amix=inputs=2:normalize=0,volume=8,asoftclip=type=hard,volume=0.45,afade=t=out:st=0.3:d=0.08'],
  pop: ['-f', 'lavfi', '-i', "aevalsrc='sin(2*PI*t*(900-4000*t))*exp(-30*t)':d=0.12:s=48000", '-af', 'volume=1.2'],
  win: ['-f', 'lavfi', '-i', "aevalsrc='0.5*sin(2*PI*t*(1047*lt(t,0.1)+1319*between(t,0.1,0.2)+1568*between(t,0.2,0.3)+2093*gte(t,0.3)))*exp(-3.5*max(t-0.3,0))':d=1:s=48000"],
  reveal: ['-f', 'lavfi', '-i', "aevalsrc='0.32*sin(2*PI*t*(659*lt(t,0.14)+523*gte(t,0.14)))*exp(-7*max(t-0.12,0))':d=0.5:s=48000"],
  bid: ['-f', 'lavfi', '-i', "aevalsrc='0.35*sin(2*PI*t*880)*exp(-45*t)':d=0.09:s=48000"],
  lock: ['-f', 'lavfi', '-i', "aevalsrc='0.45*(sin(2*PI*t*420)+0.5*sin(2*PI*t*840))*exp(-34*t)':d=0.16:s=48000"],
  sale: ['-f', 'lavfi', '-i', "aevalsrc='0.35*sin(2*PI*t*(1047*lt(t,0.11)+1568*between(t,0.11,0.23)+2093*gte(t,0.23)))*exp(-5*max(t-0.2,0))':d=0.55:s=48000"],
};

export async function soundFiles(dir: string): Promise<Record<SoundCue['name'], string>> {
  await fsp.mkdir(dir, { recursive: true });
  const out = {} as Record<SoundCue['name'], string>;
  for (const name of Object.keys(SOUNDS) as SoundCue['name'][]) {
    out[name] = path.join(dir, `${name}.wav`);
    if (!fs.existsSync(out[name])) await ffmpeg([...SOUNDS[name], '-ar', '48000', '-ac', '2', out[name]]);
  }
  return out;
}

/**
 * Compose one Short in the speaker layout: the frame goes to whoever is talking, the creator's shot
 * punches in where the edit says, the cohost is its avatar, and captions, card tags, ticks, crosses and
 * sound effects are laid over the top. Returns the output file path.
 */
export async function renderSpeakerShort(opts: RenderOptions & { soundDir: string }): Promise<string> {
  const { projectDir, timeline, edit } = opts;
  const track = (id: string) => timeline.tracks.find((t) => t.id === id);
  const cam = track('creator-cam');
  const mic = track('creator-mic');
  const voice = track('cohost-voice');
  if (!cam || !mic || !voice) throw new Error('the speaker layout needs the camera, the mic and the cohost voice');
  if (edit.cuts.length === 0) throw new Error('edit has no cuts');
  if (!opts.avatarDir) throw new Error('the speaker layout needs avatar art');

  const outDir = path.join(projectDir, 'edits', edit.id);
  await fsp.mkdir(outDir, { recursive: true });
  const shots = edit.shots ?? [];
  const den = path.join(path.dirname(opts.avatarDir), path.basename(opts.avatarDir).replace(/-avatar$/, '-den'), 'den.png');
  const hasDen = fs.existsSync(den);
  const hasBoard = (edit.boards?.length ?? 0) > 0;
  const panel = panelLayout(settleBoards(edit.boards ?? []));
  await fsp.writeFile(path.join(outDir, 'speaker.ass'), buildAss(edit, shots, hasDen));
  const motion = await writeAvatarFrames({
    dir: opts.avatarDir,
    voiceFile: path.join(projectDir, voice.file),
    voiceOffsetSec: voice.offsetSec,
    cuts: edit.cuts,
    poses: edit.poses ?? [],
    fps: FPS,
    listFile: path.join(outDir, 'speaker.avatar.txt'),
  });
  if (!motion) throw new Error(`no avatar art in ${opts.avatarDir}`);

  const mode = hasBoard ? 'board' : 'plain';
  // With a board the camera fills the frame down to the board only, so the face is above it.
  const camH = hasBoard ? PANEL.camH : H;
  const inputs = ['-i', path.join(projectDir, cam.file), '-i', path.join(projectDir, mic.file), '-i', path.join(projectDir, voice.file), '-f', 'concat', '-safe', '0', '-i', 'speaker.avatar.txt'];
  let next = 4;
  const graph: string[] = [];
  const joined: string[] = [];
  edit.cuts.forEach((cut, i) => {
    const from = Math.max(0, cut.startSec - cam.offsetSec).toFixed(4);
    const to = Math.max(0, cut.endSec - cam.offsetSec).toFixed(4);
    graph.push(`[0:v]trim=start=${from}:end=${to},setpts=PTS-STARTPTS,fps=${FPS},scale=${W}:${camH}:force_original_aspect_ratio=increase,crop=${W}:${camH},setsar=1[v${i}]`);
    graph.push(audioSegment(1, mic, cut, `m${i}`, false));
    graph.push(audioSegment(2, voice, cut, `h${i}`, true));
    graph.push(`[m${i}][h${i}]amix=inputs=2:duration=first:normalize=0[a${i}]`);
    joined.push(`[v${i}][a${i}]`);
  });
  graph.push(`${joined.join('')}concat=n=${edit.cuts.length}:v=1:a=1[cv][ca]`);

  // The creator's shot, with its punch-ins, and the cohost in the corner.
  const zw = Math.round((W * ZOOM) / 2) * 2;
  const zh = Math.round((camH * ZOOM) / 2) * 2;
  graph.push(`[cv]split=${hasBoard ? 4 : 3}[c1][c2][c3]${hasBoard ? '[c4]' : ''}`);
  graph.push(`[c2]scale=${zw}:${zh},crop=${W}:${camH}:${(zw - W) / 2}:${Math.round((zh - camH) * 0.55)}[cz]`);
  if (hasBoard) {
    // Under the board, the creator's own picture, blurred and dimmed, fills the frame to its foot: it was
    // flat dark from the board's foot down, about half of a small board's frame (5718f1, b7c11c). Made
    // small, blurred, then grown, so it costs little. Nothing in it is meant to be read.
    const sw = Math.round((W / 4 / 2)) * 2;
    const sh = Math.round(H / 4 / 2) * 2;
    graph.push(`[c4]scale=${sw}:${sh}:force_original_aspect_ratio=increase,crop=${sw}:${sh},boxblur=10:2,eq=brightness=-0.16:saturation=0.6,scale=${W}:${H},setsar=1[cbg]`);
    graph.push(`[c1][cz]overlay=enable='${during(captionsOnOutputClock(edit.zooms ?? [], edit.cuts))}'[cfront]`);
    graph.push('[cbg][cfront]overlay=0:0[cr]');
  } else {
    graph.push(`[c1][cz]overlay=enable='${during(captionsOnOutputClock(edit.zooms ?? [], edit.cuts))}'[cr]`);
  }
  graph.push(`[3:v]fps=${FPS},format=rgba,split=2[a1][a2]`);
  // The body: a hop when a burst of speech starts, a punch in when the mood changes, a shake when it turns angry.
  const hops = motion.hops.filter((at, i, all) => i === 0 || at - all[i - 1]! >= HOP.minGap);
  const hop = (px: number) => hops.map((at) => `${px}*between(t,${at.toFixed(3)},${(at + HOP.sec).toFixed(3)})*sin(PI*(t-${at.toFixed(3)})/${HOP.sec})`).join('+') || '0';
  const punch = motion.changes.map((change) => `${PUNCH.grow}*max(0,1-abs(t-${(change.atSec + PUNCH.sec / 2).toFixed(3)})/${PUNCH.sec / 2})`).join('+') || '0';
  const angry = motion.changes.filter((change) => SHAKE.poses.includes(change.pose));
  const shake = (px: number) => angry.map((change) => `${px}*sin(t*95)*between(t,${change.atSec.toFixed(3)},${(change.atSec + SHAKE.sec).toFixed(3)})`).join('+') || '0';
  const big = AVATAR_BIG[mode];
  graph.push(`[a1]scale=w='${big}*(1+${punch})':h=-1:eval=frame[abig]`);
  graph.push(`[a2]scale=${STICKER.size[mode]}:${STICKER.size[mode]}[asmall]`);
  graph.push(`[cr][asmall]overlay=x='${STICKER.x}+${shake(8)}':y='${STICKER.y[mode]}+5*sin(2*PI*t/2.8)-(${hop(12)})':eof_action=repeat[creator]`);

  // With card pictures at the top, the cohost's avatar moves down to make room for them.
  const carded = (edit.labels ?? []).some((label) => label.creatorPicture || label.cohostPicture);
  // (Under the card, which now starts at 260; with a board, high, so its face is above the board.)
  const avatarY = carded ? 620 : hasBoard ? 80 : 230;

  // The cohost's shot: its avatar, big, with the creator in the corner.
  // In its den when there is one: the cohost sits in its chair, in front of its desk.
  if (hasDen) {
    inputs.push('-loop', '1', '-framerate', String(FPS), '-i', den);
    graph.push(`[${next++}:v]scale=${W}:-2,crop=${W}:${H}:0:(ih-${H})/2,setsar=1,format=yuv420p[bg]`);
  } else {
    graph.push(`gradients=s=${W}x${H}:r=${FPS}:c0=0x3b2a6b:c1=0x120c20:x0=${W / 2}:y0=760:x1=${W / 2}:y1=${H}:type=radial:speed=0[bg]`);
  }
  // Grown by a punch, it grows from its middle; a hop lifts it.
  graph.push(`[bg][abig]overlay=x='(W-w)/2+${shake(SHAKE.px)}':y='${avatarY}-(h-${big})/2+8*sin(2*PI*t/2.8)-(${hop(HOP.px)})':eof_action=repeat:shortest=0[co]`);
  const inset = INSET[mode];
  graph.push(`[c3]scale=${inset.w}:${inset.h}:force_original_aspect_ratio=increase,crop=${inset.w}:${inset.h},pad=${inset.w + 12}:${inset.h + 12}:6:6:white[inset]`);
  graph.push(`[co][inset]overlay=x=${inset.x}:y=${inset.y}:eof_action=repeat[cohost]`);

  const cohostShots = captionsOnOutputClock(shots.filter((shot) => shot.on === 'cohost'), edit.cuts);
  graph.push(`[creator][cohost]overlay=enable='${during(cohostShots)}':shortest=1[shots]`);
  // Pictures: what is on each card, under its name, and a big one whenever a thing is named.
  const total = edit.cuts.reduce((sum, cut) => sum + (cut.endSec - cut.startSec), 0);
  const hookUntil = edit.hook ? (edit.hook.sec ?? 2.5) : 0;
  const popSpans = (edit.pops ?? [])
    .map((pop) => onOutput(pop.atSec, edit.cuts))
    .filter((at): at is number => at !== null)
    .map((at) => ({ startSec: at, endSec: at + POP_SEC }));
  let layer = 'shots';
  const overlay = (input: string, place: string, enable?: string) => {
    const out = `p${graph.length}`;
    graph.push(`[${layer}][${input}]overlay=${place}${enable ? `:enable='${enable}'` : ''}:eof_action=pass[${out}]`);
    layer = out;
  };
  if (hasBoard) {
    const spans = captionsOnOutputClock((edit.boards ?? []).map(({ startSec, endSec }) => ({ startSec, endSec })), edit.cuts);
    graph.push(`color=c=0x101018@0.86:s=${PANEL.w}x${PANEL.bottom - PANEL.top}:r=${FPS}:d=${total.toFixed(3)},format=rgba[gamebg]`);
    overlay('gamebg', `x=${PANEL.x}:y=${PANEL.top}`, during(spans));
  }
  const cardSpans = new Map<string, { startSec: number; endSec: number }[]>();
  for (const shot of shots) {
    for (const label of edit.labels ?? []) {
      const picture = shot.on === 'creator' ? label.creatorPicture : label.cohostPicture;
      const startSec = Math.max(shot.startSec, label.startSec);
      const endSec = Math.min(shot.endSec, label.endSec);
      if (picture && endSec - startSec > 0.05) cardSpans.set(picture, [...(cardSpans.get(picture) ?? []), { startSec, endSec }]);
    }
  }
  const inner = CARD.w - CARD.edge * 2;
  for (const [picture, spans] of cardSpans) {
    const file = picturePath(picture);
    if (!file || !fs.existsSync(file)) continue;
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', total.toFixed(3), '-i', file);
    const input = next++;
    // One white card: the picture, and a band under it for the name.
    graph.push(`[${input}:v]format=rgba,scale=${inner}:${inner}:force_original_aspect_ratio=increase,crop=${inner}:${inner},pad=${CARD.w}:${CARD.w + CARD.band}:${CARD.edge}:${CARD.edge}:white[card${input}]`);
    // Not under the opening title, and not while a big picture is up: the card seems to grow into it.
    const shown = captionsOnOutputClock(spans, edit.cuts)
      .map((span) => ({ ...span, startSec: Math.max(span.startSec, hookUntil) }))
      .filter((span) => span.endSec > span.startSec);
    overlay(`card${input}`, `x=${(W - CARD.w) / 2}:y=${CARD.y}`, `(${during(shown)})*not(${during(popSpans)})`);
  }
  // The other player's card, small, over their corner: who is who, at every cut.
  const cornerSpans = new Map<string, { picture: string; shotOf: Player; spans: { startSec: number; endSec: number }[] }>();
  for (const shot of shots) {
    for (const label of edit.labels ?? []) {
      const picture = shot.on === 'creator' ? label.cohostPicture : label.creatorPicture;
      const startSec = Math.max(shot.startSec, label.startSec);
      const endSec = Math.min(shot.endSec, label.endSec);
      if (!picture || endSec - startSec <= 0.05) continue;
      const key = `${shot.on}|${picture}`;
      const found = cornerSpans.get(key) ?? { picture, shotOf: shot.on, spans: [] };
      found.spans.push({ startSec, endSec });
      cornerSpans.set(key, found);
    }
  }
  for (const { picture, shotOf, spans } of cornerSpans.values()) {
    const file = picturePath(picture);
    if (!file || !fs.existsSync(file)) continue;
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', total.toFixed(3), '-i', file);
    const input = next++;
    const small = SMALL_CARD.w - SMALL_CARD.edge * 2;
    graph.push(`[${input}:v]format=rgba,scale=${small}:${small}:force_original_aspect_ratio=increase,crop=${small}:${small},pad=${SMALL_CARD.w}:${SMALL_CARD.w + SMALL_CARD.band}:${SMALL_CARD.edge}:${SMALL_CARD.edge}:white[corner${input}]`);
    const at = cornerCard(shotOf, hasBoard);
    const shown = captionsOnOutputClock(spans, edit.cuts)
      .map((span) => ({ ...span, startSec: Math.max(span.startSec, hookUntil) }))
      .filter((span) => span.endSec > span.startSec);
    overlay(`corner${input}`, `x=${Math.round(at.x)}:y=${Math.round(at.y)}`, during(shown));
  }
  // The board owns item thumbnails by slot. A picture stays in exactly the same place through camera cuts.
  const boardPictures = new Map<string, { picture: string; player: Player; index: number; spans: { startSec: number; endSec: number }[] }>();
  for (const board of edit.boards ?? []) {
    for (const player of ['creator', 'cohost'] as Player[]) {
      board.sides[player].slots.slice(0, 10).forEach((slot, index) => {
        if (!slot.picture) return;
        const key = `${player}|${index}|${slot.picture}`;
        const found = boardPictures.get(key) ?? { picture: slot.picture, player, index, spans: [] };
        found.spans.push({ startSec: board.startSec, endSec: board.endSec });
        boardPictures.set(key, found);
      });
    }
  }
  for (const { picture, player, index, spans } of boardPictures.values()) {
    const file = picturePath(picture);
    if (!file || !fs.existsSync(file) || edit.builds?.length) continue;
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', total.toFixed(3), '-i', file);
    const input = next++;
    const layout = boardRow(player, index, { ...boardGeometry(settleBoards(edit.boards ?? []))[player], rowsTop: panel.rowsTop, rowsBottom: panel.rowsBottom }).picture;
    if (!layout) continue;
    const inner = layout.size - 6;
    graph.push(`[${input}:v]format=rgba,scale=${inner}:${inner}:force_original_aspect_ratio=increase,crop=${inner}:${inner},pad=${layout.size}:${layout.size}:3:3:white[bp${input}]`);
    overlay(`bp${input}`, `x=${layout.x.toFixed(1)}:y=${layout.y}`, during(captionsOnOutputClock(spans, edit.cuts)));
  }
  // A build-off: each player's build on their side of the board, changing as they win things, and coming
  // up big for a moment each time something is added to it.
  for (const build of edit.builds ?? []) {
    const file = path.join(projectDir, build.file);
    const spans = captionsOnOutputClock([{ startSec: build.startSec, endSec: build.endSec }], edit.cuts);
    if (!fs.existsSync(file) || !spans.length) continue;
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', total.toFixed(3), '-i', file);
    const input = next++;
    const inner = BUILD.size - 12;
    graph.push(`[${input}:v]format=rgba,crop=iw*0.86:ih*0.86,scale=${inner}:${inner}:force_original_aspect_ratio=increase,crop=${inner}:${inner},pad=${BUILD.size}:${BUILD.size}:6:6:${build.player === 'creator' ? '0x3FD0FF' : '0xFF8A1F'}[build${input}]`);
    overlay(`build${input}`, `x=${build.player === 'creator' ? BUILD.creatorX : BUILD.cohostX}:y=${panel.rowsTop}`, during(spans));
    const at = build.item ? onOutput(build.startSec + 0.25, edit.cuts) : null;
    if (at === null) continue;
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', String(BUILD.popSec), '-i', file);
    const big = next++;
    const grow = `${BUILD.pop}*min(1\,0.55+0.45*t/${POP_PICTURE.growSec})`;
    graph.push(`[${big}:v]format=rgba,pad=iw+28:ih+28:14:14:${build.player === 'creator' ? '0x3FD0FF' : '0xFF8A1F'},scale=w='${grow}':h=-1:eval=frame,setpts=PTS+${at.toFixed(3)}/TB[buildpop${big}]`);
    overlay(`buildpop${big}`, `x=(W-w)/2:y=${POP_PICTURE.middleY}-h/2`);
  }
  for (const pop of edit.pops ?? []) {
    const at = onOutput(pop.atSec, edit.cuts);
    const file = picturePath(pop.picture);
    if (at === null || !file || !fs.existsSync(file)) continue;
    inputs.push('-loop', '1', '-framerate', String(FPS), '-t', String(POP_SEC), '-i', file);
    const input = next++;
    const grow = `${POP_PICTURE.size}*min(1\,0.55+0.45*t/${POP_PICTURE.growSec})`;
    graph.push(`[${input}:v]format=rgba,pad=iw+24:ih+24:12:12:white,scale=w='${grow}':h=-1:eval=frame,setpts=PTS+${at.toFixed(3)}/TB[pop${input}]`);
    overlay(`pop${input}`, `x=(W-w)/2:y=${POP_PICTURE.middleY}-h/2`);
  }
  graph.push(`[${layer}]subtitles=speaker.ass[v]`);

  // Sound effects, each at its moment in the finished video.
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
  graph.push(shortMix(mixed));

  const outFile = path.join(outDir, 'speaker.mp4');
  // Written under another name and renamed when whole, as the studio render is: a render killed part way
  // must not leave a speaker.mp4 that is taken for the finished Short.
  const partFile = path.join(outDir, 'speaker.part.mp4');
  const mixFile = path.join(outDir, 'speaker.mix.mkv');
  await ffmpeg(
    [
      ...inputs,
      ...(await graphFromFile(graph, path.join(outDir, 'speaker.graph.txt'))),
      '-map', '[v]', '-map', '[aout]',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-r', String(FPS),
      ...MIX_AUDIO,
      // The picture must not outlast the sound: a layer that never ends would otherwise hold the last frame.
      '-t', edit.cuts.reduce((sum, cut) => sum + (cut.endSec - cut.startSec), 0).toFixed(3),
      mixFile,
    ],
    { cwd: outDir },
  );
  // Every Short at the same loudness, the limiter last (render.ts).
  await finishLoudness(mixFile, partFile, { cwd: outDir });
  await fsp.unlink(mixFile).catch(() => undefined);
  await fsp.rename(partFile, outFile);
  return outFile;
}
