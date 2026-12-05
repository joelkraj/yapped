/**
 * The auction: the rules alone, for two seats or more.
 *
 * Every seat starts with the same money. Items are put up one at a time from a sealed, shuffled deal,
 * and nobody is told one before it is put up. With 'open' bidding (the game as it is played on camera)
 * every bid is seen and must beat the last; a lot sells when everyone else lets it go, when nobody left
 * in it could pay more, or when its bid has stood for the close window. With 'sealed' bidding each seat
 * puts in one hidden bid a lot; the bids are opened together once every seat that can bid has, or when
 * the window runs out, and the highest (the first of equal ones) buys it.
 *
 * A bid is a participant and an amount: the rules do not know whether it was said, tapped or chosen by
 * a model. The close never waits on anything but the clock, and a hold for a bid that is still being
 * checked is bounded: the game never stalls.
 *
 * As in the studio: a 'draft' makes the slots a hard limit; a seat out of money in a draft, with room
 * left, gets what the one seat that can still pay decides to dump on it; and once fewer than two seats
 * can bid, or the items run out, what is left is handed out, one thing a move, fewest items first. A secret goal is kept
 * from everyone at the table until the end.
 */
import { dealt, withMust } from '../deal.js';
import { checkCommon, whole, type DeckIssue, type Item } from '../deck.js';
import type { Stamped } from '../events.js';
import { wouldLeave, type Context, type CreatedBase, type Decision, type OrderProvenance, type Rules } from '../rules.js';
import { acting, refuse, type ParticipantId, type Seat, type SeatId } from '../seats.js';

export interface AuctionDeck {
  id: string;
  title: string;
  format: 'blind-auction';
  /** The deck format it was written for (DECK_SCHEMA); left out, version 1. */
  schema?: number;
  news?: string;
  /** What a lineup is for: "the strongest Marvel team". */
  goal: string;
  /** What is being built ("doomsday bunker"). */
  noun?: string;
  /** Each seat's money. */
  budget: number;
  /** About how many items make a lineup: a guide, or in a draft a hard limit. */
  slots: number;
  /** How many items are dealt into one game. All of them when left out. */
  itemsPerGame?: number;
  must?: string[];
  style?: 'lineup' | 'draft';
  /** The goal is kept from the seats until the end. */
  secret?: boolean;
  items: Item[];
}

/** When a lot closes, in ms. */
export interface CloseTimes {
  /** An open bid that nobody beats wins this long after it was made. */
  afterMs: number;
  /** An open lot nobody bids on is set aside this long after it is put up. */
  noBidsAfterMs: number;
  /** A sealed lot closes this long after it is put up, with whatever bids are in. */
  sealedMs: number;
  /** The most a close may be held past its time for a bid that is still being checked. */
  maxGraceMs: number;
}

export const CLOSE_TIMES: CloseTimes = { afterMs: 5000, noBidsAfterMs: 14_000, sealedMs: 20_000, maxGraceMs: 6000 };

export interface AuctionOptions {
  bidding?: 'open' | 'sealed';
  close?: Partial<CloseTimes>;
}

export type AuctionCommand =
  | { type: 'bid'; by?: ParticipantId; seat?: SeatId; amount: number }
  /** Let this lot go. With open bidding, a seat that has let a lot go is out of it. */
  | { type: 'pass'; by?: ParticipantId; seat?: SeatId }
  /**
   * Take back a bid: with open bidding the last one (a seat only its own; the table, or a host naming
   * the seat, whoever's it is), with sealed bidding a seat's bid or pass.
   */
  | { type: 'undo'; by?: ParticipantId; seat?: SeatId }
  /** Close the lot, if its time is up. Anyone may ask; the clock decides. */
  | { type: 'close'; by?: ParticipantId; seat?: SeatId }
  /** The table: something said may still be a bid (it is being written down, or checked). Hold the close this much longer, within the grace. */
  | { type: 'hold'; by?: ParticipantId; seat?: SeatId; ms: number }
  /** The one seat that can still pay, in a draft, keeps the item... */
  | { type: 'keep'; by?: ParticipantId; seat?: SeatId }
  /** ...or dumps it on a seat with room. */
  | { type: 'give'; by?: ParticipantId; seat?: SeatId; to?: SeatId }
  /** The table moves on: puts up the next item, or closes the lot now, or keeps the item for the one deciding. */
  | { type: 'next'; by?: ParticipantId; seat?: SeatId };

