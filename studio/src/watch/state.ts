import type { WatchEmbed } from './embed';
import type { PlayerHandle } from './player';
import { forwardedKey, fromTheOtherEnd, isWatchMessage, readToWatch, type FromWatch, type WatchItem, type WatchPlayState, type WatchReport } from './protocol';

/**
 * What the watch window knows, draws and does, worked out in plain code with nothing of the browser
 * in it (tested in engine/test/studio-watch-protocol.test.ts). The page itself, Watch.tsx, only hands
 * the browser's events to watchPage below and draws what it is given back.
 *
 * A clip plays in YouTube's player and nothing is drawn over it. Everything else is a card, so a
 * headline, a topic or a pasted post is something viewers can see too. With nothing to show the window
 * is a plain dark slate.
 */

export interface WatchState {
  item: WatchItem | null;
  play: WatchPlayState;
  /** Seconds into the clip, as last heard from the player. */
  atSec: number;
  /** The player's own error number when it is blocked and gave one. */
  code: number | null;
  /** The window has been clicked, which is what the browser wants before it lets sound start in it. */
  armed: boolean;
  /** The browser says the window cannot be seen. */
  hidden: boolean;
  /**
   * How many times the picture has been changed for another, or a clip tried again. It is part of the
   * player's name, so a clip that is taken down and put straight back up is a new player, not the old
   * one carrying on unheard.
   */
  turn: number;
}

export const emptyWatch = (hidden = false): WatchState => ({ item: null, play: 'idle', atSec: 0, code: null, armed: false, hidden, turn: 0 });

export type WatchAction =
  /** The studio put an item up, or took it down. */
  | { type: 'show'; item: WatchItem | null }
  /** The player changed what it is doing. */
  | { type: 'player'; state: Exclude<WatchPlayState, 'blocked'>; atSec: number }
  /** The player would not play the clip. */
  | { type: 'blocked'; code?: number }
  /** The studio asked to play a clip that would not play: its player is put up again for another try. */
  | { type: 'retry' }
  /** Where the clip has got to, for the heartbeat. */
  | { type: 'at'; atSec: number }
  | { type: 'armed' }
  | { type: 'hidden'; hidden: boolean };

/** The item and its clip: a change in either is another clip. '' for a card. */
export const clipKey = (item: WatchItem | null): string => (item?.embed ? `${item.id}:${item.embed.videoId}:${item.embed.startSec ?? 0}:${item.embed.endSec ?? 0}` : '');

/**
 * The name of the player that should be up, or '' when none should (a card, the slate, a clip that
 * would not play). The page makes a new player whenever the name changes, and only the player of this
 * name is asked anything or listened to.
 */
export const playerName = (state: WatchState): string => (state.item?.embed && state.play !== 'blocked' ? `${state.turn}:${clipKey(state.item)}` : '');

const position = (atSec: number) => (Number.isFinite(atSec) && atSec > 0 ? Math.round(atSec * 10) / 10 : 0);

export function reduceWatch(state: WatchState, action: WatchAction): WatchState {
  switch (action.type) {
    case 'show': {
      const { item } = action;
      // The same item sent again (the studio was reloaded, or its picture arrived) changes nothing
      // that is playing.
      if (JSON.stringify(item) === JSON.stringify(state.item)) return state;
      if (item && state.item && item.id === state.item.id && clipKey(item) === clipKey(state.item)) return { ...state, item };
      return { ...state, item, play: 'idle', atSec: 0, code: null, turn: state.turn + 1 };
    }
    case 'player':
      // A card has no player, and a blocked clip's player is gone: anything late from one is dropped.
      if (!state.item?.embed || state.play === 'blocked') return state;
      return { ...state, play: action.state, atSec: position(action.atSec), code: null };
    case 'blocked':
      if (!state.item?.embed) return state;
      return { ...state, play: 'blocked', code: typeof action.code === 'number' && Number.isInteger(action.code) ? action.code : null };
    case 'retry':
      return state.play === 'blocked' && state.item?.embed ? { ...state, play: 'idle', atSec: 0, code: null, turn: state.turn + 1 } : state;
    case 'at':
      return state.play === 'playing' ? { ...state, atSec: position(action.atSec) } : state;
    case 'armed':
      return state.armed ? state : { ...state, armed: true };
    case 'hidden':
      return state.hidden === action.hidden ? state : { ...state, hidden: action.hidden };
  }
}

