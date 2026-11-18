/**
 * The chat of a YouTube live stream, read as it is written.
 *
 * A stream's chat is where the people watching are: what they say, and the money they send with a
 * message. This reads it through the YouTube Data API (`liveChat/messages`), with an API key from
 * `.env` (YOUTUBE_API_KEY), and hands each message on as who said it, what they said, and what they
 * sent. Only what was written after the reading began: the service gives the last few hundred
 * messages first, and those were not said to anyone who is listening now.
 *
 * Reading costs quota: 5 units a request against 10,000 a day, which is 2,000 requests. At one every
 * eight seconds that is a little under four and a half hours of stream a day, so eight seconds is the
 * least it waits, however often the service says it may ask.
 */

export interface ChatMessage {
  /** Their name as the chat shows it. */
  who: string;
  text: string;
  /** What they sent with it, as the chat shows it ("$5.00"), or what they did ("became a member"). */
  gift?: string;
  /** When it was written (epoch ms). */
  at: number;
  /** Where it was written, when the chat is several chats in one ("Twitch", "Kick"). */
  platform?: string;
}

type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const API = 'https://www.googleapis.com/youtube/v3';
/** The least time between two requests for messages (see the note on quota above). */
export const CHAT_EVERY_MS = 8000;
/** How long to wait before looking again for a chat that is not open yet, and how many times. */
const NOT_LIVE_RETRY_MS = 30_000;
const NOT_LIVE_TRIES = 20;

