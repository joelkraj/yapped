import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ProgramSnapshot } from '@yapped/shared';
import { connectProgram, readProgramEvent, retryAfterMs, type Link, type SocketLike } from '../../studio/src/program/connection.js';
import { LOST_HOLD_MS, programView } from '../../studio/src/program/view.js';

/**
 * The program page (OBS's Browser Source): what it draws from a snapshot and the state of its line,
 * how it keeps trying when the line drops, and what it is made of. Its line against the real program
 * server is in program-server.test.ts.
 */

const studio = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'studio');
const T0 = Date.parse('2026-12-04T20:00:00Z');

const snapshot = (over: Partial<ProgramSnapshot> = {}): ProgramSnapshot => ({
  v: 1,
  at: T0,
  scene: 'challenge',
  title: 'Mystery $20 draft',
  board: { format: 'blind-auction', title: 'Mystery $20 draft', progress: 'Item 2 of 8', current: { name: 'A bottle of wine' }, sides: [] },
  cohost: { name: 'Gremlin', pose: 'smug', speaking: true },
  caption: { who: 'cohost', text: 'Two dollars. Final offer.' },
  chat: { who: 'dan', text: 'he is robbing you' },
  status: 'live',
  ...over,
});
const link = (state: Link['state'], since = T0): Link => ({ state, since });

test('the program draws the snapshot while its line is open, and says so in a corner when the voice is on hold', () => {
  const view = programView(snapshot(), link('open'), T0);
  assert.equal(view.screen, 'program');
  assert.equal(view.scene, 'challenge');
  assert.deepEqual(view.caption, { who: 'cohost', text: 'Two dollars. Final offer.' });
  assert.deepEqual(view.chat, { who: 'dan', text: 'he is robbing you' });
  assert.equal(view.speaking, true);
  assert.equal(view.badge, null);
  assert.equal(programView(snapshot({ status: 'hold' }), link('open'), T0).badge, 'Technical hold');
  // Between sessions, with nothing on the board yet: the break card says the show is starting.
  assert.equal(programView(snapshot({ scene: 'break', status: 'idle', board: null, cohost: null }), link('open'), T0).breakLine, 'Starting soon');
  assert.equal(programView(snapshot({ scene: 'break', status: 'idle' }), link('open'), T0).breakLine, 'Be right back');
});

test('when the line drops the board stays up and the moment goes: no caption, no chat line, a closed mouth; after a while, the break card', () => {
  const lost = link('lost', T0);
  const soon = programView(snapshot(), lost, T0 + 2000);
  assert.equal(soon.screen, 'program');
  assert.equal(soon.scene, 'challenge', 'a dropped socket does not take the board off a broadcast');
  assert.equal(soon.snapshot?.board?.current?.name, 'A bottle of wine');
  assert.equal(soon.caption, null);
  assert.equal(soon.chat, null);
  assert.equal(soon.speaking, false);
  assert.equal(soon.badge, 'Reconnecting');
  const later = programView(snapshot(), lost, T0 + LOST_HOLD_MS);
  assert.equal(later.scene, 'break');
  assert.equal(later.breakLine, 'Be right back');
  assert.equal(later.speaking, false);
  // Back: the snapshot it is sent says what is true now.
  assert.equal(programView(snapshot({ caption: null }), link('open', T0 + LOST_HOLD_MS + 500), T0 + LOST_HOLD_MS + 600).scene, 'challenge');
});

test('before anything is heard the page waits on a break card, and a wrong key says so instead of a blank', () => {
  const waiting = programView(null, link('connecting'), T0);
  assert.equal(waiting.screen, 'waiting');
  assert.equal(waiting.breakLine, 'Starting soon');
  assert.equal(waiting.badge, null);
  assert.equal(programView(null, link('lost'), T0).badge, 'Reconnecting');
  const refused = programView(snapshot(), link('refused'), T0);
  assert.equal(refused.screen, 'refused');
  assert.equal(refused.snapshot, null, 'nothing of a program is drawn under a wrong key');
  assert.equal(refused.caption, null);
});

test('the page takes snapshots and nothing else from its socket', () => {
  assert.deepEqual(readProgramEvent(JSON.stringify({ type: 'snapshot', snapshot: snapshot() })), snapshot());
  for (const data of [
    JSON.stringify({ type: 'snapshot', snapshot: { ...snapshot(), v: 2 } }),
    JSON.stringify({ type: 'cohost-text', delta: 'hi' }),
    JSON.stringify(snapshot()),
    '{"type":"snapshot"',
    'null',
    new Uint8Array([1, 2]),
    undefined,
  ]) {
    assert.equal(readProgramEvent(data), null);
  }
});

