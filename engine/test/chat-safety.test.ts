import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

/**
 * Chat safety on a stream that goes to several platforms: abuse and personal details reach neither
 * Gremlin nor the program (in chat, or in a planned item's words), Joel can pause the chat or put it in
 * raid mode with one press, and while Twitch is a destination no other platform's chat is offered for the
 * program. No provider is called: Restream's destinations are handed in by the test.
 */

process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-chat-safety-'));
delete process.env.YAPPED_CHAT_PLATFORM_RULE;
const { abusePattern, chatDesk, chatFlags, createChatDesk, RAID_MS, readBlocklist, SHOW_CHAT_BUDGET, standIn, useBlocklist } = await import('../src/show/chat-desk.js');
const { checkChat, destinations, forgetDestinations, gatherHealth, platformRule, RULE_FRESH_MS } = await import('../src/show/show-link.js');
const { heldOf } = await import('../src/show/items.js');
const { handleShow } = await import('../src/show/routes.js');
const { program } = await import('../src/show/program.js');
const { UserError } = await import('../src/http-util.js');
type Guard = import('../src/guard.js').Guard;
type Destination = import('../src/show/health.js').Destination;

const NOW = Date.parse('2026-12-09T20:00:00Z');
const SHOW = new URLSearchParams({ show: 'show-2026-12-09-tonight', segment: 'chat' });
const twitch: Destination = { id: '1', name: 'Joel on Twitch', platform: 'Twitch', enabled: true };
const youtube: Destination = { id: '2', name: 'Joel on YouTube', platform: 'YouTube', enabled: true };

