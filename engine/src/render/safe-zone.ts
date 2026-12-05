import { textWidth } from './render.js';

/**
 * Where a 1080 by 1920 Short can put words a viewer must read.
 *
 * Shorts, Reels and TikTok draw their own things over the video: tabs and a search button along the top,
 * the like, comment and share buttons down the right, and the channel, the title and the sound along the
 * bottom. The guides disagree by a few dozen pixels and change with each app (searched 2026-12-05: about
 * 108 to 120 px at the top, 96 to 120 px on the right and 300 to 320 px at the bottom for TikTok and Shorts,
 * more for Reels, whose own bottom panel is the tallest), so the studio keeps clear of the largest of them:
 * the top 250 px, the bottom 420 px and the right 170 px. Captions, titles, scores and board text stay in
 * what is left; pictures may run under the edges.
 */
export const SAFE = { left: 0, top: 250, right: 1080 - 170, bottom: 1920 - 420 } as const;

/** The smallest text a viewer must read, in pixels of the 1080 by 1920 frame (a phone shows it at about a third). */
export const MIN_TEXT_PX = 34;

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** One line of an ASS script as it is drawn: when, its style, the box it covers, and its smallest text. */
export interface TextBlock extends Box {
  startSec: number;
  endSec: number;
  style: string;
  /** The plain text, \N kept, override tags taken out. */
  text: string;
  /** The smallest height any of its words is drawn at (font size times its vertical scale), or Infinity for a drawing with no words. */
  minSize: number;
  /** The most any of its words is squeezed sideways, as a percentage (100: not at all). */
  minScaleX: number;
  drawing: boolean;
}

interface Style {
  font: string;
  size: number;
  scaleX: number;
  scaleY: number;
  outline: number;
  alignment: number;
}

/** How wide a font is against Arial Black (whose widths `textWidth` knows), at one size. Impact is narrower. */
const FONT_WIDTH: Record<string, number> = { 'Arial Black': 1, Impact: 0.9, Arial: 0.95, 'Comic Sans MS': 1 };

const seconds = (time: string) => {
  const [h, m, s] = time.split(':');
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
};

/**
 * Every Dialogue line of an ASS script as the box it is drawn in. An estimate from the font's widths, not
 * a render: libass sizes a font so a line is its size tall, and an override's last value wins (a pop that
 * grows to 100% is measured at 100%).
 */
