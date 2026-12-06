import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { OutboxItem, PublicationPlan, PublishPlatform } from '@yapped/shared';
import type { DispatchDeps } from '../src/publish/dispatch.js';
import { FakeUploadPost, forbidNetwork } from './fake-upload-post.js';

/**
 * The outbox, the dispatcher and the reconciler against a stand-in Upload-Post, on a clock the test turns.
 * Every record lives in a temporary folder; nothing here reaches the network.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-outbox-'));
process.env.YAPPED_PROJECTS = path.join(root, 'projects');
process.env.YAPPED_CHANNELS = path.join(root, 'channels');
process.env.YAPPED_EDITING = path.join(root, 'editing');

const { check, upload, viewsByPlatform } = await import('../src/posting.js');
const { openPublishing } = await import('../src/publish/service.js');
const { cancelOne, dispatchOne, holdForAccount, keyFixed, reconcileOne, tick } = await import('../src/publish/dispatch.js');
const { cancelRemote, stopState } = await import('../src/publish/control.js');
const { recordAsset } = await import('../src/publish/assets.js');
const { defaultPolicy } = await import('../src/publish/profiles.js');
const { Outbox, TransitionRefused, move } = await import('../src/publish/outbox.js');
const { CorruptRecord, JsonStore } = await import('../src/publish/store.js');
const { localLabel, nextSlotIn, wallClock, zonedInstant } = await import('../src/publish/slots.js');
const { backoffMs, rateInfo, readUploadReply } = await import('../src/publish/provider.js');
const { latestMetrics, measureItem, readSnapshots } = await import('../src/publish/metrics.js');
const { postOf } = await import('../src/publish/projection.js');
const { resultsOf } = await import('../src/today.js');
const { slotResults } = await import('../src/schedule.js');
const { viewsByDeck } = await import('../src/plan.js');

// Whatever the .env file held, these tests use a made-up key, and a real request fails loudly.
process.env.UPLOAD_POST_API_KEY = 'test-key';
forbidNetwork();

const MIN = 60_000;
const HOUR = 60 * MIN;
let clock = Date.parse('2026-12-04T15:00:00Z');
const now = () => clock;

type World = Awaited<ReturnType<typeof world>>;
let worlds = 0;

async function world(opts: { leaseMs?: number } = {}) {
  const dir = path.join(root, `w${++worlds}`);
  const projects = path.join(dir, 'projects');
  fs.mkdirSync(projects, { recursive: true });
  const pub = openPublishing(path.join(projects, '_publishing'), { now, ...opts });
  const fake = new FakeUploadPost(now);
  const deps: DispatchDeps = { doFetch: fake.fetch, apiKey: 'test-key', profiles: pub.profiles, upload, fileOf: (rel) => path.join(projects, ...rel.split('/')), uploadTimeoutMs: 5000, readTimeoutMs: 5000 };
  return { dir, projects, pub, fake, deps };
}

function render(w: World, key: string, content = `${key} take 1`) {
  const [sessionId, editId] = key.split('/');
  const file = path.join(w.projects, sessionId!, 'edits', editId!, 'speaker.mp4');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

async function profile(w: World, id: string, platforms: PublishPlatform[], uploadPostProfile = `up-${id}`, timezone = 'America/New_York') {
  await w.pub.profiles.save({ id, name: `Profile ${id}`, timezone, policy: { ...defaultPolicy(), shortTimes: ['12:00', '17:00', '20:00'] }, channels: [id] });
  for (const platform of platforms) await w.pub.profiles.saveDestination({ profileId: id, platform, uploadPostProfile });
}

/** An approval as the posting code writes it: the file, the words, the account and a fresh submission, before anything is sent. */
async function approveFor(w: World, a: { key: string; profileId: string; platform: PublishPlatform; at?: number; content?: string }): Promise<OutboxItem> {
  const [sessionId, editId] = a.key.split('/');
  const file = path.join(w.projects, sessionId!, 'edits', editId!, 'speaker.mp4');
  if (!fs.existsSync(file) || a.content) render(w, a.key, a.content);
  const asset = await recordAsset(w.pub.store, { file, projectsDir: w.projects, sessionId: sessionId!, editId: editId!, layout: 'speaker', kind: 'moment' });
  const d = (await w.pub.profiles.destination(`${a.profileId}.${a.platform}`))!;
  const at = new Date(now()).toISOString();
  const rev = `md-${a.key.replace(/\W/g, '')}`;
  const plan: PublicationPlan = {
    v: 1,
    id: `pi-${a.profileId}-${a.platform}-${a.key.replace(/\W/g, '')}`,
    key: a.key,
    title: a.key,
    profileId: a.profileId,
    platform: a.platform,
    destinationId: d.id,
    asset: { id: asset.id, sha256: asset.sha256, bytes: asset.bytes, path: path.relative(w.projects, file).split(path.sep).join('/'), kind: 'moment' },
    metadata: { title: `${a.key}???`, caption: `${a.key} #ai`, description: 'd #shorts' },
    metadataRevision: rev,
    visibility: 'public',
    ...(a.at ? { scheduledAt: new Date(a.at).toISOString(), localTime: localLabel(a.at, 'America/New_York') } : {}),
    timezone: 'America/New_York',
    approval: { by: 'creator', at, assetSha256: asset.sha256, metadataRevision: rev },
    repeat: 0,
    origin: 'new',
    createdAt: at,
  };
  const binding = { profileId: a.profileId, platform: a.platform, destinationId: d.id, uploadPostProfile: d.uploadPostProfile!, ...(d.accountId ? { accountId: d.accountId } : {}), origin: 'request' as const, boundAt: at };
  return (await w.pub.outbox.create(plan, { state: 'ready', binding, why: 'Approved in a test.' })).item;
}

const get = async (w: World, id: string) => (await w.pub.outbox.get(id))!;

// ---------- Ids before requests ----------

