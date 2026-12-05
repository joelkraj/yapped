/**
 * Blind ranking: the rules alone.
 *
 * Things are named one at a time from a sealed, shuffled deck. Every seat locks each one into an open
 * rank on its own board before the next is known, and nothing moves once it is in. Nobody wins on
 * points: the boards are shown side by side at the end and the people watching decide.
 *
 * The moves are the studio's (engine/src/game/blind-ranking.ts), for two seats or more:
 * - place: a rank from 1 to the number of slots, open on the seat's board, for the item on the table,
 *   once per item;
 * - undo: a seat's rank for the item on the table comes back off its board (a misheard rank), until
 *   the next item is named;
 * - next: with ranks still owed, each missing seat gets its lowest open rank and nothing new is named;
 *   otherwise the next item is named, or the game ends after the last.
 *
 * Turns are not enforced, as on camera: whose go it is first (`leads`) is advice for the table.
 * Nobody is told an item before it is named, and the views never hold one.
 */
import { dealt, withMust } from '../deal.js';
import { checkCommon, whole, type DeckIssue, type Item } from '../deck.js';
import type { Stamped } from '../events.js';
import type { CreatedBase, Decision, OrderProvenance, Rules } from '../rules.js';
import { acting, refuse, type ParticipantId, type Seat, type SeatId } from '../seats.js';

export interface RankingDeck {
  id: string;
  title: string;
  format: 'blind-ranking';
  /** The deck format it was written for (DECK_SCHEMA); left out, version 1. */
  schema?: number;
  news?: string;
  /** What is being ranked and which way: "fast food chains, best to worst". */
  topic: string;
  /** How many ranks, and so how many items are dealt. Five when left out. */
  slots?: number;
  /** Items that are always dealt, late in the game. */
  must?: string[];
  items: Item[];
}

export interface RankingOptions {
  /**
   * Each seat's rank for the item on the table stays hidden from the others until every seat has
   * placed it: everyone commits blind. Left out (the game as it is played on camera), a rank shows the
   * moment it is placed.
   */
  sealed?: boolean;
}

export type RankingCommand =
  | { type: 'place'; by?: ParticipantId; seat?: SeatId; rank: number }
  | { type: 'undo'; by?: ParticipantId; seat?: SeatId }
  | { type: 'next'; by?: ParticipantId; seat?: SeatId };

export type RankingCreated = CreatedBase & {
  format: 'blind-ranking';
  deck: { id: string; title: string; topic: string; news?: string };
  slots: number;
  /** Every item that will be named, in the order it will be named. */
  items: Item[];
  sealed: boolean;
};

export type RankingEvent =
  | RankingCreated
  | { type: 'revealed'; index: number; item: string }
  /** `auto`: given by `next` to a seat that had not placed it. */
  | { type: 'placed'; seat: SeatId; rank: number; item: string; auto?: true }
  | { type: 'withdrawn'; seat: SeatId; rank: number; item: string }
  | { type: 'finished' };

export type RankingPhase = 'intro' | 'placing' | 'placed' | 'finished';

export interface RankingState {
  seq: number;
  seed: string;
  deck: RankingCreated['deck'];
  slots: number;
  items: Item[];
  order: OrderProvenance;
  seats: Seat[];
  hosts: ParticipantId[];
  sealed: boolean;
  phase: RankingPhase;
  /** Of the item on the table, from 0; -1 before the first. */
  index: number;
  /** Item ids by rank, rank 1 first. */
  boards: Record<SeatId, (string | null)[]>;
  /** Each seat's rank for the item on the table, or null. */
  placed: Record<SeatId, number | null>;
}

export interface RankingPublicView {
  format: 'blind-ranking';
  revision: number;
  title: string;
  topic: string;
  phase: RankingPhase;
  slots: number;
  /** 1-based number of the item on the table; 0 before the first. */
  itemNumber: number;
  itemCount: number;
  current: Item | null;
  seats: Seat[];
  /** Each seat's board, rank 1 first. Null is an open rank, or one still sealed from this viewer. */
  boards: Record<SeatId, (Item | null)[]>;
  /** Each seat's rank for the item on the table: the number once it shows, 'sealed' while it is in and hidden, null until it is in. */
  placed: Record<SeatId, number | 'sealed' | null>;
  /** Whose go it is to commit first on this item, turn about. Advice only. */
  leads: SeatId | null;
  sealed: boolean;
}

export interface RankingSeatView extends RankingPublicView {
  you: SeatId;
  /** The ranks still open on your board. */
  open: number[];
}

export interface RankingPrivilegedView extends Omit<RankingPublicView, 'placed'> {
  placed: Record<SeatId, number | null>;
  /** Every item to be named, in order, and how that order came about. */
  items: Item[];
  order: OrderProvenance;
  hosts: ParticipantId[];
}

export type RankingTypes = {
  deck: RankingDeck;
  options: RankingOptions;
  state: RankingState;
  command: RankingCommand;
  event: RankingEvent;
  public: RankingPublicView;
  seat: RankingSeatView;
  privileged: RankingPrivilegedView;
};

