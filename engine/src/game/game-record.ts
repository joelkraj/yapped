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
import type { GameItem, RankingDeck } from '@yapped/shared';
import { blindRanking, checkEvent, EventLogError, replay, resumeGame, type RankingCreated, type RankingEvent, type RankingState, type Seat, type Stamped } from '@yapped/game-core';

export const GAME_EVENT = 'game-event';

export type GameEventEntry = {
  type: typeof GAME_EVENT;
  format: string;
  event: Stamped<{ type: string }>;
};

export const gameEventEntry = (format: string, event: Stamped<{ type: string }>): GameEventEntry => ({ type: GAME_EVENT, format, event });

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
export function gameLogsIn(entries: readonly unknown[]): { format: string; events: Stamped<{ type: string }>[] }[] {
  const logs: { format: string; events: Stamped<{ type: string }>[] }[] = [];
  for (const entry of entries.filter(isEntry)) {
    const event = entry.event as Partial<Stamped<{ type: string }>> | undefined;
    if (!event || typeof event !== 'object') throw new EventLogError('bad-line', 'A game-event entry holds no event.');
    if (event.type === 'created' || !logs.length) logs.push({ format: entry.format, events: [] });
    const log = logs.at(-1)!;
    if (entry.format !== log.format) throw new EventLogError('wrong-game', `A ${entry.format} event in the middle of a ${log.format} game.`);
    // Checked here as well as by the core, so that a newer version is named as such and not taken for a broken line.
    log.events.push(checkEvent(event, log.events.length));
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
