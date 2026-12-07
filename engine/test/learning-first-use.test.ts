import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { DeckCheck } from '@yapped/shared';
import { forbidNetwork } from './fake-upload-post.js';
import { firstUsePath, handleLearning, type LearningDeps } from '../src/learning/routes.js';
import type { FirstUse } from '../src/learning/first-use.js';
import { JsonStore } from '../src/publish/store.js';

/**
 * The first-use path over fixture records: what each of the five steps says before anything is done,
 * after a directed challenge is recorded and cut, after Joel decides on it, and after a rehearsal. It
 * never writes a record, never enables a policy and never reaches the network.
 */

forbidNetwork();

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-first-use-'));
const projects = path.join(root, 'projects');
const publishing = path.join(projects, '_publishing');
const editing = path.join(root, 'editing');
fs.mkdirSync(projects, { recursive: true });
fs.mkdirSync(editing, { recursive: true });
after(() => fs.rmSync(root, { recursive: true, force: true }));

const NOW = Date.parse('2026-12-04T12:00:00.000Z');
const write = (rel: string, value: unknown) => {
  const file = path.join(projects, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
};

const block: DeckCheck = { severity: 'block', code: 'no-picture', message: 'Something in the deck needs fixing.' };
const warn: DeckCheck = { severity: 'warn', code: 'misheard', message: 'A name may be misheard.' };

const deps: LearningDeps = {
  now: () => NOW,
  publishingDir: () => publishing,
  projectsDir: () => projects,
  editingDir: () => editing,
  firstUse: {
    channels: async () => [{ id: 'main', name: 'Main', persona: 'gremlin', problems: [] }],
    models: () => [
      { id: 'gemini', label: 'Gemini Live', ready: true, needs: 'GEMINI_API_KEY' },
      { id: 'grok', label: 'Grok', ready: false, needs: 'FAL_KEY' },
    ],
    readerReady: () => false,
    decks: async () => [
      { id: 'blocked-deck', title: 'Blocked', format: 'blind-auction', checks: [block] },
      { id: 'played-deck', title: 'Played before', format: 'blind-ranking', checks: [] },
      { id: 'fresh-deck', title: 'Never played', format: 'blind-auction', checks: [warn] },
    ],
  },
};

function fingerprintTree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of fs.readdirSync(d).sort()) {
      const full = path.join(d, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else out.push(`${path.relative(dir, full)}:${stat.size}:${stat.mtimeMs}`);
    }
  };
  walk(dir);
  return out;
}

const step = (path: FirstUse, id: FirstUse['steps'][number]['id']) => path.steps.find((s) => s.id === id)!;

// An ordinary session that played a deck: it is not a directed challenge, so it does not count for step 2.
const ORDINARY = '2026-11-20-10-00-00-aaaaaa';
write(`${ORDINARY}/session.json`, { channel: 'main', persona: 'gremlin' });
write(`${ORDINARY}/deck/played-deck.json`, { id: 'played-deck', title: 'Played before', format: 'blind-ranking', items: [] });
write(`${ORDINARY}/capture-report.json`, { wallDurationSec: 300 });

test('before anything is done: every step says what is missing, and the challenge offers a deck no check blocks', async () => {
  const before = fingerprintTree(projects);
  const got = await firstUsePath(deps);
  assert.deepEqual(
    got.steps.map((s) => [s.n, s.id, s.state]),
    [
      [1, 'mappings', 'todo'],
      [2, 'challenge', 'todo'],
      [3, 'review', 'waiting'],
      [4, 'rehearsal', 'todo'],
      [5, 'publishing', 'waiting'],
    ],
  );
  const mappings = step(got, 'mappings');
  assert.ok(mappings.items.some((i) => i.label === 'Publishing profiles' && i.state === 'missing'), 'no profile recorded is said, not hidden');
  assert.ok(mappings.items.some((i) => i.label === 'Reader voice' && i.state === 'missing'));
  assert.ok(mappings.items.some((i) => i.label === 'Cohost voice' && i.state === 'ok' && /Gemini/.test(i.detail)));
  // The engine cannot see the browser's devices: it says so rather than calling them fine.
  assert.equal(mappings.items.find((i) => i.label === 'Camera and microphone')?.state, 'unknown');
  assert.ok(!JSON.stringify(got).includes('GEMINI_API_KEY='), 'no key value is ever read out');

  assert.equal(got.challenge.preset, 'produced-challenge');
  assert.equal(got.challenge.deck?.id, 'fresh-deck', 'a deck never played comes before one played, and a blocked deck is never offered');
  assert.equal(got.challenge.blocked, 1);
  assert.deepEqual(got.challenge.deck?.warnings, [warn]);
  assert.equal(got.review, null);
  assert.deepEqual(fingerprintTree(projects), before, 'reading the path changes nothing');
});

test('every deck blocked: no deck is offered, and why is said', async () => {
  const got = await firstUsePath({ ...deps, firstUse: { ...deps.firstUse, decks: async () => [{ id: 'blocked-deck', title: 'Blocked', format: 'blind-auction', checks: [block] }] } });
  assert.equal(got.challenge.deck, null);
  assert.match(got.challenge.why ?? '', /blocks a produced recording/);
  assert.equal(step(got, 'challenge').state, 'todo');
});

const DIRECTED = '2026-12-03-20-00-00-bbbbbb';

