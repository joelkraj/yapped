import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-restream-'));
process.env.RESTREAM_CLIENT_ID = 'app-id';
process.env.RESTREAM_CLIENT_SECRET = 'app-secret';
const { readRestreamEvent, restreamSignIn, restreamSignedIn, restreamStatus, restreamToken, watchRestreamChat } = await import('../src/live/restream.js');

test('an event of the feed is who said it, what they said, where, and what they sent', () => {
  const at = 1_800_000_000_000;
  assert.deepEqual(readRestreamEvent({ eventSourceId: 2, eventTypeId: 4, eventPayload: { author: { displayName: 'LeetGamer5', name: 'leetgamer5' }, text: ' yo  I am back ', twitchMessageId: 'tw1' } }, at), {
    who: 'LeetGamer5',
    text: 'yo I am back',
    at,
    platform: 'Twitch',
    id: 'tw1',
  });
  assert.deepEqual(readRestreamEvent({ eventSourceId: 13, eventTypeId: 7, eventPayload: { author: { displayName: 'bigdonor' }, text: 'play the bunker one', donation: { amount: '5.00', currencyString: '$5.00', tier: 2 } as never } }, at), {
    who: 'bigdonor',
    text: 'play the bunker one',
    at,
    gift: '$5.00',
    platform: 'YouTube',
  });
  assert.equal(readRestreamEvent({ eventSourceId: 13, eventTypeId: 7, eventPayload: { author: { displayName: 'd' }, donation: { amount: '5', currencyString: 'EUR' } } }, at)!.gift, '5 EUR');
  assert.equal(readRestreamEvent({ eventSourceId: 29, eventTypeId: 25, eventPayload: { author: { username: 'kickfan' }, text: 'hello' } }, at)!.platform, 'Kick');
  assert.equal(readRestreamEvent({ eventSourceId: 29, eventTypeId: 26, eventPayload: { author: { username: 'kickfan' }, giftedTo: ['a', 'b'] } }, at)!.gift, '2 gifted subscriptions');
  assert.equal(readRestreamEvent({ eventSourceId: 13, eventTypeId: 28, eventPayload: { author: { displayName: 'nana' } } }, at)!.gift, 'a new membership');
  // A place this does not know by number (TikTok, when Restream sends it) is still someone talking.
  assert.deepEqual(readRestreamEvent({ eventSourceId: 99, eventTypeId: 77, eventPayload: { author: { name: 'tiktokfan' }, text: 'hi from tiktok' } }, at), { who: 'tiktokfan', text: 'hi from tiktok', at });
  // Not a person saying something: a bot, the streamer in their own chat, a sticker with no words.
  assert.equal(readRestreamEvent({ eventSourceId: 2, eventTypeId: 4, eventPayload: { author: { displayName: 'Nightbot' }, text: 'follow!', bot: true } }, at), null);
  assert.equal(readRestreamEvent({ eventSourceId: 13, eventTypeId: 5, eventPayload: { author: { displayName: 'Joel', isChatOwner: true }, text: 'hello chat' } }, at), null);
  assert.equal(readRestreamEvent({ eventSourceId: 2, eventTypeId: 4, eventPayload: { author: { displayName: 'Joel', badges: [{ title: 'Broadcaster' }] }, text: 'hello chat' } }, at), null);
  assert.equal(readRestreamEvent({ eventSourceId: 20, eventTypeId: 14, eventPayload: { author: { displayName: 'fb' } } }, at), null);
});

/** A stand-in for Restream's token endpoint: records what was asked and answers from a list. */
function tokens(answers: { status?: number; body: unknown }[]) {
  const asked: { url: string; headers: Record<string, string>; body: URLSearchParams }[] = [];
  const post = async (url: string, init: { headers: Record<string, string>; body: string }) => {
    asked.push({ url, headers: init.headers, body: new URLSearchParams(init.body) });
    const answer = answers.shift()!;
    return { ok: (answer.status ?? 200) < 300, status: answer.status ?? 200, json: async () => answer.body };
  };
  return { post: post as never, asked };
}

test('signing in trades the code for tokens, and a token about to run out is renewed once', async () => {
  const t0 = 1_800_000_000_000;
  assert.deepEqual(await restreamStatus(t0), { configured: true, connected: false, redirect: 'http://localhost:4747/restream/callback' });
  const link = new URL(restreamSignIn(t0));
  assert.equal(link.origin + link.pathname, 'https://api.restream.io/login');
  assert.equal(link.searchParams.get('client_id'), 'app-id');
  assert.equal(link.searchParams.get('redirect_uri'), 'http://localhost:4747/restream/callback');
  const state = link.searchParams.get('state')!;
  // A sign-in that was not begun here, or that was declined, is turned away.
  await assert.rejects(restreamSignedIn('code', 'not-the-word', tokens([]).post, t0), /not started here/);
  await assert.rejects(restreamSignedIn('', state, tokens([]).post, t0), /did not sign you in/);
  const again = new URL(restreamSignIn(t0)).searchParams.get('state')!;
  const first = tokens([{ body: { access_token: 'a1', refresh_token: 'r1', expires_in: 3600, refreshTokenExpiresIn: 31_536_000 } }]);
  await restreamSignedIn('the-code', again, first.post, t0);
  assert.equal(first.asked[0]!.url, 'https://api.restream.io/oauth/token');
  assert.equal(first.asked[0]!.body.get('grant_type'), 'authorization_code');
  assert.equal(first.asked[0]!.body.get('code'), 'the-code');
  assert.equal(first.asked[0]!.body.get('client_secret'), null); // the secret travels in the header
  assert.equal(first.asked[0]!.headers.authorization, `Basic ${Buffer.from('app-id:app-secret').toString('base64')}`);
  assert.equal((await restreamStatus(t0)).connected, true);
  // The same word cannot be used twice.
  await assert.rejects(restreamSignedIn('the-code', again, tokens([]).post, t0), /not started here/);

  assert.equal(await restreamToken(tokens([]).post, t0 + 60_000), 'a1'); // still good: nothing is asked
  const renew = tokens([{ body: { access_token: 'a2', refresh_token: 'r2', expires_in: 3600 } }]);
  const [one, two] = await Promise.all([restreamToken(renew.post, t0 + 3_500_000), restreamToken(renew.post, t0 + 3_500_000)]);
  assert.deepEqual([one, two], ['a2', 'a2']);
  assert.equal(renew.asked.length, 1); // renewing kills the old pair, so it must happen once
  assert.equal(renew.asked[0]!.body.get('refresh_token'), 'r1');
  assert.equal(await restreamToken(tokens([]).post, t0 + 3_600_000), 'a2');
  // A renewal Restream refuses leaves no token, and the reader says it is not signed in.
  assert.equal(await restreamToken(tokens([{ status: 400, body: { error: { message: 'Invalid grant: refresh token is invalid' } } }]).post, t0 + 2 * 3_600_000), null);
});

