/**
 * The five-profile no-write rehearsal: publishing for five profiles at once, against a stand-in Upload-Post,
 * with the faults that matter injected along the way. Nothing leaves the machine and nothing real is touched.
 *
 *   npx tsx scripts/publish-rehearsal.ts [--out <folder>]
 *
 * It makes a temporary projects folder (YAPPED_PROJECTS), five shows each with its own Upload-Post profile
 * and accounts, and sessions with rendered Shorts. Work for all five is interleaved through the same code the
 * studio uses (approve, the dispatcher, the reconciler, discovery, stop and cancel), while the stand-in:
 *
 *   - accepts a request and then the answer is lost (a local timeout),
 *   - fails one destination of a Short and takes the other,
 *   - answers with empty results,
 *   - refuses the API key,
 *   - rate-limits,
 *   - shows a renamed handle on the same account,
 *   - shows a different account behind a destination,
 *   - and the engine "restarts" mid-flight: a request reaches the stand-in, then a fresh store and
 *     dispatcher on the same folder pick the work up from the records alone.
 *
 * At the end it checks every request the stand-in received: each went to the account of the profile whose
 * Short it was, with that Short's own file, and no destination ever had two live jobs or two posts. It writes
 * report.json and report.md to the output folder (by default lab/runs/publish-rehearsal/<time>/, which git
 * ignores) and exits non-zero if any check failed.
 *
 * The restart is emulated inside one process: the record is left as a crash would leave it (claimed, its
 * request made, no answer written) and its claim is marked as a previous boot's, which is exactly what a new
 * process sees. A real second process was not used.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OutboxItem } from '@yapped/shared';
import { FakeUploadPost } from '../test/fake-upload-post.js';

const argOut = process.argv.indexOf('--out');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(argOut > -1 ? process.argv[argOut + 1]! : path.join(here, '..', '..', 'lab', 'runs', 'publish-rehearsal', stamp));

// ---------- A world of its own ----------

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-rehearsal-'));
const projects = path.join(root, 'projects');
const channelsDir = path.join(root, 'channels');
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = channelsDir;
process.env.YAPPED_EDITING = path.join(root, 'editing');

// Any call that is not to the stand-in fails, and is counted.
let escaped = 0;
globalThis.fetch = (async (input: unknown) => {
  escaped += 1;
  throw new Error(`The rehearsal tried to reach the network: ${String(input)}`);
}) as typeof fetch;

const PROFILES = [
  { id: 'alpha', name: 'Alpha', platforms: ['tiktok', 'youtube'] },
  { id: 'bravo', name: 'Bravo', platforms: ['instagram', 'tiktok'] },
  { id: 'charlie', name: 'Charlie', platforms: ['youtube'] },
  { id: 'delta', name: 'Delta', platforms: ['tiktok', 'facebook'] },
  { id: 'echo', name: 'Echo', platforms: ['youtube', 'instagram'] },
] as const;
const up = (id: string) => `up-${id}`;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

fs.mkdirSync(channelsDir, { recursive: true });
const renders = new Map<string, string>();
for (const p of PROFILES) {
  fs.writeFileSync(path.join(channelsDir, `${p.id}.json`), JSON.stringify({ name: p.name, posting: { profile: up(p.id), platforms: p.platforms, times: ['09:00', '13:00', '19:00'], tiktokPrivacy: '' } }, null, 2));
  const dir = path.join(projects, `sess-${p.id}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ channel: p.id }));
  for (const edit of ['e1', 'e2', 'e3']) {
    fs.mkdirSync(path.join(dir, 'edits', edit), { recursive: true });
    fs.writeFileSync(path.join(dir, 'edits', `${edit}.json`), JSON.stringify({ id: edit, title: `${p.name} ${edit}`, cuts: [], captions: [{ text: 'is a hot dog a sandwich', speaker: 'creator' }, { text: 'no', speaker: 'cohost' }] }));
    const bytes = `rendered video of sess-${p.id}/${edit}`;
    fs.writeFileSync(path.join(dir, 'edits', edit, 'speaker.mp4'), bytes);
    renders.set(`sess-${p.id}/${edit}`, sha(bytes));
  }
}

const { approve, upload } = await import('../src/posting.js');
const { openPublishing, publishing, publishingDir } = await import('../src/publish/service.js');
const { dispatchOne, reconcileOne, tick } = await import('../src/publish/dispatch.js');
const { discover } = await import('../src/publish/discovery.js');
const { cancelRemote, setDispatch, stopState } = await import('../src/publish/control.js');
const { OWNER } = await import('../src/publish/store.js');
// Set after the engine has read any .env: the rehearsal's key is a made-up one, and only the stand-in sees it.
process.env.UPLOAD_POST_API_KEY = 'rehearsal-key';
process.env.YAPPED_TIMEZONE = 'America/New_York';

// The stand-in's clock can be moved on; so can the second dispatcher's.
let skew = 0;
const clock = () => Date.now() + skew;
const fake = new FakeUploadPost(clock);
for (const p of PROFILES)
  fake.users.push({ username: up(p.id), social_accounts: Object.fromEntries(p.platforms.map((pl) => [pl, { id: `${pl}-${p.id}-1`, username: `${p.id}_${pl}`, display_name: `${p.name} on ${pl}` }])) });

// ---------- Recording what happened ----------

interface Check {
  phase: string;
  name: string;
  ok: boolean;
  detail: string;
}
const checks: Check[] = [];
let phase = '';
const check = (name: string, ok: boolean, detail = '') => {
  checks.push({ phase, name, ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} [${phase}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const captions = (key: string) => ({ caption: `${key} caption #ai`, youtubeTitle: `${key}???`, youtubeDescription: `${key} #shorts` });
const fileOf = (rel: string) => path.join(projects, ...rel.split('/'));
const instance = () => {
  const pub = openPublishing(publishingDir(), { now: clock });
  return { pub, deps: { doFetch: fake.fetch, apiKey: 'rehearsal-key', profiles: pub.profiles, upload, fileOf } };
};
let B = instance();
const itemsOf = async (key: string) => (await B.pub.outbox.list()).items.filter((i) => i.plan.key === key);
const itemOf = async (key: string, platform: string) => (await itemsOf(key)).find((i) => i.plan.platform === platform && i.state !== 'cancelled')!;
const uploadsTo = (user: string, platform?: string) => fake.uploads.filter((u) => u.fields.user?.[0] === user && (!platform || u.fields['platform[]']?.[0] === platform));
const jobsFor = (item: OutboxItem) => fake.jobs.filter((j) => j.externalId === item.submission?.externalId);

// ---------- 0. Profiles, and what Upload-Post says is behind them ----------

phase = '0 setup';
await publishing();
// The engine always has a main show; here it has no Upload-Post profile, so it is a sixth profile with nothing behind it.
const ours = (profileId: string) => PROFILES.some((p) => p.id === profileId);
const destinations = await B.pub.profiles.destinations();
const mine = destinations.filter((d) => ours(d.profileId));
check('five profiles, each with its own destinations', PROFILES.every((p) => mine.filter((d) => d.profileId === p.id).map((d) => d.platform).sort().join() === [...p.platforms].sort().join()), `${mine.length} destinations`);
check('before discovery nothing is called connected', destinations.every((d) => (ours(d.profileId) ? d.health.state === 'unverified' : d.health.state === 'unconfigured') && !d.accountId));
const first = await discover({ profiles: B.pub.profiles, outbox: B.pub.outbox, apiKey: 'rehearsal-key', doFetch: fake.fetch, now: clock }, { record: true });
check(
  'read-only discovery found every account, and wrote nothing to the provider',
  first.ok && first.destinations.filter((d) => ours(d.profileId)).every((d) => d.after === 'connected' && d.accountId) && fake.sent.every((s) => s.method === 'GET'),
);
check('a show with no Upload-Post profile stays "not connected" after discovery', first.destinations.filter((d) => !ours(d.profileId)).every((d) => d.after === 'unconfigured'));

// ---------- 1. One Short per profile, interleaved, with a fault on almost every one ----------

phase = '1 first round';
// Destinations are sent in name order: alpha.tiktok, alpha.youtube; bravo.instagram, bravo.tiktok; ...
fake.uploadScript = ['accept-then-lose-answer', 'accept'];
await approve({ sessionId: 'sess-alpha', editId: 'e1', captions: captions('sess-alpha/e1'), now: true }, fake.fetch);
fake.uploadScript = ['empty-200', 'accept'];
await approve({ sessionId: 'sess-bravo', editId: 'e1', captions: captions('sess-bravo/e1'), now: true }, fake.fetch);
fake.uploadScript = ['accept'];
await approve({ sessionId: 'sess-charlie', editId: 'e1', captions: captions('sess-charlie/e1'), now: true }, fake.fetch);
fake.uploadScript = ['reject-400', 'accept'];
await approve({ sessionId: 'sess-delta', editId: 'e1', captions: captions('sess-delta/e1'), now: true }, fake.fetch);
fake.uploadScript = ['rate-429'];
const sentBeforeEcho = fake.uploads.length;
await approve({ sessionId: 'sess-echo', editId: 'e1', captions: captions('sess-echo/e1'), now: true }, fake.fetch);

const lost = await itemOf('sess-alpha/e1', 'tiktok');
check('accepted then the answer was lost: outcome unknown, never "posted" and never "failed"', lost.state === 'outcome-unknown', lost.state);
check('the lost answer still made exactly one job at the provider', jobsFor(lost).length === 1);
const empty = await itemOf('sess-bravo/e1', 'instagram');
check('an empty reply is not a post', empty.state === 'outcome-unknown', empty.state);
const partial = await itemOf('sess-delta/e1', 'facebook');
check('a partial failure: Facebook failed for sure, TikTok went on', partial.state === 'failed' && partial.failure?.definite === true && (await itemOf('sess-delta/e1', 'tiktok')).state === 'processing');
const limited = await itemOf('sess-echo/e1', 'instagram');
const control1 = await B.pub.outbox.control();
check('a rate limit waits as long as asked, for all sending', limited.state === 'ready' && !!limited.nextAttemptAt && !!control1.notBefore);
check('the second Echo destination was not sent into the rate limit', fake.uploads.length === sentBeforeEcho + 1 && (await itemOf('sess-echo/e1', 'youtube')).state === 'ready');

// ---------- 2. Later: find out before sending again ----------

phase = '2 reconcile';
skew = 3 * 60_000;
B = instance();
const lostAfter = await reconcileOne(B.pub.outbox, lost.plan.id, B.deps, { force: true });
check('the lost answer is found at the provider by our request id, not sent again', !!lostAfter && ['processing', 'published'].includes(lostAfter.state) && jobsFor(lost).length === 1, lostAfter?.state);
const emptyAfter = await reconcileOne(B.pub.outbox, empty.plan.id, B.deps, { force: true });
const emptyUploads = fake.uploads.filter((u) => u.fields.external_id?.[0] === empty.submission!.externalId);
check(
  'with no trace inside the 24-hour window, the empty one is sent again under the same key',
  !!emptyAfter && emptyUploads.length === 2 && emptyUploads[0]!.headers['Idempotency-Key'] === emptyUploads[1]!.headers['Idempotency-Key'] && jobsFor(empty).length === 1,
  emptyAfter?.state,
);
for (const platform of ['instagram', 'youtube']) await dispatchOne(B.pub.outbox, (await itemOf('sess-echo/e1', platform)).plan.id, B.deps);
const echoIg = fake.uploads.filter((u) => u.fields.external_id?.[0] === limited.submission!.externalId);
check('after the wait the rate-limited one goes again under the same ids', echoIg.length === 2 && echoIg[0]!.headers['Idempotency-Key'] === echoIg[1]!.headers['Idempotency-Key'] && jobsFor(limited).length === 1);

phase = '3 partial retry';
let before = fake.uploads.length;
await approve({ sessionId: 'sess-delta', editId: 'e1', captions: captions('sess-delta/e1'), now: true }, fake.fetch);
await dispatchOne(B.pub.outbox, partial.plan.id, B.deps);
const retried = fake.uploads.slice(before);
check(
  'approving again sends only the destination that failed, under a new submission',
  retried.length === 1 && retried[0]!.fields['platform[]']![0] === 'facebook' && /-2$/.test(retried[0]!.headers['Idempotency-Key']!),
  retried.map((u) => u.fields['platform[]']![0]).join(','),
);

// ---------- 4. A refused key stops everything after one request ----------

phase = '4 auth';
await B.pub.outbox.setPaused(true);
await approve({ sessionId: 'sess-charlie', editId: 'e2', captions: captions('sess-charlie/e2'), now: true }, fake.fetch);
await approve({ sessionId: 'sess-delta', editId: 'e2', captions: captions('sess-delta/e2'), now: true }, fake.fetch);
await B.pub.outbox.setPaused(false);
fake.uploadScript = ['auth-401'];
before = fake.uploads.length;
const charlie2 = await itemOf('sess-charlie/e2', 'youtube');
await dispatchOne(B.pub.outbox, charlie2.plan.id, B.deps);
for (const i of await itemsOf('sess-delta/e2')) await dispatchOne(B.pub.outbox, i.plan.id, B.deps);
check('one refused key, one request: nothing else is tried', fake.uploads.length === before + 1 && !!(await B.pub.outbox.control()).authBlocked);
check('the other profile’s work waits, unsent', (await itemsOf('sess-delta/e2')).every((i) => i.state === 'ready'));
// A person fixes the key and taps the item's Try again, which is what lifts the block.
await B.pub.outbox.retry(charlie2.plan.id, 'Key fixed.');
check('trying the held item again lifts the refused-key block', !(await B.pub.outbox.control()).authBlocked);
await dispatchOne(B.pub.outbox, charlie2.plan.id, B.deps);
for (const i of await itemsOf('sess-delta/e2')) await dispatchOne(B.pub.outbox, i.plan.id, B.deps);
check('after the fix each is sent once, to its own account', uploadsTo(up('charlie')).filter((u) => u.fields.external_id?.[0] === charlie2.submission!.externalId).length === 2 && uploadsTo(up('delta')).filter((u) => u.fields.external_id?.[0]?.startsWith('sess-delta/e2')).length === 2);

// ---------- 5. A renamed handle is the same account ----------

phase = '5 renamed handle';
(fake.users.find((u) => u.username === up('alpha'))!.social_accounts.tiktok as { username: string }).username = 'alpha_renamed';
const renamed = await discover({ profiles: B.pub.profiles, outbox: B.pub.outbox, apiKey: 'rehearsal-key', doFetch: fake.fetch, now: clock }, { record: true });
const alphaTt = renamed.destinations.find((d) => d.id === 'alpha.tiktok')!;
check('the same account id under a new handle is a rename, and holds nothing', alphaTt.change === 'renamed' && alphaTt.held.length === 0, alphaTt.change);
await B.pub.outbox.setPaused(true);
await approve({ sessionId: 'sess-alpha', editId: 'e2', captions: captions('sess-alpha/e2'), now: true }, fake.fetch);
await B.pub.outbox.setPaused(false);
for (const i of await itemsOf('sess-alpha/e2')) await dispatchOne(B.pub.outbox, i.plan.id, B.deps);
check('after the rename Alpha still posts to its own account', (await itemOf('sess-alpha/e2', 'tiktok')).binding!.handle === 'alpha_renamed' && uploadsTo(up('alpha'), 'tiktok').some((u) => u.fields.external_id?.[0]?.startsWith('sess-alpha/e2')));

// ---------- 6. Stop sending, a replaced account, and cancelling what the provider holds ----------

phase = '6 stop and replaced account';
await approve({ sessionId: 'sess-bravo', editId: 'e2', captions: captions('sess-bravo/e2') }, fake.fetch);
for (const i of await itemsOf('sess-bravo/e2')) await dispatchOne(B.pub.outbox, i.plan.id, B.deps);
check('Bravo’s scheduled Short is held by the provider on both destinations', (await itemsOf('sess-bravo/e2')).every((i) => i.state === 'remotely-scheduled'));
const stop = await setDispatch(B.pub.outbox, true);
check('a local pause never says everything is stopped while the provider holds work', stop.paused && stop.remote >= 2 && !stop.everythingStopped && /does not stop them/.test(stop.label), stop.label);
await approve({ sessionId: 'sess-bravo', editId: 'e3', captions: captions('sess-bravo/e3'), now: true }, fake.fetch);
check('while paused, a new approval waits here', (await itemsOf('sess-bravo/e3')).every((i) => i.state === 'ready'));
const replacedAt = fake.uploads.length;
fake.users.find((u) => u.username === up('bravo'))!.social_accounts.tiktok = { id: 'tiktok-someone-else', username: 'someone_else' };
const swapped = await discover({ profiles: B.pub.profiles, outbox: B.pub.outbox, apiKey: 'rehearsal-key', doFetch: fake.fetch, now: clock }, { record: true });
const bravoTt = swapped.destinations.find((d) => d.id === 'bravo.tiktok')!;
const e2tt = await itemOf('sess-bravo/e2', 'tiktok');
const e3tt = await itemOf('sess-bravo/e3', 'tiktok');
check('a different account behind Bravo’s TikTok is a replacement', bravoTt.change === 'replaced', bravoTt.detail);
check('its waiting and provider-held work is held for a person', e2tt.state === 'blocked' && e2tt.hold?.reason === 'account-changed' && !!e2tt.hold.remoteJobId && e3tt.state === 'blocked' && e3tt.hold?.reason === 'account-changed');
await setDispatch(B.pub.outbox, false);
await tick(B.pub.outbox, B.deps);
check('after resuming, nothing went to the replaced account', uploadsTo(up('bravo'), 'tiktok').length === uploadsTo(up('bravo'), 'tiktok').filter((_, i, all) => fake.uploads.indexOf(all[i]!) < replacedAt).length);
const cancelled = await cancelRemote(B.pub.outbox, B.deps, { profileId: 'bravo', ids: [e2tt.plan.id] });
check('cancelling at the provider is its own step, and only its answer counts', cancelled.length === 1 && cancelled[0]!.ok && fake.jobs.find((j) => j.externalId === e2tt.submission!.externalId)!.state === 'cancelled', cancelled[0]?.detail);
check('the cancel touched only what was asked', (await itemOf('sess-bravo/e2', 'instagram')).state === 'remotely-scheduled');

// ---------- 7. A restart mid-flight ----------

phase = '7 restart mid-flight';
await B.pub.outbox.setPaused(true);
await approve({ sessionId: 'sess-echo', editId: 'e2', captions: captions('sess-echo/e2'), now: true }, fake.fetch);
await B.pub.outbox.setPaused(false);
const inFlight = await itemOf('sess-echo/e2', 'youtube');
const claimed = (await B.pub.outbox.claim(inFlight.plan.id))!;
const ids = claimed.submission!;
// The request reaches the provider...
await upload(
  { platforms: ['youtube'], captions: { caption: claimed.plan.metadata.caption, youtubeTitle: claimed.plan.metadata.title, youtubeDescription: claimed.plan.metadata.description } },
  fileOf(claimed.plan.asset.path!),
  { apiKey: 'rehearsal-key', profile: claimed.binding!.uploadPostProfile, platforms: [], times: [] },
  { idempotencyKey: ids.idempotencyKey, clientRequestId: ids.clientRequestId, externalId: ids.externalId },
  fake.fetch,
);
// ...and the engine stops before writing the answer down. A new process sees a claim from an earlier boot.
await B.pub.store.update<OutboxItem>(`outbox/${inFlight.plan.id}.json`, (item) => ({ ...item!, claim: { ...item!.claim!, owner: `${process.pid}:an-earlier-boot` } }));
check('the crash left it claimed, with its ids written down before the request', (await B.pub.outbox.get(inFlight.plan.id))!.state === 'submitting' && OWNER !== `${process.pid}:an-earlier-boot`);
skew += 60_000;
const C = instance();
await tick(C.pub.outbox, C.deps);
const recovered = (await C.pub.outbox.get(inFlight.plan.id))!;
check('a fresh store and dispatcher find it at the provider instead of sending it again', ['processing', 'published'].includes(recovered.state) && jobsFor(inFlight).length === 1 && fake.uploads.filter((u) => u.fields.external_id?.[0] === ids.externalId).length === 1, recovered.state);
check('the other destination of that Short was sent once by the new dispatcher', fake.uploads.filter((u) => u.fields.external_id?.[0]?.startsWith('sess-echo/e2') && u.fields['platform[]']![0] === 'instagram').length === 1);

// ---------- 8. Settle, then check every request the provider received ----------

phase = '8 settle';
skew += 10 * 60_000;
for (let round = 0; round < 4; round++) {
  fake.publishDue();
  const { items } = await C.pub.outbox.list();
  for (const i of items) if (['outcome-unknown', 'processing', 'remotely-scheduled', 'submitting'].includes(i.state)) await reconcileOne(C.pub.outbox, i.plan.id, C.deps, { force: true });
  await tick(C.pub.outbox, C.deps);
}
const { items: finalItems, corrupt } = await C.pub.outbox.list();
check('no record is unreadable', corrupt.length === 0);
check('nothing was left mid-send', finalItems.every((i) => i.state !== 'submitting'));

phase = '9 identity and duplicates';
const crossings: string[] = [];
for (const u of fake.uploads) {
  const [key, planId] = (u.fields.external_id?.[0] ?? '').split('#');
  const owner = PROFILES.find((p) => key?.startsWith(`sess-${p.id}/`));
  const item = finalItems.find((i) => i.plan.id === planId);
  const platform = u.fields['platform[]']?.[0] ?? '';
  const wrong = [
    !owner && 'no owner',
    owner && u.fields.user?.[0] !== up(owner.id) && `went to ${u.fields.user?.[0]}`,
    owner && !(owner.platforms as readonly string[]).includes(platform) && `platform ${platform}`,
    u.videoSha !== renders.get(key ?? '') && 'another Short’s file',
    !item && 'no outbox item',
    item && owner && item.plan.profileId !== owner.id && `plan for ${item.plan.profileId}`,
    item && item.binding?.uploadPostProfile !== u.fields.user?.[0] && 'binding differs from the request',
    (u.fields['platform[]']?.length ?? 0) !== 1 && 'more than one platform in one request',
  ].filter(Boolean);
  if (wrong.length) crossings.push(`${u.fields.external_id?.[0]}: ${wrong.join(', ')}`);
}
check('no request crossed identities: account, platform, file and plan all belong to one profile', crossings.length === 0, crossings.slice(0, 5).join('; '));
const live = new Map<string, number>();
const posted = new Map<string, number>();
for (const j of fake.jobs) {
  if (j.state !== 'failed' && j.state !== 'cancelled') live.set(j.externalId, (live.get(j.externalId) ?? 0) + 1);
  if (j.state === 'published') {
    const k = `${j.externalId.split('#')[0]}|${j.user}|${j.platform}`;
    posted.set(k, (posted.get(k) ?? 0) + 1);
  }
}
const doubleLive = [...live].filter(([, n]) => n > 1);
const doublePosted = [...posted].filter(([, n]) => n > 1);
check('no destination ever had two live jobs', doubleLive.length === 0, doubleLive.map(([k]) => k).join(', '));
check('no Short was posted twice to one account', doublePosted.length === 0, doublePosted.map(([k]) => k).join(', '));
const keyJobs = new Map<string, Set<string>>();
for (const u of fake.uploads) {
  const job = fake.jobs.find((j) => j.ourRequestId === u.fields.request_id?.[0]);
  if (job) (keyJobs.get(u.headers['Idempotency-Key']!) ?? keyJobs.set(u.headers['Idempotency-Key']!, new Set()).get(u.headers['Idempotency-Key']!)!).add(job.jobId);
}
check('every idempotency key made at most one job', [...keyJobs.values()].every((s) => s.size <= 1));
check('nothing reached the network: every request went to the stand-in', escaped === 0 && fake.sent.every((s) => s.url.startsWith('https://api.upload-post.com/')));

// ---------- The report ----------

const byState: Record<string, number> = {};
for (const i of finalItems) byState[i.state] = (byState[i.state] ?? 0) + 1;
const perProfile = PROFILES.map((p) => ({
  profile: p.id,
  uploadPostProfile: up(p.id),
  requests: uploadsTo(up(p.id)).length,
  items: finalItems.filter((i) => i.plan.profileId === p.id).map((i) => ({ key: i.plan.key, platform: i.plan.platform, state: i.state, submissions: i.submission?.n ?? 0, attempts: i.attempts.length, ...(i.hold ? { hold: i.hold.reason } : {}) })),
}));
const failed = checks.filter((c) => !c.ok);
const report = {
  at: new Date().toISOString(),
  ok: failed.length === 0,
  evidence: 'tested with fixtures/replays: a stand-in Upload-Post in this process; no real provider, account or network was used',
  restart: 'emulated in one process: the record left as a crash leaves it, its claim marked as an earlier boot, then a fresh store and dispatcher on the same folder',
  projects: root,
  checks,
  totals: { checks: checks.length, failed: failed.length, providerRequests: fake.sent.length, uploads: fake.uploads.length, jobs: fake.jobs.length, outboxItems: finalItems.length, byState },
  perProfile,
  discovery: { first: first.destinations.map((d) => ({ id: d.id, change: d.change })), renamed: alphaTt, replaced: bravoTt },
};
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
const md = [
  '# Five-profile publishing rehearsal',
  '',
  `${report.at}. ${report.ok ? 'Every check passed.' : `${failed.length} of ${checks.length} checks failed.`}`,
  '',
  `Evidence: ${report.evidence}. Restart: ${report.restart}.`,
  '',
  `Requests to the stand-in: ${fake.sent.length} (${fake.uploads.length} uploads, ${fake.jobs.length} jobs made). Outbox items: ${finalItems.length} (${Object.entries(byState).map(([s, n]) => `${n} ${s}`).join(', ')}).`,
  '',
  '| Phase | Check | Result | Detail |',
  '| --- | --- | --- | --- |',
  ...checks.map((c) => `| ${c.phase} | ${c.name} | ${c.ok ? 'pass' : '**FAIL**'} | ${c.detail.replace(/\|/g, '/')} |`),
  '',
  '## Per profile',
  '',
  ...perProfile.flatMap((p) => [`- **${p.profile}** (${p.uploadPostProfile}): ${p.requests} uploads; ${p.items.map((i) => `${i.key} ${i.platform} ${i.state}${i.hold ? ` (${i.hold})` : ''}`).join('; ')}`]),
  '',
].join('\n');
fs.writeFileSync(path.join(outDir, 'report.md'), md);
console.log(`\n${report.ok ? 'PASS' : 'FAIL'}: ${checks.length - failed.length}/${checks.length} checks. Report: ${outDir}`);
process.exit(report.ok ? 0 : 1);
