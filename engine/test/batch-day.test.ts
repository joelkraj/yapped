import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

/**
 * A batch for a named day (production/showrunner.ts makeBatch, batch-routes.ts): today or tomorrow, made
 * the night before; the route refuses any other day in a sentence, every batch answer carries readiness
 * and stock, and GET today is unchanged. The producer's model is on by default only with a key, and never
 * by itself under the test runner. Temporary projects folder; fetch fails the test.
 */
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-batch-day-'));
process.env.YAPPED_PROJECTS = projects;
delete process.env.YAPPED_SHOWRUNNER_MODEL;
globalThis.fetch = (async () => {
  throw new Error('no network in a test');
}) as typeof fetch;

const { makeBatch, dayOf, listBatches } = await import('../src/production/showrunner.js');
const { batchRoutes, batchDay, showrunnerModelOn } = await import('../src/production/batch-routes.js');
const { getDeck } = await import('../src/game/decks.js');

const NOW = Date.parse('2026-12-09T15:00:00Z');
const TZ = 'UTC';
const TODAY = dayOf(NOW, TZ);
const TOMORROW = '2026-12-10';

async function serve(handle: ReturnType<typeof batchRoutes>) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    handle(req, res, url, { tooMany: () => false })
      .then((done) => {
        if (!done) res.writeHead(404).end('{}');
      })
      .catch((err) => res.writeHead(err.status ?? 400).end(JSON.stringify({ error: err.message })));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const call = async (method: string, at: string, body?: unknown) => {
    const res = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: at, method, headers: { 'content-type': 'application/json' } }, (r) => {
        let text = '';
        r.on('data', (chunk) => (text += chunk));
        r.on('end', () => resolve({ status: r.statusCode ?? 0, text }));
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
    return { status: res.status, json: JSON.parse(res.text) as Record<string, unknown> };
  };
  return { call, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test('makeBatch({ day: tomorrow }) returns a batch whose day is tomorrow', async () => {
  const batch = await makeBatch({ now: NOW, day: TOMORROW, timeZone: TZ, drafts: 0 });
  assert.equal(batch.day, TOMORROW);
  assert.ok(batch.id.startsWith(`${TOMORROW}-`));
  assert.ok((await listBatches()).some((b) => b.id === batch.id));
  // Without a day it is today, in the time zone given.
  assert.equal((await makeBatch({ now: NOW, timeZone: TZ, drafts: 0 })).day, TODAY);
});

test('a day is today or tomorrow in Joel\'s time zone; anything else is refused in a sentence', () => {
  assert.equal(batchDay(undefined, NOW, TZ), TODAY);
  assert.equal(batchDay(TODAY, NOW, TZ), TODAY);
  assert.equal(batchDay(TOMORROW, NOW, TZ), TOMORROW);
  assert.throws(() => batchDay('2026-12-11', NOW, TZ), /A batch can be made for today \(2026-12-09\) or tomorrow \(2026-12-10\), not "2026-12-11"\./);
  assert.throws(() => batchDay('2026-12-08', NOW, TZ), /or tomorrow/);
  assert.throws(() => batchDay(42, NOW, TZ), /not that\./);
  // At 23:30 in Kolkata it is already the 10th there: tomorrow is the 11th.
  const late = Date.parse('2026-12-09T18:30:00Z');
  assert.equal(batchDay('2026-12-11', late, 'Asia/Kolkata'), '2026-12-11');
});

test('the route makes a batch for tomorrow, refuses another day, and every batch answer carries readiness and stock', async () => {
  const api = await serve(batchRoutes({ getDeck, modelOn: () => false, writer: async () => null, refreshTrends: async () => null, cohost: async () => 'gremlin', now: () => NOW, timeZone: TZ }));
  try {
    const made = await api.call('POST', '/api/production/batches', { day: TOMORROW });
    assert.equal(made.status, 200, JSON.stringify(made.json));
    assert.equal(made.json.day, TOMORROW);
    const ready = made.json.readiness as { challenges: { ready: boolean; ruleBuiltShort: boolean; brief: boolean; blocked: string[] }[]; lines: string[] };
    assert.equal(ready.challenges.length, (made.json.challenges as unknown[]).length);
    assert.match(ready.lines[0]!, /^Ready to record: \d of \d\.$/);
    assert.ok(ready.challenges.every((c) => c.brief));
    const stock = made.json.stock as { kinds: { kind: string; unplayed: number; line: string }[]; lines: string[] };
    assert.ok(stock.kinds.some((k) => k.kind === 'mystery-draft'));
    assert.ok(stock.lines.every((line) => /^.+: \d+ unplayed decks?, \d+ days? left at two a day\.$/.test(line)), stock.lines.join('\n'));

    const refused = await api.call('POST', '/api/production/batches', { day: '2026-12-12' });
    assert.equal(refused.status, 400);
    assert.match(String(refused.json.error), /^A batch can be made for today \(2026-12-09\) or tomorrow \(2026-12-10\)/);

    // GET today: today's batch, made by the plain rules when there is none, with readiness and stock too.
    const today = await api.call('GET', '/api/production/batches/today');
    assert.equal(today.status, 200);
    assert.equal(today.json.day, TODAY);
    assert.ok(today.json.readiness && today.json.stock);
    const byId = await api.call('GET', `/api/production/batches/${made.json.id}`);
    assert.ok(byId.json.readiness && byId.json.stock);
  } finally {
    await api.close();
  }
});

test('the producer\'s model is on by default with a language-model key, off with YAPPED_SHOWRUNNER_MODEL=off, and never by itself under the test runner', () => {
  const key = () => true;
  const none = () => false;
  assert.equal(showrunnerModelOn({}, key), true);
  assert.equal(showrunnerModelOn({}, none), false);
  assert.equal(showrunnerModelOn({ YAPPED_SHOWRUNNER_MODEL: 'off' }, key), false);
  assert.equal(showrunnerModelOn({ YAPPED_SHOWRUNNER_MODEL: 'on' }, none), true);
  assert.equal(showrunnerModelOn({ NODE_TEST_CONTEXT: 'child-v8' }, key), false);
  assert.equal(showrunnerModelOn({ NODE_TEST_CONTEXT: 'child-v8', YAPPED_SHOWRUNNER_MODEL: 'on' }, none), true);
  // And here, under the runner with the switch blank, it is off whatever this machine holds.
  assert.equal(showrunnerModelOn(), false);
});

test('with the model on and its budget spent, the plain rules make the batch, the model is never asked, and the batch says why', async () => {
  let asked = 0;
  const api = await serve(batchRoutes({ getDeck, modelOn: () => true, modelBudget: () => 'The models budget for today is spent.', writer: async () => ((asked += 1), null), refreshTrends: async () => ((asked += 1), null), cohost: async () => 'gremlin', now: () => NOW, timeZone: TZ }));
  try {
    const made = await api.call('POST', '/api/production/batches', {});
    assert.equal(made.status, 200, JSON.stringify(made.json));
    assert.equal(asked, 0);
    const model = (made.json.sources as { name: string; detail: string }[]).find((s) => s.name === "The producer's model")!;
    assert.equal(model.detail, 'Not used: The models budget for today is spent. The plain rules on this computer prepared everything.');
  } finally {
    await api.close();
  }
});