/** A sealed bid as it is opened: null for a seat that let the lot go or put nothing in. */
export interface OpenedBid {
  seat: SeatId;
  amount: number | null;
}

export type AwardHow = 'bid' | 'kept' | 'given' | 'handed';

export type AuctionCreated = CreatedBase & {
  format: 'blind-auction';
  deck: { id: string; title: string; goal: string; noun?: string; news?: string; budget: number; slots: number; style: 'lineup' | 'draft'; secret: boolean };
  /** Every item that can come up, in the order it would. */
  items: Item[];
  bidding: 'open' | 'sealed';
  close: CloseTimes;
};

export type AuctionEvent =
  | AuctionCreated
  | { type: 'revealed'; index: number; item: string; closesAt: number }
  | { type: 'offered'; index: number; item: string; chooser: SeatId }
  | { type: 'bid'; seat: SeatId; amount: number; closesAt: number }
  | { type: 'sealed-bid'; seat: SeatId; amount: number }
  | { type: 'passed'; seat: SeatId }
  | { type: 'withdrawn'; seat: SeatId; amount: number | null; closesAt?: number }
  | { type: 'held'; until: number }
  | { type: 'awarded'; seat: SeatId; item: string; price: number; how: AwardHow; bids?: OpenedBid[] }
  | { type: 'unsold'; item: string; bids?: OpenedBid[] }
  | { type: 'finished'; goal: string };

export type AuctionPhase = 'intro' | 'bidding' | 'choosing' | 'sold' | 'finished';

export interface Lot {
  openedAt: number;
  /** When it closes by its own clock... */
  dueAt: number;
  /** ...and when it closes, holds included. */
  closesAt: number;
  /** Open: the standing bids, each beating the last. Sealed: one per seat that has bid. */
  bids: { seat: SeatId; amount: number; at: number }[];
  passed: SeatId[];
}

export interface AuctionState {
  seq: number;
  seed: string;
  deck: AuctionCreated['deck'];
  items: Item[];
  order: OrderProvenance;
  seats: Seat[];
  hosts: ParticipantId[];
  bidding: 'open' | 'sealed';
  close: CloseTimes;
  phase: AuctionPhase;
  /** Of the item last put up, from 0; -1 before the first. */
  index: number;
  current: string | null;
  lot: Lot | null;
  chooser: SeatId | null;
  players: Record<SeatId, { budget: number; lineup: { item: string; price: number; how: AwardHow }[] }>;
  unsold: string[];
  lastResult: { item: string; seat: SeatId | null; price: number; how: AwardHow | 'unsold'; bids?: OpenedBid[] } | null;
  goalShown: boolean;
}

export interface AuctionPublicView {
  format: 'blind-auction';
  revision: number;
  title: string;
  /** Empty while it is a secret. */
  goal: string;
  secret: boolean;
  style: 'lineup' | 'draft';
  bidding: 'open' | 'sealed';
  phase: AuctionPhase;
  /** 1-based number of the item put up last; 0 before the first. */
  lotNumber: number;
  itemCount: number;
  slots: number;
  current: Item | null;
  /** Open bidding only. */
  highBid: { seat: SeatId; amount: number } | null;
  /** Open bidding: who has let this lot go. */
  passed: SeatId[];
  /** Sealed bidding: who has put in a bid or a pass on this lot (never which, or how much). */
  committed: SeatId[];
  /** The lot is about to go to `seat` at `until` unless someone bids; `held` while the close waits on a bid being checked. */
  closing: { seat: SeatId; until: number; held: boolean } | null;
  /** When the lot on the block closes by the clock, epoch ms. */
  closesAt: number | null;
  chooser: SeatId | null;
  unsold: Item[];
  players: Record<SeatId, { budget: number; lineup: { item: Item; price: number }[] }>;
  lastResult: { item: Item; seat: SeatId | null; price: number; how: AwardHow | 'unsold'; bids?: OpenedBid[] } | null;
  seats: Seat[];
}