test('a recorded, cut directed challenge: step 2 is done and step 3 offers the complete cut and the best moment', async () => {
  write(`${DIRECTED}/session.json`, { channel: 'main', persona: 'gremlin' });
  write(`${DIRECTED}/deck/fresh-deck.json`, { id: 'fresh-deck', title: 'Never played', format: 'blind-auction', items: [] });
  write(`${DIRECTED}/production.json`, { deckId: 'fresh-deck', preset: 'produced-challenge', policy: { performance: 'directed' } });
  write(`${DIRECTED}/capture-report.json`, { wallDurationSec: 420 });
  write(`${DIRECTED}/produce.json`, {
    status: 'done',
    step: '2 Shorts ready',
    shorts: [
      { id: 'the-sword', title: 'The sword', rendered: true, belowBar: true },
      { id: 'the-tiger', title: 'The tiger', rendered: true },
    ],
  });
  write(`${DIRECTED}/edits/whole-game.json`, { title: 'The whole game', cuts: [{ startSec: 0, endSec: 400 }] });
  write(`${DIRECTED}/episode/episode.mp4`, 'not really a video');

  const got = await firstUsePath(deps);
  assert.equal(step(got, 'challenge').state, 'done');
  assert.equal(got.review?.sessionId, DIRECTED);
  assert.deepEqual(got.review?.completeCut, { id: 'episode', title: 'The whole game' });
  assert.deepEqual(got.review?.bestMoment, { id: 'the-tiger', title: 'The tiger', belowBar: false }, "the picker's first Short above the bar: one below it is never offered");
  assert.equal(step(got, 'review').state, 'todo');
  // The ordinary session never stands in for the directed one, and the next challenge is a deck not yet played.
  assert.notEqual(got.review?.sessionId, ORDINARY);
  assert.equal(got.challenge.deck?.id, 'played-deck', 'with every deck played, the one played longest ago comes next');
});

test("Joel's decision on the cut finishes step 3", async () => {
  write('_posting/posts.json', { a: { key: `${DIRECTED}/the-tiger`, status: 'skipped', title: 'The tiger', updatedAt: '2026-12-04T10:00:00.000Z' } });
  const got = await firstUsePath(deps);
  assert.equal(step(got, 'review').state, 'done');
  assert.equal(got.review?.decisions, 1);
});

test('a rehearsal that ran and ended finishes step 4; one still running does not', async () => {
  write('_shows/first-show/show.json', { v: 1, rundown: { title: 'First' }, rehearsal: true, begunAt: NOW - 3_600_000, endedAt: null });
  assert.equal(step(await firstUsePath(deps), 'rehearsal').state, 'todo');
  write('_shows/first-show/show.json', { v: 1, rundown: { title: 'First' }, rehearsal: true, begunAt: NOW - 3_600_000, endedAt: NOW - 1_800_000 });
  write('_shows/broken/show.json', '{ not json');
  const got = await firstUsePath(deps);
  assert.equal(step(got, 'rehearsal').state, 'done');
  assert.ok(got.unreadable.includes('_shows/broken/show.json'), 'a broken show is named, not skipped silently');
});

test('publishing policy is only ever "yours" once a destination is connected by a real check, and is never changed', async () => {
  const store = new JsonStore(publishing);
  const policy = { approval: 'manual', autopilot: { on: false, perDay: 0, kinds: [] }, shortTimes: [], longTimes: [], visibility: 'public' };
  await store.write('profiles/main.json', { v: 1, id: 'main', name: 'Main', timezone: 'America/New_York', channels: ['main'], policy, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' });
  // Marked connected by a fixture: never trusted as connected.
  await store.write('destinations/main.tiktok.json', { v: 1, id: 'main.tiktok', profileId: 'main', platform: 'tiktok', uploadPostProfile: 'joel', handle: 'joel', health: { state: 'connected', source: 'fixture' }, updatedAt: '2026-11-01T00:00:00.000Z' });
  let got = await firstUsePath(deps);
  assert.equal(step(got, 'publishing').state, 'waiting');
  assert.equal(step(got, 'mappings').items.find((i) => i.label === 'Main on tiktok')?.state, 'unknown');

  await store.write('destinations/main.youtube.json', { v: 1, id: 'main.youtube', profileId: 'main', platform: 'youtube', uploadPostProfile: 'joel', health: { state: 'connected', source: 'discovery', checkedAt: '2026-12-01T00:00:00.000Z' }, updatedAt: '2026-12-01T00:00:00.000Z' });
  const before = fingerprintTree(projects);
  got = await firstUsePath(deps);
  const pub = step(got, 'publishing');
  assert.equal(pub.state, 'yours');
  assert.match(pub.items[0]!.detail, /autopilot off/);
  assert.match(pub.items[0]!.detail, /Connected: youtube\./);
  assert.equal(pub.link?.tab, 'publish', 'a link, never an action');
  assert.deepEqual(fingerprintTree(projects), before);
});

test('the route answers GET only', async () => {
  const guard = { token: 'tok', tooMany: () => false } as unknown as Parameters<typeof handleLearning>[3];
  const server = http.createServer((req, res) => {
    handleLearning(req, res, new URL(req.url ?? '/', 'http://x'), guard, deps)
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
    const got = await ask('/api/learning/first-use');
    assert.equal(got.status, 200);
    assert.equal((JSON.parse(got.body) as FirstUse).steps.length, 5);
    assert.equal((await ask('/api/learning/first-use', 'POST')).status, 405);
  } finally {
    server.close();
  }
});
