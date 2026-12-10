import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

/**
 * Opening Today never makes the producer's batch. The producer's GET /api/production/batches/today makes
 * one (a batch file and a brief per challenge) when there is none, so the studio's Today and the phone's
 * plan read the kept batches' list and today's batch by id instead, and only Joel's "Prepare today's plan"
 * press asks the making path. Run against the producer's real routes on an empty temporary projects
 * folder, with fetch failing the test, the folder fingerprinted before and after.
 */
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-today-batch-'));
process.env.YAPPED_PROJECTS = projects;
delete process.env.YAPPED_SHOWRUNNER_MODEL;
after(() => fs.rmSync(projects, { recursive: true, force: true }));
globalThis.fetch = (async () => {
  throw new Error('no network in a test');
}) as typeof fetch;

const { batchRoutes } = await import('../src/production/batch-routes.js');
const { dayOf } = await import('../src/production/showrunner.js');
const { getDeck } = await import('../src/game/decks.js');
const { findTodayBatch, prepareTodayBatch, phonePlanRows, PREPARE_TODAY_PATH } = await import('../../studio/src/today/view.js');

const NOW = Date.parse('2026-12-04T15:00:00Z');

/** Every file under the folder, with its size and time. */
function fingerprint(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        out.push(`${p}/`);
        walk(p);
      } else {
        const st = fs.statSync(p);
        out.push(`${p} ${st.size} ${st.mtimeMs}`);
      }
    }
  };
  walk(dir);
  return out.sort();
}

