/**
 * What happens to a reply the creator talks over just as it starts.
 *
 * A reply that has been sounding for a while and is talked over is cut off: they heard it and
 * answered it. One that has barely begun is another matter. Its first word and the creator's last
 * one landed together ("...in tune with everything around me." "Knowing..." "authentically."), and
 * cutting it threw away a whole line for one trailing word, with three or four seconds of nothing
 * after it. Such a reply is held instead: it stops, waits for them to finish, and starts again from
 * its first sound. If they go on talking, they have a new thing to say and the reply is stale: it is
 * dropped, as before.
 */

/** A reply stopped this early (seconds into its sound) is held, not lost. */
export const HOLD_WITHIN_S = 1.5;
/** How long the creator may go on talking, after the reply has stopped, before it is dropped for good (ms). */
export const HOLD_FOR_MS = 900;
/** How long a quiet says they have finished, and the reply starts again (ms). */
export const RESUME_AFTER_QUIET_MS = 300;

/** Whether a reply talked over `playedS` seconds into its sound is held. A reply is held once: talked over again, it is cut off. */
export const holdsReply = (playedS: number, heldBefore: boolean) => !heldBefore && playedS >= 0 && playedS < HOLD_WITHIN_S;

export interface Held {
  /** How long the creator has talked, and how long they have now been quiet, since the reply stopped (ms). */
  talkMs: number;
  quietMs: number;
}

/**
 * One more stretch of microphone (`ms` long) while a reply is held: 'wait' while they are still at
 * it, 'resume' once they have been quiet long enough, 'drop' when they have gone on too long.
 */
export function holdStep(held: Held, speaking: boolean, ms: number): 'wait' | 'resume' | 'drop' {
  if (speaking) {
    held.talkMs += ms;
    held.quietMs = 0;
    return held.talkMs > HOLD_FOR_MS ? 'drop' : 'wait';
  }
  held.quietMs += ms;
  return held.quietMs >= RESUME_AFTER_QUIET_MS ? 'resume' : 'wait';
}
