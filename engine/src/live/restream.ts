import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import WebSocket from 'ws';
import { defaultPort, projectsDir } from '../config.js';
import { env } from '../env.js';
import { UserError } from '../http-util.js';
import type { ChatMessage } from './chat.js';

/**
 * The chat of a stream that goes out through Restream, read as it is written.
 *
 * Restream sends one stream to many places (Twitch, YouTube, Kick, Facebook and others) and gathers
 * their chats into one feed: a WebSocket that pushes each message the moment it is written, with the
 * place it came from. This reads that feed, so the cohost hears every chat as one room. Nothing is
 * polled and nothing is rationed, unlike reading YouTube's chat directly.
 *
 * It needs a Restream app (RESTREAM_CLIENT_ID and RESTREAM_CLIENT_SECRET in `.env`, with this
 * engine's `/restream/callback` as its redirect address) and the creator signing in once. The sign-in
 * gives a token good for an hour and another good for a year that renews it; both are kept in the
 * projects folder, which never leaves this machine.
 *
 * TikTok is not among the places Restream's documentation lists, and Restream itself says its TikTok
 * chat does not always come through. Whatever it does send is read the same way as the rest.
 */

const LOGIN = 'https://api.restream.io/login';
const TOKEN = 'https://api.restream.io/oauth/token';
const FEED = 'wss://chat.api.restream.io/ws';
/** The feed says it is alive about every 45 seconds; a minute of nothing means it is not. */
const SILENT_FOR_MS = 60_000;

const tokenFile = () => path.join(projectsDir, '_secrets', 'restream.json');

interface Tokens {
  access: string;
  refresh: string;
  /** When the access token stops working, and the refresh token (epoch ms). */
  accessUntil: number;
  refreshUntil: number;
}

type Post = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
const post: Post = (url, init) => fetch(url, init) as unknown as ReturnType<Post>;

const app = () => {
  const id = env('RESTREAM_CLIENT_ID');
  const secret = env('RESTREAM_CLIENT_SECRET');
  return id && secret ? { id, secret } : null;
};
/** Where Restream sends the creator back after they sign in. It has to be the address registered on the Restream app, to the letter. */
export const restreamRedirect = () => env('RESTREAM_REDIRECT_URI') ?? `http://localhost:${defaultPort}/restream/callback`;

async function load(): Promise<Tokens | null> {
  try {
    return JSON.parse(await fsp.readFile(tokenFile(), 'utf8')) as Tokens;
  } catch {
    return null;
  }
}
async function save(tokens: Tokens) {
  await fsp.mkdir(path.dirname(tokenFile()), { recursive: true });
  await fsp.writeFile(tokenFile(), JSON.stringify(tokens, null, 2), { mode: 0o600 });
}

/** Ask Restream for tokens, with a sign-in code or with the token that renews them, and keep what comes back. */
async function grant(fields: Record<string, string>, ask: Post, now: number): Promise<Tokens> {
  const keys = app();
  if (!keys) throw new UserError('Restream is not set up: add RESTREAM_CLIENT_ID and RESTREAM_CLIENT_SECRET to .env.');
  const res = await ask(TOKEN, {
    method: 'POST',
    // (In the header, as Restream recommends: a secret in a body ends up in logs.)
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${keys.id}:${keys.secret}`).toString('base64')}` },
    body: new URLSearchParams(fields).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; refreshTokenExpiresIn?: number; error?: { message?: string } | string };
  if (!res.ok || !body.access_token || !body.refresh_token) {
    const why = typeof body.error === 'string' ? body.error : body.error?.message;
    throw new UserError(`Restream would not sign in${why ? `: ${why}` : ` (${res.status})`}.`);
  }
  const tokens: Tokens = { access: body.access_token, refresh: body.refresh_token, accessUntil: now + (body.expires_in ?? 3600) * 1000, refreshUntil: now + (body.refreshTokenExpiresIn ?? 31_536_000) * 1000 };
  await save(tokens);
  return tokens;
}

/** Sign-ins that have been started and not finished: the random word each was given, and when. */
const started = new Map<string, number>();

/** Where to send the creator to sign in to Restream. The word in it comes back with them, and proves the sign-in was begun here. */
export function restreamSignIn(now = Date.now()): string {
  const keys = app();
  if (!keys) throw new UserError('Restream is not set up: add RESTREAM_CLIENT_ID and RESTREAM_CLIENT_SECRET to .env.');
  for (const [word, at] of started) if (now - at > 10 * 60_000) started.delete(word);
  const state = crypto.randomBytes(18).toString('base64url');
  started.set(state, now);
  return `${LOGIN}?${new URLSearchParams({ response_type: 'code', client_id: keys.id, redirect_uri: restreamRedirect(), state })}`;
}

