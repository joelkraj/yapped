import assert from 'node:assert/strict';
import type http from 'node:http';
import { test } from 'node:test';
import { createGuard } from '../src/guard.js';

const guard = createGuard(4747);
const request = (headers: Record<string, string>) => ({ headers }) as unknown as http.IncomingMessage;
const studio = { host: 'localhost:5173', origin: 'http://localhost:5173', 'sec-fetch-site': 'same-origin' };

test('the studio page is let in, with or without the proxy', () => {
  assert.equal(guard.refuse(request(studio)), null);
  assert.equal(guard.refuse(request({ host: '127.0.0.1:4747', origin: 'http://127.0.0.1:4747' })), null);
  assert.equal(guard.refuse(request(studio), { token: guard.token }), null);
});

test('a local script with no browser headers is let in', () => {
  assert.equal(guard.refuse(request({ host: '127.0.0.1:4747' })), null);
});

test('other web pages are refused', () => {
  assert.ok(guard.refuse(request({ host: '127.0.0.1:4747', origin: 'https://evil.example' })));
  assert.ok(guard.refuse(request({ host: '127.0.0.1:4747', origin: 'null' })));
  // Another app on this machine is still not the studio.
  assert.ok(guard.refuse(request({ host: 'localhost:4747', origin: 'http://localhost:3000' })));
  // A cross-site request that hides where it came from.
  assert.ok(guard.refuse(request({ host: '127.0.0.1:4747', 'sec-fetch-site': 'cross-site' })));
  assert.ok(guard.refuse(request({ host: 'localhost:4747', 'sec-fetch-site': 'same-site' })));
});

test('a hostile domain pointed at this machine is refused', () => {
  assert.ok(guard.refuse(request({ host: 'evil.example:4747' })));
  assert.ok(guard.refuse(request({ host: '127.0.0.1.evil.example' })));
  assert.ok(guard.refuse(request({})));
});

test('the token is required where asked for', () => {
  assert.ok(guard.refuse(request(studio), { token: null }));
  assert.ok(guard.refuse(request(studio), { token: 'wrong' }));
  assert.ok(guard.refuse(request(studio), { token: guard.token + 'x' }));
  assert.notEqual(createGuard(4747).token, guard.token);
});

test('rate limit counts per key', () => {
  for (let i = 0; i < 3; i++) assert.equal(guard.tooMany('a', 3), false);
  assert.equal(guard.tooMany('a', 3), true);
  assert.equal(guard.tooMany('b', 3), false);
});