test('the ids a request carries are in the record before the request is made, and a reply proves only what it says', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok']);
  const item = await approveFor(w, { key: 's1/e1', profileId: 'alpha', platform: 'tiktok' });
  let onDisk: OutboxItem | undefined;
  const watching = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/api/upload')) onDisk = JSON.parse(fs.readFileSync(path.join(w.projects, '_publishing', 'outbox', `${item.plan.id}.json`), 'utf8')) as OutboxItem;
    return w.fake.fetch(input, init);
  }) as typeof fetch;

  const after = await dispatchOne(w.pub.outbox, item.plan.id, { ...w.deps, doFetch: watching });
  assert.equal(onDisk!.state, 'submitting');
  assert.ok(onDisk!.submission!.firstSentAt);
  assert.equal(onDisk!.attempts.at(-1)!.outcome, 'pending');
  const sent = w.fake.uploads[0]!;
  assert.equal(sent.headers['Idempotency-Key'], onDisk!.submission!.idempotencyKey);
  assert.equal(sent.fields.request_id![0], onDisk!.submission!.clientRequestId);
  assert.equal(sent.fields.external_id![0], onDisk!.submission!.externalId);
  assert.deepEqual(sent.fields['platform[]'], ['tiktok']);
  assert.equal(sent.fields.user![0], 'up-alpha');
  // Accepted and being worked on is not published.
  assert.equal(after!.state, 'processing');
  assert.equal(after!.provider!.jobId, 'job-1');
  assert.equal(after!.provider!.requestId, 'prov-1');
  assert.notEqual(after!.provider!.requestId, after!.submission!.clientRequestId);

  clock += 2 * MIN;
  const done = await reconcileOne(w.pub.outbox, item.plan.id, w.deps);
  assert.equal(done!.state, 'published');
  assert.equal(done!.published!.evidence, 'status');
  assert.match(done!.published!.url!, /tiktok\.com\/@up-alpha\/video\/job-1/);
  assert.equal(w.fake.uploads.length, 1);
});

test('a 2xx with nothing in it, or a skipped platform, is never recorded as published', async () => {
  // What the provider's reply alone proves.
  assert.equal(readUploadReply(200, undefined, { success: true }, 'tiktok', false).status, 'unknown');
  assert.equal(readUploadReply(200, undefined, { success: true, results: {} }, 'tiktok', false).status, 'unknown');
  assert.equal(readUploadReply(200, undefined, { success: true, results: { youtube: { success: true, url: 'https://www.youtube.com/shorts/abcdefg' } } }, 'tiktok', false).status, 'unknown');
  const skipped = readUploadReply(200, undefined, { success: true, results: { tiktok: { success: false, status: 'skipped', message: 'not connected' } } }, 'tiktok', false);
  assert.equal(skipped.status, 'failed');
  assert.deepEqual(skipped.evidence, { kind: 'failed', error: 'not connected', skipped: true });

  const w = await world();
  await profile(w, 'alpha', ['tiktok', 'youtube']);
  const empty = await approveFor(w, { key: 's2/e1', profileId: 'alpha', platform: 'tiktok' });
  const skip = await approveFor(w, { key: 's2/e1', profileId: 'alpha', platform: 'youtube' });
  w.fake.uploadScript = ['empty-200', 'skipped'];
  const a = await dispatchOne(w.pub.outbox, empty.plan.id, w.deps);
  const b = await dispatchOne(w.pub.outbox, skip.plan.id, w.deps);
  assert.equal(a!.state, 'outcome-unknown');
  assert.equal(a!.published, undefined);
  assert.equal(a!.attempts.at(-1)!.outcome, 'empty');
  assert.equal(b!.state, 'failed');
  assert.equal(b!.published, undefined);
  assert.match(b!.failure!.error, /not connected/);
  const post = postOf([a!, b!], new Map(), now())!;
  assert.notEqual(post.status, 'posted');
  assert.equal(post.results!.youtube!.ok, false);
  assert.equal(post.results!.tiktok, undefined);
});

test('the old record-shaped check: a finished job with a platform still working, or with no results, is not posted', async () => {
  const settings = { apiKey: 'k', profile: 'yapped', platforms: ['tiktok', 'youtube'] as ('tiktok' | 'youtube')[], times: [] };
  const reply = (body: unknown) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
  const post = { key: 's/e', jobId: 'j', status: 'posting', platforms: ['tiktok', 'youtube'] } as Parameters<typeof check>[0];
  const pending = await check(post, settings, reply({ status: 'completed', results: [{ platform: 'youtube', success: true, post_url: 'https://www.youtube.com/shorts/x1' }, { platform: 'tiktok', success: false, status: 'processing' }] }));
  assert.equal(pending.status, undefined);
  const none = await check(post, settings, reply({ status: 'completed', results: [] }));
  assert.equal(none.status, undefined);
});

// ---------- Lost answers and restarts ----------

test('an answer lost after Upload-Post accepted the upload is found by our request id, and nothing is sent twice', async () => {
  for (const script of ['accept-then-lose-answer', 'server-500-after-accept'] as const) {
    const w = await world();
    await profile(w, 'alpha', ['tiktok']);
    const item = await approveFor(w, { key: 's3/e1', profileId: 'alpha', platform: 'tiktok' });
    w.fake.uploadScript = [script];
    const lost = await dispatchOne(w.pub.outbox, item.plan.id, w.deps);
    assert.equal(lost!.state, 'outcome-unknown', script);
    assert.equal(w.fake.jobs.length, 1);

    clock += MIN;
    const found = await reconcileOne(w.pub.outbox, item.plan.id, w.deps);
    assert.equal(found!.state, 'published', script);
    assert.equal(found!.provider!.jobId, 'job-1');
    assert.equal(w.fake.uploads.length, 1, script);
    assert.ok(w.fake.sent.some((s) => s.url.includes(`request_id=${item.submission!.clientRequestId}`)));
  }
});

