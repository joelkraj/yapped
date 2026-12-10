import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';

/**
 * Both days walked through the engine's mounted handler chain (server.ts engineHandlers), the way the
 * studio walks them: no engine started, no port opened, no key, and a fetch that throws, so any request
 * to a provider would show. The games' day: GET /api/day, the one free press (POST /api/day/prepare with
 * model false), the batch it made. The stream's day: the plan, tonight's show made from it, begun, its
 * items moved, the forecast with the desk's nudge, then the pair record read and a line kept. Every answer
 * is 200, and each is read by Today's own readers (studio/src/today/day.ts) to prove the two sides agree.
 */
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-day-walk-'));
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-day-walk-channels-'));
const asked: string[] = [];
globalThis.fetch = (async (input: unknown) => {
  asked.push(String(input instanceof Request ? input.url : input));
  throw new Error('no network in a test');
}) as typeof fetch;

(await import('../src/show/obs-link.js')).pinObsForTests('off');
const { engineHandlers } = await import('../src/server.js');
const { UserError } = await import('../src/http-util.js');
const { localDay } = await import('../src/day.js');
const today = await import('../../studio/src/today/day.js');
type Guard = import('../src/guard.js').Guard;
// (After the imports: a .env at the repo root is applied when they load. This walk uses no key at all.)
for (const key of ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'FAL_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'ELEVENLABS_API_KEY', 'UPLOAD_POST_API_KEY', 'YOUTUBE_API_KEY', 'YAPPED_SHOWRUNNER_MODEL', 'YAPPED_PREP_AT', 'YAPPED_WATCH_NUDGE_SEC']) delete process.env[key];
process.env.YAPPED_PERSONA = 'gremlin';
process.env.YAPPED_CREATOR = 'Joel';

const guard = { refuse: () => null, tooMany: () => false, token: 'test-token' } as unknown as Guard;

/** One request through the chain, as the server hands it on after its guard. */
async function call(method: string, target: string, body?: unknown): Promise<{ status: number; body: any; handled: boolean }> {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url: target, headers: { 'content-type': 'application/json', 'x-yapped-token': 'test-token' } }) as unknown as http.IncomingMessage;
  const answer = { status: 0, text: '', type: 'application/json' };
  const res = {
    headersSent: false,
    setHeader: () => undefined,
    writeHead(status: number, headers: Record<string, string> = {}) {
      answer.status = status;
      answer.type = headers['content-type'] ?? answer.type;
      return res;
    },
    end(data: string | Buffer = '') {
      answer.text = data.toString();
    },
  } as unknown as http.ServerResponse;
  try {
    const handled = await engineHandlers(req, res, new URL(target, 'http://127.0.0.1'), guard);
    if (!handled) return { status: 404, body: { error: 'not found' }, handled: false };
  } catch (err) {
    // As the server answers a refusal.
    return { status: err instanceof UserError ? err.status : 500, body: { error: err instanceof Error ? err.message : String(err) }, handled: true };
  }
  return { status: answer.status, body: answer.type.includes('json') && answer.text ? JSON.parse(answer.text) : answer.text, handled: true };
}

const ok = (got: { status: number; body: any }, what: string) => assert.equal(got.status, 200, `${what}: ${JSON.stringify(got.body).slice(0, 300)}`);
/** The paid providers: none may be asked anything on this walk. */
const PROVIDERS = /anthropic|openrouter|fal\.(ai|run)|generativelanguage|googleapis\.com\/(?!youtube)|openai|elevenlabs|upload-post|restream/i;

