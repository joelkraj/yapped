/**
 * A game's record in a session's log and recording, and reading it back.
 *
 * Every recording holds the game's snapshots, `{ type: 'game', ...Game.logEntry() }`, written each time
 * the board is published. The renderers read those (render/autoedit.ts, moments.ts, whole-game.ts) and
 * their shape does not change. A game whose rules run in the portable core (@yapped/game-core) also keeps
 * the rules' own events beside them, one entry each: `{ type: 'game-event', format, event }`. Each event
 * carries the version of the event format (`v`) and its place in the game's log (`seq`), and the game
 * can be replayed from them alone, by the core and outside the studio.
 *
 * So a game's record comes in two versions, and a reader says which one it read:
 * - 1: the game-event entries. A version this code does not know is refused, never guessed at.
 * - 0: the snapshots alone: every recording made before 2026-12-04, and every format not yet on the
 *   core. A blind ranking's are read back into the same events by playing their moves through the rules.
 *
 * The events hold the whole deal, unrevealed items included: they are the privileged record, for the
 * editor and a replay. Nothing in them is for the cohost, the program or a viewer.
 */
import type { AuctionDeck, GameItem, RankingDeck } from '@yapped/shared';
import {
  auction,
  blindRanking,
  checkEvent,
  EventLogError,
  replay,
  resumeGame,
  startGame,
  type AuctionCommand,
  type AuctionEvent,
  type AuctionState,
  type AuctionTypes,
  type RankingCreated,
  type RankingEvent,
  type RankingState,
  type Seat,
  type Session,
  type Stamped,
} from '@yapped/game-core';

export const GAME_EVENT = 'game-event';

/**
 * A move a reader of an old record put in although the record never showed it, so that the rules see
 * the bidding the board showed (see readAuctionRecord). It is a guess about what someone said or meant,
 * not something seen, and is kept beside the event it made so that no reader (an edit, a replay) takes
 * it for a seat's own move:
 * - 'missed-bid': a bid of the other seat's, a dollar under the number the high bidder said over its own;
 * - 'gave-up': a pass by the seat that lost the lot, where the studio sold before the rules' clock would.
 */
export interface Inferred {
  kind: 'missed-bid' | 'gave-up';
  why: string;
}

export type GameEventEntry = {
  type: typeof GAME_EVENT;
  format: string;
  event: Stamped<{ type: string }>;
  /** Set only on an event a reader inferred from an old record, never on a live game's. */
  inferred?: Inferred;
};

export const gameEventEntry = (format: string, event: Stamped<{ type: string }>, inferred?: Inferred): GameEventEntry => ({
  type: GAME_EVENT,
  format,
  event,
  ...(inferred ? { inferred: { kind: inferred.kind, why: inferred.why } } : {}),
});

/** A record's events as game-event entries, each inferred one marked as such. */
export const gameEventEntries = (format: string, events: readonly Stamped<{ type: string }>[], inferred: Readonly<Record<number, Inferred>> = {}): GameEventEntry[] =>
  events.map((event) => gameEventEntry(format, event, inferred[event.seq]));

/** The studio's two seats as the core knows them. */
export const STUDIO_SEATS: readonly Seat[] = [
  { id: 'creator', participant: 'creator' },
  { id: 'cohost', participant: 'cohost' },
];

/** How the items came to be in their order, for the record. */
export interface RankingDeal {
  /** 'shuffle': the studio's own shuffle (Math.random, or the dice it was handed); 'replay': the order of a recorded game; 'curated': committed by a producer before recording. */
  source: 'shuffle' | 'replay' | 'curated' | 'seeded';
  /** When a curated order was committed (ISO). */
  committedAt?: string;
  /** What the game is known by in its record. The core needs one; with a shuffle it names the game and deals nothing. */
  seed: string;
}

