import type { HealthState } from '@yapped/shared';

/**
 * The cohost leaving a live session because its voice budget is spent, without taking the session with it.
 *
 * Before this, a spent show ceiling closed the whole live connection: the cohost stopped mid-sentence and
 * an ordinary session's recording ended with it. Now the cohost is asked for one short line of its own
 * (in its own words: who it is stays its persona's), given time to say it, then taken offstage and its
 * voice service hung up on, so nothing more is billed. The recording, the game, the reader and the
 * creator's controls carry on exactly as before.
 *
 * When the budget was already spent as the connection opened there is nothing to sign off from: it goes
 * offstage straight away and the creator is told why.
 */

/** What the cohost is asked to say. Only when and whether it speaks is set here, never how. */
export const SIGN_OFF_NOTE =
  "PRODUCER: your voice time for today is used up. In one short line of your own, under ten words, say you're stepping out and will just watch for now. Then say nothing more.";

export interface RetireParts {
  /** The cohost now, or null while it is still being opened. */
  cohost: () => { note(text: string, respond?: boolean): void; close(): void } | null;
  /** Take it offstage (production/direction.ts), so nothing asks it for a line again. */
  offstage: () => void;
  /** Stop counting its voice (live/usage.ts hangUp). */
  hangUp: () => void;
  /** Tell the creator: a health event. */
  tell: (health: HealthState) => void;
  log?: (entry: Record<string, unknown>) => void;
  /** How long it has to say its line before the voice is closed. */
  graceMs?: number;
  /** How long to wait for a cohost that is still being opened. */
  waitForMs?: number;
  now?: () => number;
}

export interface Retirement {
  /** Whether it has been asked to leave. */
  readonly asked: boolean;
  /** Whether its voice has been closed. */
  readonly gone: boolean;
  /** Stop any timer (the session ended first). */
  cancel(): void;
}

export function retireCohost(parts: RetireParts, message: string, signOff: boolean): Retirement {
  const now = parts.now ?? Date.now;
  const graceMs = parts.graceMs ?? 10_000;
  const waitForMs = parts.waitForMs ?? 60_000;
  const state = { asked: true, gone: false, cancelled: false };
  const timers: NodeJS.Timeout[] = [];
  const later = (fn: () => void, ms: number) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    timers.push(t);
  };

  parts.tell({ component: 'spending', state: 'down', detail: message, at: now() });
  parts.log?.({ type: 'budget-retire', message, signOff });

  const leave = () => {
    if (state.gone || state.cancelled) return;
    state.gone = true;
    parts.offstage();
    try {
      parts.cohost()?.close();
    } catch {
      // Already closed is closed.
    }
    parts.hangUp();
    parts.log?.({ type: 'budget-retired' });
    parts.tell({ component: 'voice', state: 'down', detail: 'The cohost is sitting out: its voice budget is spent, so its voice service was closed and nothing more is billed. The recording and the game carry on.', at: now() });
  };

  const begin = (waited: number) => {
    if (state.cancelled) return;
    const cohost = parts.cohost();
    if (!cohost) {
      // Still being opened: look again shortly, and if it never comes there is nothing to close.
      if (waited < waitForMs) later(() => begin(waited + 1000), 1000);
      else leave();
      return;
    }
    if (!signOff) return leave();
    try {
      cohost.note(SIGN_OFF_NOTE, true);
    } catch {
      return leave();
    }
    later(leave, graceMs);
  };
  begin(0);

  return {
    get asked() {
      return state.asked;
    },
    get gone() {
      return state.gone;
    },
    cancel() {
      state.cancelled = true;
      for (const t of timers) clearTimeout(t);
    },
  };
}
