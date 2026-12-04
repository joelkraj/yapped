import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FakeObs, PASSWORD } from './fake-obs.js';

/**
 * The studio's show routes, with OBS control on and pointed at a stand-in OBS on a free port: a show is
 * made and run through its segments, the program and OBS follow its scene, health and the preflight say
 * what they know (and never the stream key), a broadcast is refused in rehearsal and without a confirm,
 * and only an approved chat line reaches the program. The stand-in OBS is never asked to stream.
 */

const fake = await new FakeObs().listen();
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-show-routes-'));
const { handleShow } = await import('../src/show/routes.js');
const { closeEngineObs, engineObs, pinObsForTests } = await import('../src/show/obs-link.js');
// Pointed at the stand-in by hand, not through the environment: .env has the last word on what it lists.
pinObsForTests({ port: fake.port, password: PASSWORD });
const { chatDesk } = await import('../src/show/chat-desk.js');
const { program } = await import('../src/show/program.js');
const { CONFIRM_STREAM } = await import('../src/show/obs.js');
const { UserError } = await import('../src/http-util.js');
type Guard = import('../src/guard.js').Guard;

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
    return { status: res.status, text, body: (text ? JSON.parse(text) : {}) as Record<string, any> };
  };
  return { call, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test('a show through the studio routes: segments, scenes, health, the preflight and a refused broadcast', async (t) => {
  const { call, close } = await serve();
  t.after(async () => {
    await closeEngineObs();
    await close();
    await fake.close();
  });
  await call('GET', '/api/show/obs');
  await engineObs()!.ready();

  assert.equal((await call('POST', '/api/show/shows', { segments: [{ kind: 'karaoke' }] })).status, 400);
  const made = await call('POST', '/api/show/shows', {
    title: 'Friday',
    segments: [
      { id: 'draft', kind: 'challenge', deckId: 'mystery-b94d', budgetSec: 600 },
      { id: 'talk', kind: 'conversation' },
      { id: 'chat', kind: 'chat' },
    ],
    presets: { draft: 'produced-challenge' },
  });
  assert.equal(made.status, 200, made.text);
  const id = made.body.show.rundown.showId as string;
  assert.equal((await call('GET', '/api/show/shows')).body[0].showId, id);
  assert.equal((await call('POST', `/api/show/shows/${id}/advance`)).status, 409, 'not begun yet');

  const begun = await call('POST', `/api/show/shows/${id}/begin`);
  assert.equal(begun.body.show.state.segmentId, 'draft');
  assert.equal(begun.body.budgetSec, 600);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(fake.scene, 'Yapped Challenge', 'OBS follows the show');

  const extended = await call('POST', `/api/show/shows/${id}/extend`, { segmentId: 'draft', seconds: 120 });
  assert.equal(extended.body.budgetSec, 720);
  const moved = await call('POST', `/api/show/shows/${id}/advance`);
  assert.equal(moved.body.show.state.segmentId, 'talk', 'nothing live on the segment: it moves at once');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(fake.scene, 'Yapped Conversation');
  const scene = await call('POST', `/api/show/shows/${id}/scene`, { scene: 'break' });
  assert.equal(scene.body.show.state.scene, 'break');
  assert.equal((await call('POST', `/api/show/shows/${id}/scene`, { scene: 'Just Chatting' })).status, 400, 'only the preconfigured scenes');
  assert.equal((await call('POST', `/api/show/shows/${id}/mute`, { what: 'everything', muted: true })).status, 400);
  assert.equal((await call('POST', `/api/show/shows/${id}/rehearsal`, { on: 'no' })).status, 400);
  const log = await call('GET', `/api/show/shows/${id}/log`);
  assert.ok(log.body.some((entry: { type: string }) => entry.type === 'extend'));
  assert.equal((await call('GET', '/api/show/shows/no-such-show')).status, 404);

  // Health: separate lines, the OBS ones from OBS, the rest unknown where nothing is measured.
  const health = await call('GET', '/api/show/health');
  const components = health.body.map((line: { component: string }) => line.component);
  for (const component of ['obs-control', 'obs-output', 'recording', 'disk', 'voice', 'listening', 'chat', 'restream', 'destination']) assert.ok(components.includes(component), component);
  assert.equal(health.body.find((line: { component: string }) => line.component === 'obs-control').state, 'ok');
  assert.equal(health.body.find((line: { component: string }) => line.component === 'restream').state, 'unknown');

  // The preflight reads OBS's stream settings and never hands out the key, or the path a key could hide in.
  const pre = await call('GET', `/api/show/preflight?show=${id}`);
  assert.ok(!pre.text.includes('FAKE-STREAM-KEY') && !pre.text.includes('secret-path'), pre.text);
  assert.equal(pre.body.items.find((item: { id: string }) => item.id === 'stream-settings').state, 'ok');
  assert.equal(pre.body.canStart, false, 'a new show is a rehearsal');
  assert.match(pre.body.blockers.join(' '), /Rehearsal is on/);

  // A broadcast: refused without the confirm, and refused in rehearsal. OBS is never asked to stream.
  assert.equal((await call('POST', '/api/show/broadcast/start', { show: id })).status, 400);
  const refused = await call('POST', '/api/show/broadcast/start', { show: id, confirm: CONFIRM_STREAM });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /Rehearsal/);
  assert.equal(fake.streaming, false);
  assert.ok(!fake.received.some((request) => request.type === 'StartStream'));
});

test('only a chat line the creator approved reaches the program, and never one with a link', async (t) => {
  const { call, close } = await serve();
  t.after(close);
  chatDesk.reset();
  chatDesk.heard({ who: 'ana', text: 'this show is great', platform: 'Twitch' });
  chatDesk.heard({ who: 'spam', text: 'free coins at www.coins.example' });
  const offered = (await call('GET', '/api/show/chat')).body as { id: string; who: string; flags: string[] }[];
  assert.equal(program.snapshot().chat, null);
  const spam = offered.find((line) => line.who === 'spam')!;
  assert.equal((await call('POST', `/api/show/chat/${spam.id}/approve`, {})).status, 409);
  const ana = offered.find((line) => line.who === 'ana')!;
  const shown = await call('POST', `/api/show/chat/${ana.id}/approve`, {});
  assert.deepEqual(shown.body.chat, { who: 'ana', text: 'this show is great' }, 'who and what, nothing else');
  await call('POST', `/api/show/chat/${spam.id}/dismiss`);
  assert.ok(!(await call('GET', '/api/show/chat')).body.some((line: { who: string }) => line.who === 'spam'));
});