/** The deal, as the first event of the game's log: the items in the order they will be named, and where that order came from. */
export function rankingCreated(deck: RankingDeck, items: readonly GameItem[], slots: number, deal: RankingDeal): RankingCreated {
  return {
    type: 'created',
    format: 'blind-ranking',
    seed: deal.seed,
    seats: STUDIO_SEATS.map((seat) => ({ ...seat })),
    hosts: [],
    order: { source: deal.source, ids: items.map((item) => item.id), seed: deal.seed, ...(deal.committedAt ? { committedAt: deal.committedAt } : {}) },
    deck: { id: deck.id, title: deck.title, topic: deck.topic, ...(deck.news ? { news: deck.news } : {}) },
    slots,
    items: items.map((item) => structuredClone(item)),
    // The core's sealed mode (every seat commits blind) is the friends app's. The studio's sealed rank is
    // the cohost's alone, decided by its taste before the creator speaks, and stays in blind-ranking.ts:
    // it reaches the rules as an ordinary place when it opens.
    sealed: false,
  };
}

const isEntry = (entry: unknown): entry is GameEventEntry => !!entry && typeof entry === 'object' && (entry as { type?: unknown }).type === GAME_EVENT;

/**
 * Every game's log among a session's entries, in the order they were kept. A session holds one game; a
 * show's recording, composed from several connections, can hold more, each starting with its deal.
 */
export function gameLogsIn(entries: readonly unknown[]): { format: string; events: Stamped<{ type: string }>[]; inferred: Record<number, Inferred> }[] {
  const logs: { format: string; events: Stamped<{ type: string }>[]; inferred: Record<number, Inferred> }[] = [];
  for (const entry of entries.filter(isEntry)) {
    const event = entry.event as Partial<Stamped<{ type: string }>> | undefined;
    if (!event || typeof event !== 'object') throw new EventLogError('bad-line', 'A game-event entry holds no event.');
    if (event.type === 'created' || !logs.length) logs.push({ format: entry.format, events: [], inferred: {} });
    const log = logs.at(-1)!;
    if (entry.format !== log.format) throw new EventLogError('wrong-game', `A ${entry.format} event in the middle of a ${log.format} game.`);
    // Checked here as well as by the core, so that a newer version is named as such and not taken for a broken line.
    log.events.push(checkEvent(event, log.events.length));
    const mark = entry.inferred;
    if (mark && typeof mark === 'object' && (mark.kind === 'missed-bid' || mark.kind === 'gave-up')) log.inferred[log.events.length - 1] = { kind: mark.kind, why: String(mark.why ?? '') };
  }
  return logs;
}

/** A snapshot of a blind ranking as the studio has always logged it (blind-ranking.ts logEntry). */
interface RankingSnapshot {
  type: 'game';
  t?: number;
  format: 'blind-ranking';
  phase: RankingState['phase'];
  itemNumber: number;
  itemCount: number;
  item?: string;
  placed: Record<'creator' | 'cohost', number | null>;
  sealed?: boolean;
  boards: Record<'creator' | 'cohost', (string | null)[]>;
}

const isRankingSnapshot = (entry: unknown): entry is RankingSnapshot => {
  const e = entry as Partial<RankingSnapshot> | null;
  return !!e && e.type === 'game' && e.format === 'blind-ranking' && typeof e.itemNumber === 'number' && !!e.placed && !!e.boards;
};

export interface RankingRecord {
  version: 0 | 1;
  events: Stamped<RankingEvent>[];
  state: RankingState;
}

/**
 * The blind ranking in a session's entries (its live log, or events/session.jsonl), as the core's events
 * and the state they add up to. Version 1 when the session kept game events; otherwise version 0, read
 * from the snapshots, which needs the deck the game was played with (the project's deck/ folder). Times
 * read from snapshots are their `t` on the session clock, in ms, plus `epoch` when it is given.
 *
 * Throws an EventLogError for a record it cannot read: a version it does not know, no blind ranking in
 * it, or a version-0 game that did not name every item it dealt (the order of the rest was never
 * written down, and it is not made up).
 */
