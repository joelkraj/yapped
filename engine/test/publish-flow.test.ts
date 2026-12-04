import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { OutboxItem } from '@yapped/shared';
import { FakeUploadPost, forbidNetwork } from './fake-upload-post.js';

/**
 * Publishing as the studio drives it: approve, list, cancel and skip, through posting.ts, for five shows
 * at once, with the old posts file carried over. The projects, channels and taste files all live in a
 * temporary folder, and Upload-Post is a stand-in: nothing leaves the machine.
 *
 * The tests run in order and share one set of records, the way one engine would.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-flow-'));
const projects = path.join(root, 'projects');
const channelsDir = path.join(root, 'channels');
const editing = path.join(root, 'editing');
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = channelsDir;
process.env.YAPPED_EDITING = editing;

const DAY = 86_400_000;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const times = ['12:00', '17:00', '20:00'];

// ---------- The shows ----------

fs.mkdirSync(channelsDir, { recursive: true });
const channel = (id: string, body: object) => fs.writeFileSync(path.join(channelsDir, `${id}.json`), JSON.stringify(body, null, 2));
channel('main', { name: 'Main', autopost: { on: true, perDay: 3 }, posting: { profile: 'up-main', platforms: ['tiktok', 'youtube'], times, tiktokPrivacy: '' } });
channel('cooking', { name: 'Cooking', posting: { profile: 'up-cooking', platforms: ['tiktok', 'youtube'], times, tiktokPrivacy: '' } });
channel('fitness', { name: 'Fitness', posting: { profile: 'up-fitness', platforms: ['instagram', 'tiktok'], times, tiktokPrivacy: '' } });
channel('gaming', { name: 'Gaming', posting: { profile: 'up-gaming', platforms: ['youtube'], times, tiktokPrivacy: '' } });
channel('travel', { name: 'Travel', posting: { profile: 'up-travel', platforms: ['tiktok', 'facebook'], times, tiktokPrivacy: '' } });
// A show with no Upload-Post profile of its own.
channel('orphan', { name: 'Orphan', posting: { platforms: ['tiktok'], times, tiktokPrivacy: '' } });

// ---------- Sessions and their rendered Shorts ----------

const renders = new Map<string, string>();
function session(id: string, show: string | null, edits = ['e1', 'e2', 'e3', 'e4', 'e5']) {
  const dir = path.join(projects, id);
  fs.mkdirSync(dir, { recursive: true });
  // No session file: recorded before sessions said which show they were for.
  if (show) fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ channel: show }));
  for (const edit of edits) {
    fs.mkdirSync(path.join(dir, 'edits', edit), { recursive: true });
    fs.writeFileSync(path.join(dir, 'edits', `${edit}.json`), JSON.stringify({ id: edit, title: `${id} ${edit}`, cuts: [], captions: [{ text: 'is pickleball a sport', speaker: 'creator' }, { text: 'no', speaker: 'cohost' }] }));
    const bytes = `video of ${id}/${edit}`;
    fs.writeFileSync(path.join(dir, 'edits', edit, 'speaker.mp4'), bytes);
    renders.set(`${id}/${edit}`, sha(bytes));
  }
}
const SHOWS = [
  ['sess-main-legacy', 'main'],
  ['sess-cooking', 'cooking'],
  ['sess-fitness', 'fitness'],
  ['sess-gaming', 'gaming'],
  ['sess-travel', 'travel'],
] as const;
for (const [id, show] of SHOWS) session(id, show === 'main' ? null : show);
session('sess-orphan', 'orphan');
session('sess-ghost', 'ghost');

// ---------- The old posts file, shaped like the one on record ----------

const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const legacyAt = iso(now + 2 * DAY);
const legacy = {
  // The one real record: a private test, posted, TikTok with no link, YouTube's counted zeros.
  'sess-old-1/thanos-pictures': {
    key: 'sess-old-1/thanos-pictures', channel: 'main', sessionId: 'sess-old-1', editId: 'thanos-pictures', title: 'Gremlin says Thanos can fly', status: 'posted', platforms: ['tiktok', 'youtube'], test: true,
    captions: { caption: 'he says thanos can fly #ai', youtubeTitle: 'Can Thanos actually fly???', youtubeDescription: 'd #shorts' },
    updatedAt: '2026-11-18T00:13:35.593Z', jobId: 'legacy-job-a', requestId: 'legacy-req-a', checkedAt: '2026-11-18T00:13:35.592Z',
    results: { youtube: { ok: true, url: 'https://www.youtube.com/shorts/U0ZHUxJdesw' }, tiktok: { ok: true } },
    postedAt: '2026-11-18T00:13:35.592Z', metrics: { youtube: { views: 0, likes: 0, comments: 0 } }, metricsAt: '2026-11-25T02:53:46.664Z',
  },
  'sess-old-2/e1': {
    key: 'sess-old-2/e1', channel: 'main', sessionId: 'sess-old-2', editId: 'e1', title: 'Does Lord Farquaad solo???', status: 'posted', platforms: ['tiktok', 'youtube'],
    captions: { caption: 'does he solo #ai', youtubeTitle: 'Does Lord Farquaad solo???', youtubeDescription: 'd' },
    updatedAt: iso(now - 2 * DAY), jobId: 'legacy-job-b', requestId: 'legacy-req-b', results: { tiktok: { ok: true, url: 'https://www.tiktok.com/@yapped/video/2' }, youtube: { ok: true } },
    postedAt: iso(now - 2 * DAY), metrics: { tiktok: { views: 1200, likes: 90 } }, metricsAt: iso(now - DAY),
  },
  // Still "posting" when the old code last looked: no result for TikTok was ever written down.
  'sess-old-3/e1': { key: 'sess-old-3/e1', channel: 'main', sessionId: 'sess-old-3', editId: 'e1', title: 'Old three', status: 'posting', platforms: ['tiktok'], jobId: 'legacy-job-c', updatedAt: iso(now - 3 * DAY) },
  'sess-old-4/e1': { key: 'sess-old-4/e1', channel: 'main', sessionId: 'sess-old-4', editId: 'e1', title: 'Old four', status: 'scheduled', platforms: ['youtube'], at: legacyAt, jobId: 'legacy-job-d', updatedAt: iso(now - DAY) },
  // Failed, with a result for YouTube only, and its ids lost.
  'sess-old-5/e1': { key: 'sess-old-5/e1', channel: 'main', sessionId: 'sess-old-5', editId: 'e1', title: 'Old five', status: 'failed', platforms: ['tiktok', 'youtube'], results: { youtube: { ok: false, error: 'quota' } }, error: 'quota', updatedAt: iso(now - 4 * DAY) },
  'sess-old-6/e1': { key: 'sess-old-6/e1', channel: 'main', sessionId: 'sess-old-6', editId: 'e1', title: 'Old six', status: 'skipped', platforms: [], updatedAt: iso(now - 5 * DAY) },
};
const postsFile = path.join(projects, '_posting', 'posts.json');
fs.mkdirSync(path.dirname(postsFile), { recursive: true });
const legacyText = JSON.stringify(legacy, null, 2);
fs.writeFileSync(postsFile, legacyText);

const { approve, cancelScheduled, listPosts, skip, upload, viewsByPlatform } = await import('../src/posting.js');
const { openPublishing, publishing } = await import('../src/publish/service.js');
const { reconcileOne } = await import('../src/publish/dispatch.js');
const { migrateLegacyPosts } = await import('../src/publish/legacy.js');
const { readSnapshots } = await import('../src/publish/metrics.js');
const { localLabel, wallClock } = await import('../src/publish/slots.js');
const { resultsOf } = await import('../src/today.js');
const { autopost } = await import('../src/autopilot.js');
const { repoRoot } = await import('../src/config.js');
type Production = Parameters<typeof autopost>[1];

process.env.UPLOAD_POST_API_KEY = 'test-key';
process.env.YAPPED_TIMEZONE = 'America/New_York';
forbidNetwork();

// Upload-Post's side of the old records.
const fake = new FakeUploadPost();
fake.jobs.push(
  { jobId: 'legacy-job-c', requestId: 'legacy-req-c', externalId: 'sess-old-3/e1', user: 'up-main', platform: 'tiktok', title: 'Old three', videoSha: '', state: 'published', url: 'https://www.tiktok.com/@yapped/video/3' },
  { jobId: 'legacy-job-d', requestId: 'legacy-req-d', externalId: 'sess-old-4/e1', user: 'up-main', platform: 'youtube', title: 'Old four', videoSha: '', scheduledAt: legacyAt, state: 'scheduled' },
);

const captionsFor = (key: string) => ({ caption: `${key} caption #ai`, youtubeTitle: `${key}???`, youtubeDescription: `${key} #shorts` });
const itemsFor = async (key: string) => (await (await publishing()).outbox.list()).items.filter((i) => i.plan.key === key);
async function depsNow() {
  const pub = await publishing();
  return { pub, deps: { doFetch: fake.fetch, apiKey: 'test-key', profiles: pub.profiles, upload, fileOf: (rel: string) => path.join(projects, ...rel.split('/')) } };
}

test('the old posts file is carried over without sending anything, keeping its receipts, its key and its numbers', async () => {
  const pub = await publishing();
  const { items } = await pub.outbox.list();
  assert.ok(items.length > 0);
  assert.ok(items.every((i) => i.plan.origin === 'legacy' && i.state !== 'ready' && i.binding?.origin === 'legacy-unknown'));
  const by = (key: string, platform: string) => items.find((i) => i.plan.key === key && i.plan.platform === platform)!;
  const state = (key: string, platform: string) => by(key, platform).state;
  assert.equal(state('sess-old-1/thanos-pictures', 'tiktok'), 'published');
  assert.equal(by('sess-old-1/thanos-pictures', 'youtube').published!.url, 'https://www.youtube.com/shorts/U0ZHUxJdesw');
  assert.equal(state('sess-old-3/e1', 'tiktok'), 'outcome-unknown');
  assert.equal(state('sess-old-4/e1', 'youtube'), 'remotely-scheduled');
  assert.equal(state('sess-old-5/e1', 'tiktok'), 'outcome-unknown');
  assert.equal(state('sess-old-5/e1', 'youtube'), 'failed');
  assert.equal(items.filter((i) => i.plan.key === 'sess-old-6/e1').length, 0);

  // Its ids, as they were: the key rebuilt exactly as it was made, the request id's origin never recorded.
  const old1 = by('sess-old-1/thanos-pictures', 'youtube');
  assert.equal(old1.submission!.idempotencyKey, 'yapped-sess-old-1/thanos-pictures-now');
  assert.equal(by('sess-old-4/e1', 'youtube').submission!.idempotencyKey, `yapped-sess-old-4/e1-${legacyAt}`);
  assert.equal(old1.submission!.clientRequestId, null);
  assert.deepEqual(old1.provider, { jobId: 'legacy-job-a', requestId: 'legacy-req-a', requestIdOrigin: 'unknown' });

  // Its numbers: YouTube's zeros are kept, as stale (the old file never said when they were read, and a
  // private test's views are its owner's own); TikTok's were never there, and are not zeros.
  const yt = await readSnapshots(pub.store, old1.plan.id);
  assert.deepEqual(yt.filter((s) => s.metric === 'views').map((s) => [s.value, s.state]), [[0, 'stale']]);
  const tt = await readSnapshots(pub.store, by('sess-old-1/thanos-pictures', 'tiktok').plan.id);
  assert.ok(tt.length > 0 && tt.every((s) => s.value === null && s.state === 'not-reported'));

  // A copy beside the records, the file itself untouched, a marker so it is done once, and no request made.
  const digest = sha(legacyText).slice(0, 16);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(projects, '_publishing', 'legacy', `posts-${digest}.json`), 'utf8')), legacy);
  assert.equal(fs.readFileSync(postsFile, 'utf8'), legacyText);
  assert.ok((await pub.outbox.control()).migrations[`legacy-posts-${digest}`]);
  assert.deepEqual(await migrateLegacyPosts(pub.outbox, postsFile, { timezone: 'UTC' }), { migrated: 0, kept: 0, skipped: 0 });
  assert.equal(fake.sent.length, 0);

  // Each show became a profile of its own; its accounts are named, never "connected". The show with no
  // Upload-Post profile is a profile too, visibly unconfigured, so its sessions are held rather than lost.
  const profiles = await pub.profiles.list();
  assert.deepEqual(profiles.map((p) => p.id).sort(), ['cooking', 'fitness', 'gaming', 'main', 'orphan', 'travel']);
  assert.ok(profiles.every((p) => p.migratedFrom && p.timezone === 'America/New_York' && p.policy.autopilot.on === (p.id === 'main')));
  const destinations = await pub.profiles.destinations();
  assert.equal(destinations.length, 10);
  assert.ok(destinations.every((d) => (d.profileId === 'orphan' ? d.health.state === 'unconfigured' && !d.uploadPostProfile : d.health.state === 'unverified') && !d.accountId));
});

const realPosts = path.join(repoRoot.includes(`${path.sep}.claude${path.sep}worktrees${path.sep}`) ? path.resolve(repoRoot, '..', '..', '..') : repoRoot, 'projects', '_posting', 'posts.json');
test('the posts file on record carries over the same way (a read-only copy)', { skip: !fs.existsSync(realPosts) && 'no posts file on this computer' }, async () => {
  const copy = path.join(root, 'real-copy', 'posts.json');
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(realPosts, copy);
  const pub = openPublishing(path.join(root, 'real-copy', '_publishing'));
  const result = await migrateLegacyPosts(pub.outbox, copy, { timezone: 'America/New_York' });
  const posts = JSON.parse(fs.readFileSync(copy, 'utf8')) as Record<string, { status: string; platforms?: string[] }>;
  const expected = Object.values(posts).filter((p) => p.status !== 'skipped').reduce((n, p) => n + (p.platforms?.length ?? 0), 0);
  assert.equal(result.migrated, expected);
  const { items } = await pub.outbox.list();
  assert.ok(items.every((i) => i.state !== 'ready' && i.state !== 'submitting' && i.plan.origin === 'legacy'));
  for (const item of items.filter((i) => i.state === 'published')) {
    // Nothing carried over is "measured": a number it kept is stale, one it never kept is not a zero.
    for (const s of await readSnapshots(pub.store, item.plan.id)) assert.ok(s.state === 'stale' ? typeof s.value === 'number' : s.state !== 'measured' && s.value === null);
  }
});

test('five shows approved at once each go to their own account, with their own file and words', async () => {
  const before = fake.uploads.length;
  const posts = await Promise.all(SHOWS.map(([id]) => approve({ sessionId: id, editId: 'e1', captions: captionsFor(`${id}/e1`), now: true }, fake.fetch)));
  const sent = fake.uploads.slice(before);
  assert.equal(sent.length, 2 + 2 + 2 + 1 + 2);
  for (const [i, [id, show]] of SHOWS.entries()) {
    const key = `${id}/e1`;
    const mine = sent.filter((s) => s.fields.title![0] === captionsFor(key).caption);
    const expected = (await (await publishing()).profiles.destinations(show)).map((d) => d.platform).sort();
    assert.deepEqual(mine.map((s) => s.fields['platform[]']![0]).sort(), expected, key);
    for (const s of mine) {
      assert.equal(s.fields['platform[]']!.length, 1);
      assert.equal(s.fields.user![0], `up-${show}`, key);
      assert.equal(s.videoSha, renders.get(key), key);
      assert.equal(s.fields.youtube_title![0], `${key}???`);
    }
    assert.equal(posts[i]!.profile, show);
    for (const item of await itemsFor(key)) {
      assert.equal(item.plan.profileId, show);
      assert.equal(item.binding!.uploadPostProfile, `up-${show}`);
      assert.equal(item.plan.asset.sha256, renders.get(key));
    }
  }
  assert.equal(new Set(sent.map((s) => s.headers['Idempotency-Key'])).size, sent.length);
  assert.equal(new Set(sent.map((s) => s.fields.request_id![0])).size, sent.length);

  // A second round, scheduled, in the other order, with one profile on Tokyo's clock.
  const pub = await publishing();
  await pub.profiles.save({ id: 'travel', name: 'Travel', timezone: 'Asia/Tokyo' });
  for (const [id] of [...SHOWS].reverse()) await approve({ sessionId: id, editId: 'e2', captions: captionsFor(`${id}/e2`) }, fake.fetch);
  await approve({ sessionId: 'sess-main-legacy', editId: 'e3', captions: captionsFor('sess-main-legacy/e3') }, fake.fetch);
  for (const [id, show] of SHOWS) {
    const items = await itemsFor(`${id}/e2`);
    const tz = show === 'travel' ? 'Asia/Tokyo' : 'America/New_York';
    for (const item of items) {
      assert.equal(item.state, 'remotely-scheduled');
      assert.equal(item.plan.timezone, tz);
      const clock = wallClock(Date.parse(item.plan.scheduledAt!), tz);
      assert.ok(times.includes(`${String(clock.h).padStart(2, '0')}:${String(clock.mi).padStart(2, '0')}`), `${id} at ${item.plan.localTime}`);
      assert.equal(item.plan.localTime, localLabel(Date.parse(item.plan.scheduledAt!), tz));
    }
    // One Short goes out at one time on all its platforms.
    assert.equal(new Set(items.map((i) => i.plan.scheduledAt)).size, 1);
  }
  const mainTimes = [...(await itemsFor('sess-main-legacy/e2')), ...(await itemsFor('sess-main-legacy/e3'))].map((i) => i.plan.scheduledAt);
  assert.equal(new Set(mainTimes).size, 2, 'two Shorts on one profile do not share a time');
});

test('a profile that does not exist, or a show without one, holds the post: nothing is sent, and nothing goes to main', async () => {
  const sent = fake.sent.length;
  const nobody = await approve({ sessionId: 'sess-cooking', editId: 'e3', captions: captionsFor('sess-cooking/e3'), profileId: 'nobody', now: true }, fake.fetch);
  assert.equal(nobody.status, 'failed');
  assert.equal(nobody.profile, 'nobody');
  assert.match(nobody.error!, /no publishing profile called "nobody"/);
  assert.ok(nobody.destinations!.every((d) => d.state === 'blocked' && d.action));

  // A show with no Upload-Post profile has a profile of its own with no account behind it: held there.
  const orphan = await approve({ sessionId: 'sess-orphan', editId: 'e1', captions: captionsFor('sess-orphan/e1'), now: true }, fake.fetch);
  assert.equal(orphan.status, 'failed');
  assert.equal(orphan.profile, 'orphan');
  assert.match(orphan.error!, /"Orphan" has no account to post to yet/);

  // A show no channel file knows: it is not taken to be main.
  await assert.rejects(approve({ sessionId: 'sess-ghost', editId: 'e1', captions: captionsFor('sess-ghost/e1'), now: true }, fake.fetch), /"ghost" has no publishing profile/);
  const ghost = await approve({ sessionId: 'sess-ghost', editId: 'e1', captions: captionsFor('sess-ghost/e1'), platforms: ['tiktok'], now: true }, fake.fetch);
  assert.equal(ghost.profile, 'ghost');
  assert.equal(ghost.status, 'failed');

  // Autopilot only listens to the session's own show's switch, never to main's.
  const production = { status: 'done', step: '', channel: 'ghost', startedAt: new Date().toISOString(), shorts: [{ id: 'e2', title: 't', rank: 1, score: 9, why: '', rendered: true }], spend: { usd: 0, calls: 0, unpriced: 0 } } as unknown as Production;
  assert.deepEqual(await autopost('sess-ghost', production), []);

  assert.equal(fake.sent.length, sent);
  for (const key of ['sess-cooking/e3', 'sess-ghost/e1']) assert.ok((await itemsFor(key)).every((i) => i.plan.profileId !== 'main' && i.state === 'blocked' && i.hold!.reason === 'unknown-profile'));
  assert.ok((await itemsFor('sess-orphan/e1')).every((i) => i.plan.profileId === 'orphan' && i.state === 'blocked' && i.hold!.reason === 'no-destination'));

  // Once the show has an account, approving again sends it there, and the held items are kept as taken back.
  channel('orphan', { name: 'Orphan', posting: { profile: 'up-orphan', platforms: ['tiktok'], times, tiktokPrivacy: '' } });
  const fixed = await approve({ sessionId: 'sess-orphan', editId: 'e1', captions: captionsFor('sess-orphan/e1'), now: true }, fake.fetch);
  assert.equal(fixed.profile, 'orphan');
  assert.equal(fake.uploads.at(-1)!.fields.user![0], 'up-orphan');
  assert.deepEqual((await itemsFor('sess-orphan/e1')).map((i) => i.state).sort(), ['cancelled', 'processing']);
});

test('after a mixed result, trying again sends only the platform that failed, under a new submission', async () => {
  const key = 'sess-cooking/e4';
  fake.uploadScript = ['accept', 'reject-400'];
  const first = await approve({ sessionId: 'sess-cooking', editId: 'e4', captions: captionsFor(key), now: true }, fake.fetch);
  assert.equal(first.status, 'posting');
  const { pub, deps } = await depsNow();
  const [tiktok, youtube] = ['tiktok', 'youtube'].map((p) => first.destinations!.find((d) => d.platform === p)!);
  assert.equal(youtube!.state, 'failed');
  assert.equal((await reconcileOne(pub.outbox, tiktok!.id, deps, { force: true }))!.state, 'published');

  const before = fake.uploads.length;
  const firstKey = (await pub.outbox.get(youtube!.id))!.submission!.idempotencyKey;
  await approve({ sessionId: 'sess-cooking', editId: 'e4', captions: captionsFor(key), now: true }, fake.fetch);
  const again = fake.uploads.slice(before);
  assert.deepEqual(again.map((s) => s.fields['platform[]']![0]), ['youtube']);
  assert.notEqual(again[0]!.headers['Idempotency-Key'], firstKey);
  assert.match(again[0]!.headers['Idempotency-Key']!, /-2$/);
  assert.equal((await reconcileOne(pub.outbox, youtube!.id, deps, { force: true }))!.state, 'published');
  await assert.rejects(approve({ sessionId: 'sess-cooking', editId: 'e4', captions: captionsFor(key), now: true }, fake.fetch), /already posted/);
  // The same Short is one record per platform: the one that failed was tried again, not copied.
  assert.equal((await itemsFor(key)).length, 2);
});

test('a reply that says nothing about the post leaves the Short posting, never posted', async () => {
  fake.uploadScript = ['empty-200', 'skipped'];
  const post = await approve({ sessionId: 'sess-cooking', editId: 'e5', captions: captionsFor('sess-cooking/e5'), now: true }, fake.fetch);
  assert.equal(post.status, 'posting');
  assert.deepEqual(post.destinations!.map((d) => [d.platform, d.state]).sort(), [
    ['tiktok', 'outcome-unknown'],
    ['youtube', 'failed'],
  ]);
  assert.equal(post.results!.youtube!.ok, false);
  assert.equal(post.results!.tiktok, undefined);
});

test('a cancel that raced the post says it went out; a cancel in time takes it back; Skip takes back only what never left', async () => {
  // Gaming's scheduled Short: its time comes at Upload-Post just as the creator cancels.
  const job = fake.jobs.find((j) => j.externalId.startsWith('sess-gaming/e2#'))!;
  job.scheduledAt = new Date(Date.now() - 60_000).toISOString();
  await assert.rejects(cancelScheduled('sess-gaming/e2', fake.fetch), /Too late: it already went out on youtube/);
  assert.deepEqual((await itemsFor('sess-gaming/e2')).map((i) => i.state), ['published']);

  await cancelScheduled('sess-fitness/e2', fake.fetch);
  assert.deepEqual((await itemsFor('sess-fitness/e2')).map((i) => i.state), ['cancelled', 'cancelled']);
  assert.ok(fake.jobs.filter((j) => j.externalId.startsWith('sess-fitness/e2#')).every((j) => j.state === 'cancelled'));

  const skipped = await skip({ sessionId: 'sess-ghost', editId: 'e1', why: 'not funny' });
  assert.equal(skipped.status, 'skipped');
  assert.deepEqual((await itemsFor('sess-ghost/e1')).map((i) => i.state), ['cancelled']);
  await assert.rejects(skip({ sessionId: 'sess-cooking', editId: 'e4' }), /already sent/);
  // The verdict went to this test's taste file, and the old records are all still in the posts file.
  assert.ok(fs.existsSync(path.join(editing, 'taste-ghost.jsonl')));
  const kept = JSON.parse(fs.readFileSync(postsFile, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(kept).sort(), [...Object.keys(legacy), 'sess-ghost/e1'].sort());
});

test("the studio's list: old records reconciled through Upload-Post's records only, and unmeasured views kept apart from zeros", async () => {
  const before = fake.uploads.length;
  const listed = await listPosts(fake.fetch);
  const post = (key: string) => listed.posts.find((p) => p.key === key);
  // Looked up, never sent: the one still "posting" turned out to be out; the one with no trace stays unknown.
  assert.equal(post('sess-old-3/e1')!.status, 'posted');
  assert.equal(post('sess-old-4/e1')!.status, 'scheduled');
  const lost = (await itemsFor('sess-old-5/e1')).find((i) => i.plan.platform === 'tiktok')!;
  assert.equal(lost.state, 'outcome-unknown');
  assert.match(lost.unknown!.detail, /never sent again/);
  assert.ok(!fake.uploads.some((u) => u.fields.external_id?.[0]?.startsWith('sess-old')));
  // The only thing that may go again is the new Short whose reply said nothing, under its own key, if its first look came due.
  assert.ok(fake.uploads.slice(before).every((u) => u.fields.external_id![0]!.startsWith('sess-cooking/e5#')));

  assert.equal(post('sess-old-6/e1')!.status, 'skipped');
  assert.equal(post('sess-fitness/e2'), undefined);
  assert.equal(post('sess-gaming/e2')!.status, 'posted');
  const real = post('sess-old-1/thanos-pictures')!;
  assert.equal(real.metrics!.youtube!.views, 0);
  assert.equal(real.metrics!.tiktok, undefined);
  assert.notEqual(real.metricStates!.tiktok!.views, 'measured');
  assert.deepEqual(viewsByPlatform(real), { youtube: 0 });

  // Views are added per platform, never across them.
  const week = resultsOf(listed.posts);
  assert.deepEqual(week.views, { tiktok: 1200 });
  assert.equal(week.best!.title, 'Does Lord Farquaad solo???');
  assert.ok(week.unmeasured >= 2);
  assert.equal(week.unmeasured, week.posts - 1);

  // Each show's posting, as the studio shows it.
  const shows = new Map(listed.channels.map((c) => [c.id, c]));
  assert.equal(shows.get('travel')!.timezone, 'Asia/Tokyo');
  assert.equal(shows.get('gaming')!.profile, 'gaming');
  assert.deepEqual(shows.get('fitness')!.platforms.sort(), ['instagram', 'tiktok']);
  assert.equal(listed.outbox.paused, false);
  assert.ok(listed.outbox.remote.some((r) => r.key === 'sess-old-4/e1'));
  assert.deepEqual(listed.outbox.corrupt, []);
  const open: OutboxItem[] = (await (await publishing()).outbox.list()).items.filter((i) => i.state === 'ready' || i.state === 'submitting');
  assert.deepEqual(open, []);
});
