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

test('opening the schedule asks Upload-Post nothing: no best-times request, nothing kept yet', async () => {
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