export function readRankingRecord(entries: readonly unknown[], deck?: RankingDeck, epoch = 0): RankingRecord {
  const logs = gameLogsIn(entries).filter((log) => log.format === 'blind-ranking');
  if (logs.length) {
    const events = logs[0]!.events as Stamped<RankingEvent>[];
    return { version: 1, events, state: replay(blindRanking, events) };
  }
  const snapshots = entries.filter(isRankingSnapshot);
  if (!snapshots.length) throw new EventLogError('not-a-game', 'There is no blind ranking in this record.');
  if (!deck) throw new EventLogError('not-a-game', 'A record without game events is read from its snapshots, and that needs the deck it was played with.');
  return { version: 0, ...fromSnapshots(snapshots, deck, epoch) };
}

/** Play a version-0 record's moves through the rules, snapshot by snapshot, checking each board on the way. */
function fromSnapshots(snapshots: RankingSnapshot[], deck: RankingDeck, epoch: number): Omit<RankingRecord, 'version'> {
  const byName = (name: string) => {
    const item = deck.items.find((entry) => entry.name === name);
    if (!item) throw new EventLogError('bad-line', `${name} is not in the deck ${deck.id}.`);
    return item;
  };
  const named = [...new Set(snapshots.flatMap((snap) => (snap.item ? [snap.item] : [])))].map(byName);
  const dealtCount = snapshots[0]!.itemCount;
  if (named.length < dealtCount) throw new EventLogError('incomplete', `This game named ${named.length} of the ${dealtCount} items it dealt; the order of the rest was never written down.`);
  const slots = snapshots[0]!.boards.creator.length;
  let now = epoch;
  const session = resumeGame(blindRanking, [{ ...rankingCreated(deck, named, slots, { source: 'replay', seed: `${deck.id}:replay` }), v: 1, seq: 0, at: epoch }], () => now);
  const take = (command: Parameters<typeof session.command>[0], snap: RankingSnapshot) => {
    const outcome = session.command(command);
    if (!outcome.ok) throw new EventLogError('bad-line', `The snapshot at ${snap.t ?? '?'} s does not follow from the one before it: ${outcome.reason}`);
  };
  for (const snap of snapshots) {
    now = epoch + Math.round((snap.t ?? 0) * 1000);
    const state = session.state();
    if (snap.itemNumber > state.index + 1 || (snap.phase === 'finished' && state.phase !== 'finished')) take({ type: 'next' }, snap);
    for (const seat of ['creator', 'cohost'] as const) {
      const was = session.state().placed[seat] ?? null;
      const is = snap.placed[seat];
      // A rank taken back (misheard, or never said), and perhaps put in again before the board was next published.
      if (was !== null && is !== was && snap.phase !== 'finished') take({ type: 'undo', seat }, snap);
      if (is !== null && (session.state().placed[seat] ?? null) === null && snap.phase !== 'finished') take({ type: 'place', seat, rank: is }, snap);
    }
    const after = session.state();
    const names = (seat: 'creator' | 'cohost') => after.boards[seat]!.map((id) => (id === null ? null : after.items.find((item) => item.id === id)!.name));
    if (JSON.stringify({ creator: names('creator'), cohost: names('cohost') }) !== JSON.stringify(snap.boards) || after.phase !== snap.phase) {
      throw new EventLogError('bad-line', `The snapshot at ${snap.t ?? '?'} s shows a board the moves before it do not make.`);
    }
  }
  return { events: session.events() as Stamped<RankingEvent>[], state: session.state() };
}

// ---------- The auction ----------

type Player = 'creator' | 'cohost';

