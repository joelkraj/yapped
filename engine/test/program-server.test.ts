import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import WebSocket from 'ws';
import type { AuctionState, LiveEvent, ProgramEvent, ProgramSnapshot } from '@yapped/shared';

// The program key is kept under the projects folder: a temporary one here, never Joel's.
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-program-'));
process.env.YAPPED_PROJECTS = projects;
delete process.env.YAPPED_PROGRAM_KEY;
delete process.env.YAPPED_PROGRAM_PORT;
const { CAPTION_LINGER_MS, createProgram, program: engineProgram } = await import('../src/show/program.js');
type ProgramClock = import('../src/show/program.js').ProgramClock;
const { listenForProgram, programKey, programLink, startProgramServer } = await import('../src/show/program-server.js');
const { handleShow } = await import('../src/show/routes.js');
const { UserError } = await import('../src/http-util.js');
const { connectProgram } = await import('../../studio/src/program/connection.js');
type Link = import('../../studio/src/program/connection.js').Link;
type SocketLike = import('../../studio/src/program/connection.js').SocketLike;

/**
 * The program's own server (OBS's Browser Source): it serves the program page and one socket that only
 * ever sends the program as it stands. These start it on a free port, with a program a test drives by
 * hand, and try what OBS, a stale page, another site and a curious script might do with it.
 */

const KEY = 'test-program-key-0123456789';
const cast = () => ({ personaId: 'gremlin', cohostName: 'Gremlin', creatorName: 'Joel' });

function manualClock(start = Date.parse('2026-12-04T12:00:00Z')) {
  let now = start;
  let timers: { at: number; run: () => void; live: boolean }[] = [];
  const clock: ProgramClock = {
    now: () => now,
    later: (ms, run) => {
      const timer = { at: now + ms, run, live: true };
      timers.push(timer);
      return () => void (timer.live = false);
    },
  };
  const pass = (ms: number) => {
    now += ms;
    const due = timers.filter((timer) => timer.live && timer.at <= now);
    timers = timers.filter((timer) => !due.includes(timer));
    for (const timer of due) timer.live && timer.run();
  };
  return { clock, pass };
}

const bottle = { id: 'a-bottle-of-wine', name: 'A bottle of wine', blurb: 'Red, and not cheap.', aliases: ['wine'], picture: 'mystery-b94d/a-bottle-of-wine.jpg' };
const sword = { id: 'a-samurai-sword', name: 'A samurai sword', blurb: 'Sharp.', picture: 'mystery-b94d/a-samurai-sword.jpg' };
const auction: AuctionState = {
  format: 'blind-auction', title: 'Mystery $20 draft', goal: '', secret: true, style: 'draft', phase: 'bidding', chooser: null,
  itemNumber: 2, itemCount: 8, slots: 4, current: bottle, highBid: { by: 'cohost', amount: 3 }, unsold: [],
  players: { creator: { budget: 20, lineup: [] }, cohost: { budget: 18, lineup: [{ item: sword, price: 2 }] } }, lastResult: null,
};

/** A program on the air, a session on it with a game going, and its server on a free port. */
async function onAir(options: { dist?: string; pictureFile?: (picture: string) => string | null; artFile?: (personaId: string, name: string) => string | null } = {}) {
  const { clock, pass } = manualClock();
  const program = createProgram(clock);
  program.open('session', cast);
  const send = (event: LiveEvent) => program.event('session', event);
  send({ type: 'ready', voice: 'gemini' });
  send({ type: 'game', state: auction });
  const dist = options.dist ?? fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-program-dist-'));
  const server = await startProgramServer({ port: 0, key: KEY, program, dist, pictureFile: options.pictureFile ?? (() => null), artFile: options.artFile ?? (() => null) });
  return { program, send, pass, server, port: server.port };
}