async function serve() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    handleShow(req, res, url, {} as Guard).then(
      (answered) => void (answered || res.writeHead(404).end()),
      (err: unknown) => {
        res.writeHead(err instanceof UserError ? err.status : 500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const call = async (method: string, pathname: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${pathname}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, any> };
  };
  return { call, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/** Restream's list as if just read, `ago` ms before now. */
const knownDestinations = async (list: Destination[] | null, ago = 0) => {
  forgetDestinations();
  await destinations(undefined, Date.now() - ago, async () => list);
};

test('personal details are flagged: phone numbers, emails, street addresses, "lives at"; ordinary numbers are not', () => {
  const personal = [
    'call me on 555-123-4567',
    'his number is (555) 123 4567',
    'text 07700 900123 for a shoutout',
    '+44 20 7946 0958',
    '+1 555 1234567',
    'ring me 555 1234',
    'my email is ana.k@example.com',
    'he lives at the corner of 5th',
    'she lives at 12 Elm Street',
    '221B Baker Street',
    '42 Wallaby Way, Sydney',
    'his home address is out there',
    'address: 17 Rose Ln.',
    'his ip is 203.0.113.7',
    'they doxxed him lol',
  ];
  for (const line of personal) assert.ok(chatFlags(line).includes('personal'), `${line} -> ${chatFlags(line)}`);
  const ordinary = [
    'I would pay 1000000 for that',
    '10 9 8 7 6 5 4 3 2 1 go',
    'best year was 2016-2017',
    'score is 3-2 to Gremlin',
    'that was a 10 hour road trip',
    'season 2 episode 14 was better',
    'GTA 6 comes out 2026-11-19',
    'I live in London',
    'the address to the nation was boring',
    '1,000,000 views lets go',
    'top 10 snacks of 2026',
    'he dropped 40 points',
  ];
  for (const line of ordinary) assert.ok(!chatFlags(line).includes('personal'), `${line} -> ${chatFlags(line)}`);
});

test('abuse is flagged from the built-in list and the blocklist file, whole words only, typed with digits or not', () => {
  for (const line of ['kys', 'just kill yourself', 'k1ll y0urself gremlin', 'go die', 'Hope you die lol']) assert.ok(chatFlags(line).includes('abuse'), line);
  // The shipped file holds slurs; a few ordinary words that contain them are not caught.
  const shipped = readBlocklist();
  assert.equal(shipped.problem, null);
  assert.ok(shipped.words.length >= 5);
  for (const word of shipped.words.slice(0, 3)) assert.ok(chatFlags(`you ${word}`).includes('abuse'), word);
  for (const line of ['that was spicy', 'Pakistan won the cricket', 'the skyscraper', 'I am retaking the test', 'go diet coke']) assert.ok(!chatFlags(line).includes('abuse'), `${line} -> ${chatFlags(line)}`);
  // Joel's own words, and a missing or broken file meaning the built-in list alone.
  useBlocklist(['pineapplehead']);
  try {
    assert.ok(chatFlags('you pineappleheads').includes('abuse'));
    assert.ok(chatFlags('kys').includes('abuse'), 'the built-in list stays');
  } finally {
    useBlocklist(null);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-blocklist-'));
  assert.match(readBlocklist(path.join(dir, 'missing.json')).problem ?? '', /could not be read/);
  fs.writeFileSync(path.join(dir, 'bad.json'), '{ not json');
  assert.match(readBlocklist(path.join(dir, 'bad.json')).problem ?? '', /not valid JSON/);
  fs.writeFileSync(path.join(dir, 'odd.json'), JSON.stringify({ v: 1, words: ['  Grubface ', 7, 'x'] }));
  assert.deepEqual(readBlocklist(path.join(dir, 'odd.json')), { words: ['grubface'], problem: null });
  assert.ok(abusePattern([]).test('kill yourself'));
  // The ordinary talk the chat desk has always let through is still let through.
  for (const line of ['lol that sword was a steal', 'Gremlin you are so wrong about the tiger', "I'd have paid 10 for the lambo", 'first time here, love the show']) assert.deepEqual(chatFlags(line), [], line);
});

test('a line holding a phone number is flagged personal, the cohost is given the stand-in, and its candidate cannot be approved (409)', async (t) => {
  const { call, close } = await serve();
  t.after(close);
  chatDesk.reset();
  await knownDestinations(null);
  const verdict = checkChat({ who: 'ana', text: 'call my brother on 555-123-4567 he loves the show', platform: 'Twitch' }, SHOW);
  assert.ok(verdict.flags.includes('personal'));
  assert.equal(verdict.said, standIn(verdict.flags));
  assert.ok(!/555|brother/.test(verdict.said), 'the words are never handed to the cohost');
  assert.equal(verdict.inspire, false);
  // A name that is someone's email is not said either.
  assert.equal(checkChat({ who: 'ana.k@example.com', text: 'hi' }, SHOW).who, 'Someone');
  // Abuse: a stand-in, and no money changes that the words are never read.
  const abuse = chatDesk.heard({ who: 'troll', text: 'kys gremlin', gift: '$1.00' }, { show: true });
  assert.ok(abuse.flags.includes('abuse'));
  assert.ok(!/kys/.test(abuse.said));

  const offered = (await call('GET', '/api/show/chat')).body as unknown as { id: string; who: string; flags: string[] }[];
  const phone = offered.find((line) => line.who === 'ana')!;
  assert.ok(phone.flags.includes('personal'));
  const refused = await call('POST', `/api/show/chat/${phone.id}/approve`, {});
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /personal details/);
  const troll = offered.find((line) => line.who === 'troll')!;
  assert.equal((await call('POST', `/api/show/chat/${troll.id}/approve`, {})).status, 409);
  assert.equal(program.snapshot().chat, null, 'nothing reached the program');
});

test('a planned headline holding a phone number or abuse is held by the same check', () => {
  assert.ok(chatFlags('Streamer leaks fan number 555-123-4567 on air').includes('personal'));
  const item = {
    id: 'leak',
    kind: 'headline' as const,
    title: 'Streamer reads out fan number 555-123-4567 on air',
    source: 'Dexerto',
    why: 'drama',
    rights: 'link-only' as const,
    origin: { from: 'news-rss' as const, at: '2026-12-09T10:00:00Z' },
  };
  assert.ok(heldOf(item).includes('personal'));
  assert.ok(heldOf({ ...item, title: 'Clip of the week', text: 'chat told him to kys' }).includes('abuse'));
  assert.deepEqual(heldOf({ ...item, title: 'GTA 6 trailer three breaks a record' }), []);
});

test('raid mode pauses the chat and returns to open after 10 minutes of fake time without a call', () => {
  let now = NOW;
  const desk = createChatDesk(() => now);
  assert.equal(desk.mode().mode, 'open');
  desk.setMode('raid');
  assert.equal(desk.mode().until, NOW + RAID_MS);
  const during = desk.heard({ who: 'raider', text: 'hello from the raid', gift: '$5.00' }, { budget: SHOW_CHAT_BUDGET, show: true });
  assert.equal(during.inspire, false, 'nothing goes to the cohost, money included');
  assert.equal(during.offered, false);
  assert.equal(desk.candidates().length, 0, 'no candidates are added');
  assert.match(desk.modeSaid() ?? '', /Raid mode.*10 min/);
  now = NOW + RAID_MS - 1;
  assert.equal(desk.mode().mode, 'raid');
  now = NOW + RAID_MS;
  const state = desk.mode();
  assert.equal(state.mode, 'open');
  assert.deepEqual(state.changes.at(-1), { mode: 'open', at: NOW + RAID_MS, by: 'clock' });
  assert.match(desk.modeSaid() ?? '', /opened again just now, by itself/);
  now += 20_000;
  const after = desk.heard({ who: 'ana', text: 'welcome raiders' }, { budget: SHOW_CHAT_BUDGET, show: true });
  assert.equal(after.inspire, true);
  assert.equal(desk.candidates().length, 1);

  // Paused stays paused until opened; a pause for a time opens by itself; bad values are refused.
  desk.setMode('paused');
  now += 6 * 60 * 60_000;
  assert.equal(desk.mode().mode, 'paused');
  assert.equal(desk.heard({ who: 'ana', text: 'hello?' }).inspire, false);
  assert.match(desk.modeSaid() ?? '', /stays paused until you open it/);
  desk.setMode('open');
  assert.equal(desk.mode().mode, 'open');
  desk.setMode('paused', 60_000);
  now += 60_000;
  assert.equal(desk.mode().mode, 'open');
  assert.throws(() => desk.setMode('paused', 10), /between one second and six hours/);
  assert.throws(() => desk.setMode('open', 60_000), /stays open/);
  assert.throws(() => desk.setMode('quiet' as never), /open, paused or raid/);
  assert.equal(desk.mode().changes.length <= 20, true);
});

test('the mode routes, called through handleShow: read, pause, raid, open, and refusals', async (t) => {
  const { call, close } = await serve();
  t.after(close);
  chatDesk.reset();
  const first = await call('GET', '/api/show/chat/mode');
  assert.equal(first.status, 200);
  assert.equal(first.body.mode, 'open');
  assert.ok(first.body.rule && typeof first.body.rule.applies === 'boolean');
  const paused = await call('POST', '/api/show/chat/mode', { mode: 'paused' });
  assert.equal(paused.body.mode, 'paused');
  assert.match(paused.body.said, /paused/);
  assert.equal(chatDesk.heard({ who: 'ana', text: 'hi' }).inspire, false);
  const raid = await call('POST', '/api/show/chat/mode', { mode: 'raid' });
  assert.equal(raid.body.mode, 'raid');
  assert.ok(raid.body.until - raid.body.since === RAID_MS);
  assert.equal((await call('POST', '/api/show/chat/mode', { mode: 'loud' })).status, 400);
  assert.equal((await call('POST', '/api/show/chat/mode', { mode: 'raid', forMs: 'ten' })).status, 400);
  assert.equal((await call('POST', '/api/show/chat/mode', { mode: 'raid', forMs: 7 * 60 * 60_000 })).status, 400);
  const open = await call('POST', '/api/show/chat/mode', { mode: 'open' });
  assert.equal(open.body.mode, 'open');
  assert.deepEqual(open.body.changes.map((c: { mode: string }) => c.mode), ['paused', 'raid', 'open']);
  // The chat health line says what was set.
  chatDesk.setMode('paused');
  const health = await gatherHealth(null, { destinations: async () => null });
  const chat = health.find((line) => line.component === 'chat')!;
  assert.match(chat.detail, /Chat is paused/);
  chatDesk.reset();
});

test('the Twitch rule: with Twitch enabled in the cached destinations a YouTube line gives no program candidate; with the rule off, the cache unset or stale, it does', async () => {
  const youtubeLine = (text: string) => checkChat({ who: 'yt_viewer', text, platform: 'YouTube' }, SHOW);
  const offeredNow = (text: string) => chatDesk.candidates().some((c) => c.text === text);

  // Twitch is a destination, read just now: the YouTube line is heard, not offered, and its platform not named.
  chatDesk.reset();
  await knownDestinations([twitch, youtube]);
  assert.equal(platformRule().applies, true);
  const held = youtubeLine('first line under the rule');
  assert.equal(held.offered, false);
  assert.equal(held.platform, null, 'Gremlin is not told where it came from');
  assert.equal(held.said, 'first line under the rule', 'it may still hear it');
  assert.equal(offeredNow('first line under the rule'), false);
  // A Twitch line is offered as ever; so is one with Twitch switched off in Restream.
  const fromTwitch = checkChat({ who: 'tw_viewer', text: 'twitch line', platform: 'Twitch' }, SHOW);
  assert.equal(fromTwitch.offered, true);
  assert.equal(fromTwitch.platform, 'Twitch');
  assert.equal(offeredNow('twitch line'), true);
  // The health line says the rule is on.
  const health = await gatherHealth(null);
  assert.match(health.find((line) => line.component === 'chat')!.detail, /Twitch is a destination/);
  await knownDestinations([{ ...twitch, enabled: false }, youtube]);
  assert.equal(youtubeLine('twitch switched off').offered, true);

  // The rule off.
  await knownDestinations([twitch, youtube]);
  process.env.YAPPED_CHAT_PLATFORM_RULE = 'off';
  try {
    assert.equal(platformRule().why, 'off');
    assert.equal(youtubeLine('rule off').offered, true);
    assert.equal(offeredNow('rule off'), true);
  } finally {
    delete process.env.YAPPED_CHAT_PLATFORM_RULE;
  }

  // Unset: never read, or not signed in (Restream's list could not be read).
  forgetDestinations();
  assert.equal(platformRule().why, 'unknown');
  assert.equal(youtubeLine('cache unset').offered, true);
  await knownDestinations(null);
  assert.match(platformRule().said ?? '', /could not be read/);
  assert.equal(youtubeLine('not signed in').offered, true);
  const unknown = await gatherHealth(null);
  assert.match(unknown.find((line) => line.component === 'chat')!.detail, /destinations could not be read/);

  // Stale: read more than ten minutes ago.
  await knownDestinations([twitch, youtube], RULE_FRESH_MS + 60_000);
  assert.equal(platformRule().why, 'stale');
  assert.equal(youtubeLine('stale cache').offered, true);
  assert.equal(offeredNow('stale cache'), true);
  forgetDestinations();
  chatDesk.reset();
});
