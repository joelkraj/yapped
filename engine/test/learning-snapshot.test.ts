import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { MediaAsset, MetricSnapshot, MetricState, OutboxItem, OutboxState, PublishPlatform } from '@yapped/shared';
import { forbidNetwork } from './fake-upload-post.js';
import { handleLearning, learningSnapshot, type LearningDeps } from '../src/learning/routes.js';
import { flagsOf, type LearningSnapshot, type PublicationRow } from '../src/learning/model.js';
import { MEANINGS } from '../src/publish/metrics.js';
import { JsonStore } from '../src/publish/store.js';

/**
 * The learning snapshot over a fixture publishing record set: five profiles, every availability state a
 * number can be in, a copy of the one real test post as the old posts file carried it over, Joel's taste
 * files and Skips, and the session folders the Shorts came from. Nothing reaches the network and nothing
 * in the records is changed by reading them.
 */

forbidNetwork();

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-learning-'));
const projects = path.join(root, 'projects');
const publishing = path.join(projects, '_publishing');
const editing = path.join(root, 'editing');
after(() => fs.rmSync(root, { recursive: true, force: true }));

const NOW = Date.parse('2026-12-04T12:00:00.000Z');
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const ago = (hours: number) => iso(NOW - hours * HOUR);
const write = (rel: string, value: unknown) => {
  const file = path.join(projects, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
};

// ---------- Sessions ----------

const S_MAIN = '2026-11-20-10-00-00-aaaaaa';
const S_COOK = '2026-11-25-10-00-00-bbbbbb';
const S_FIT = '2026-11-28-10-00-00-cccccc';
const S_GAME = '2026-11-29-10-00-00-dddddd';
const S_TEST = '2026-11-15-18-08-40-f77276';

function session(id: string, o: { channel: string; persona?: string; deck?: { id: string; title: string; format: string; goal?: string }; production?: object; recordedSec?: number; timelineSec?: number; shorts: { id: string; title: string; rendered?: boolean; belowBar?: boolean; layout?: string; cuts?: [number, number][] }[] }) {
  write(`${id}/session.json`, { channel: o.channel, persona: o.persona ?? 'gremlin', creator: 'Joel' });
  if (o.deck) write(`${id}/deck/${o.deck.id}.json`, { ...o.deck, items: [] });
  if (o.production) write(`${id}/production.json`, o.production);
  if (o.recordedSec !== undefined) write(`${id}/capture-report.json`, { sessionId: id, wallDurationSec: o.recordedSec });
  if (o.timelineSec !== undefined) write(`${id}/timeline.json`, { version: 1, sessionId: id, durationSec: o.timelineSec });
  write(`${id}/produce.json`, { status: 'done', shorts: o.shorts.map((s) => ({ id: s.id, title: s.title, rendered: s.rendered ?? true, ...(s.belowBar ? { belowBar: true } : {}), layout: s.layout ?? 'studio' })) });
  for (const s of o.shorts)
    write(`${id}/edits/${s.id}.json`, { id: s.id, title: s.title, layout: s.layout ?? 'studio', cuts: (s.cuts ?? [[10, 40]]).map(([a, b]) => ({ startSec: a, endSec: b })), hook: { text: `${s.title} hook` } });
}

session(S_MAIN, {
  channel: 'main',
  deck: { id: 'mystery-b94d', title: 'Mystery $20 draft', format: 'blind-auction', goal: "things to bring to meet your partner's parents" },
  production: { v: 1, preset: 'produced-challenge', policy: { performance: 'directed', participation: 'active', knowledge: { creator: 'blind', cohost: 'blind' } }, briefId: 'br-1', deckId: 'mystery-b94d', brief: { promise: 'Two blind bidders', opening: 'The sword' } },
  recordedSec: 1800,
  shorts: [
    { id: 'sword', title: 'Is a samurai sword a good gift', cuts: [[12, 19], [30, 52]] },
    { id: 'fog', title: 'Fog machine for the parents', belowBar: true },
    { id: 'whole-game', title: 'The whole draft' },
    { id: 'unfinished', title: 'Never rendered', rendered: false },
  ],
});
session(S_COOK, {
  channel: 'cooking',
  deck: { id: 'soups', title: 'Is it soup', format: 'blind-ranking' },
  timelineSec: 3600,
  shorts: [
    { id: 'c3', title: 'Cereal is soup', cuts: [[0, 20]] },
    { id: 'c4', title: 'Chili is soup', cuts: [[0, 25]] },
    { id: 'c5', title: 'Ramen is soup', cuts: [[0, 60]] },
    { id: 'c6', title: 'Stew is soup', cuts: [[0, 70]] },
    { id: 'c1', title: 'Gazpacho is soup' },
    { id: 'c2', title: 'Pho is soup' },
  ],
});
session(S_FIT, { channel: 'fitness', deck: { id: 'lifts', title: 'Best lift', format: 'top-ten' }, shorts: [{ id: 'f1', title: 'Deadlift wins' }] });
session(S_GAME, { channel: 'gaming', shorts: [{ id: 'g1', title: 'Speedrun' }, { id: 'g2', title: 'Boss fight' }] });
session(S_TEST, { channel: 'main', deck: { id: 'twenty-q', title: '20 questions', format: 'twenty-questions' }, shorts: [{ id: 'thanos-pictures', title: 'Gremlin says Thanos can fly' }] });

// ---------- Publishing records ----------

const store = new JsonStore(publishing);
const profiles = [
  ['main', 'Main', ['main']],
  ['cooking', 'Cooking', ['cooking']],
  ['fitness', 'Fitness', ['fitness']],
  ['gaming', 'Gaming', ['gaming']],
  ['travel', 'Travel', []],
] as const;
for (const [id, name, channels] of profiles)
  await store.write(`profiles/${id}.json`, { v: 1, id, name, timezone: 'America/New_York', channels, policy: { approval: 'manual', autopilot: { on: false, perDay: 0, kinds: [] }, shortTimes: [], longTimes: [], visibility: 'public' }, createdAt: ago(500), updatedAt: ago(500) });

function item(o: {
  id: string;
  key: string;
  profileId: string;
  platform: PublishPlatform;
  state?: OutboxState;
  publishedHoursAgo?: number;
  approvedAt?: string;
  asset?: string;
  layout?: string;
  test?: boolean;
  visibility?: 'public' | 'private';
  legacy?: boolean;
}): OutboxItem {
  const state = o.state ?? 'published';
  const created = ago(400);
  const publishedAt = o.publishedHoursAgo !== undefined ? ago(o.publishedHoursAgo) : undefined;
  return {
    v: 1,
    plan: {
      v: 1,
      id: o.id,
      key: o.key,
      title: o.key,
      profileId: o.profileId,
      platform: o.platform,
      destinationId: `${o.profileId}.${o.platform}`,
      asset: { id: o.asset ?? (o.legacy ? 'legacy' : `ma-${o.id}`), sha256: o.legacy ? null : `sha-${o.id}`, kind: 'moment' },
      metadata: { title: `Title ${o.id}`, caption: `Caption ${o.id}`, description: '' },
      metadataRevision: `md-${o.id}`,
      visibility: o.visibility ?? 'public',
      timezone: 'America/New_York',
      approval: { by: o.legacy ? 'legacy' : 'creator', at: o.approvedAt ?? created, assetSha256: o.legacy ? null : `sha-${o.id}`, metadataRevision: `md-${o.id}` },
      repeat: 0,
      ...(o.test ? { test: true } : {}),
      origin: o.legacy ? 'legacy' : 'new',
      createdAt: created,
    },
    binding: o.legacy
      ? { profileId: o.profileId, platform: o.platform, origin: 'legacy-unknown', boundAt: created }
      : { profileId: o.profileId, platform: o.platform, destinationId: `${o.profileId}.${o.platform}`, accountId: `acct-${o.profileId}-${o.platform}`, handle: `@${o.profileId}`, origin: 'request', boundAt: created },
    state,
    rev: 1,
    ...(o.legacy ? { provider: { jobId: '511ab3188dce494fa2b31331f0a1273d', requestId: 'e65519bf-0084-4422-b0bd-fa9564b480f7', requestIdOrigin: 'unknown' as const } } : {}),
    attempts: o.legacy
      ? [{ n: 1, kind: 'upload', idempotencyKey: `yapped-${o.key}-now`, clientRequestId: null, startedAt: created, outcome: 'published', receipt: { source: 'legacy:posts.json', status: 'posted' } }]
      : [],
    ...(state === 'published' && publishedAt
      ? { published: { intentId: o.id, platform: o.platform, ...(o.legacy ? { url: 'https://www.youtube.com/shorts/U0ZHUxJdesw', evidence: 'legacy' as const, observedAt: publishedAt } : { publishedAt, observedAt: publishedAt, evidence: 'status' as const }) } }
      : {}),
    checks: 0,
    history: [],
    createdAt: created,
    updatedAt: created,
  };
}

function reading(intentId: string, platform: PublishPlatform, metric: string, state: MetricState, value: number | null, observedHoursAgo: number, publishedHoursAgo: number, source = 'upload-post:post-analytics'): MetricSnapshot {
  return { intentId, platform, metric, meaning: MEANINGS[metric] ?? metric, value, state, source, observedAt: ago(observedHoursAgo), ageHours: publishedHoursAgo - observedHoursAgo };
}
/** Every metric in one read: views as given, the rest in the same state with the same value rule. */
function read(intentId: string, platform: PublishPlatform, publishedHoursAgo: number, ageAtRead: number, views: { state: MetricState; value: number | null }, rest?: { state: MetricState; value: number | null }): MetricSnapshot[] {
  const observed = publishedHoursAgo - ageAtRead;
  return Object.keys(MEANINGS).map((m) => {
    const r = m === 'views' ? views : (rest ?? views);
    return reading(intentId, platform, m, r.state, r.value, observed, publishedHoursAgo);
  });
}

const items: OutboxItem[] = [];
const snaps: Record<string, MetricSnapshot[]> = {};
const add = (i: OutboxItem, s: MetricSnapshot[] = []) => {
  items.push(i);
  if (s.length) snaps[i.plan.id] = s;
};

// The single real test post, as the publish track carried it over: private, legacy, account unknown, numbers stale.
add(item({ id: 'lg-thanos-youtube', key: `${S_TEST}/thanos-pictures`, profileId: 'main', platform: 'youtube', publishedHoursAgo: 396, test: true, visibility: 'private', legacy: true }), [
  ...Object.keys(MEANINGS).map((m) =>
    reading('lg-thanos-youtube', 'youtube', m, m === 'shares' ? 'not-reported' : 'stale', m === 'shares' ? null : 0, 225, 396, 'legacy:posts.json'),
  ),
]);
// Main on YouTube: a measured zero at a day, a number at three days, a failed read at a week.
add(item({ id: 'm1', key: `${S_MAIN}/sword`, profileId: 'main', platform: 'youtube', publishedHoursAgo: 200, approvedAt: '2026-11-26T10:00:00.000Z' }), [
  ...read('m1', 'youtube', 200, 24, { state: 'measured', value: 0 }),
  ...read('m1', 'youtube', 200, 72, { state: 'measured', value: 120 }),
  ...read('m1', 'youtube', 200, 168, { state: 'fetch-failed', value: null }),
]);
// The same Short on TikTok: its own numbers, never added to YouTube's.
add(item({ id: 'm2', key: `${S_MAIN}/sword`, profileId: 'main', platform: 'tiktok', publishedHoursAgo: 100, approvedAt: '2026-11-26T10:00:00.000Z' }), read('m2', 'tiktok', 100, 72, { state: 'measured', value: 500 }));
// Cooking on TikTok: too young for three days; one never read at all, long past every window; and four for the length comparison.
add(item({ id: 'c1', key: `${S_COOK}/c1`, profileId: 'cooking', platform: 'tiktok', publishedHoursAgo: 30 }), read('c1', 'tiktok', 30, 24, { state: 'not-reported', value: null }));
add(item({ id: 'c2', key: `${S_COOK}/c2`, profileId: 'cooking', platform: 'tiktok', publishedHoursAgo: 300 }));
const lengths: [string, number, string][] = [
  ['c3', 900, '2026-11-30T10:00:00.000Z'],
  ['c4', 1100, '2026-11-30T10:05:00.000Z'],
  ['c5', 200, '2026-11-30T10:12:00.000Z'],
  ['c6', 300, '2026-12-02T09:00:00.000Z'],
];
for (const [id, views, approvedAt] of lengths) add(item({ id, key: `${S_COOK}/${id}`, profileId: 'cooking', platform: 'tiktok', publishedHoursAgo: 110, approvedAt }), read(id, 'tiktok', 110, 70, { state: 'measured', value: views }));
// Two of them carry the probed length of the rendered file, which wins over the edit's plan.
await store.write('assets/ma-c3.json', { v: 1, id: 'ma-c3', source: { sessionId: S_COOK, editId: 'c3', showId: 'show-1', segmentId: 'seg-2' }, revision: { layout: 'studio', path: `${S_COOK}/edits/c3/studio.mp4`, mtime: ago(200) }, sha256: 'sha-c3', bytes: 1000, durationSec: 19.5, kind: 'moment', lineage: { spans: [{ startSec: 1, endSec: 20.5 }] }, createdAt: ago(200) } satisfies MediaAsset);
await store.write('assets/ma-c6.json', { v: 1, id: 'ma-c6', source: { sessionId: S_COOK, editId: 'c6' }, revision: { layout: 'studio', path: `${S_COOK}/edits/c6/studio.mp4`, mtime: ago(200) }, sha256: 'sha-c6', bytes: 3000, durationSec: 71, kind: 'moment', lineage: { previous: 'ma-old' }, createdAt: ago(200) } satisfies MediaAsset);
// Fitness on Instagram: views measured, shares unsupported there.
add(item({ id: 'f1', key: `${S_FIT}/f1`, profileId: 'fitness', platform: 'instagram', publishedHoursAgo: 80 }), [
  ...read('f1', 'instagram', 80, 74, { state: 'measured', value: 50 }, { state: 'measured', value: 3 }).map((s) => (s.metric === 'shares' ? { ...s, state: 'unsupported' as const, value: null, detail: 'shares not supported' } : s)),
]);
// Gaming: one definite failure and one nobody knows about. Neither is published, so neither has outcomes.
add(item({ id: 'g1', key: `${S_GAME}/g1`, profileId: 'gaming', platform: 'youtube', state: 'failed' }));
add(item({ id: 'g2', key: `${S_GAME}/g2`, profileId: 'gaming', platform: 'youtube', state: 'outcome-unknown' }));
// Travel has nothing at all.

for (const i of items) await store.write(`outbox/${i.plan.id}.json`, i);
for (const [id, s] of Object.entries(snaps)) await store.write(`metrics/${id}.json`, { snapshots: s });
// A broken metrics file for one item is named, never read as "no numbers".
fs.writeFileSync(path.join(publishing, 'metrics', 'g2.json'), '{ broken');

// ---------- Joel's review ----------

fs.mkdirSync(editing, { recursive: true });
const verdict = (good: boolean, title: string, why = '') => JSON.stringify({ good, why, title, script: ['JOEL: hi'] });
fs.writeFileSync(
  path.join(editing, 'taste.jsonl'),
  [
    verdict(true, 'Is a samurai sword a good gift'),
    verdict(false, 'Fog machine for the parents', 'ends on a limp agreement'),
    verdict(false, 'The whole draft', 'the ending fizzles out'),
    verdict(false, 'Gremlin says Thanos can fly', "confusing, can't follow who bid"),
    verdict(false, 'Never rendered'),
    'not json',
  ].join('\n') + '\n',
);
fs.writeFileSync(path.join(editing, 'taste-cooking.jsonl'), verdict(false, 'Pho is soup', 'too slow in the middle') + '\n');
write('_posting/posts.json', {
  [`${S_COOK}/c2x`]: { key: `${S_COOK}/c2x`, channel: 'cooking', sessionId: S_COOK, editId: 'c2x', title: 'Pho is soup', status: 'skipped', platforms: [], updatedAt: '2026-11-30T10:20:00.000Z' },
  [`${S_COOK}/dup`]: { key: `${S_COOK}/dup`, channel: 'cooking', sessionId: S_COOK, editId: 'dup', title: 'Pho again', status: 'skipped', duplicate: true, platforms: [], updatedAt: '2026-12-01T08:00:00.000Z' },
});
write('_briefs/br-1.json', { v: 1, id: 'br-1', createdAt: ago(400), profileId: 'main' });

const deps: LearningDeps = { now: () => NOW, publishingDir: () => publishing, projectsDir: () => projects, editingDir: () => editing };

/** Every file under the publishing folder with its contents, to prove reading changed nothing. */
function fingerprintTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out[path.relative(dir, full)] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(dir);
  return out;
}

