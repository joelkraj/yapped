import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import { test } from 'node:test';

// The guard keeps its paired phones beside the projects, so the test gets a folder of its own.
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-guard-'));
process.env.YAPPED_PHONE_HOST = 'my-pc.tail1234.ts.net';
const { createGuard } = await import('../src/guard.js');

const request = (headers: Record<string, string>) => ({ headers }) as unknown as http.IncomingMessage;
const local = request({ host: 'localhost:4747' });
// A real .env has the last word on the phone's address, so the test asks the guard what it ended up with.
const host = createGuard(4747).phoneHost;
const phone = request({ host, 'tailscale-user-login': 'me@example.com', origin: `https://${host}` });

test('a request from this machine is local, and one through Tailscale is not', () => {
  const guard = createGuard(4747);
  assert.equal(guard.remote(local), false);
  assert.equal(guard.remote(phone), true);
  // Tailscale's header marks it as remote even if the Host header claims otherwise.
  assert.equal(guard.remote(request({ host: 'localhost:4747', 'tailscale-user-login': 'me@example.com' })), true);
  assert.equal(guard.refuse(phone), null);
  assert.match(guard.refuse(request({ host: 'evil.example.com' })) ?? '', /only answers to localhost/);
  assert.match(guard.refuse(request({ host, origin: 'https://evil.example.com' })) ?? '', /not the Yapped studio/);
});

test('a phone is paired once with the printed code, and remembered after a restart', () => {
  const guard = createGuard(4747);
  assert.equal(guard.paired('x'.repeat(40)), false);
  assert.equal(guard.pair('00000-00000'), null);
  const code = guard.pairingCode();
  const secret = guard.pair(code.toLowerCase());
  assert.ok(secret && secret.length >= 32);
  assert.equal(guard.paired(secret), true);
  assert.notEqual(guard.pairingCode(), code, 'a code works once');
  assert.equal(guard.pair(code), null);
  assert.equal(createGuard(4747).paired(secret), true);
});
