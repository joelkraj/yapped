/** What the Shorts list needs to say what a Short is. */
export interface LabelledShort {
  id: string;
  layout: string;
  whole?: boolean;
  part?: number;
  parts?: number;
  rank?: number;
  /** A Short of a long recording (a show), picked for its review queue rather than held to the solo bar. */
  long?: boolean;
  /** Only ever set on a long recording's Short: a Short session's below-bar picks are not listed. */
  belowBar?: boolean;
}

/**
 * What a Short is (2026-12-07: the game is the Short): the whole game, a part of it, a whole round, card or
 * list, or a great moment offered beside them with its setup. The fast cut of a game (made only with
 * YAPPED_FAST_CUT=on) says so, and a long recording's Shorts are its own moments, not held to the solo bar,
 * with the reviewer's doubt said where it has one.
 */
export const shortLabel = (v: LabelledShort): string => {
  if (v.whole) {
    if (v.part && v.parts) return `Part ${v.part} of ${v.parts} of the game`;
    if (/^whole-game-tight(?:-r\d+)?$/.test(v.id)) return 'The fast cut of the game';
    return v.id.startsWith('whole-game') ? 'The whole game' : 'A whole round';
  }
  if (v.long) return v.belowBar ? "A moment of the show, below the reviewer's bar" : 'A moment of the show';
  return v.rank ? 'A great moment, with its setup' : v.layout;
};
