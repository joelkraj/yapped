/**
 * The studio's blind ranking played on the portable core's rules (@yapped/game-core).
 *
 * blind-ranking.ts is the voice of the game: the reader's lines, the cues to the cohost, the pacing and
 * the cohost's taste. Whether a move is legal, and what it does to the boards, is decided here by the
 * core, the same rules a friends app plays. A rank said out loud, a tap on the studio's buttons and the
 * cohost's own call all become one command, `{ type: 'place', seat, rank }`; a take-back becomes
 * `undo` and the reader's next item `next`. The producer moves for both seats as the table, so `by` is
 * never set: the creator and the cohost are each their own participant, and the seats keep the names
 * the studio has always used for them.
 *
 * The boards here hold the deck's own items (the same objects the studio's state has always held) and
 * change only when the rules' events say so. Every event is kept in the session's record as it happens
 * (see game-record.ts), so the game can be replayed from its record outside the studio.
 */
import type { GameItem, Player, RankingDeck, RankingState } from '@yapped/shared';
import { blindRanking, EVENT_VERSION, resumeGame, type RankingCommand, type RankingTypes, type Session } from '@yapped/game-core';
import { gameEventEntry, rankingCreated, type RankingDeal } from './game-record.js';

export interface RankingTable {
  /** Each seat's board, rank 1 first. Changed only by the rules' events. */
  readonly boards: Readonly<Record<Player, readonly (GameItem | null)[]>>;
  /** Each seat's rank for the item on the table, null until it is in. Changed only by the rules' events, like the boards. */
  readonly placed: Readonly<Record<Player, number | null>>;
  phase(): RankingState['phase'];
  /** A move. Refused, with the reason the studio has always given for it, or made and kept. */
  play(command: RankingCommand): { ok: true } | { ok: false; code: string; reason: string };
  /** Keep whatever the record does not have yet. The deal waits for this (or the first move): a game is set up before its recording is attached. */
  flush(): void;
  readonly session: Session<RankingTypes>;
}

/**
 * Open the table for a game the studio has already dealt and checked (decks.ts checks a deck when it is
 * loaded). A deck the core's own checks would turn away is still played: the studio never refused it.
 */
export function openRankingTable(deck: RankingDeck, items: readonly GameItem[], slots: number, deal: RankingDeal, clock: () => number, record?: (entry: Record<string, unknown>) => void): RankingTable {
  const session = resumeGame(blindRanking, [{ ...rankingCreated(deck, items, slots, deal), v: EVENT_VERSION, seq: 0, at: clock() }], clock);
  const boards: Record<Player, (GameItem | null)[]> = { creator: Array<GameItem | null>(slots).fill(null), cohost: Array<GameItem | null>(slots).fill(null) };
  const placed: Record<Player, number | null> = { creator: null, cohost: null };
  let written = 0;

  const flush = () => {
    if (!record) return;
    const events = session.events();
    for (; written < events.length; written++) record(gameEventEntry('blind-ranking', events[written]!));
  };

  return {
    boards,
    placed,
    phase: () => session.state().phase,
    play(command) {
      const outcome = session.command(command);
      if (!outcome.ok) return { ok: false, code: outcome.code, reason: outcome.reason };
      const state = session.state();
      for (const event of outcome.events) {
        const seat = (event as { seat?: string }).seat as Player | undefined;
        // (By its place in the deal, not by id: the studio's boards have always held the item itself.)
        if (event.type === 'placed') boards[seat!][event.rank - 1] = items[state.index]!;
        else if (event.type === 'withdrawn') boards[seat!][event.rank - 1] = null;
      }
      placed.creator = state.placed.creator ?? null;
      placed.cohost = state.placed.cohost ?? null;
      flush();
      return { ok: true };
    },
    flush,
    session,
  };
}
