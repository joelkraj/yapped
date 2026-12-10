import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

/**
 * prepareDay (engine/src/day.ts): the steps in their order, each caught so a failing one is a line and the
 * rest still run; no paid step without the model; an existing plan refreshed, never replaced; a batch made
 * already kept; calls of unknown cost counted, never zeroed; the status file's shape. Every step is a fake
 * here except in the last test, which runs the engine's own free steps on an empty projects folder with a
 * fetch that fails. No key, no network.
 */
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-day-'));
process.env.YAPPED_PROJECTS = projects;
for (const key of ['YAPPED_SHOWRUNNER_MODEL', 'YAPPED_PAIR', 'YAPPED_STREAM_MODEL', 'YAPPED_VIDEO_READ', 'YAPPED_PREP_AT']) delete process.env[key];
globalThis.fetch = (async () => {
  throw new Error('no network in a test');
}) as typeof fetch;

const { prepareDay, loadPrep, prepFile, prepStatus, spentLine } = await import('../src/day.js');
type Deps = import('../src/day.js').PrepareDeps;
type StreamPlan = import('../src/stream/plan.js').StreamPlan;
type PreparedBatch = import('@yapped/shared').PreparedBatch;

const NOW = Date.parse('2026-12-09T07:02:00Z');
const DAY = '2026-12-09';
let n = 0;
const fresh = () => fs.mkdtempSync(path.join(projects, `case-${++n}-`));

function fakePlan(day = DAY, opts: { videos?: number } = {}): StreamPlan {
  const videos = Array.from({ length: opts.videos ?? 0 }, (_, i) => ({ id: `vid-${i}`, kind: 'video', title: `Clip ${i}`, source: 'A channel', embed: { provider: 'youtube', videoId: `abc${i}` }, why: 'hot', rights: 'embed', origin: { from: 'youtube-rss', at: '2026-12-09T00:00:00Z' }, ...(i ? { backup: true } : {}) }));
  return {
    v: 1,
    day,
    rev: 1,
    minutes: 150,
    madeAt: new Date(NOW).toISOString(),
    madeBy: 'rules',
    title: 'Tonight',
    segments: [
      { id: 'open', part: 'open', title: 'Open', kind: 'talk', minutes: 10, plan: { type: 'open', items: [] }, problem: 'Open: nothing found' },
      { id: 'react', part: 'react', title: 'React', kind: 'talk', minutes: 20, plan: { type: 'react', items: videos } },
    ],
    leftOut: [],
    dropped: [],
    seen: [],
    sources: [],
    problems: ['Top story: nothing found'],
    rules: [],
    shows: {},
    forecast: { minutesWithVoice: 145, usd: 14.98, rateKnown: true, lines: ['145 minutes with Gremlin on.'], fits: true },
  } as unknown as StreamPlan;
}

const fakeBatch = (day = DAY): PreparedBatch => ({ v: 1, id: `${day}-abc123`, createdAt: new Date(NOW).toISOString(), day, challenges: [], sources: [] });

/** Every step a fake that notes its call. */
function fakes(over: Partial<Deps> = {}) {
  const calls: string[] = [];
  const note = (name: string) => calls.push(name);
  let plan: StreamPlan | null = null;
  const deps: Deps = {
    projects: fresh(),
    rebuildPair: async () => {
      note('pair');
      return { rows: [], score: { creator: 0, cohost: 0, draws: 0, disputed: 0, games: 0, streak: null, last: null }, receipts: [], stake: null, canon: [] };
    },
    gatherTopics: async (day, now) => {
      note('topics');
      return { v: 1, day, at: new Date(now).toISOString(), sources: [{ name: 'news-rss', state: 'used', detail: '3 headlines.', at: '' }], groups: [], candidates: [] };
    },
    paidTopics: async () => {
      note('paid topics');
      return { at: new Date(NOW).toISOString(), trends: [{}] };
    },
    findBatch: async () => {
      note('find batch');
      return null;
    },
    makeBatch: async (opts) => {
      note(`make batch${opts.writer ? ' with writer' : ''}${opts.modelOff ? ' model off' : ''}`);
      return fakeBatch(opts.day);
    },
    writer: async () => {
      note('writer');
      return { name: 'fake-model', write: async () => null };
    },
    cohost: async () => 'gremlin',
    modelBudget: () => null,
    loadPlan: async () => plan,
    planForDay: async (day) => {
      note('plan');
      plan = fakePlan(day);
      return plan;
    },
    refreshForDay: async (day) => {
      note('refresh');
      return plan ?? fakePlan(day);
    },
    research: async () => ({ decks: [], past: [] }) as never,
    spent: () => ({ usd: 0, unknown: 0 }),
    // (P16's sharpenDep and readVideoDep: the day and the options the prep hands them.)
    pitch: async () => {
      note('pitch');
      return { pitches: [{ state: 'open' }, { state: 'open' }] };
    },
    sharpen: async (day, opts) => {
      note('sharpen');
      assert.equal(day, DAY);
      assert.equal(opts.confirm, true);
      assert.equal(typeof opts.budget, 'function');
      return { said: 'Sharpened 3 items.', plan: null };
    },
    readVideo: async (day, opts) => {
      note('read react');
      assert.equal(day, DAY);
      assert.equal(opts.projects, deps.projects);
      return { said: '2 of 3 videos read.', plan: null, reads: [{ itemId: 'vid-0', ok: true, said: '' }, { itemId: 'vid-1', ok: true, said: '' }, { itemId: 'vid-2', ok: false, said: 'refused' }] };
    },
    ...over,
  };
  return { deps, calls, setPlan: (p: StreamPlan | null) => (plan = p) };
}

