/**
 * While a clip plays in the watch window: what the cohost may hear, and who holds the leave-out marks.
 *
 * The studio says when a clip plays and pauses (`{ type: 'watching', on, ... }`), and keeps saying "still
 * playing" every few seconds. While it plays the cohost is sent silence instead of the microphone (the
 * clip's sound in the mic would be answered as if the creator had said it), unless YAPPED_WATCH_LISTEN
 * lets it hear him talk over the clip. If the studio goes quiet for `staleMs` the gate fails open: a
 * watch window that crashed or a studio tab that was closed never leaves the cohost deaf.
 *
 * The leave-out marks. A clip that plays is someone else's footage, so the edit is told to leave it out:
 * an exclude-start as it plays, an exclude-end as it stops. The creator has the same two marks on his
 * own Leave out button, and the edit pairs them blindly (a second start while one is open is ignored, an
 * end closes whatever is open, and a start never ended runs to the end of the recording: see
 * editing/evidence.ts). So this keeps who opened the interval that is open:
 *   - it never opens one while his is open, and never ends one it did not start;
 *   - his start during a clip makes the open interval his: his own end will close it;
 *   - his end closes whatever is open, and if a clip is still playing its own interval starts again;
 *   - every way a clip can stop (pause, end, the studio going quiet, another item, another segment, the
 *     connection closing) closes its own interval, once.
 * It only says what to do ('open' or 'close'); the session writes the mark.
 */

export type MarkAsked = 'open' | 'close' | null;

export interface WatchingCommand {
  on: boolean;
  atEpochMs?: number;
}

export interface Watching {
  /** The studio said a clip plays (again: a heartbeat) or stopped. 'open' or 'close' when a mark of its own is due. */
  command(c: WatchingCommand): MarkAsked;
  /** A clip is playing, by the studio's latest word. */
  playing(): boolean;
  /** The cohost is to hear silence now: a clip plays and listening over it is off. */
  gated(): boolean;
  /** Looked at every second: 'expired' once when the studio has said nothing of a playing clip for staleMs. Its interval is then the caller's to close (onStopped). */
  tick(): 'expired' | null;
  /** When the studio last said a clip was playing (0 before it ever has). */
  heardAt(): number;
  /** True once a minute while a clip plays: something to keep so the session is not taken for idle. */
  minuteBeat(): boolean;
  /** n bytes of silence. */
  silence(n: number): Buffer;
  /** The creator pressed one of his own marks. 'open' when its own interval is to start again (his end came mid-clip). */
  onCreatorMark(kind: string): MarkAsked;
  /** A clip began to play. 'open' only when no interval is open, his or its own. */
  onPlaying(): MarkAsked;
  /** The clip stopped, for any reason. 'close' only when the open interval is its own. */
  onStopped(): MarkAsked;
  /** Who holds the open interval, for tests and traces. */
  owner(): { ownOpen: boolean; creatorOpen: boolean };
}

export const WATCH_STALE_MS = 20_000;
/** How often the studio says a clip is still playing. */
export const WATCH_HEARTBEAT_MS = 5_000;
const BEAT_MS = 60_000;

export function createWatching(opts: { now?: () => number; listen?: boolean; staleMs?: number } = {}): Watching {
  const now = opts.now ?? Date.now;
  const listen = opts.listen === true;
  const staleMs = opts.staleMs ?? WATCH_STALE_MS;
  let on = false;
  let heardAt = 0;
  let beatAt = 0;
  let ownOpen = false;
  let creatorOpen = false;
  let quiet = Buffer.alloc(0);

  const onPlaying = (): MarkAsked => {
    if (ownOpen || creatorOpen) return null;
    ownOpen = true;
    return 'open';
  };
  const onStopped = (): MarkAsked => {
    on = false;
    if (!ownOpen) return null;
    ownOpen = false;
    return 'close';
  };

  return {
    command(c) {
      if (typeof c?.on !== 'boolean') return null;
      if (!c.on) return onStopped();
      heardAt = now();
      if (on) return null;
      on = true;
      beatAt = heardAt;
      return onPlaying();
    },
    playing: () => on,
    heardAt: () => heardAt,
    gated: () => on && !listen,
    tick() {
      if (!on || now() - heardAt < staleMs) return null;
      on = false;
      return 'expired';
    },
    minuteBeat() {
      if (!on || now() - beatAt < BEAT_MS) return false;
      beatAt = now();
      return true;
    },
    silence(n) {
      if (quiet.length < n) quiet = Buffer.alloc(n);
      return quiet.subarray(0, n);
    },
    onCreatorMark(kind) {
      if (kind === 'exclude-start') {
        // His start while its own is open: the open interval is his now, and his end closes it.
        ownOpen = false;
        creatorOpen = true;
        return null;
      }
      if (kind === 'exclude-end') {
        // His end closes whatever is open. A clip still playing is still left out.
        creatorOpen = false;
        ownOpen = false;
        return on ? onPlaying() : null;
      }
      return null;
    },
    onPlaying,
    onStopped,
    owner: () => ({ ownOpen, creatorOpen }),
  };
}
