import { fromTheOtherEnd, readFromWatch, type ToWatch, type WatchItem, type WatchKey, type WatchReport } from '../watch/protocol';

/**
 * The studio's side of the watch window: the clean window that shows whatever is being reacted to (a
 * YouTube clip, a headline, a post, a screenshot), which OBS captures by its title.
 *
 * Unlike the camera window (camera-window.ts), which is a blank window written from here, this one is
 * a page of its own (watch.html): YouTube's player will only play in a real page with an address. The
 * two windows talk by messages, each listening only to the other, and the page never talks to the
 * engine. This side remembers the item that is up, so a window opened after an item went on, or loaded
 * again, shows it without being asked twice.
 *
 * A studio that was reloaded while the window was open finds it again by its name, without loading it
 * again: the picture on the stream does not blink, and the click that armed its sound still counts.
 */

/** The page title; Chrome adds " - Google Chrome" to the window's own title, which is what OBS matches. */
export const WATCH_WINDOW_TITLE = 'Yapped watch';

const PAGE = '/watch.html';
const NAME = 'yapped-watch';
const FEATURES = 'popup,width=1344,height=756';

/** What this side uses of the watch window. */
export interface WatchTarget {
  readonly closed: boolean;
  readonly location: { readonly pathname: string; replace(url: string): void };
  postMessage(message: unknown, targetOrigin: string): void;
  focus(): void;
}

/** What this side uses of the studio's own window: the browser's, or a stand-in in a test. */
export interface WatchHost {
  /** The studio's own address (scheme, host and port). */
  origin: string;
  open(url: string, name: string, features: string): WatchTarget | null;
  listen(heard: (event: { origin: string; source: unknown; data: unknown }) => void): void;
}

export function createWatchWindow(host: WatchHost) {
  let target: WatchTarget | null = null;
  /** The item that is up, once the desk has said (null is "nothing is up"). */
  let current: WatchItem | null = null;
  let said = false;
  let last: WatchReport | null = null;
  let listening = false;
  const stateListeners = new Set<(state: WatchReport) => void>();
  const keyListeners = new Set<(key: WatchKey) => void>();

  const isOpen = () => !!target && !target.closed;
  const send = (message: ToWatch): boolean => {
    if (!target || target.closed) return false;
    try {
      target.postMessage(message, host.origin);
      return true;
    } catch {
      return false;
    }
  };
  const each = <T>(listeners: Set<(value: T) => void>, value: T) => {
    for (const listener of [...listeners]) {
      try {
        listener(value);
      } catch (err) {
        console.error('[studio] a watch window listener failed:', err);
      }
    }
  };
  /** Whether the window already holds the watch page (it was left open by a studio that was reloaded). */
  const onPage = (found: WatchTarget) => {
    try {
      return found.location.pathname === PAGE;
    } catch {
      return false;
    }
  };

  const listen = () => {
    if (listening) return;
    listening = true;
    host.listen((event) => {
      const message = readFromWatch(event.data);
      if (!message) return;
      // A watch window this studio lost track of (the studio was reloaded) is taken back when it speaks.
      const takenBack = !isOpen() && event.origin === host.origin && !!event.source;
      if (takenBack) target = event.source as WatchTarget;
      if (!fromTheOtherEnd(event, { origin: host.origin, other: target })) return;
      if (message.type === 'ready') {
        // A page that has just loaded shows nothing yet: give it the item that is up.
        if (said) send({ yapped: 'watch', type: 'show', item: current });
        return;
      }
      if (message.type === 'state') {
        last = message;
        each(stateListeners, message);
      } else each(keyListeners, message.key);
      if (takenBack) {
        // It may still be showing what was up before the studio lost track of it: it is given what is up
        // now (and answers with where it stands). When the desk has not said yet, a window that spoke by a
        // key is asked where it stands; one that spoke by its state has just said.
        if (said) send({ yapped: 'watch', type: 'show', item: current });
        else if (message.type === 'key') send({ yapped: 'watch', type: 'report' });
      }
    });
  };

  return {
    /**
     * Open the watch window (from a click: browsers only allow a new window then), or bring the open one
     * to the front. False when the browser would not open it.
     */
    open(): boolean {
      listen();
      if (!isOpen()) {
        last = null;
        // Asking for the window by name with no address finds one that is already open and leaves it as it is.
        target = host.open('', NAME, FEATURES);
        if (!target) return false;
        if (!onPage(target)) target.location.replace(`${host.origin}${PAGE}`);
        else if (said) send({ yapped: 'watch', type: 'show', item: current });
        else send({ yapped: 'watch', type: 'report' });
      }
      target?.focus();
      return true;
    },
    /**
     * Put an item up, or take it down with null. Remembered when the window is not open yet. The window
     * answers every one with its state: an item it will not take (nothing in it to draw) leaves the last
     * one up, and the state it answers with then names that one, not the one sent.
     */
    show(item: WatchItem | null): boolean {
      listen();
      current = item;
      said = true;
      return send({ yapped: 'watch', type: 'show', item });
    },
    /** Go to a place in the clip. */
    cue: (atSec: number): boolean => send({ yapped: 'watch', type: 'cue', atSec }),
    play: (): boolean => send({ yapped: 'watch', type: 'play' }),
    pause: (): boolean => send({ yapped: 'watch', type: 'pause' }),
    /** Hear where the window stands: on every change, and every five seconds while a clip plays. */
    onState(listener: (state: WatchReport) => void): () => void {
      listen();
      stateListeners.add(listener);
      return () => void stateListeners.delete(listener);
    },
    /** Hear the desk's keys pressed while the watch window has the keyboard. */
    onKey(listener: (key: WatchKey) => void): () => void {
      listen();
      keyListeners.add(listener);
      return () => void keyListeners.delete(listener);
    },
    isOpen,
    /** What the window last said of itself; null when it is not open or has not spoken yet. */
    lastState: (): WatchReport | null => (isOpen() ? last : null),
  };
}

let own: ReturnType<typeof createWatchWindow> | null = null;
const mine = () =>
  (own ??= createWatchWindow({
    origin: window.location.origin,
    open: (url, name, features) => window.open(url, name, features),
    listen: (heard) => window.addEventListener('message', heard),
  }));

/** Open the watch window (from a click), or bring it to the front. False when the browser blocked it. */
export const openWatchWindow = (): boolean => mine().open();
/** Show an item in the watch window, or nothing with null. False when the window is not open (it is shown when it opens). */
export const showInWatchWindow = (item: WatchItem | null): boolean => mine().show(item);
/** Go to a place in the clip, in seconds. False when the window is not open. */
export const cueWatchWindow = (atSec: number): boolean => mine().cue(atSec);
export const playWatchWindow = (): boolean => mine().play();
export const pauseWatchWindow = (): boolean => mine().pause();
/** Hear the window's state. Returns the way to stop listening. */
export const onWatchState = (listener: (state: WatchReport) => void): (() => void) => mine().onState(listener);
/** Hear the desk's keys from the watch window. Returns the way to stop listening. */
export const onWatchKey = (listener: (key: WatchKey) => void): (() => void) => mine().onKey(listener);
/** Whether the watch window is open now. */
export const watchOpen = (): boolean => mine().isOpen();
/** What the watch window last said of itself, or null. */
export const lastWatchState = (): WatchReport | null => mine().lastState();
