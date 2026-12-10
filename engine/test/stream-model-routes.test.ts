import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test, type TestContext } from 'node:test';

/**
 * The stream model's routes (stream/model-routes.ts), called directly with a stand-in request and answer:
 * no engine, no port, no key, no network. The writer is a fake and Gemini is a stand-in that answers with
 * the fixture's reply, so a route that tried to pay for something unasked would show it.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-stream-model-routes-'));
process.env.YAPPED_PROJECTS = root;
const { handleStreamModel, readVideoDep, sharpenDep } = await import('../src/stream/model-routes.js');
const { handleStream } = await import('../src/stream/routes.js');
const { planStream } = await import('../src/stream/plan.js');
const { savePlan, loadPlan } = await import('../src/stream/store.js');
const { UserError } = await import('../src/http-util.js');
const budget = await import('../src/budget/budget.js');
const { DAY, fixtureDay, NOW } = await import('./fixtures/stream/day.js');
type Guard = import('../src/guard.js').Guard;
for (const key of Object.keys(process.env)) if (key.startsWith('YAPPED_BUDGET_') || key.startsWith('YAPPED_PRICE_') || key === 'YAPPED_VIDEO_READ' || key === 'YAPPED_STREAM_MODEL') delete process.env[key];
for (const key of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'FAL_KEY', 'YAPPED_MOCK_LLM']) delete process.env[key];

const FIXTURE = JSON.parse(fs.readFileSync(new URL('./fixtures/stream/video-read.json', import.meta.url), 'utf8')) as unknown;

let fetched: string[] = [];
let written = 0;
const fetch = async (url: string) => {
  fetched.push(url);
  return { ok: true, status: 200, json: async () => FIXTURE, text: async () => JSON.stringify(FIXTURE) };
};
const writer = async () => ({
  write: async (_system: string, user: string) => {
    written++;
    const ids = (JSON.parse(user.slice(user.indexOf('{'))) as { items: { id: string }[] }).items.map((item) => item.id);
    return JSON.stringify({ items: ids.map((id) => ({ id, angle: 'What happened, and who is split on it.', cohost: 'I could be wrong, but this is overrated. I doubt the price. Joel will defend it anyway.', beats: ['Stop at the first claim.'] })) });
  },
});

let limited = false;
const guard = { tooMany: () => limited } as unknown as Guard;

async function call(target: string, body: unknown, opts: Parameters<typeof handleStreamModel>[4] = {}, method = 'POST') {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method, url: target, headers: {} }) as unknown as http.IncomingMessage;
  const answer = { status: 0, text: '' };
  const res = {
    setHeader: () => undefined,
    writeHead: (status: number) => {
      answer.status = status;
      return res;
    },
    end: (data = '') => {
      answer.text = String(data);
    },
  } as unknown as http.ServerResponse;
  const answered = await handleStreamModel(req, res, new URL(target, 'http://127.0.0.1'), guard, { projects: root, clock: () => NOW, fetch, writer, key: 'test-key-not-real', ...opts }).catch((err: unknown) => {
    answer.status = err instanceof UserError ? err.status : 500;
    answer.text = JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
    return true;
  });
  return { answered, status: answer.status, body: (answer.text ? JSON.parse(answer.text) : {}) as Record<string, any> };
}

async function freshPlan(t: TestContext) {
  budget.setBudgetRoot(fs.mkdtempSync(path.join(root, 'ledger-')));
  t.after(() => budget.setBudgetRoot(null));
  fetched = [];
  written = 0;
  limited = false;
  const plan = planStream({ day: DAY, topicsFile: fixtureDay().file, inbox: [], batch: null, pair: null, now: NOW });
  await savePlan(plan, root);
  return plan;
}

function setEnv(t: TestContext, values: Record<string, string>) {
  for (const [k, v] of Object.entries(values)) process.env[k] = v;
  t.after(() => {
    for (const k of Object.keys(values)) delete process.env[k];
  });
}

const neverZero = (said: string) => assert.ok(!/\$0(\.0+)?(?![.\d])/.test(said), `"${said}" must not say $0`);

test('read-video with YAPPED_VIDEO_READ unset and no confirm answers 400 and the stand-in Gemini is never called', async (t) => {
  const plan = await freshPlan(t);
  const clip = plan.segments.find((s) => s.part === 'react')!.plan.items[0]!;
  const unset = await call('/api/stream/plan/read-video', { day: DAY, itemId: clip.id });
  assert.equal(unset.status, 400);
  assert.match(unset.body.error, /^Turn it on first/);
  setEnv(t, { YAPPED_VIDEO_READ: 'off' });
  const off = await call('/api/stream/plan/read-video', { day: DAY, part: 'react' });
  assert.equal(off.status, 400);
  assert.deepEqual(fetched, []);
  assert.equal(JSON.stringify(await loadPlan(DAY, root)), JSON.stringify(plan), 'the plan is untouched');
});

test('sharpen with YAPPED_STREAM_MODEL off and no confirm answers 400 and the writer is never called', async (t) => {
  await freshPlan(t);
  const off = await call('/api/stream/plan/sharpen', { day: DAY });
  assert.equal(off.status, 400);
  assert.match(off.body.error, /^Turn it on first: set YAPPED_STREAM_MODEL=on/);
  assert.equal(written, 0);
});

test('both answer 409 with the budget sentence when the models budget is spent, and make no call', async (t) => {
  await freshPlan(t);
  setEnv(t, { YAPPED_BUDGET_MODELS_DAY: '0' });
  const sharp = await call('/api/stream/plan/sharpen', { day: DAY, confirm: true });
  assert.equal(sharp.status, 409);
  assert.match(sharp.body.error, /language models budget for today is set to nothing/);
  const read = await call('/api/stream/plan/read-video', { day: DAY, part: 'react', confirm: true });
  assert.equal(read.status, 409);
  assert.match(read.body.error, /language models budget/);
  assert.equal(written, 0);
  assert.deepEqual(fetched, []);
  neverZero(read.body.spent.said);
});

test("a confirmed sharpen keeps the plan as the rules and the model made it, and says what was spent, never '$0'", async (t) => {
  const plan = await freshPlan(t);
  const done = await call('/api/stream/plan/sharpen', { day: DAY, confirm: true });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.ok, true);
  assert.equal(written, 1);
  assert.equal(done.body.plan.madeBy, 'rules+model');
  assert.equal(done.body.plan.rev, plan.rev + 1);
  assert.equal(done.body.spent.said, '1 call of unknown cost');
  neverZero(done.body.spent.said);
  assert.equal((await loadPlan(DAY, root))!.madeBy, 'rules+model', 'kept');
  // With the switch on, no confirm is needed.
  setEnv(t, { YAPPED_STREAM_MODEL: 'on' });
  assert.equal((await call('/api/stream/plan/sharpen', { day: DAY })).status, 200);
});

test("a confirmed read of the react part reads the clip and its two backups at most, keeps the timed beats, and says the spend as calls of unknown cost", async (t) => {
  await freshPlan(t);
  const done = await call('/api/stream/plan/read-video', { day: DAY, part: 'react', confirm: true });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.ok(fetched.length >= 1 && fetched.length <= 3, `${fetched.length} reads`);
  assert.ok(fetched.every((url) => !url.includes('test-key-not-real')));
  assert.equal(done.body.spent.unknownCalls, fetched.length);
  assert.match(done.body.spent.said, /^\d+ calls? of unknown cost$/);
  neverZero(done.body.spent.said);
  const kept = (await loadPlan(DAY, root))!;
  const lead = kept.segments.find((s) => s.part === 'react')!.plan.items.find((item) => !item.backup)!;
  assert.deepEqual(lead.beats!.map((b) => b.atSec), [12, 95, 180, 230]);
  assert.match(lead.summary!, /^A cook ranks every villain/);
  // Asked again, nothing is read twice.
  const before = fetched.length;
  const again = await call('/api/stream/plan/read-video', { day: DAY, part: 'react', confirm: true });
  assert.equal(again.status, 200);
  assert.equal(fetched.length, before);
  assert.equal(again.body.spent.said, 'nothing (no call was made)');
});

test('at most three videos are read for one plan', async (t) => {
  const plan = await freshPlan(t);
  // Four readable videos: the react part's and one more moved in by hand.
  const react = plan.segments.find((s) => s.part === 'react')!;
  const videos = react.plan.items.filter((item) => item.embed);
  let n = 0;
  while (react.plan.items.filter((item) => item.embed).length < 4) {
    const copy = { ...videos[0]!, id: `bextra${++n}`, embed: { provider: 'youtube' as const, videoId: `BBBBBBBBBB${n}` }, backup: true };
    react.plan.items.push(copy);
  }
  await savePlan(plan, root);
  const ids = react.plan.items.filter((item) => item.embed).map((item) => item.id);
  for (const id of ids.slice(0, 3)) assert.equal((await call('/api/stream/plan/read-video', { day: DAY, itemId: id, confirm: true })).status, 200);
  assert.equal(fetched.length, 3);
  const fourth = await call('/api/stream/plan/read-video', { day: DAY, itemId: ids[3], confirm: true });
  assert.equal(fourth.status, 200);
  assert.equal(fourth.body.ok, false);
  assert.match(fourth.body.said, /at most 3 videos are read for one plan/);
  assert.equal(fetched.length, 3);
});

test('wrong asks are refused in a sentence, a busy minute is 429, and the routes belong to this handler only', async (t) => {
  const plan = await freshPlan(t);
  const headline = plan.segments.find((s) => s.part === 'news')!.plan.items[0]!;
  assert.equal((await call('/api/stream/plan/read-video', { day: DAY, itemId: headline.id, confirm: true })).status, 400);
  assert.equal((await call('/api/stream/plan/read-video', { day: DAY, itemId: 'nope', confirm: true })).status, 404);
  assert.equal((await call('/api/stream/plan/read-video', { day: DAY, confirm: true })).status, 400);
  assert.equal((await call('/api/stream/plan/read-video', { day: DAY, part: 'news', confirm: true })).status, 400);
  assert.equal((await call('/api/stream/plan/sharpen', { day: '2026-12-01', confirm: true })).status, 404);
  assert.equal((await call('/api/stream/plan/sharpen', { day: 'soon', confirm: true })).status, 400);
  // No key: nothing is sent.
  const noKey = await call('/api/stream/plan/read-video', { day: DAY, part: 'react', confirm: true }, { key: null });
  assert.equal(noKey.status, 200);
  assert.match(noKey.body.said, /no Gemini key/);
  limited = true;
  assert.equal((await call('/api/stream/plan/sharpen', { day: DAY, confirm: true })).status, 429);
  limited = false;
  assert.equal((await call('/api/stream/plan', {}, {}, 'GET')).answered, false);
  assert.equal((await call('/api/stream/plan/sharpen', {}, {}, 'GET')).answered, false);
  // The planner's own handler leaves these two to this one.
  const req = Object.assign(Readable.from([]), { method: 'POST', headers: {} }) as unknown as http.IncomingMessage;
  assert.equal(await handleStream(req, {} as http.ServerResponse, new URL('http://127.0.0.1/api/stream/plan/sharpen'), guard), false);
  assert.deepEqual(fetched, []);
  assert.equal(written, 0);
});

test("the dependencies for prepareDay follow the switches unless the press confirmed", async (t) => {
  await freshPlan(t);
  const opts = { projects: root, clock: () => NOW, fetch, writer, key: 'test-key-not-real' };
  const offRead = await readVideoDep(DAY, opts);
  assert.match(offRead.said, /YAPPED_VIDEO_READ is off/);
  const offSharp = await sharpenDep(DAY, opts);
  assert.match(offSharp.said, /YAPPED_STREAM_MODEL is off/);
  assert.deepEqual(fetched, []);
  assert.equal(written, 0);
  const read = await readVideoDep(DAY, { ...opts, env: { YAPPED_VIDEO_READ: 'on' } });
  assert.ok(read.reads.some((one) => one.ok));
  const sharp = await sharpenDep(DAY, { ...opts, confirm: true });
  assert.ok(sharp.changed > 0);
  assert.deepEqual(sharp.spent, { usd: 0, unknownCalls: 1 });
});
