import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, measure, metricsDue, type Post } from '../src/posting.js';
import { pickerScore, resultsOf } from '../src/today.js';

const settings = { apiKey: 'k', profile: 'yapped', platforms: ['tiktok', 'youtube'] as ('tiktok' | 'youtube')[], times: [] };
const now = Date.parse('2026-11-16T12:00:00Z');
const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();

test("a post's numbers are looked at often while it is new, then daily, then never", () => {
  assert.equal(metricsDue({ status: 'scheduled', updatedAt: ago(1) }, now), false);
  assert.equal(metricsDue({ status: 'posted', updatedAt: ago(1) }, now), true);
  assert.equal(metricsDue({ status: 'posted', postedAt: ago(10), updatedAt: ago(10), metricsAt: ago(2) }, now), false);
  assert.equal(metricsDue({ status: 'posted', postedAt: ago(10), updatedAt: ago(10), metricsAt: ago(4) }, now), true);
  // A week old: once a day.
  assert.equal(metricsDue({ status: 'posted', postedAt: ago(24 * 7), updatedAt: ago(1), metricsAt: ago(4) }, now), false);
  assert.equal(metricsDue({ status: 'posted', postedAt: ago(24 * 40), updatedAt: ago(1) }, now), false);
});

test('measuring a post finds its links in the history and its numbers per platform', async () => {
  const asked: string[] = [];
  const fake = (async (url: string) => {
    asked.push(url);
    if (url.includes('/history'))
      return new Response(JSON.stringify({ history: [{ platform: 'tiktok', success: true, post_url: 'https://www.tiktok.com/@y/video/1', request_id: 'r-9' }, { platform: 'youtube', success: false, error_message: 'quota' }] }));
    return new Response(JSON.stringify({ platforms: { tiktok: { post_metrics: { views: 1200, likes: 90, retention: [] } }, youtube: { post_metrics_error: 'none' } } }));
  }) as unknown as typeof fetch;
  const post = { key: 's1/e1', status: 'posted', platforms: ['tiktok', 'youtube'], updatedAt: ago(5) } as Post;
  const out = await measure(post, settings, fake);
  assert.match(asked[0]!, /history\?external_id=s1%2Fe1/);
  assert.match(asked[1]!, /post-analytics\/r-9$/);
  assert.equal(out.requestId, 'r-9');
  assert.deepEqual(out.results, { tiktok: { ok: true, url: 'https://www.tiktok.com/@y/video/1' }, youtube: { ok: false, error: 'quota' } });
  assert.deepEqual(out.metrics, { tiktok: { views: 1200, likes: 90 } });
});

test("the week's results add up views per platform and name the best post", () => {
  const posts = [
    { title: 'A', status: 'posted', postedAt: ago(20), updatedAt: ago(20), metrics: { tiktok: { views: 500 }, youtube: { views: 250 } } },
    { title: 'B', status: 'posted', postedAt: ago(30), updatedAt: ago(30), metrics: { tiktok: { views: 2000 } } },
    { title: 'Old', status: 'posted', postedAt: ago(24 * 9), updatedAt: ago(24 * 9), metrics: { tiktok: { views: 99999 } } },
    { title: 'Waiting', status: 'scheduled', updatedAt: ago(1) },
  ] as Post[];
  // Added up per platform, never across them; the best is one post's showing on one platform.
  assert.deepEqual(resultsOf(posts, now), { posts: 2, views: { tiktok: 2500, youtube: 250 }, unmeasured: 0, best: { title: 'B', platform: 'tiktok', views: 2000 } });
});

test('the picker is scored on first picks and the rest, and duplicates do not count', () => {
  const posts = [
    { key: 's/a', status: 'posted' },
    { key: 's/b', status: 'skipped' },
    { key: 's/c', status: 'skipped', duplicate: true },
    { key: 't/a', status: 'skipped' },
    { key: 't/b', status: 'scheduled' },
    { key: 'old/by-hand', status: 'posted' },
  ] as Post[];
  const ranks = new Map([['s/a', 1], ['s/b', 2], ['s/c', 3], ['t/a', 1], ['t/b', 2]]);
  assert.deepEqual(pickerScore(posts, (key) => ranks.get(key)), { firstPicks: { posted: 1, decided: 2 }, otherPicks: { posted: 1, decided: 2 } });
});

test('replies shaped like the real ones: a platform still working is left alone, and a private YouTube upload gets a link from its id', async () => {
  const reply = (body: unknown) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
  const post = { key: 's/e', jobId: 'j', status: 'posting', platforms: ['tiktok', 'youtube'] } as Post;
  const during = await check(
    post,
    settings,
    reply({ request_id: 'theirs', status: 'processing', results: [{ platform: 'tiktok', status: 'processing', success: false }, { platform: 'youtube', status: 'completed', success: true, post_id: 'U0ZHUxJdesw', url: 'Post uploaded as Private. No public URL available.' }] }),
  );
  assert.equal(during.status, undefined);
  assert.equal(during.requestId, 'theirs');
  assert.deepEqual(during.results, { youtube: { ok: true, url: 'https://www.youtube.com/shorts/U0ZHUxJdesw' } });
  // The finished reply names the id differently and gives TikTok no link; the YouTube link found earlier is kept.
  const after = await check(
    { ...post, results: during.results },
    settings,
    reply({ status: 'completed', results: [{ platform: 'youtube', success: true, platform_post_id: null, post_url: 'Post uploaded as Private. No public URL available.' }, { platform: 'tiktok', success: true, post_url: null }] }),
  );
  assert.equal(after.status, 'posted');
  assert.deepEqual(after.results, { youtube: { ok: true, url: 'https://www.youtube.com/shorts/U0ZHUxJdesw' }, tiktok: { ok: true } });
});
