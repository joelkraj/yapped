import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { DeckCheck, PreparedBatch } from '@yapped/shared';
import { forbidNetwork } from './fake-upload-post.js';
import { dayIn, type Headquarters } from '../src/hq/headquarters.js';
import { handleHq, headquarters, type HqDeps } from '../src/hq/routes.js';
import { reviewQueue } from '../src/publish/routes.js';
import { openPublishing } from '../src/publish/service.js';
import { deckSummary, hooksOpen, nextRow, planRows, planSummary, readBatch, startTab, voiceSummary, waitingLines, type Headquarters as StudioHq } from '../../studio/src/today/view.js';
import { producerHints } from '../../studio/src/today/day.js';

/**
 * Today as the daily headquarters, over fixture records: what there is to work with, what is waiting on
 * Joel, what is going out, how each publishing profile stands and the show rundowns not yet run. Building
 * it writes nothing and reaches no network. The producer's batch is read from a fixture the way the studio
 * reads GET /api/production/batches/today, including when that route is not there yet.
 */

forbidNetwork();

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-today-hq-'));
const projects = path.join(root, 'projects');
const publishing = path.join(projects, '_publishing');
const editing = path.join(root, 'editing');
fs.mkdirSync(editing, { recursive: true });
after(() => fs.rmSync(root, { recursive: true, force: true }));