export interface AuctionSeatView extends AuctionPublicView {
  you: SeatId;
  /** Whether a bid of yours could count now. */
  canBid: boolean;
  /** The least and most you could bid now. */
  minBid: number;
  maxBid: number;
  /** Sealed bidding: what you have put in on this lot. */
  yourBid: number | 'pass' | null;
}

export interface AuctionPrivilegedView extends AuctionPublicView {
  goal: string;
  items: Item[];
  order: OrderProvenance;
  /** Every bid on the lot, sealed ones included. */
  bids: { seat: SeatId; amount: number; at: number }[];
  hosts: ParticipantId[];
  closeTimes: CloseTimes;
}

export type AuctionTypes = {
  deck: AuctionDeck;
  options: AuctionOptions;
  state: AuctionState;
  command: AuctionCommand;
  event: AuctionEvent;
  public: AuctionPublicView;
  seat: AuctionSeatView;
  privileged: AuctionPrivilegedView;
};

function checkDeck(deck: unknown): DeckIssue[] {
  const d = (deck && typeof deck === 'object' ? deck : {}) as Partial<AuctionDeck>;
  const items = Array.isArray(d.items) ? d.items.length : 0;
  const slots = whole(d.slots) && d.slots > 0 ? d.slots : 1;
  const perGame = d.itemsPerGame === undefined ? items : whole(d.itemsPerGame) && d.itemsPerGame > 0 ? Math.min(d.itemsPerGame, items) : items;
  const { issues } = checkCommon(deck, 'blind-auction', slots, perGame);
  if (!deck || typeof deck !== 'object') return issues;
  const block = (code: string, message: string) => issues.push({ severity: 'block', code, message });
  if (typeof d.goal !== 'string' || !d.goal.trim()) block('goal', 'An auction deck needs a goal.');
  if (!whole(d.budget) || d.budget <= 0 || !whole(d.slots) || d.slots <= 0) block('money', 'budget and slots must be whole numbers above zero.');
  if (d.style !== undefined && d.style !== 'lineup' && d.style !== 'draft') block('style', 'style is "lineup" or "draft".');
  if (d.secret !== undefined && typeof d.secret !== 'boolean') block('secret', 'secret is true or false.');
  if (d.itemsPerGame !== undefined && !(whole(d.itemsPerGame) && d.itemsPerGame > 0)) block('items-per-game', 'itemsPerGame must be a whole number above zero.');
  else if (d.itemsPerGame !== undefined && d.itemsPerGame > items) issues.push({ severity: 'warn', code: 'items-per-game', message: `itemsPerGame is ${d.itemsPerGame}, and the deck only has ${items}.` });
  return issues;
}

const copy = (item: Item): Item => ({ ...item, ...(item.aliases ? { aliases: [...item.aliases] } : {}), ...(item.facts ? { facts: [...item.facts] } : {}) });
const itemOf = (state: AuctionState, id: string) => state.items.find((item) => item.id === id)!;
const full = (state: AuctionState, seat: SeatId) => state.deck.style === 'draft' && state.players[seat]!.lineup.length >= state.deck.slots;
const canBid = (state: AuctionState, seat: SeatId) => state.players[seat]!.budget >= 1 && !full(state, seat);
const high = (state: AuctionState) => (state.bidding === 'open' ? (state.lot?.bids.at(-1) ?? null) : null);
/** The least a bid may be. With the goal a secret an opening bid can be nothing: the item is theirs for free unless someone bids. */
const least = (state: AuctionState) => {
  const standing = high(state);
  if (standing) return standing.amount + 1;
  return state.deck.secret ? 0 : 1;
};
const committed = (state: AuctionState, seat: SeatId) => !!state.lot && (state.lot.passed.includes(seat) || state.lot.bids.some((bid) => bid.seat === seat));
/** Open bidding: a seat that could still take the lot off the high bidder. */
const stillIn = (state: AuctionState, seat: SeatId) => {
  const standing = high(state);
  return !!state.lot && standing?.seat !== seat && canBid(state, seat) && !state.lot.passed.includes(seat) && (!standing || state.players[seat]!.budget > standing.amount);
};