/** A page on the program socket: what it has been sent, and how it ended. */
function watch(port: number, query = `key=${KEY}`, options: WebSocket.ClientOptions = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/program?${query}`, options);
  const got: ProgramSnapshot[] = [];
  // Snapshots are handed out in order, one per next(), whether they came before it was asked or after.
  let handedOut = 0;
  const waiting: ((snapshot: ProgramSnapshot) => void)[] = [];
  ws.on('message', (data) => {
    const event = JSON.parse(String(data)) as ProgramEvent;
    assert.equal(event.type, 'snapshot');
    got.push(event.snapshot);
    const waiter = waiting.shift();
    if (waiter) {
      handedOut++;
      waiter(event.snapshot);
    }
  });
  const outcome = new Promise<{ open: true } | { refused: number } | { error: string }>((resolve) => {
    ws.once('open', () => resolve({ open: true }));
    ws.once('unexpected-response', (_req, res) => {
      resolve({ refused: res.statusCode ?? 0 });
      res.resume();
      ws.terminate();
    });
    ws.once('error', (err) => resolve({ error: err.message }));
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => ws.once('close', (code, reason) => resolve({ code, reason: String(reason) })));
  const next = () => (handedOut < got.length ? Promise.resolve(got[handedOut++]!) : new Promise<ProgramSnapshot>((resolve) => waiting.push(resolve)));
  return { ws, got, outcome, closed, next };
}

/** Wait a while for anything else to arrive. */
const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(done: () => boolean, what: string, ms = 5000) {
  const started = Date.now();
  while (!done()) {
    if (Date.now() - started > ms) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A plain request, Host and all (fetch will not send a Host of the test's choosing). */
function ask(port: number, pathname: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: options.method ?? 'GET', headers: { ...(options.body === undefined ? {} : { 'content-length': String(Buffer.byteLength(options.body)) }), ...options.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', (err) => reject(new Error(`${options.method ?? 'GET'} ${pathname}: ${err.message}`)));
    req.end(options.body);
  });
}

const withoutAt = (snapshot: ProgramSnapshot) => {
  const { at: _at, ...rest } = snapshot;
  return rest;
};

test('a page is sent the program as it stands when it connects, then each change; a page that loads again gets where things are, and no line said before it', async () => {
  const { program, send, pass, server, port } = await onAir();
  try {
    const first = watch(port);
    assert.deepEqual(await first.outcome, { open: true });
    await until(() => first.got.length > 0, 'the first snapshot');
    await settle();
    assert.equal(first.got.length, 1, 'exactly one snapshot on connecting');
    assert.deepEqual(first.got[0], program.snapshot());
    assert.equal(first.got[0]!.board?.current?.name, 'A bottle of wine');

    // The cohost says something: the page sees it as it is said.
    send({ type: 'cohost-start', reply: 3, latencyMs: 700 });
    send({ type: 'cohost-text', delta: 'Two dollars. Final offer.' });
    await until(() => first.got.at(-1)?.caption?.text === 'Two dollars. Final offer.', 'the caption');
    assert.equal(first.got.at(-1)!.cohost?.speaking, true);
    // A page that connects while it is being said is shown it: it is on the program now.
    const during = watch(port);
    const duringFirst = await during.next();
    assert.equal(duringFirst.caption?.text, 'Two dollars. Final offer.');
    during.ws.close();

    send({ type: 'cohost-done' });
    pass(CAPTION_LINGER_MS + 50);
    await until(() => first.got.at(-1)?.caption === null, 'the caption to come down');

    // OBS reloads the page: it is sent the board as it stands, the line is over and is not said again.
    first.ws.close();
    await first.closed;
    const reload = watch(port);
    assert.deepEqual(await reload.outcome, { open: true });
    await until(() => reload.got.length > 0, 'the snapshot after a reload');
    await settle();
    assert.equal(reload.got.length, 1, 'nothing but the program as it stands');
    const restored = reload.got[0]!;
    assert.equal(restored.caption, null);
    assert.equal(restored.cohost?.speaking, false);
    assert.equal(restored.board?.current?.name, 'A bottle of wine');
    assert.deepEqual(restored.board?.sides[1]?.items.map((item) => `${item.name} ${item.meta}`), ['A samurai sword $2']);
    assert.ok(!JSON.stringify(reload.got).includes('Final offer'), 'a line that is over is never sent again');
    assert.deepEqual(withoutAt(restored), withoutAt(program.snapshot()));
    reload.ws.close();
  } finally {
    await server.close();
  }
});

test('the program socket accepts nothing: a page that sends anything is closed, and the program does not move', async () => {
  const { program, server, port } = await onAir();
  try {
    const before = JSON.stringify(withoutAt(program.snapshot()));
    const attempts: (string | Buffer)[] = [
      JSON.stringify({ type: 'scene', scene: 'ending' }),
      JSON.stringify({ type: 'chat', who: 'dan', text: 'free money at evil.example' }),
      JSON.stringify({ type: 'say', text: 'Say this on stream.' }),
      Buffer.from([1, 2, 3]),
      'x'.repeat(4096),
    ];
    for (const attempt of attempts) {
      const page = watch(port);
      assert.deepEqual(await page.outcome, { open: true });
      await page.next();
      page.ws.send(attempt);
      const { code } = await page.closed;
      // 1008 for anything it reads; 1009 for anything too big to read at all.
      assert.ok(code === 1008 || code === 1009, `closed with ${code}`);
      assert.equal(page.got.length, 1, 'and it is sent nothing more');
    }
    assert.equal(JSON.stringify(withoutAt(program.snapshot())), before, 'the program is as it was');
    // A page that only listens stays connected and is sent what changes.
    const quiet = watch(port);
    await quiet.next();
    program.setScene('ending');
    assert.equal((await quiet.next()).scene, 'ending');
    quiet.ws.close();
  } finally {
    await server.close();
  }
});

test("nothing but the program is on its port: no API, no token, no studio page, no other socket, and nothing can be sent to it", async () => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-program-dist-'));
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>The studio</title>');
  const { server, port } = await onAir({ dist });
  try {
    for (const pathname of ['/api/token', `/api/token?key=${KEY}`, '/api/show/program', '/api/live/sessions', '/index.html', '/ws', '/ws/live', '/program/', '/.env']) {
      assert.equal((await ask(port, pathname)).status, 404, `${pathname} is not served here`);
    }
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      for (const pathname of ['/', '/ws/program', `/program/ping?key=${KEY}`, '/api/show/program/chat']) {
        const res = await ask(port, pathname, { method, headers: { 'content-type': 'application/json' }, body: method === 'OPTIONS' ? undefined : '{"who":"x","text":"y"}' });
        assert.equal(res.status, 405, `${method} ${pathname}`);
        assert.equal(res.headers.allow, 'GET, HEAD');
      }
    }
    // The engine's own sockets are not on this port, key or not.
    for (const pathname of ['/ws', '/ws/live', '/ws/programs']) {
      const page = new WebSocket(`ws://127.0.0.1:${port}${pathname}?key=${KEY}`);
      const outcome = await new Promise<number>((resolve) => {
        page.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        page.once('open', () => resolve(101));
        page.once('error', () => resolve(-1));
      });
      page.terminate();
      assert.equal(outcome, 403, pathname);
    }
    assert.equal((await ask(port, `/program/ping?key=${KEY}`)).status, 204);
    assert.equal((await ask(port, '/program/ping?key=wrong')).status, 403);
    assert.equal((await ask(port, '/program/ping')).status, 403);
    // A malformed address is a bad request, and the server is still there after it.
    assert.equal((await ask(port, '/assets/%E0%A4%A')).status, 400);
    assert.equal((await ask(port, `/program/ping?key=${KEY}`)).status, 204);
  } finally {
    await server.close();
  }
});