const NOW = Date.parse('2026-12-04T18:00:00.000Z');
const write = (rel: string, value: unknown) => {
  const file = path.join(projects, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
};

const block: DeckCheck = { severity: 'block', code: 'too-few-pictures', message: 'Too few items have pictures for a game.' };
const warn: DeckCheck = { severity: 'warn', code: 'missing-picture', message: 'Some items have no picture.' };

const deps: HqDeps = {
  now: () => NOW,
  timezone: () => 'America/New_York',
  projectsDir: () => projects,
  publishingDir: () => publishing,
  editingDir: () => editing,
  sources: {
    channels: async () => [
      { id: 'main', name: 'Main', uploadPostProfile: 'joel', problems: [] },
      { id: 'gaming', name: 'Gaming', problems: [] },
      { id: 'cooking', name: 'Cooking', uploadPostProfile: 'cook', problems: [] },
    ],
    models: () => [
      { id: 'gemini', label: 'Gemini 3.8 Live (Google)', ready: true },
      { id: 'grok', label: 'Grok', ready: false },
    ],
    readerReady: () => false,
    decks: async () => [
      { id: 'blocked-deck', title: 'Dream pizza', format: 'blind-auction', pictures: { ready: 5, missing: 5 }, checks: [block, warn] },
      { id: 'played-deck', title: 'Build your doomsday bunker', format: 'blind-auction', pictures: { ready: 12, missing: 0 }, checks: [] },
      { id: 'fresh-deck', title: 'Blind ranking: Pixar movies', format: 'blind-ranking', pictures: { ready: 9, missing: 1 }, checks: [warn] },
      { id: 'numbers', title: 'Guess the age', format: 'guess-number', pictures: null, checks: [] },
    ],
    planned: async () => [],
  },
};

// ---------- Fixture sessions ----------

const READY = '2026-12-03-20-00-00-bbbbbb';
write(`${READY}/session.json`, { channel: 'main', persona: 'gremlin' });
write(`${READY}/capture-report.json`, { wallDurationSec: 300 });
write(`${READY}/deck/played-deck.json`, { id: 'played-deck', title: 'Build your doomsday bunker', format: 'blind-auction', items: [] });
write(`${READY}/production.json`, { v: 1, preset: 'produced-challenge', briefId: 'brief-bunker', deckId: 'played-deck', policy: {}, brief: {} });
write(`${READY}/produce.json`, {
  status: 'done',
  step: '2 Shorts ready',
  channel: 'main',
  startedAt: '2026-12-03T20:10:00Z',
  shorts: [
    { id: 's1', title: 'The doctor', rendered: true },
    { id: 's2', title: 'The chef', rendered: true },
    { id: 's3', title: 'Not rendered', rendered: false },
    { id: 'whole-game', title: 'Whole game', rendered: true, whole: true },
  ],
  spend: { usd: 0, calls: 0, unpriced: 0 },
});

// Rendered files on disk: the review queue lists what was rendered, not what produce.json says it rendered.
const rendered = (session: string, edit: string, title: string) => {
  write(`${session}/edits/${edit}.json`, { title, layout: 'vertical', cuts: [{ startSec: 1, endSec: 20 }] });
  write(`${session}/edits/${edit}/vertical.mp4`, 'not really a video');
};
rendered(READY, 's1', 'The doctor');
rendered(READY, 's2', 'The chef');
rendered(READY, 'whole-game', 'Whole game');

const UNEDITED = '2026-12-02-15-00-00-cccccc';
write(`${UNEDITED}/session.json`, { channel: 'main' });
write(`${UNEDITED}/capture-report.json`, { wallDurationSec: 130 });
write(`${UNEDITED}/deck/fresh-deck.json`, { id: 'fresh-deck', title: 'Blind ranking: Pixar movies', format: 'blind-ranking', items: [] });

const TOO_SHORT = '2026-12-02-14-00-00-dddddd';
write(`${TOO_SHORT}/session.json`, { channel: 'main' });
write(`${TOO_SHORT}/capture-report.json`, { wallDurationSec: 20 });

const SHORT_FAILED = '2026-12-02-13-00-00-eeeeee';
write(`${SHORT_FAILED}/session.json`, { channel: 'main' });
write(`${SHORT_FAILED}/capture-report.json`, { wallDurationSec: 60 });
write(`${SHORT_FAILED}/produce.json`, { status: 'failed', step: 'Reading the session', error: 'Too short to cut (43 seconds).', shorts: [] });

const FAILED = '2026-12-01-13-00-00-ffffff';
write(`${FAILED}/session.json`, { channel: 'main' });
write(`${FAILED}/capture-report.json`, { wallDurationSec: 240 });
write(`${FAILED}/produce.json`, { status: 'failed', step: 'Making Short 3 of 3', error: 'spawn ENAMETOOLONG', shorts: [{ id: 'f1', title: 'Made before it failed', rendered: true }] });
rendered(FAILED, 'f1', 'Made before it failed');

const INTERRUPTED = '2026-11-30-13-00-00-111111';
write(`${INTERRUPTED}/session.json`, { channel: 'main' });

const EDITING = '2026-12-04-16-00-00-222222';
write(`${EDITING}/session.json`, { channel: 'main' });
write(`${EDITING}/capture-report.json`, { wallDurationSec: 400 });
write(`${EDITING}/produce.json`, { status: 'working', step: 'Rendering Short 1 of 2', shorts: [] });

const LONG = '2026-12-01-20-00-00-333333';
write(`${LONG}/session.json`, { channel: 'main' });
write(`${LONG}/capture-report.json`, { wallDurationSec: 7200 });
write(`${LONG}/produce.json`, { status: 'done', step: 'Ready for review', shorts: [], long: { showId: 'show-old', queue: 'production/long/queue.json' } });
write(`${LONG}/production/long/queue.json`, {
  v: 1,
  sessionId: LONG,
  showId: 'show-old',
  counts: {},
  entries: [{ status: 'proposed' }, { status: 'proposed' }, { status: 'alternative' }, { status: 'below-bar' }, { status: 'not-selected' }],
});

// An early capture test: no session.json, so not a session at all.
const CAPTURE_TEST = '2026-11-13-17-40-17-c285a7';
write(`${CAPTURE_TEST}/capture-report.json`, { wallDurationSec: 600 });

// The old posts file: a Skip (a decision) and something it still has scheduled.
write('_posting/posts.json', {
  a: { key: `${READY}/s2`, title: 'The chef', status: 'skipped', updatedAt: '2026-12-03T22:00:00Z' },
  b: { key: '2026-11-20-10-00-00-aaaaaa/x', title: 'An old one', status: 'scheduled', at: '2026-12-05T23:00:00Z' },
});

// Shows: one planned, one already over.
write('_shows/show-next/show.json', {
  v: 1,
  rundown: {
    v: 1,
    showId: 'show-next',
    title: 'Friday night games',
    segments: [
      { id: 'a', kind: 'conversation', title: 'Hello', participation: 'active', scene: 'conversation', budgetSec: 300 },
      { id: 'b', kind: 'challenge', title: 'Bunker draft', deckId: 'played-deck', participation: 'active', scene: 'challenge', budgetSec: 900 },
      { id: 'c', kind: 'break', title: 'Break', participation: 'offstage', scene: 'break' },
    ],
  },
  rehearsal: true,
  createdAt: NOW - 3_600_000,
  begunAt: null,
  endedAt: null,
});
write('_shows/show-old/show.json', { v: 1, rundown: { title: 'Done', segments: [] }, rehearsal: true, createdAt: 1, begunAt: 2, endedAt: 3 });

// ---------- Fixture publishing records ----------

const policy = { approval: 'manual', autopilot: { on: false, perDay: 3, kinds: [] }, shortTimes: [], longTimes: [], visibility: 'public' };
const profile = (id: string, name: string, channels: string[]) => ({ v: 1, id, name, timezone: 'America/New_York', policy, channels, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' });
write('_publishing/profiles/main.json', profile('main', 'Main', ['main']));
write('_publishing/profiles/gaming.json', profile('gaming', 'Gaming', ['gaming']));
const dest = (id: string, profileId: string, platform: string, health: object) => ({ v: 1, id, profileId, platform, uploadPostProfile: profileId, health, updatedAt: '2026-12-01T00:00:00Z' });
write('_publishing/destinations/main.youtube.json', dest('main.youtube', 'main', 'youtube', { state: 'connected', source: 'discovery', checkedAt: '2026-12-02T00:00:00Z' }));
write('_publishing/destinations/main.tiktok.json', dest('main.tiktok', 'main', 'tiktok', { state: 'connected', source: 'config' }));
write('_publishing/destinations/gaming.youtube.json', dest('gaming.youtube', 'gaming', 'youtube', { state: 'connected', source: 'discovery', checkedAt: '2026-12-02T00:00:00Z' }));

const item = (id: string, key: string, state: string, extra: object = {}) => ({
  v: 1,
  plan: { v: 1, id, key, title: `Post ${id}`, profileId: 'main', platform: 'youtube', asset: { id: 'a', sha256: null, kind: 'short' }, metadata: { title: '', caption: '', description: '' }, metadataRevision: 'r', visibility: 'public', timezone: 'UTC', approval: { by: 'creator', at: '', metadataRevision: 'r' }, repeat: 0, origin: 'new', createdAt: '2026-12-03T00:00:00Z', ...extra },
  state,
  rev: 1,
  attempts: [],
  checks: 0,
  history: [],
  createdAt: '2026-12-03T00:00:00Z',
  updatedAt: '2026-12-03T00:00:00Z',
});
write('_publishing/outbox/o1.json', item('o1', `${READY}/s1`, 'remotely-scheduled', { scheduledAt: '2026-12-06T01:00:00Z' }));
write('_publishing/outbox/o2.json', item('o2', `${READY}/s1-tiktok`, 'blocked'));
write('_publishing/outbox/o3.json', item('o3', `${FAILED}/f0`, 'ready', { scheduledAt: '2026-12-05T15:00:00Z' }));

function fingerprintTree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of fs.readdirSync(d).sort()) {
      const full = path.join(d, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) {
        out.push(`${path.relative(dir, full)}/`);
        walk(full);
      } else out.push(`${path.relative(dir, full)}:${stat.size}:${stat.mtimeMs}`);
    }
  };
  walk(dir);
  return out;
}

