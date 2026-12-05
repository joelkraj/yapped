import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';

/**
 * Calls of unknown cost (budget/budget.ts): a billable call whose price is not known is kept as UNKNOWN,
 * never as $0, and every spending figure and budget check says so. Every network call is a stand-in.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-budget-unknown-'));
process.env.YAPPED_PROJECTS = root;
for (const key of Object.keys(process.env)) if (key.startsWith('YAPPED_BUDGET_') || key.startsWith('YAPPED_PRICE_')) delete process.env[key];
for (const key of ['YAPPED_MOCK_LLM', 'OPENROUTER_API_KEY', 'FAL_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) delete process.env[key];
process.env.YAPPED_CLAUDE = '0';

const budget = await import('../src/budget/budget.js');

function fresh(t: TestContext, env: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(root, 't-'));
  budget.setBudgetRoot(dir);
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  t.after(() => {
    budget.setBudgetRoot(null);
    for (const k of Object.keys(env)) delete process.env[k];
  });
  return dir;
}

function standInFetch(t: TestContext, answer: () => Response) {
  const real = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    calls.push(String(url));
    return answer();
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = real;
  });
  return calls;
}

const ledger = () => fs.readFileSync(budget.ledgerFile(), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { kind: string; usd: number | null; unknown?: boolean; units?: number; what: string });

test('a call of unknown cost is kept as unknown, never $0, and every figure and check says so', (t) => {
  fresh(t, { YAPPED_BUDGET_MODELS_DAY: '1' });
  budget.noteSpend('models', 0.6, 'priced');
  budget.noteSpend('models', 0.6, 'priced');
  for (let n = 0; n < 3; n++) budget.noteSpend('models', null, 'unpriced');
  assert.deepEqual(
    ledger().map((e) => [e.usd, e.unknown ?? false]),
    [
      [0.6, false],
      [0.6, false],
      [null, true],
      [null, true],
      [null, true],
    ],
  );
  assert.equal(budget.amountKnown('usd', 1.2, 3), '$1.20 + 3 calls of unknown cost');
  assert.equal(budget.amountKnown('usd', 1.2, 1), '$1.20 + 1 call of unknown cost');
  assert.equal(budget.amountKnown('usd', 1.2, 0), '$1.20');
  const status = budget.spendStatus('models');
  assert.equal(status.level, 'over', 'the known $1.20 alone is past the $1 limit');
  assert.match(status.detail, /Language models: \$1\.20 \+ 3 calls of unknown cost today of \$1\.00/);
  assert.match(status.detail, /real spend is higher/);
  assert.match(budget.budgetBlock('models')!, /is spent \(\$1\.20 \+ 3 calls of unknown cost of \$1\.00\)/);
  assert.match(budget.spendingHealth().detail, /\$1\.20 \+ 3 calls of unknown cost/);
});

test('fine health and the preflight do not hide calls of unknown cost', (t) => {
  fresh(t);
  budget.noteSpend('models', null, 'unpriced');
  const line = budget.spendingHealth();
  assert.equal(line.state, 'ok');
  assert.match(line.detail, /Today: language models \$0\.00 \+ 1 call of unknown cost\. .*real spend is higher/);
  assert.doesNotMatch(line.detail, /Nothing paid for/);
  const item = budget.spendingPreflight('gemini');
  assert.equal(item.state, 'ok');
  assert.match(item.detail, /1 call of unknown cost is not counted/);
});

test('an old ledger line without the unknown mark still reads as known', (t) => {
  const dir = fresh(t);
  fs.mkdirSync(path.join(dir, '_budget'), { recursive: true });
  fs.writeFileSync(path.join(dir, '_budget', 'spend.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), kind: 'images', usd: 0.08, what: 'old' })}\n`);
  assert.deepEqual(budget.spentOf('images'), { day: 0.08, month: 0.08, unknown: { day: 0, month: 0 } });
});

test('a Gemini call is metered: unknown with no price set, priced from its tokens when .env gives one', (t) => {
  fresh(t);
  const body = { usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200, thoughtsTokenCount: 50 } };
  assert.equal(budget.geminiCost(body.usageMetadata), null);
  budget.noteGeminiCall(body, 'picture check');
  assert.deepEqual(
    ledger().map((e) => [e.kind, e.usd, e.units]),
    [['models', null, 1250]],
  );
  assert.match(ledger()[0]!.what, /picture check \(gemini, 1250 tokens\)/);
  process.env.YAPPED_PRICE_GEMINI_IN_PER_M = '0.5';
  process.env.YAPPED_PRICE_GEMINI_OUT_PER_M = '2';
  t.after(() => {
    delete process.env.YAPPED_PRICE_GEMINI_IN_PER_M;
    delete process.env.YAPPED_PRICE_GEMINI_OUT_PER_M;
  });
  assert.equal(budget.geminiCost(body.usageMetadata), (1000 * 0.5 + 250 * 2) / 1e6);
  budget.noteGeminiCall(body, 'picture check');
  assert.equal(ledger()[1]!.usd, 0.001);
  // With only one of the two prices set, or a reply with no token count, the call is still a call: unknown.
  delete process.env.YAPPED_PRICE_GEMINI_IN_PER_M;
  budget.noteGeminiCall(body, 'trends search');
  budget.noteGeminiCall({}, 'trends search');
  assert.deepEqual(budget.spentOf('models').unknown, { day: 3, month: 3 });
});

test('a model reply the router does not price is kept as a call of unknown cost, under its model name', async (t) => {
  fresh(t, { OPENROUTER_API_KEY: 'stand-in-not-a-key' });
  standInFetch(t, () => new Response(['data: {"choices":[{"delta":{"content":"fine"}}]}', 'data: [DONE]', ''].join('\n\n'), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  const { getLlm } = await import('../src/llm/llm.js');
  await getLlm()!.complete('openai/gpt-test', [{ role: 'user', content: 'hi' }]);
  assert.deepEqual(
    ledger().map((e) => [e.usd, e.what]),
    [[null, 'openai/gpt-test']],
  );
});

test('the Gemini searches are counted, and not made once the model budget is spent', async (t) => {
  fresh(t, { GEMINI_API_KEY: 'stand-in-not-a-key', YAPPED_BUDGET_MODELS_DAY: '1' });
  const calls = standInFetch(t, () => Response.json({ candidates: [{ content: { parts: [{ text: '{"verdict":"true","what":"It is so.","details":[]}' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }));
  const { checkClaim, lookUp } = await import('../src/trends.js');
  assert.equal((await checkClaim('they cast a new actor as the lead'))?.verdict, 'true');
  await lookUp('basketball', 'a game');
  assert.equal(calls.length, 2);
  assert.deepEqual(budget.spentOf('models').unknown, { day: 2, month: 2 });
  budget.noteSpend('models', 5, 'spent');
  assert.equal(await checkClaim('they cast a new actor as the lead'), null);
  assert.equal(await lookUp('basketball', 'a game'), null);
  assert.equal(calls.length, 2, 'nothing reached Gemini once the budget was spent');
});
