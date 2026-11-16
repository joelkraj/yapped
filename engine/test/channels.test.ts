import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

// Channel files go to a throwaway folder, not the real one.
process.env.YAPPED_CHANNELS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-channels-'));
const { channelProblems, getChannel, listChannels, saveChannel, sessionInfo } = await import('../src/channels.js');

test('main is always there, and a new channel sits beside it without its accounts', async () => {
  assert.deepEqual((await listChannels()).map((c) => c.id), ['main']);
  const made = await saveChannel({ name: 'Yapped Gaming!', persona: 'gremlin', creator: 'Joel', formats: ['who-am-i'], posting: { times: ['20:00', '9:30'], platforms: ['TikTok', 'myspace'] } }, ['gremlin']);
  assert.equal(made.id, 'yapped-gaming');
  assert.deepEqual(made.posting.times, ['20:00', '9:30'].sort());
  assert.deepEqual(made.posting.platforms, ['tiktok']);
  assert.equal(made.posting.profile, undefined);
  assert.deepEqual((await listChannels()).map((c) => c.id), ['main', 'yapped-gaming']);
  // No profile of its own: it cannot post, whatever main has.
  assert.ok(channelProblems(await getChannel('yapped-gaming'), ['gremlin']).some((p) => /Upload-Post/.test(p)));
});

test('a channel can be changed but not made twice, and bad input is refused', async () => {
  await assert.rejects(saveChannel({ name: 'Yapped Gaming', persona: 'gremlin' }, ['gremlin']), /already a channel/);
  const changed = await saveChannel({ id: 'yapped-gaming', name: 'Gaming', persona: 'gremlin', posting: { profile: 'gaming', times: ['18:00'], platforms: ['youtube'] } }, ['gremlin']);
  assert.equal(changed.name, 'Gaming');
  assert.equal(changed.posting.profile, 'gaming');
  assert.equal(changed.creator, 'Joel');
  await assert.rejects(saveChannel({ name: 'X', persona: 'nobody' }, ['gremlin']), /Pick a cohost/);
  await assert.rejects(saveChannel({ name: 'Y', persona: 'gremlin', posting: { times: ['25:00'] } }, ['gremlin']), /not a time of day/);
  await assert.rejects(saveChannel({ name: '!!!', persona: 'gremlin' }, ['gremlin']), /cannot be used/);
});

test('a session recorded before channels existed belongs to main', async () => {
  assert.deepEqual(await sessionInfo(path.join(os.tmpdir(), 'no-such-session')), { channel: 'main' });
});
