import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { MetricSnapshot, OutboxItem } from '@yapped/shared';
import { FakeUploadPost, forbidNetwork } from './fake-upload-post.js';
import { batchFrom, inSection, reviewCounts, targetNote } from '../../studio/src/publish-view.js';

/**
 * One video, several accounts: every "is this a second copy?" decision is made per account (profile,
 * platform and the account behind it), never per platform. The same cut goes to two YouTube accounts
 * through two profiles; it never goes twice to one account, even when two profiles are bound to it;
 * cancelling or retrying one leaves the other alone; and each keeps its own numbers. Also here: editorial
 * approval kept apart from authorization, episodes, hand-cut edits and segment videos in their own
 * sections, long-video times per profile, and cuts whose camera was off. Upload-Post is the stand-in:
 * nothing leaves the machine.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-dest-'));
const projects = path.join(root, 'projects');
const channelsDir = path.join(root, 'channels');
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = channelsDir;
process.env.YAPPED_EDITING = path.join(root, 'editing');

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
fs.mkdirSync(channelsDir, { recursive: true });
const channel = (id: string, body: object) => fs.writeFileSync(path.join(channelsDir, `${id}.json`), JSON.stringify(body, null, 2));
// Two YouTube accounts: main's and gaming's. "mirror" is a second profile bound to main's account under
// another Upload-Post profile (discovery finds the same account id); "twin" names main's Upload-Post profile.
channel('main', { name: 'Main', autopost: { on: true, perDay: 3 }, posting: { profile: 'up-main', platforms: ['youtube', 'tiktok'], times: ['17:00'], tiktokPrivacy: '' } });
channel('gaming', { name: 'Gaming', posting: { profile: 'up-gaming', platforms: ['youtube'], times: ['09:00'], tiktokPrivacy: '' } });
channel('mirror', { name: 'Mirror', posting: { profile: 'up-mirror', platforms: ['youtube'], times: ['12:00'], tiktokPrivacy: '' } });
channel('twin', { name: 'Twin', posting: { profile: 'up-main', platforms: ['youtube'], times: ['13:00'], tiktokPrivacy: '' } });

const renders = new Map<string, string>();
function session(id: string, show: string, edits: string[], picked: string[] = edits) {
  const dir = path.join(projects, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ channel: show }));
  fs.writeFileSync(path.join(dir, 'produce.json'), JSON.stringify({ status: 'done', shorts: picked.map((e, i) => ({ id: e, rank: i + 1, score: 9 - i })) }));
  for (const edit of edits) {
    fs.mkdirSync(path.join(dir, 'edits', edit), { recursive: true });
    fs.writeFileSync(path.join(dir, 'edits', `${edit}.json`), JSON.stringify({ id: edit, title: `${id} ${edit}`, cuts: [], captions: [] }));
    fs.writeFileSync(path.join(dir, 'edits', edit, 'speaker.mp4'), `video ${id}/${edit}`);
    renders.set(`${id}/${edit}`, sha(`video ${id}/${edit}`));
  }
  return dir;
}
session('sess-a', 'main', ['e1', 'e2', 'e3', 'e4', 'hand'], ['e1', 'e2', 'e3', 'e4']);
// A recording whose camera showed only the "camera off" card: the episode step wrote that down.
const off = session('sess-off', 'main', ['o1']);
fs.mkdirSync(path.join(off, 'episode'), { recursive: true });
fs.writeFileSync(path.join(off, 'episode', 'episode.json'), JSON.stringify({ title: 'Off', warnings: ['The camera was off for the whole session: the episode shows the "camera off" picture throughout, and so does its thumbnail.'] }));
fs.writeFileSync(path.join(off, 'episode', 'episode.mp4'), 'episode of sess-off');
// A long recording with a full episode and a proposed segment video.
const long = session('sess-long', 'gaming', []);
fs.mkdirSync(path.join(long, 'episode'), { recursive: true });
fs.writeFileSync(path.join(long, 'episode', 'episode.json'), JSON.stringify({ title: 'The whole draft', description: 'All of it.', chapters: [] }));
fs.writeFileSync(path.join(long, 'episode', 'episode.mp4'), 'episode of sess-long');
fs.mkdirSync(path.join(long, 'production', 'long', 'segments', 'talk'), { recursive: true });
fs.writeFileSync(path.join(long, 'production', 'long', 'segments', 'talk', 'segment.mp4'), 'segment talk');
const segEntry = (id: string, status: string) => ({
  id: `segment-${id}`,
  kind: 'segment',
  title: `The ${id}`,
  status,
  evidence: "awaiting Joel's performance review",
  source: { sessionId: 'sess-long', showId: null, segmentId: id, windows: [], spans: [{ startSec: 0, endSec: 600 }], events: [], preview: null },
  rationale: { why: '', observed: [] },
  lineage: { sameExchangeAs: [] },
  durationSec: 600,
});
fs.writeFileSync(path.join(long, 'production', 'long', 'queue.json'), JSON.stringify({ v: 1, sessionId: 'sess-long', showId: null, counts: {}, entries: [segEntry('talk', 'proposed'), segEntry('aside', 'not-selected')] }));

const fake = new FakeUploadPost();
fake.users = [
  { username: 'up-main', social_accounts: { youtube: { id: 'yt-main', username: 'MainYT' }, tiktok: { id: 'tt-main', username: 'main_tt' } } },
  { username: 'up-gaming', social_accounts: { youtube: { id: 'yt-gaming', username: 'GamingYT' } } },
  { username: 'up-mirror', social_accounts: { youtube: { id: 'yt-main', username: 'MainYT' } } },
];

const { approve, approveSegment, cancelScheduled, upload } = await import('../src/posting.js');
const { publishing } = await import('../src/publish/service.js');
const { discover } = await import('../src/publish/discovery.js');
const { approveBatch, profileViews, reviewQueue, setCutEditorial } = await import('../src/publish/routes.js');
const { postOf } = await import('../src/publish/projection.js');
const { duplicateOf, sameAccount } = await import('../src/publish/identity.js');
const { wallClock } = await import('../src/publish/slots.js');
const { reviewBreakdown } = await import('../src/hq/headquarters.js');
process.env.UPLOAD_POST_API_KEY = 'test-key';
process.env.YAPPED_TIMEZONE = 'America/New_York';
forbidNetwork();

const words = (key: string) => ({ caption: `${key} #ai`, youtubeTitle: `${key}???`, youtubeDescription: `${key} #shorts` });
const itemsFor = async (key: string) => (await (await publishing()).outbox.list()).items.filter((i) => i.plan.key === key);
const routeDeps = { doFetch: fake.fetch, apiKey: () => 'test-key', now: Date.now };
const clockOf = (iso: string, tz = 'America/New_York') => {
  const c = wallClock(Date.parse(iso), tz);
  return `${String(c.h).padStart(2, '0')}:${String(c.mi).padStart(2, '0')}`;
};

test('discovery finds two profiles bound to one account, and says so on both', async () => {
  const pub = await publishing();
  const report = await discover({ profiles: pub.profiles, outbox: pub.outbox, apiKey: 'test-key', doFetch: fake.fetch }, { record: true });
  assert.ok(report.ok);
  const views = await profileViews(pub);
  const dest = (id: string) => views.flatMap((p) => p.destinations).find((d) => d.id === id)!;
  assert.deepEqual(dest('main.youtube').sameAccountAs, ['mirror.youtube', 'twin.youtube']);
  assert.deepEqual(dest('mirror.youtube').sameAccountAs, ['main.youtube', 'twin.youtube']);
  assert.equal(dest('gaming.youtube').sameAccountAs, undefined);
  assert.equal(fake.uploads.length, 0);
});

test('the same cut to two profiles with different YouTube accounts is two submissions, one per account', async () => {
  const one = await approve({ sessionId: 'sess-a', editId: 'e1', captions: words('sess-a/e1'), profileId: 'main', platforms: ['youtube'], now: true }, fake.fetch);
  const two = await approve({ sessionId: 'sess-a', editId: 'e1', captions: words('sess-a/e1'), profileId: 'gaming', platforms: ['youtube'], now: true }, fake.fetch);
  assert.deepEqual(one.notes!.map((n) => [n.destinationId, n.outcome]), [['main.youtube', 'sent']]);
  assert.deepEqual(two.notes!.map((n) => [n.destinationId, n.outcome]), [['gaming.youtube', 'sent']]);
  assert.deepEqual(fake.uploads.map((u) => [u.fields.user![0], u.fields['platform[]']![0], u.videoSha]), [
    ['up-main', 'youtube', renders.get('sess-a/e1')],
    ['up-gaming', 'youtube', renders.get('sess-a/e1')],
  ]);
  // The post shows both YouTube destinations, each on its own.
  assert.deepEqual(two.destinations!.map((d) => d.destinationId).sort(), ['gaming.youtube', 'main.youtube']);
  assert.deepEqual(two.platforms, ['youtube']);
  const items = await itemsFor('sess-a/e1');
  assert.deepEqual(items.map((i) => i.binding!.accountId).sort(), ['yt-gaming', 'yt-main']);
});

test('the same account reached through a second profile is sent nothing, with a clear note, whether by account id or Upload-Post profile', async () => {
  const before = fake.uploads.length;
  // mirror: another Upload-Post profile, but discovery saw the same account id.
  await assert.rejects(approve({ sessionId: 'sess-a', editId: 'e1', captions: words('sess-a/e1'), profileId: 'mirror', now: true }, fake.fetch), /already on its way to this YouTube account through the "Main" profile.*not sent to one account twice/);
  // twin: the same Upload-Post profile as main.
  await assert.rejects(approve({ sessionId: 'sess-a', editId: 'e1', captions: words('sess-a/e1'), profileId: 'twin', now: true }, fake.fetch), /through the "Main" profile/);
  assert.equal(fake.uploads.length, before);
  assert.equal((await itemsFor('sess-a/e1')).length, 2);

  // Through the batch route: one result per destination, the twin's said plainly, the other account's sent.
  const pub = await publishing();
  await setCutEditorial(pub, { sessionId: 'sess-a', editId: 'e2', approved: true });
  const results = await approveBatch(pub, [{ sessionId: 'sess-a', editId: 'e2', captions: words('sess-a/e2'), destinationIds: ['main.youtube', 'mirror.youtube', 'gaming.youtube'], now: true }], routeDeps);
  const by = (id: string) => results.find((r) => r.destinationId === id)!;
  assert.ok(by('main.youtube').ok);
  assert.ok(by('gaming.youtube').ok);
  assert.ok(!by('mirror.youtube').ok);
  assert.match(by('mirror.youtube').detail, /through the "Main" profile/);
  assert.deepEqual(fake.uploads.slice(before).map((u) => u.fields.user![0]).sort(), ['up-gaming', 'up-main']);
});

test('each profile schedules at its own times; cancelling one destination leaves the other account alone', async () => {
  await approve({ sessionId: 'sess-a', editId: 'e3', captions: words('sess-a/e3'), profileId: 'main', platforms: ['youtube'] }, fake.fetch);
  await approve({ sessionId: 'sess-a', editId: 'e3', captions: words('sess-a/e3'), profileId: 'gaming', platforms: ['youtube'] }, fake.fetch);
  const items = await itemsFor('sess-a/e3');
  const main = items.find((i) => i.plan.profileId === 'main')!;
  const gaming = items.find((i) => i.plan.profileId === 'gaming')!;
  // A second profile does not join the first one's time: it has its own.
  assert.equal(clockOf(main.plan.scheduledAt!), '17:00');
  assert.equal(clockOf(gaming.plan.scheduledAt!), '09:00');
  assert.ok([main, gaming].every((i) => i.state === 'remotely-scheduled'));

  await cancelScheduled('sess-a/e3', fake.fetch, { destinationId: 'gaming.youtube' });
  const after = await itemsFor('sess-a/e3');
  assert.equal(after.find((i) => i.plan.profileId === 'gaming')!.state, 'cancelled');
  assert.equal(after.find((i) => i.plan.profileId === 'main')!.state, 'remotely-scheduled');
  assert.equal(fake.jobs.find((j) => j.externalId === `sess-a/e3#${main.plan.id}`)!.state, 'scheduled');

  // Sent to gaming again, then cancelled from gaming's own schedule (by profile, as the studio's schedule row does): main's stays.
  await approve({ sessionId: 'sess-a', editId: 'e3', captions: words('sess-a/e3'), profileId: 'gaming', platforms: ['youtube'] }, fake.fetch);
  assert.equal((await itemsFor('sess-a/e3')).filter((i) => i.plan.profileId === 'gaming' && i.state === 'remotely-scheduled').length, 1);
  await cancelScheduled('sess-a/e3', fake.fetch, { profileId: 'gaming' });
  const later = await itemsFor('sess-a/e3');
  assert.ok(later.filter((i) => i.plan.profileId === 'gaming').every((i) => i.state === 'cancelled'));
  assert.equal(later.find((i) => i.plan.profileId === 'main')!.state, 'remotely-scheduled');
  assert.equal(fake.jobs.find((j) => j.externalId === `sess-a/e3#${main.plan.id}`)!.state, 'scheduled');
});

test("a failed destination is tried again on its own, and never while the same account has the video another way", async () => {
  fake.uploadScript = ['accept', 'reject-400'];
  await approve({ sessionId: 'sess-a', editId: 'e4', captions: words('sess-a/e4'), profileId: 'main', platforms: ['youtube'], now: true }, fake.fetch);
  await approve({ sessionId: 'sess-a', editId: 'e4', captions: words('sess-a/e4'), profileId: 'gaming', platforms: ['youtube'], now: true }, fake.fetch);
  let items = await itemsFor('sess-a/e4');
  assert.equal(items.find((i) => i.plan.profileId === 'gaming')!.state, 'failed');
  const mainBefore = items.find((i) => i.plan.profileId === 'main')!;
  const before = fake.uploads.length;
  // Trying gaming again sends gaming only, under a new submission; main's item is untouched.
  await approve({ sessionId: 'sess-a', editId: 'e4', captions: words('sess-a/e4'), profileId: 'gaming', platforms: ['youtube'], now: true }, fake.fetch);
  assert.deepEqual(fake.uploads.slice(before).map((u) => u.fields.user![0]), ['up-gaming']);
  items = await itemsFor('sess-a/e4');
  const mainAfter = items.find((i) => i.plan.profileId === 'main')!;
  assert.equal(mainAfter.rev, mainBefore.rev);
  assert.equal(mainAfter.submission!.idempotencyKey, mainBefore.submission!.idempotencyKey);

  // A failed item whose account already has the video through another destination is a duplicate: the retry route refuses it.
  const failedTwin: OutboxItem = { ...structuredClone(mainAfter), plan: { ...mainAfter.plan, id: 'pi-twin', profileId: 'twin', destinationId: 'twin.youtube' }, binding: { ...mainAfter.binding!, profileId: 'twin', destinationId: 'twin.youtube' }, state: 'failed' };
  assert.equal(duplicateOf(failedTwin, items)?.plan.id, mainAfter.plan.id);
  assert.equal(duplicateOf({ ...failedTwin, binding: { ...failedTwin.binding!, accountId: 'yt-other', uploadPostProfile: 'up-other' } }, items), undefined);
});

test('analytics stay per destination: two accounts on one platform are never added together', () => {
  const base = (id: string, dest: string, account: string): OutboxItem =>
    ({
      v: 1,
      plan: { v: 1, id, key: 's/e', title: 't', profileId: dest.split('.')[0]!, platform: 'youtube', destinationId: dest, asset: { id: 'a', sha256: 'x', kind: 'moment' }, metadata: { title: 't', caption: 'c', description: '' }, metadataRevision: 'm', visibility: 'public', timezone: 'UTC', approval: { by: 'creator', at: '2026-12-01T00:00:00Z', assetSha256: 'x', metadataRevision: 'm' }, repeat: 0, origin: 'new', createdAt: id === 'one' ? '2026-12-01T00:00:00Z' : '2026-12-01T01:00:00Z' },
      binding: { profileId: dest.split('.')[0]!, platform: 'youtube', destinationId: dest, uploadPostProfile: `up-${account}`, accountId: account, origin: 'request', boundAt: '2026-12-01T00:00:00Z' },
      state: 'published',
      rev: 3,
      attempts: [],
      published: { intentId: id, platform: 'youtube', observedAt: '2026-12-01T02:00:00Z', evidence: 'status', url: `https://youtube.com/shorts/${id}` },
      checks: 0,
      history: [],
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T02:00:00Z',
    }) as OutboxItem;
  const snap = (intentId: string, value: number): MetricSnapshot => ({ intentId, platform: 'youtube', metric: 'views', meaning: 'views', value, state: 'measured', source: 'test', observedAt: '2026-12-02T00:00:00Z' });
  const post = postOf([base('one', 'main.youtube', 'yt-main'), base('two', 'gaming.youtube', 'yt-gaming')], new Map([['one', [snap('one', 100)]], ['two', [snap('two', 7)]]]), Date.parse('2026-12-02T01:00:00Z'))!;
  assert.equal(post.status, 'posted');
  const views = Object.fromEntries(post.destinations!.map((d) => [d.destinationId, d.metrics?.views]));
  assert.deepEqual(views, { 'main.youtube': 100, 'gaming.youtube': 7 });
  assert.deepEqual(Object.fromEntries(post.destinations!.map((d) => [d.destinationId, d.url])), { 'main.youtube': 'https://youtube.com/shorts/one', 'gaming.youtube': 'https://youtube.com/shorts/two' });
  // The per-platform number older screens read speaks for one account, never the sum.
  assert.notEqual(post.metrics!.youtube!.views, 107);
  assert.ok(sameAccount({ profileId: 'a', platform: 'youtube', accountId: 'x' }, { profileId: 'b', platform: 'youtube', accountId: 'x', uploadPostProfile: 'other' }));
  assert.ok(!sameAccount({ profileId: 'a', platform: 'youtube', uploadPostProfile: 'p' }, { profileId: 'b', platform: 'tiktok', uploadPostProfile: 'p' }));
});

test('the review has sections, editorial approval sends nothing, and a camera-off cut says why and is never sent by a rule', async () => {
  const pub = await publishing();
  const cards = await reviewQueue(pub, routeDeps);
  const card = (key: string) => cards.find((c) => c.key === key)!;
  assert.equal(card('sess-a/hand').section, 'manual');
  assert.equal(card('sess-off/o1').section, 'shorts');
  assert.equal(card('sess-long/episode').section, 'episodes');
  assert.equal(card('sess-long/episode').kind, 'episode');
  assert.equal(card('sess-long/segment-talk').section, 'segments');
  assert.equal(cards.find((c) => c.key === 'sess-long/segment-aside'), undefined, 'a segment that does not stand alone is not offered');
  assert.deepEqual(inSection(cards, 'segments').map((c) => c.key), ['sess-long/segment-talk']);
  // An episode only goes where long videos go.
  assert.ok(card('sess-long/episode').targets.filter((t) => t.approvable).every((t) => t.platform === 'youtube'));
  // Another profile's account is offered on the card; the one main's own account already reaches is not offered twice.
  const hand = card('sess-a/hand');
  assert.ok(hand.targets.some((t) => t.other && t.destinationId === 'gaming.youtube' && t.approvable));
  const mirror = hand.targets.find((t) => t.destinationId === 'mirror.youtube')!;
  assert.equal(mirror.sameAccountAs, 'main.youtube');
  assert.ok(!mirror.approvable);
  assert.match(targetNote(mirror, hand.targets.map((t) => ({ id: t.profileId, name: t.profileName ?? t.profileId }))), /same account as "Main" on YouTube/);

  // The camera-off recording: the reason is on the card (Short and episode alike).
  assert.match(card('sess-off/o1').cameraOff!, /Camera off: The camera was off for the whole session/);
  assert.match(card('sess-off/episode').cameraOff!, /Camera off/);
  assert.ok(card('sess-off/o1').issues.some((i) => /Camera off/.test(i.text)));
  // Autopilot is on for main and covers moments, but a camera-off cut is held, not sent.
  const before = fake.uploads.length;
  const auto = await approve({ sessionId: 'sess-off', editId: 'o1', captions: words('sess-off/o1'), auto: true }, fake.fetch);
  assert.equal(fake.uploads.length, before);
  assert.ok(auto.destinations!.every((d) => d.state === 'blocked' && d.reason === 'policy' && /Camera off/.test(d.detail ?? '')));
  // No rule gave it an editorial approval either.
  assert.equal((await reviewQueue(pub, routeDeps)).find((c) => c.key === 'sess-off/o1')!.editorial.state, 'waiting');

  // Editorial approval of the hand-cut edit: recorded, nothing sent, and the counts move from one step to the other.
  const counts = reviewCounts(cards);
  const sent = fake.sent.length;
  await setCutEditorial(pub, { sessionId: 'sess-a', editId: 'hand', approved: true });
  assert.equal(fake.sent.length, sent);
  const again = await reviewQueue(pub, routeDeps);
  assert.equal(again.find((c) => c.key === 'sess-a/hand')!.editorial.state, 'approved');
  assert.deepEqual(reviewCounts(again), { total: counts.total, editorial: counts.editorial - 1, authorize: counts.authorize + 1 });
  // Today counts the same list the same way.
  const today = reviewBreakdown({ review: again.map((c) => ({ sessionId: c.sessionId, editId: c.editId, kind: c.kind, section: c.section, approved: c.editorial.state === 'approved' })), sessions: {} });
  assert.equal(today.total, again.length);
  assert.equal(today.editorial, reviewCounts(again).editorial);
  assert.equal(today.authorize, reviewCounts(again).authorize);
  assert.deepEqual(today.sections, { shorts: inSection(again, 'shorts').length, manual: inSection(again, 'manual').length, episodes: inSection(again, 'episodes').length, segments: inSection(again, 'segments').length });
  assert.equal(today.picked + today.wholeGame + today.episodes + today.other + today.sections.segments, today.total, 'each video counted once');
  // The studio's batch only takes approved cuts: the hand-cut edit now, and the Shorts the creator's own Post
  // taps approved (one tap on the phone is both steps); never the camera-off cut no person approved.
  const batch = batchFrom(again, Object.fromEntries(again.map((c) => [c.key, c.targets.filter((t) => t.approvable).map((t) => t.destinationId)])), Object.fromEntries(again.map((c) => [c.key, words(c.key)])));
  const keys = batch.map((b) => `${b.sessionId}/${b.editId}`);
  assert.ok(keys.includes('sess-a/hand'));
  assert.ok(!keys.some((k) => k.startsWith('sess-off/') || k.startsWith('sess-long/')), keys.join());
  assert.ok(again.filter((c) => keys.includes(c.key)).every((c) => c.editorial.state === 'approved'));
});

test('a segment video and an episode are authorized from the review at the profile’s own long-video times', async () => {
  const pub = await publishing();
  // Gaming's long videos go at 20:30, its Shorts at 09:00; the channel's settings no longer overwrite that.
  const gaming = (await pub.profiles.get('gaming'))!;
  await pub.profiles.save({ id: 'gaming', name: gaming.name, policy: { ...gaming.policy, longTimes: ['20:30'], longOwn: true } });
  await publishing();
  assert.deepEqual((await pub.profiles.get('gaming'))!.policy.longTimes, ['20:30']);
  assert.deepEqual((await pub.profiles.get('gaming'))!.policy.shortTimes, ['09:00']);

  const cards = await reviewQueue(pub, routeDeps);
  const seg = cards.find((c) => c.key === 'sess-long/segment-talk')!;
  const segTarget = seg.targets.find((t) => t.destinationId === 'gaming.youtube')!;
  assert.equal(clockOf(segTarget.intendedAt!), '20:30');

  const refused = await approveBatch(pub, [{ sessionId: 'sess-long', editId: 'segment-talk', captions: { caption: 'x', youtubeTitle: 'Is the AI a sore loser', youtubeDescription: 'The talk.' }, destinationIds: ['gaming.youtube'] }], routeDeps);
  assert.ok(!refused[0]!.ok && /Approve the cut first/.test(refused[0]!.detail));
  await setCutEditorial(pub, { sessionId: 'sess-long', editId: 'segment-talk', approved: true });
  await setCutEditorial(pub, { sessionId: 'sess-long', editId: 'episode', approved: true });
  const before = fake.uploads.length;
  const results = await approveBatch(
    pub,
    [
      { sessionId: 'sess-long', editId: 'segment-talk', captions: { caption: 'x', youtubeTitle: 'Is the AI a sore loser', youtubeDescription: 'The talk.' }, destinationIds: ['gaming.youtube'] },
      { sessionId: 'sess-long', editId: 'episode', captions: { caption: 'x', youtubeTitle: 'The whole draft', youtubeDescription: 'All of it.' }, destinationIds: ['gaming.youtube'] },
    ],
    routeDeps,
  );
  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
  const up = fake.uploads.slice(before);
  assert.deepEqual(up.map((u) => [u.fields.user![0], u.fields['platform[]']![0], u.fields.youtube_title![0]]).sort(), [
    ['up-gaming', 'youtube', 'Is the AI a sore loser'],
    ['up-gaming', 'youtube', 'The whole draft'],
  ]);
  const segItem = (await itemsFor('sess-long/segment-talk'))[0]!;
  assert.equal(segItem.plan.asset.kind, 'segment');
  assert.equal(clockOf(segItem.plan.scheduledAt!), '20:30');
  const epItem = (await itemsFor('sess-long/episode'))[0]!;
  assert.equal(epItem.plan.asset.kind, 'episode');
  // Two long videos on one profile do not share a time.
  assert.notEqual(epItem.plan.scheduledAt, segItem.plan.scheduledAt);
  // The same segment to the same account again is refused.
  await assert.rejects(approveSegment({ sessionId: 'sess-long', clipId: 'segment-talk', title: 'Again', description: '', profileId: 'gaming' }, fake.fetch), /already on its way/);
  void upload;
});