/** Where the window stands, as it tells the studio. */
export function stateMessage(state: WatchState): WatchReport {
  return {
    yapped: 'watch',
    type: 'state',
    state: state.play,
    itemId: state.item?.id ?? null,
    atSec: state.atSec,
    ...(state.code !== null ? { code: state.code } : {}),
    armed: state.armed,
    hidden: state.hidden,
  };
}

/** While a clip plays the studio is told where it has got to this often, so it knows the window is alive. */
export const HEARTBEAT_MS = 5000;

/**
 * Decides when the studio is told where the window stands: whenever something other than the clip's
 * position has changed, whenever the player itself moved (told), and every HEARTBEAT_MS while a clip
 * plays (due).
 */
export function watchTeller(post: (message: WatchReport) => void, now: () => number = () => Date.now()) {
  let lastKey: string | null = null;
  let lastAt = 0;
  const keyOf = (state: WatchState) => JSON.stringify({ ...stateMessage(state), atSec: 0 });
  const tell = (state: WatchState) => {
    lastKey = keyOf(state);
    lastAt = now();
    post(stateMessage(state));
  };
  return {
    /** Tell the studio only if something other than the position is different from what it was last told. */
    changed(state: WatchState): boolean {
      if (keyOf(state) === lastKey) return false;
      tell(state);
      return true;
    },
    /** Tell the studio now, changed or not. */
    told: tell,
    /** Whether a heartbeat is due: a clip is playing and the studio has heard nothing for HEARTBEAT_MS. */
    due: (state: WatchState): boolean => state.play === 'playing' && now() - lastAt >= HEARTBEAT_MS,
  };
}

/** A card: what is drawn for anything that is not a playing clip. */
export interface WatchCard {
  /** "Headline", "Topic", "Post" or "Video". */
  label: string;
  /** The title, or null when the post's own words already begin with it. */
  title: string | null;
  text: string | null;
  author: string | null;
  /** "via X", or null. */
  via: string | null;
  source: string | null;
  /** A screenshot to fill the card with, as a data address. */
  picture: string | null;
  /**
   * The height of the type its words are drawn in (the text, or the title when there is no text), in
   * pixels of the 1344x756 window: the largest at which their lines are reckoned to fit. The page
   * measures what it drew and goes smaller still if they do not.
   */
  type: number;
}

/**
 * The type a card's words are drawn in: from `most` pixels down to `least`, with lines `line` times as
 * tall as the type (watch.css sets the same line heights). `em` is how wide a character is reckoned to
 * be, as a share of the type's height: enough to say how many lines a paragraph takes.
 */
export const CARD_WORDS = { most: 54, least: 24, line: 1.28, em: 0.5 } as const;
/** The same for a headline or topic drawn on its own, which is bolder and so wider. */
export const CARD_TITLE = { most: 76, least: 44, line: 1.1, em: 0.56 } as const;

/**
 * The room on a card, in pixels of the 1344x756 window, as watch.css lays it out: how wide a line of
 * words is, the height between the card's top and bottom edges, the gap between its rows, and the
 * heights of the rows that are not the words (the kind, who posted it, the foot, and each line of the
 * small title above a post's words, which is `titleChars` characters long at most).
 */
const CARD = { width: 1216, height: 652, gap: 22, kind: 30, who: 48, foot: 44, titleLine: 44, titleChars: 62 } as const;

/**
 * How many lines words take in type of this height: each paragraph by its length against what one
 * line holds, and a line for every blank one between paragraphs.
 */
export function linesAt(words: string, px: number, em: number): number {
  const perLine = Math.max(1, Math.floor(CARD.width / (px * em)));
  return words.split('\n').reduce((lines, part) => lines + Math.max(1, Math.ceil(part.length / perLine)), 0);
}

