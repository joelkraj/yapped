import { readEmbed, type WatchEmbed } from './embed';

/**
 * What the studio and the watch window say to each other. The watch window is a page of its own on the
 * studio's address (watch.html), opened by the studio; the two talk by window messages and nothing else.
 * Plain logic, tested in engine/test/studio-watch-protocol.test.ts.
 *
 * Everything that arrives is read field by field here: a message that is not exactly one of these is
 * ignored, and an item only ever carries words to draw, a YouTube video id, or a picture handed over as
 * a data address. The watch window is what viewers see, so nothing private is ever part of an item.
 */

export type WatchItemKind = 'video' | 'post' | 'headline' | 'topic';

/** One thing to show in the watch window. Every field is public: it is drawn for viewers as it is. */
export interface WatchItem {
  id: string;
  kind: WatchItemKind;
  title: string;
  /** Where it is from, as viewers read it: a channel, a site. */
  source: string;
  /** A post's own words, or the creator's own note. */
  text?: string;
  /** Who wrote a post: a name or a handle. */
  author?: string;
  /** Where a post was posted: "X", "TikTok", "Reddit". */
  via?: string;
  /** A clip for YouTube's player. Without one the item is drawn as a card. */
  embed?: WatchEmbed;
  /** A screenshot the studio hands over, as a data address (data:image/...). Never a web address. */
  pictureDataUrl?: string;
}

/**
 * What the clip is doing. idle: nothing has been played yet (and every card); blocked: the player would
 * not play it, and the item's card is up instead.
 */
export type WatchPlayState = 'idle' | 'playing' | 'paused' | 'ended' | 'blocked';

/** The keys the watch window passes back to the studio, so the desk's keys work from either window. */
export type WatchKey = 'Space' | 'ArrowRight' | 'ArrowLeft' | 'L' | 'S' | 'C';

/** From the studio to the watch window. */
export type ToWatch =
  | { yapped: 'watch'; type: 'show'; item: WatchItem | null }
  | { yapped: 'watch'; type: 'cue'; atSec: number }
  | { yapped: 'watch'; type: 'play' }
  | { yapped: 'watch'; type: 'pause' }
  /** "Say where you stand": asked by a studio that was reloaded and found its watch window still open. */
  | { yapped: 'watch'; type: 'report' };

/** Where the watch window stands: sent on every change, and every five seconds while a clip plays. */
export interface WatchReport {
  yapped: 'watch';
  type: 'state';
  state: WatchPlayState;
  /** The item that is up, or null for the empty slate. */
  itemId: string | null;
  /** Seconds into the clip. */
  atSec: number;
  /** The player's own error number, when it is blocked and the player gave one. */
  code?: number;
  /** Whether the window has been clicked: until it has, the browser may refuse to start sound in it. */
  armed: boolean;
  /** Whether the browser says the window cannot be seen (minimised, or covered): OBS may freeze it then. */
  hidden: boolean;
}

/** From the watch window to the studio. */
export type FromWatch = { yapped: 'watch'; type: 'ready' } | WatchReport | { yapped: 'watch'; type: 'key'; key: WatchKey };

const ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const KINDS = new Set<WatchItemKind>(['video', 'post', 'headline', 'topic']);
const STATES = new Set<WatchPlayState>(['idle', 'playing', 'paused', 'ended', 'blocked']);
const KEYS = new Set<WatchKey>(['Space', 'ArrowRight', 'ArrowLeft', 'L', 'S', 'C']);
/** A screenshot as a data address; anything larger than this many characters is left out. */
const PICTURE = /^data:image\/(png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/;
const MAX_PICTURE_CHARS = 16_000_000;

const line = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
/** A post's words keep their own line breaks (two in a row at most); everything else is one line. */
const words = (value: unknown, max: number): string =>
  typeof value === 'string'
    ? value
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
        .replace(/[^\S\n]+/g, ' ')
        .replace(/ ?\n ?/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .slice(0, max)
    : '';

/** Whether this is a message of the watch window's at all: every one is marked yapped: 'watch'. */
export function isWatchMessage(data: unknown): data is { yapped: 'watch'; type: string } {
  if (!data || typeof data !== 'object') return false;
  const given = data as Record<string, unknown>;
  return given.yapped === 'watch' && typeof given.type === 'string';
}

/**
 * An item as the watch window takes it, or null when it is not one. Words are cut to their length, a
 * clip must be a YouTube id, and a picture that is not a data address of an image is dropped (the item
 * is then drawn as a plain card).
 */
export function readWatchItem(raw: unknown): WatchItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const given = raw as Record<string, unknown>;
  if (typeof given.id !== 'string' || !ITEM_ID.test(given.id)) return null;
  if (!KINDS.has(given.kind as WatchItemKind)) return null;
  const title = line(given.title, 120);
  const source = line(given.source, 60);
  const text = words(given.text, 600);
  const author = line(given.author, 60);
  const via = line(given.via, 20);
  const embed = readEmbed(given.embed);
  const picture = typeof given.pictureDataUrl === 'string' && given.pictureDataUrl.length <= MAX_PICTURE_CHARS && PICTURE.test(given.pictureDataUrl) ? given.pictureDataUrl : '';
  // Something has to be there to draw.
  if (!title && !text && !embed && !picture) return null;
  return {
    id: given.id,
    kind: given.kind as WatchItemKind,
    title,
    source,
    ...(text ? { text } : {}),
    ...(author ? { author } : {}),
    ...(via ? { via } : {}),
    ...(embed ? { embed } : {}),
    ...(picture ? { pictureDataUrl: picture } : {}),
  };
}

/** A message from the studio, checked and cleaned, or null for anything else. */
export function readToWatch(data: unknown): ToWatch | null {
  if (!isWatchMessage(data)) return null;
  const given = data as Record<string, unknown>;
  switch (given.type) {
    case 'show': {
      if (given.item === null) return { yapped: 'watch', type: 'show', item: null };
      const item = readWatchItem(given.item);
      return item ? { yapped: 'watch', type: 'show', item } : null;
    }
    case 'cue':
      return typeof given.atSec === 'number' && Number.isFinite(given.atSec) && given.atSec >= 0 ? { yapped: 'watch', type: 'cue', atSec: given.atSec } : null;
    case 'play':
    case 'pause':
    case 'report':
      return { yapped: 'watch', type: given.type };
    default:
      return null;
  }
}

/** A message from the watch window, checked, or null for anything else. */
export function readFromWatch(data: unknown): FromWatch | null {
  if (!isWatchMessage(data)) return null;
  const given = data as Record<string, unknown>;
  switch (given.type) {
    case 'ready':
      return { yapped: 'watch', type: 'ready' };
    case 'key':
      return KEYS.has(given.key as WatchKey) ? { yapped: 'watch', type: 'key', key: given.key as WatchKey } : null;
    case 'state': {
      if (!STATES.has(given.state as WatchPlayState)) return null;
      if (given.itemId !== null && (typeof given.itemId !== 'string' || !ITEM_ID.test(given.itemId))) return null;
      if (typeof given.atSec !== 'number' || !Number.isFinite(given.atSec) || given.atSec < 0) return null;
      if (typeof given.armed !== 'boolean' || typeof given.hidden !== 'boolean') return null;
      const code = typeof given.code === 'number' && Number.isInteger(given.code) ? given.code : undefined;
      return {
        yapped: 'watch',
        type: 'state',
        state: given.state as WatchPlayState,
        itemId: given.itemId,
        atSec: given.atSec,
        ...(code !== undefined ? { code } : {}),
        armed: given.armed,
        hidden: given.hidden,
      };
    }
    default:
      return null;
  }
}

/**
 * Whether a window message may be listened to: only one from this same address, sent by the one window
 * on the other end (the watch window listens to its opener; the studio to the window it opened).
 */
export function fromTheOtherEnd(event: { origin: string; source: unknown }, mine: { origin: string; other: unknown }): boolean {
  return !!mine.other && event.source === mine.other && event.origin === mine.origin;
}

/**
 * The key to pass back to the studio for a key pressed in the watch window, or null. Only the desk's
 * six keys, only on their own (nothing with Ctrl, Alt, Shift or the Windows key held), and a held key
 * counts once.
 */
export function forwardedKey(event: { key: string; code?: string; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean; shiftKey?: boolean; repeat?: boolean }): WatchKey | null {
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.repeat) return null;
  if (event.key === ' ' || event.key === 'Spacebar' || event.code === 'Space') return 'Space';
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') return event.key;
  const letter = typeof event.key === 'string' && event.key.length === 1 ? event.key.toUpperCase() : '';
  return letter === 'L' || letter === 'S' || letter === 'C' ? letter : null;
}

/** Why a clip was blocked, as one plain sentence for the desk, from the player's error number. */
export function blockedWhy(code: number | undefined): string {
  if (code === 101 || code === 150) return 'Its owner does not let it play on other sites. Open it on YouTube instead.';
  if (code === 100) return 'YouTube says this video was removed or is private.';
  if (code === 153) return 'YouTube could not tell which page was asking for it. Try opening the studio at its localhost address instead of 127.0.0.1.';
  if (code === 2) return 'YouTube did not accept this video address.';
  if (code === 5) return 'The browser could not play this video.';
  // No number at all: the player itself never came up. Any other number is YouTube refusing the video.
  if (code === undefined) return 'The YouTube player did not load. Check the internet connection, or open it on YouTube instead.';
  return `YouTube would not play this video here (its error ${code}). Open it on YouTube instead.`;
}
