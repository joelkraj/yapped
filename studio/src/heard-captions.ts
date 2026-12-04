import type { LiveEvent } from '@yapped/shared';

/**
 * The cohost's words on screen as they are heard, not as they arrive.
 *
 * The chain voice hands over each sentence with its first sound, and the engine says where in the reply
 * that sound begins (`atMs` on cohost-text). The studio queues the sound and plays it a little later, and
 * may stop it: the words used to go on screen as they arrived, so a sentence that was cut off, or never
 * played at all, was a subtitle anyway, and stayed one. Here each timed sentence waits until that much of
 * the reply has played, and is thrown away if the reply is cut off first. The reply's end waits for its
 * sound to finish too, so the cohost's line (and the mouth that moves while it is open, see cohostTalking)
 * closes when its voice stops, not when its last piece arrived.
 *
 * Words without `atMs` (a voice that sends a running transcript) go straight through, as they always did.
 * Plain module, no DOM: tested from engine/test/heard-captions.test.ts.
 */
export interface CaptionGate {
  /** An event from the engine: passed on now, or held until its sound is heard. */
  take(event: LiveEvent, playedMs: number | null, now: number): void;
  /** Sound of the reply now arriving, in ms. */
  sound(ms: number): void;
  /** How far the reply has played (null while it is not playing): pass on whatever is due. */
  tick(playedMs: number | null, now: number): void;
  /** The reply was cut off: words not yet heard never will be. */
  cut(): void;
  /** Words waiting to be heard. */
  readonly waiting: number;
}

/** If a reply's sound never plays out (a suspended player, a lost piece), its end is let through this long after it was due, so the line does not stay open. */
const END_GRACE_MS = 2000;

export function captionGate(emit: (event: LiveEvent) => void): CaptionGate {
  let pending: { atMs: number; event: LiveEvent }[] = [];
  let receivedMs = 0; // sound of the current reply that has arrived
  let timed = false; // the current reply's words come with where they begin
  let cutOff = false; // the current reply was cut off
  let endBy = Infinity; // a held end goes through by then, played out or not

  const release = (playedMs: number | null, now: number) => {
    while (pending.length) {
      const next = pending[0]!;
      const due = playedMs !== null && playedMs >= next.atMs;
      if (!due && !(next.event.type === 'cohost-done' && now >= endBy)) {
        if (now < endBy) return;
        // Past the end's grace: words still waiting were not heard, and go; the end goes through.
        pending = pending.filter((item) => item.event.type === 'cohost-done');
        continue;
      }
      pending.shift();
      emit(next.event);
    }
  };

  return {
    take(event, playedMs, now) {
      if (event.type === 'cohost-start') {
        // A new reply: whatever of the last one was still waiting goes first, so the lines stay in order.
        for (const item of pending.splice(0)) if (item.event.type !== 'cohost-text' || !cutOff) emit(item.event);
        receivedMs = 0;
        timed = false;
        cutOff = false;
        endBy = Infinity;
        return emit(event);
      }
      if (event.type === 'cohost-text' && typeof event.atMs === 'number' && !cutOff) {
        timed = true;
        pending.push({ atMs: event.atMs, event });
        return release(playedMs, now);
      }
      if (event.type === 'cohost-done' && timed && !cutOff && receivedMs > 0) {
        pending.push({ atMs: receivedMs, event });
        endBy = now + Math.max(0, receivedMs - (playedMs ?? 0)) + END_GRACE_MS;
        return release(playedMs, now);
      }
      if (event.type === 'cohost-done') {
        // Nothing to wait for (no sound, cut off, or words that went straight through): what waits goes now.
        for (const item of pending.splice(0)) if (item.event.type !== 'cohost-text' || !cutOff) emit(item.event);
      }
      emit(event);
    },
    sound(ms) {
      receivedMs += ms;
    },
    tick(playedMs, now) {
      release(playedMs, now);
    },
    cut() {
      cutOff = true;
      const ends = pending.filter((item) => item.event.type === 'cohost-done');
      pending = [];
      for (const item of ends) emit(item.event);
    },
    get waiting() {
      return pending.filter((item) => item.event.type === 'cohost-text').length;
    },
  };
}