/** A snapshot of an auction as the studio has always logged it (blind-auction.ts logEntry). */
interface AuctionSnapshot {
  type: 'game';
  t?: number;
  format: 'blind-auction';
  phase: 'intro' | 'bidding' | 'choosing' | 'sold' | 'finished';
  itemNumber: number;
  itemCount: number;
  item?: string;
  highBid: { by: Player; amount: number } | null;
  chooser: Player | null;
  budgets: Record<Player, number>;
  lineups: Record<Player, { item: string; price: number }[]>;
  lastResult: { item: string; winner: Player; price: number } | null;
  /** A leftover being handed out (see blind-auction.ts logEntry). */
  handOut?: boolean;
  /** Which stage the end of a mystery draft is in. */
  ending?: string;
}

const isAuctionSnapshot = (entry: unknown): entry is AuctionSnapshot => {
  const e = entry as Partial<AuctionSnapshot> | null;
  return !!e && e.type === 'game' && e.format === 'blind-auction' && typeof e.itemNumber === 'number' && !!e.budgets && !!e.lineups;
};

/** How the sales a version-0 record shows were settled when its moves were played through the rules. */
export interface AuctionSettled {
  /** The high bid stood its window. */
  clock: number;
  /** The other seat let it go before the window ran out (a "take it", or the studio's give-up). */
  gaveUp: number;
  /** The bid was more than anyone else could pay, so it sold at once. */
  noneCouldPay: number;
  /** The table moved on: the studio closed the lot sooner than the clock or a give-up would have. */
  table: number;
}

export interface AuctionRecord {
  version: 0 | 1;
  events: Stamped<AuctionEvent>[];
  state: AuctionState;
  /** Version 0 only. */
  settled?: AuctionSettled;
  /**
   * Version 0 only: bids the studio's board took as made without showing them (a seat's number over its
   * own high bid, answering a bid of the other's the ears missed). Each is put in as the other seat's
   * bid, a dollar under, so the rules see the bidding the board showed.
   */
  missed?: number;
  /**
   * The events, by `seq`, that a reader put in although the record never showed them: each missed bid
   * above, and a pass made for the seat that lost a lot the studio sold before the rules' clock would
   * have. Found while reading a version-0 record; for a version-1 one, read from the marks on its
   * game-event entries (gameEventEntries keeps them). Empty for a live game. Anything that says what a
   * seat did (a caption, the ledger) must not take these for the seat's own words or choices.
   */
  inferred: Record<number, Inferred>;
  /**
   * Version 0 only: how many deals and seeds were played before one made the recorded boards. The
   * order of leftovers handed out without ever being put up, and the coin the studio tossed between two
   * seats level on items and money, were never written down: they are looked for, among a bounded few,
   * and never made up (a record no candidate reproduces is refused).
   */
  tries?: number;
}

/**
 * The auction in a session's entries, as the core's events and the state they add up to: version 1 when
 * the session kept game events; otherwise version 0, read from the snapshots by playing their moves
 * through the core's rules (needs the deck it was played with). Times are the snapshots' `t` on the
 * session clock, in ms, plus `epoch`: every move is made at the time of the snapshot that showed it, so
 * a version-0 record's times are the studio's by construction, not the core's own timing. The one time
 * the core decides is a sale at the bid itself, when nobody else can pay more. How a live core session
 * would time a close (its own windows, not the studio's) is not shown by reading a record.
 *
 * Moves put in that the record never showed are listed in `inferred` (see AuctionRecord).
 *
 * Throws an EventLogError naming the first snapshot the rules do not reproduce: a bid they refuse, a
 * lot they sell or end differently, or a board or budget that does not follow from the moves.
 */
export function readAuctionRecord(entries: readonly unknown[], deck?: AuctionDeck, epoch = 0): AuctionRecord {
  const logs = gameLogsIn(entries).filter((log) => log.format === 'blind-auction');
  if (logs.length) {
    const events = logs[0]!.events as Stamped<AuctionEvent>[];
    return { version: 1, events, state: replay(auction, events), inferred: logs[0]!.inferred };
  }
  const snapshots = entries.filter(isAuctionSnapshot);
  if (!snapshots.length) throw new EventLogError('not-a-game', 'There is no auction in this record.');
  if (!deck) throw new EventLogError('not-a-game', 'A record without game events is read from its snapshots, and that needs the deck it was played with.');
  return { version: 0, ...auctionFromSnapshots(snapshots, deck, epoch) };
}

