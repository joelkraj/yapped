import type { WatchKey } from '../watch/protocol';

/**
 * The stream desk's keys, so Joel can run a stream part with his hands on the keyboard (plain logic,
 * tested in engine/test/studio-desk-keys.test.ts). They work from the studio window while the desk is
 * shown, and from the watch window, which passes the same six keys back (watch/protocol.ts forwardedKey).
 *
 *   Right arrow  next item          Left arrow  previous item
 *   Space        play or pause the clip
 *   L            leave out from here (or until here), the same mark as the Leave out chip
 *   S            skip the item on now
 *   C            keep a callback (asks for a few words)
 *
 * Nothing happens while a text field has the keyboard, or with Ctrl, Alt, Shift or the Windows key held,
 * and a held key counts once.
 */

export type DeskAction = 'next' | 'previous' | 'play-pause' | 'leave-out' | 'skip' | 'callback';

/** What the desk reads of a key press: the browser's KeyboardEvent has all of it. */
export interface KeyPress {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
}

/** The desk's action for a key, or null. `typing`: a text field (or a list to pick from) has the keyboard. */
export function keyAction(event: KeyPress, given: { typing: boolean }): DeskAction | null {
  if (given.typing) return null;
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.repeat) return null;
  if (event.key === ' ' || event.key === 'Spacebar' || event.code === 'Space') return 'play-pause';
  if (event.key === 'ArrowRight') return 'next';
  if (event.key === 'ArrowLeft') return 'previous';
  const letter = event.key.length === 1 ? event.key.toLowerCase() : '';
  if (letter === 'l') return 'leave-out';
  if (letter === 's') return 'skip';
  if (letter === 'c') return 'callback';
  return null;
}

/** The desk's action for a key the watch window passed back (it has already left out held and modified keys). */
export function watchKeyAction(key: WatchKey): DeskAction {
  const actions: Record<WatchKey, DeskAction> = { Space: 'play-pause', ArrowRight: 'next', ArrowLeft: 'previous', L: 'leave-out', S: 'skip', C: 'callback' };
  return actions[key];
}

/** What the desk reads of the element that has the keyboard. */
export interface FocusLike {
  tagName?: string;
  isContentEditable?: boolean;
  /** For an input: its type. A checkbox or a button takes no typing. */
  type?: string;
}

/** Inputs that take no typing. (A slider is not one of them: it is moved with the arrow keys.) */
const NOT_TYPED = new Set(['button', 'checkbox', 'radio', 'submit', 'reset', 'color', 'file', 'image']);

/** Whether a key press would be typing: a text box, a text area, a list to pick from, or editable text has the keyboard. */
export function isTyping(target: FocusLike | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !NOT_TYPED.has((target.type ?? 'text').toLowerCase());
  return false;
}

/** The keys, as the desk lists them under its buttons. */
export const KEY_HELP = 'Keys: → next · ← previous · Space play/pause · L leave out · S skip · C keep a callback';
