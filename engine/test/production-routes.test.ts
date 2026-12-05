import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Deck } from '@yapped/shared';

/**
 * The production routes over HTTP, on a server of the test's own (port 0) with stand-ins for the
 * model, the profiles and the machine: presets, making, reading and editing a brief, committing its
 * order, the preflight and a deck's checks. The studio is the creator's screen, so a brief is shown as
 * the creator may see it unless the producer's whole view is asked for.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-production-routes-'));
const { productionRoutes } = await import('../src/production/routes.js');
const { decksDir } = await import('../src/game/decks.js');
const { UserError, sendJson } = await import('../src/http-util.js');
type ProductionRouteDeps = import('../src/production/routes.js').ProductionRouteDeps;

const NOW = Date.parse('2026-12-04T12:00:00Z');
const realDeck = (id: string): Deck => JSON.parse(fs.readFileSync(path.join(decksDir, `${id}.json`), 'utf8')) as Deck;
let pictures = (_rel: string) => true;
let limited = false;
const limits: string[] = [];
let asked = 0;

const deps: ProductionRouteDeps = {
  getDeck: async (id) => {
    if (!fs.existsSync(path.join(decksDir, `${id}.json`))) throw new UserError('Unknown deck.', 404);
    return realDeck(id);
  },
  deckWrittenAt: async () => NOW,
  writer: async () => ({
    name: 'fake model',
    write: async () => ((asked += 1), JSON.stringify({ promise: 'Two players draft strangers for a long wait.', opportunities: [{ id: 'early', when: { kind: 'quiet', ms: 15_000 }, cue: 'Ask who he would pick', why: 'A quiet start.' }] })),
  }),
  cohostFor: async (profileId) => {
    if (profileId && profileId !== 'main') throw new UserError(`There is no profile called "${profileId}".`);
    return 'gremlin';
  },
  preflight: {
    freeBytes: async () => 400 * 1024 ** 3,
    liveOpen: () => 0,
    maxLive: 2,
    channels: async () => [{ id: 'main', name: 'Main', persona: 'gremlin', posting: {} }],
    channelProblems: async () => [],
    models: () => [{ id: 'gemini', label: 'Gemini Live', ready: true }],
    readerReady: () => true,
    loadBrief: async () => Promise.reject(new UserError('Unknown brief.', 404)),
    getDeck: async (id) => realDeck(id),
    deckWrittenAt: async () => NOW,
    whyNotStudio: () => null,
    pictureExists: (rel) => pictures(rel),
  },
  now: () => NOW,
};

const handle = productionRoutes(deps);
let server: http.Server;
let base = '';
before(async () => {
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (!(await handle(req, res, url, { tooMany: (key: string) => (limits.push(key), limited) }))) sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      // As the engine's server answers a UserError: its status and its message.
      sendJson(res, err instanceof UserError ? err.status : 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

async function call(method: string, route: string, body?: unknown) {
  const res = await fetch(`${base}${route}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

test('the presets are listed with their names and policies', async () => {
  const { status, body } = await call('GET', '/api/production/presets');
  assert.equal(status, 200);
  assert.deepEqual((body as unknown as { id: string }[]).map((p) => p.id), ['blind-challenge', 'produced-challenge', 'planned-entertainment']);
  assert.equal((body as unknown as { name: string; policy: { reveal: string } }[])[1]!.policy.reveal, 'curated');
});

test('a brief is made, kept, listed, and shown to the creator without its items', async () => {
  const deck = realDeck('mystery-7c2e');
  const made = await call('POST', '/api/production/briefs', { deckId: 'mystery-7c2e', preset: 'produced-challenge', useModel: false });
  assert.equal(made.status, 200);
  assert.equal(made.body.view, 'creator');
  assert.equal(made.body.madeBy, 'plain');
  assert.deepEqual(made.body.items, []);
  assert.deepEqual(made.body.order.ids, []);
  assert.equal(made.body.title, 'Mystery draft 7c2e');
  const shown = JSON.stringify(made.body).toLowerCase();
  for (const item of deck.items) assert.ok(!shown.includes(item.name.toLowerCase()), item.name);
  assert.ok(!shown.includes('lift'), 'the hidden category');
  assert.ok(fs.existsSync(path.join(process.env.YAPPED_PROJECTS!, '_briefs', `${made.body.id}.json`)));

  const listed = await call('GET', '/api/production/briefs');
  assert.ok((listed.body as unknown as { id: string }[]).some((b) => b.id === made.body.id));
  const full = await call('GET', `/api/production/briefs/${made.body.id}?view=full`);
  assert.equal(full.body.view, 'full');
  assert.equal(full.body.items.length, deck.items.length);
  assert.ok(full.body.order.ids.length > 0);
  assert.equal((await call('GET', `/api/production/briefs/${made.body.id}`)).body.view, 'creator');
  assert.equal((await call('GET', '/api/production/briefs/no-such-brief')).status, 404);
});

test('a model brief goes through the configured writer and the rate limit; an unknown profile is refused', async () => {
  const before = asked;
  const made = await call('POST', '/api/production/briefs', { deckId: 'draft-bunker', preset: 'produced-challenge' });
  assert.equal(made.status, 200);
  assert.equal(made.body.madeBy, 'fake model');
  assert.equal(made.body.promise, 'Two players draft strangers for a long wait.');
  assert.equal(asked, before + 1);
  assert.ok(limits.includes('production-briefs'));
  limited = true;
  try {
    assert.equal((await call('POST', '/api/production/briefs', { deckId: 'draft-bunker', preset: 'produced-challenge' })).status, 429);
    // The plain producer costs nothing, so it is not limited.
    assert.equal((await call('POST', '/api/production/briefs', { deckId: 'draft-bunker', preset: 'produced-challenge', useModel: false })).status, 200);
  } finally {
    limited = false;
  }
  const ghost = await call('POST', '/api/production/briefs', { deckId: 'draft-bunker', preset: 'produced-challenge', profileId: 'ghost', useModel: false });
  assert.equal(ghost.status, 400);
  assert.match(ghost.body.error, /no profile called "ghost"/);
  assert.equal((await call('POST', '/api/production/briefs', { preset: 'produced-challenge' })).status, 400);
  assert.equal((await call('POST', '/api/production/briefs', { deckId: 'draft-bunker', preset: 'late-night' })).status, 400);
});

test('a brief is edited, and an edit that would tell a blind creator an item is refused without naming it', async () => {
  const made = await call('POST', '/api/production/briefs', { deckId: 'mystery-7c2e', preset: 'produced-challenge', useModel: false });
  const id = made.body.id as string;
  const edited = await call('PATCH', `/api/production/briefs/${id}`, { opening: 'Who spends first, and on what kind of person.' });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.opening, 'Who spends first, and on what kind of person.');
  const leak = await call('PATCH', `/api/production/briefs/${id}`, { briefing: { creator: 'Shrek comes up early.' } });
  assert.equal(leak.status, 400);
  assert.doesNotMatch(leak.body.error, /shrek/i);
  // The edit that was refused left the brief as it was.
  assert.equal((await call('GET', `/api/production/briefs/${id}?view=full`)).body.opening, 'Who spends first, and on what kind of person.');
});

test('committing the order stamps it before recording; an order that blocks is refused without naming the item', async () => {
  const made = await call('POST', '/api/production/briefs', { deckId: 'draft-bunker', preset: 'produced-challenge', useModel: false });
  const id = made.body.id as string;
  const planned = (await call('GET', `/api/production/briefs/${id}?view=full`)).body.order.ids as string[];
  const committed = await call('POST', `/api/production/briefs/${id}/order`, {});
  assert.equal(committed.status, 200);
  assert.equal(committed.body.order.committedAt, new Date(NOW).toISOString());
  assert.deepEqual(committed.body.order.ids, [], 'the creator is shown that it is committed, not what it is');
  assert.deepEqual((await call('GET', `/api/production/briefs/${id}?view=full`)).body.order.ids, planned);
  // A given order naming an item the deck does not have, and one whose first item has no picture.
  assert.equal((await call('POST', `/api/production/briefs/${id}/order`, { ids: ['nope'] })).status, 400);
  const deck = realDeck('draft-bunker');
  const bare = planned[0]!;
  pictures = (rel) => !rel.endsWith(`/${bare}.jpg`);
  try {
    const blocked = await call('POST', `/api/production/briefs/${id}/order`, { ids: planned });
    assert.equal(blocked.status, 400);
    assert.match(blocked.body.error, /cannot be committed: Some items have no picture\./);
    assert.ok(!blocked.body.error.includes(deck.items.find((item) => item.id === bare)!.name));
  } finally {
    pictures = () => true;
  }
  // A seeded brief has nothing to commit.
  const seeded = await call('POST', '/api/production/briefs', { deckId: 'draft-bunker', preset: 'blind-challenge', useModel: false });
  const refused = await call('POST', `/api/production/briefs/${seeded.body.id}/order`, {});
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /from a seed/);
});

test('the preflight and a deck\'s checks are answered; a deck\'s checks name no item unless the full view is asked for', async () => {
  const report = await call('POST', '/api/production/preflight', { model: 'gemini', profileId: 'main', preset: 'produced-challenge', deckId: 'draft-bunker' });
  assert.equal(report.status, 200);
  assert.ok((report.body.items as { id: string }[]).some((i) => i.id === 'production'));
  assert.equal(report.body.at, new Date(NOW).toISOString());
  pictures = () => false;
  try {
    const redacted = await call('GET', '/api/production/decks/draft-bunker/checks');
    assert.ok((redacted.body as unknown as { itemIds?: string[] }[]).every((c) => !c.itemIds));
    const full = await call('GET', '/api/production/decks/draft-bunker/checks?view=full');
    assert.ok((full.body as unknown as { itemIds?: string[] }[]).some((c) => c.itemIds?.length));
  } finally {
    pictures = () => true;
  }
  // The deck's checks before a brief are the brief's: the premise weighed as it is said, so a goal
  // ending "against the other lineup" is no note here either.
  const gta = await call('GET', '/api/production/decks/draft-gta-protagonist-8eee/checks?view=full');
  assert.ok(!(gta.body as unknown as { code: string }[]).some((c) => c.code === 'long-premise'));
  assert.equal((await call('GET', '/api/production/nothing-here')).status, 404);
});
