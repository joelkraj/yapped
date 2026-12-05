import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Deck, GameItem } from '@yapped/shared';
import { ffmpeg } from '../ffmpeg.js';
import { iconFor } from './icons.js';

/**
 * A fallback name card: when an item has no real picture, a clean square card with its name in big
 * letters, a simple icon chosen by rules (assets/icons.ts) and the deck's colours. Made on this computer
 * with ffmpeg and libass (the same text renderer the edits use for captions), so it costs nothing, needs
 * no network and takes about a tenth of a second. It is the same 512-pixel square as a real picture, so
 * every board, card and pop that shows a picture shows it the same way.
 */

export const CARD_SIZE = 512;
/** Bumped when the look changes, so cards made by an older look are made again. */
export const CARD_LOOK = 2;

export interface CardColours {
  /** The card. */
  background: string;
  /** The icon and the ring. */
  ink: string;
  /** The name. */
  text: string;
}

/** Each format's colours, after the studio's own: dark, so a card sits well beside a photo on the board. */
const BY_FORMAT: Record<Deck['format'], CardColours> = {
  'blind-auction': { background: '#1b2a41', ink: '#ffc145', text: '#ffffff' },
  'blind-ranking': { background: '#2a1b3d', ink: '#ff8a1f', text: '#ffffff' },
  'who-am-i': { background: '#0f3d3e', ink: '#7cf0c5', text: '#ffffff' },
  'scale-battle': { background: '#3d1520', ink: '#ff9fb2', text: '#ffffff' },
  'guess-number': { background: '#14161c', ink: '#9b5de5', text: '#ffffff' },
  'top-ten': { background: '#14161c', ink: '#9b5de5', text: '#ffffff' },
};

const HEX = /^#[0-9a-f]{6}$/i;

/** A deck may name its own colours (`"cardColours": {"background": "#…", "ink": "#…"}`); otherwise its format's. */
export function deckColours(deck: Deck): CardColours {
  const own = (deck as { cardColours?: Partial<CardColours> }).cardColours ?? {};
  const base = BY_FORMAT[deck.format];
  const pick = (key: keyof CardColours) => (typeof own[key] === 'string' && HEX.test(own[key]!) ? own[key]! : base[key]);
  return { background: pick('background'), ink: pick('ink'), text: pick('text') };
}

/** `#rrggbb` as libass writes a colour: `&HBBGGRR&`. */
const assColour = (hex: string) => `&H${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`.toUpperCase();
/** Text that libass would read as an override or a line break, made harmless. */
const assText = (text: string) => text.replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim();

/** Arial Black's capitals, as libass sizes them, run about this wide as a share of the font size (measured: 0.53; kept wider for W and M). */
const CAP_WIDTH = 0.62;
const TEXT_WIDTH = CARD_SIZE - 2 * 44;

/** The name in lines, and the largest size at which it fits in three lines with no word broken. */
export function fitName(name: string): { lines: string[]; size: number } {
  const said = assText(name).toUpperCase();
  for (const size of [72, 64, 56, 50, 44, 38, 32, 28]) {
    const perLine = Math.floor(TEXT_WIDTH / (size * CAP_WIDTH));
    const lines: string[] = [];
    let fits = true;
    for (const word of said.split(' ')) {
      if (word.length > perLine) {
        fits = false;
        break;
      }
      const last = lines.at(-1);
      if (last !== undefined && `${last} ${word}`.length <= perLine) lines[lines.length - 1] = `${last} ${word}`;
      else lines.push(word);
    }
    if (fits && lines.length <= 3) return { lines, size };
  }
  // Very long: the smallest size, cut short with an ellipsis rather than spilling off the card.
  const perLine = Math.floor(TEXT_WIDTH / (28 * CAP_WIDTH));
  const flat = said.length > perLine * 3 ? `${said.slice(0, perLine * 3 - 1)}…` : said;
  const lines: string[] = [];
  for (let at = 0; at < flat.length; at += perLine) lines.push(flat.slice(at, at + perLine));
  return { lines, size: 28 };
}

