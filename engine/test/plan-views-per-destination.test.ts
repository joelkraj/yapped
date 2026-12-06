import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { Post } from '../src/posting.js';

/**
 * The planner's "what has drawn views on this channel" read the newest destination's numbers for each post
 * (the post-level metrics), so a Short sent to Main's and Clips' YouTube accounts gave Clips' 321 views to
 * Main's games and none to Clips'. It now reads each destination's own numbers, per profile.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-planviews-'));
const saved = process.env.YAPPED_PROJECTS;
process.env.YAPPED_PROJECTS = root;
fs.mkdirSync(path.join(root, 's1', 'deck'), { recursive: true });
fs.writeFileSync(path.join(root, 's1', 'deck', 'doomsday-bunker.json'), '{}');
after(() => {
  if (saved === undefined) delete process.env.YAPPED_PROJECTS;
  else process.env.YAPPED_PROJECTS = saved;
  fs.rmSync(root, { recursive: true, force: true });
});

// As the walkthrough left it: one Short on Main's and Clips' YouTube accounts, the post-level numbers Clips'.
const post = {
  key: 's1/e1',
  sessionId: 's1',
  editId: 'e1',
  channel: 'main',
  status: 'posted',
  platforms: ['youtube'],
  metrics: { youtube: { views: 321 } },
  updatedAt: '2026-12-06T03:00:00.000Z',
  destinations: [
    { id: 'a', platform: 'youtube', profileId: 'main', state: 'published', metrics: { views: 40 } },
    { id: 'b', platform: 'youtube', profileId: 'clips', state: 'published', metrics: { views: 321 } },
    { id: 'c', platform: 'youtube', profileId: 'alias', state: 'cancelled' },
  ],
} as unknown as Post;

test('each channel is given only its own accounts\' views', async () => {
  const { channelViews, viewsByDeck } = await import('../src/plan.js');
  assert.deepEqual(channelViews(post, 'main'), { youtube: 40 });
  assert.deepEqual(channelViews(post, 'clips'), { youtube: 321 });
  assert.equal(channelViews(post, 'alias'), null);
  assert.deepEqual((await viewsByDeck([post], 'main')).get('doomsday-bunker'), { posts: 1, views: { youtube: 40 }, unmeasured: 0 });
  assert.deepEqual((await viewsByDeck([post], 'clips')).get('doomsday-bunker'), { posts: 1, views: { youtube: 321 }, unmeasured: 0 });
  assert.equal((await viewsByDeck([post], 'alias')).size, 0);
});

test('a published account with no number yet is unmeasured, not zero; an old record is its channel\'s as before', async () => {
  const { viewsByDeck } = await import('../src/plan.js');
  const unmeasured = { ...post, destinations: [{ id: 'a', platform: 'youtube', profileId: 'main', state: 'published' }] } as unknown as Post;
  assert.deepEqual((await viewsByDeck([unmeasured], 'main')).get('doomsday-bunker'), { posts: 0, views: {}, unmeasured: 1 });
  const old = { ...post, destinations: undefined } as Post;
  assert.deepEqual((await viewsByDeck([old], 'main')).get('doomsday-bunker'), { posts: 1, views: { youtube: 321 }, unmeasured: 0 });
  assert.equal((await viewsByDeck([old], 'clips')).size, 0);
});