/** The largest type at which the words' lines fit the room, two pixels at a time; the smallest when none does. */
function typeToFit(words: string, room: number, type: { most: number; least: number; line: number; em: number }): number {
  for (let px = type.most; px > type.least; px -= 2) {
    if (linesAt(words, px, type.em) * px * type.line <= room) return px;
  }
  return type.least;
}

const LABELS: Record<WatchItem['kind'], string> = { video: 'Video', post: 'Post', headline: 'Headline', topic: 'Topic' };
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function cardOf(item: WatchItem): WatchCard {
  const text = item.text ?? null;
  // A pasted post is often titled with its own first words: they are not drawn twice.
  const stem = item.title.replace(/(\.\.\.|…)$/, '').trim().toLowerCase();
  const repeated = !!text && !!stem && text.toLowerCase().startsWith(stem);
  const title = item.title && !repeated ? item.title : null;
  const author = item.author ?? null;
  const via = item.via ? `via ${item.via}` : null;
  const source = item.source && !(item.via && same(item.source, item.via)) && !(author && same(item.source, author)) ? item.source : null;
  // What is left for the words once the card's other rows are drawn: less with who posted it above
  // them, and less again with a title of their own.
  let room = CARD.height - CARD.kind - CARD.gap - CARD.foot - CARD.gap;
  if (author || via) room -= CARD.who + CARD.gap;
  if (text && title) room -= (title.length > CARD.titleChars ? 2 : 1) * CARD.titleLine + CARD.gap;
  return {
    label: LABELS[item.kind],
    title,
    text,
    author,
    via,
    source,
    picture: item.pictureDataUrl ?? null,
    type: text ? typeToFit(text, room, CARD_WORDS) : typeToFit(title ?? '', room, CARD_TITLE),
  };
}

/** The one line a card carries when its clip would not play, so viewers still see what it is. */
export const BLOCKED_LINE = 'This one cannot be played here';
/** What the window says until it has been clicked. */
export const ARM_LINE = 'Click once to arm sound';

export type WatchView =
  | { screen: 'slate'; arm: boolean }
  /** `name` is the player's own (playerName): the page makes a new player whenever it changes. */
  | { screen: 'player'; arm: boolean; name: string; embed: WatchEmbed }
  | { screen: 'card'; arm: boolean; card: WatchCard; line: string | null };

/** What the window draws: the slate, YouTube's player, or a card. */
export function watchView(state: WatchState): WatchView {
  const arm = !state.armed;
  const { item } = state;
  if (!item) return { screen: 'slate', arm };
  if (item.embed && state.play !== 'blocked') return { screen: 'player', arm, name: playerName(state), embed: item.embed };
  return { screen: 'card', arm, card: cardOf(item), line: state.play === 'blocked' ? BLOCKED_LINE : null };
}

/** How long the player is given to say it paused before a clip that is not moving is taken as paused. */
export const PAUSE_WAIT_MS = 1500;
/** A clip that has got less far than this, in seconds, since a pause was asked has not moved. */
const STILL_SEC = 0.3;

/** A player at one moment: which one, where its clip has got to, and how many times players have reported. */
export interface PlayerMoment {
  name: string;
  atSec: number;
  reports: number;
}

/**
 * Whether a pause is taken as done without the player having said so. A clip that had stopped to load
 * does not always report that it paused, and the studio must never be left believing a frozen clip is
 * playing. So PAUSE_WAIT_MS after a pause was asked it is taken as done, but only when it is still
 * the same player, it still counts as playing, it has not moved, and no player has reported anything
 * since: a player that has reported (paused, or playing again because it was asked to) is believed
 * as it is.
 */
export function pauseTakenAsDone(asked: PlayerMoment, now: PlayerMoment & { play: WatchPlayState }): boolean {
  return now.name === asked.name && now.play === 'playing' && now.reports === asked.reports && Math.abs(now.atSec - asked.atSec) < STILL_SEC;
}

