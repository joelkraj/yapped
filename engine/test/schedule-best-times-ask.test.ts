import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { forbidNetwork } from './fake-upload-post.js';

/**
 * Today and the schedule asked Upload-Post for the audience's busy hours as the page opened, before any
 * tap (walkthrough of 2026-12-05). Joel's rule is to ask before anything leaves the machine: reading the
 * schedule now asks nothing, and only the "Ask Upload-Post" press does, with the last answer kept and dated.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-besttimes-'));
const saved = { ...process.env };
process.env.YAPPED_PROJECTS = path.join(root, 'projects');
process.env.YAPPED_CHANNELS = path.join(root, 'channels');
fs.mkdirSync(process.env.YAPPED_PROJECTS, { recursive: true });
fs.mkdirSync(process.env.YAPPED_CHANNELS, { recursive: true });
// A stand-in key and profile, so the only thing standing between the page and Upload-Post is the press.
process.env.UPLOAD_POST_API_KEY = 'stand-in-not-a-key';
process.env.UPLOAD_POST_PROFILE = 'up-main';
process.env.YAPPED_POST_PLATFORMS = 'tiktok';
forbidNetwork();
after(() => {
  process.env = saved;
  fs.rmSync(root, { recursive: true, force: true });
});

const asked: string[] = [];
const spy = (async (input: unknown) => {
  asked.push(String(input));
  const url = String(input);
  if (url.includes('/uploadposts/best-times')) return new Response(JSON.stringify({ source: 'audience_activity', by_hour: Array.from({ length: 24 }, (_, hour) => ({ hour, followers_online: hour === 9 ? 100 : 10 })) }), { status: 200 });
  return new Response('{}', { status: 200 });
}) as typeof fetch;

test('opening the schedule with an empty outbox asks Upload-Post nothing: no best-times request, nothing kept yet', async () => {
  const { schedule } = await import('../src/schedule.js');
  const got = await schedule(spy);
  assert.deepEqual(asked, [], 'no provider request on page load');
  const main = got.channels.find((c) => c.id === 'main')!;
  assert.equal(main.bestTimesAt, null);
  assert.deepEqual(main.basedOn, []);
});

test('the press asks, keeps the answer with its time, and later page loads show that answer without asking again', async () => {
  const { schedule } = await import('../src/schedule.js');
  const pressed = await schedule(spy, { askBestTimes: true });
  assert.equal(asked.filter((u) => u.includes('/uploadposts/best-times')).length, 1);
  const main = pressed.channels.find((c) => c.id === 'main')!;
  assert.deepEqual(main.basedOn, ['tiktok']);
  assert.ok(main.bestTimesAt && Date.now() - Date.parse(main.bestTimesAt) < 60_000);

  asked.length = 0;
  const reopened = await schedule(spy);
  assert.deepEqual(asked, [], 'a page load after the press still asks nothing');
  const again = reopened.channels.find((c) => c.id === 'main')!;
  assert.equal(again.bestTimesAt, main.bestTimesAt);
  assert.deepEqual(again.basedOn, ['tiktok']);
});

test('with approved work in the outbox, opening the schedule looks after that work only: still no best-times request', async () => {
  // Opening Today or the schedule still runs the outbox (posting.ts listPosts): it hands over what Joel
  // approved and reads the numbers of what is out. Those are not this fix's to stop (see the report); the
  // busy hours, which nobody asked for, are never among them.
  const { publishing } = await import('../src/publish/service.js');
  const { recordAsset } = await import('../src/publish/assets.js');
  const { schedule } = await import('../src/schedule.js');
  const pub = await publishing();
  const file = path.join(process.env.YAPPED_PROJECTS!, 's1', 'edits', 'e1', 'speaker.mp4');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'a short');
  const asset = await recordAsset(pub.store, { file, projectsDir: process.env.YAPPED_PROJECTS!, sessionId: 's1', editId: 'e1', layout: 'speaker', kind: 'moment' });
  const d = (await pub.profiles.destination('main.tiktok'))!;
  assert.ok(d, 'the stand-in profile has its TikTok account');
  const at = new Date().toISOString();
  await pub.outbox.create(
    {
      v: 1, id: 'pi-main-tiktok-s1e1', key: 's1/e1', title: 's1/e1', profileId: 'main', platform: 'tiktok', destinationId: d.id,
      asset: { id: asset.id, sha256: asset.sha256, bytes: asset.bytes, path: 's1/edits/e1/speaker.mp4', kind: 'moment' },
      metadata: { title: 'A title', caption: 'A caption', description: '' }, metadataRevision: 'md-1', visibility: 'public', timezone: 'America/New_York',
      approval: { by: 'creator', at, assetSha256: asset.sha256, metadataRevision: 'md-1' }, repeat: 0, origin: 'new', createdAt: at,
    },
    { state: 'ready', binding: { profileId: 'main', platform: 'tiktok', destinationId: d.id, uploadPostProfile: d.uploadPostProfile!, origin: 'request', boundAt: at }, why: 'Approved in a test.' },
  );
  asked.length = 0;
  await schedule(spy);
  assert.ok(asked.length > 0, 'the approved post is looked after, so this case is really exercised');
  assert.deepEqual(asked.filter((u) => u.includes('best-times')), [], 'no best-times request on page load');
});

test('the Today sheet reads the schedule on opening and asks Upload-Post only from the button', async () => {
  const sheet = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'studio', 'src', 'Today.tsx'), 'utf8');
  assert.match(sheet, /engineFetch\('\/api\/schedule'\)/);
  const press = sheet.indexOf("engineFetch('/api/schedule/best-times'");
  assert.ok(press > sheet.indexOf('const askBestTimes'), 'the best-times request is inside the press handler only');
  assert.equal(sheet.split('/api/schedule/best-times').length, 2, 'asked from one place');
  const { bestTimesAge } = await import('../../studio/src/today/view.js');
  const now = Date.parse('2026-12-06T12:00:00Z');
  assert.equal(bestTimesAge(null, now), 'Never asked.');
  assert.equal(bestTimesAge('2026-12-06T11:20:00Z', now), 'Asked 40 minutes ago.');
  assert.equal(bestTimesAge('2026-12-03T12:00:00Z', now), 'Asked 3 days ago.');
});
