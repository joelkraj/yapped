import type { WatchEmbed } from './embed';
import type { WatchItem, WatchPlayState, WatchReport } from './protocol';

/**
 * What the watch window knows and draws, worked out in plain functions (tested in
 * engine/test/studio-watch-protocol.test.ts). The page itself is in Watch.tsx.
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
}

export const emptyWatch = (hidden = false): WatchState => ({ item: null, play: 'idle', atSec: 0, code: null, armed: false, hidden });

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

/** What makes a player its own: the item and its clip. A change in either is another player; '' for a card. */
export const clipKey = (item: WatchItem | null): string => (item?.embed ? `${item.id}:${item.embed.videoId}:${item.embed.startSec ?? 0}:${item.embed.endSec ?? 0}` : '');
const position = (atSec: number) => (Number.isFinite(atSec) && atSec > 0 ? Math.round(atSec * 10) / 10 : 0);

export function reduceWatch(state: WatchState, action: WatchAction): WatchState {
  switch (action.type) {
    case 'show': {
      const { item } = action;
      // The same item sent again (the studio was reloaded, or its picture arrived) changes nothing
      // that is playing.
      if (JSON.stringify(item) === JSON.stringify(state.item)) return state;
      if (item && state.item && item.id === state.item.id && clipKey(item) === clipKey(state.item)) return { ...state, item };
      return { ...state, item, play: 'idle', atSec: 0, code: null };
    }
    case 'player':
      // A card has no player, and a blocked clip's player is gone: anything late from one is dropped.
      if (!state.item?.embed || state.play === 'blocked') return state;
      return { ...state, play: action.state, atSec: position(action.atSec), code: null };
    case 'blocked':
      if (!state.item?.embed) return state;
      return { ...state, play: 'blocked', code: typeof action.code === 'number' && Number.isInteger(action.code) ? action.code : null };
    case 'retry':
      return state.play === 'blocked' && state.item?.embed ? { ...state, play: 'idle', atSec: 0, code: null } : state;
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
  /** How much there is to read, which sets the size of the type. */
  size: 'short' | 'medium' | 'long';
}

const LABELS: Record<WatchItem['kind'], string> = { video: 'Video', post: 'Post', headline: 'Headline', topic: 'Topic' };
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function cardOf(item: WatchItem): WatchCard {
  const text = item.text ?? null;
  // A pasted post is often titled with its own first words: they are not drawn twice.
  const stem = item.title.replace(/(\.\.\.|…)$/, '').trim().toLowerCase();
  const repeated = !!text && !!stem && text.toLowerCase().startsWith(stem);
  const author = item.author ?? null;
  const via = item.via ? `via ${item.via}` : null;
  const source = item.source && !(item.via && same(item.source, item.via)) && !(author && same(item.source, author)) ? item.source : null;
  const length = (text ?? item.title).length;
  return {
    label: LABELS[item.kind],
    title: item.title && !repeated ? item.title : null,
    text,
    author,
    via,
    source,
    picture: item.pictureDataUrl ?? null,
    size: length <= 140 ? 'short' : length <= 320 ? 'medium' : 'long',
  };
}

/** The one line a card carries when its clip would not play, so viewers still see what it is. */
export const BLOCKED_LINE = 'This one cannot be played here';
/** What the window says until it has been clicked. */
export const ARM_LINE = 'Click once to arm sound';

export type WatchView =
  | { screen: 'slate'; arm: boolean }
  /** `clip` names this item's player: the page makes a new player whenever it changes. */
  | { screen: 'player'; arm: boolean; clip: string; embed: WatchEmbed }
  | { screen: 'card'; arm: boolean; card: WatchCard; line: string | null };

/** What the window draws: the slate, YouTube's player, or a card. */
export function watchView(state: WatchState): WatchView {
  const arm = !state.armed;
  const { item } = state;
  if (!item) return { screen: 'slate', arm };
  if (item.embed && state.play !== 'blocked') return { screen: 'player', arm, clip: clipKey(item), embed: item.embed };
  return { screen: 'card', arm, card: cardOf(item), line: state.play === 'blocked' ? BLOCKED_LINE : null };
}