/** As in the studio: five ranks unless the deck says, never fewer than two or more than ten or than there are items. */
const slotsOf = (deck: RankingDeck) => Math.max(2, Math.min(deck.slots ?? 5, deck.items.length, 10));

function checkDeck(deck: unknown): DeckIssue[] {
  const d = (deck && typeof deck === 'object' ? deck : {}) as Partial<RankingDeck>;
  const fine = d.slots === undefined || (whole(d.slots) && d.slots >= 2 && d.slots <= 10);
  const slots = fine ? (d.slots ?? 5) : 5;
  const { issues } = checkCommon(deck, 'blind-ranking', slots, slots);
  if (!fine) issues.push({ severity: 'block', code: 'slots', message: 'slots must be a whole number from 2 to 10.' });
  if (deck && typeof deck === 'object' && (typeof d.topic !== 'string' || !d.topic.trim())) issues.push({ severity: 'block', code: 'topic', message: 'A blind ranking needs a topic ("fast food chains, best to worst").' });
  return issues;
}

const copy = (item: Item): Item => ({ ...item, ...(item.aliases ? { aliases: [...item.aliases] } : {}), ...(item.facts ? { facts: [...item.facts] } : {}) });
const itemOf = (state: RankingState, id: string) => state.items.find((item) => item.id === id)!;
const current = (state: RankingState) => (state.phase === 'placing' || state.phase === 'placed' ? (state.items[state.index] ?? null) : null);
const openRanks = (state: RankingState, seat: SeatId) => state.boards[seat]!.flatMap((slot, i) => (slot ? [] : [i + 1]));
const everyonePlaced = (state: RankingState) => state.seats.every((seat) => state.placed[seat.id] !== null);

function decide(state: RankingState, command: RankingCommand, _context: unknown): Decision<RankingEvent> {
  const who = acting(state.seats, state.hosts, command.by, command.seat);
  if (!who.ok) return who;
  const item = current(state);
  switch (command.type) {
    case 'place': {
      if (who.seat === null) return refuse('no-seat', 'Say whose rank it is.');
      const seat = who.seat;
      if (state.phase !== 'placing' || !item) return refuse('not-placing', 'Nothing is waiting to be ranked right now.');
      const rank = (command as { rank?: unknown }).rank;
      if (typeof rank !== 'number' || !Number.isInteger(rank) || rank < 1 || rank > state.slots) return refuse('bad-rank', `A rank is a whole number from 1 to ${state.slots}.`);
      const already = state.placed[seat];
      if (already !== null && already !== undefined) return refuse('already-placed', `${item.name} is already locked in at ${already}. Nothing moves once it is placed.`);
      const there = state.boards[seat]![rank - 1];
      if (there) return refuse('rank-taken', `Rank ${rank} already has ${itemOf(state, there).name} in it. Open ranks: ${openRanks(state, seat).join(', ')}.`);
      return { ok: true, events: [{ type: 'placed', seat, rank, item: item.id }] };
    }
    case 'undo': {
      if (who.seat === null) return refuse('no-seat', 'Say whose rank to take back.');
      const seat = who.seat;
      if (!item) return refuse('nothing-to-undo', 'There is nothing to take back right now.');
      const rank = state.placed[seat];
      if (rank === null || rank === undefined) return refuse('not-placed', `Nothing to take back: ${item.name} is not on that board yet.`);
      // Blind, once every rank is open a seat has seen the others' before taking its own back. Only the
      // table may still put a misheard one right, and a host who also plays is a seat for their own rank:
      // in the friends app whoever makes the room plays in it, and has seen the others' just the same.
      const own = command.by !== undefined && state.seats.find((entry) => entry.id === seat)?.participant === command.by;
      if (state.sealed && state.phase === 'placed' && (!who.table || own)) return refuse('seal-open', 'Every rank is showing now, so nothing can be taken back.');
      return { ok: true, events: [{ type: 'withdrawn', seat, rank, item: item.id }] };
    }
    case 'next': {
      if (!who.table) return refuse('not-host', 'Only the host moves the game on.');
      if (state.phase === 'finished') return refuse('finished', 'The game is over.');
      if (state.phase === 'placing' && item) {
        // Moving on mid-item settles it first: whoever has not placed it gets their lowest open rank.
        return {
          ok: true,
          events: state.seats
            .filter((seat) => state.placed[seat.id] === null)
            .map((seat) => ({ type: 'placed' as const, seat: seat.id, rank: openRanks(state, seat.id).at(-1)!, item: item.id, auto: true as const })),
        };
      }
      const next = state.items[state.index + 1];
      return { ok: true, events: [next ? { type: 'revealed', index: state.index + 1, item: next.id } : { type: 'finished' }] };
    }
    default:
      return refuse('unknown-command', `${String((command as { type?: unknown }).type)} is not a move in a blind ranking.`);
  }
}