const before = fingerprintTree(projects);
const snap: LearningSnapshot = await learningSnapshot(deps);
const row = (id: string) => snap.publications.find((p) => p.intentId === id) as PublicationRow;
const cell = (id: string, window: string, metric = 'views') => row(id).windows.find((w) => w.window === window && w.metric === metric)!;

test('reading the snapshot writes nothing and reaches nothing', () => {
  assert.deepEqual(fingerprintTree(projects), before);
});

test('each publication is joined to how it was made', () => {
  const m1 = row('m1');
  assert.equal(m1.profileId, 'main');
  assert.equal(m1.profileName, 'Main');
  assert.equal(m1.destinationId, 'main.youtube');
  assert.equal(m1.account.accountId, 'acct-main-youtube');
  assert.equal(m1.format.value, 'blind-auction');
  assert.equal(m1.premise.deckId, 'mystery-b94d');
  assert.equal(m1.premise.promise, 'Two blind bidders');
  assert.equal(m1.cohost.value, 'gremlin');
  assert.deepEqual(m1.production, { preset: 'produced-challenge', performance: 'directed', participation: 'active', knowledge: { creator: 'blind', cohost: 'blind' }, source: 'production.json' });
  // No asset record: the length comes from the edit's cuts, and says so.
  assert.equal(m1.durationSec.value, 29);
  assert.match(m1.durationSec.source, /edit cuts/);
  assert.deepEqual(m1.sourceSpan, { startSec: 12, endSec: 52, pieces: 2, source: 'edit cuts' });
  assert.equal(m1.packaging.title, 'Title m1');
  assert.equal(m1.packaging.thumbnail, null);
  assert.equal(m1.packaging.hook, 'Is a samurai sword a good gift hook');
  assert.equal(m1.ageHours, 200);
  assert.equal(m1.publishedAtSource, 'platform');
  assert.equal(m1.trains, true);

  // An ordinary session has no preset, which is not the same as a blind challenge.
  assert.deepEqual(row('c1').production, { preset: null, source: 'none' });
  // The rendered file's probed length and its lineage win over the edit's plan; its show and segment come along.
  const c3 = row('c3');
  assert.equal(c3.durationSec.value, 19.5);
  assert.match(c3.durationSec.source, /asset/);
  assert.deepEqual(c3.sourceSpan, { startSec: 1, endSec: 20.5, pieces: 1, source: 'asset lineage' });
  assert.deepEqual(c3.show, { showId: 'show-1', segmentId: 'seg-2' });
  assert.equal(c3.media.renderedAt, ago(200));
  // A session with no deck says it does not know, rather than guessing.
  assert.equal(row('g1').format.value, null);
  assert.match(row('g1').premise.source, /no deck/);
});