const batch = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'prepared-batch-today.json'), 'utf8')) as PreparedBatch;

// ---------- The engine's side ----------

test('the inventory sorts every live session by where its edit stands, and leaves tests and capture checks out of the way', async () => {
  const hq = await headquarters(deps);
  const ids = (list: { sessionId: string }[]) => list.map((s) => s.sessionId);
  assert.deepEqual(ids(hq.inventory.unedited), [UNEDITED]);
  assert.deepEqual(ids(hq.inventory.interrupted), [INTERRUPTED]);
  assert.deepEqual(ids(hq.inventory.editing), [EDITING]);
  assert.equal(hq.inventory.editing[0]!.step, 'Rendering Short 1 of 2');
  assert.deepEqual(ids(hq.inventory.failed), [FAILED], 'a real failure is listed; "too short to cut" is not a failure');
  assert.equal(hq.inventory.failed[0]!.error, 'spawn ENAMETOOLONG');
  assert.equal(hq.inventory.tooShort, 2, 'one refused by the editor, one never sent to it');
  assert.ok(![...Object.values(hq.inventory)].flat().some((s) => typeof s === 'object' && (s as { sessionId?: string }).sessionId === CAPTURE_TEST), 'a capture test is not a session');
  // Counted by Publishing's own rule: s2 was skipped in the old file; s1 is scheduled on YouTube but main
  // also has TikTok, so it is still offered there; the whole-game cut is offered like any other video; and
  // the failed edit's one rendered Short still waits for a yes or a Skip.
  assert.equal(hq.inventory.awaitingReview, 3);
  assert.equal(hq.publishing.awaitingApproval, 3);
  assert.deepEqual(hq.publishing.review, { total: 3, picked: 2, wholeGame: 1, episodes: 0, other: 0, sessions: 2, sections: { shorts: 3, manual: 0, episodes: 0, segments: 0 }, editorial: 3, authorize: 0 });
  assert.equal(hq.inventory.ready.find((s) => s.sessionId === READY)!.awaiting, 2);
  // The game kept whole is counted among the session's Shorts (2026-12-07: it is the session's first Short).
  assert.equal(hq.inventory.ready.find((s) => s.sessionId === READY)!.shorts, 3);
  assert.deepEqual(hq.inventory.longReview, { sessions: 1, proposed: 2, alternatives: 1 });
  assert.deepEqual(hq.inventory.ready.map((s) => s.sessionId), [READY, LONG], 'a long show with proposals waiting is ready for review');
  assert.deepEqual(hq.recordedBriefs, { 'brief-bunker': [READY] });
});