test('a sender that stopped mid-request is reconciled after a restart, and a live sender is left alone', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok']);
  const item = await approveFor(w, { key: 's4/e1', profileId: 'alpha', platform: 'tiktok' });
  // The old engine claimed it and its request reached Upload-Post; then the engine stopped before writing the answer.
  const claimed = (await w.pub.outbox.claim(item.plan.id))!;
  const s = claimed.submission!;
  await upload({ platforms: ['tiktok'], captions: { caption: claimed.plan.metadata.caption, youtubeTitle: claimed.plan.metadata.title, youtubeDescription: '' } }, w.deps.fileOf(claimed.plan.asset.path!), { apiKey: 'test-key', profile: 'up-alpha', platforms: [], times: [] }, s, w.fake.fetch);
  assert.equal(w.fake.jobs.length, 1);

  // Still this engine's claim, with time on its lease: nobody touches it.
  assert.equal((await reconcileOne(w.pub.outbox, item.plan.id, w.deps))!.state, 'submitting');
  const asked = w.fake.sent.length;

  // The engine restarts: same pid, a different boot.
  await w.pub.outbox.touch(item.plan.id, (i) => {
    i.claim = { ...i.claim!, owner: `${process.pid}:an-earlier-boot` };
  });
  const restarted = openPublishing(path.join(w.projects, '_publishing'), { now });
  await tick(restarted.outbox, { ...w.deps, profiles: restarted.profiles });
  const after = await get(w, item.plan.id);
  assert.equal(after.state, 'published');
  assert.ok(after.history.some((h) => h.to === 'outcome-unknown' && /stopped/.test(h.why)));
  assert.equal(w.fake.uploads.length, 1);
  assert.ok(w.fake.sent.length > asked);
});

test('inside the 24-hour window a lookup that finds nothing sends again under the same key, which replays the original job', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok', 'youtube']);
  // The request never arrived.
  const never = await approveFor(w, { key: 's5/e1', profileId: 'alpha', platform: 'tiktok' });
  w.fake.uploadScript = ['unreachable'];
  assert.equal((await dispatchOne(w.pub.outbox, never.plan.id, w.deps))!.state, 'outcome-unknown');
  clock += MIN;
  const again = await reconcileOne(w.pub.outbox, never.plan.id, w.deps);
  assert.equal(again!.state, 'processing');
  const [first, second] = w.fake.uploads;
  assert.equal(second!.headers['Idempotency-Key'], first!.headers['Idempotency-Key']);
  assert.deepEqual(second!.fields.request_id, first!.fields.request_id);
  assert.equal(again!.submission!.n, 1);

  // The request arrived and the answer was lost, and the read endpoints do not show it yet: the resend replays the job.
  const hidden = await approveFor(w, { key: 's5/e2', profileId: 'alpha', platform: 'youtube' });
  w.fake.uploadScript = ['accept-then-lose-answer'];
  await dispatchOne(w.pub.outbox, hidden.plan.id, w.deps);
  const jobs = w.fake.jobs.length;
  const blind = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/uploadposts/status')) return new Response(JSON.stringify({ success: false }), { status: 404 });
    if (url.includes('/uploadposts/history')) return new Response(JSON.stringify({ history: [] }));
    if (url.includes('/uploadposts/schedule')) return new Response('[]');
    return w.fake.fetch(input, init);
  }) as typeof fetch;
  clock += MIN;
  const replayed = await reconcileOne(w.pub.outbox, hidden.plan.id, { ...w.deps, doFetch: blind });
  assert.equal(replayed!.state, 'processing');
  assert.equal(w.fake.jobs.length, jobs, 'the replay made no second job');
  assert.equal(replayed!.provider!.jobId, w.fake.jobs.at(-1)!.jobId);
});

test('past the 24-hour window an unknown outcome stays unknown, and is never sent again under new ids', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok']);
  const item = await approveFor(w, { key: 's6/e1', profileId: 'alpha', platform: 'tiktok' });
  w.fake.uploadScript = ['unreachable'];
  await dispatchOne(w.pub.outbox, item.plan.id, w.deps);
  const key = (await get(w, item.plan.id)).submission!.idempotencyKey;

  clock += 23 * HOUR + MIN;
  const stuck = await reconcileOne(w.pub.outbox, item.plan.id, w.deps, { force: true });
  assert.equal(stuck!.state, 'outcome-unknown');
  assert.match(stuck!.unknown!.detail, /24-hour window/);
  clock += 7 * HOUR;
  await tick(w.pub.outbox, w.deps);
  clock += 2 * 24 * HOUR;
  await tick(w.pub.outbox, w.deps);
  const later = await get(w, item.plan.id);
  assert.equal(later.state, 'outcome-unknown');
  assert.equal(w.fake.uploads.length, 1);
  assert.equal(later.submission!.n, 1);
  assert.equal(later.submission!.idempotencyKey, key);
  // It cannot be pushed out by hand either: a person has to look at the account.
  await assert.rejects(w.pub.outbox.retry(item.plan.id, 'try'), TransitionRefused);
});

// ---------- Per destination ----------

test('each destination is its own request and its own record: one succeeding while another fails', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok', 'youtube', 'instagram']);
  const items = await Promise.all((['tiktok', 'youtube', 'instagram'] as const).map((platform) => approveFor(w, { key: 's7/e1', profileId: 'alpha', platform })));
  w.fake.uploadScript = ['accept', 'reject-400', 'platform-fails'];
  for (const item of items) await dispatchOne(w.pub.outbox, item.plan.id, w.deps);
  assert.equal(w.fake.uploads.length, 3);
  for (const sent of w.fake.uploads) assert.equal(sent.fields['platform[]']!.length, 1);
  clock += 2 * MIN;
  await tick(w.pub.outbox, w.deps);
  const [tiktok, youtube, instagram] = await Promise.all(items.map((i) => get(w, i.plan.id)));
  assert.equal(tiktok!.state, 'published');
  assert.equal(youtube!.state, 'failed');
  assert.equal(youtube!.failure!.definite, true);
  assert.equal(instagram!.state, 'failed');
  assert.match(instagram!.failure!.error, /quota/);

  // Trying the failed one again gives it a new submission (its old key would only replay the no); the published one is not touched.
  const retried = await w.pub.outbox.retry(youtube!.plan.id, 'Try again.');
  assert.equal(retried.submission!.n, 2);
  assert.notEqual(retried.submission!.idempotencyKey, youtube!.submission!.idempotencyKey);
  await dispatchOne(w.pub.outbox, youtube!.plan.id, w.deps);
  assert.equal(w.fake.uploads.length, 4);
  assert.deepEqual(w.fake.uploads[3]!.fields['platform[]'], ['youtube']);
  assert.equal((await get(w, tiktok!.plan.id)).rev, tiktok!.rev);
  // A late answer cannot drag a published record backwards.
  assert.throws(() => move(structuredClone(tiktok!), 'failed', 'late', new Date().toISOString()), TransitionRefused);
});

