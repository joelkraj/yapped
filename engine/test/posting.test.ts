import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { check, nextSlot, upload, type Post } from '../src/posting.js';

const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi);

test('the next slot is the first free time of day, at least ten minutes away', () => {
  const times = ['12:00', '17:00', '20:00'];
  // 16:55: 17:00 is too close, so 20:00.
  assert.deepEqual(nextSlot(times, [], at(2026, 11, 16, 16, 55)), at(2026, 11, 16, 20, 0));
  // 20:00 taken: tomorrow noon.
  assert.deepEqual(nextSlot(times, [at(2026, 11, 16, 20, 0).toISOString()], at(2026, 11, 16, 16, 55)), at(2026, 11, 17, 12, 0));
  // Order in the setting does not matter.
  assert.deepEqual(nextSlot(['20:00', '9:30'], [], at(2026, 11, 16, 8, 0)), at(2026, 11, 16, 9, 30));
  assert.equal(nextSlot([], [], new Date()), null);
});

const settings = { apiKey: 'k', profile: 'yapped', platforms: ['tiktok', 'youtube'] as const, times: [], tiktokPrivacy: 'SELF_ONLY' };
const video = () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-post-')), 'speaker.mp4');
  fs.writeFileSync(file, 'not really a video');
  return file;
};

const ids = { idempotencyKey: 'yapped-pi-abc-1', clientRequestId: '6f1c2d4e-0000-4000-8000-000000000001', externalId: 's1/e1#pi-abc' };

test('a scheduled upload goes to one platform under the ids written down before it, and comes back scheduled', async () => {
  let sent: { url: string; headers: Record<string, string>; form: FormData } | null = null;
  const fake = (async (url: string, init: RequestInit) => {
    sent = { url, headers: init.headers as Record<string, string>, form: init.body as FormData };
    return new Response(JSON.stringify({ success: true, job_id: 'job-1', request_id: 'theirs-1', scheduled_date: 'x' }), { status: 202 });
  }) as typeof fetch;
  const when = at(2026, 11, 16, 20, 0).toISOString();
  const out = await upload(
    { platforms: ['tiktok'], at: when, captions: { caption: 'he says thanos can fly #ai', youtubeTitle: 'Thanos can fly?', youtubeDescription: 'd #shorts' } },
    video(),
    { ...settings, platforms: [...settings.platforms] },
    ids,
    fake,
  );
  assert.equal(out.status, 'scheduled');
  assert.equal(out.jobId, 'job-1');
  // Upload-Post's own request id is kept apart from ours.
  assert.equal(out.providerRequestId, 'theirs-1');
  const s = sent!;
  assert.equal(s.url, 'https://api.upload-post.com/api/upload');
  assert.equal(s.headers.Authorization, 'Apikey k');
  // The ids were chosen before the request: the request carries them, it does not make them.
  assert.equal(s.headers['Idempotency-Key'], ids.idempotencyKey);
  assert.equal(s.form.get('request_id'), ids.clientRequestId);
  assert.equal(s.form.get('external_id'), ids.externalId);
  assert.equal(s.form.get('user'), 'yapped');
  assert.deepEqual(s.form.getAll('platform[]'), ['tiktok']);
  assert.equal(s.form.get('title'), 'he says thanos can fly #ai');
  assert.equal(s.form.get('youtube_title'), 'Thanos can fly?');
  assert.equal(s.form.get('privacy_level'), 'SELF_ONLY');
  assert.equal(s.form.get('scheduled_date'), when);
  assert.equal(s.form.get('async_upload'), null);
  assert.ok(s.form.get('video') instanceof Blob);
});

test('an upload names exactly one destination', async () => {
  const fake = (async () => assert.fail('nothing is sent')) as unknown as typeof fetch;
  const captions = { caption: 'c', youtubeTitle: 't', youtubeDescription: '' };
  await assert.rejects(upload({ platforms: ['tiktok', 'youtube'], captions }, video(), { ...settings, platforms: ['tiktok', 'youtube'] }, ids, fake), /One destination per request/);
  await assert.rejects(upload({ platforms: [], captions }, video(), { ...settings, platforms: [] }, ids, fake), /One destination per request/);
});

test('a refused upload is held as refused, with the reason', async () => {
  const fake = (async () => new Response(JSON.stringify({ success: false, message: 'TikTok needs a paid plan' }), { status: 403 })) as unknown as typeof fetch;
  const out = await upload({ platforms: ['tiktok'], captions: { caption: 'c', youtubeTitle: 't', youtubeDescription: '' } }, video(), { ...settings, platforms: ['tiktok'] }, ids, fake);
  assert.equal(out.status, 'refused');
  assert.equal(out.error, 'TikTok needs a paid plan');
  assert.equal(out.httpStatus, 403);
});

test('checking a finished job records each platform and its link', async () => {
  const fake = (async (url: string) => {
    assert.match(url, /status\?job_id=job-1$/);
    return new Response(
      JSON.stringify({
        status: 'completed',
        results: [
          { platform: 'tiktok', success: true, post_url: 'https://www.tiktok.com/@yapped/video/1' },
          { platform: 'youtube', success: false, message: 'quota' },
        ],
      }),
    );
  }) as unknown as typeof fetch;
  const post = { key: 'a/b', jobId: 'job-1', status: 'scheduled', platforms: ['tiktok', 'youtube'] } as Post;
  const out = await check(post, { ...settings, platforms: ['tiktok', 'youtube'] }, fake);
  assert.equal(out.status, 'failed');
  assert.deepEqual(out.results, { tiktok: { ok: true, url: 'https://www.tiktok.com/@yapped/video/1' }, youtube: { ok: false, error: 'quota' } });
});