function evolve(state: RankingState | undefined, event: Stamped<RankingEvent>): RankingState {
  if (event.type === 'created') {
    return {
      seq: event.seq,
      seed: event.seed,
      deck: { ...event.deck },
      slots: event.slots,
      items: event.items.map(copy),
      order: { ...event.order, ids: [...event.order.ids] },
      seats: event.seats.map((seat) => ({ ...seat })),
      hosts: [...event.hosts],
      sealed: event.sealed,
      phase: 'intro',
      index: -1,
      boards: Object.fromEntries(event.seats.map((seat) => [seat.id, Array<string | null>(event.slots).fill(null)])),
      placed: Object.fromEntries(event.seats.map((seat) => [seat.id, null])),
    };
  }
  if (!state) throw new Error('A blind ranking log starts with the deal.');
  const next: RankingState = { ...state, seq: event.seq };
  switch (event.type) {
    case 'revealed':
      return { ...next, index: event.index, phase: 'placing', placed: Object.fromEntries(state.seats.map((seat) => [seat.id, null])) };
    case 'placed': {
      const board = [...state.boards[event.seat]!];
      board[event.rank - 1] = event.item;
      const after = { ...next, boards: { ...state.boards, [event.seat]: board }, placed: { ...state.placed, [event.seat]: event.rank } };
      return { ...after, phase: everyonePlaced(after) ? 'placed' : 'placing' };
    }
    case 'withdrawn': {
      const board = [...state.boards[event.seat]!];
      board[event.rank - 1] = null;
      return { ...next, boards: { ...state.boards, [event.seat]: board }, placed: { ...state.placed, [event.seat]: null }, phase: 'placing' };
    }
    case 'finished':
      return { ...next, phase: 'finished' };
  }
}

/** The board as `viewer` may see it: a sealed rank of someone else's for the item on the table is left off until every seat's is in. */
function board(state: RankingState, viewer: SeatId | null): Pick<RankingPublicView, 'boards' | 'placed'> {
  const item = current(state);
  const hidden = (seat: SeatId) => state.sealed && state.phase === 'placing' && seat !== viewer;
  const boards: RankingPublicView['boards'] = {};
  const placed: RankingPublicView['placed'] = {};
  for (const { id: seat } of state.seats) {
    boards[seat] = state.boards[seat]!.map((id) => (id === null || (hidden(seat) && item && id === item.id) ? null : copy(itemOf(state, id))));
    const rank = state.placed[seat] ?? null;
    placed[seat] = rank === null ? null : hidden(seat) ? 'sealed' : rank;
  }
  return { boards, placed };
}

function publicPart(state: RankingState): Omit<RankingPublicView, 'boards' | 'placed'> {
  const item = current(state);
  return {
    format: 'blind-ranking',
    revision: state.seq,
    title: state.deck.title,
    topic: state.deck.topic,
    phase: state.phase,
    slots: state.slots,
    itemNumber: Math.min(state.index + 1, state.items.length),
    itemCount: state.items.length,
    current: item ? copy(item) : null,
    seats: state.seats.map((seat) => ({ ...seat })),
    // They take it in turns to commit first, starting with the first seat.
    leads: item ? state.seats[state.index % state.seats.length]!.id : null,
    sealed: state.sealed,
  };
}

export const blindRanking: Rules<RankingTypes> = {
  format: 'blind-ranking',
  players: { min: 2, max: 8 },
  checkDeck,
  create(setup, rng) {
    const deck = setup.deck;
    const slots = slotsOf(deck);
    // The new thing a game of this week is about comes late, when the good ranks are gone. A replayed
    // order is played as it was, must-haves or not.
    const items = withMust(dealt(deck.items, setup.order?.ids, rng), slots, setup.order ? [] : (deck.must ?? []), true, rng);
    return {
      type: 'created',
      format: 'blind-ranking',
      seed: setup.seed,
      seats: setup.seats.map((seat) => ({ ...seat })),
      hosts: [...(setup.hosts ?? [])],
      order: { source: setup.order?.source ?? 'seeded', ids: items.map((item) => item.id), seed: setup.seed, ...(setup.order?.committedAt ? { committedAt: setup.order.committedAt } : {}) },
      deck: { id: deck.id, title: deck.title, topic: deck.topic, ...(deck.news ? { news: deck.news } : {}) },
      slots,
      items: items.map(copy),
      sealed: setup.options?.sealed === true,
    };
  },
  decide,
  evolve,
  publicView: (state) => ({ ...publicPart(state), ...board(state, null) }),
  seatView(state, seat) {
    if (!state.seats.some((entry) => entry.id === seat)) throw new Error(`There is no seat ${seat} in this game.`);
    return { ...publicPart(state), ...board(state, seat), you: seat, open: openRanks(state, seat) };
  },
  privilegedView(state) {
    const all = { ...publicPart(state), ...board(state, null) };
    return {
      ...all,
      boards: Object.fromEntries(state.seats.map(({ id }) => [id, state.boards[id]!.map((item) => (item === null ? null : copy(itemOf(state, item))))])),
      placed: { ...state.placed },
      items: state.items.map(copy),
      order: { ...state.order, ids: [...state.order.ids] },
      hosts: [...state.hosts],
    };
  },
};