test('every availability state survives, and nothing missing becomes a zero', () => {
  // A measured zero is a zero.
  assert.deepEqual([cell('m1', '24h').state, cell('m1', '24h').value], ['measured', 0]);
  assert.deepEqual([cell('m1', '72h').state, cell('m1', '72h').value], ['measured', 120]);
  // The week's read failed: that is what it says, with when it was tried.
  assert.deepEqual([cell('m1', '7d').state, cell('m1', '7d').value], ['fetch-failed', null]);
  assert.ok(cell('m1', '7d').observedAt);
  // The last good number is kept, but marked stale once a later read failed.
  assert.deepEqual(row('m1').latest.views, { value: 120, state: 'stale', observedAt: ago(128) });
  // Not reported by the platform; and windows the post has not reached yet.
  assert.deepEqual([cell('c1', '24h').state, cell('c1', '24h').value], ['not-reported', null]);
  assert.equal(cell('c1', '72h').state, 'not-yet');
  assert.equal(cell('c1', '7d').state, 'not-yet');
  // Never read, long past every window: missed, never filled in.
  for (const w of ['24h', '72h', '7d']) assert.deepEqual([cell('c2', w).state, cell('c2', w).value], ['missed', null]);
  // Unsupported on the platform, beside a measured number in the same read.
  assert.deepEqual([cell('f1', '72h', 'shares').state, cell('f1', '72h', 'shares').value], ['unsupported', null]);
  assert.equal(cell('f1', '72h').value, 50);
  // A reading taken late in its band keeps its real age.
  assert.equal(cell('c3', '72h').ageHours, 70);
  // No value anywhere is a number unless its state is measured.
  for (const p of snap.publications) for (const w of p.windows) if (w.state !== 'measured') assert.equal(w.value, null, `${p.intentId} ${w.window} ${w.metric}`);
  for (const s of Object.keys(snap.states)) assert.ok(snap.states[s as keyof typeof snap.states].length > 10);
});