// ---------- Cancels ----------

test('a cancel that races the post going out ends as published; one never confirmed stays unconfirmed until checked', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok', 'youtube', 'instagram']);
  const at = clock + 2 * HOUR;
  const raced = await approveFor(w, { key: 's8/e1', profileId: 'alpha', platform: 'tiktok', at });
  const lost = await approveFor(w, { key: 's8/e1', profileId: 'alpha', platform: 'youtube', at });
  const refused = await approveFor(w, { key: 's8/e1', profileId: 'alpha', platform: 'instagram', at });
  for (const item of [raced, lost, refused]) assert.equal((await dispatchOne(w.pub.outbox, item.plan.id, w.deps))!.state, 'remotely-scheduled');
  assert.equal(w.fake.uploads[0]!.fields.scheduled_date![0], new Date(at).toISOString());
  // The other two were moved later on Upload-Post's side, so only the first one's time comes now.
  w.fake.jobs.find((j) => j.platform === 'youtube')!.scheduledAt = new Date(at + 3 * HOUR).toISOString();
  w.fake.jobs.find((j) => j.platform === 'instagram')!.scheduledAt = new Date(at + 3 * HOUR).toISOString();

  // Its time comes while the creator is tapping cancel: Upload-Post posts it, then cannot find it to cancel.
  clock = at + MIN;
  const late = await cancelOne(w.pub.outbox, raced.plan.id, w.deps);
  assert.equal(late!.state, 'published');
  assert.ok(late!.attempts.some((a) => a.kind === 'cancel' && a.outcome === 'not-found'));

  w.fake.cancelScript = ['lose-answer', 'refuse'];
  const unconfirmed = await cancelOne(w.pub.outbox, lost.plan.id, w.deps);
  assert.equal(unconfirmed!.state, 'cancel-requested');
  assert.ok(unconfirmed!.cancelAskedAt);
  assert.ok((await w.pub.outbox.summary()).remote.some((r) => r.id === lost.plan.id && r.state === 'cancel-requested'));
  const kept = await cancelOne(w.pub.outbox, refused.plan.id, w.deps);
  assert.equal(kept!.state, 'remotely-scheduled');

  clock += 2 * MIN;
  const confirmed = await reconcileOne(w.pub.outbox, lost.plan.id, w.deps);
  assert.equal(confirmed!.state, 'cancelled');
  assert.equal(w.fake.uploads.length, 3);
});

// ---------- Stopping ----------

test('pausing stops sending, and the schedules Upload-Post already holds stay listed', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok', 'youtube']);
  const scheduled = await approveFor(w, { key: 's9/e1', profileId: 'alpha', platform: 'tiktok', at: clock + 3 * HOUR });
  await dispatchOne(w.pub.outbox, scheduled.plan.id, w.deps);
  await w.pub.outbox.setPaused(true);
  const waiting = await approveFor(w, { key: 's9/e2', profileId: 'alpha', platform: 'youtube' });
  assert.equal((await dispatchOne(w.pub.outbox, waiting.plan.id, w.deps))!.state, 'ready');
  await tick(w.pub.outbox, w.deps);
  assert.equal(w.fake.uploads.length, 1);
  const summary = await w.pub.outbox.summary();
  assert.equal(summary.paused, true);
  assert.equal(summary.local, 1);
  assert.deepEqual(
    summary.remote.map((r) => [r.id, r.state, r.jobId]),
    [[scheduled.plan.id, 'remotely-scheduled', 'job-1']],
  );
  await w.pub.outbox.setPaused(false);
  await tick(w.pub.outbox, w.deps);
  assert.equal(w.fake.uploads.length, 2);
});

test('a refused API key holds everything after one request, with something to do about it: no retry storm', async () => {
  const w = await world();
  const ids: string[] = [];
  for (const name of ['p1', 'p2', 'p3', 'p4', 'p5']) {
    await profile(w, name, ['tiktok']);
    ids.push((await approveFor(w, { key: `auth/${name}`, profileId: name, platform: 'tiktok' })).plan.id);
  }
  const unknown = await approveFor(w, { key: 'auth/unknown', profileId: 'p1', platform: 'tiktok', content: 'other' });
  w.fake.uploadScript = ['unreachable', 'auth-401'];
  await dispatchOne(w.pub.outbox, unknown.plan.id, w.deps);
  await tick(w.pub.outbox, w.deps);
  await tick(w.pub.outbox, w.deps);
  clock += 10 * MIN;
  await tick(w.pub.outbox, w.deps);
  assert.equal(w.fake.uploads.length, 2, 'one request found the key refused, and nothing else was tried');
  const states = await Promise.all(ids.map((id) => get(w, id)));
  const held = states.filter((i) => i.state === 'blocked');
  assert.equal(held.length, 1);
  assert.equal(held[0]!.hold!.reason, 'auth');
  assert.match(held[0]!.hold!.action, /UPLOAD_POST_API_KEY/);
  assert.equal(states.filter((i) => i.state === 'ready').length, 4);
  // Not even the read-only lookups go out under a refused key.
  assert.equal((await get(w, unknown.plan.id)).state, 'outcome-unknown');
  assert.ok(!w.fake.sent.some((s) => s.method === 'GET'));
  assert.ok((await w.pub.outbox.summary()).authBlocked);

  // Trying the held item again is the creator saying the key is fixed: that alone lifts the block.
  await w.pub.outbox.retry(held[0]!.plan.id, 'The key was fixed.');
  assert.equal((await w.pub.outbox.control()).authBlocked, undefined);
  await tick(w.pub.outbox, w.deps);
  // The five, and the lost one: inside its window and still unseen, it goes again under its own key.
  assert.equal(w.fake.uploads.length, 8);
  assert.equal(w.fake.uploads.filter((u) => u.headers['Idempotency-Key'] === unknown.submission!.idempotencyKey).length, 2);
});