/** The lot closes now: to the best bid, or set aside. */
function closeLot(state: AuctionState): AuctionEvent[] {
  const item = state.current!;
  const lot = state.lot!;
  if (state.bidding === 'open') {
    const standing = high(state);
    return [standing ? { type: 'awarded', seat: standing.seat, item, price: standing.amount, how: 'bid' } : { type: 'unsold', item }];
  }
  // Sealed: the highest bid buys it, and of equal bids the first one in.
  const best = lot.bids.reduce<Lot['bids'][number] | null>((top, bid) => (!top || bid.amount > top.amount ? bid : top), null);
  const bids: OpenedBid[] = state.seats.map(({ id }) => ({ seat: id, amount: lot.bids.find((bid) => bid.seat === id)?.amount ?? null }));
  return [best ? { type: 'awarded', seat: best.seat, item, price: best.amount, how: 'bid', bids } : { type: 'unsold', item, bids }];
}

/** After a bid or a pass: whether the lot is settled without waiting for the clock. */
function settledNow(state: AuctionState): boolean {
  const others = state.seats.filter(({ id }) => canBid(state, id));
  if (state.bidding === 'sealed') return others.every(({ id }) => committed(state, id));
  // Open: nobody is left who could take it off the high bidder, or (with no bid at all) everyone who could bid has let it go.
  return high(state) ? !state.seats.some(({ id }) => stillIn(state, id)) : others.every(({ id }) => state.lot!.passed.includes(id));
}

/** The next thing that happens after a lot is settled: the next item up, a choice, the next leftover handed out, or the end. */
function advance(state: AuctionState, context: Context): AuctionEvent[] {
  // Once the leftovers are being handed out, nobody can bid again: what is left only goes on being handed out.
  if (state.lastResult?.how !== 'handed') {
    const index = state.index + 1;
    const item = state.items[index];
    const can = state.seats.filter(({ id }) => canBid(state, id));
    // In a draft, a seat that is out of money with room left is at the mercy of the one that can still pay.
    if (state.deck.style === 'draft' && item && can.length === 1 && state.seats.some(({ id }) => id !== can[0]!.id && !full(state, id) && state.players[id]!.budget < 1)) {
      return [{ type: 'offered', index, item: item.id, chooser: can[0]!.id }];
    }
    if (item && can.length >= 2) return [{ type: 'revealed', index, item: item.id, closesAt: context.now + (state.bidding === 'sealed' ? state.close.sealedMs : state.close.noBidsAfterMs) }];
  }
  const handed = handOne(state, context);
  return handed ? [handed] : [{ type: 'finished', goal: state.deck.goal }];
}

/**
 * The next leftover handed out: what was set aside first, then what was never put up, to whoever has
 * fewest, then whoever has more money, then by lot. One a move, so each has its own moment on the board
 * (and in the edit) as the studio's reader names them one by one. In a draft nobody goes past their
 * slots: what fits nowhere stays on the table, unseen.
 */
