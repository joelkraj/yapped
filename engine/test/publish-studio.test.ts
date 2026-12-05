import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { ApprovalResult, OutboxView, ProfileView, ReviewCard, StopState } from '@yapped/shared';
import { FakeUploadPost, forbidNetwork } from './fake-upload-post.js';
import { batchFrom, blockingIssues, healthTone, splitOutbox } from '../../studio/src/publish-view.js';

/**
 * The Publishing tab's engine side, through its HTTP routes on a server listening on port 0, with a
 * stand-in Upload-Post: profiles and their health, the review queue, batch approval to chosen
 * destinations, stopping this computer's sending apart from cancelling what Upload-Post holds,
 * read-only discovery, and the diagnostics drawer. Nothing leaves the machine.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pubtab-'));
const projects = path.join(root, 'projects');
const channelsDir = path.join(root, 'channels');
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = channelsDir;
process.env.YAPPED_EDITING = path.join(root, 'editing');

fs.mkdirSync(channelsDir, { recursive: true });
const channel = (id: string, body: object) => fs.writeFileSync(path.join(channelsDir, `${id}.json`), JSON.stringify(body, null, 2));
channel('cooking', { name: 'Cooking', posting: { profile: 'up-cooking', platforms: ['tiktok', 'youtube'], times: ['12:00', '17:00', '20:00'], tiktokPrivacy: '' } });
channel('fitness', { name: 'Fitness', posting: { profile: 'up-fitness', platforms: ['instagram'], times: [], tiktokPrivacy: '' } });
channel('orphan', { name: 'Orphan', posting: { platforms: ['tiktok'], times: [], tiktokPrivacy: '' } });

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const renders = new Map<string, string>();
function session(id: string, show: string, edits: string[]) {
  const dir = path.join(projects, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ channel: show }));
  for (const edit of edits) {
    fs.mkdirSync(path.join(dir, 'edits', edit), { recursive: true });
    fs.writeFileSync(path.join(dir, 'edits', `${edit}.json`), JSON.stringify({ id: edit, title: `${id} ${edit}`, cuts: [], captions: [{ text: 'is cereal soup', speaker: 'creator' }] }));
    fs.writeFileSync(path.join(dir, 'edits', edit, 'speaker.mp4'), `video ${id}/${edit}`);
    renders.set(`${id}/${edit}`, sha(`video ${id}/${edit}`));
  }
}
session('sess-cooking', 'cooking', ['c1', 'c2', 'c3']);
session('sess-fitness', 'fitness', ['f1']);
session('sess-orphan', 'orphan', ['o1']);
// A finished session's raw preview is not an edit, so it is never on the review list.
fs.writeFileSync(path.join(projects, 'sess-cooking', 'preview.mp4'), 'raw session preview');

const fake = new FakeUploadPost();
fake.users = [
  { username: 'up-cooking', social_accounts: { tiktok: { id: 'tt-cook-1', username: 'cooking_tt' }, youtube: { id: 'yt-cook-1', username: 'CookingYT' } } },
  { username: 'up-fitness', social_accounts: { instagram: { id: 'ig-fit-1', username: 'fit_ig' } } },
  { username: 'up-spare', social_accounts: {} },
];

const { handlePublishing } = await import('../src/publish/routes.js');
const { publishing } = await import('../src/publish/service.js');
const { discover } = await import('../src/publish/discovery.js');
process.env.UPLOAD_POST_API_KEY = 'test-key';
process.env.YAPPED_TIMEZONE = 'America/New_York';
forbidNetwork();

const guard = { token: 'tok', tooMany: () => false } as unknown as Parameters<typeof handlePublishing>[3];
const deps = { doFetch: fake.fetch, apiKey: () => 'test-key', now: Date.now };
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  handlePublishing(req, res, url, guard, deps)
    .then((answered) => {
      if (!answered) res.writeHead(404).end();
    })
    .catch((err: Error & { status?: number }) => {
      res.writeHead(err.status ?? 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    });
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

// The test talks to its own server through Node's http module, so the forbidden global fetch is never used.
function call<T>(route: string, body?: unknown): Promise<{ status: number; body: T }> {
  return new Promise((resolve, reject) => {
    const req = http.request(`${base}/api/publishing/${route}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(text || '{}') as T }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
const captions = (key: string) => ({ caption: `${key} #ai`, youtubeTitle: `${key}???`, youtubeDescription: `${key} #shorts` });

test('reading the tab sends nothing, and no account reads as connected until Upload-Post was asked', async () => {
  const profiles = (await call<ProfileView[]>('profiles')).body;
  assert.deepEqual(profiles.map((p) => p.id).sort(), ['cooking', 'fitness', 'main', 'orphan']);
  const all = profiles.flatMap((p) => p.destinations);
  assert.ok(all.every((d) => !d.trusted && healthTone(d) !== 'good'));
  const orphan = profiles.find((p) => p.id === 'orphan')!;
  assert.equal(orphan.standing, 'unconfigured');
  assert.match(orphan.destinations[0]!.healthLabel, /^Not connected/);
  assert.equal(healthTone(orphan.destinations[0]!), 'bad');
  const cooking = profiles.find((p) => p.id === 'cooking')!;
  assert.equal(cooking.standing, 'unverified');
  assert.ok(cooking.destinations.every((d) => /^Unknown/.test(d.healthLabel)));

  const review = (await call<ReviewCard[]>('review')).body;
  await call('outbox');
  await call('diagnostics');
  assert.equal(fake.sent.length, 0, 'reading the tab made no request');
  // Every rendered Short is there, with the account, visibility and time it would go out with.
  assert.deepEqual(review.map((c) => c.key).sort(), ['sess-cooking/c1', 'sess-cooking/c2', 'sess-cooking/c3', 'sess-fitness/f1', 'sess-orphan/o1']);
  const c1 = review.find((c) => c.key === 'sess-cooking/c1')!;
  assert.equal(c1.profileId, 'cooking');
  assert.equal(c1.section, 'manual', 'an edit the editor never listed is reviewed with the hand-cut ones');
  assert.equal(c1.editorial.state, 'waiting');
  // The show's own profile's destinations; another profile's that could take it are offered apart, as other.
  assert.ok(c1.targets.filter((t) => t.other).every((t) => t.profileId !== 'cooking'));
  assert.deepEqual(c1.targets.filter((t) => !t.other).map((t) => [t.destinationId, t.uploadPostProfile, t.visibility, t.timezone]).sort(), [
    ['cooking.tiktok', 'up-cooking', 'public', 'America/New_York'],
    ['cooking.youtube', 'up-cooking', 'public', 'America/New_York'],
  ]);
  assert.ok(c1.targets.filter((t) => !t.other).every((t) => t.intendedAt && t.localTime && t.approvable));
  // Unchecked accounts and missing words are said, not hidden.
  assert.ok(c1.issues.some((i) => i.kind === 'technical' && !i.blocking && /not been checked/.test(i.text)));
  assert.ok(c1.issues.some((i) => i.kind === 'editorial' && i.blocking && i.text === 'No caption yet.'));
  assert.deepEqual(blockingIssues(c1, captions(c1.key)), []);
  const f1 = review.find((c) => c.key === 'sess-fitness/f1')!;
  assert.ok(f1.targets.filter((t) => !t.other).every((t) => !t.intendedAt));
  assert.ok(f1.issues.some((i) => /no posting times/.test(i.text)));
  const o1 = review.find((c) => c.key === 'sess-orphan/o1')!;
  assert.ok(o1.targets.filter((t) => !t.other).every((t) => !t.approvable));
  assert.ok(o1.issues.some((i) => i.blocking && /not connected/.test(i.text)));
});

test('read-only discovery only reads; recording it is what makes an account connected', async () => {
  const pub = await publishing();
  const dry = await discover({ profiles: pub.profiles, outbox: pub.outbox, apiKey: 'test-key', doFetch: fake.fetch }, { record: false });
  assert.ok(dry.ok);
  assert.equal(dry.recorded, false);
  assert.deepEqual(dry.unclaimed, ['up-spare']);
  assert.ok((await pub.profiles.destinations()).every((d) => d.health.source !== 'discovery'), 'a dry run wrote nothing');
  assert.ok(fake.sent.every((s) => s.method === 'GET' && s.url.endsWith('/api/uploadposts/users')));

  const recorded = (await call<{ destinations: { id: string; change: string; after: string }[] }>('discover', { record: true })).body;
  const by = (id: string) => recorded.destinations.find((d) => d.id === id)!;
  assert.equal(by('cooking.tiktok').change, 'connected');
  assert.equal(by('orphan.tiktok').after, 'unconfigured');
  const profiles = (await call<ProfileView[]>('profiles')).body;
  const cooking = profiles.find((p) => p.id === 'cooking')!;
  assert.equal(cooking.standing, 'connected');
  assert.ok(cooking.destinations.every((d) => d.trusted && healthTone(d) === 'good' && d.accountId));
  assert.equal(fake.uploads.length, 0);
});

const editorial = (key: string, approved = true) => {
  const [sessionId, editId] = key.split('/');
  return call<{ state: string }>('editorial', { sessionId, editId, approved });
};

test('editorial approval sends nothing, and a cut is only authorized for destinations after it', async () => {
  const before = fake.sent.length;
  // Authorizing before the cut is approved is refused, and sends nothing.
  const early = (await call<{ results: ApprovalResult[] }>('approve', { items: [{ sessionId: 'sess-cooking', editId: 'c1', captions: captions('sess-cooking/c1'), destinationIds: ['cooking.tiktok'] }] })).body;
  assert.ok(!early.results[0]!.ok && /Approve the cut first/.test(early.results[0]!.detail));
  for (const key of ['sess-cooking/c1', 'sess-cooking/c2', 'sess-cooking/c3', 'sess-fitness/f1']) assert.equal((await editorial(key)).body.state, 'approved');
  assert.equal(fake.sent.length, before, 'approving cuts made no request');
  const review = (await call<ReviewCard[]>('review')).body;
  assert.equal(review.find((c) => c.key === 'sess-cooking/c1')!.editorial.state, 'approved');
  assert.equal(review.find((c) => c.key === 'sess-orphan/o1')!.editorial.state, 'waiting');
  // The Studio's batch only carries editorially approved cuts.
  const words = Object.fromEntries(review.map((c) => [c.key, captions(c.key)]));
  const orphanCard = { ...review.find((c) => c.key === 'sess-orphan/o1')!, targets: [{ destinationId: 'orphan.tiktok', approvable: true }] } as unknown as ReviewCard;
  assert.deepEqual(batchFrom([orphanCard], { 'sess-orphan/o1': ['orphan.tiktok'] }, words), []);
  // A cut rendered again after approval waits for a new approval.
  fs.writeFileSync(path.join(projects, 'sess-cooking', 'edits', 'c3', 'speaker.mp4'), 'video sess-cooking/c3, rendered again');
  renders.set('sess-cooking/c3', sha('video sess-cooking/c3, rendered again'));
  assert.equal((await call<ReviewCard[]>('review')).body.find((c) => c.key === 'sess-cooking/c3')!.editorial.state, 'stale');
  await editorial('sess-cooking/c3');
});

test('batch approval goes to the chosen destinations only, each with its own status, and to two profiles one profile at a time', async () => {
  const review = (await call<ReviewCard[]>('review')).body;
  const words = Object.fromEntries(review.map((c) => [c.key, captions(c.key)]));
  const items = batchFrom(review, { 'sess-cooking/c1': ['cooking.tiktok'], 'sess-fitness/f1': ['fitness.instagram'], 'sess-orphan/o1': ['orphan.tiktok'] }, words);
  // The orphan's destination is not approvable, so it is not even sent.
  assert.deepEqual(items.map((i) => i.destinationIds).sort(), [['cooking.tiktok'], ['fitness.instagram']]);
  const got = (await call<{ results: ApprovalResult[]; outbox: OutboxView }>('approve', { items: [...items, { sessionId: 'sess-cooking', editId: 'c2', captions: captions('sess-cooking/c2'), destinationIds: ['cooking.youtube', 'fitness.instagram'] }] })).body;
  const result = (key: string, dest: string) => got.results.find((r) => r.key === key && r.destinationId === dest)!;
  assert.equal(result('sess-cooking/c1', 'cooking.tiktok').state, 'remotely-scheduled');
  assert.equal(result('sess-fitness/f1', 'fitness.instagram').state, 'processing');
  // One cut to two profiles' accounts: each profile's destination is sent on its own, at its own profile's time.
  assert.equal(result('sess-cooking/c2', 'cooking.youtube').state, 'remotely-scheduled');
  assert.equal(result('sess-cooking/c2', 'fitness.instagram').state, 'processing');
  assert.ok(got.results.every((r) => r.ok), JSON.stringify(got.results));
  // Each upload to its own account and file; YouTube was not chosen for c1, so it was not sent.
  assert.deepEqual(fake.uploads.map((u) => [u.fields.user![0], u.fields['platform[]']![0], u.videoSha]).sort(), [
    ['up-cooking', 'tiktok', renders.get('sess-cooking/c1')],
    ['up-cooking', 'youtube', renders.get('sess-cooking/c2')],
    ['up-fitness', 'instagram', renders.get('sess-cooking/c2')],
    ['up-fitness', 'instagram', renders.get('sess-fitness/f1')],
  ].sort());
  // The outbox shows the local / provider split, and no request ids outside the diagnostics.
  const parts = splitOutbox(got.outbox.rows);
  assert.equal(parts.provider.length, 4);
  assert.ok(!JSON.stringify(got.outbox.rows).includes('Idempotency') && !JSON.stringify(got.outbox.rows).includes('idempotencyKey'));
  const diag = (await call<{ requests: { idempotencyKey: string; platform: string }[] }>('diagnostics')).body;
  assert.equal(diag.requests.filter((r) => r.idempotencyKey).length, 4);
});

test('stopping this computer and cancelling what Upload-Post holds are separate, and the pause never claims everything stopped', async () => {
  const paused = (await call<StopState>('dispatch', { paused: true })).body;
  assert.equal(paused.paused, true);
  assert.equal(paused.everythingStopped, false);
  assert.ok(paused.remote >= 1);
  assert.match(paused.label, /does not stop them/);
  // While paused, an approval waits here and makes no request.
  const before = fake.uploads.length;
  const got = (await call<{ results: ApprovalResult[] }>('approve', { items: [{ sessionId: 'sess-cooking', editId: 'c3', captions: captions('sess-cooking/c3'), destinationIds: ['cooking.youtube'] }] })).body;
  assert.equal(got.results[0]!.state, 'ready');
  assert.equal(fake.uploads.length, before);
  const outbox = (await call<OutboxView>('outbox')).body;
  assert.equal(splitOutbox(outbox.rows).local.length, 1);

  // Cancelling needs saying so, and only touches what Upload-Post holds.
  assert.equal((await call('cancel-remote', {})).status, 400);
  const cancelled = (await call<{ reports: { key: string; ok: boolean; state: string }[] }>('cancel-remote', { confirm: true, profileId: 'cooking' })).body;
  assert.deepEqual(cancelled.reports.map((r) => [r.key, r.ok, r.state]).sort(), [['sess-cooking/c1', true, 'cancelled'], ['sess-cooking/c2', true, 'cancelled']]);
  assert.equal(fake.jobs.find((j) => j.externalId.startsWith('sess-cooking/c1#'))!.state, 'cancelled');
  assert.ok(fake.jobs.filter((j) => j.externalId.startsWith('sess-fitness/')).every((j) => j.state !== 'cancelled'));
  const after = (await call<OutboxView>('outbox')).body;
  assert.equal(after.stop.paused, true, 'cancelling did not change the pause');
  assert.equal(splitOutbox(after.rows).local.length, 1, 'cancelling at the provider did not touch what is waiting here');

  const resumed = (await call<StopState>('dispatch', { paused: false })).body;
  assert.equal(resumed.paused, false);
});

test('a refused key is lifted by the Try again tap on the held item, and the label never says sending is on meanwhile', async () => {
  const before = fake.uploads.length;
  fake.uploadScript = ['auth-401'];
  const got = (await call<{ results: ApprovalResult[] }>('approve', { items: [{ sessionId: 'sess-cooking', editId: 'c2', captions: captions('sess-cooking/c2'), destinationIds: ['cooking.tiktok'], now: true }] })).body;
  assert.equal(got.results[0]!.state, 'blocked');
  assert.equal(fake.uploads.length, before + 1);
  const blocked = (await call<OutboxView>('outbox')).body;
  assert.ok(blocked.summary.authBlocked);
  assert.ok(blocked.stop.authBlocked);
  assert.doesNotMatch(blocked.stop.label, /^Sending/);
  assert.match(blocked.stop.label, /refused the API key/);
  const held = blocked.rows.find((r) => r.key === 'sess-cooking/c2' && r.platform === 'tiktok')!;

  // The key is fixed in .env; the creator taps Try again on that item, and it goes out now.
  const row = (await call<{ state: string }>('retry', { id: held.id })).body;
  assert.notEqual(row.state, 'ready', 'it was sent, not left ready behind a block nobody can lift');
  assert.equal(fake.uploads.length, before + 2);
  const after = (await call<OutboxView>('outbox')).body;
  assert.equal(after.summary.authBlocked, undefined);
});

test('a refused key found while only checking on posts holds no item, and the key-fixed action lifts it', async () => {
  // The reconciler's 401 blocks everything without holding any one item: nothing to tap Try again on.
  await (await publishing()).outbox.blockAuth('Upload-Post refused the API key while checking on a post.');
  const blocked = (await call<OutboxView>('outbox')).body;
  assert.ok(blocked.stop.authBlocked);
  assert.ok(!blocked.rows.some((r) => r.state === 'blocked' && r.hold?.reason === 'auth'));
  const lifted = (await call<OutboxView>('key-fixed', {})).body;
  assert.equal(lifted.summary.authBlocked, undefined);
  assert.equal(lifted.stop.authBlocked, undefined);
});