test('the single test post trains nothing, and what was checked is shown', () => {
  const t = row('lg-thanos-youtube');
  assert.equal(t.trains, false);
  const reasons = t.excluded.join(' ');
  assert.match(reasons, /private test post/);
  assert.match(reasons, /visibility is private/);
  assert.match(reasons, /carried over from the old posts file/);
  assert.match(reasons, /account it went to was never recorded/);
  const i = t.inspection!;
  assert.equal(i.receipt.jobId, '511ab3188dce494fa2b31331f0a1273d');
  assert.equal(i.receipt.carriedOver, true);
  assert.equal(i.receipt.evidence, 'legacy');
  assert.equal(i.visibility, 'private');
  assert.equal(i.account.binding, 'legacy-unknown');
  assert.equal(i.platformPostId, undefined);
  assert.equal(i.url, 'https://www.youtube.com/shorts/U0ZHUxJdesw');
  // Its displayed zero views is stale, not a measured zero.
  assert.deepEqual([i.analytics.views!.state, i.analytics.views!.value], ['stale', 0]);
  assert.ok(snap.untrained.some((u) => u.intentId === 'lg-thanos-youtube'));
  // Legacy numbers never fill a comparison window.
  for (const w of t.windows) assert.notEqual(w.state, 'measured');
  // And it is in no outcome group.
  const main = snap.answers.formats.find((p) => p.profileId === 'main')!;
  assert.equal(main.published, 3);
  assert.equal(main.trains, 2);
  assert.ok(!main.byFormat.some((g) => g.value === 'twenty-questions'));
});

