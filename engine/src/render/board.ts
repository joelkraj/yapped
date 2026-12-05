import type { EditDecision, Player } from '@yapped/shared';
import { textWidth } from './render.js';

type Board = NonNullable<EditDecision['boards']>[number];

/**
 * The speaker layout's board as a list: each side's slots one under the other, the rank or tag in the
 * player's colour and the name after it, big enough to read on a phone.
 *
 * It was a row of columns, five or ten across each half of the frame, with each name fitted to its own
 * column: 14 to 24 px names (11 to 16 for a top ten) in a 1080 by 1920 frame (2026-12-05: `13dad1`,
 * `424877`, `5718f1`, `b7c11c`, `ecd0db`). Each name now has its half of the frame, or half of that for a
 * board of six to ten (two columns of five), and is at least 34 px in either (a two-column top ten was
 * allowed 30 at first; 5718f1's names measured 18 px tall at 36, against 21 for a five-a-side 42). A name too
 * wide for its column is squeezed sideways to 70%, then shortened.
 */
export const ROWS = { top: 1113, bottom: 1487, bottomWithFooter: 1441, sideX: { creator: 40, cohost: 470 }, sideW: 410, gap: 18, most: 72 };
// (Moved into the phone's safe part of the frame, 2026-12-05: the right-hand side ended at 1040 and the rows
// at 1700, under a Shorts player's own buttons and title. Each side is now 410 wide, the cohost's ending at
// 880, and the rows end by 1487; the speaker layout passes its own top and bottom in the geometry.)
/** Name sizes: one column, then two. Largest first, smallest allowed second. The rank or tag is 34 too. */
export const ROW_TEXT = { one: { size: 42, min: 34 }, two: { size: 38, min: 34 }, meta: 34 };
/** The least row height that takes a 34 px name (an ASS font size is its line height, so 34 px rows already do not touch): six to ten slots this tall or taller stay in one column. */
export const ROW_ONE_COLUMN = 36;

