import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';

/**
 * The metered read of a YouTube video (stream/video-read.ts). Every request goes to a stand-in that
 * answers with the fixture's reply or a refusal; no key is real and nothing leaves this computer. The
 * ledger is a throwaway folder's.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-video-read-'));
process.env.YAPPED_PROJECTS = root;
const { readVideo, applyRead, reactItems, parseRead, videoReadOn } = await import('../src/stream/video-read.js');
const { planStream } = await import('../src/stream/plan.js');
const budget = await import('../src/budget/budget.js');
const { DAY, fixtureDay, NOW } = await import('./fixtures/stream/day.js');
// (After the imports: a .env at the repo root is applied when they load. These tests use no real key.)
for (const key of Object.keys(process.env)) if (key.startsWith('YAPPED_BUDGET_') || key.startsWith('YAPPED_PRICE_') || key === 'YAPPED_VIDEO_READ') delete process.env[key];
for (const key of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'FAL_KEY', 'YAPPED_MOCK_LLM']) delete process.env[key];

const FIXTURE = JSON.parse(fs.readFileSync(new URL('./fixtures/stream/video-read.json', import.meta.url), 'utf8')) as unknown;
const KEY = 'test-key-not-real';

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: string;
}

function standIn(answer: () => { status: number; body: unknown }) {
  const sent: Sent[] = [];
  const fetch = async (url: string, init: { headers: Record<string, string>; body: string }) => {
    sent.push({ url, headers: init.headers, body: init.body });
    const { status, body } = answer();
    return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
  };
  return { sent, fetch };
}

function ledger(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(root, 'ledger-'));
  budget.setBudgetRoot(dir);
  t.after(() => budget.setBudgetRoot(null));
  return () => {
    try {
      return fs.readFileSync(budget.ledgerFile(), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
    } catch {
      return [];
    }
  };
}

const plan = () => planStream({ day: DAY, topicsFile: fixtureDay().file, inbox: [], batch: null, pair: null, now: NOW });

test("a fixture reply gives the react item a summary and beats with their seconds, in order, without the bad ones", async (t) => {
  const lines = ledger(t);
  const p = plan();
  const lead = reactItems(p)[0]!;
  assert.ok(lead, 'the fixture plan has a react clip');
  assert.ok((lead.beats ?? []).every((b) => b.atSec === undefined), 'the rules gave untimed beats');
  const { sent, fetch } = standIn(() => ({ status: 200, body: FIXTURE }));
  const read = await readVideo({ videoId: lead.embed!.videoId, title: lead.title }, { fetch, key: KEY, now: NOW });
  assert.ok(!('problem' in read), JSON.stringify(read));
  const said = applyRead(lead, read, NOW);
  assert.match(said, /a summary and 4 timed beats/);
  assert.match(lead.summary!, /^A cook ranks every villain/);
  assert.match(lead.summary!, /People would argue about: He says the lion uncle/);
  assert.ok(lead.summary!.length <= 400);
  assert.deepEqual(
    lead.beats!.map((b) => b.atSec),
    [12, 95, 180, 230],
    'sorted by second; the one before the start and the one with a link are left out',
  );
  assert.ok(lead.beats!.every((b) => b.note.length > 0 && b.note.length <= 160));
  assert.equal(lead.stale, undefined);
  assert.equal(sent.length, 1);
  // The spend is noted once, as a call of unknown cost (no Gemini price is set), never as $0.
  const kept = lines();
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.kind, 'models');
  assert.equal(kept[0]!.usd, null);
  assert.equal(kept[0]!.unknown, true);
  assert.match(String(kept[0]!.what), /^video read \(gemini, 61586 tokens\)/);
  assert.equal(read.usd, null);
});

test('the request carries the key in a header and the watch address in the body, never in the address', async (t) => {
  ledger(t);
  const { sent, fetch } = standIn(() => ({ status: 200, body: FIXTURE }));
  await readVideo({ videoId: 'AAAAAAAAAA2', title: 'Ranking cartoon villains' }, { fetch, key: KEY });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.headers['x-goog-api-key'], KEY);
  assert.ok(!sent[0]!.url.includes(KEY), 'the key is not in the address');
  assert.match(sent[0]!.url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/[\w.-]+:generateContent$/);
  const body = JSON.parse(sent[0]!.body) as { contents: { parts: Record<string, any>[] }[] };
  const parts = body.contents[0]!.parts;
  assert.equal(parts[0]!.file_data.file_uri, 'https://www.youtube.com/watch?v=AAAAAAAAAA2');
  assert.match(parts[1]!.text, /up to six moments/);
  assert.match(parts[1]!.text, /mainly a music video/);
  assert.ok(!sent[0]!.body.includes(KEY));
});

test('a 403 is a problem sentence; the item keeps its untimed beats and feed summary, and nothing is billed', async (t) => {
  const lines = ledger(t);
  const p = plan();
  const lead = reactItems(p)[0]!;
  const before = JSON.stringify(lead);
  const { sent, fetch } = standIn(() => ({ status: 403, body: { error: { message: 'The caller does not have permission' } } }));
  const read = await readVideo({ videoId: lead.embed!.videoId, title: lead.title }, { fetch, key: KEY });
  assert.ok('problem' in read);
  assert.match(read.problem, /^Gemini refused to read the video \(403\)/);
  const said = applyRead(lead, read, NOW);
  assert.equal(said, read.problem);
  assert.equal(JSON.stringify(lead), before, 'the item is exactly as it was');
  assert.ok((lead.beats ?? []).every((b) => b.atSec === undefined));
  assert.equal(sent.length, 1);
  assert.deepEqual(lines(), [], 'a refused call is not billed');
});

test('no key, a spent budget, or an id that is not a video: no request at all', async (t) => {
  ledger(t);
  const { sent, fetch } = standIn(() => ({ status: 200, body: FIXTURE }));
  const noKey = await readVideo({ videoId: 'AAAAAAAAAA2', title: 'x' }, { fetch, key: null });
  assert.ok('problem' in noKey && /No Gemini key/.test(noKey.problem));
  // Left out, the key is geminiKey()'s, and none is set in this test.
  const envKey = await readVideo({ videoId: 'AAAAAAAAAA2', title: 'x' }, { fetch });
  assert.ok('problem' in envKey && /No Gemini key/.test(envKey.problem));
  const badId = await readVideo({ videoId: '../../etc', title: 'x' }, { fetch, key: KEY });
  assert.ok('problem' in badId);
  process.env.YAPPED_BUDGET_MODELS_DAY = '0';
  t.after(() => delete process.env.YAPPED_BUDGET_MODELS_DAY);
  const spent = await readVideo({ videoId: 'AAAAAAAAAA2', title: 'x' }, { fetch, key: KEY });
  assert.ok('problem' in spent && /language models budget for today is set to nothing/.test(spent.problem), 'problem' in spent ? spent.problem : '');
  assert.equal(sent.length, 0);
});

test('a refusal inside a 200, an unreadable reply and a music video', async (t) => {
  const lines = ledger(t);
  assert.match((parseRead({ promptFeedback: { blockReason: 'SAFETY' } }) as { problem: string }).problem, /refused to read the video \(SAFETY\)/);
  assert.match((parseRead({ candidates: [{ finishReason: 'PROHIBITED_CONTENT' }] }) as { problem: string }).problem, /stopped before reading/);
  // An answer that cannot be read is still billed (it answered), and the item is left as it was.
  const p = plan();
  const lead = reactItems(p)[0]!;
  const before = JSON.stringify({ ...lead });
  const { fetch } = standIn(() => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: 'Sorry, I cannot watch videos.' }] }, finishReason: 'STOP' }] } }));
  const read = await readVideo({ videoId: lead.embed!.videoId, title: lead.title }, { fetch, key: KEY });
  assert.ok('problem' in read && read.billed);
  applyRead(lead, read, NOW);
  const { videoRead, ...rest } = lead as typeof lead & { videoRead?: { ok: boolean } };
  assert.equal(JSON.stringify(rest), before);
  assert.equal(videoRead?.ok, false, 'the billed attempt is noted, so it counts toward three a plan');
  assert.equal(lines().length, 1);
  // A music video is marked stale with the reason.
  const music = { candidates: [{ content: { parts: [{ text: JSON.stringify({ summary: 'A singer performs her new song.', argued: '', beats: [], music: true }) }] }, finishReason: 'STOP' }] };
  const second = reactItems(plan())[1]!;
  const sang = await readVideo({ videoId: second.embed!.videoId, title: second.title }, { fetch: standIn(() => ({ status: 200, body: music })).fetch, key: KEY });
  assert.match(applyRead(second, sang, NOW), /mainly music, so it is marked stale/);
  assert.match(second.stale!, /mainly music/);
});

test('reads are on by default, off with YAPPED_VIDEO_READ=off, and off under the test runner when blank', () => {
  assert.equal(videoReadOn({}), true);
  assert.equal(videoReadOn({ YAPPED_VIDEO_READ: 'off' }), false);
  assert.equal(videoReadOn({ YAPPED_VIDEO_READ: 'on', NODE_TEST_CONTEXT: 'child' }), true);
  assert.equal(videoReadOn({ NODE_TEST_CONTEXT: 'child' }), false);
});
