import type { HealthState } from '@yapped/shared';

/**
 * The plain rules behind being on air (no DOM, no React, so the tests can read them): when the show desk
 * is offered, where the cohost reads chat from for a show, the one line the desk says about chat, and the
 * warning about the camera window OBS captures.
 */

/** What the show desk set when it armed a show. `rehearsal` is null when no show is armed. */
export interface ShowOptions {
  rehearsal: boolean | null;
  /** Joel ticked 'Chat off for this show'. */
  chatOff: boolean;
}

/** The studio's one set, written by the show desk and read by Live.tsx when it opens a connection. */
export const showOptions: ShowOptions = { rehearsal: null, chatOff: false };

/**
 * Where the cohost reads chat from for the next connection ('' for nowhere, 'restream' for Restream).
 * With no show armed it is the source chosen on screen, as always. A real show (out of rehearsal) reads
 * Restream unless another source was chosen or chat was turned off for it. A run-through keeps the
 * source chosen on screen (none by default), so a rehearsal never answers a real chat by surprise.
 */
export function showChat(options: ShowOptions, saved: string): string {
  if (options.rehearsal === null) return saved;
  if (options.chatOff) return '';
  if (options.rehearsal) return saved;
  return saved || 'restream';
}

/** The local calendar day of a moment, as YYYY-MM-DD (the day a show is stored under). */
export function localDay(at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/**
 * Whether the show desk is on the Live screen: with ?show=1 or ?obs=1 as before, while a show is armed,
 * or when a show made for today exists. Otherwise the screen is as it always was.
 */
export function panelShown(given: { flagShow: boolean; flagObs: boolean; armed: boolean; shows: { day?: string }[]; today: string }): boolean {
  if (given.flagShow || given.flagObs || given.armed) return true;
  return given.shows.some((s) => s.day === given.today);
}

/**
 * The desk's line about chat, from the chat and Restream health the desk already reads. Null when there
 * is nothing to say (no show chosen).
 */
export function chatLine(health: HealthState[], options: ShowOptions, saved: string): string | null {
  if (options.rehearsal === null) return null;
  if (options.chatOff) return 'Chat: off for this show';
  const source = showChat(options, saved);
  if (!source) return options.rehearsal ? 'Chat: not read in a run-through' : 'Chat: off for this show';
  const restream = health.find((h) => h.component === 'restream');
  // The Restream health never says 'ok' (Yapped cannot see its ingest); its words say whether Yapped is signed in.
  if (restream && !/^Signed in/.test(restream.detail)) return /not set up/i.test(restream.detail) ? 'Chat: Restream is not set up in Yapped' : 'Chat: not signed in to Restream';
  const chat = health.find((h) => h.component === 'chat');
  if (chat?.state === 'down') return `Chat: not read. ${chat.detail}`;
  if (chat?.state === 'ok' || chat?.state === 'stale') return 'Chat: reading (Restream)';
  return 'Chat: will be read from Restream while Gremlin is on';
}

export type CameraWindowState = 'closed' | 'hidden' | 'visible';

/**
 * The warning the desk shows about the camera window, or null. Only while a show is armed: that is when
 * OBS is meant to be taking the camera from it. Whether Chrome reports a covered or minimised popup as
 * hidden depends on the PC; a window that says visible may still be covered.
 */
export function windowWarning(state: CameraWindowState, armed: boolean): string | null {
  if (!armed) return null;
  if (state === 'closed') return 'The camera window is closed, so OBS shows no camera. Open it again with Camera window for OBS.';
  if (state === 'hidden') return 'The camera window is minimised or hidden, so OBS may show no camera. Bring it back and keep it uncovered.';
  return null;
}

/** What the desk says while Gremlin's voice is down and the show carries on. */
export const SOLO_BANNER = 'Gremlin is offline, you are solo. The recording and the camera carry on.';
