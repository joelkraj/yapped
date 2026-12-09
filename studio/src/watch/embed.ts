/**
 * The one thing the watch window ever puts in a frame: YouTube's own player, at an address built here
 * from a video's id. Plain logic, tested in engine/test/studio-watch-embed.test.ts.
 *
 * A link is only ever read for the id in it. The link itself is never framed, so whatever was pasted,
 * nothing but YouTube's player can end up in the frame.
 */

/** A clip to play: a YouTube video, and where in it to start and stop when only a part is wanted. */
export interface WatchEmbed {
  provider: 'youtube';
  videoId: string;
  startSec?: number;
  endSec?: number;
}

/** Where the player is framed from: YouTube's own address for players that set no cookies until played. */
export const YOUTUBE_PLAYER_HOST = 'https://www.youtube-nocookie.com';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
/** The longest position taken: twelve hours. */
const MAX_SEC = 12 * 3600;

/** A YouTube video id: eleven letters, digits, dashes or underscores. */
export const isVideoId = (value: unknown): value is string => typeof value === 'string' && VIDEO_ID.test(value);

const LONG_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);
const SHORT_HOSTS = new Set(['youtu.be', 'www.youtu.be']);
/** The addresses that carry the id as their second part: /shorts/<id>, /embed/<id>, /live/<id>. */
const ID_PATHS = new Set(['shorts', 'embed', 'live']);

/**
 * The video id in a YouTube link, or null for anything else. It takes the four ways YouTube writes a
 * video's address (watch?v=, /shorts/, youtu.be/ and /embed/, plus /live/ for a stream that is over) and
 * refuses every other site and every address that is not a plain web address.
 */
export function videoIdFrom(address: unknown): string | null {
  if (typeof address !== 'string') return null;
  const text = address.trim();
  if (!text || text.length > 2000) return null;
  let url: URL;
  try {
    // A link copied without its "https://" is still a link.
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);
  let id: string | null | undefined = null;
  if (SHORT_HOSTS.has(host)) id = parts.length === 1 ? parts[0] : null;
  else if (LONG_HOSTS.has(host)) {
    if (parts.length === 1 && parts[0] === 'watch') id = url.searchParams.get('v');
    else if (parts.length === 2 && ID_PATHS.has(parts[0]!)) id = parts[1];
  }
  return isVideoId(id) ? id : null;
}

const seconds = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(MAX_SEC, Math.floor(value)) : undefined);

/** A clip as the watch window takes it: a YouTube id that looks like one, and whole seconds; else null. */
export function readEmbed(raw: unknown): WatchEmbed | null {
  if (!raw || typeof raw !== 'object') return null;
  const given = raw as Record<string, unknown>;
  if (given.provider !== 'youtube' || !isVideoId(given.videoId)) return null;
  const startSec = seconds(given.startSec);
  const endSec = seconds(given.endSec);
  return {
    provider: 'youtube',
    videoId: given.videoId,
    ...(startSec !== undefined ? { startSec } : {}),
    // An end at or before the start would play nothing.
    ...(endSec !== undefined && endSec > (startSec ?? 0) ? { endSec } : {}),
  };
}

/**
 * The player's address for a clip, or null when the id is not a video id (nothing is framed then).
 * `origin` is the watch page's own address: the player only answers the page that names itself here.
 */
export function youtubeEmbedUrl(embed: { videoId: string; startSec?: number; endSec?: number }, origin: string): string | null {
  const clip = readEmbed({ ...embed, provider: 'youtube' });
  if (!clip) return null;
  const params = new URLSearchParams({ enablejsapi: '1' });
  if (/^https?:\/\/[^/?#\s]+$/.test(origin)) params.set('origin', origin);
  if (clip.startSec !== undefined) params.set('start', String(clip.startSec));
  if (clip.endSec !== undefined) params.set('end', String(clip.endSec));
  // Suggestions at the end stay on the clip's own channel, and the clip plays in the page, never full screen.
  params.set('rel', '0');
  params.set('playsinline', '1');
  return `${YOUTUBE_PLAYER_HOST}/embed/${clip.videoId}?${params}`;
}

/** The video's own page on YouTube, for opening a clip that will not play here; null for a bad id. */
export function youtubeWatchUrl(videoId: string, startSec?: number): string | null {
  if (!isVideoId(videoId)) return null;
  const start = seconds(startSec);
  return `https://www.youtube.com/watch?v=${videoId}${start !== undefined ? `&t=${start}s` : ''}`;
}