test('a refused key met while only checking on posts is lifted by the key-fixed action, or by a different key', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok', 'youtube']);
  const lost = await approveFor(w, { key: 'auth2/e1', profileId: 'alpha', platform: 'tiktok' });
  w.fake.uploadScript = ['unreachable'];
  await dispatchOne(w.pub.outbox, lost.plan.id, w.deps);
  // Every read now gets a 401, as after the key was rotated on Upload-Post.
  const refusing = (async (input: string | URL | Request, init: RequestInit = {}) =>
    (init.method ?? 'GET') === 'GET' ? new Response(JSON.stringify({ message: 'Invalid API key' }), { status: 401 }) : w.fake.fetch(input, init)) as typeof fetch;
  clock += MIN;
  await tick(w.pub.outbox, { ...w.deps, doFetch: refusing });
  assert.ok((await w.pub.outbox.control()).authBlocked);
  const { items } = await w.pub.outbox.list();
  assert.ok(!items.some((i) => i.hold?.reason === 'auth'), 'no item holds the block, so no Try again can lift it');
  const waiting = await approveFor(w, { key: 'auth2/e2', profileId: 'alpha', platform: 'youtube' });
  await tick(w.pub.outbox, w.deps);
  assert.equal((await get(w, waiting.plan.id)).state, 'ready');
  const stop = await stopState(w.pub.outbox);
  assert.ok(stop.authBlocked);
  assert.doesNotMatch(stop.label, /^Sending/);

  await keyFixed(w.pub.outbox);
  await tick(w.pub.outbox, w.deps);
  assert.equal((await get(w, waiting.plan.id)).state, 'processing');

  // Blocked again under the old key; the engine comes back with a different key in .env.
  clock += MIN;
  w.fake.uploadScript = ['auth-401'];
  const third = await approveFor(w, { key: 'auth2/e3', profileId: 'alpha', platform: 'youtube' });
  await dispatchOne(w.pub.outbox, third.plan.id, w.deps);
  assert.ok((await w.pub.outbox.control()).authBlocked);
  await tick(w.pub.outbox, w.deps);
  assert.ok((await w.pub.outbox.control()).authBlocked, 'the same key does not lift its own block');
  await tick(w.pub.outbox, { ...w.deps, apiKey: 'a-new-key' });
  assert.equal((await w.pub.outbox.control()).authBlocked, undefined);
  const raw = fs.readFileSync(path.join(w.projects, '_publishing', 'control.json'), 'utf8');
  assert.ok(!raw.includes('test-key') && !raw.includes('a-new-key'), 'the key itself is never written down');
});

test('a lost answer is not sent again once the file was rendered again, its time has passed, or the account changed', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok', 'youtube', 'instagram']);
  w.fake.uploadScript = ['unreachable', 'unreachable', 'unreachable'];

  // Re-rendered in place after approval: the same key must never carry the new bytes.
  const rerendered = await approveFor(w, { key: 'lost/e1', profileId: 'alpha', platform: 'tiktok' });
  await dispatchOne(w.pub.outbox, rerendered.plan.id, w.deps);
  render(w, 'lost/e1', 'lost/e1 take 2');

  // Its time came and went while nobody knew what happened.
  const timed = await approveFor(w, { key: 'lost/e2', profileId: 'alpha', platform: 'youtube', at: clock + 3 * MIN });
  await dispatchOne(w.pub.outbox, timed.plan.id, w.deps);

  // A different account is now behind the destination.
  const moved = await approveFor(w, { key: 'lost/e3', profileId: 'alpha', platform: 'instagram' });
  await dispatchOne(w.pub.outbox, moved.plan.id, w.deps);
  await w.pub.profiles.saveDestination({ profileId: 'alpha', platform: 'instagram', uploadPostProfile: 'up-someone-else' });

  assert.equal(w.fake.uploads.length, 3);
  clock += 5 * MIN;
  await tick(w.pub.outbox, w.deps);
  clock += HOUR;
  await tick(w.pub.outbox, w.deps);
  assert.equal(w.fake.uploads.length, 3, 'nothing was sent again under the old keys');
  for (const [item, why] of [
    [rerendered, /rendered again/],
    [timed, /passed/],
    [moved, /different account/],
  ] as const) {
    const now = await get(w, item.plan.id);
    assert.equal(now.state, 'outcome-unknown');
    assert.match(now.unknown!.detail, why);
  }

  // The control: an untouched lost answer inside the window is replayed under its own key.
  const plain = await approveFor(w, { key: 'lost/e4', profileId: 'alpha', platform: 'tiktok' });
  w.fake.uploadScript = ['unreachable'];
  await dispatchOne(w.pub.outbox, plain.plan.id, w.deps);
  clock += MIN;
  await tick(w.pub.outbox, w.deps);
  const replays = w.fake.uploads.filter((u) => u.headers['Idempotency-Key'] === plain.submission!.idempotencyKey);
  assert.equal(replays.length, 2);
  assert.equal(replays[1]!.videoSha, replays[0]!.videoSha);
});