function handOne(state: AuctionState, context: Context): AuctionEvent | null {
  const owned = new Set(state.seats.flatMap(({ id }) => state.players[id]!.lineup.map((slot) => slot.item)));
  const item = [...state.unsold, ...state.items.slice(state.index + 1).map((entry) => entry.id)].find((id) => !owned.has(id));
  if (!item) return null;
  const room = state.seats.filter(({ id }) => state.deck.style !== 'draft' || state.players[id]!.lineup.length < state.deck.slots);
  if (!room.length) return null;
  const count = (id: SeatId) => state.players[id]!.lineup.length;
  const fewest = Math.min(...room.map(({ id }) => count(id)));
  const poorest = room.filter(({ id }) => count(id) === fewest);
  const most = Math.max(...poorest.map(({ id }) => state.players[id]!.budget));
  const tied = poorest.filter(({ id }) => state.players[id]!.budget === most);
  const to = tied.length === 1 ? tied[0]! : tied[context.rng('hand-out').int(tied.length)]!;
  return { type: 'awarded', seat: to.id, item, price: 0, how: 'handed' };
}

function decide(state: AuctionState, command: AuctionCommand, context: Context): Decision<AuctionEvent> {
  const who = acting(state.seats, state.hosts, command.by, command.seat);
  if (!who.ok) return who;
  const { now } = context;
  const lot = state.lot;
  const settle = (events: AuctionEvent[]): Decision<AuctionEvent> => {
    const after = wouldLeave(evolve, state, events, now);
    return { ok: true, events: after.phase === 'bidding' && settledNow(after) ? [...events, ...closeLot(after)] : events };
  };
  switch (command.type) {
    case 'bid': {
      if (who.seat === null) return refuse('no-seat', 'Say whose bid it is.');
      const seat = who.seat;
      if (state.phase !== 'bidding' || !lot) return refuse('not-bidding', 'Bidding is not open right now.');
      const amount = (command as { amount?: unknown }).amount;
      const floor = state.bidding === 'sealed' ? (state.deck.secret ? 0 : 1) : high(state) ? 1 : least(state);
      if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < floor) return refuse('bad-amount', floor === 0 ? 'A bid must be a whole number of dollars.' : `A bid must be a whole number of dollars, at least $${floor}.`);
      if (full(state, seat)) return refuse('board-full', `No bid possible: all ${state.deck.slots} slots are full.`);
      const budget = state.players[seat]!.budget;
      if (budget < 1) return refuse('no-money', 'No bid possible: there is no money left.');
      if (state.bidding === 'sealed') {
        if (committed(state, seat)) return refuse('already-bid', 'Your bid on this one is in. Take it back to change it.');
        if (amount > budget) return refuse('over-budget', `That is more than the $${budget} left.`);
        return settle([{ type: 'sealed-bid', seat, amount }]);
      }
      if (lot.passed.includes(seat)) return refuse('passed', 'You let this one go.');
      const standing = high(state);
      if (standing?.seat === seat) return refuse('already-high', `You already hold the high bid at $${standing.amount}.`);
      if (standing && amount <= standing.amount) return refuse('too-low', `The bid must beat the high bid of $${standing.amount}.`);
      if (amount > budget) return refuse('over-budget', `That is more than the $${budget} left.`);
      return settle([{ type: 'bid', seat, amount, closesAt: now + state.close.afterMs }]);
    }
    case 'pass': {
      if (who.seat === null) return refuse('no-seat', 'Say who is letting it go.');
      const seat = who.seat;
      if (state.phase !== 'bidding' || !lot) return refuse('not-bidding', 'Bidding is not open right now.');
      if (state.bidding === 'sealed') {
        if (committed(state, seat)) return refuse('already-bid', 'Your bid on this one is in. Take it back to change it.');
        return settle([{ type: 'passed', seat }]);
      }
      if (high(state)?.seat === seat) return refuse('holds-high', 'You hold the high bid, so there is nothing to give up.');
      if (lot.passed.includes(seat)) return refuse('passed', 'You already let this one go.');
      return settle([{ type: 'passed', seat }]);
    }
    case 'undo': {
      if (state.phase !== 'bidding' || !lot) return refuse('not-bidding', 'Bidding is not open right now.');
      if (state.bidding === 'sealed') {
        if (who.seat === null) return refuse('no-seat', 'Say whose bid to take back.');
        const seat = who.seat;
        if (!committed(state, seat)) return refuse('nothing-to-undo', 'There is no bid of yours to take back.');
        return { ok: true, events: [{ type: 'withdrawn', seat, amount: lot.bids.find((bid) => bid.seat === seat)?.amount ?? null }] };
      }
      const last = lot.bids.at(-1);
      if (!last) return refuse('nothing-to-undo', 'There is no bid to take back.');
      if (who.seat !== null && last.seat !== who.seat) return refuse('not-your-bid', 'Only the last bid can be taken back, and it is not yours.');
      // The bid before it stands again, with a fresh window: it was the high bid a moment ago, and nobody has had the chance to answer it as such.
      const closesAt = lot.bids.length > 1 ? now + state.close.afterMs : Math.max(lot.openedAt + state.close.noBidsAfterMs, now + state.close.afterMs);
      return { ok: true, events: [{ type: 'withdrawn', seat: last.seat, amount: last.amount, closesAt }] };
    }
    case 'close': {
      if (state.phase !== 'bidding' || !lot) return refuse('not-bidding', 'Bidding is not open right now.');
      if (now < lot.closesAt) return refuse('too-early', `Bidding is open for ${Math.ceil((lot.closesAt - now) / 1000)} s more.`);
      return { ok: true, events: closeLot(state) };
    }
    case 'hold': {
      if (!who.table) return refuse('not-host', 'Only the table holds the close.');
      if (state.phase !== 'bidding' || !lot) return refuse('not-bidding', 'Bidding is not open right now.');
      const ms = (command as { ms?: unknown }).ms;
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return refuse('bad-hold', 'A hold is a number of ms above zero.');
      const until = Math.min(Math.max(lot.closesAt, now + ms), lot.dueAt + state.close.maxGraceMs);
      if (until <= lot.closesAt) return refuse('grace-spent', 'The close has been held as long as it may be.');
      return { ok: true, events: [{ type: 'held', until }] };
    }
    case 'keep':
    case 'give': {
      if (state.phase !== 'choosing' || !state.current || !state.chooser) return refuse('not-choosing', 'Nothing is waiting to be kept or given right now.');
      if ((who.seat ?? (who.table ? state.chooser : null)) !== state.chooser) return refuse('not-chooser', 'It is not yours to decide.');
      const chooser = state.chooser;
      if (command.type === 'keep') return { ok: true, events: [{ type: 'awarded', seat: chooser, item: state.current, price: 0, how: 'kept' }] };
      const room = state.seats.filter(({ id }) => id !== chooser && !full(state, id));
      const to = (command as { to?: unknown }).to ?? (room.length === 1 ? room[0]!.id : undefined);
      if (to === undefined) return refuse('no-target', 'Say who gets it.');
      if (!room.some(({ id }) => id === to)) return refuse('bad-target', 'They cannot take it.');
      return { ok: true, events: [{ type: 'awarded', seat: to as SeatId, item: state.current, price: 0, how: 'given' }] };
    }
    case 'next': {
      if (!who.table) return refuse('not-host', 'Only the host moves the game on.');
      if (state.phase === 'finished') return refuse('finished', 'The game is over.');
      // Moving on mid-item settles it first: the high bidder gets it, or it is set aside. Nothing is ever skipped.
      if (state.phase === 'bidding') return { ok: true, events: closeLot(state) };
      if (state.phase === 'choosing') return { ok: true, events: [{ type: 'awarded', seat: state.chooser!, item: state.current!, price: 0, how: 'kept' }] };
      return { ok: true, events: advance(state, context) };
    }
    default:
      return refuse('unknown-command', `${String((command as { type?: unknown }).type)} is not a move in an auction.`);
  }
}

