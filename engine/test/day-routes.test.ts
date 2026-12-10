import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';

/**
 * The day's routes (engine/src/day-routes.ts), called directly with a stand-in request and answer: no
 * engine started, no port opened, no key, no network. Callbacks come from a hand-made show and its
 * story.json; a line the pair record already keeps is not offered again.
 */
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-day-routes-'));
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-day-channels-'));
globalThis.fetch = (async () => {
  throw new Error('no network in a test');
}) as typeof fetch;

const { handleDay } = await import('../src/day-routes.js');
const { addCanon } = await import('../src/cohost/pair-store.js');
type PrepareInput = import('../src/day.js').PrepareInput;
type PrepResult = import('../src/day.js').PrepResult;
type DayRouteOptions = import('../src/day-routes.js').DayRouteOptions;
process.env.YAPPED_PERSONA = 'gremlin';

const NOW = Date.parse('2026-12-09T15:00:00Z');
const TZ = 'UTC';

async function call(method: string, target: string, opts: DayRouteOptions, body?: unknown, tooMany = false): Promise<{ status: number; json: Record<string, unknown> }> {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as http.IncomingMessage;
  req.method = method;
  let status = 0;
  let text = '';
  const res = {
    writeHead(code: number) {
      status = code;
      return res;
    },
    end(chunk?: string) {
      text = chunk ?? '';
    },
  } as unknown as http.ServerResponse;
  const url = new URL(target, 'http://127.0.0.1');
  try {
    const handled = await handleDay(req, res, url, { tooMany: () => tooMany }, { now: () => NOW, timeZone: TZ, projects, ...opts });
    if (!handled) return { status: 404, json: {} };
  } catch (err) {
    return { status: (err as { status?: number }).status ?? 500, json: { error: (err as Error).message } };
  }
  return { status, json: JSON.parse(text || '{}') };
}

function makeShow(root: string, showId: string, record: { day: string; endedAt: number | null; rehearsal?: boolean; title?: string }, story?: { relationship?: string[]; jokes?: string[] }) {
  const dir = path.join(root, '_shows', showId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'show.json'), JSON.stringify({ rundown: { showId, title: record.title ?? showId, segments: [] }, day: record.day, endedAt: record.endedAt, rehearsal: record.rehearsal ?? false, createdAt: 0 }));
  if (story) fs.writeFileSync(path.join(dir, 'story.json'), JSON.stringify({ v: 1, showId, updatedAt: '2026-12-08T23:00:00Z', games: [], beats: [], jokes: story.jokes ?? [], relationship: story.relationship ?? [], summary: '' }));
}

test('GET /api/day/callbacks returns the story\'s relationship lines, less the one already kept in canon', async () => {
  makeShow(projects, '2026-12-09-aaaaaa', { day: '2026-12-08', endedAt: Date.parse('2026-12-09T03:00:00Z'), title: 'Monday night' }, {
    relationship: ['Gremlin bet Joel a forfeit he would lose the draft.', 'Joel conceded Gremlin knows its villains.', 'Gremlin swore never to pick a salad again.'],
  });
  // An older show the day before and one not ended: never the one offered.
  makeShow(projects, '2026-12-08-bbbbbb', { day: '2026-12-08', endedAt: Date.parse('2026-12-08T03:00:00Z') }, { relationship: ['An older line.'] });
  makeShow(projects, '2026-12-09-cccccc', { day: '2026-12-09', endedAt: null }, { relationship: ['A show still on.'] });
  await addCanon('Gremlin swore never to pick a salad again.', 'show:2026-12-09-aaaaaa', { projects });

  const { status, json } = await call('GET', '/api/day/callbacks?day=2026-12-09', {});
  assert.equal(status, 200);
  assert.deepEqual(json.show, { showId: '2026-12-09-aaaaaa', title: 'Monday night', day: '2026-12-08' });
  assert.deepEqual(json.lines, [
    { text: 'Gremlin bet Joel a forfeit he would lose the draft.', from: 'show:2026-12-09-aaaaaa' },
    { text: 'Joel conceded Gremlin knows its villains.', from: 'show:2026-12-09-aaaaaa' },
  ]);
});

test('callbacks: the real show before a run-through, its jokes too; none when no show ended that day or the day before', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-day-cb-'));
  makeShow(root, '2026-12-10-dddddd', { day: '2026-12-10', endedAt: Date.parse('2026-12-10T22:00:00Z'), rehearsal: true }, { relationship: ['A rehearsal line.'] });
  makeShow(root, '2026-12-10-eeeeee', { day: '2026-12-10', endedAt: Date.parse('2026-12-10T20:00:00Z') }, { relationship: ['Joel owes Gremlin a song.'], jokes: ['The running joke is the haunted toaster.'] });
  const { json } = await call('GET', '/api/day/callbacks?day=2026-12-10', { projects: root, canon: async () => [] });
  assert.equal((json.show as { showId: string }).showId, '2026-12-10-eeeeee');
  assert.deepEqual(
    (json.lines as { text: string }[]).map((l) => l.text),
    ['Joel owes Gremlin a song.', 'The running joke is the haunted toaster.'],
  );
  const none = await call('GET', '/api/day/callbacks?day=2026-12-20', { projects: root, canon: async () => [] });
  assert.deepEqual(none.json, { day: '2026-12-20', show: null, lines: [] });
  assert.equal((await call('GET', '/api/day/callbacks?day=2026-13-45', {})).status, 400);
});