/** Candidate orders of the leftovers handed out unseen, and seeds for the studio's coin: bounded, so a record that cannot be read fails fast. */
const HANDED_ORDERS = 24;
const COIN_SEEDS = 16;

function permutations<T>(list: readonly T[], cap: number): T[][] {
  if (list.length <= 1) return [[...list]];
  const out: T[][] = [];
  list.forEach((head, i) => {
    for (const rest of permutations([...list.slice(0, i), ...list.slice(i + 1)], cap)) if (out.length < cap) out.push([head, ...rest]);
  });
  return out;
}

function auctionFromSnapshots(snapshots: AuctionSnapshot[], deck: AuctionDeck, epoch: number): Omit<AuctionRecord, 'version'> {
  const byName = (name: string) => {
    const item = deck.items.find((entry) => entry.name === name);
    if (!item) throw new EventLogError('bad-line', `${name} is not in the deck ${deck.id}.`);
    return item.id;
  };
  const put = [...new Set(snapshots.flatMap((snap) => (snap.item ? [snap.item] : [])))].map(byName);
  // Leftovers handed out without ever being put up, in the order they reached the boards.
  const handed = [...new Set(snapshots.flatMap((snap) => [...snap.lineups.creator, ...snap.lineups.cohost].map((slot) => byName(slot.item))))].filter((id) => !put.includes(id));
  // Never put up and never handed: nobody saw them, and where they were dealt changes nothing.
  const unseen = deck.items.map((item) => item.id).filter((id) => !put.includes(id) && !handed.includes(id));
  let firstError: EventLogError | null = null;
  let tries = 0;
  for (const order of permutations(handed, HANDED_ORDERS)) {
    for (let coin = 0; coin < COIN_SEEDS; coin++) {
      tries += 1;
      try {
        return { ...playAuctionSnapshots(snapshots, deck, epoch, [...put, ...order, ...unseen], coin ? `${deck.id}:replay:${coin}` : `${deck.id}:replay`), tries };
      } catch (err) {
        if (!(err instanceof EventLogError)) throw err;
        firstError ??= err;
      }
    }
  }
  throw firstError!;
}