/** A stand-in for the feed: sockets that the test pushes messages into and closes. */
function feed() {
  const sockets: (EventEmitter & { terminate(): void; url: string; closed: boolean })[] = [];
  const connect = (url: string) => {
    const socket = Object.assign(new EventEmitter(), {
      url,
      closed: false,
      terminate() {
        if (socket.closed) return;
        socket.closed = true;
        socket.emit('close');
      },
    });
    sockets.push(socket);
    return socket as never;
  };
  const say = (socket: EventEmitter, action: string, payload: unknown, timestamp: number) => socket.emit('message', JSON.stringify({ action, payload, timestamp }));
  return { sockets, connect, say };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('the feed is read from where the reading began, each message once, and a dropped connection is opened again', async () => {
  const start = 1_800_000_000_000;
  const { sockets, connect, say } = feed();
  const heard: string[] = [];
  const logs: string[] = [];
  const reader = watchRestreamChat((m) => heard.push(`${m.platform ?? '?'} ${m.who}: ${m.text}${m.gift ? ` [${m.gift}]` : ''}`), { token: async () => 'tok', connect, log: (what) => logs.push(what), now: () => start, wait: async () => undefined });
  await tick();
  assert.equal(sockets[0]!.url, 'wss://chat.api.restream.io/ws?accessToken=tok');
  const twitch = (who: string, text: string, id?: string) => ({ eventSourceId: 2, eventTypeId: 4, eventPayload: { author: { displayName: who }, text, ...(id ? { twitchMessageId: id } : {}) } });
  say(sockets[0]!, 'connection_info', { eventSourceId: 2, status: 'connected' }, start / 1000);
  say(sockets[0]!, 'connection_info', { eventSourceId: 13, status: 'error', reason: 'no live broadcast' }, start / 1000);
  say(sockets[0]!, 'event', twitch('early', 'said before anyone was listening'), start / 1000 - 600);
  say(sockets[0]!, 'event', twitch('leetgamer5', 'yo', 'm1'), start / 1000 + 1);
  say(sockets[0]!, 'heartbeat', {}, start / 1000 + 2);
  say(sockets[0]!, 'reply_created', {}, start / 1000 + 2);
  sockets[0]!.emit('message', 'not json');
  // The connection drops; it is opened again, and what it sends a second time is not passed on twice.
  sockets[0]!.terminate();
  await tick();
  await tick();
  assert.equal(sockets.length, 2);
  say(sockets[1]!, 'event', twitch('leetgamer5', 'yo', 'm1'), start / 1000 + 1);
  say(sockets[1]!, 'event', { eventSourceId: 13, eventTypeId: 7, eventPayload: { author: { displayName: 'bigdonor' }, text: 'bunker', donation: { currencyString: '$5.00' } } }, start / 1000 + 9);
  say(sockets[1]!, 'event', { eventSourceId: 29, eventTypeId: 25, eventPayload: { author: { username: 'kickfan' }, text: 'same words' } }, start / 1000 + 10);
  say(sockets[1]!, 'event', { eventSourceId: 29, eventTypeId: 25, eventPayload: { author: { username: 'kickfan' }, text: 'same words' } }, start / 1000 + 10);
  reader.stop();
  await reader.done;
  assert.deepEqual(heard, ['Twitch leetgamer5: yo', 'YouTube bigdonor: bunker [$5.00]', 'Kick kickfan: same words']);
  assert.ok(logs.includes('chat: hearing Twitch through Restream'));
  assert.ok(logs.includes('chat: Restream cannot read YouTube (no live broadcast)'));
  assert.equal(sockets[1]!.closed, true);
});

test('with nobody signed in the chat is not read, and a feed that goes silent is opened again', async () => {
  const logs: string[] = [];
  await watchRestreamChat(() => undefined, { token: async () => null, connect: feed().connect, log: (what) => logs.push(what) }).done;
  assert.deepEqual(logs, ['chat: not signed in to Restream, so its chat is not being read']);

  const { sockets, connect } = feed();
  const quiet: string[] = [];
  const reader = watchRestreamChat(() => undefined, { token: async () => 'tok', connect, log: (what) => quiet.push(what), wait: async () => undefined, silentForMs: 20 });
  await new Promise((resolve) => setTimeout(resolve, 120));
  reader.stop();
  await reader.done;
  assert.ok(sockets.length >= 2);
  assert.ok(quiet.includes('chat: Restream has gone silent; connecting again'));
});
