import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FakeUploadPost, forbidNetwork } from './fake-upload-post.js';

/**
 * The old code read a broken posts file as "no posts" and then saved over it. Publishing with a history
 * this computer cannot read is how a post goes out twice, so now nothing is sent, skipped or listed until
 * the file is fixed, and the file is left exactly as it was. In a process of its own, because the
 * publishing records are opened once per engine.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-closed-'));
const projects = path.join(root, 'projects');
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = path.join(root, 'channels');
process.env.YAPPED_EDITING = path.join(root, 'editing');

fs.mkdirSync(process.env.YAPPED_CHANNELS, { recursive: true });
fs.writeFileSync(path.join(process.env.YAPPED_CHANNELS, 'main.json'), JSON.stringify({ name: 'Main', posting: { profile: 'up-main', platforms: ['tiktok', 'youtube'], times: ['17:00'], tiktokPrivacy: '' } }));
const dir = path.join(projects, 'sess-a');
fs.mkdirSync(path.join(dir, 'edits', 'e1'), { recursive: true });
fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ channel: 'main' }));
fs.writeFileSync(path.join(dir, 'edits', 'e1.json'), JSON.stringify({ id: 'e1', title: 'A short', cuts: [], captions: [{ text: 'hi', speaker: 'creator' }] }));
fs.writeFileSync(path.join(dir, 'edits', 'e1', 'speaker.mp4'), 'video bytes');
const postsFile = path.join(projects, '_posting', 'posts.json');
fs.mkdirSync(path.dirname(postsFile), { recursive: true });
// Cut off mid-write.
const broken = '{\n  "sess-old/e1": {\n    "key": "sess-old/e1",\n    "status": "posted",\n    "platforms": ["tik';
fs.writeFileSync(postsFile, broken);

const { approve, listPosts, skip } = await import('../src/posting.js');
process.env.UPLOAD_POST_API_KEY = 'test-key';
forbidNetwork();

test('an unreadable posts file stops publishing until it is fixed, and is never saved over', async () => {
  const fake = new FakeUploadPost();
  const captions = { caption: 'a short #ai', youtubeTitle: 'A short???', youtubeDescription: 'd' };
  await assert.rejects(listPosts(fake.fetch), /cannot be read/);
  await assert.rejects(approve({ sessionId: 'sess-a', editId: 'e1', captions, now: true }, fake.fetch), /cannot be read/);
  await assert.rejects(skip({ sessionId: 'sess-a', editId: 'e1', why: 'meh' }), /cannot be read/);
  assert.equal(fs.readFileSync(postsFile, 'utf8'), broken);
  assert.equal(fake.sent.length, 0);
  assert.deepEqual(fs.existsSync(path.join(projects, '_publishing', 'outbox')) ? fs.readdirSync(path.join(projects, '_publishing', 'outbox')) : [], []);

  // Fixed by hand: publishing opens again, without a restart.
  fs.writeFileSync(postsFile, '{}');
  assert.deepEqual((await listPosts(fake.fetch)).posts, []);
  const post = await approve({ sessionId: 'sess-a', editId: 'e1', captions, now: true }, fake.fetch);
  assert.equal(post.status, 'posting');
  assert.equal(fake.uploads.length, 2);
});