function evolve(state: AuctionState | undefined, event: Stamped<AuctionEvent>): AuctionState {
  if (event.type === 'created') {
    return {
      seq: event.seq,
      seed: event.seed,
      deck: { ...event.deck },
      items: event.items.map(copy),
      order: { ...event.order, ids: [...event.order.ids] },
      seats: event.seats.map((seat) => ({ ...seat })),
      hosts: [...event.hosts],
      bidding: event.bidding,
      close: { ...event.close },
      phase: 'intro',
      index: -1,
      current: null,
      lot: null,
      chooser: null,
      players: Object.fromEntries(event.seats.map((seat) => [seat.id, { budget: event.deck.budget, lineup: [] }])),
      unsold: [],
      lastResult: null,
      goalShown: !event.deck.secret,
    };
  }
  if (!state) throw new Error('An auction log starts with the deal.');
  const next: AuctionState = { ...state, seq: event.seq };
  const lot = state.lot;
  switch (event.type) {
    case 'revealed':
      return { ...next, phase: 'bidding', index: event.index, current: event.item, chooser: null, lot: { openedAt: event.at, dueAt: event.closesAt, closesAt: event.closesAt, bids: [], passed: [] } };
    case 'offered':
      return { ...next, phase: 'choosing', index: event.index, current: event.item, chooser: event.chooser, lot: null };
    case 'bid':
      return { ...next, lot: { ...lot!, bids: [...lot!.bids, { seat: event.seat, amount: event.amount, at: event.at }], dueAt: event.closesAt, closesAt: event.closesAt } };
    case 'sealed-bid':
      return { ...next, lot: { ...lot!, bids: [...lot!.bids, { seat: event.seat, amount: event.amount, at: event.at }] } };
    case 'passed':
      return { ...next, lot: { ...lot!, passed: [...lot!.passed, event.seat] } };
    case 'withdrawn':
      if (state.bidding === 'sealed') return { ...next, lot: { ...lot!, bids: lot!.bids.filter((bid) => bid.seat !== event.seat), passed: lot!.passed.filter((seat) => seat !== event.seat) } };
      return { ...next, lot: { ...lot!, bids: lot!.bids.slice(0, -1), dueAt: event.closesAt ?? lot!.dueAt, closesAt: event.closesAt ?? lot!.closesAt } };
    case 'held':
      return { ...next, lot: { ...lot!, closesAt: event.until } };
    case 'awarded': {
      const player = state.players[event.seat]!;
      const players = { ...state.players, [event.seat]: { budget: player.budget - event.price, lineup: [...player.lineup, { item: event.item, price: event.price, how: event.how }] } };
      const lastResult = { item: event.item, seat: event.seat, price: event.price, how: event.how, ...(event.bids ? { bids: event.bids.map((bid) => ({ ...bid })) } : {}) };
      const unsold = state.unsold.filter((item) => item !== event.item);
      // A leftover handed out is on the block while it is named, like any other thing that goes to someone.
      if (event.how === 'handed') return { ...next, players, unsold, lastResult, phase: 'sold', current: event.item, lot: null, chooser: null };
      return { ...next, players, unsold, lastResult, phase: 'sold', lot: null, chooser: null };
    }
    case 'unsold':
      return { ...next, phase: 'sold', lot: null, unsold: [...state.unsold, event.item], lastResult: { item: event.item, seat: null, price: 0, how: 'unsold', ...(event.bids ? { bids: event.bids.map((bid) => ({ ...bid })) } : {}) } };
    case 'finished':
      return { ...next, phase: 'finished', current: null, lot: null, chooser: null, goalShown: true };
  }
}

