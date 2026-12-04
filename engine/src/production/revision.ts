import type { GameState } from '@yapped/shared';
import type { Game } from '../game/game.js';

/**
 * Game.revision for the games that do not count their own (none of today's do).
 *
 * A revision goes up on every reveal, placement, sale and finish: the moments after which a direction
 * made before them no longer fits. It does not go up for a bid, a question or a guess, which are the
 * round still being played: a cue to "make him defend that purchase" is still good while they bid on
 * the next thing, and gone once the next thing is revealed.
 *
 * It is read off the board rather than counted inside each game, so no game has to remember to bump it
 * and a stand-in game in a test counts the same way. Every field in the moment only moves forward within
 * a game (an item number, the number of things owned, rounds won, the phase between them), so a board
 * never comes back to an earlier moment, and an old direction never becomes valid again because a later
 * round reached the same phase.
 */
export function boardMoment(state: GameState | null | undefined): string {
  if (!state) return '';
  switch (state.format) {
    case 'blind-auction': {
      const owned = Object.values(state.players ?? {}).map((player) => player?.lineup?.length ?? 0);
      return [state.phase, state.itemNumber, ...owned, state.unsold?.length ?? 0].join('|');
    }
    case 'blind-ranking': {
      const placed = Object.values(state.placed ?? {}).map((rank) => rank ?? '-');
      return [state.phase, state.itemNumber, ...placed].join('|');
    }
    case 'who-am-i':
    case 'scale-battle':
    case 'guess-number':
      return [state.phase, state.round, ...Object.values(state.score ?? {})].join('|');
    case 'top-ten':
      return [state.phase, state.turn, (state.found ?? []).filter(Boolean).length].join('|');
    default:
      return String((state as { phase?: string }).phase ?? '');
  }
}

/**
 * The game with a `revision()` of its own, if it had none: the same object, so nothing holding it
 * changes. The board is read each time it is asked, and the session asks on every board it publishes,
 * so no moment goes uncounted.
 */
export function withRevision<G extends Game>(game: G): G {
  if (game.revision) return game;
  let revision = 0;
  let last: string | null = null;
  game.revision = () => {
    let moment: string;
    try {
      moment = boardMoment(game.state());
    } catch {
      return revision;
    }
    if (last !== null && moment !== last) revision += 1;
    last = moment;
    return revision;
  };
  return game;
}