function playAuctionSnapshots(snapshots: AuctionSnapshot[], deck: AuctionDeck, epoch: number, order: string[], seed: string): Omit<AuctionRecord, 'version' | 'tries'> {
  let now = epoch;
  const started = startGame(auction, { deck: deck as unknown as AuctionTypes['deck'], seats: STUDIO_SEATS.map((seat) => ({ ...seat })), seed, order: { source: 'replay', ids: order } }, () => now);
  if (!started.ok) throw new EventLogError('bad-line', `The deck ${deck.id} cannot be dealt: ${started.reason}`);
  const session: Session<AuctionTypes> = started.session;
  const settled: AuctionSettled = { clock: 0, gaveUp: 0, noneCouldPay: 0, table: 0 };
  let missed = 0;
  const s = () => session.state();
  const nameOf = (id: string | null) => (id === null ? null : s().items.find((item) => item.id === id)!.name);
  const high = () => s().lot?.bids.at(-1) ?? null;
  const other = (seat: Player): Player => (seat === 'creator' ? 'cohost' : 'creator');
  let snap = snapshots[0]!;
  const fail = (why: string) => new EventLogError('bad-line', `The snapshot at ${snap.t ?? '?'} s: ${why}`);
  const take = (command: AuctionCommand) => {
    const outcome = session.command(command);
    if (!outcome.ok) throw fail(`the rules refuse ${command.type}${'amount' in command ? ` $${command.amount}` : ''}${command.seat ? ` for the ${command.seat}` : ''}: ${outcome.reason}`);
  };
  const attempt = (command: AuctionCommand) => session.command(command).ok;
  const inferred: Record<number, Inferred> = {};
  /**
   * Make a seat's move the record never showed, marking the move's own event (its bid or pass). What the
   * rules settle because of it in the same command (a sale the board did show) is not marked.
   */
  const infer = (command: Extract<AuctionCommand, { type: 'bid' | 'pass' }>, mark: Inferred, must = true) => {
    const outcome = session.command(command);
    if (!outcome.ok) {
      if (must) throw fail(`the rules refuse ${command.type} for the ${command.seat}: ${outcome.reason}`);
      return false;
    }
    const own = command.type === 'bid' ? 'bid' : 'passed';
    for (const event of outcome.events) if (event.type === own) inferred[event.seq] = { ...mark };
    return true;
  };

  /** The high bid the snapshot shows. A lower one, or none, is a bid the studio took back (a misheard number put right). */
  const syncHigh = (target: AuctionSnapshot['highBid']) => {
    const standing = high();
    if (standing && target && standing.seat === target.by && standing.amount === target.amount) return;
    while (high() && (!target || high()!.amount >= target.amount)) take({ type: 'undo' });
    if (!target) return;
    const own = high();
    if (own?.seat === target.by) {
      // The studio's board follows a number the high bidder says over its own after the other seat has
      // spoken: it is taken as the answer to a bid of theirs the ears missed (blind-auction.ts, "A number
      // above its own"). The missed bid is never in the record, so it is put in at the most it could
      // have been. The rules themselves never let a seat outbid itself.
      if (target.amount - own.amount < 2) throw fail(`the ${target.by} raised their own high bid from $${own.amount} to $${target.amount}, and no missed bid fits between them.`);
      infer(
        { type: 'bid', seat: other(target.by), amount: target.amount - 1 },
        { kind: 'missed-bid', why: `The ${target.by} said $${target.amount} over its own $${own.amount}; the studio took it as answering a bid of the ${other(target.by)}'s that was never heard, put in here at $${target.amount - 1}.` },
      );
      missed += 1;
    }
    take({ type: 'bid', seat: target.by, amount: target.amount });
  };

  /** The lot on the block ends as the snapshot's last result says: sold to someone at a price, or set aside. */
  const settleLot = () => {
    const result = snap.lastResult;
    if (!result || result.item !== nameOf(s().current)) {
      syncHigh(null);
      if (attempt({ type: 'close' })) settled.clock += 1;
      else {
        take({ type: 'next' });
        settled.table += 1;
      }
      return;
    }
    syncHigh({ by: result.winner, amount: result.price });
    if (s().phase !== 'bidding') settled.noneCouldPay += 1;
    else if (attempt({ type: 'close' })) settled.clock += 1;
    else if (
      infer(
        { type: 'pass', seat: other(result.winner) },
        { kind: 'gave-up', why: `The studio sold ${result.item} to the ${result.winner} before the rules' window ran out; the ${other(result.winner)} is put down as letting it go, which the record does not show.` },
        false,
      )
    )
      settled.gaveUp += 1;
    else {
      take({ type: 'next' });
      settled.table += 1;
    }
  };

  const settleChoice = () => {
    const result = snap.lastResult;
    const chooser = s().chooser as Player;
    if (!result || result.item !== nameOf(s().current)) throw fail(`${nameOf(s().current)} was up for the ${chooser} to keep or give, and the record does not say which.`);
    take(result.winner === chooser ? { type: 'keep', seat: chooser } : { type: 'give', seat: chooser, to: result.winner });
  };

  const settle = () => {
    if (s().phase === 'bidding') settleLot();
    else if (s().phase === 'choosing') settleChoice();
  };

  const names = (seat: Player) => s().players[seat]!.lineup.map((slot) => ({ item: nameOf(slot.item)!, price: slot.price }));

  for (snap of snapshots) {
    now = epoch + Math.round((snap.t ?? 0) * 1000);
    if ((snap.phase === 'bidding' || snap.phase === 'choosing') && snap.itemNumber > s().index + 1) {
      // The previous lot's end may not have been published on its own: this snapshot's last result says how it went.
      settle();
      take({ type: 'next' });
      if (s().index + 1 !== snap.itemNumber || nameOf(s().current) !== snap.item) throw fail(`the rules put up ${nameOf(s().current) ?? 'nothing'} as item ${s().index + 1}, and the studio ${snap.item} as item ${snap.itemNumber}.`);
      if (s().phase !== snap.phase) throw fail(`the rules ${s().phase === 'choosing' ? 'give the choice of it to one seat' : 'open the bidding'}, and the studio ${snap.phase === 'choosing' ? 'gave the choice of it to one seat' : 'opened the bidding'}.`);
      if (snap.phase === 'choosing' && s().chooser !== snap.chooser) throw fail(`the rules let the ${s().chooser} choose, and the studio the ${snap.chooser}.`);
    }
    if (snap.phase === 'bidding' && snap.itemNumber === s().index + 1) {
      if (s().phase === 'bidding') syncHigh(snap.highBid);
      else if (snap.highBid && (s().lastResult?.seat !== snap.highBid.by || s().lastResult?.price !== snap.highBid.amount)) {
        throw fail(`the rules had already ended the lot (${s().lastResult?.seat ?? 'nobody'} at $${s().lastResult?.price}), and the studio was still taking bids.`);
      }
    }
    const handing = snap.handOut === true || snap.ending === 'handing' || (snap.phase === 'sold' && s().phase === 'sold' && !!snap.lastResult && nameOf(s().lastResult?.item ?? null) !== snap.lastResult.item);
    if (snap.phase === 'sold' && !handing) settle();
    if (handing || snap.phase === 'finished') {
      settle();
      // The leftovers go one a move, as the studio's reader names them (several at once where its cohost read them out).
      const owned = (lineups: Record<Player, unknown[]>) => lineups.creator.length + lineups.cohost.length;
      while (s().phase !== 'finished' && owned({ creator: s().players.creator!.lineup, cohost: s().players.cohost!.lineup }) < owned(snap.lineups)) {
        take({ type: 'next' });
        if (s().lastResult?.how !== 'handed') throw fail(`the studio handed out what was left, and the rules ${s().phase === 'finished' ? 'ended the game' : `put up ${nameOf(s().current)}`} instead.`);
      }
      if (snap.phase === 'finished' && s().phase !== 'finished') {
        take({ type: 'next' });
        if (s().phase !== 'finished') throw fail(`the studio ended the game, and the rules ${s().lastResult?.how === 'handed' ? 'handed out' : 'put up'} ${nameOf(s().current)} instead.`);
      }
    }
    if (snap.phase === 'sold' || snap.phase === 'finished') {
      const budgets = { creator: s().players.creator!.budget, cohost: s().players.cohost!.budget };
      if (budgets.creator !== snap.budgets.creator || budgets.cohost !== snap.budgets.cohost) throw fail(`the rules leave $${budgets.creator} and $${budgets.cohost}, the studio showed $${snap.budgets.creator} and $${snap.budgets.cohost}.`);
      for (const seat of ['creator', 'cohost'] as const) {
        const ours = names(seat);
        const theirs = snap.lineups[seat];
        const same = JSON.stringify(ours) === JSON.stringify(theirs);
        if (!same) throw fail(`the ${seat}'s board is ${ours.map((slot) => `${slot.item} $${slot.price}`).join(', ') || 'empty'} by the rules, and ${theirs.map((slot) => `${slot.item} $${slot.price}`).join(', ') || 'empty'} in the studio.`);
      }
    }
  }
  if (snapshots.at(-1)!.phase === 'finished' && s().phase !== 'finished') throw fail('the studio finished the game and the rules did not.');
  return { events: session.events() as Stamped<AuctionEvent>[], state: s(), settled, missed, inferred };
}