test('the steps run in their order and the result is written whole', async () => {
  const { deps, calls } = fakes();
  const result = await prepareDay({ day: DAY, by: 'command', now: NOW }, deps);
  assert.deepEqual(
    result.steps.map((s) => s.name),
    ['pair', 'topics', 'paid topics', 'pitches', 'games', 'stream', 'sharpen', 'video reads'],
  );
  assert.deepEqual(calls, ['pair', 'topics', 'find batch', 'make batch', 'plan']);
  assert.deepEqual(
    result.steps.map((s) => s.state),
    ['done', 'done', 'skipped', 'skipped', 'done', 'done', 'skipped', 'skipped'],
  );
  // The file is the result, as kept.
  const kept = await loadPrep(DAY, deps.projects);
  assert.deepEqual(kept, JSON.parse(JSON.stringify(result)));
  assert.equal(fs.readdirSync(path.dirname(prepFile(DAY, deps.projects))).filter((f) => f.endsWith('.part')).length, 0);
  // Its shape: what Today reads.
  assert.equal(result.v, 1);
  assert.equal(result.day, DAY);
  assert.equal(result.by, 'command');
  assert.equal(result.model, false);
  assert.equal(result.games?.batchId, `${DAY}-abc123`);
  assert.equal(result.games?.made, true);
  assert.match(result.games!.line, /Ready to record: 0 of 0\./);
  assert.ok(result.games?.stock);
  assert.equal(result.pair?.line, 'No recorded games yet.');
  assert.deepEqual(result.stream?.problems, ['Top story: nothing found']);
  assert.equal(result.stream?.parts[0]?.problem, 'Open: nothing found');
  assert.equal(result.stream?.forecast?.usd, 14.98);
  assert.deepEqual(result.sources, [{ name: 'news-rss', state: 'used', detail: '3 headlines.' }]);
  assert.deepEqual(result.spent, { usd: 0, unknownCalls: 0, line: '$0.00, 0 calls of unknown cost' });
  for (const step of result.steps) assert.ok(step.detail && step.at);
});

test('with the topics step throwing, the games and the plan are still made and the failure is named', async () => {
  const { deps, calls } = fakes({
    gatherTopics: async () => {
      throw new Error('the feeds are down');
    },
  });
  const result = await prepareDay({ day: DAY, by: 'button', now: NOW }, deps);
  const topics = result.steps.find((s) => s.name === 'topics')!;
  assert.equal(topics.state, 'failed');
  assert.match(topics.detail, /the feeds are down/);
  assert.ok(result.games);
  assert.ok(result.stream);
  assert.ok(calls.includes('make batch') && calls.includes('plan'));
  assert.ok(await loadPrep(DAY, deps.projects));
});

test('every step failing still writes the file, each failure a line', async () => {
  const boom = async () => {
    throw new Error('boom');
  };
  const { deps } = fakes({ rebuildPair: boom, gatherTopics: boom, makeBatch: boom, planForDay: boom, findBatch: boom });
  const result = await prepareDay({ day: DAY, by: 'timer', now: NOW }, deps);
  for (const name of ['pair', 'topics', 'games', 'stream'] as const) assert.equal(result.steps.find((s) => s.name === name)?.state, 'failed', name);
  assert.equal(result.games, null);
  assert.equal(result.stream, null);
  assert.equal((await loadPrep(DAY, deps.projects))?.steps.length, 8);
});