test('Today and Publishing count the same review queue', async () => {
  const hq = await headquarters(deps);
  const cards = await reviewQueue(openPublishing(publishing), { doFetch: () => Promise.reject(new Error('no network')), apiKey: () => undefined, now: () => NOW }, '', { projectsDir: projects });
  assert.equal(hq.publishing.awaitingApproval, cards.length);
  assert.deepEqual(cards.map((c) => c.key).sort(), [`${FAILED}/f1`, `${READY}/s1`, `${READY}/whole-game`]);
});

test('what there is to work with: decks with picture counts, voices, and ideas only from decks no check blocks', async () => {
  const hq = await headquarters(deps);
  const pizza = hq.decks.find((d) => d.id === 'blocked-deck')!;
  assert.deepEqual(pizza.pictures, { ready: 5, missing: 5 });
  assert.deepEqual(pizza.blocked, [block]);
  assert.equal(pizza.warnings, 1);
  assert.equal(hq.decks.find((d) => d.id === 'numbers')!.pictures, null, 'a format with no pictures has nothing to count');
  assert.equal(hq.decks.find((d) => d.id === 'played-deck')!.lastPlayed, '2026-12-03T20:00:00Z');
  assert.ok(!hq.ideas.some((i) => i.deckId === 'blocked-deck'));
  assert.equal(hq.ideas[0]!.reason, 'Never played');
  assert.deepEqual(hq.voices, { cohost: [{ id: 'gemini', label: 'Gemini 3.8 Live (Google)', ready: true }, { id: 'grok', label: 'Grok', ready: false }], reader: false });
  // No deck is ever shown by its items.
  assert.ok(!JSON.stringify(hq.decks).includes('"items"'));
});