export interface CardSpec {
  name: string;
  icon: string;
  colours: CardColours;
}

export const cardSpec = (item: GameItem, deck: Deck): CardSpec => ({ name: item.name, icon: iconFor(item, deck), colours: deckColours(deck) });

/** The card as a libass script over a plain background the size of the card. */
export function cardAss(spec: CardSpec): string {
  const { lines, size } = fitName(spec.name);
  const s = CARD_SIZE;
  const ring = 18;
  const r = 28;
  // The icon over the name, the two together centred on the card.
  const iconSize = [200, 200, 170, 140][lines.length] ?? 140;
  const iconHeight = iconSize * 0.9;
  const gap = 34;
  const nameHeight = lines.length * size * 1.12;
  const top = (s - (iconHeight + gap + nameHeight)) / 2;
  const iconCentre = top + iconHeight / 2;
  const nameCentre = top + iconHeight + gap + nameHeight / 2;
  const box = (x0: number, y0: number, x1: number, y1: number) =>
    `m ${x0 + r} ${y0} l ${x1 - r} ${y0} b ${x1} ${y0} ${x1} ${y0} ${x1} ${y0 + r} l ${x1} ${y1 - r} b ${x1} ${y1} ${x1} ${y1} ${x1 - r} ${y1} l ${x0 + r} ${y1} b ${x0} ${y1} ${x0} ${y1} ${x0} ${y1 - r} l ${x0} ${y0 + r} b ${x0} ${y0} ${x0} ${y0} ${x0 + r} ${y0}`;
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${s}`,
    `PlayResY: ${s}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Shape,Arial,10,&H00FFFFFF,&H00FFFFFF,&H00FFFFFF,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1',
    'Style: Icon,Segoe UI Emoji,200,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1',
    'Style: Name,Arial Black,60,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    // A thin ring inside the edge, in the ink colour, so the card reads as a card and not a gap.
    `Dialogue: 0,0:00:00.00,0:00:01.00,Shape,,0,0,0,,{\\pos(0,0)\\1a&HFF&\\3c${assColour(spec.colours.ink)}\\3a&H60&\\bord4\\p1}${box(ring, ring, s - ring, s - ring)}{\\p0}`,
    `Dialogue: 1,0:00:00.00,0:00:01.00,Icon,,0,0,0,,{\\pos(${s / 2},${Math.round(iconCentre)})\\fs${iconSize}\\1c${assColour(spec.colours.ink)}}${assText(spec.icon)}`,
    `Dialogue: 1,0:00:00.00,0:00:01.00,Name,,0,0,0,,{\\pos(${s / 2},${Math.round(nameCentre)})\\fs${size}\\1c${assColour(spec.colours.text)}\\q2}${lines.join('\\N')}`,
    '',
  ].join('\n');
}

export type RunFfmpeg = (args: string[], opts: { cwd: string }) => Promise<unknown>;

let made = 0;

/** Draw the card and write it as a JPEG at `out`. */
export async function renderCard(spec: CardSpec, out: string, run: RunFfmpeg = ffmpeg): Promise<void> {
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), `yapped-namecard-${process.pid}-${++made}-`));
  try {
    await fsp.writeFile(path.join(work, 'card.ass'), cardAss(spec), 'utf8');
    const bg = spec.colours.background.replace('#', '0x');
    await run(['-f', 'lavfi', '-i', `color=c=${bg}:s=${CARD_SIZE}x${CARD_SIZE}`, '-vf', 'subtitles=card.ass', '-frames:v', '1', '-update', '1', '-q:v', '2', 'card.jpg'], { cwd: work });
    await fsp.mkdir(path.dirname(out), { recursive: true });
    await fsp.copyFile(path.join(work, 'card.jpg'), out);
  } finally {
    await fsp.rm(work, { recursive: true, force: true });
  }
}