test('cancelling what Upload-Post holds counts only the schedules a cancel can reach', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok', 'youtube', 'instagram']);
  const scheduled = await approveFor(w, { key: 'can/e1', profileId: 'alpha', platform: 'tiktok', at: clock + 3 * HOUR });
  const working1 = await approveFor(w, { key: 'can/e1', profileId: 'alpha', platform: 'youtube' });
  const working2 = await approveFor(w, { key: 'can/e1', profileId: 'alpha', platform: 'instagram' });
  for (const i of [scheduled, working1, working2]) await dispatchOne(w.pub.outbox, i.plan.id, w.deps);
  assert.equal((await get(w, working1.plan.id)).state, 'processing');
  const stop = await stopState(w.pub.outbox);
  assert.equal(stop.remote, 3);
  assert.equal(stop.cancellable, 1);
  const reports = await cancelRemote(w.pub.outbox, w.deps);
  assert.deepEqual(
    reports.map((r) => r.id),
    [scheduled.plan.id],
  );
});

test('a rate limit waits as long as the provider asked, then goes again under the same ids', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok', 'youtube']);
  const first = await approveFor(w, { key: 's10/e1', profileId: 'alpha', platform: 'tiktok' });
  const second = await approveFor(w, { key: 's10/e1', profileId: 'alpha', platform: 'youtube' });
  w.fake.uploadScript = ['rate-429'];
  const slowed = await dispatchOne(w.pub.outbox, first.plan.id, w.deps);
  assert.equal(slowed!.state, 'ready');
  assert.equal(Date.parse(slowed!.nextAttemptAt!), clock + 120_000);
  assert.equal((await w.pub.outbox.summary()).notBefore, new Date(clock + 120_000).toISOString());
  await tick(w.pub.outbox, w.deps);
  clock += 60_000;
  await tick(w.pub.outbox, w.deps);
  assert.equal(w.fake.uploads.length, 1, 'nothing went to Upload-Post during the wait');
  clock += 61_000;
  await tick(w.pub.outbox, w.deps);
  assert.equal(w.fake.uploads.length, 3);
  const retried = w.fake.uploads.filter((u) => u.fields['platform[]']![0] === 'tiktok');
  assert.equal(retried.length, 2);
  assert.equal(retried[1]!.headers['Idempotency-Key'], retried[0]!.headers['Idempotency-Key']);
  assert.deepEqual(retried[1]!.fields.request_id, retried[0]!.fields.request_id);
  assert.equal((await get(w, second.plan.id)).state, 'processing');

  // Reading the headers.
  const t = Date.parse('2026-12-04T15:00:00Z');
  assert.deepEqual(rateInfo(new Headers({ 'retry-after': '30' }), t), { waitMs: 30_000, exhausted: false });
  assert.deepEqual(rateInfo(new Headers({ 'x-ratelimit-reset': String(t / 1000 + 90), 'x-ratelimit-remaining': '0' }), t), { waitMs: 90_000, exhausted: true });
  assert.deepEqual(rateInfo(new Headers({ 'ratelimit-reset': String(t + 5000) }), t), { waitMs: 5000, exhausted: false });
  assert.deepEqual(rateInfo(new Headers({ 'ratelimit-reset': '12' }), t), { waitMs: 12_000, exhausted: false });
  assert.equal(rateInfo(new Headers({ 'retry-after': '99999999' }), t).waitMs, 6 * HOUR);
  assert.equal(rateInfo(new Headers({ 'retry-after': 'soon' }), t).waitMs, undefined);
  assert.equal(backoffMs(40, 60_000, HOUR), HOUR);
});

// ---------- What it was approved for ----------

test('two dispatchers racing for one item send it once, and a lock held by a running process is waited for', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok']);
  const item = await approveFor(w, { key: 's11/e1', profileId: 'alpha', platform: 'tiktok' });
  const other = openPublishing(path.join(w.projects, '_publishing'), { now });
  await Promise.all([
    dispatchOne(w.pub.outbox, item.plan.id, w.deps),
    dispatchOne(other.outbox, item.plan.id, { ...w.deps, profiles: other.profiles }),
    dispatchOne(w.pub.outbox, item.plan.id, w.deps),
    tick(other.outbox, { ...w.deps, profiles: other.profiles }),
  ]);
  assert.equal(w.fake.uploads.length, 1);
  const again = await approveFor(w, { key: 's11/e2', profileId: 'alpha', platform: 'tiktok' });
  const claims = await Promise.all([1, 2, 3, 4, 5].map((n) => (n % 2 ? w.pub.outbox : other.outbox).claim(again.plan.id)));
  assert.equal(claims.filter(Boolean).length, 1);

  // Another process's lock: a running one is waited for, a dead one's is broken.
  const dir = path.join(w.dir, 'locks');
  const store = new JsonStore(dir, { lockWaitMs: 150 });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.lock'), JSON.stringify({ pid: process.ppid, owner: 'someone', token: 't', at: new Date().toISOString() }));
  await assert.rejects(store.write('a.json', { a: 1 }).then(() => store.update('a.json', () => ({ a: 2 }))), /locked by another process/);
  const dead = spawnSync(process.execPath, ['-e', '']).pid!;
  fs.writeFileSync(path.join(dir, '.lock'), JSON.stringify({ pid: dead, owner: 'gone', token: 't', at: new Date().toISOString() }));
  assert.deepEqual(await store.update('a.json', () => ({ a: 3 })), { a: 3 });
  assert.equal(fs.existsSync(path.join(dir, '.lock')), false);
});

test('a broken record is reported and fails closed, never read as empty', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok']);
  const fine = await approveFor(w, { key: 's12/e1', profileId: 'alpha', platform: 'tiktok' });
  const broken = path.join(w.projects, '_publishing', 'outbox', 'pi-broken.json');
  fs.writeFileSync(broken, '{"v":1,"plan":');
  fs.writeFileSync(path.join(w.projects, '_publishing', 'outbox', 'pi-leftover.json.123.abcd.tmp'), '{');
  const { items, corrupt } = await w.pub.outbox.list();
  assert.deepEqual(items.map((i) => i.plan.id), [fine.plan.id]);
  assert.deepEqual(corrupt, ['outbox/pi-broken.json']);
  await assert.rejects(w.pub.outbox.get('pi-broken'), CorruptRecord);
  await assert.rejects(w.pub.outbox.transition('pi-broken', 'cancelled', 'x'), CorruptRecord);
  assert.deepEqual((await w.pub.outbox.summary()).corrupt, ['outbox/pi-broken.json']);
  assert.equal(fs.readFileSync(broken, 'utf8'), '{"v":1,"plan":');
  assert.throws(() => w.pub.store.file('../../elsewhere.json'));
});