/** A slot's rank or tag as drawn: "#3" is written "3", in the player's colour, so the name keeps the room. */
export function slotMeta(meta: string): string {
  return meta.trim().replace(/^#(?=\d)/, '').toUpperCase();
}

export interface BoardGeometry {
  count: number;
  pictures: boolean;
  footer: boolean;
  /** Room for the rank or tag in front of each name, in pixels. */
  gutter: number;
  /** Where the rows start and end down the frame, if not `ROWS.top` and `ROWS.bottom`. */
  rowsTop?: number;
  rowsBottom?: number;
}

/** What every board of a Short shares, per player, so nothing on the board moves as the game goes on. */
export function boardGeometry(boards: Board[]): Record<Player, BoardGeometry> {
  const footer = boards.some((board) => !!board.footer);
  const of = (player: Player): BoardGeometry => {
    const slots = boards.flatMap((board) => board.sides[player].slots.slice(0, 10));
    const count = Math.max(1, ...boards.map((board) => Math.min(10, board.sides[player].slots.length)));
    const size = count > 5 ? Math.min(ROW_TEXT.meta, ROW_TEXT.two.size) : ROW_TEXT.meta;
    const widest = Math.max(0, ...slots.map((slot) => (slot.meta ? textWidth(slotMeta(slot.meta), size) : 0)));
    return { count, pictures: slots.some((slot) => !!slot.picture), footer, gutter: widest ? Math.min(150, Math.ceil(widest) + 12) : 0 };
  };
  return { creator: of('creator'), cohost: of('cohost'), producer: of('creator') } as Record<Player, BoardGeometry>;
}

export interface BoardRow {
  /** The middle of the row, down the frame. */
  middleY: number;
  rowH: number;
  /** Where the rank or tag starts, and where the name starts and how wide it may be. */
  metaX: number;
  labelX: number;
  labelW: number;
  /** The item's picture at the start of the row, if the board has pictures. */
  picture: { x: number; y: number; size: number } | null;
  /** Name size, largest and smallest. */
  size: number;
  minSize: number;
}

/**
 * Where one slot sits: down one column when every row has room for a 34 px name (ROW_ONE_COLUMN), else, in a
 * board of six to ten, the sixth on starts a second column. (A two-column top ten left each name about
 * 120 px, so "PHILADELPHIA" was cut to "PHILADELPH…"; one column gives it the side's whole width.)
 */
export function boardRow(player: Player, index: number, geometry: BoardGeometry): BoardRow {
  const total = Math.max(1, Math.min(10, geometry.count));
  const top = geometry.rowsTop ?? ROWS.top;
  const bottom = geometry.rowsBottom ?? (geometry.footer ? ROWS.bottomWithFooter : ROWS.bottom);
  const columns = total > 5 && (bottom - top) / total < ROW_ONE_COLUMN ? 2 : 1;
  const rows = Math.ceil(total / columns);
  const column = Math.min(columns - 1, Math.floor(index / rows));
  const row = index % rows;
  const rowH = Math.min(ROWS.most, (bottom - top) / rows);
  const colW = (ROWS.sideW - (columns - 1) * ROWS.gap) / columns;
  const x = ROWS.sideX[player === 'cohost' ? 'cohost' : 'creator'] + column * (colW + ROWS.gap);
  const middleY = Math.round(top + row * rowH + rowH / 2);
  const size = geometry.pictures ? Math.round(Math.min(rowH - 6, 64)) : 0;
  const metaX = x + (size ? size + 10 : 0);
  const labelX = metaX + geometry.gutter;
  const text = columns > 1 || total > 5 ? ROW_TEXT.two : ROW_TEXT.one;
  const nameSize = Math.max(text.min, Math.min(text.size, Math.floor(rowH - 2)));
  return {
    middleY,
    rowH,
    metaX,
    labelX,
    labelW: Math.max(60, x + colW - labelX - (columns > 1 ? 14 : 0)),
    picture: size ? { x, y: Math.round(middleY - size / 2), size } : null,
    size: nameSize,
    minSize: text.min,
  };
}

/**
 * A guess written the way the game's own amounts are. The guess-the-number record keeps what was heard as
 * bare digits ("120000"), and the board showed Joel's salary guess as "120000" next to a secret of
 * "$2 MILLION" (b7c11c). When the secrets are money, a bare number is money too: "$120,000", "$2.5 MILLION".
 */
export function formatGuess(text: string, money: boolean): string {
  const bare = text.trim().replace(/,/g, '');
  if (!money || !/^\d+(?:\.\d+)?$/.test(bare)) return text;
  const n = Number(bare);
  if (n >= 1_000_000) return `$${Number((n / 1_000_000).toFixed(2))} million`;
  return `$${n.toLocaleString('en-US')}`;
}

/**
 * The boards as they should be drawn:
 * - A ranking whose every slot is filled on both sides is over, whether or not the game recorded its end:
 *   13dad1's header still read "MARK ROBER  LOCK IT IN" over two 5 / 5 LOCKED lists, because its last record
 *   is the last rank placed, not "finished". It shows the final rankings instead.
 * - A guess in a game played for money is written as money (`formatGuess`).
 */
export function settleBoards(boards: Board[]): Board[] {
  return boards.map((board) => {
    const sides = board.sides;
    if (board.mode === 'ranking' && !board.final && board.center?.meta === 'LOCK IT IN') {
      const full = (player: Player) => sides[player].slots.length > 0 && sides[player].slots.every((slot) => slot.label !== 'OPEN');
      if (full('creator') && full('cohost')) {
        const { center: _center, sealed: _sealed, ...rest } = board;
        return { ...rest, final: true, footer: board.footer ?? 'FINAL RANKINGS | WHICH LIST WINS?' };
      }
    }
    if (board.mode === 'duel') {
      const secrets = (['creator', 'cohost'] as Player[]).map((player) => sides[player].slots.find((slot) => slot.meta === 'SECRET')?.label ?? '');
      const money = secrets.some((secret) => secret.trim().startsWith('$'));
      if (!money) return board;
      const side = (player: Player) => ({ ...sides[player], slots: sides[player].slots.map((slot) => (slot.meta === 'SECRET' ? slot : { ...slot, label: formatGuess(slot.label, true) })) });
      return { ...board, sides: { ...sides, creator: side('creator'), cohost: side('cohost') } };
    }
    return board;
  });
}
