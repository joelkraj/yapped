import { YOUTUBE_PLAYER_HOST, youtubeEmbedUrl, type WatchEmbed } from './embed';
import type { WatchPlayState } from './protocol';

/**
 * YouTube's own player in the watch window, driven through YouTube's published player script (the
 * "IFrame Player API"). The frame is made here, at the address embed.ts builds and no other, and is
 * allowed two things only: to start playing when asked, and to play protected videos.
 *
 * What the player reports is turned into the watch window's own words: playing, paused, ended, or
 * blocked with the player's error number. Loading (buffering) is not a change: a clip that stops to
 * load is still the clip that was playing.
 */

/** What the watch page asks of a player. */
export interface PlayerHandle {
  play(): void;
  pause(): void;
  /** Go to a place in the clip. YouTube starts playing from there unless the clip was paused. */
  seek(atSec: number): void;
  /** Seconds into the clip now; 0 before it has started. */
  atSec(): number;
  /** Take the player down. Nothing is heard from it afterwards. */
  destroy(): void;
}

export interface PlayerEvents {
  onState(state: Exclude<WatchPlayState, 'blocked'>, atSec: number): void;
  /** The clip will not play here. `code` is the player's own error number, when it gave one. */
  onBlocked(code?: number): void;
}

/**
 * The player's errors, by its own numbers: 2 a bad address, 5 the browser cannot play it, 100 removed
 * or private, 101 and 150 the owner does not allow playing it on other sites, 153 the player could not
 * tell which page was asking.
 */
export const BLOCK_CODES = [2, 5, 100, 101, 150, 153] as const;

/** The player's state numbers in the watch window's words; null for one that changes nothing (3, loading). */
export function playStateOf(data: unknown): Exclude<WatchPlayState, 'blocked'> | null {
  if (data === 1) return 'playing';
  if (data === 2) return 'paused';
  if (data === 0) return 'ended';
  // Not started yet (-1), or loaded and waiting (5).
  if (data === -1 || data === 5) return 'idle';
  return null;
}

/** The number to report for a player error: its own when it is a whole number, else none. */
export const blockCodeOf = (data: unknown): number | undefined => (typeof data === 'number' && Number.isInteger(data) ? data : undefined);

/** How long the player script, and then the player, are given to answer before the clip counts as blocked. */
const SCRIPT_WAIT_MS = 15_000;
const READY_WAIT_MS = 20_000;
const SCRIPT_URL = 'https://www.youtube.com/iframe_api';

/** The few things used of YouTube's player object. */
interface YtPlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  destroy(): void;
}
interface YtApi {
  Player: new (
    frame: HTMLIFrameElement,
    options: { host: string; events: { onReady: () => void; onStateChange: (event: { data: unknown }) => void; onError: (event: { data: unknown }) => void } },
  ) => YtPlayer;
}
type YtWindow = { YT?: Partial<YtApi>; onYouTubeIframeAPIReady?: () => void };

let script: Promise<YtApi> | null = null;

/** YouTube's player script, loaded once. A load that failed is tried again for the next clip. */
function playerScript(): Promise<YtApi> {
  script ??= new Promise<YtApi>((resolve, reject) => {
    const page = window as unknown as YtWindow;
    const loaded = () => (typeof page.YT?.Player === 'function' ? (page.YT as YtApi) : null);
    const already = loaded();
    if (already) return resolve(already);
    const before = page.onYouTubeIframeAPIReady;
    page.onYouTubeIframeAPIReady = () => {
      before?.();
      const api = loaded();
      if (api) resolve(api);
      else reject(new Error('The YouTube player script loaded without a player.'));
    };
    const tag = document.createElement('script');
    tag.src = SCRIPT_URL;
    tag.async = true;
    tag.onerror = () => reject(new Error('The YouTube player script did not load.'));
    document.head.appendChild(tag);
    setTimeout(() => reject(new Error('The YouTube player script did not answer.')), SCRIPT_WAIT_MS);
  }).catch((err: unknown) => {
    script = null;
    throw err;
  });
  return script;
}

/** Put the player for `embed` in `box` (an empty element the page keeps for it) and report what it does. */
export function mountPlayer(box: HTMLElement, embed: WatchEmbed, origin: string, events: PlayerEvents): PlayerHandle {
  const address = youtubeEmbedUrl(embed, origin);
  let player: YtPlayer | null = null;
  let ready = false;
  let gone = false;
  let frame: HTMLIFrameElement | null = null;
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  /** What was asked before the player could answer; done in order once it can. */
  const waiting: (() => void)[] = [];
  const blocked = (code?: number) => {
    if (!gone) events.onBlocked(code);
  };
  const atSec = () => {
    try {
      const at = ready ? player?.getCurrentTime() : 0;
      return typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : 0;
    } catch {
      return 0;
    }
  };
  const when = (run: () => void) => {
    if (gone) return;
    if (ready) run();
    else if (waiting.length < 8) waiting.push(run);
  };

  if (!address) {
    // Not a video id: nothing is framed.
    setTimeout(() => blocked(2), 0);
  } else {
    frame = document.createElement('iframe');
    frame.src = address;
    frame.allow = 'autoplay; encrypted-media';
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.title = 'YouTube video player';
    box.replaceChildren(frame);
    const made = frame;
    playerScript().then(
      (api) => {
        if (gone) return;
        readyTimer = setTimeout(() => !ready && blocked(), READY_WAIT_MS);
        player = new api.Player(made, {
          host: YOUTUBE_PLAYER_HOST,
          events: {
            onReady: () => {
              if (gone) return;
              ready = true;
              for (const run of waiting.splice(0)) run();
            },
            onStateChange: (event) => {
              const state = playStateOf(event?.data);
              if (!gone && state) events.onState(state, atSec());
            },
            onError: (event) => blocked(blockCodeOf(event?.data)),
          },
        });
      },
      () => blocked(),
    );
  }

  return {
    play: () => when(() => player?.playVideo()),
    pause: () => when(() => player?.pauseVideo()),
    seek: (to) => when(() => player?.seekTo(Math.max(0, to), true)),
    atSec,
    destroy() {
      gone = true;
      waiting.length = 0;
      if (readyTimer) clearTimeout(readyTimer);
      try {
        player?.destroy();
      } catch {
        // The frame is taken out below either way.
      }
      frame?.remove();
    },
  };
}