/** What the page asks of a clip's player (player.ts makes the real one). */
export type WatchPlayer = Pick<PlayerHandle, 'play' | 'pause' | 'seek' | 'atSec'>;

/** What the watch page needs of the browser: the real thing from Watch.tsx, a stand-in in the tests. */
export interface WatchPageHost {
  /** This page's own address (scheme, host and port). */
  origin: string;
  /** The window that opened this one (the studio), or null when nobody did. */
  opener(): { readonly closed?: boolean; postMessage(message: unknown, targetOrigin: string): void } | null;
  /** Draw this. */
  draw(state: WatchState): void;
  /** The time now, in milliseconds. */
  now(): number;
  /** Do this after so long. What it returns calls it off. */
  after(ms: number, run: () => void): () => void;
}

/** The most that is kept of what was asked of a player that is not up yet. */
const MAX_WAITING = 8;

/**
 * Everything the watch page does, given the browser's events: it does what the studio (the window
 * that opened it) says and nothing else (show this, play, pause, go to a place in the clip), tells the
 * studio what the clip is doing, whether the window has been clicked yet and whether it can be seen,
 * and passes the desk's keys back.
 *
 * It listens only to its opener, from its own address, and speaks only to its opener, at its own
 * address. `hidden` is whether the window could be seen when it loaded.
 */