test('a page without the key, from another site, through a proxy or under another name is refused', async () => {
  const { server, port } = await onAir();
  const errors: unknown[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => void errors.push(args.join(' '));
  try {
    const refusedWith = async (query: string, options: WebSocket.ClientOptions = {}) => {
      const page = watch(port, query, options);
      const outcome = await page.outcome;
      page.ws.terminate();
      return outcome;
    };
    assert.deepEqual(await refusedWith(''), { refused: 403 });
    assert.deepEqual(await refusedWith('key=wrong'), { refused: 403 });
    assert.deepEqual(await refusedWith(`key=${KEY.slice(0, -1)}X`), { refused: 403 }, 'a key of the right length that is wrong');
    assert.deepEqual(await refusedWith(`key=${KEY}`, { origin: 'https://evil.example' }), { refused: 403 });
    assert.deepEqual(await refusedWith(`key=${KEY}`, { origin: 'http://localhost:4747' }), { refused: 403 }, "not even the engine's own page");
    assert.deepEqual(await refusedWith(`key=${KEY}`, { headers: { host: 'evil.example' } }), { refused: 403 }, 'a site whose name was pointed at this computer');
    assert.deepEqual(await refusedWith(`key=${KEY}`, { headers: { 'x-forwarded-for': '100.64.0.7' } }), { refused: 403 });
    assert.deepEqual(await refusedWith(`key=${KEY}`, { headers: { 'tailscale-user-login': 'someone@example.com' } }), { refused: 403 });
    // OBS (no Origin, or its own page's), the page on its own port, and the studio's dev server are let in.
    assert.deepEqual(await refusedWith(`key=${KEY}`), { open: true });
    assert.deepEqual(await refusedWith(`key=${KEY}`, { origin: `http://127.0.0.1:${port}` }), { open: true });
    assert.deepEqual(await refusedWith(`key=${KEY}`, { origin: `http://localhost:${port}` }), { open: true });
    assert.deepEqual(await refusedWith(`key=${KEY}`, { origin: 'http://localhost:5173' }), { open: true });

    // The same goes for the page and its pictures.
    assert.equal((await ask(port, '/', { headers: { host: 'evil.example' } })).status, 403);
    assert.equal((await ask(port, '/', { headers: { host: `localhost:${port}`, forwarded: 'for=100.64.0.7' } })).status, 403);
    assert.equal((await ask(port, '/', { headers: { host: `localhost:${port}` } })).status, 200);

    // The key is never written down, only why a page was refused; and an old key retried every few seconds is told once.
    const said = errors.join('\n');
    assert.ok(!said.includes(KEY.slice(0, 12)), 'the key is never in the log');
    assert.equal(errors.filter((line) => String(line).includes('missing or wrong')).length, 1);

    // More pages than anyone points at a program: the next is refused until one goes.
    const pages = [];
    for (let i = 0; i < 16; i++) {
      const page = watch(port);
      assert.deepEqual(await page.outcome, { open: true });
      pages.push(page);
    }
    assert.deepEqual(await refusedWith(`key=${KEY}`), { refused: 403 });
    pages[0]!.ws.close();
    await pages[0]!.closed;
    // (The server counts the page gone once it has seen its close, a moment after the page has.)
    let again = await refusedWith(`key=${KEY}`);
    for (let i = 0; i < 20 && 'refused' in again; i++) {
      await settle(50);
      again = await refusedWith(`key=${KEY}`);
    }
    assert.deepEqual(again, { open: true });
    for (const page of pages) page.ws.terminate();
  } finally {
    console.error = realError;
    await server.close();
  }
});

test('a picture is served only once its item is on the program, by a link that does not name the deck, and only with the key', async () => {
  const files = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-program-pics-'));
  const jpeg = path.join(files, 'bottle.jpg');
  fs.writeFileSync(jpeg, 'JPEG-of-a-bottle');
  const png = path.join(files, 'smug-open.png');
  fs.writeFileSync(png, 'PNG-of-a-smug-gremlin');
  const askedPictures: string[] = [];
  const askedArt: string[] = [];
  const { program, send, server, port } = await onAir({
    pictureFile: (picture) => (askedPictures.push(picture), picture === bottle.picture ? jpeg : picture === sword.picture ? jpeg : null),
    artFile: (persona, name) => (askedArt.push(`${persona}/${name}`), name === 'smug-open' ? png : null),
  });
  try {
    const link = program.snapshot().board!.current!.picture!;
    assert.match(link, /^\/program\/pic\/[A-Za-z0-9_-]{22}\.jpg$/);
    assert.ok(!link.includes('mystery') && !link.includes('bottle'));
    const got = await ask(port, `${link}?key=${KEY}`);
    assert.equal(got.status, 200);
    assert.equal(got.headers['content-type'], 'image/jpeg');
    assert.equal(String(got.body), 'JPEG-of-a-bottle');
    assert.equal((await ask(port, link)).status, 403, 'not without the key');
    assert.equal((await ask(port, `${link}?key=wrong`)).status, 403);

    // A deck's own path, a made-up link, and a way out of the folder are not pictures here.
    for (const pathname of [`/program/pic/${'A'.repeat(22)}.jpg`, '/program/pic/mystery-b94d/a-pet-tiger.jpg', '/program/pic/..%2F..%2Fpackage.json', `/program/pic/${link.slice(13, 25)}.jpg`]) {
      assert.equal((await ask(port, `${pathname}?key=${KEY}`)).status, 404, pathname);
    }
    // Nothing but a revealed item's picture was ever looked up.
    assert.deepEqual([...new Set(askedPictures)], [bottle.picture]);

    // Links are the program's own and stay the same: a page that loads again gets the same picture.
    send({ type: 'game', state: { ...auction, phase: 'sold', lastResult: { item: bottle, winner: 'creator', price: 4 } } });
    assert.equal(program.snapshot().board!.current!.picture, link);

    // The cohost's art: the pose pictures of the cohost on the program, with the key.
    const art = await ask(port, `/program/art/smug-open.png?key=${KEY}`);
    assert.equal(art.status, 200);
    assert.equal(art.headers['content-type'], 'image/png');
    assert.equal((await ask(port, '/program/art/smug-open.png')).status, 403);
    for (const pathname of ['/program/art/..%2F..%2Fpersonas%2Fgremlin.png', '/program/art/smug-open.jpg', '/program/art/Smug-open.png', '/program/art/smug.png']) {
      assert.equal((await ask(port, `${pathname}?key=${KEY}`)).status, 404, pathname);
    }
    assert.deepEqual(askedArt, ['gremlin/smug-open']);
  } finally {
    await server.close();
  }
});

test('the page itself: the built program page, allowed to talk to this server alone, or a plain page saying to build it', async () => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-program-dist-'));
  fs.writeFileSync(path.join(path.dirname(dist), `${path.basename(dist)}-secret.txt`), 'not for the program');
  const { server, port } = await onAir({ dist });
  try {
    const before = await ask(port, '/');
    assert.equal(before.status, 200);
    assert.match(String(before.body), /not built yet/);
    assert.equal(before.headers['cache-control'], 'no-store');

    fs.writeFileSync(path.join(dist, 'program.html'), '<!doctype html><title>Yapped program</title><div id="program"></div>');
    fs.mkdirSync(path.join(dist, 'assets'));
    fs.writeFileSync(path.join(dist, 'assets', 'program-abc.js'), 'console.log(1)');
    const page = await ask(port, `/?key=${KEY}`);
    assert.equal(page.status, 200);
    assert.match(String(page.body), /id="program"/);
    assert.equal(page.headers['cache-control'], 'no-store');
    const policy = String(page.headers['content-security-policy']);
    assert.match(policy, new RegExp(`connect-src 'self' ws://127\\.0\\.0\\.1:${port} ws://localhost:${port};`));
    assert.match(policy, /frame-ancestors 'none'/);
    assert.equal(page.headers['referrer-policy'], 'no-referrer', 'the key in its address is not handed on');
    assert.equal((await ask(port, '/program.html')).status, 200);
    const head = await ask(port, '/', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);

    const script = await ask(port, '/assets/program-abc.js');
    assert.equal(script.status, 200);
    assert.match(String(script.headers['content-type']), /^text\/javascript/);
    for (const pathname of ['/assets/..%2Fprogram.html', '/assets/%2E%2E/%2E%2E/' + `${path.basename(dist)}-secret.txt`, '/assets/']) {
      assert.equal((await ask(port, pathname)).status, 404, pathname);
    }
  } finally {
    await server.close();
  }
});

