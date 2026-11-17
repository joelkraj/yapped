import assert from 'node:assert/strict';
import { createECDH, createPublicKey, createVerify } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

// Keys and addresses go to a throwaway folder, not the real projects folder.
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-push-'));
const { notify, pushKeys, subscribe, vapidHeader } = await import('../src/push.js');

test('the pass sent to a push service is signed by the engine and names that service', async () => {
  const keys = await pushKeys();
  assert.equal(Buffer.from(keys.publicKey, 'base64url').length, 65);
  assert.deepEqual(await pushKeys(), keys, 'the keys are made once and kept');
  const header = vapidHeader('https://web.push.apple.com/abc123', keys, Date.parse('2026-11-16T12:00:00Z'));
  const [, token, k] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(header)!;
  assert.equal(k, keys.publicKey);
  const [head, claims, signature] = token!.split('.');
  const said = JSON.parse(Buffer.from(claims!, 'base64url').toString()) as { aud: string; exp: number; sub: string };
  assert.equal(said.aud, 'https://web.push.apple.com');
  assert.ok(said.exp > Date.parse('2026-11-16T12:00:00Z') / 1000 && said.exp < Date.parse('2026-11-17T12:00:00Z') / 1000);
  assert.match(said.sub, /^mailto:|^https:/);
  const point = Buffer.from(keys.publicKey, 'base64url');
  const pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33, 65).toString('base64url') }, format: 'jwk' });
  assert.ok(createVerify('SHA256').update(`${head}.${claims}`).verify({ key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url')));
  void createECDH;
});

test('only real push services are accepted, and a dead address is forgotten', async () => {
  await assert.rejects(subscribe('https://evil.example/push'), /not a push address/);
  await assert.rejects(subscribe('http://web.push.apple.com/x'), /not a push address/);
  await subscribe('https://web.push.apple.com/alive');
  await subscribe('https://fcm.googleapis.com/fcm/send/dead');
  const asked: string[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    asked.push(url);
    assert.match((init.headers as Record<string, string>).authorization!, /^vapid t=/);
    assert.equal(init.body, undefined, 'nothing about the session is sent');
    return new Response(null, { status: url.endsWith('dead') ? 410 : 201 });
  }) as unknown as typeof fetch;
  assert.equal(await notify(fake), 1);
  assert.equal(asked.length, 2);
  asked.length = 0;
  assert.equal(await notify(fake), 1);
  assert.deepEqual(asked, ['https://web.push.apple.com/alive']);
});