test('outcomes are per profile, platform, metric and window, never summed across platforms', () => {
  const formats = snap.answers.formats;
  assert.deepEqual(formats.map((p) => p.profileId), ['cooking', 'fitness', 'gaming', 'main', 'travel']);
  const main = formats.find((p) => p.profileId === 'main')!;
  const group = main.byFormat.find((g) => g.value === 'blind-auction')!;
  assert.equal(group.posts, 1);
  assert.equal(group.enough, false);
  const views72 = group.cells.filter((c) => c.metric === 'views' && c.window === '72h');
  assert.deepEqual(views72.map((c) => [c.platform, c.values]), [['tiktok', [500]], ['youtube', [120]]]);
  // The zero at a day stays a value; the failed week stays missing, counted by why.
  const yt24 = group.cells.find((c) => c.platform === 'youtube' && c.metric === 'views' && c.window === '24h')!;
  assert.deepEqual(yt24.values, [0]);
  const yt7 = group.cells.find((c) => c.platform === 'youtube' && c.metric === 'views' && c.window === '7d')!;
  assert.deepEqual([yt7.values, yt7.missing], [[], { 'fetch-failed': 1 }]);
  const cooking = formats.find((p) => p.profileId === 'cooking')!;
  const soup = cooking.byPremise.find((g) => g.value === 'soups')!;
  assert.equal(soup.enough, true);
  const tt72 = soup.cells.find((c) => c.platform === 'tiktok' && c.metric === 'views' && c.window === '72h')!;
  assert.deepEqual(tt72.values.sort((a, b) => a - b), [200, 300, 900, 1100]);
  assert.equal(tt72.median, 600);
  assert.deepEqual(tt72.missing, { 'not-yet': 1, missed: 1 });
  assert.equal(formats.find((p) => p.profileId === 'travel')!.note, 'Nothing published on this profile yet.');
  const gaming = formats.find((p) => p.profileId === 'gaming')!;
  assert.equal(gaming.published, 0);
});