/** The video a link points at: a watch link, a short link, a /live/ link, or the bare id. Null when it is none of those. */
export function videoIdFrom(link: string): string | null {
  const text = link.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  const id = host === 'youtu.be' ? url.pathname.slice(1).split('/')[0] : host === 'youtube.com' ? (url.searchParams.get('v') ?? /^\/(?:live|shorts|embed)\/([^/?]+)/.exec(url.pathname)?.[1]) : null;
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

interface Item {
  snippet?: {
    type?: string;
    publishedAt?: string;
    displayMessage?: string;
    textMessageDetails?: { messageText?: string };
    superChatDetails?: { amountDisplayString?: string; userComment?: string };
    superStickerDetails?: { amountDisplayString?: string };
    memberMilestoneChatDetails?: { userComment?: string; memberMonth?: number };
    membershipGiftingDetails?: { giftMembershipsCount?: number };
  };
  authorDetails?: { displayName?: string; isChatOwner?: boolean };
}

/**
 * One message of the chat as the cohost should hear of it, or null for what is not a person saying
 * something: a deleted message, a ban, the chat closing, and the stream's own owner typing in it
 * (that is the creator, who is already in the room).
 */
export function readChatItem(item: Item): ChatMessage | null {
  const s = item.snippet;
  const who = item.authorDetails?.displayName?.trim().replace(/^@/, '').slice(0, 40);
  if (!s || !who || item.authorDetails?.isChatOwner) return null;
  const at = s.publishedAt ? new Date(s.publishedAt).getTime() : Date.now();
  const clean = (text?: string) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  switch (s.type) {
    case 'textMessageEvent': {
      const text = clean(s.textMessageDetails?.messageText ?? s.displayMessage);
      return text ? { who, text, at } : null;
    }
    case 'superChatEvent':
      return { who, text: clean(s.superChatDetails?.userComment) || '(no message)', gift: clean(s.superChatDetails?.amountDisplayString) || 'a Super Chat', at };
    case 'superStickerEvent':
      return { who, text: '(a sticker, no message)', gift: clean(s.superStickerDetails?.amountDisplayString) || 'a Super Sticker', at };
    case 'newSponsorEvent':
      return { who, text: '(no message)', gift: 'a new membership', at };
    case 'memberMilestoneChatEvent':
      return { who, text: clean(s.memberMilestoneChatDetails?.userComment) || '(no message)', gift: s.memberMilestoneChatDetails?.memberMonth ? `${s.memberMilestoneChatDetails.memberMonth} months as a member` : 'a membership milestone', at };
    case 'membershipGiftingEvent':
      return { who, text: '(no message)', gift: `${s.membershipGiftingDetails?.giftMembershipsCount ?? 'some'} gifted memberships`, at };
    default:
      return null;
  }
}

/**
 * Read a stream's chat until told to stop, or until the stream ends. `link` is the stream's link or
 * video id. Each message written from now on goes to `onMessage`, oldest first. `log` hears what the
 * reader is doing, in plain words, and why it stopped.
 */
export function watchYouTubeChat(
  link: string,
  key: string,
  onMessage: (message: ChatMessage) => void,
  options: { fetch?: Fetch; log?: (what: string) => void; everyMs?: number; now?: () => number; wait?: (ms: number) => Promise<void> } = {},
): { stop(): void; done: Promise<void> } {
  const get = options.fetch ?? ((url: string) => fetch(url) as unknown as ReturnType<Fetch>);
  const log = options.log ?? (() => undefined);
  const now = options.now ?? Date.now;
  const every = options.everyMs ?? CHAT_EVERY_MS;
  let stopped = false;
  let wake: (() => void) | null = null;
  const wait =
    options.wait ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      }));
  const ask = async (path: string, params: Record<string, string>) => {
    const res = await get(`${API}/${path}?${new URLSearchParams({ ...params, key })}`);
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const error = (body.error ?? {}) as { message?: string; errors?: { reason?: string }[] };
      throw Object.assign(new Error(error.message ?? `YouTube answered ${res.status}`), { status: res.status, reason: error.errors?.[0]?.reason ?? '' });
    }
    return body;
  };

  const run = async () => {
    const video = videoIdFrom(link);
    if (!video) return log('chat: that is not a YouTube link or video id');
    const startedAt = now();
    // The chat of a stream that has not gone live yet has no id: look again for ten minutes.
    let chat = '';
    for (let tries = 0; !chat && !stopped && tries < NOT_LIVE_TRIES; tries++) {
      try {
        const found = (await ask('videos', { part: 'liveStreamingDetails', id: video })) as { items?: { liveStreamingDetails?: { activeLiveChatId?: string } }[] };
        if (!found.items?.length) return log('chat: YouTube has no video with that id');
        chat = found.items[0]!.liveStreamingDetails?.activeLiveChatId ?? '';
      } catch (err) {
        const failure = err as { status?: number; message?: string };
        if (failure.status === 400 || failure.status === 403) return log(`chat: YouTube refused the key (${failure.message})`);
        log(`chat: could not reach YouTube (${failure.message}); trying again`);
      }
      if (!chat && !stopped) {
        if (tries === 0) log('chat: that video has no open chat yet; waiting for the stream to go live');
        await wait(NOT_LIVE_RETRY_MS);
      }
    }
    if (stopped) return;
    if (!chat) return log('chat: the stream never went live; not reading its chat');
    log('chat: reading the stream\'s chat');
    let page = '';
    let failures = 0;
    while (!stopped) {
      let pause = every;
      try {
        const body = (await ask('liveChat/messages', { liveChatId: chat, part: 'snippet,authorDetails', maxResults: '200', ...(page ? { pageToken: page } : {}) })) as {
          items?: Item[];
          nextPageToken?: string;
          pollingIntervalMillis?: number;
          offlineAt?: string;
        };
        failures = 0;
        page = body.nextPageToken ?? page;
        for (const item of body.items ?? []) {
          if (item.snippet?.type === 'chatEndedEvent') return log('chat: the chat has closed');
          const message = readChatItem(item);
          // What was in the chat before the reading began was not said to anyone listening now.
          if (message && message.at >= startedAt - 2000 && !stopped) onMessage(message);
        }
        if (body.offlineAt) return log('chat: the stream has ended');
        pause = Math.max(every, body.pollingIntervalMillis ?? 0);
      } catch (err) {
        const failure = err as { status?: number; reason?: string; message?: string };
        if (failure.reason === 'quotaExceeded' || failure.reason === 'dailyLimitExceeded') return log('chat: today\'s YouTube quota is used up; the chat is not being read any more');
        if (failure.reason === 'liveChatEnded' || failure.reason === 'liveChatNotFound' || failure.status === 404) return log('chat: the chat has closed');
        if (failure.status === 403 || failure.status === 400) return log(`chat: YouTube refused (${failure.message})`);
        failures += 1;
        if (failures >= 6) return log(`chat: YouTube has not answered six times running (${failure.message}); giving up`);
        // A slip of the network: wait longer each time, and carry on from the same place.
        pause = Math.min(60_000, every * 2 ** failures);
      }
      await wait(pause);
    }
  };
  const done = run().catch((err: unknown) => log(`chat: stopped on an error (${err instanceof Error ? err.message : String(err)})`));
  return {
    stop() {
      stopped = true;
      wake?.();
    },
    done,
  };
}

/**
 * Which chat messages are put in front of the cohost as they come. Everything is remembered; only
 * some of it is worth a moment of the cohost's attention, and a busy chat would otherwise be all it
 * ever heard. Money always is. A line with its name in it is, a few seconds apart. Anything else, one
 * every so often.
 */
export function chatGate(cohostName: string, gaps = { named: 6000, other: 20_000 }) {
  let lastAt = 0;
  const named = new RegExp(`\\b${cohostName.replace(/[^a-z0-9]/gi, '')}\\b`, 'i');
  return (message: { text: string; gift?: string }, at = Date.now()): boolean => {
    if (message.gift) return true;
    const gap = named.test(message.text) ? gaps.named : gaps.other;
    if (at - lastAt < gap) return false;
    lastAt = at;
    return true;
  };
}