/** The creator has come back from Restream with a code. Trade it for tokens. */
export async function restreamSignedIn(code: string, state: string, ask: Post = post, now = Date.now()): Promise<void> {
  const at = started.get(state);
  started.delete(state);
  // (Declined, Restream sends them back with nothing at all.)
  if (!code) throw new UserError('Restream did not sign you in. Start again from the studio.');
  if (!at || now - at > 10 * 60_000) throw new UserError('That sign-in was not started here, or took too long. Start again from the studio.');
  await grant({ grant_type: 'authorization_code', redirect_uri: restreamRedirect(), code }, ask, now);
}

/** One caller at a time: see restreamToken. */
let turn: Promise<unknown> = Promise.resolve();
/**
 * A token the feed will take, renewed if it is about to run out. Null when nobody has signed in, or
 * the sign-in has lapsed. Renewing replaces both tokens and kills the old pair, so callers take turns:
 * two at once could each read the old pair, and the second would then try to renew with a token the
 * first had just made worthless. (That happened in the tests, one run in ten.)
 */
export function restreamToken(ask: Post = post, now = Date.now()): Promise<string | null> {
  const mine = turn.then(async () => {
    const tokens = await load();
    if (!tokens || !app()) return null;
    if (now < tokens.accessUntil - 5 * 60_000) return tokens.access;
    if (now >= tokens.refreshUntil) return null;
    return grant({ grant_type: 'refresh_token', refresh_token: tokens.refresh }, ask, now).then(
      (fresh) => fresh.access,
      () => null,
    );
  });
  turn = mine.catch(() => undefined);
  return mine;
}

/** For the studio: whether Restream can be used, and whether the creator has signed in. */
export async function restreamStatus(now = Date.now()): Promise<{ configured: boolean; connected: boolean; redirect: string }> {
  const tokens = await load();
  return { configured: !!app(), connected: !!app() && !!tokens && now < tokens.refreshUntil, redirect: restreamRedirect() };
}

export async function restreamSignOut(): Promise<void> {
  await fsp.writeFile(tokenFile(), '{}').catch(() => undefined);
}

/** The places a message can come from, by Restream's number for each. */
const PLACES: Record<number, string> = { 2: 'Twitch', 13: 'YouTube', 19: 'Facebook', 20: 'Facebook', 24: 'DLive', 25: 'Discord', 26: 'LinkedIn', 27: 'Trovo', 28: 'X', 29: 'Kick', 33: 'Rumble' };

interface FeedEvent {
  eventSourceId?: number;
  eventTypeId?: number;
  eventPayload?: {
    author?: { displayName?: string; username?: string; name?: string; isChatOwner?: boolean; badges?: { title?: string }[] };
    text?: string;
    bot?: boolean;
    donation?: { amount?: string | number; currencyString?: string };
    giftedTo?: string[];
    liveChatMessageId?: string;
    twitchMessageId?: string;
  };
}

/**
 * One event of the feed as the cohost should hear of it, or null for what is not a person saying
 * something: a bot, the streamer typing in their own chat, a sticker with no words. A place this does
 * not know by number is read the same way: a name and what they wrote.
 */