export function watchPage(host: WatchPageHost, hidden = false) {
  let state = emptyWatch(hidden);
  /** Set when the window is being closed: the last thing the studio hears is that nothing is up. */
  let leaving = false;
  /** The player the page has put up, with the name it was put up under. */
  let up: { name: string; player: WatchPlayer } | null = null;
  /** What the studio asked of a player that is not up yet, in order. */
  const waiting: ((player: WatchPlayer) => void)[] = [];
  /** The studio asked to play before the window had been clicked, when the browser will not start a clip. */
  let playOnTouch = false;
  /** How many times players have reported, to know whether one has since a pause was asked. */
  let reports = 0;
  /** Calls off the check that follows a pause, while one is waiting. */
  let pauseWait: (() => void) | null = null;

  /** Tell the studio something. A studio that has gone is not an error: the picture stays up without it. */
  const say = (message: FromWatch) => {
    if (leaving) return;
    try {
      const studio = host.opener();
      if (studio && !studio.closed) studio.postMessage(message, host.origin);
    } catch {
      // Nothing to do: the studio is told again at the next change.
    }
  };
  const teller = watchTeller(say, host.now);
  const stopPauseWait = () => {
    pauseWait?.();
    pauseWait = null;
  };
  /** The player to ask now: the one that is up, if it is the one that should be. */
  const current = () => (up && up.name === playerName(state) ? up.player : null);

  /** Take a change in, draw it, and tell the studio: 'always', or only if something it is told changed. */
  const apply = (action: WatchAction, tell: 'changed' | 'always' = 'changed') => {
    const before = playerName(state);
    state = reduceWatch(state, action);
    if (playerName(state) !== before) {
      // Another player, or none: what was asked of the last one is not passed on to the next.
      waiting.length = 0;
      playOnTouch = false;
      stopPauseWait();
    }
    host.draw(state);
    if (tell === 'always') teller.told(state);
    else teller.changed(state);
  };

  /** Play, pause or go to a place: now, or as soon as the clip's player is up. Nothing for a card. */
  const ask = (run: (player: WatchPlayer) => void) => {
    if (!playerName(state)) return;
    const player = current();
    if (player) run(player);
    else if (waiting.length < MAX_WAITING) waiting.push(run);
  };

  return {
    /** Where the window stands now. */
    state: (): WatchState => state,

    /** The page is up (or was brought back by the browser's Back button): the studio is told so, and where it stands. */
    start(): void {
      leaving = false;
      say({ yapped: 'watch', type: 'ready' });
      teller.told(state);
    },

    /** A window message. Anything not from the studio, at this page's own address, is not listened to. */
    heard(event: { origin: string; source: unknown; data: unknown }): void {
      if (!fromTheOtherEnd(event, { origin: host.origin, other: host.opener() })) return;
      const message = readToWatch(event.data);
      if (!message) {
        // An item this window will not take (nothing in it to draw, an id it cannot be) leaves the last
        // picture up. The studio is told what is up, so it can see that it is not what it sent.
        if (isWatchMessage(event.data) && event.data.type === 'show') teller.told(state);
        return;
      }
      if (message.type === 'show') apply({ type: 'show', item: message.item }, 'always');
      else if (message.type === 'report') teller.told(state);
      else if (message.type === 'cue') {
        stopPauseWait();
        ask((to) => to.seek(message.atSec));
      } else if (message.type === 'play') {
        // Play on a clip that would not play means "try it again": its player is put up afresh.
        if (state.play === 'blocked') apply({ type: 'retry' });
        stopPauseWait();
        playOnTouch = !state.armed;
        ask((to) => to.play());
      } else {
        playOnTouch = false;
        stopPauseWait();
        ask((to) => to.pause());
        const player = current();
        if (!player || state.play !== 'playing') return;
        const asked: PlayerMoment = { name: playerName(state), atSec: player.atSec(), reports };
        pauseWait = host.after(PAUSE_WAIT_MS, () => {
          pauseWait = null;
          const atSec = current()?.atSec() ?? asked.atSec;
          if (pauseTakenAsDone(asked, { name: playerName(state), play: state.play, atSec, reports })) apply({ type: 'player', state: 'paused', atSec }, 'always');
        });
      }
    },

    /** The page put a player up under this name: it is asked whatever was waiting for it. */
    playerUp(name: string, player: WatchPlayer): void {
      // (A player that took so long to come up that another item is on by now is left alone.)
      if (name !== playerName(state)) return;
      up = { name, player };
      for (const run of waiting.splice(0)) run(player);
    },
    /** The page took that player down. */
    playerDown(name: string): void {
      if (up?.name === name) up = null;
    },
    /**
     * What a player reports, by the name it was put up under: one that is being taken down is not
     * listened to. Each thing the player itself does is told, changed or not, since a jump inside a
     * playing clip moves the position.
     */
    fromPlayer(name: string, play: Exclude<WatchPlayState, 'blocked'>, atSec: number): void {
      if (name !== playerName(state)) return;
      reports += 1;
      apply({ type: 'player', state: play, atSec }, play === 'idle' ? 'changed' : 'always');
    },
    /** A player would not play its clip: the item's card goes up instead. */
    playerBlocked(name: string, code?: number): void {
      if (name === playerName(state)) apply({ type: 'blocked', code });
    },

    /**
     * The page was clicked, or a key was pressed in it, and the browser counts it: sound may start
     * here now. The clip that was asked for before the click starts, without being asked twice.
     */
    touched(): void {
      if (state.armed) return;
      const start = playOnTouch && state.play !== 'playing';
      apply({ type: 'armed' });
      if (start) ask((to) => to.play());
      playOnTouch = false;
    },
    /** A key pressed in this window. True when it is one of the desk's and was passed to the studio. */
    key(event: Parameters<typeof forwardedKey>[0]): boolean {
      const key = forwardedKey(event);
      if (!key) return false;
      say({ yapped: 'watch', type: 'key', key });
      return true;
    },
    /** The browser says the window can, or cannot, be seen. */
    seen(nowHidden: boolean): void {
      apply({ type: 'hidden', hidden: nowHidden });
    },
    /** Once a second: while a clip plays the studio is told where it has got to, every HEARTBEAT_MS. */
    beat(): void {
      if (teller.due(state)) apply({ type: 'at', atSec: current()?.atSec() ?? state.atSec }, 'always');
    },
    /**
     * The window is being closed, which stops the clip without the player saying so: the studio is told
     * nothing is up, and nothing after that (the browser still reports the closing window as hidden,
     * which would otherwise be the last word, with the clip still "playing" in it).
     */
    leave(): void {
      stopPauseWait();
      teller.told(emptyWatch(true));
      leaving = true;
    },
  };
}

export type WatchPage = ReturnType<typeof watchPage>;