test('a video rendered again after approval, or gone, is held rather than sent', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok', 'youtube']);
  const changed = await approveFor(w, { key: 's13/e1', profileId: 'alpha', platform: 'tiktok' });
  render(w, 's13/e1', 'take 2: different bytes');
  const held = await dispatchOne(w.pub.outbox, changed.plan.id, w.deps);
  assert.equal(held!.state, 'blocked');
  assert.equal(held!.hold!.reason, 'media-changed');
  const gone = await approveFor(w, { key: 's13/e2', profileId: 'alpha', platform: 'youtube' });
  fs.renameSync(w.deps.fileOf(gone.plan.asset.path!), path.join(w.dir, 'moved-away.mp4'));
  assert.equal((await dispatchOne(w.pub.outbox, gone.plan.id, w.deps))!.hold!.reason, 'media-changed');
  assert.equal(w.fake.uploads.length, 0);
});

test('a time that passed while it waited here is held, not posted late', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok']);
  const item = await approveFor(w, { key: 's14/e1', profileId: 'alpha', platform: 'tiktok', at: clock + 30 * MIN });
  clock += 31 * MIN;
  const held = await dispatchOne(w.pub.outbox, item.plan.id, w.deps);
  assert.equal(held!.state, 'blocked');
  assert.equal(held!.hold!.reason, 'missed-schedule');
  assert.equal(w.fake.uploads.length, 0);
});

test('a renamed account keeps its work; a different account behind the destination holds it', async () => {
  const w = await world();
  await profile(w, 'beta', ['tiktok']);
  const health = { state: 'connected' as const, source: 'fixture' as const };
  await w.pub.profiles.observe('beta.tiktok', { accountId: 'acc-1', handle: '@beta', health });
  const before = await approveFor(w, { key: 's15/e1', profileId: 'beta', platform: 'tiktok' });
  const scheduled = await approveFor(w, { key: 's15/e2', profileId: 'beta', platform: 'tiktok', at: clock + 5 * HOUR });
  await dispatchOne(w.pub.outbox, scheduled.plan.id, w.deps);
  clock += MIN;
  const renamed = await w.pub.profiles.observe('beta.tiktok', { accountId: 'acc-1', handle: '@beta.new', health });
  assert.equal(renamed.replaced, false);
  assert.deepEqual(renamed.destination.previousHandles, ['@beta']);
  assert.equal((await dispatchOne(w.pub.outbox, before.plan.id, w.deps))!.state, 'processing');

  const bound = await approveFor(w, { key: 's15/e3', profileId: 'beta', platform: 'tiktok' });
  const unchecked = await approveFor(w, { key: 's15/e4', profileId: 'beta', platform: 'tiktok' });
  clock += MIN;
  const swapped = await w.pub.profiles.observe('beta.tiktok', { accountId: 'acc-2', handle: '@someone-else', health });
  assert.equal(swapped.replaced, true);
  const held = await holdForAccount(w.pub.outbox, 'beta.tiktok');
  assert.deepEqual(held.map((i) => [i.plan.id, i.state, i.hold!.reason]).sort(), [
    [bound.plan.id, 'blocked', 'account-changed'],
    [scheduled.plan.id, 'blocked', 'account-changed'],
    [unchecked.plan.id, 'blocked', 'account-changed'],
  ].sort());
  // The schedule Upload-Post holds is still shown as live there.
  assert.ok((await w.pub.outbox.summary()).remote.some((r) => r.id === scheduled.plan.id));
  assert.equal(w.fake.uploads.length, 2);

  // The dispatcher checks it too, for work bound before a change nobody told the outbox about.
  const another = await approveFor(w, { key: 's15/e5', profileId: 'beta', platform: 'tiktok' });
  clock += MIN;
  await w.pub.profiles.saveDestination({ profileId: 'beta', platform: 'tiktok', uploadPostProfile: 'up-somebody-else' });
  assert.equal((await dispatchOne(w.pub.outbox, another.plan.id, w.deps))!.hold!.reason, 'account-changed');
  assert.equal(w.fake.uploads.length, 2);
});

// ---------- Time ----------

test("posting times are read on the profile's own clock, through both daylight-saving changes", () => {
  const ny = 'America/New_York';
  // Spring: 02:30 never happens on 14 March 2027; it goes the same distance past the jump.
  assert.equal(new Date(zonedInstant({ y: 2027, mo: 3, d: 14, h: 2, mi: 30 }, ny)).toISOString(), '2027-03-14T07:30:00.000Z');
  assert.equal(localLabel(Date.parse('2027-03-14T07:30:00Z'), ny), '2027-03-14 03:30');
  // Autumn: 01:30 happens twice on 1 November 2026; the first one.
  assert.equal(new Date(zonedInstant({ y: 2026, mo: 11, d: 1, h: 1, mi: 30 }, ny)).toISOString(), '2026-11-01T05:30:00.000Z');
  const spring = nextSlotIn(['02:30'], [], ny, Date.parse('2027-03-13T12:00:00Z'))!;
  assert.equal(spring.at.toISOString(), '2027-03-14T07:30:00.000Z');
  assert.equal(spring.local, '2027-03-14 03:30');
  const autumn = nextSlotIn(['01:30'], [], ny, Date.parse('2026-10-31T12:00:00Z'))!;
  assert.equal(autumn.at.toISOString(), '2026-11-01T05:30:00.000Z');
  // Taken: the next day, not the repeat of the same hour.
  assert.equal(nextSlotIn(['01:30'], [autumn.at.toISOString()], ny, Date.parse('2026-10-31T12:00:00Z'))!.at.toISOString(), '2026-11-02T06:30:00.000Z');
  // A profile in Tokyo posts at 17:00 in Tokyo, whatever this computer's timezone.
  const tokyo = nextSlotIn(['17:00'], [], 'Asia/Tokyo', Date.parse('2026-12-04T00:00:00Z'))!;
  assert.equal(tokyo.at.toISOString(), '2026-12-04T08:00:00.000Z');
  assert.deepEqual(wallClock(tokyo.at.getTime(), 'Asia/Tokyo').h, 17);
  // At least ten minutes away.
  assert.equal(nextSlotIn(['17:00'], [], 'Asia/Tokyo', Date.parse('2026-12-04T07:55:00Z'))!.at.toISOString(), '2026-12-05T08:00:00.000Z');
});