test("the page's line to the engine: it opens, it says when the key is wrong, and it comes back by itself when the engine does", async () => {
  const { program, server: first, port } = await onAir();
  let server = first;
  const check = (key: string) => async () => {
    try {
      const res = await ask(port, `/program/ping?key=${encodeURIComponent(key)}`);
      return res.status === 204 ? ('ok' as const) : res.status === 403 ? ('refused' as const) : ('down' as const);
    } catch {
      return 'down' as const;
    }
  };
  const line = (key: string) => {
    const links: Link[] = [];
    const snapshots: ProgramSnapshot[] = [];
    const connection = connectProgram({
      url: `ws://127.0.0.1:${port}/ws/program?key=${encodeURIComponent(key)}`,
      open: (url) => new WebSocket(url) as unknown as SocketLike,
      check: check(key),
      onSnapshot: (snapshot) => snapshots.push(snapshot),
      onLink: (link) => links.push(link),
    });
    return { links, snapshots, connection, state: () => links.at(-1)?.state };
  };
  const good = line(KEY);
  const wrong = line('an-old-key-from-last-week');
  try {
    await until(() => good.state() === 'open' && good.snapshots.length > 0, 'the line to open');
    assert.equal(good.snapshots[0]!.board?.current?.name, 'A bottle of wine');
    await until(() => wrong.state() === 'refused', 'the wrong key to be told');
    assert.equal(wrong.snapshots.length, 0);

    // The engine stops: the page knows it has lost the line, and keeps what it last had.
    await server.close();
    await until(() => good.state() === 'lost', 'the line to drop');
    // It starts again on the same port, with the show moved on: the page is back, and up to date, by itself.
    program.setScene('chat');
    server = await startProgramServer({ port, key: KEY, program, dist: fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-program-dist-')), pictureFile: () => null, artFile: () => null });
    await until(() => good.state() === 'open' && good.snapshots.at(-1)?.scene === 'chat', 'the line to come back', 10_000);
    assert.deepEqual(
      good.links.map((link) => link.state),
      ['connecting', 'open', 'lost', 'open'],
    );
    assert.equal(wrong.state(), 'refused', 'a wrong key stays wrong');
  } finally {
    good.connection.stop();
    wrong.connection.stop();
    await server.close();
  }
});

test('the program key is made once and kept, and the engine starts without the program if its port is taken', async () => {
  const key = programKey();
  assert.ok(key.length >= 16);
  assert.equal(programKey(), key, 'the same key from one start to the next, so the address in OBS keeps working');
  const file = path.join(projects, '_secrets', 'program.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { key });

  // Switched off: no program, and the studio says so.
  process.env.YAPPED_PROGRAM_PORT = 'off';
  const off = listenForProgram(4747);
  assert.equal(programLink(), null);
  await off.close();

  // On a free port: the link to put in OBS, which opens the program and nothing else.
  delete process.env.YAPPED_PROGRAM_PORT;
  const realLog = console.log;
  console.log = () => undefined;
  const on = listenForProgram(0);
  await until(() => programLink() !== null, 'the program to start');
  const link = programLink()!;
  assert.equal(link.url, `http://127.0.0.1:${link.port}/?key=${encodeURIComponent(key)}`);
  assert.equal((await ask(link.port, `/program/ping?key=${encodeURIComponent(key)}`)).status, 204);
  await on.close();
  console.log = realLog;
  assert.equal(programLink(), null);

  // Its port is taken: that is written down, and nothing else happens.
  const taken = http.createServer();
  await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
  const busy = (taken.address() as AddressInfo).port;
  const errors: string[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => void errors.push(args.join(' '));
  try {
    const blocked = listenForProgram(busy - 1);
    await blocked.close();
    assert.equal(programLink(), null);
    assert.ok(errors.some((line) => line.includes('could not start') && line.includes(String(busy))));
  } finally {
    console.error = realError;
    taken.close();
  }
});

test("the studio decides what goes on the program: a chat line it approved, and the scene; nothing else can", async () => {
  const guard = {} as Parameters<typeof handleShow>[3];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    handleShow(req, res, url, guard).then(
      (answered) => {
        if (!answered) res.writeHead(404).end();
      },
      (err: unknown) => {
        res.writeHead(err instanceof UserError ? err.status : 500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const post = (pathname: string, body: unknown) => ask(port, pathname, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const shown = await ask(port, '/api/show/program');
    assert.equal(shown.status, 200);
    assert.equal(shown.headers['cache-control'], 'no-store');
    const body = JSON.parse(String(shown.body)) as { link: unknown; snapshot: ProgramSnapshot };
    assert.equal(body.link, null, 'no program server is running in this test');
    assert.equal(body.snapshot.v, 1);

    const chat = await post('/api/show/program/chat', { who: 'dan_the_man', text: 'Gremlin is robbing you' });
    assert.equal(chat.status, 200);
    assert.deepEqual(engineProgram.snapshot().chat, { who: 'dan_the_man', text: 'Gremlin is robbing you' });
    assert.equal((await post('/api/show/program/chat', { who: 'dan', text: '   ' })).status, 400);
    assert.equal((await post('/api/show/program/chat', { clear: true })).status, 200);
    assert.equal(engineProgram.snapshot().chat, null);

    assert.equal((await post('/api/show/program/scene', { scene: 'ending' })).status, 200);
    assert.equal(engineProgram.snapshot().scene, 'ending');
    assert.equal((await post('/api/show/program/scene', { scene: 'backstage' })).status, 400);
    assert.equal((await post('/api/show/program/scene', { scene: null })).status, 200);
    assert.equal(engineProgram.snapshot().scene, 'break', 'with no session, the program is on its break card');
    assert.equal((await ask(port, '/api/show/nothing')).status, 404);
  } finally {
    server.close();
  }
});