async function serve() {
  const handle = batchRoutes({
    getDeck,
    modelOn: () => false,
    writer: async () => null,
    refreshTrends: async () => null,
    cohost: async () => 'gremlin',
    now: () => NOW,
  });
  const asked: string[] = [];
  const server = http.createServer((req, res) => {
    asked.push(req.url!);
    handle(req, res, new URL(req.url!, 'http://x'), { tooMany: () => false })
      .then((done) => {
        if (!done) res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not found"}');
      })
      .catch((err: { status?: number; message: string }) => res.writeHead(err.status ?? 400).end(JSON.stringify({ error: err.message })));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const get = async (p: string) => {
    const res = await new Promise<http.IncomingMessage>((resolve) => http.get(`http://127.0.0.1:${port}${p}`, resolve));
    let body = '';
    for await (const chunk of res) body += chunk;
    return { status: res.statusCode!, json: async () => JSON.parse(body) as unknown };
  };
  return { get, asked, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test('opening Today (and refreshing it) reads only: no batch is made until Joel presses Prepare', async () => {
  const api = await serve();
  const day = dayOf(NOW);
  try {
    const before = fingerprint(projects);
    for (let i = 0; i < 3; i += 1) {
      const answer = await findTodayBatch(api.get, day);
      assert.deepEqual(answer, { kind: 'none', why: "The producer has not prepared today's plan yet.", canPrepare: true });
    }
    assert.deepEqual(fingerprint(projects), before, 'opening Today wrote nothing');
    assert.ok(!api.asked.includes(PREPARE_TODAY_PATH), 'the making path was never asked');

    // The press: the producer prepares by the plain rules, writing the batch and its briefs.
    const made = await prepareTodayBatch(api.get);
    assert.equal(made.kind, 'batch');
    assert.notDeepEqual(fingerprint(projects), before);

    // From then on, opening Today finds that same batch by reading, and writes nothing more.
    const after1 = fingerprint(projects);
    const found = await findTodayBatch(api.get, day);
    assert.equal(found.kind, 'batch');
    assert.equal(found.kind === 'batch' && made.kind === 'batch' && found.batch.id, made.kind === 'batch' && made.batch.id);
    assert.deepEqual(fingerprint(projects), after1);
    // The creator's view, as the making path gives it.
    assert.deepEqual(found.kind === 'batch' && found.batch.challenges.map((c) => c.id), made.kind === 'batch' && made.batch.challenges.map((c) => c.id));

    // A later day with nothing made yet keeps the newest earlier list up, marked as carried over, so
    // games Joel has not recorded do not vanish at midnight; an earlier day never sees a later one.
    const next = await findTodayBatch(api.get, '2099-01-01');
    assert.equal(next.kind === 'batch' && next.carried, true);
    assert.equal(next.kind === 'batch' && made.kind === 'batch' && next.batch.id, made.kind === 'batch' && made.batch.id);
    assert.equal((await findTodayBatch(api.get, '2000-01-01')).kind, 'none');
    assert.deepEqual(fingerprint(projects), after1);
  } finally {
    await api.close();
  }
});

test('the producer not there yet, or failing, is said plainly; only a reachable producer offers Prepare', async () => {
  const fake = (status: number, body: unknown) => async () => ({ status, json: async () => body });
  assert.deepEqual(await findTodayBatch(fake(404, { error: 'not found' }), '2026-12-04'), { kind: 'none', why: 'The producer has not prepared a batch for today.' });
  assert.deepEqual(await findTodayBatch(fake(500, { error: 'The producer could not read its folder.' }), '2026-12-04'), { kind: 'error', why: 'The producer could not read its folder.' });
  assert.equal((await findTodayBatch(fake(200, { hello: 1 }), '2026-12-04')).kind, 'error');
  // Two of today's: the newest is read, by id.
  const asked: string[] = [];
  const two = async (p: string) => {
    asked.push(p);
    if (p === '/api/production/batches')
      return { status: 200, json: async () => [
        { id: '2026-12-04-aaaaaa', day: '2026-12-04', createdAt: '2026-12-04T09:00:00Z', challenges: 3 },
        { id: '2026-12-04-bbbbbb', day: '2026-12-04', createdAt: '2026-12-04T11:00:00Z', challenges: 3 },
        { id: '2026-12-03-cccccc', day: '2026-12-03', createdAt: '2026-12-04T12:00:00Z', challenges: 3 },
      ] };
    return { status: 404, json: async () => ({ error: 'Unknown batch.' }) };
  };
  // Gone between the two reads: as if there were none.
  assert.deepEqual(await findTodayBatch(two, '2026-12-04'), { kind: 'none', why: "The producer has not prepared today's plan yet.", canPrepare: true });
  assert.deepEqual(asked, ['/api/production/batches', '/api/production/batches/2026-12-04-bbbbbb']);
});

test('the phone shows the plan only once the records are read, so nothing recorded or gone looks ready', () => {
  const batch = {
    kind: 'batch' as const,
    batch: {
      v: 1 as const,
      id: 'b',
      createdAt: '',
      day: '2026-12-04',
      sources: [],
      challenges: [
        { v: 1, id: 'c1', createdAt: '', deckId: 'here', format: 'blind-ranking', title: 'Done already', why: [], hooks: [], style: 'authentic', preset: 'produced-challenge', briefId: 'brief-1', assets: [], blocked: [], minutes: 5, plan: { conflicts: [], talkingPoints: [], callbacks: [], clipBets: [] }, briefing: { creator: '', cohost: '' }, madeBy: 'x' },
        { v: 1, id: 'c2', createdAt: '', deckId: 'gone', format: 'blind-ranking', title: 'Deck gone', why: [], hooks: [], style: 'authentic', preset: 'produced-challenge', briefId: 'brief-2', assets: [], blocked: [], minutes: 5, plan: { conflicts: [], talkingPoints: [], callbacks: [], clipBets: [] }, briefing: { creator: '', cohost: '' }, madeBy: 'x' },
      ],
    },
  } as unknown as Parameters<typeof phonePlanRows>[0];
  // Still asking, or the records could not be read: nothing, and the sheet's own list carries on.
  assert.equal(phonePlanRows(batch, undefined), null);
  assert.equal(phonePlanRows(batch, null), null);
  assert.equal(phonePlanRows(null, { decks: [], recordedBriefs: {} }), null);
  const rows = phonePlanRows(batch, { decks: [{ id: 'here' }] as never, recordedBriefs: { 'brief-1': ['2026-12-04-10-00-00-aaaaaa'] } })!;
  assert.deepEqual(rows.map((r) => r.state), ['recorded', 'blocked']);
  assert.equal(rows.filter((r) => r.state === 'ready').length, 0, 'nothing to arm');
});