test('publishing: the schedule from the outbox and the old file, what needs a look, and each profile as its records say', async () => {
  const hq = await headquarters(deps);
  assert.deepEqual(
    hq.publishing.scheduled.map((s) => [s.id, s.where, s.at]),
    [
      ['o3', 'computer', '2026-12-05T15:00:00Z'],
      ['o1', 'provider', '2026-12-06T01:00:00Z'],
    ],
  );
  assert.deepEqual(hq.publishing.attention, { blocked: 1, failed: 0, unknown: 0 });
  assert.deepEqual(hq.publishing.legacyScheduled, [{ key: '2026-11-20-10-00-00-aaaaaa/x', title: 'An old one', at: '2026-12-05T23:00:00Z' }]);
  assert.equal(hq.publishing.paused, false);

  const byId = Object.fromEntries(hq.profiles.map((p) => [p.id, p]));
  // Main has one account checked by discovery and one only marked connected in its settings: not "connected".
  assert.equal(byId.main!.state, 'unverified');
  assert.deepEqual(
    byId.main!.destinations.map((d) => [d.platform, d.trusted]),
    [
      ['tiktok', false],
      ['youtube', true],
    ],
  );
  assert.equal(byId.gaming!.state, 'connected', 'every account checked against Upload-Post');
  assert.equal(byId.cooking!.state, 'not-brought-in', 'a show with no profile record yet is said, not hidden');
  assert.match(byId.cooking!.label, /never checked/);
});

test('show rundowns not yet run, with their time budget', async () => {
  const hq = await headquarters(deps);
  assert.deepEqual(
    hq.shows.map((s) => [s.id, s.state, s.rehearsal, s.segments.length, s.minutes]),
    [['show-next', 'planned', true, 3, 20]],
  );
});

test('the day is the creator\'s day, not the server\'s', () => {
  // 02:00 UTC on the 5th is still the 4th in New York.
  assert.equal(dayIn(Date.parse('2026-12-05T02:00:00Z'), 'America/New_York'), '2026-12-04');
  assert.equal(dayIn(Date.parse('2026-12-05T02:00:00Z'), 'Not/AZone'), '2026-12-05');
});