test('GET /api/day: the status, the paid steps (whether a key is there, never its value) and the stock', async () => {
  const secret = 'AIzaTHIS-IS-A-TEST-VALUE-NOT-A-KEY';
  const had = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = secret;
  try {
    const { status, json } = await call('GET', '/api/day?day=2026-12-09', { hasLlm: () => false, stock: async () => ({ kinds: [], decks: 3, unplayed: 2, lines: ['Who Am I: 2 unplayed decks, 1 day left at two a day.'] }), keeper: async () => ({ on: false }) });
    assert.equal(status, 200);
    assert.equal(json.day, '2026-12-09');
    assert.equal((json.status as { state: string }).state, 'not-prepared');
    assert.equal((json.stock as { unplayed: number }).unplayed, 2);
    assert.deepEqual(json.keeper, { on: false });
    const paid = json.paid as { step: string; keyPresent: boolean; known: boolean; estimate: string; fallback: string }[];
    assert.ok(paid.length >= 9);
    assert.equal(paid.find((p) => /Live voice/.test(p.step))?.keyPresent, true);
    assert.equal(paid.find((p) => /Live voice/.test(p.step))?.known, true);
    assert.equal(paid.find((p) => /producer's model/.test(p.step))?.keyPresent, false);
    for (const p of paid) assert.ok(p.fallback && p.estimate && p.step);
    assert.ok(!JSON.stringify(json).includes(secret));
    assert.ok(!JSON.stringify(json).includes('AIza'));
  } finally {
    if (had === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = had;
  }
});

test('GET /api/day/estimate: the lines and the budget sentence; an unknown what is refused', async () => {
  const { status, json } = await call('GET', '/api/day/estimate?what=sharpen', {});
  assert.equal(status, 200);
  assert.ok((json.lines as string[]).some((l) => /not measured/.test(l)));
  assert.match(json.budget as string, /Language models: \$0\.00 today/);
  assert.equal(json.blocked, null);
  assert.equal((await call('GET', '/api/day/estimate?what=everything', {})).status, 400);
});

test('POST /api/day/prepare: model false is the free press; true with the budget spent is 409 and nothing runs', async () => {
  const asked: PrepareInput[] = [];
  const prepare = async (input: PrepareInput) => {
    asked.push(input);
    return { day: input.day, steps: [] } as unknown as PrepResult;
  };
  const free = await call('POST', '/api/day/prepare', { prepare, modelOn: () => true }, { model: false });
  assert.equal(free.status, 200);
  assert.deepEqual({ day: asked[0]!.day, model: asked[0]!.model, readVideos: asked[0]!.readVideos, by: asked[0]!.by }, { day: '2026-12-09', model: false, readVideos: false, by: 'button' });

  const sentence = 'The language models budget for today is spent ($10.00 of $10.00).';
  const spent = await call('POST', '/api/day/prepare', { prepare, modelBudget: () => sentence }, { model: true });
  assert.equal(spent.status, 409);
  assert.equal(spent.json.error, sentence);
  assert.equal(asked.length, 1);

  // Left out, the producer's model decides; tomorrow may be prepared the night before, another day may not.
  await call('POST', '/api/day/prepare', { prepare, modelOn: () => true, modelBudget: () => null }, { day: '2026-12-10' });
  assert.deepEqual({ day: asked[1]!.day, model: asked[1]!.model }, { day: '2026-12-10', model: true });
  assert.equal((await call('POST', '/api/day/prepare', { prepare }, { day: '2026-12-12' })).status, 400);
  assert.equal((await call('POST', '/api/day/prepare', { prepare }, { model: 'yes' })).status, 400);
  // A couple of presses a minute.
  const busy = await call('POST', '/api/day/prepare', { prepare }, { model: false }, true);
  assert.equal(busy.status, 429);
  assert.equal(asked.length, 2);
});

test('POST /api/day/prepare runs the real prepareDay with the handed-in steps and answers with the result; GET /api/day then says Prepared', async () => {
  const fakePlan = { v: 1, day: '2026-12-09', rev: 1, minutes: 150, madeAt: '', madeBy: 'rules', title: 'T', segments: [], leftOut: [], dropped: [], seen: [], sources: [], problems: [], rules: [], shows: {}, forecast: null };
  const deps = {
    rebuildPair: async () => ({ rows: [], score: { creator: 0, cohost: 0, draws: 0, disputed: 0, games: 0, streak: null, last: null }, receipts: [], stake: null, canon: [] }),
    gatherTopics: async (day: string) => ({ v: 1 as const, day, at: new Date(NOW).toISOString(), sources: [], groups: [], candidates: [] }),
    findBatch: async () => null,
    makeBatch: async () => ({ v: 1 as const, id: '2026-12-09-abc123', createdAt: new Date(NOW).toISOString(), day: '2026-12-09', challenges: [], sources: [] }),
    loadPlan: async () => null,
    planForDay: async () => fakePlan as never,
    research: async () => ({ decks: [], past: [] }) as never,
    spent: () => ({ usd: 0, unknown: 0 }),
  };
  const done = await call('POST', '/api/day/prepare', { deps }, { model: false });
  assert.equal(done.status, 200);
  assert.equal(done.json.by, 'button');
  assert.equal((done.json.spent as { line: string }).line, '$0.00, 0 calls of unknown cost');
  const day = await call('GET', '/api/day?day=2026-12-09', { stock: async () => null });
  assert.equal((day.json.status as { state: string; line: string }).state, 'prepared');
  assert.equal((day.json.status as { line: string }).line, 'Prepared 15:00.');
});

test('a path not the day\'s is left for the next handler', async () => {
  assert.equal((await call('GET', '/api/dayz', {})).status, 404);
  assert.equal((await call('GET', '/api/stream/plan', {})).status, 404);
});
