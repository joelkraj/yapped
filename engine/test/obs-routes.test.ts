import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FakeObs, PASSWORD } from './fake-obs.js';

/**
 * The studio's OBS routes, with OBS control switched on and pointed at a stand-in OBS on a free port:
 * picking a program scene moves OBS to the matching "Yapped" scene, the recording is started and stopped
 * by explicit requests, and when OBS is away the program page still changes and the answer says so.
 */

const fake = await new FakeObs().listen();
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-obs-routes-'));
const { handleShow } = await import('../src/show/routes.js');
const { closeEngineObs, engineObs, pinObsForTests } = await import('../src/show/obs-link.js');
// Pointed at the stand-in by hand, not through the environment: .env has the last word on what it lists.
pinObsForTests({ port: fake.port, password: PASSWORD });
const { program } = await import('../src/show/program.js');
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
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, any> };
  };
  return { call, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test('program scene, OBS scene and the OBS recording through the studio routes', async (t) => {
  const { call, close } = await serve();
  t.after(async () => {
    await closeEngineObs();
    await close();
    await fake.close();
  });
  const first = await call('GET', '/api/show/obs');
  assert.equal(first.body.on, true);
  await engineObs()!.ready();

  const chat = await call('POST', '/api/show/program/scene', { scene: 'chat' });
  assert.equal(chat.status, 200);
  assert.equal(chat.body.scene, 'chat');
  assert.equal(chat.body.obs, 'OBS is on Yapped Chat.');
  assert.equal(fake.scene, 'Yapped Chat', 'OBS moved with the program, so the camera sits in the page\'s hole');

  assert.equal((await call('POST', '/api/show/obs/record', { on: 'yes' })).status, 400, 'no toggling: on or off, said plainly');
  const started = await call('POST', '/api/show/obs/record', { on: true });
  assert.equal(started.status, 200);
  assert.equal(fake.recording, true);
  const stopped = await call('POST', '/api/show/obs/record', { on: false });
  assert.equal(stopped.body.outputPath, 'E:/Yapped/2026-12-04 20-00-00.mp4');
  assert.equal(fake.recording, false);

  const status = await call('GET', '/api/show/obs');
  assert.equal(status.body.state.status, 'ready');
  assert.deepEqual(status.body.health.map((h: { component: string }) => h.component), ['obs-control', 'obs-output']);
  assert.ok(!JSON.stringify(status.body).includes(PASSWORD));

  // OBS goes away: the program page still changes, and the answer says what happened to OBS.
  fake.accepting = false;
  fake.drop();
  const deadline = Date.now() + 3000;
  while (engineObs()!.state().status === 'ready' && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
  const ending = await call('POST', '/api/show/program/scene', { scene: 'ending' });
  assert.equal(ending.status, 200);
  assert.equal(program.snapshot().scene, 'ending');
  assert.match(String(ending.body.obs), /not connected/);
  const record = await call('POST', '/api/show/obs/record', { on: true });
  assert.equal(record.status, 503);
  assert.equal((await call('POST', '/api/show/obs/stream', { on: true })).status, 404, 'there is no route that starts a stream');
  assert.ok(!fake.received.some((r) => r.type === 'StartStream'));
});