function publicView(state: AuctionState): AuctionPublicView {
  const lot = state.lot;
  const standing = high(state);
  const result = state.lastResult;
  return {
    format: 'blind-auction',
    revision: state.seq,
    title: state.deck.title,
    goal: state.goalShown ? state.deck.goal : '',
    secret: state.deck.secret,
    style: state.deck.style,
    bidding: state.bidding,
    phase: state.phase,
    lotNumber: Math.min(state.index + 1, state.items.length),
    itemCount: state.items.length,
    slots: state.deck.slots,
    current: state.current ? copy(itemOf(state, state.current)) : null,
    highBid: standing ? { seat: standing.seat, amount: standing.amount } : null,
    passed: lot && state.bidding === 'open' ? [...lot.passed] : [],
    // (Sealed, a pass and a bid look the same from outside: which it was is part of the secret.)
    committed: lot && state.bidding === 'sealed' ? state.seats.filter(({ id }) => committed(state, id)).map(({ id }) => id) : [],
    closing: lot && standing ? { seat: standing.seat, until: lot.closesAt, held: lot.closesAt > lot.dueAt } : null,
    closesAt: lot ? lot.closesAt : null,
    chooser: state.chooser,
    unsold: state.unsold.map((id) => copy(itemOf(state, id))),
    players: Object.fromEntries(state.seats.map(({ id }) => [id, { budget: state.players[id]!.budget, lineup: state.players[id]!.lineup.map((entry) => ({ item: copy(itemOf(state, entry.item)), price: entry.price })) }])),
    lastResult: result ? { item: copy(itemOf(state, result.item)), seat: result.seat, price: result.price, how: result.how, ...(result.bids ? { bids: result.bids.map((bid) => ({ ...bid })) } : {}) } : null,
    seats: state.seats.map((seat) => ({ ...seat })),
  };
}