export function assBlocks(ass: string, frame = { width: 1080, height: 1920 }): TextBlock[] {
  const styles = new Map<string, Style>();
  const out: TextBlock[] = [];
  for (const line of ass.split('\n')) {
    if (line.startsWith('Style:')) {
      const f = line.slice(6).split(',').map((part) => part.trim());
      styles.set(f[0]!, { font: f[1]!, size: Number(f[2]), scaleX: Number(f[11]), scaleY: Number(f[12]), outline: Number(f[16]), alignment: Number(f[18]) });
      continue;
    }
    if (!line.startsWith('Dialogue:')) continue;
    const parts = line.slice(9).split(',');
    const style = styles.get(parts[3]!.trim());
    if (!style) continue;
    const text = parts.slice(9).join(',');
    let size = style.size;
    let scaleX = style.scaleX;
    let scaleY = style.scaleY;
    let outline = style.outline;
    let alignment = style.alignment;
    let pos: [number, number] | null = null;
    let drawing = 0;
    let minSize = Infinity;
    let minScaleX = 100;
    const lines: { width: number; height: number }[] = [{ width: 0, height: 0 }];
    const shape = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    let plain = '';
    // Text and override blocks, in order.
    for (const piece of text.split(/(\{[^}]*\})/)) {
      if (!piece) continue;
      if (piece.startsWith('{')) {
        const tags = piece.slice(1, -1).replace(/\\t\(([^)]*)\)/g, (_, inner: string) => inner.replace(/^[\d.,\s-]*(?=\\)/, ''));
        for (const [, name, value] of tags.matchAll(/\\(fscx|fscy|fs|an|pos|bord|p)(\([^)]*\)|[-\d.]+)/g)) {
          if (name === 'fs') size = Number(value);
          else if (name === 'fscx') scaleX = Number(value);
          else if (name === 'fscy') scaleY = Number(value);
          else if (name === 'an') alignment = Number(value);
          else if (name === 'bord') outline = Number(value);
          else if (name === 'p') drawing = Number(value);
          else if (name === 'pos') {
            const [x, y] = value!.slice(1, -1).split(',').map(Number);
            pos = [x!, y!];
          }
        }
        continue;
      }
      if (drawing > 0) {
        const numbers = piece.match(/-?[\d.]+/g)?.map(Number) ?? [];
        for (let i = 0; i + 1 < numbers.length; i += 2) {
          shape.x0 = Math.min(shape.x0, (numbers[i]! * scaleX) / 100);
          shape.x1 = Math.max(shape.x1, (numbers[i]! * scaleX) / 100);
          shape.y0 = Math.min(shape.y0, (numbers[i + 1]! * scaleY) / 100);
          shape.y1 = Math.max(shape.y1, (numbers[i + 1]! * scaleY) / 100);
        }
        continue;
      }
      const rows = piece.split('\\N');
      rows.forEach((row, i) => {
        if (i > 0) lines.push({ width: 0, height: 0 });
        const words = row.replace(/\\h/g, ' ').replace(/\\n/g, ' ');
        const current = lines.at(-1)!;
        current.width += textWidth(words, size) * (scaleX / 100) * (FONT_WIDTH[style.font] ?? 1);
        current.height = Math.max(current.height, (size * scaleY) / 100);
        if (words.trim()) {
          minSize = Math.min(minSize, (size * scaleY) / 100);
          minScaleX = Math.min(minScaleX, scaleX);
        }
        plain += (i > 0 ? '\\N' : '') + words;
      });
    }
    const isDrawing = shape.x0 !== Infinity && !plain.trim();
    const width = isDrawing ? shape.x1 - shape.x0 : Math.max(...lines.map((each) => each.width));
    const height = isDrawing ? shape.y1 - shape.y0 : lines.reduce((sum, each) => sum + (each.height || (size * scaleY) / 100), 0);
    const [ax, ay] = pos ?? [frame.width / 2, frame.height / 2];
    const h = alignment % 3 === 1 ? 'left' : alignment % 3 === 2 ? 'center' : 'right';
    const v = alignment >= 7 ? 'top' : alignment >= 4 ? 'middle' : 'bottom';
    const x0 = h === 'left' ? ax : h === 'center' ? ax - width / 2 : ax - width;
    const y0 = v === 'top' ? ay : v === 'middle' ? ay - height / 2 : ay - height;
    out.push({
      startSec: seconds(parts[1]!.trim()),
      endSec: seconds(parts[2]!.trim()),
      style: parts[3]!.trim(),
      text: plain,
      minSize: isDrawing ? Infinity : minSize,
      minScaleX: isDrawing ? 100 : minScaleX,
      drawing: isDrawing,
      x0: x0 - outline,
      y0: y0 - outline,
      x1: x0 + width + outline,
      y1: y0 + height + outline,
    });
  }
  return out;
}

/** Whether a box is inside the safe part of the frame (`slack` pixels allowed for the estimate). */
export function insideSafe(box: Box, slack = 0): boolean {
  return box.x0 >= SAFE.left - slack && box.x1 <= SAFE.right + slack && box.y0 >= SAFE.top - slack && box.y1 <= SAFE.bottom + slack;
}

/** Whether two boxes share any of the frame. */
export function boxesMeet(a: Box, b: Box): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

/** Whether two stretches of time share any of it (more than a frame). */
export function timesMeet(a: { startSec: number; endSec: number }, b: { startSec: number; endSec: number }): boolean {
  return Math.min(a.endSec, b.endSec) - Math.max(a.startSec, b.startSec) > 0.034;
}
