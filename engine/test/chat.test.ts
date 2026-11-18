import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatGate, readChatItem, videoIdFrom, watchYouTubeChat } from '../src/live/chat.js';

test('a stream is found from any of the links people paste', () => {
  for (const link of ['dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s', 'https://youtu.be/dQw4w9WgXcQ?si=abc', 'youtube.com/live/dQw4w9WgXcQ', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ']) {
    assert.equal(videoIdFrom(link), 'dQw4w9WgXcQ', link);
  }
  for (const link of ['', 'hello', 'https://twitch.tv/someone', 'https://youtube.com/@channel', 'https://youtube.com/watch?v=short']) assert.equal(videoIdFrom(link), null, link);
});

const text = (who: string, message: string, publishedAt: string, extra: Record<string, unknown> = {}) => ({
  snippet: { type: 'textMessageEvent', publishedAt, textMessageDetails: { messageText: message } },
  authorDetails: { displayName: who, ...extra },
});

test('a chat message is who said it, what they said and what they sent', () => {
  const at = '2026-11-20T18:00:05Z';
  assert.deepEqual(readChatItem(text('@leetgamer5', '  yo   I am back ', at)), { who: 'leetgamer5', text: 'yo I am back', at: Date.parse(at) });
  assert.deepEqual(
    readChatItem({ snippet: { type: 'superChatEvent', publishedAt: at, superChatDetails: { amountDisplayString: '$5.00', userComment: 'play the bunker one' } }, authorDetails: { displayName: 'bigdonor' } }),
    { who: 'bigdonor', text: 'play the bunker one', gift: '$5.00', at: Date.parse(at) },
  );
  assert.equal(readChatItem({ snippet: { type: 'memberMilestoneChatEvent', publishedAt: at, memberMilestoneChatDetails: { memberMonth: 6, userComment: 'half a year!' } }, authorDetails: { displayName: 'nana' } })!.gift, '6 months as a member');
  assert.equal(readChatItem({ snippet: { type: 'newSponsorEvent', publishedAt: at }, authorDetails: { displayName: 'nana' } })!.gift, 'a new membership');
  // Not a person saying something: a deleted message, a ban, and the creator typing in their own chat.
  assert.equal(readChatItem({ snippet: { type: 'tombstone', publishedAt: at }, authorDetails: { displayName: 'x' } }), null);
  assert.equal(readChatItem({ snippet: { type: 'userBannedEvent', publishedAt: at }, authorDetails: { displayName: 'x' } }), null);
  assert.equal(readChatItem(text('Joel', 'hello chat', at, { isChatOwner: true })), null);
  assert.equal(readChatItem(text('x', '   ', at)), null);
});

/** A stand-in for YouTube: answers each request from a list, and records what was asked. */
function youtube(answers: { status?: number; body: unknown }[]) {
  const asked: URL[] = [];
  const fetch = async (url: string) => {
    asked.push(new URL(url));
    const answer = answers.shift() ?? { body: { items: [], offlineAt: 'now' } };
    return { ok: (answer.status ?? 200) < 300, status: answer.status ?? 200, json: async () => answer.body };
  };
  return { fetch, asked };
}

test('the chat is read from where the reading began, a page at a time, until the stream ends', async () => {
  const start = Date.parse('2026-11-20T18:00:00Z');
  const { fetch, asked } = youtube([
    { body: { items: [{ liveStreamingDetails: { activeLiveChatId: 'CHAT1' } }] } },
    { body: { nextPageToken: 'p2', pollingIntervalMillis: 3000, items: [text('early', 'said before anyone was listening', '2026-11-20T17:40:00Z'), text('leetgamer5', 'yo', '2026-11-20T18:00:01Z')] } },
    { body: { nextPageToken: 'p3', pollingIntervalMillis: 30_000, items: [text('pixelnana', 'hello from Lisbon', '2026-11-20T18:00:09Z')] } },
    { body: { items: [], offlineAt: '2026-11-20T22:00:00Z' } },
  ]);
  const heard: string[] = [];
  const logs: string[] = [];
  const waits: number[] = [];
  const reader = watchYouTubeChat('https://youtu.be/dQw4w9WgXcQ', 'KEY', (m) => heard.push(`${m.who}: ${m.text}`), { fetch, log: (what) => logs.push(what), now: () => start, wait: async (ms) => void waits.push(ms) });
  await reader.done;
  assert.deepEqual(heard, ['leetgamer5: yo', 'pixelnana: hello from Lisbon']);
  assert.equal(asked[0]!.pathname, '/youtube/v3/videos');
  assert.equal(asked[0]!.searchParams.get('id'), 'dQw4w9WgXcQ');
  assert.equal(asked[1]!.pathname, '/youtube/v3/liveChat/messages');
  assert.equal(asked[1]!.searchParams.get('liveChatId'), 'CHAT1');
  assert.equal(asked[1]!.searchParams.get('pageToken'), null);
  assert.equal(asked[2]!.searchParams.get('pageToken'), 'p2');
  assert.equal(asked[3]!.searchParams.get('pageToken'), 'p3');
  // Never sooner than eight seconds (the day's quota), and later when the service asks for later.
  assert.deepEqual(waits, [8000, 30_000]);
  assert.equal(logs.at(-1), 'chat: the stream has ended');
});

test('a stream that is not live yet is waited for, and a refused key or a spent quota stops the reading with a reason', async () => {
  const run = async (answers: { status?: number; body: unknown }[]) => {
    const { fetch } = youtube(answers);
    const logs: string[] = [];
    const heard: string[] = [];
    await watchYouTubeChat('dQw4w9WgXcQ', 'KEY', (m) => heard.push(m.text), { fetch, log: (what) => logs.push(what), now: () => 0, wait: async () => undefined }).done;
    return { logs, heard };
  };
  const waited = await run([{ body: { items: [{ liveStreamingDetails: {} }] } }, { body: { items: [{ liveStreamingDetails: { activeLiveChatId: 'C' } }] } }, { body: { items: [text('a', 'now we are live', '2026-01-01T00:00:00Z')] } }]);
  assert.match(waited.logs[0]!, /no open chat yet/);
  assert.deepEqual(waited.heard, ['now we are live']);
  assert.match((await run([{ status: 403, body: { error: { message: 'API key not valid', errors: [{ reason: 'forbidden' }] } } }])).logs.at(-1)!, /refused the key \(API key not valid\)/);
  assert.match((await run([{ body: { items: [] } }])).logs.at(-1)!, /no video with that id/);
  const spent = await run([{ body: { items: [{ liveStreamingDetails: { activeLiveChatId: 'C' } }] } }, { status: 403, body: { error: { message: 'quota', errors: [{ reason: 'quotaExceeded' }] } } }]);
  assert.match(spent.logs.at(-1)!, /quota is used up/);
  // A slip of the network is ridden out.
  const slipped = await run([{ body: { items: [{ liveStreamingDetails: { activeLiveChatId: 'C' } }] } }, { status: 503, body: {} }, { body: { items: [text('a', 'still here', '2026-01-01T00:00:00Z')], offlineAt: 'x' } }]);
  assert.deepEqual(slipped.heard, ['still here']);
  assert.equal((await run([{ body: {} }])).heard.length, 0);
});

test('a busy chat does not become all the cohost hears', () => {
  const gate = chatGate('Gremlin');
  const t = 1_000_000;
  assert.ok(gate({ text: 'first' }, t));
  assert.ok(!gate({ text: 'second, a second later' }, t + 1000));
  assert.ok(!gate({ text: 'gremlin is wrong' }, t + 3000)); // its name, but too soon after the last
  assert.ok(gate({ text: 'Gremlin, how are you' }, t + 7000));
  assert.ok(gate({ text: 'take my money', gift: '$5.00' }, t + 7100)); // money always
  assert.ok(!gate({ text: 'lol' }, t + 15_000));
  assert.ok(gate({ text: 'lol' }, t + 28_000));
});
