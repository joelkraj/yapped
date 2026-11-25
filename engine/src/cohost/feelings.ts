/**
 * The cohost's temper, kept in plain code so it carries from one reply to the
 * next instead of resetting every time the model speaks.
 *
 * It is two pressures, anger and glee, not one dial. A dial gives snark in
 * proportion; pressure gives what a person does: it builds quietly, blows
 * once when it crosses a line, then lingers as a sulk or a smirk and is
 * quicker to blow again. (The shape comes from the feltstate project's
 * pressure bars; the numbers here are tuned for a ten-minute game.)
 *
 * What the model is given is never a number, only a line about how it feels
 * and how that sounds, and nothing at all when it feels nothing much: a line
 * that is always there is a line the model stops reading.
 */

const BUILDING = 0.5; // it is starting to show
const BLOW = 0.8; // it comes out
const AFTER_BLOW = 0.4; // where a pressure settles after coming out: not gone
const LINGER_BEATS = 2; // how many beats the aftertaste lasts

export type Sting = 'anger' | 'glee';

export interface Feelings {
  /**
   * Something happened that stings (anger) or delights (glee). `size` is 0 to 1. `about` says what it
   * was, as a clause the cohost could be reminded of another day ("they took the doctor off you").
   */
  feel(sting: Sting, what: string, size: number, about?: string): void;
  /** Start from the mood the last game was left in, instead of from nothing. It lingers; it does not blow. */
  seed(mood: { anger: number; glee: number }): void;
  /** The mood as it stands, to be carried into the next game: the two pressures, and what the stronger is about. */
  leave(): { anger: number; glee: number; about: string };
  /** One beat of the game passed (an item ended). Feelings fade, anger slower than glee. */
  beat(): void;
  /**
   * How the cohost feels right now, as a stage direction, or '' when there is
   * nothing worth saying. `ahead` decides whether anger comes out loud (it can
   * afford to) or is bitten back (it is losing). Reading it uses up a blow-up:
   * it happens once.
   */
  direction(ahead: boolean): { text: string; blowing: boolean };
}

export function createFeelings(): Feelings {
  const level: Record<Sting, number> = { anger: 0, glee: 0 };
  let blow: Sting | null = null;
  let aftertaste: { of: Sting; beats: number } | null = null;
  let lastWhat = '';
  let repeats = 0;
  const abouts: Record<Sting, string> = { anger: '', glee: '' };

  return {
    seed(mood) {
      // Under the line where it comes out: it walks in sore, it does not walk in shouting.
      level.anger = Math.min(BLOW - 0.15, Math.max(0, mood.anger));
      level.glee = Math.min(BLOW - 0.15, Math.max(0, mood.glee));
    },

    leave() {
      return { anger: level.anger, glee: level.glee, about: abouts[level.anger >= level.glee ? 'anger' : 'glee'] };
    },

    feel(sting, what, size, about) {
      if (about) abouts[sting] = about;
      // The same thing happening again and again stings less each time.
      repeats = what === lastWhat ? repeats + 1 : 0;
      lastWhat = what;
      const before = level[sting];
      level[sting] = Math.min(1, before + size / (1 + 0.3 * repeats));
      // The two pull against each other: a win takes the edge off, a loss wipes the smile.
      const other: Sting = sting === 'anger' ? 'glee' : 'anger';
      level[other] = Math.max(0, level[other] - size * 0.6);
      if (before < BLOW && level[sting] >= BLOW) blow = sting;
    },

    beat() {
      level.anger *= 0.85;
      level.glee *= 0.6;
      if (aftertaste && --aftertaste.beats <= 0) aftertaste = null;
    },

    direction(ahead) {
      if (blow) {
        const of = blow;
        blow = null;
        level[of] = AFTER_BLOW;
        aftertaste = { of, beats: LINGER_BEATS };
        if (of === 'glee') return { blowing: true, text: 'You are thrilled at how that worked out. They can hear it in your voice.' };
        // (This said "Loud, fast, swearing". A character that swears lightly is held to about one
        // stand-in word a game, and the two latest long games had 9 and 8 such words in 40 and 46
        // lines: an order to swear in the cue for its loudest moment says the opposite of its own
        // rule. A character that really swears is told so in its own instructions. 2026-11-25.)
        // (Losing, it was "so it stays behind your teeth" until 2026-11-25: the creator's decision is that
        // behind, it gets sore and says so. Still low, and still no explaining.)
        return ahead
          ? { blowing: true, text: 'You just snapped. Loud and fast, straight at them. Let it run.' }
          : { blowing: true, text: 'You are furious and you are losing, and you say so: low, not loud, two or three words at a time, and you do not explain why.' };
      }
      if (level.anger >= BUILDING) return { blowing: false, text: 'It is getting to you. There is an edge in your voice now; the jokes have stopped.' };
      if (level.glee >= BUILDING) return { blowing: false, text: 'You are enjoying this far too much. It is hard not to laugh.' };
      if (aftertaste?.of === 'anger') return { blowing: false, text: 'You are still sore about it. Short with them.' };
      if (aftertaste?.of === 'glee') return { blowing: false, text: 'You are still pleased with yourself, and it shows.' };
      return { blowing: false, text: '' };
    },
  };
}