test('with model false the writer, the paid search, sharpen and the video reads are never called', async () => {
  const { deps, calls, setPlan } = fakes();
  setPlan(fakePlan(DAY, { videos: 3 }));
  const result = await prepareDay({ day: DAY, by: 'command', model: false, readVideos: true, now: NOW }, deps);
  for (const paid of ['writer', 'paid topics', 'pitch', 'sharpen', 'make batch with writer']) assert.ok(!calls.includes(paid), paid);
  assert.ok(!calls.includes('read react'));
  assert.equal(result.steps.find((s) => s.name === 'paid topics')?.state, 'skipped');
  assert.equal(result.steps.find((s) => s.name === 'sharpen')?.state, 'skipped');
  assert.equal(result.steps.find((s) => s.name === 'video reads')?.state, 'skipped');
});

test("with the model: the paid search, the writer, sharpen and the react part's video reads, each confirmed by the prep", async () => {
  const { deps, calls, setPlan } = fakes();
  setPlan(fakePlan(DAY, { videos: 4 }));
  const result = await prepareDay({ day: DAY, by: 'command', model: true, readVideos: true, now: NOW }, deps);
  assert.ok(calls.includes('paid topics'));
  assert.ok(calls.includes('writer'));
  assert.ok(calls.includes('make batch with writer'));
  assert.ok(calls.includes('sharpen'));
  assert.ok(calls.includes('read react'));
  assert.ok(calls.includes('pitch'));
  assert.match(result.steps.find((s) => s.name === 'pitches')!.detail, /2 games pitched/);
  assert.match(result.steps.find((s) => s.name === 'games')!.detail, /fake-model/);
  assert.equal(result.steps.find((s) => s.name === 'sharpen')?.detail, 'Sharpened 3 items.');
  assert.equal(result.steps.find((s) => s.name === 'video reads')?.state, 'done');
  assert.equal(result.steps.find((s) => s.name === 'video reads')?.detail, '2 of 3 videos read.');
});

test('a spent models budget runs no paid step: the plain rules, and the reason said', async () => {
  const sentence = 'The language models budget for today is spent ($10.00 of $10.00), so the producer writes with plain rules.';
  const { deps, calls, setPlan } = fakes({ modelBudget: () => sentence });
  setPlan(fakePlan(DAY, { videos: 2 }));
  const result = await prepareDay({ day: DAY, by: 'timer', model: true, readVideos: true, now: NOW }, deps);
  assert.ok(!calls.includes('paid topics') && !calls.includes('writer') && !calls.includes('sharpen'));
  assert.ok(!calls.includes('read react'));
  assert.ok(calls.includes('make batch model off'));
  assert.ok(result.steps.find((s) => s.name === 'paid topics')!.detail.includes(sentence));
  assert.match(result.steps.find((s) => s.name === 'games')!.detail, /plain rules, because the language models budget/);
  assert.ok(result.steps.find((s) => s.name === 'sharpen')!.detail.includes(sentence));
});