test('opening Today writes nothing, reaches no network, and the route only reads', async () => {
  const before = fingerprintTree(root);
  const guard = { token: 'tok', tooMany: () => false } as unknown as Parameters<typeof handleHq>[3];
  const server = http.createServer((req, res) => {
    handleHq(req, res, new URL(req.url ?? '/', 'http://x'), guard, deps)
      .then((done) => {
        if (!done) res.writeHead(404).end();
      })
      .catch((err) => res.writeHead(500).end(String(err)));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ask = (p: string, method = 'GET') =>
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
    for (let i = 0; i < 3; i++) {
      const got = await ask('/api/hq');
      assert.equal(got.status, 200);
      assert.equal((JSON.parse(got.body) as Headquarters).day, '2026-12-04');
    }
    assert.equal((await ask('/api/hq', 'POST')).status, 405);
    assert.equal((await ask('/api/hq/anything')).status, 404, 'only its own path');
  } finally {
    server.close();
  }
  assert.deepEqual(fingerprintTree(root), before, 'nothing was written, no folder made');
  assert.ok(!fs.existsSync(path.join(publishing, 'control.json')), 'the outbox control was read, never created');
});

test('an empty projects folder: nothing to show, and nothing made to show it', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-today-hq-empty-'));
  try {
    const hq = await headquarters({ ...deps, projectsDir: () => empty, publishingDir: () => path.join(empty, '_publishing') });
    assert.equal(hq.inventory.awaitingReview, 0);
    assert.deepEqual(hq.shows, []);
    assert.deepEqual(hq.publishing.scheduled, []);
    assert.deepEqual(
      hq.profiles.map((p) => p.state),
      ['not-brought-in', 'not-brought-in', 'not-brought-in'],
    );
    assert.deepEqual(fs.readdirSync(empty), []);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('a broken record is named, not fatal', async () => {
  const broken = '2026-12-04-10-00-00-444444';
  write(`${broken}/session.json`, { channel: 'main' });
  write(`${broken}/capture-report.json`, { wallDurationSec: 100 });
  write(`${broken}/produce.json`, '{ not json');
  try {
    const hq = await headquarters(deps);
    assert.ok(hq.unreadable.includes(`${broken}/produce.json`));
    // With its edit record unreadable, it reads as not yet edited, which is what Joel can act on.
    assert.ok(hq.inventory.unedited.some((s) => s.sessionId === broken));
  } finally {
    fs.rmSync(path.join(projects, broken), { recursive: true, force: true });
  }
});

// ---------- The studio's side ----------

test('the producer\'s route missing or empty is not a fault; a broken answer says so', () => {
  assert.deepEqual(readBatch(404, { error: 'not found' }), { kind: 'none', why: 'The producer has not prepared a batch for today.' });
  assert.equal(readBatch(404, { error: 'No batch for 2026-12-04' }).kind, 'none');
  assert.deepEqual(readBatch(200, { batch: null }), { kind: 'none', why: 'The producer has not prepared a batch for today.' });
  assert.deepEqual(readBatch(500, { error: 'The producer could not read its folder.' }), { kind: 'error', why: 'The producer could not read its folder.' });
  assert.deepEqual(readBatch(200, { hello: 1 }), { kind: 'error', why: 'The batch could not be read.' });
  const plain = readBatch(200, batch);
  const wrapped = readBatch(200, { batch });
  assert.equal(plain.kind, 'batch');
  assert.deepEqual(plain, wrapped, 'the batch itself or wrapped as { batch }');
  const half = readBatch(200, { ...batch, challenges: [...batch.challenges, { id: 'broken' }] });
  assert.equal(half.kind === 'batch' && half.batch.challenges.length, 4, 'a challenge too broken to show is left out');
});

test('the plan: recorded from its brief, held back by a block or a missing deck, otherwise one press away', async () => {
  const hq = await headquarters(deps);
  const rows = planRows(batch, hq);
  assert.deepEqual(
    rows.map((r) => [r.challenge.id, r.state]),
    [
      ['pc-pixar', 'ready'],
      ['pc-bunker', 'recorded'],
      ['pc-pizza', 'blocked'],
      ['pc-planned', 'blocked'],
    ],
  );
  assert.deepEqual(rows[1]!.sessions, [READY]);
  assert.equal(rows[2]!.why, 'Too few items have pictures for a game.');
  assert.match(rows[3]!.why ?? '', /deck is not on this computer/);
  assert.deepEqual(rows[0]!.needs, [{ state: 'fixable', detail: 'Reader lines not cached yet: they can be made on this computer.' }]);
  assert.equal(nextRow(rows)?.challenge.id, 'pc-pixar');
  assert.equal(planSummary(rows), '4 challenges · 1 recorded · 2 held back · about 6 min to record');
  // Without the headquarters (the engine did not answer), nothing is called recorded or missing.
  assert.deepEqual(
    planRows(batch, null).map((r) => r.state),
    ['ready', 'ready', 'blocked', 'ready'],
  );
});

test('hooks that may name an item stay folded in a blind or produced challenge; the producer\'s plan is never in a row', async () => {
  const rows = planRows(batch, await headquarters(deps));
  assert.equal(hooksOpen('produced-challenge'), false);
  assert.equal(hooksOpen('blind-challenge'), false);
  assert.equal(hooksOpen('planned-entertainment'), true);
  assert.deepEqual(rows[0]!.hooks, { shown: [], hidden: 2 });
  assert.deepEqual(rows[3]!.hooks, { shown: ['Number one is not what you think'], hidden: 0 });
  // A hook that names an item (the fixture's SECRET-HOOK-ITEM) is not among what a blind row shows openly.
  assert.ok(!JSON.stringify(rows.map((r) => r.hooks.shown)).includes('SECRET-HOOK-ITEM'));
  // The row keeps the whole challenge for the hand-over, so what keeps the producer's plan (SECRET-ITEM-NAME)
  // and Gremlin's briefing (SECRET-COHOST-NOTE) off the screen is that the screens never read them directly:
  // checked in their source, so a later line rendering c.plan or briefing.cohost fails here. The producer's
  // hints reach Today only through day.ts producerHints, which shows them only from the engine's creator
  // view (where every sentence naming a blind item is already gone) or for planned entertainment.
  for (const file of ['Today.tsx', 'PhonePlan.tsx', 'StreamPlanCard.tsx', 'PairCard.tsx']) {
    const source = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'studio', 'src', 'today', file), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(code, /\??\.plan\b|\[['"]plan['"]\]|briefing\??\.cohost|talkingPoints|clipBets|\.conflicts\b|\.callbacks\b/, `${file} reads the producer's plan or Gremlin's briefing`);
  }
  // This fixture is the producer's full copy (no creator view): its blind challenges' hints stay hidden.
  for (const row of rows.filter((r) => !hooksOpen(r.challenge.preset))) {
    const hints = producerHints(row.challenge);
    assert.equal(hints.open, false, `${row.challenge.id}: a full copy of a blind game shows no hints`);
    assert.ok(!JSON.stringify(hints).includes('SECRET'), `${row.challenge.id}: nothing secret in what is shown`);
  }
});

test("the batch answer keeps each challenge's readiness and the stock per kind beside the batch", () => {
  const readiness = { challenges: [{ challengeId: 'pc-pixar', deckId: 'd', title: 't', ready: true, pictures: 'ready', brief: true, blocked: [], ruleBuiltShort: true }], ready: 1, lines: ['Ready to record: 1 of 1.'] };
  const stock = { kinds: [{ kind: 'mystery-draft', word: 'Mystery draft', decks: 2, unplayed: 0, daysLeftAtTwoADay: 0, line: 'x' }], decks: 2, unplayed: 0, lines: ['x'] };
  const read = readBatch(200, { ...batch, readiness, stock });
  assert.equal(read.kind, 'batch');
  assert.deepEqual(read.kind === 'batch' && read.readiness, readiness);
  assert.deepEqual(read.kind === 'batch' && read.stock, stock);
  // Something that is not a readiness or a stock is left out rather than half-read.
  const odd = readBatch(200, { ...batch, readiness: 'soon', stock: { kinds: 3 } });
  assert.ok(odd.kind === 'batch' && !('readiness' in odd) && !('stock' in odd));
});

test('waiting on you: what needs a look first, then the review, the long-show queue, edits and the schedule', async () => {
  const hq = await headquarters(deps);
  const lines = waitingLines(hq as unknown as StudioHq);
  assert.deepEqual(
    lines.map((l) => l.key),
    ['outbox', 'review', 'long', `edit-${EDITING}`, 'unedited', 'failed', 'interrupted', 'scheduled', 'legacy'],
  );
  assert.equal(lines[0]!.tone, 'bad');
  const review = lines.find((l) => l.key === 'review')!;
  assert.equal(review.text, '3 waiting for review in Publishing', 'the same number and words as the Publishing heading');
  assert.match(review.detail ?? '', /^2 Shorts the editor picked, 1 whole-game cut, from 2 recordings; 3 cuts to approve, 0 approved and waiting for destinations; the newest is /);
  assert.match(lines.find((l) => l.key === 'scheduled')!.detail ?? '', /^Next: Post o3 on youtube/);
  assert.equal(deckSummary(hq.decks).text, '3 of 4 decks can be recorded; 1 of those miss some pictures.');
  assert.deepEqual(voiceSummary(hq.voices), { ok: true, text: 'Cohost voice: Gemini 3.8 Live. Reader voice not set up (reveals shown, not spoken).' });
});

test('the computer opens on Today, the phone on its camera, and an address that names a tab keeps it', () => {
  assert.equal(startTab('', '', false), 'today');
  assert.equal(startTab('', '', true), 'live');
  assert.equal(startTab('#live', '', false), 'live');
  assert.equal(startTab('#publish', '', true), 'publish');
  assert.equal(startTab('#capture', '', false), 'capture');
  assert.equal(startTab('', '?autostart=5', false), 'capture', 'the automated capture test still starts where it did');
  assert.equal(startTab('#nonsense', '', false), 'today');
});
