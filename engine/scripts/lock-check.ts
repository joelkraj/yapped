// Checks that the engine refuses live-session sockets that are not the studio's. Opens no paid session.
import WebSocket from 'ws';
import { defaultPort } from '../src/config.js';
import { engineToken } from './engine-token.js';
const token = await engineToken(defaultPort);
const attempt = (label: string, query: string, headers: Record<string, string>, expectOpen: boolean) =>
  new Promise<boolean>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${defaultPort}/ws/live?persona=__none__${query}`, { headers });
    let settled = false;
    const done = (opened: boolean, how: string) => {
      if (settled) return;
      settled = true;
      console.log(`${opened === expectOpen ? 'PASS' : 'FAIL'}  ${label}: ${how}`);
      ws.terminate();
      resolve(opened === expectOpen);
    };
    ws.on('open', () => done(true, 'connected'));
    ws.on('unexpected-response', (_req, res) => done(false, `refused (${res.statusCode})`));
    ws.on('error', (err) => done(false, `refused (${err.message})`));
  });
const results = [
  await attempt('socket from another website, no token', '', { origin: 'https://evil.example' }, false),
  await attempt('socket from another website, stolen-shaped token', '&token=abc', { origin: 'https://evil.example' }, false),
  await attempt('socket with no token', '', {}, false),
  await attempt('socket from another website even with the real token', `&token=${token}`, { origin: 'https://evil.example' }, false),
  // An unknown persona means this connects and is then closed by the engine without reaching the voice service.
  await attempt('socket from the studio with the token', `&token=${token}`, { origin: 'http://localhost:5173' }, true),
];
process.exit(results.every(Boolean) ? 0 : 1);