export function readRestreamEvent(event: FeedEvent, at = Date.now()): (ChatMessage & { id?: string }) | null {
  const p = event.eventPayload;
  if (!p || p.bot === true) return null;
  const who = (p.author?.displayName ?? p.author?.username ?? p.author?.name ?? '').trim().replace(/^@/, '').slice(0, 40);
  if (!who || p.author?.isChatOwner || p.author?.badges?.some((badge) => /broadcaster/i.test(badge.title ?? ''))) return null;
  const text = (p.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const platform = PLACES[event.eventSourceId ?? -1];
  const id = p.liveChatMessageId ?? p.twitchMessageId;
  const out = (gift: string | undefined, say: string) => ({ who, text: say, at, ...(gift ? { gift } : {}), ...(platform ? { platform } : {}), ...(id ? { id } : {}) });
  // Money sent, shown the way the chat shows it: "$5.00", or the amount and the currency.
  const money = p.donation ? (/\d/.test(p.donation.currencyString ?? '') ? p.donation.currencyString! : `${p.donation.amount ?? ''} ${p.donation.currencyString ?? ''}`.trim()) || 'a donation' : undefined;
  switch (event.eventTypeId) {
    case 7:
      return out(money ?? 'a Super Chat', text || '(no message)');
    case 8:
      return out(money ?? 'a Super Sticker', text || '(a sticker, no message)');
    case 23:
      return out('a membership milestone', text || '(no message)');
    case 28:
      return out('a new membership', text || '(no message)');
    case 29:
      return out('gifted memberships', text || '(no message)');
    case 26:
      return out(p.giftedTo?.length ? `${p.giftedTo.length} gifted subscription${p.giftedTo.length === 1 ? '' : 's'}` : 'a subscription', text || '(no message)');
    default:
      // Anything else with words in it is someone talking; with money on it, someone paying to.
      return text ? out(money, text) : null;
  }
}

/** As much of a socket as the reader needs, so a stand-in can be used to test it. */
export interface FeedSocket {
  on(event: 'message', listener: (data: { toString(): string }) => void): unknown;
  on(event: 'close' | 'error', listener: (...args: unknown[]) => void): unknown;
  terminate(): void;
}

/**
 * Read the Restream chat until told to stop. Each message written from now on goes to `onMessage`.
 * A connection that drops or goes silent is opened again, a little later each time; a token that
 * has run out is renewed on the way. `log` hears what the reader is doing and why it stopped.
 */
export function watchRestreamChat(
  onMessage: (message: ChatMessage) => void,
  options: { token?: () => Promise<string | null>; connect?: (url: string) => FeedSocket; log?: (what: string) => void; now?: () => number; wait?: (ms: number) => Promise<void>; silentForMs?: number } = {},
): { stop(): void; done: Promise<void> } {
  const token = options.token ?? (() => restreamToken());
  const connect = options.connect ?? ((url: string) => new WebSocket(url) as unknown as FeedSocket);
  const log = options.log ?? (() => undefined);
  const now = options.now ?? Date.now;
  const silentFor = options.silentForMs ?? SILENT_FOR_MS;
  let stopped = false;
  let socket: FeedSocket | null = null;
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
  const startedAt = now();
  // The same message can come twice (the feed has no identifier that can be trusted, and it may send
  // the last few again when a connection is reopened): one that has just been passed on is not passed on again.
  const seen: string[] = [];
  const fresh = (key: string) => {
    if (seen.includes(key)) return false;
    seen.push(key);
    if (seen.length > 300) seen.shift();
    return true;
  };
  const places = new Set<string>();

  /** One connection, from opening to closing. Resolves with whether anything was heard on it. */
  const session = (access: string) =>
    new Promise<boolean>((resolve) => {
      let heard = false;
      let over = false;
      const feed = connect(`${FEED}?${new URLSearchParams({ accessToken: access })}`);
      socket = feed;
      let quiet: NodeJS.Timeout | undefined;
      const end = () => {
        if (over) return;
        over = true;
        clearTimeout(quiet);
        socket = null;
        try {
          feed.terminate();
        } catch {
          // already gone
        }
        resolve(heard);
      };
      const alive = () => {
        clearTimeout(quiet);
        quiet = setTimeout(() => {
          log('chat: Restream has gone silent; connecting again');
          end();
        }, silentFor);
        quiet.unref?.();
      };
      alive();
      feed.on('message', (data) => {
        if (over || stopped) return;
        heard = true;
        alive();
        let message: { action?: string; payload?: Record<string, unknown>; timestamp?: number };
        try {
          message = JSON.parse(data.toString()) as typeof message;
        } catch {
          return;
        }
        if (message.action === 'connection_info') {
          const info = message.payload as { eventSourceId?: number; status?: string; reason?: string | null };
          const place = PLACES[info.eventSourceId ?? -1] ?? `a place Restream calls ${info.eventSourceId}`;
          if (info.status === 'connected' && !places.has(place)) {
            places.add(place);
            log(`chat: hearing ${place} through Restream`);
          } else if (info.status === 'error') log(`chat: Restream cannot read ${place}${info.reason ? ` (${info.reason})` : ''}`);
          return;
        }
        if (message.action !== 'event') return;
        const at = message.timestamp ? message.timestamp * 1000 : now();
        // What was written before the reading began was not said to anyone listening now.
        if (at < startedAt - 2000) return;
        const read = readRestreamEvent(message.payload as FeedEvent, at);
        if (!read) return;
        const { id, ...said } = read;
        if (fresh(id ?? `${said.platform ?? ''}|${said.who}|${said.text}|${Math.round(at / 5000)}`)) onMessage(said);
      });
      feed.on('close', end);
      feed.on('error', end);
    });

  const run = async () => {
    let failures = 0;
    while (!stopped) {
      const access = await token().catch(() => null);
      if (!access) return log('chat: not signed in to Restream, so its chat is not being read');
      if (failures === 0) log('chat: connecting to the Restream chat');
      const heard = await session(access);
      if (stopped) return;
      failures = heard ? 1 : failures + 1;
      if (failures >= 8) return log('chat: Restream has refused the connection eight times running; giving up');
      await wait(Math.min(30_000, 1000 * 2 ** failures));
    }
  };
  const done = run().catch((err: unknown) => log(`chat: stopped on an error (${err instanceof Error ? err.message : String(err)})`));
  return {
    stop() {
      stopped = true;
      socket?.terminate();
      wake?.();
    },
    done,
  };
}