test("Joel's review is kept apart from platform numbers", () => {
  const r = snap.answers.review;
  assert.equal(r.posted, 1);
  assert.equal(r.rejected, 5);
  assert.deepEqual(r.flagged.ending.map((c) => c.title).sort(), ['Fog machine for the parents', 'The whole draft']);
  assert.deepEqual(r.flagged.clarity.map((c) => c.title), ['Gremlin says Thanos can fly']);
  assert.deepEqual(r.flagged.pace.map((c) => c.channel), ['cooking']);
  assert.deepEqual(r.flagged['no-reason'].map((c) => c.title), ['Never rendered']);
  // Found by title on its own show, exactly once.
  assert.equal(r.rejectedCuts.find((c) => c.title === 'Fog machine for the parents')!.key, `${S_MAIN}/fog`);
  assert.equal(r.duplicates, 1);
  assert.equal(r.skipsWithoutVerdict, 0);
  assert.ok(snap.unreadable.includes('editing/taste.jsonl:6'));
  // A review carries no views, and a cut has no "good" from numbers.
  assert.ok(!JSON.stringify(r).includes('"views"'));
  assert.deepEqual(flagsOf(''), ['no-reason']);
  assert.deepEqual(flagsOf('Gremlin was great'), ['other']);
});

test('experiments come with reasons and uncertainty, and never from one review or one post', () => {
  const { proposals, notProposed } = snap.answers.experiments;
  const ending = proposals.find((p) => p.change === 'ending')!;
  assert.equal(ending.basis, 'joel-review');
  assert.equal(ending.evidence.posts, 2);
  assert.equal(ending.uncertainty, 'high');
  assert.match(ending.why, /limp agreement/);
  // One clarity complaint is not a pattern.
  assert.ok(!proposals.some((p) => p.change === 'opening'));
  assert.match(notProposed.find((n) => n.change === 'opening')!.why, /one review is not a pattern/);
  const length = proposals.find((p) => p.change === 'length')!;
  assert.equal(length.basis, 'platform-outcomes');
  assert.deepEqual(length.evidence.profiles, ['cooking']);
  assert.deepEqual(length.evidence.platforms, ['tiktok']);
  assert.equal(length.evidence.posts, 4);
  assert.equal(length.uncertainty, 'high');
  assert.match(length.try, /at or under/);
  assert.ok(length.caveats.length >= 1);
  // Every post uses one layout: nothing to compare, and it says so.
  assert.ok(notProposed.some((n) => n.change === 'presentation'));
  // The main profile's two learnable posts are on two platforms, so no comparison was built from them.
  assert.ok(!proposals.some((p) => p.evidence.profiles.includes('main') && p.basis === 'platform-outcomes'));
});