test('it tries again quickly at first, then every five seconds, and every ten while the key is wrong', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 9].map((tries) => retryAfterMs(tries)), [500, 1000, 2000, 4000, 5000, 5000]);
  assert.equal(retryAfterMs(1, true), 10_000);
});

/** A socket the test opens and closes by hand, and a clock whose timers it runs. */
function fakeLine(answers: ('ok' | 'refused' | 'down')[]) {
  const sockets: (SocketLike & { closed: boolean })[] = [];
  const timers: { ms: number; run: () => void; live: boolean }[] = [];
  const links: Link['state'][] = [];
  const snapshots: ProgramSnapshot[] = [];
  let checks = 0;
  const connection = connectProgram({
    url: 'ws://127.0.0.1:4748/ws/program?key=k',
    open: () => {
      const socket = { onopen: null, onmessage: null, onclose: null, onerror: null, closed: false, close: () => void (socket.closed = true) } as SocketLike & { closed: boolean };
      sockets.push(socket);
      return socket;
    },
    check: async () => answers[Math.min(checks++, answers.length - 1)]!,
    onSnapshot: (one) => snapshots.push(one),
    onLink: (one) => links.push(one.state),
    now: () => T0,
    later: (ms, run) => {
      const timer = { ms, run, live: true };
      timers.push(timer);
      return () => void (timer.live = false);
    },
  });
  const runTimers = () => {
    for (const timer of timers.splice(0)) if (timer.live) timer.run();
  };
  return { sockets, timers, links, snapshots, connection, runTimers, checks: () => checks };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('a key that was wrong and is put right (or an engine that comes back) is picked up without reloading the page; a stopped page stops', async () => {
  const line = fakeLine(['refused', 'refused', 'ok']);
  // Never opens: it asks whether the key is wrong, and is told so.
  line.sockets[0]!.onclose!({});
  await flush();
  assert.deepEqual(line.links, ['connecting', 'refused']);
  assert.equal(line.timers.at(-1)!.ms, 10_000);
  line.runTimers();
  line.sockets[1]!.onclose!({});
  await flush();
  // The key is right now (the engine kept its key and the address was fixed): it goes back to trying.
  line.runTimers();
  line.sockets[2]!.onclose!({});
  await flush();
  assert.deepEqual(line.links, ['connecting', 'refused', 'connecting']);
  line.runTimers();
  const socket = line.sockets[3]!;
  socket.onopen!({});
  socket.onmessage!({ data: JSON.stringify({ type: 'snapshot', snapshot: snapshot() }) });
  socket.onmessage!({ data: 'not a snapshot' });
  assert.deepEqual(line.links, ['connecting', 'refused', 'connecting', 'open']);
  assert.equal(line.snapshots.length, 1);
  // It drops after being open: lost, and it tries again soon, without asking about the key.
  const checksBefore = line.checks();
  socket.onclose!({});
  assert.deepEqual(line.links.at(-1), 'lost');
  assert.equal(line.timers.at(-1)!.ms, 500);
  assert.equal(line.checks(), checksBefore);
  // The page is closed (OBS hides the source): nothing more is opened.
  line.connection.stop();
  line.runTimers();
  assert.equal(line.sockets.length, 4);
});

test('the program page is made only of the program: no studio, no engine token, and no sound', () => {
  const dir = path.join(studio, 'src', 'program');
  const files = fs.readdirSync(dir).filter((name) => /\.(ts|tsx)$/.test(name));
  assert.deepEqual(files.sort(), ['Board.tsx', 'Program.tsx', 'Puppet.tsx', 'connection.ts', 'main.tsx', 'view.ts']);
  const sources = [...files.map((name) => path.join(dir, name)), path.join(studio, 'src', 'den-motion.ts')];
  for (const file of sources) {
    const text = fs.readFileSync(file, 'utf8');
    // It plays nothing: the voices reach the stream once, from the studio.
    assert.ok(!/AudioContext|new Audio\b|HTMLAudioElement|<audio|<video|speechSynthesis|\.play\(\)/.test(text), `${path.basename(file)} makes no sound`);
    // It reaches the engine only through its own socket and its own server's files.
    assert.ok(!/\/api\/|engineFetch|x-yapped-token|localStorage|sessionStorage/.test(text), `${path.basename(file)} has nothing of the engine's API`);
    for (const [, from] of text.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)) {
      assert.ok(['react', 'react-dom/client', '@yapped/shared', '../den-motion', './program.css'].includes(from!) || /^\.\/[A-Za-z]+$/.test(from!), `${path.basename(file)} imports ${from}`);
    }
  }
  const page = fs.readFileSync(path.join(studio, 'program.html'), 'utf8');
  assert.deepEqual([...page.matchAll(/src="([^"]+)"/g)].map((match) => match[1]), ['/src/program/main.tsx']);
  assert.match(page, /<meta name="referrer" content="no-referrer"/);
});
