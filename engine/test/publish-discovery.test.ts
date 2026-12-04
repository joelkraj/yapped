import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { PublicationPlan } from '@yapped/shared';
import { discover, readAccounts } from '../src/publish/discovery.js';
import { stopState } from '../src/publish/control.js';
import { openPublishing } from '../src/publish/service.js';
import { FakeUploadPost } from './fake-upload-post.js';

/**
 * Read-only discovery against a stand-in Upload-Post: what makes a destination connected, what is a rename
 * (same account) and what is a replacement (another account, whose work is held), and what a signed-out
 * or missing account looks like. Each test has its own records folder.
 */

function world() {
  const pub = openPublishing(fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-discover-')));
  const fake = new FakeUploadPost();
  const run = (record = true) => discover({ profiles: pub.profiles, outbox: pub.outbox, apiKey: 'k', doFetch: fake.fetch }, { record });
  return { pub, fake, run };
}

const plan = (id: string, destinationId: string, scheduledAt?: string): PublicationPlan => ({
  v: 1,
  id,
  key: `s/${id}`,
  title: id,
  profileId: 'show',
  platform: 'tiktok',
  destinationId,
  asset: { id: 'a', sha256: null, kind: 'moment' },
  metadata: { title: 't', caption: 'c', description: 'd' },
  metadataRevision: 'm',
  visibility: 'public',
  ...(scheduledAt ? { scheduledAt } : {}),
  timezone: 'UTC',
  approval: { by: 'creator', at: new Date().toISOString(), assetSha256: null, metadataRevision: 'm' },
  repeat: 0,
  origin: 'new',
  createdAt: new Date().toISOString(),
});

test('the reply is read loosely: an empty slot is no account, and nothing unknown becomes an id', () => {
  const got = readAccounts({ profiles: [{ username: 'up', social_accounts: { tiktok: { username: 'me', display_name: 'Me' }, youtube: '', instagram: null, myspace: { id: 'x' } } }] });
  assert.deepEqual(got.profiles, ['up']);
  assert.deepEqual(got.accounts, [{ uploadPostProfile: 'up', platform: 'tiktok', handle: 'me', displayName: 'Me', state: 'connected' }]);
});

test('a rename keeps the destination and its work; another account behind it holds the work, here and at the provider', async () => {
  const { pub, fake, run } = world();
  await pub.profiles.saveDestination({ profileId: 'show', platform: 'tiktok', uploadPostProfile: 'up-show' });
  fake.users = [{ username: 'up-show', social_accounts: { tiktok: { id: 'tt-1', username: 'old' } } }];
  const first = await run();
  assert.equal(first.destinations[0]!.change, 'connected');
  assert.equal((await pub.profiles.destination('show.tiktok'))!.health.source, 'discovery');

  // Approved work bound to tt-1: one waiting here, one Upload-Post holds.
  const bound = { profileId: 'show', platform: 'tiktok' as const, destinationId: 'show.tiktok', uploadPostProfile: 'up-show', accountId: 'tt-1', origin: 'request' as const, boundAt: new Date().toISOString() };
  await pub.outbox.create(plan('p-ready', 'show.tiktok'), { state: 'ready', binding: bound, why: 'test' });
  await pub.outbox.create(plan('p-remote', 'show.tiktok', new Date(Date.now() + 86_400_000).toISOString()), { state: 'ready', binding: bound, why: 'test' });
  await pub.outbox.transition('p-remote', 'submitting', 'test');
  await pub.outbox.transition('p-remote', 'remotely-scheduled', 'test', { patch: (i) => (i.provider = { jobId: 'job-9' }) });

  (fake.users[0]!.social_accounts.tiktok as { username: string }).username = 'new-name';
  const renamed = await run();
  assert.equal(renamed.destinations[0]!.change, 'renamed');
  assert.deepEqual(renamed.destinations[0]!.held, []);
  assert.equal((await pub.outbox.get('p-ready'))!.state, 'ready');
  assert.deepEqual((await pub.profiles.destination('show.tiktok'))!.previousHandles, ['old']);

  fake.users[0]!.social_accounts.tiktok = { id: 'tt-2', username: 'someone-else' };
  const replaced = await run();
  assert.equal(replaced.destinations[0]!.change, 'replaced');
  assert.deepEqual(replaced.destinations[0]!.held.sort(), ['p-ready', 'p-remote']);
  const remote = (await pub.outbox.get('p-remote'))!;
  assert.equal(remote.state, 'blocked');
  assert.equal(remote.hold!.remoteJobId, 'job-9');
  // The schedule Upload-Post holds is still counted as with Upload-Post: a pause would not stop it.
  await pub.outbox.setPaused(true);
  const stop = await stopState(pub.outbox);
  assert.equal(stop.remote, 1);
  assert.equal(stop.everythingStopped, false);
  // Discovery only ever read.
  assert.ok(fake.sent.every((s) => s.method === 'GET'));
});

test('a signed-out account, a missing account and a missing profile are each said, and none is connected', async () => {
  const { pub, fake, run } = world();
  for (const platform of ['tiktok', 'youtube', 'instagram'] as const) await pub.profiles.saveDestination({ profileId: 'show', platform, uploadPostProfile: platform === 'instagram' ? 'up-gone' : 'up-show' });
  fake.users = [{ username: 'up-show', social_accounts: { tiktok: { id: 'tt', username: 'a', reauth_required: true }, youtube: '' } }];
  const report = await run(false);
  const by = (id: string) => report.destinations.find((d) => d.id === id)!;
  assert.equal(by('show.tiktok').after, 'reauth-required');
  assert.equal(by('show.youtube').change, 'not-found');
  assert.match(by('show.instagram').detail, /no profile called up-gone/);
  assert.equal(report.recorded, false);
  assert.ok((await pub.profiles.destinations()).every((d) => d.health.state === 'unverified'), 'a dry run changes nothing');
  // Without a key, nothing is asked.
  const none = await discover({ profiles: pub.profiles, outbox: pub.outbox, doFetch: fake.fetch });
  assert.equal(none.ok, false);
  assert.equal(fake.sent.length, 1);
});