test('clips per recording hour count rendered and Joel-accepted Shorts against known recording time', () => {
  const main = snap.answers.clips.find((c) => c.channel === 'main')!;
  // The test session has no recording length, so it is left out of the hours and counted.
  assert.equal(main.sessions, 2);
  assert.equal(main.sessionsWithoutLength, 1);
  assert.equal(main.recordedHours, 0.5);
  // (The fog Short is below the bar: counted as such, never as usable, since 2026-12-07.)
  assert.equal(main.usable, 2);
  assert.equal(main.belowBar, 1);
  // The sword went to two platforms: one accepted Short. The test post is not an editorial acceptance.
  assert.equal(main.accepted, 1);
  assert.equal(main.usablePerHour, 4);
  assert.equal(main.acceptedPerHour, 2);
  const cooking = snap.answers.clips.find((c) => c.channel === 'cooking')!;
  assert.deepEqual([cooking.recordedHours, cooking.usable, cooking.accepted, cooking.usablePerHour], [1, 6, 6, 6]);
  const fitness = snap.answers.clips.find((c) => c.channel === 'fitness')!;
  assert.equal(fitness.usablePerHour, null);
  assert.match(fitness.note!, /no rate/);
  assert.ok(snap.answers.clips.some((c) => c.channel === 'all'));
});

