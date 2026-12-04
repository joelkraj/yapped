import type { AuctionState, Player } from '@yapped/shared';

/**
 * What the auction board says while a lot is closing (AuctionState.closing): who it is about to go to,
 * or that the sale is waiting on something of theirs. Calm, and no seconds counted: nobody is hurried
 * from the board (the waiting is cut out afterwards), and while it shows they can still bid.
 */
export function closingLine(closing: AuctionState['closing'], names: Record<Player, string>): string | null {
  if (!closing) return null;
  // (Held: the sale came due while their words were still being written down, or a bid of theirs is with the referee.)
  if (closing.held === 'referee') return 'Holding a moment: checking your bid';
  if (closing.held === 'ears' || closing.held === 'speech') return 'Holding a moment: still listening';
  return closing.by === 'creator' ? 'Closing: going to you' : `Closing: going to ${names.cohost}`;
}