test('an existing plan is refreshed, never planned again', async () => {
  const { deps, calls, setPlan } = fakes();
  setPlan(fakePlan());
  const result = await prepareDay({ day: DAY, by: 'button', now: NOW }, deps);
  assert.ok(calls.includes('refresh'));
  assert.ok(!calls.includes('plan'));
  assert.match(result.steps.find((s) => s.name === 'stream')!.detail, /Refreshed tonight's plan, keeping your edits/);
});

test('a batch already made for the day is kept by the free prep and by the morning prep, and made again only when the model is asked for by hand', async () => {
  const have = { ...fakeBatch(), id: `${DAY}-feed01` };
  const free = fakes({ findBatch: async () => have });
  const kept = await prepareDay({ day: DAY, by: 'button', now: NOW }, free.deps);
  assert.equal(kept.games?.batchId, `${DAY}-feed01`);
  assert.equal(kept.games?.made, false);
  assert.ok(!free.calls.some((c) => c.startsWith('make batch')));
  const morning = fakes({ findBatch: async () => have });
  assert.equal((await prepareDay({ day: DAY, by: 'timer', model: true, now: NOW }, morning.deps)).games?.made, false);
  const asked = fakes({ findBatch: async () => have });
  const remade = await prepareDay({ day: DAY, by: 'button', model: true, now: NOW }, asked.deps);
  assert.equal(remade.games?.made, true);
  assert.ok(asked.calls.includes('make batch with writer'));
});

test('calls of unknown cost are counted from the ledger, never taken as nothing', async () => {
  let ledger = { usd: 1.5, unknown: 4 };
  const { deps } = fakes({
    spent: () => ledger,
    writer: async () => {
      ledger = { usd: 1.8, unknown: 6 };
      return { name: 'fake-model', write: async () => null };
    },
  });
  const result = await prepareDay({ day: DAY, by: 'command', model: true, now: NOW }, deps);
  assert.equal(result.spent.unknownCalls, 2);
  assert.equal(Math.round(result.spent.usd * 100) / 100, 0.3);
  assert.equal(result.spent.line, '$0.30, 2 calls of unknown cost');
  assert.equal(spentLine(0, 1), '$0.00, 1 call of unknown cost');
});

test('a problem from sharpen or a video read is a line, and the plan is kept as the rules made it', async () => {
  const { deps, setPlan } = fakes({
    sharpen: async () => ({ problem: 'unreadable', said: 'The reply could not be read.', plan: null }),
    readVideo: async () => {
      throw new Error('403 from the service');
    },
  });
  setPlan(fakePlan(DAY, { videos: 1 }));
  const result = await prepareDay({ day: DAY, by: 'command', model: true, readVideos: true, now: NOW }, deps);
  assert.equal(result.steps.find((s) => s.name === 'sharpen')?.state, 'failed');
  assert.match(result.steps.find((s) => s.name === 'sharpen')!.detail, /could not be read/);
  assert.equal(result.steps.find((s) => s.name === 'video reads')?.state, 'failed');
  assert.match(result.steps.find((s) => s.name === 'video reads')!.detail, /403/);
});

test('the plan P16 hands back (and keeps) is what the result describes', async () => {
  const sharpened = { ...fakePlan(), madeBy: 'rules+model' } as StreamPlan;
  const { deps } = fakes({ sharpen: async () => ({ plan: sharpened, said: 'Sharpened.' }) });
  const result = await prepareDay({ day: DAY, by: 'command', model: true, now: NOW }, deps);
  assert.equal(result.stream?.madeBy, 'rules+model');
});

test('two asks for the same day at once share one run', async () => {
  const { deps, calls } = fakes();
  const [a, b] = await Promise.all([prepareDay({ day: DAY, by: 'button', now: NOW }, deps), prepareDay({ day: DAY, by: 'timer', now: NOW }, deps)]);
  assert.equal(a, b);
  assert.equal(calls.filter((c) => c === 'pair').length, 1);
});

test('prepStatus reads the file back as "Prepared HH:MM"', async () => {
  const { deps } = fakes();
  await prepareDay({ day: DAY, by: 'timer', now: NOW }, deps);
  const status = await prepStatus(DAY, { projects: deps.projects, now: NOW, timeZone: 'UTC' });
  assert.equal(status.state, 'prepared');
  assert.equal(status.line, 'Prepared 07:02 by the morning prep.');
  const none = await prepStatus(DAY, { projects: fresh(), now: Date.parse('2026-12-09T05:00:00Z'), timeZone: 'UTC', env: { YAPPED_PREP_AT: '06:00' } });
  assert.equal(none.state, 'not-prepared');
  assert.match(none.line, /nobody has prepared today yet; the morning prep runs at 06:00/);
});

test("the engine's own free steps on an empty projects folder: a sheet's worth, nothing paid, nothing fetched", async () => {
  const empty = fresh();
  const result = await prepareDay({ day: DAY, by: 'command', model: false, now: NOW }, { projects: empty, fetch: (async () => {
    throw new Error('no network in a test');
  }) as never });
  assert.equal(result.steps.find((s) => s.name === 'topics')?.state, 'done');
  assert.equal(result.steps.find((s) => s.name === 'stream')?.state, 'done', result.steps.find((s) => s.name === 'stream')?.detail);
  assert.equal(result.steps.find((s) => s.name === 'games')?.state, 'done', result.steps.find((s) => s.name === 'games')?.detail);
  assert.equal(result.pair?.line, 'No recorded games yet.');
  assert.equal(result.spent.line, '$0.00, 0 calls of unknown cost');
  for (const part of result.stream!.parts) assert.ok(part.problem || part.items >= 0);
  assert.ok(fs.existsSync(prepFile(DAY, empty)));
  assert.ok(fs.existsSync(path.join(empty, '_stream', 'plans', `${DAY}.json`)));
});
