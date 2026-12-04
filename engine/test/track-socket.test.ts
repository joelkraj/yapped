import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import WebSocket, { WebSocketServer } from 'ws';

/**
 * A /ws/track socket whose handshake fails must not leave its track open. The track holds the studio
 * from the moment its file opens, so one left open kept every later cut, render and transcription
 * waiting until the engine restarted (a phone's upgrade dropping on a flaky network was enough).
 * The server here routes upgrades the way server.ts does, on port 0, with the lease in a temp folder.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-track-socket-'));
const lease = await import('../src/live/open.js');
const disk = await import('../src/live/disk.js');
const project = await import('../src/project.js');
const { acceptTrackSocket } = await import('../src/track-socket.js');

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(what: string, ok: () => boolean) {
  for (let i = 0; i < 300 && !ok(); i++) await sleep(10);
  assert.ok(ok(), what);
}

async function engineLike(wss: WebSocketServer) {
  const server = http.createServer((_req, res) => res.end());
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const session = project.getSession(url.searchParams.get('session') ?? '');
    if (!session) return void socket.destroy();
    let track: ReturnType<typeof project.openTrack>;
    try {
      track = project.openTrack(session, { trackId: 'creator-mic', format: 'pcm', sampleRate: 48000 });
    } catch {
      return void socket.destroy();
    }
    acceptTrackSocket(wss, req, socket, head, track);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  return { server, port };
}

/** An upgrade request ws refuses (abortHandshake): its key is not a valid one. */
function badHandshake(port: number, sessionId: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`GET /ws/track?session=${sessionId} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: not-a-key\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let answer = '';
    socket.on('data', (data) => (answer += data.toString()));
    socket.on('close', () => resolve(answer));
    socket.on('error', reject);
  });
}

test('a track whose handshake fails lets the studio go, and the device can open it again', async (t) => {
  lease.resetStudioLease();
  lease.configureStudioLease({ dir: path.join(process.env.YAPPED_PROJECTS!, '_leases'), quiet: true, pollMs: 10 });
  const putBack = disk.useFreeSpace(async () => ({ free: 500e9, total: 1000e9 }));
  const wss = new WebSocketServer({ noServer: true });
  const { server, port } = await engineLike(wss);
  t.after(() => {
    putBack();
    lease.resetStudioLease();
    wss.close();
    server.close();
  });
  const session = await project.createSession();

  const answer = await badHandshake(port, session.id);
  assert.match(answer, /^HTTP\/1\.1 400/);
  await until('the failed handshake still holds the studio', () => lease.studioHolders().length === 0);
  assert.equal((await lease.studioVerdict()).free, true);

  // The phone reconnects: the track is not "already open", and it records.
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/track?session=${session.id}`);
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
  assert.deepEqual(
    lease.studioHolders().map((holder) => holder.kind),
    ['capture'],
  );
  ws.send(Buffer.alloc(9600));
  await sleep(50);
  ws.close();
  await until('the closed track still holds the studio', () => lease.studioHolders().length === 0);
  assert.equal(session.tracks.get('creator-mic')?.bytes, 9600);
});

test('a track opened while the socket server is shutting down lets the studio go', async (t) => {
  lease.resetStudioLease();
  lease.configureStudioLease({ dir: path.join(process.env.YAPPED_PROJECTS!, '_leases'), quiet: true, pollMs: 10 });
  const wss = new WebSocketServer({ noServer: true });
  const { server, port } = await engineLike(wss);
  t.after(() => {
    lease.resetStudioLease();
    server.close();
  });
  wss.close(); // ws answers 503 and never calls back
  const session = await project.createSession();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/track?session=${session.id}`);
  const status = await new Promise<number>((resolve) => ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0)).once('error', () => resolve(-1)));
  assert.equal(status, 503);
  await until('the refused track still holds the studio', () => lease.studioHolders().length === 0);
  assert.equal(session.tracks.has('creator-mic'), false);
});
