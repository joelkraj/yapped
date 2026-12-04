/**
 * M3 exit evidence, the parts the five-profile rehearsal (publish-rehearsal.ts) does not cover: an
 * unknown profile, a show with no profile, a legacy posts file carried over, and what the Publishing
 * tab's API says about profiles that are not connected. Against the stand-in Upload-Post, through the
 * Publishing routes on a local server listening on port 0, in a folder of its own. Nothing leaves the
 * machine and nothing real is written: the real posts file is only ever read, into a copy.
 *
 *   npx tsx scripts/evidence-publish.ts --out <folder> [--work <scratch folder>]
 *
 * Writes report.json, report.md and the API answers it read (profiles before and after discovery, the
 * outbox) to the output folder, and exits non-zero if any check failed.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { OutboxView, ProfileView } from '@yapped/shared';
import { FakeUploadPost } from '../test/fake-upload-post.js';

const arg = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > -1 ? process.argv[at + 1] : undefined;
};
const outDir = path.resolve(arg('--out') ?? path.join(os.tmpdir(), `yapped-evidence-publish-${Date.now()}`));
const root = fs.mkdtempSync(path.join(arg('--work') ?? os.tmpdir(), 'evidence-publish-'));
const projects = path.join(root, 'projects');
const channelsDir = path.join(root, 'channels');
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = channelsDir;
process.env.YAPPED_EDITING = path.join(root, 'editing');
process.env.YAPPED_TIMEZONE = 'America/New_York';
// A key set in this computer's own environment must never reach a real Upload-Post from here.
delete process.env.UPLOAD_POST_API_KEY;

let escaped = 0;
globalThis.fetch = (async (input: unknown) => {
  escaped += 1;
  throw new Error(`The evidence run tried to reach the network: ${String(input)}`);
}) as typeof fetch;

const PROFILES = [
  { id: 'alpha', platforms: ['tiktok', 'youtube'] },
  { id: 'bravo', platforms: ['instagram', 'tiktok'] },
  { id: 'charlie', platforms: ['youtube'] },
  { id: 'delta', platforms: ['tiktok', 'facebook'] },
  { id: 'echo', platforms: ['youtube', 'instagram'] },
] as const;
const up = (id: string) => `up-${id}`;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

fs.mkdirSync(channelsDir, { recursive: true });
const channel = (id: string, body: object) => fs.writeFileSync(path.join(channelsDir, `${id}.json`), JSON.stringify(body, null, 2));
for (const p of PROFILES) channel(p.id, { name: p.id[0]!.toUpperCase() + p.id.slice(1), posting: { profile: up(p.id), platforms: p.platforms, times: ['09:00', '19:00'], tiktokPrivacy: '' } });
// Main is given an Upload-Post profile of its own here, so a fall-back to main would be a request to up-main, and seen.
channel('main', { name: 'Main', posting: { profile: up('main'), platforms: ['tiktok'], times: ['09:00'], tiktokPrivacy: '' } });
// A show with no Upload-Post profile: it must read as not connected, and hold what is approved for it.
channel('nokey', { name: 'No key', posting: { platforms: ['tiktok'], times: [], tiktokPrivacy: '' } });

function session(id: string, info: object | null, edit = 'e1') {
  const dir = path.join(projects, id);
  fs.mkdirSync(path.join(dir, 'edits', edit), { recursive: true });
  if (info) fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(info));
  fs.writeFileSync(path.join(dir, 'edits', `${edit}.json`), JSON.stringify({ id: edit, title: `${id} ${edit}`, cuts: [], captions: [{ text: 'is a hot dog a sandwich', speaker: 'creator' }] }));
  fs.writeFileSync(path.join(dir, 'edits', edit, 'speaker.mp4'), `rendered video of ${id}/${edit}`);
}
for (const p of PROFILES) session(`sess-${p.id}`, { channel: p.id });
session('sess-zulu', { channel: 'zulu' });
session('sess-nokey', { channel: 'nokey' });

// ---------- A legacy posts file, as the old code wrote it ----------

const legacy = {
  'old-1/e1': { key: 'old-1/e1', channel: 'alpha', sessionId: 'old-1', editId: 'e1', title: 'Old posted', status: 'posted', platforms: ['tiktok', 'youtube'], jobId: 'job-old-1', requestId: 'req-old-1', updatedAt: '2026-11-20T15:00:00.000Z', postedAt: '2026-11-20T15:01:00.000Z', results: { tiktok: { ok: true, url: 'https://example.invalid/tt/1' }, youtube: { ok: false, error: 'quota' } }, metricsAt: '2026-11-21T00:00:00.000Z', metrics: { tiktok: { views: 120 } } },
  'old-2/e1': { key: 'old-2/e1', channel: 'bravo', sessionId: 'old-2', editId: 'e1', title: 'Old scheduled', status: 'scheduled', platforms: ['instagram'], jobId: 'job-old-2', at: '2026-12-10T14:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z' },
  'old-3/e1': { key: 'old-3/e1', channel: 'charlie', sessionId: 'old-3', editId: 'e1', title: 'Old still posting', status: 'posting', platforms: ['youtube'], requestId: 'req-old-3', updatedAt: '2026-11-30T10:00:00.000Z' },
  'old-4/e1': { key: 'old-4/e1', channel: 'delta', sessionId: 'old-4', editId: 'e1', title: 'Old failed, ids lost', status: 'failed', platforms: ['tiktok'], error: 'timeout', updatedAt: '2026-11-29T10:00:00.000Z' },
  'old-5/e1': { key: 'old-5/e1', channel: 'echo', sessionId: 'old-5', editId: 'e1', title: 'Old skipped', status: 'skipped', platforms: ['youtube'], updatedAt: '2026-11-28T10:00:00.000Z' },
};
fs.mkdirSync(path.join(projects, '_posting'), { recursive: true });
const legacyText = JSON.stringify(legacy, null, 2);
fs.writeFileSync(path.join(projects, '_posting', 'posts.json'), legacyText);

const { approve } = await import('../src/posting.js');
const { handlePublishing } = await import('../src/publish/routes.js');
const { publishing, openPublishing } = await import('../src/publish/service.js');
const { migrateLegacyPosts } = await import('../src/publish/legacy.js');
const { tick } = await import('../src/publish/dispatch.js');
const { upload } = await import('../src/posting.js');
// Set after the engine has read any .env: a made-up key that only the stand-in ever sees.
process.env.UPLOAD_POST_API_KEY = 'evidence-key';

const fake = new FakeUploadPost();
for (const p of PROFILES) fake.users.push({ username: up(p.id), social_accounts: Object.fromEntries(p.platforms.map((pl) => [pl, { id: `${pl}-${p.id}-1`, username: `${p.id}_${pl}` }])) });
fake.users.push({ username: up('main'), social_accounts: { tiktok: { id: 'tiktok-main-1', username: 'main_tt' } } });
fake.users.push({ username: 'up-spare', social_accounts: {} });

const guard = { token: 'evidence', tooMany: () => false } as unknown as Parameters<typeof handlePublishing>[3];
const deps = { doFetch: fake.fetch, apiKey: () => 'evidence-key', now: Date.now };
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  handlePublishing(req, res, url, guard, deps)
    .then((answered) => void (answered || res.writeHead(404).end()))
    .catch((err: Error & { status?: number }) => {
      res.writeHead(err.status ?? 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    });
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
// Through Node's http module: the global fetch is the trap above.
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
fs.mkdirSync(outDir, { recursive: true });
const save = (name: string, body: unknown) => fs.writeFileSync(path.join(outDir, name), JSON.stringify(body, null, 2));
const captions = (key: string) => ({ caption: `${key} caption`, youtubeTitle: `${key} title`, youtubeDescription: `${key} #shorts` });
const uploadsTo = (user: string) => fake.uploads.filter((u) => u.fields.user?.[0] === user);

// ---------- 1. What the Publishing tab is told before anything is checked ----------

phase = '1 unconfigured is visible';
const before = (await call<ProfileView[]>('profiles')).body;
save('api-profiles-before-discovery.json', before);
const nokey = before.find((p) => p.id === 'nokey');
check('a show with no Upload-Post profile is "unconfigured", and its destination says "Not connected"', nokey?.standing === 'unconfigured' && nokey.destinations.every((d) => /^Not connected/.test(d.healthLabel)), `${nokey?.standing}: ${nokey?.destinations.map((d) => d.healthLabel).join(' / ')}`);
check(
  'the five named profiles are "unverified", never "connected", before Upload-Post is asked',
  PROFILES.every((p) => {
    const v = before.find((x) => x.id === p.id);
    return v?.standing === 'unverified' && v.destinations.every((d) => !d.trusted && /^Unknown/.test(d.healthLabel));
  }),
  PROFILES.map((p) => `${p.id}=${before.find((x) => x.id === p.id)?.standing}`).join(', '),
);
check('reading the tab made no request to the provider', fake.sent.length === 0);

// ---------- 2. The legacy posts file ----------

phase = '2 legacy migration';
const outbox1 = (await call<OutboxView>('outbox')).body;
const pub = await publishing();
const { items: legacyItems } = await pub.outbox.list();
const stateOf = (key: string, platform: string) => legacyItems.find((i) => i.plan.key === key && i.plan.platform === platform);
check('each platform of each old post became its own item; the skipped one did not', legacyItems.length === 5 && !legacyItems.some((i) => i.plan.key === 'old-5/e1'), `${legacyItems.length} items`);
check(
  'each keeps the state its own evidence supports',
  stateOf('old-1/e1', 'tiktok')?.state === 'published' && stateOf('old-1/e1', 'youtube')?.state === 'failed' && stateOf('old-2/e1', 'instagram')?.state === 'remotely-scheduled' && stateOf('old-3/e1', 'youtube')?.state === 'outcome-unknown' && stateOf('old-4/e1', 'tiktok')?.state === 'outcome-unknown',
  legacyItems.map((i) => `${i.plan.key} ${i.plan.platform}=${i.state}`).join(', '),
);
check(
  'old job and request ids, idempotency keys and links survive',
  stateOf('old-1/e1', 'tiktok')?.provider?.jobId === 'job-old-1' && stateOf('old-1/e1', 'tiktok')?.provider?.requestId === 'req-old-1' && stateOf('old-1/e1', 'tiktok')?.submission?.idempotencyKey === 'yapped-old-1/e1-now' && stateOf('old-1/e1', 'tiktok')?.published?.url === 'https://example.invalid/tt/1' && stateOf('old-2/e1', 'instagram')?.provider?.jobId === 'job-old-2',
);
check('no account binding is invented for an old post: it stays unknown', legacyItems.every((i) => i.binding?.origin === 'legacy-unknown' && !i.binding.accountId));
check('nothing carried over is eligible to send', legacyItems.every((i) => i.state !== 'ready' && i.state !== 'submitting' && i.plan.origin === 'legacy'));
await tick(pub.outbox, { doFetch: fake.fetch, apiKey: 'evidence-key', profiles: pub.profiles, upload, fileOf: (rel) => path.join(projects, ...rel.split('/')) });
check('a dispatcher pass after migration uploads nothing', fake.uploads.length === 0, `${fake.uploads.length} uploads`);
check('the old file is left as it was', fs.readFileSync(path.join(projects, '_posting', 'posts.json'), 'utf8') === legacyText);
const again = await migrateLegacyPosts(openPublishing(path.join(projects, '_publishing')).outbox, path.join(projects, '_posting', 'posts.json'), { timezone: 'America/New_York' });
check('opening again does not migrate a second time', again.migrated === 0 && again.kept === 0, JSON.stringify(again));
save('api-outbox-after-migration.json', outbox1);

// The real posts file, read into a copy (never written): the same carry-over, counted.
const realPosts = 'C:/Users/Yeyian PC/yapped/projects/_posting/posts.json';
const real: Record<string, unknown> = {};
if (fs.existsSync(realPosts)) {
  const copyDir = path.join(root, 'real-copy');
  fs.mkdirSync(copyDir, { recursive: true });
  fs.copyFileSync(realPosts, path.join(copyDir, 'posts.json'));
  const realPub = openPublishing(path.join(copyDir, '_publishing'));
  const result = await migrateLegacyPosts(realPub.outbox, path.join(copyDir, 'posts.json'), { timezone: 'America/New_York' });
  const posts = JSON.parse(fs.readFileSync(path.join(copyDir, 'posts.json'), 'utf8')) as Record<string, { status: string; platforms?: string[] }>;
  const expected = Object.values(posts).filter((p) => p.status !== 'skipped').reduce((n, p) => n + (p.platforms?.length ?? 0), 0);
  const { items } = await realPub.outbox.list();
  const byState: Record<string, number> = {};
  for (const i of items) byState[i.state] = (byState[i.state] ?? 0) + 1;
  Object.assign(real, { posts: Object.keys(posts).length, byStatus: Object.values(posts).reduce<Record<string, number>>((m, p) => ((m[p.status] = (m[p.status] ?? 0) + 1), m), {}), migrated: result.migrated, itemsByState: byState });
  check('a read-only copy of the real posts file carries over the same way, nothing eligible to send', result.migrated === expected && items.every((i) => i.state !== 'ready' && i.state !== 'submitting'), JSON.stringify(real));
} else check('the real posts file is not on this computer (skipped)', true);

// ---------- 3. An unknown profile, and a show with no profile ----------

phase = '3 unknown profile';
const sentBefore = fake.uploads.length;
let unknownErr = '';
const ghost = await approve({ sessionId: 'sess-alpha', editId: 'e1', captions: captions('sess-alpha/e1'), profileId: 'nosuch', now: true }, fake.fetch).catch((err: Error) => ((unknownErr = err.message), null));
const ghostItems = (await pub.outbox.list()).items.filter((i) => i.plan.key === 'sess-alpha/e1');
check(
  'a named profile that does not exist holds the work, visibly, and sends nothing',
  fake.uploads.length === sentBefore && (ghost === null ? /nosuch/.test(unknownErr) : ghostItems.length > 0 && ghostItems.every((i) => i.state === 'blocked' && i.hold?.reason === 'unknown-profile')),
  ghost === null ? unknownErr : ghostItems.map((i) => `${i.plan.platform}=${i.state} (${i.hold?.detail})`).join('; '),
);
const zulu = await approve({ sessionId: 'sess-zulu', editId: 'e1', captions: captions('sess-zulu/e1'), now: true }, fake.fetch).catch((err: Error) => err.message);
const zuluItems = (await pub.outbox.list()).items.filter((i) => i.plan.key === 'sess-zulu/e1');
// Only the unknown-show answer counts: any other error (a missing edit, a bug) would say nothing about
// whether that path was reached. Refused with no record, or held visibly as an unknown profile: either
// way named for what it is, never counted as one when it is the other.
const zuluRefused = typeof zulu === 'string' && /The show "zulu" has no publishing profile/.test(zulu) && zuluItems.length === 0;
const zuluHeld = typeof zulu !== 'string' && zuluItems.length > 0 && zuluItems.every((i) => i.state === 'blocked' && i.hold?.reason === 'unknown-profile');
check(
  'a session of a show nobody set up is refused as an unknown show (no record kept), not routed to main',
  fake.uploads.length === sentBefore && uploadsTo(up('main')).length === 0 && (zuluRefused || zuluHeld),
  `${zuluRefused ? 'refused, nothing kept' : zuluHeld ? 'held as an unknown profile, not refused' : 'neither the unknown-show refusal nor a visible hold'}: ${typeof zulu === 'string' ? zulu : zuluItems.map((i) => `${i.plan.platform}=${i.state} (${i.hold?.detail})`).join('; ')}`,
);
const nokeyPost = await approve({ sessionId: 'sess-nokey', editId: 'e1', captions: captions('sess-nokey/e1'), now: true }, fake.fetch).catch((err: Error) => err.message);
const nokeyItems = (await pub.outbox.list()).items.filter((i) => i.plan.key === 'sess-nokey/e1');
// The same care here: an error is not a hold.
check('a show with no Upload-Post profile holds its Short visibly', fake.uploads.length === sentBefore && typeof nokeyPost !== 'string' && nokeyItems.length > 0 && nokeyItems.every((i) => i.state === 'blocked'), typeof nokeyPost === 'string' ? `refused, not held: ${nokeyPost}` : nokeyItems.map((i) => `${i.plan.platform}=${i.state}/${i.hold?.reason}`).join('; '));
const batch = (await call<{ results: { destinationId: string; ok: boolean; detail: string }[] }>('approve', { items: [{ sessionId: 'sess-alpha', editId: 'e1', captions: captions('sess-alpha/e1'), destinationIds: ['nosuch.tiktok'], now: true }] })).body;
check('the studio batch approve refuses an unknown destination and sends nothing', batch.results.every((r) => !r.ok) && fake.uploads.length === sentBefore, batch.results.map((r) => r.detail).join(' '));
check('nothing at all went to main', uploadsTo(up('main')).length === 0);

// ---------- 4. Discovery, then what the tab says ----------

phase = '4 discovery';
// Only what the dry run itself sent: exactly one request, and it is the read of the profiles.
const sentBeforeDry = fake.sent.length;
const dry = (await call<{ ok: boolean; recorded: boolean; destinations: { id: string; change: string }[]; unclaimed: string[] }>('discover', { record: false })).body;
const drySent = fake.sent.slice(sentBeforeDry).map((s) => `${s.method} ${s.url.replace('https://api.upload-post.com', '')}`);
check('a dry discovery reads (one GET) and records nothing', dry.ok && !dry.recorded && drySent.length === 1 && drySent[0] === 'GET /api/uploadposts/users', `sent: ${drySent.join(', ') || 'nothing'}; unclaimed: ${dry.unclaimed.join(', ')}`);
const stillUnverified = (await call<ProfileView[]>('profiles')).body;
check('after a dry run nothing reads as connected', stillUnverified.flatMap((p) => p.destinations).every((d) => !/^Connected/.test(d.healthLabel)));
await call('discover', { record: true });
const after = (await call<ProfileView[]>('profiles')).body;
save('api-profiles-after-discovery.json', after);
check('recorded discovery connects the five, each to its own account', PROFILES.every((p) => after.find((x) => x.id === p.id)?.destinations.every((d) => d.trusted && /^Connected/.test(d.healthLabel))), PROFILES.map((p) => `${p.id}=${after.find((x) => x.id === p.id)?.standing}`).join(', '));
check('the show with no Upload-Post profile is still visibly unconfigured', after.find((p) => p.id === 'nokey')?.standing === 'unconfigured');
check('nothing reached the network', escaped === 0 && fake.sent.every((s) => s.url.startsWith('https://api.upload-post.com/')));

server.close();
const failed = checks.filter((c) => !c.ok);
const report = {
  at: new Date().toISOString(),
  ok: failed.length === 0,
  evidence: 'tested with fixtures/replays: the Publishing routes on a local server, against a stand-in Upload-Post in this process; no real provider, account or network was used',
  projects: root,
  checks,
  realPostsCopy: real,
  providerRequests: fake.sent.map((s) => `${s.method} ${s.url.replace('https://api.upload-post.com', '')}`),
};
save('report.json', report);
fs.writeFileSync(
  path.join(outDir, 'report.md'),
  [
    '# Publishing evidence: unknown profile, legacy migration, unconfigured profiles',
    '',
    `${report.at}. ${report.ok ? 'Every check passed.' : `${failed.length} of ${checks.length} checks failed.`}`,
    '',
    `Evidence: ${report.evidence}.`,
    '',
    '| Phase | Check | Result | Detail |',
    '| --- | --- | --- | --- |',
    ...checks.map((c) => `| ${c.phase} | ${c.name} | ${c.ok ? 'pass' : '**FAIL**'} | ${c.detail.replace(/\|/g, '/')} |`),
    '',
  ].join('\n'),
);
console.log(`\n${report.ok ? 'PASS' : 'FAIL'}: ${checks.length - failed.length}/${checks.length} checks. Report: ${outDir}`);
process.exit(report.ok ? 0 : 1);