// ---------- Numbers ----------

test('a number that was never measured is not a zero, and a failed read never touches the published record', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok', 'youtube']);
  const key = '2026-12-01-10-00-00-abcdef/e1';
  const tiktok = await approveFor(w, { key, profileId: 'alpha', platform: 'tiktok' });
  const youtube = await approveFor(w, { key, profileId: 'alpha', platform: 'youtube' });
  for (const item of [tiktok, youtube]) await dispatchOne(w.pub.outbox, item.plan.id, w.deps);
  clock += 2 * MIN;
  await tick(w.pub.outbox, w.deps);
  const published = await Promise.all([tiktok, youtube].map((i) => get(w, i.plan.id)));
  assert.deepEqual(published.map((i) => i.state), ['published', 'published']);

  // The shape of the one real reading on record: YouTube counted zeros, TikTok reported nothing.
  w.fake.analytics = { platforms: { youtube: { post_metrics: { views: 0, likes: 0, comments: 0 } } } };
  clock += HOUR;
  for (const item of published) await measureItem(w.pub.store, item, 'test-key', w.fake.fetch, clock);
  const snaps = new Map(await Promise.all(published.map(async (i) => [i.plan.id, await readSnapshots(w.pub.store, i.plan.id)] as const)));
  const yt = snaps.get(youtube.plan.id)!;
  assert.deepEqual(yt.filter((s) => s.metric === 'views').map((s) => [s.value, s.state]), [[0, 'measured']]);
  assert.deepEqual(yt.filter((s) => s.metric === 'shares').map((s) => [s.value, s.state]), [[null, 'not-reported']]);
  assert.ok(snaps.get(tiktok.plan.id)!.every((s) => s.value === null && s.state === 'not-reported'));

  const post = postOf(published, snaps, clock)!;
  assert.equal(post.status, 'posted');
  assert.deepEqual(post.metrics, { youtube: { views: 0, likes: 0, comments: 0 } });
  assert.equal(post.metricStates!.tiktok!.views, 'not-reported');
  assert.deepEqual(viewsByPlatform(post), { youtube: 0 });
  const onlyTiktok = postOf([published[0]!], snaps, clock)!;
  assert.equal(viewsByPlatform(onlyTiktok), undefined);
  assert.deepEqual(resultsOf([{ ...post, title: 'zero' }, { ...onlyTiktok, title: 'nothing yet' }], clock), { posts: 2, views: { youtube: 0 }, unmeasured: 1, best: null });
  const older = { ...onlyTiktok, at: new Date(clock - 3 * 86_400_000).toISOString() };
  assert.deepEqual(slotResults([older], clock), []);
  // viewsByDeck reads which decks a session played from the projects folder this process was given.
  const deckDir = path.join(process.env.YAPPED_PROJECTS!, '2026-12-01-10-00-00-abcdef', 'deck');
  fs.mkdirSync(deckDir, { recursive: true });
  fs.writeFileSync(path.join(deckDir, 'would-you-rather.json'), '{}');
  // Counted for the profile whose accounts they are (each destination's own numbers), whatever the session's show.
  const decks = await viewsByDeck([{ ...post, channel: 'main' }, { ...onlyTiktok, channel: 'main' }], 'alpha');
  assert.deepEqual(decks.get('would-you-rather'), { posts: 1, views: { youtube: 0 }, unmeasured: 1 });

  // A failed read is a failed read; the number already measured stays, marked stale, and the receipt is untouched.
  w.fake.analytics = 'fail';
  clock += 50 * HOUR;
  const before = fs.readFileSync(path.join(w.projects, '_publishing', 'outbox', `${youtube.plan.id}.json`), 'utf8');
  const failed = await measureItem(w.pub.store, published[1]!, 'test-key', w.fake.fetch, clock);
  assert.ok(failed.every((s) => s.state === 'fetch-failed' && s.value === null));
  assert.equal(fs.readFileSync(path.join(w.projects, '_publishing', 'outbox', `${youtube.plan.id}.json`), 'utf8'), before);
  const latest = latestMetrics(await readSnapshots(w.pub.store, youtube.plan.id), clock);
  assert.deepEqual([latest.views!.value, latest.views!.state], [0, 'stale']);
  assert.deepEqual([latest.shares!.value, latest.shares!.state], [null, 'fetch-failed']);
});

test('only the moves the state machine allows are made', async () => {
  const w = await world();
  await profile(w, 'alpha', ['tiktok']);
  const item = await approveFor(w, { key: 's16/e1', profileId: 'alpha', platform: 'tiktok' });
  await assert.rejects(w.pub.outbox.transition(item.plan.id, 'published', 'skipping ahead'), TransitionRefused);
  await assert.rejects(w.pub.outbox.transition(item.plan.id, 'submitting', 'not from here', { from: ['failed'] }), TransitionRefused);
  // Approving the same plan twice makes one item.
  const twice = await w.pub.outbox.create(item.plan, { state: 'ready', binding: item.binding!, why: 'again' });
  assert.equal(twice.created, false);
  assert.equal((await w.pub.outbox.list()).items.length, 1);
  // A plan cannot be ready without an account.
  await assert.rejects(w.pub.outbox.create({ ...item.plan, id: 'pi-unbound' }, { state: 'ready', why: 'no account' }), /without an account/);
  assert.equal(Outbox.stopped({ v: 1, paused: false, migrations: {} }, clock), '');
});