test("creator time is measured where the logs allow, and says why where they don't", () => {
  const t = snap.answers.time;
  assert.equal(t.preparation.measured, 'no');
  assert.equal(t.preparation.minutes, null);
  assert.equal(t.preparation.counts.briefs, 1);
  // 10:00, 10:05, 10:12 approvals and the 10:20 Skip are one sitting of 20 minutes; the rest are alone.
  assert.equal(t.review.measured, 'lower-bound');
  assert.equal(t.review.minutes, 20);
  assert.match(t.review.why, /real time is longer/);
  assert.ok(t.review.unmeasuredSittings >= 1);
  assert.equal(t.correction.measured, 'no');
  assert.equal(t.correction.counts.replacedRenders, 1);
});

test('a broken record is named, not read as empty', () => {
  assert.ok(snap.unreadable.includes('metrics/g2.json'));
});

test('the routes only read', async () => {
  const guard = { token: 'tok', tooMany: () => false } as unknown as Parameters<typeof handleLearning>[3];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    handleLearning(req, res, url, guard, deps)
      .then((done) => {
        if (!done) res.writeHead(404).end();
      })
      .catch((err) => res.writeHead(500).end(String(err)));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // The test's own requests go to the local server with node:http; fetch, the way out to anything else, is forbidden.
  const get = (p: string, method = 'GET') =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(`${base}${p}`, { method }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on('error', reject);
      req.end();
    });
  try {
    const all = await get('/api/learning/snapshot');
    assert.equal(all.status, 200);
    assert.equal((JSON.parse(all.body) as LearningSnapshot).publications.length, items.length);
    const cooking = JSON.parse((await get('/api/learning/publications?profile=cooking')).body) as { publications: PublicationRow[] };
    assert.ok(cooking.publications.length === 6 && cooking.publications.every((p) => p.profileId === 'cooking'));
    const answers = JSON.parse((await get('/api/learning/answers')).body) as { answers: LearningSnapshot['answers'] };
    assert.equal(answers.answers.formats.length, 5);
    assert.equal((await get('/api/learning/snapshot', 'POST')).status, 405);
    assert.equal((await get('/api/learning/nothing')).status, 404);
    assert.deepEqual(fingerprintTree(projects), before);
  } finally {
    server.close();
  }
});
