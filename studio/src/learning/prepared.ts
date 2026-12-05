import { onLiveEvent, productionParams, setProductionParam } from '../production/bus';

/**
 * A session prepared on the Today screen, handed to the familiar recording screen.
 *
 * The Today card chooses the deck, the produced-challenge preset and (if there is one) a brief. On the
 * computer it hands them to the Live screen's PrepPanel, which shows the brief, the checks and preflight
 * again and sets the next session's address the way it always does: nothing about the recording is
 * done twice. The hand-over is taken once, for that deck only, and goes stale after a while, so an old
 * choice never turns a later ordinary session into a produced one.
 *
 * The phone has no PrepPanel, so there the choice is put on the next session's address directly and
 * taken off again as soon as that session has opened (the address is read once, when it starts). It
 * holds to the same rules as the computer's: that deck only, and not after it goes stale.
 */

export interface Prepared {
  deckId: string;
  preset: string;
  briefId?: string;
  at: number;
}

const KEY = 'preparedSession';
/** A hand-over older than this is not taken: Joel has moved on. */
export const PREPARED_TTL_MS = 30 * 60_000;

/** Where the hand-over is kept: the browser's session storage, or a stand-in in a test. */
export interface Shelf {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const browserShelf = (): Shelf | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
};

export function prepareSession(choice: { deckId: string; preset: string; briefId?: string }, shelf: Shelf | null = browserShelf(), now = Date.now()): void {
  shelf?.setItem(KEY, JSON.stringify({ ...choice, at: now } satisfies Prepared));
}

/** The prepared choice for this deck, once. Anything else (another deck, too old, unreadable) is left or dropped, never applied. */
export function takePrepared(deckId: string, shelf: Shelf | null = browserShelf(), now = Date.now()): Prepared | null {
  if (!shelf || !deckId) return null;
  let found: Partial<Prepared> | null = null;
  try {
    found = JSON.parse(shelf.getItem(KEY) ?? 'null') as Partial<Prepared> | null;
  } catch {
    shelf.removeItem(KEY);
    return null;
  }
  if (!found || typeof found.deckId !== 'string' || typeof found.preset !== 'string' || typeof found.at !== 'number') return null;
  if (now - found.at > PREPARED_TTL_MS) {
    shelf.removeItem(KEY);
    return null;
  }
  if (found.deckId !== deckId) return null;
  shelf.removeItem(KEY);
  return { deckId: found.deckId, preset: found.preset, ...(typeof found.briefId === 'string' && found.briefId ? { briefId: found.briefId } : {}), at: found.at };
}

let disarm: (() => void) | null = null;
let arm: { deckId: string; at: number } | null = null;

/**
 * The phone: the next session on this deck opens with this preset (and brief), and only the next one.
 * Returns the way to take it back before then. Whatever preset or brief was set before (a show's
 * segment, say) is put back when the arm is taken off, so arming never cancels it for good.
 */
export function armNextSession(choice: { deckId: string; preset: string; briefId?: string }, now = Date.now()): () => void {
  disarm?.();
  const before = productionParams();
  // A brief names its own preset: sending both could only disagree (the same rule as PrepPanel's).
  setProductionParam('preset', choice.briefId ? null : choice.preset);
  setProductionParam('brief', choice.briefId ?? null);
  const clear = () => {
    stop();
    setProductionParam('preset', before.preset ?? null);
    setProductionParam('brief', before.brief ?? null);
    if (disarm === clear) {
      disarm = null;
      arm = null;
    }
  };
  // The first event of a session means its address has been read: the choice has done its job.
  const stop = onLiveEvent(() => clear());
  disarm = clear;
  arm = { deckId: choice.deckId, at: now };
  return clear;
}

/**
 * Called as a session opens, before its address is built: an arm for another deck (or for no deck), or
 * one gone stale, is taken off, so that session is ordinary. Does nothing when nothing is armed.
 */
export function settleArm(deckId: string, now = Date.now()): void {
  if (!arm || !disarm) return;
  if (arm.deckId !== deckId || now - arm.at > PREPARED_TTL_MS) disarm();
}

/**
 * Hand a choice to the Live screen the way that screen will take it. The phone layout has no PrepPanel to
 * take a prepared hand-over, so on a narrow window (or a phone) the next session is armed instead: without
 * this, "Record this" on a narrow Today opened the right deck as an ordinary session, no preset, no brief.
 */
export function handToLive(choice: { deckId: string; preset: string; briefId?: string }, phone: boolean): void {
  if (phone) armNextSession(choice);
  else prepareSession(choice);
}

/** Whether a phone session is armed now. */
export const armed = () => disarm !== null;