test('both days through the mounted routes: every answer 200, read by Today as it is, and no provider asked', async () => {
  const day = localDay(Date.now());

  // ---- The games' day ----
  const before = await call('GET', `/api/day?day=${day}`);
  ok(before, 'GET /api/day');
  assert.equal(before.body.day, day);
  assert.equal(before.body.status.state, 'not-prepared');
  assert.ok(before.body.keeper, 'the keeper rides along');
  assert.equal(before.body.keeper.state, 'no-key');
  const read = today.readDay(before.body);
  assert.ok(read && read.status, 'Today reads the status');
  assert.match(today.prepLine(read!.status).text, /^Not prepared: /);
  assert.ok(read!.paid.length >= 5 && read!.paid.every((p) => p.keyPresent === false), 'every paid step says no key here');
  for (const row of today.paidRows(read!.paid)) assert.doesNotMatch(row.cost, /\$0(?:\.0+)?(?![\d.])/, 'an unmeasured cost is never shown as $0');

  const estimate = await call('GET', '/api/day/estimate?what=games');
  ok(estimate, 'GET /api/day/estimate');
  assert.ok(today.readEstimate(estimate.body), 'Today reads the estimate');
  assert.equal(today.estimateView(today.readEstimate(estimate.body)!).cost, 'Cost not known: the engine did not say.');

  // Joel's own find in the inbox first, so tonight has a post in it whatever the feeds gave.
  const find = await call('POST', '/api/stream/inbox', { text: 'Cereal is a soup and I will not be taking questions.', author: '@joel.example', via: 'Bluesky' });
  ok(find, 'POST /api/stream/inbox');

  const prepared = await call('POST', '/api/day/prepare', today.prepareRequest(day).body);
  ok(prepared, 'POST /api/day/prepare');
  const result = today.readPrepResult(prepared.body);
  assert.ok(result, 'Today reads the prepare answer');
  assert.equal(prepared.body.model, false);
  assert.deepEqual(prepared.body.steps.map((s: { name: string }) => s.name), ['pair', 'topics', 'paid topics', 'pitches', 'games', 'stream', 'sharpen', 'video reads']);
  for (const name of ['paid topics', 'sharpen', 'video reads']) assert.equal(prepared.body.steps.find((s: { name: string }) => s.name === name).state, 'skipped', `${name} is not run on the free press`);
  for (const name of ['games', 'stream']) assert.equal(prepared.body.steps.find((s: { name: string }) => s.name === name).state, 'done', JSON.stringify(prepared.body.steps));
  assert.equal(prepared.body.spent.usd, 0);
  assert.equal(prepared.body.spent.unknownCalls, 0);
  for (const line of today.stepLines(result!)) assert.ok(!/^(paid topics|video reads):/.test(line.text), `each step has its word on Today: ${line.text}`);

  const after = await call('GET', `/api/day?day=${day}`);
  ok(after, 'GET /api/day after');
  assert.equal(after.body.status.state, 'prepared');
  assert.match(today.prepLine(today.readDay(after.body)!.status).text, /^Prepared \d\d:\d\d \(from Today\)/);

  const batches = await call('GET', '/api/production/batches');
  ok(batches, 'GET /api/production/batches');
  const batchId = prepared.body.games.batchId as string;
  assert.ok((Array.isArray(batches.body) ? batches.body : batches.body.batches ?? []).some((b: { id: string }) => b.id === batchId), 'the batch the prep made is listed');

  const callbacks = await call('GET', `/api/day/callbacks?day=${day}`);
  ok(callbacks, 'GET /api/day/callbacks');
  assert.deepEqual(today.readCallbacks(callbacks.body), []);

  // ---- The stream's day ----
  const planned = await call('GET', `/api/stream/plan?day=${day}`);
  ok(planned, 'GET /api/stream/plan');
  const plan = today.readPlanAnswer(planned.body);
  assert.ok(plan?.plan, 'Today reads the plan');
  assert.ok(plan!.forecast && plan!.forecast.lines.length > 0);

  const forecast = await call('GET', `/api/stream/forecast?day=${day}`);
  ok(forecast, 'GET /api/stream/forecast');
  assert.equal(forecast.body.watchNudgeSec, 90, "the desk's nudge comes with the forecast");

  const made = await call('POST', '/api/stream/plan/show', today.showRequest(day, 'tonight').body);
  ok(made, 'POST /api/stream/plan/show');
  const showId = made.body.show.rundown.showId as string;
  assert.equal(made.body.show.purpose, 'tonight');
  assert.equal(made.body.show.rehearsal, false);
  const withItems = (made.body.show.rundown.segments as { id: string; plan?: { items: { id: string }[] } }[]).filter((s) => (s.plan?.items.length ?? 0) > 0);
  assert.ok(withItems.length > 0, 'tonight has items to show');

  const begun = await call('POST', `/api/show/shows/${showId}/begin`, {});
  ok(begun, 'begin');
  // Next through the parts to the first one with items, then its items.
  for (let i = 0; i < 20; i++) {
    const show = (await call('GET', `/api/show/shows/${showId}`)).body.show ?? (await call('GET', `/api/show/shows/${showId}`)).body;
    if (show.state.itemId) break;
    ok(await call('POST', `/api/show/shows/${showId}/advance`, {}), 'advance');
  }
  const on = (await call('GET', `/api/show/shows/${showId}`)).body;
  const record = on.show ?? on;
  assert.ok(record.state.itemId, 'an item is on');
  assert.equal(record.state.scene, 'react', 'the scene is react while an item is on');
  const step = await call('POST', `/api/show/shows/${showId}/item`, { step: 1 });
  ok(step, 'item step');
  const status = await call('POST', `/api/show/shows/${showId}/item-status`, { itemId: record.state.itemId, status: 'done' });
  ok(status, 'item-status');

  const pair = await call('GET', '/api/pair');
  ok(pair, 'GET /api/pair');
  const view = today.readPair(pair.body);
  assert.ok(view, 'Today reads the pair record');
  assert.equal(view!.recordLine, 'No recorded games yet.');
  const kept = await call('POST', '/api/pair/canon', today.canonRequest('Gremlin still owes Joel a rematch on cereal.').body);
  ok(kept, 'POST /api/pair/canon');
  assert.ok(today.readPair(kept.body)!.canon.some((c) => c.text === 'Gremlin still owes Joel a rematch on cereal.'));

  // The keeper's own route is mounted too.
  ok(await call('GET', '/api/publishing/keeper'), 'GET /api/publishing/keeper');

  assert.deepEqual(asked.filter((url) => PROVIDERS.test(url)), [], 'no provider was asked anything');
});

test('a path none of the handlers own is passed back to the server', async () => {
  const got = await call('GET', '/api/no-such-thing');
  assert.equal(got.handled, false);
});

test("Today reads 'preparing', which carries only a line", () => {
  const read = today.readDay({ day: '2026-12-09', status: { state: 'preparing', day: '2026-12-09', line: 'Preparing now.' }, paid: [], stock: null });
  assert.ok(read?.status);
  assert.deepEqual(today.prepLine(read!.status), { text: 'Preparing now.', tone: 'warn' });
});