export const auction: Rules<AuctionTypes> = {
  format: 'blind-auction',
  players: { min: 2, max: 8 },
  checkDeck,
  create(setup, rng) {
    const deck = setup.deck;
    const items = withMust(dealt(deck.items, setup.order?.ids, rng), deck.itemsPerGame ?? deck.items.length, setup.order ? [] : (deck.must ?? []), false, rng);
    const asked = setup.options?.close ?? {};
    const time = (key: keyof CloseTimes) => {
      const value = asked[key];
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : CLOSE_TIMES[key];
    };
    return {
      type: 'created',
      format: 'blind-auction',
      seed: setup.seed,
      seats: setup.seats.map((seat) => ({ ...seat })),
      hosts: [...(setup.hosts ?? [])],
      order: { source: setup.order?.source ?? 'seeded', ids: items.map((item) => item.id), seed: setup.seed, ...(setup.order?.committedAt ? { committedAt: setup.order.committedAt } : {}) },
      deck: {
        id: deck.id,
        title: deck.title,
        goal: deck.goal,
        ...(deck.noun ? { noun: deck.noun } : {}),
        ...(deck.news ? { news: deck.news } : {}),
        budget: deck.budget,
        slots: deck.slots,
        style: deck.style ?? 'lineup',
        secret: deck.secret === true,
      },
      items: items.map(copy),
      bidding: setup.options?.bidding === 'sealed' ? 'sealed' : 'open',
      close: { afterMs: time('afterMs'), noBidsAfterMs: time('noBidsAfterMs'), sealedMs: time('sealedMs'), maxGraceMs: time('maxGraceMs') },
    };
  },
  decide,
  evolve,
  publicView,
  seatView(state, seat) {
    if (!state.seats.some((entry) => entry.id === seat)) throw new Error(`There is no seat ${seat} in this game.`);
    const view = publicView(state);
    const lot = state.lot;
    const budget = state.players[seat]!.budget;
    const own = lot?.bids.find((bid) => bid.seat === seat);
    const open = state.phase === 'bidding' && !!lot && canBid(state, seat) && (state.bidding === 'sealed' ? !committed(state, seat) : !lot.passed.includes(seat) && high(state)?.seat !== seat);
    const minBid = state.bidding === 'sealed' ? (state.deck.secret ? 0 : 1) : least(state);
    return {
      ...view,
      you: seat,
      canBid: open && budget >= minBid,
      minBid,
      maxBid: budget,
      yourBid: state.bidding !== 'sealed' || !lot ? null : own ? own.amount : lot.passed.includes(seat) ? 'pass' : null,
    };
  },
  privilegedView(state) {
    return {
      ...publicView(state),
      goal: state.deck.goal,
      items: state.items.map(copy),
      order: { ...state.order, ids: [...state.order.ids] },
      bids: state.lot ? state.lot.bids.map((bid) => ({ ...bid })) : [],
      hosts: [...state.hosts],
      closeTimes: { ...state.close },
    };
  },
};
