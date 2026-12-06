import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { HealthState } from '@yapped/shared';

/**
 * Budgets (budget/budget.ts): what each kind of paid service has cost today and this month, the warning at
 * 80%, the hard limit, and what gives way when one is spent. Every network call here is a stand-in: no
 * test reaches a model, a voice, a painter or Upload-Post.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-budget-'));
process.env.YAPPED_PROJECTS = root;
for (const key of Object.keys(process.env)) if (key.startsWith('YAPPED_BUDGET_') || key.startsWith('YAPPED_PRICE_')) delete process.env[key];
delete process.env.YAPPED_MOCK_LLM;
delete process.env.OPENROUTER_API_KEY;
delete process.env.FAL_KEY;
delete process.env.ANTHROPIC_API_KEY;
process.env.YAPPED_CLAUDE = '0';

const budget = await import('../src/budget/budget.js');
const { refusedWhileRetired, retireCohost, SIGN_OFF_NOTE } = await import('../src/budget/retire.js');
const { startLifespan, resetShows } = await import('../src/live/lifespan.js');
const { LiveUsage } = await import('../src/live/usage.js');
const { liveSessions } = await import('../src/live/open.js');

/** A fresh, empty projects folder for one test, and its env keys put back afterwards. */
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

/** A fetch that records it was called and answers what it is given. */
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

test('the defaults stop only a runaway, and .env sets or switches off each limit', (t) => {
  fresh(t);
  const voice = budget.spendStatus('voice');
  assert.deepEqual(voice.limits, { day: 25, month: 300 });
  assert.equal(voice.level, 'ok');
  assert.deepEqual(budget.spendStatus('posts').limits, { day: null, month: null });

  process.env.YAPPED_BUDGET_MODELS_DAY = '4.5';
  process.env.YAPPED_BUDGET_MODELS_MONTH = 'off';
  process.env.YAPPED_BUDGET_IMAGES_DAY = 'nonsense';
  t.after(() => {
    delete process.env.YAPPED_BUDGET_MODELS_DAY;
    delete process.env.YAPPED_BUDGET_MODELS_MONTH;
    delete process.env.YAPPED_BUDGET_IMAGES_DAY;
  });
  assert.deepEqual(budget.spendStatus('models').limits, { day: 4.5, month: null });
  // A value that is not a number keeps the default rather than switching the limit off.
  assert.equal(budget.spendStatus('images').limits.day, 5);
});

test('0 means nothing may be spent, never "no limit"; only off or none switches a limit off', (t) => {
  fresh(t, { YAPPED_BUDGET_VOICE_DAY: '0', YAPPED_BUDGET_VOICE_MONTH: '0', YAPPED_BUDGET_READER_DAY: '0', YAPPED_BUDGET_IMAGES_DAY: 'none' });
  const voice = budget.spendStatus('voice');
  assert.deepEqual(voice.limits, { day: 0, month: 0 });
  assert.equal(voice.level, 'over', 'spent before anything is spent');
  assert.match(budget.spentSentence(voice), /set to nothing \(YAPPED_BUDGET_VOICE_(DAY|MONTH)=0\), so the cohost says a short line and sits out/);
  budget.noteSpend('voice', 100, 'a runaway');
  assert.equal(budget.spendStatus('voice').level, 'over');
  assert.match(budget.budgetBlock('reader') ?? '', /reader voice budget for today is set to nothing/);
  assert.throws(() => budget.paid('reader', 500, 'a line'), budget.BudgetSpent);
  assert.equal(budget.spendStatus('images').limits.day, null);
  assert.equal(budget.spendingHealth().state, 'down');
});

test('spending adds up from the ledger, the live-voice log, open connections and the outbox, by day and month', (t) => {
  const dir = fresh(t);
  const now = Date.now();
  const lastMonth = new Date(new Date(now).getFullYear(), new Date(now).getMonth() - 1, 15).toISOString();
  const earlierThisMonth = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1, 0, 30).toISOString();
  fs.mkdirSync(path.join(dir, '_live-logs'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '_live-logs', 'usage.jsonl'),
    [
      { at: new Date(now - 1000).toISOString(), model: 'gemini', cost: { usd: 3 } },
      { at: lastMonth, model: 'gemini', cost: { usd: 100 } },
      { at: earlierThisMonth, model: 'gemini', cost: { usd: 2 } },
    ]
      .map((u) => JSON.stringify(u))
      .join('\n') + '\n{"at": torn line',
  );
  const untrack = budget.trackOpenVoice('conn-1', () => 1.5);
  t.after(untrack);
  const voice = budget.spentOf('voice', now);
  assert.equal(voice.day, new Date(earlierThisMonth).toDateString() === new Date(now).toDateString() ? 6.5 : 4.5);
  assert.equal(voice.month, 6.5);
  untrack();
  assert.equal(budget.spentOf('voice', now).month, 5);

  budget.noteSpend('models', 0.25, 'test');
  budget.noteSpend('models', 0, 'a mock costs nothing and is not written');
  budget.noteModelSpend(null, 'unpriced');
  assert.equal(budget.spentOf('models').day, 0.25);
  // A call the service did not price is kept, as a call of unknown cost, never as $0.
  assert.deepEqual(budget.spentOf('models').unknown, { day: 1, month: 1 });
  assert.equal(fs.readFileSync(budget.ledgerFile(), 'utf8').trim().split('\n').length, 2);

  // Uploads are counted from the publishing outbox, read only.
  const outbox = path.join(dir, '_publishing', 'outbox');
  fs.mkdirSync(outbox, { recursive: true });
  fs.writeFileSync(path.join(outbox, 'a.json'), JSON.stringify({ attempts: [{ kind: 'upload', startedAt: new Date(now - 5000).toISOString() }, { kind: 'cancel', startedAt: new Date(now).toISOString() }, { kind: 'upload', startedAt: lastMonth }] }));
  fs.writeFileSync(path.join(outbox, 'broken.json'), '{');
  assert.deepEqual(budget.spentOf('posts', now), { day: 1, month: 1, unknown: { day: 0, month: 0 } });
  const before = fs.readFileSync(path.join(outbox, 'a.json'), 'utf8');
  budget.spendingHealth();
  assert.equal(fs.readFileSync(path.join(outbox, 'a.json'), 'utf8'), before, 'the outbox is never written');
});

test('a budget warns at 80% and is spent at its limit; the sentence says what happens and which key changes it', (t) => {
  fresh(t, { YAPPED_BUDGET_IMAGES_DAY: '1' });
  budget.noteSpend('images', 0.79, 'test');
  assert.equal(budget.spendStatus('images').level, 'ok');
  budget.noteSpend('images', 0.02, 'test');
  assert.equal(budget.spendStatus('images').level, 'warn');
  assert.equal(budget.budgetBlock('images'), null);
  budget.noteSpend('images', 0.2, 'test');
  const status = budget.spendStatus('images');
  assert.equal(status.level, 'over');
  assert.equal(status.period, 'day');
  const why = budget.budgetBlock('images')!;
  assert.match(why, /image generation budget for today is spent \(\$1\.01 of \$1\.00\), so new pictures wait/);
  assert.match(why, /YAPPED_BUDGET_IMAGES_DAY/);
  // YAPPED_BUDGET_WARN_AT moves the warning.
  process.env.YAPPED_BUDGET_WARN_AT = '0.5';
  t.after(() => delete process.env.YAPPED_BUDGET_WARN_AT);
  assert.equal(budget.warnShare(), 0.5);
});

test('a priced call is refused once its budget is spent, and counted before it is made', (t) => {
  fresh(t, { YAPPED_BUDGET_READER_DAY: '0.01' });
  budget.paid('reader', 50, 'fifty characters'); // 50 chars at $0.10 per 1,000: half a cent
  assert.equal(budget.spentOf('reader').day, 0.005);
  budget.paid('reader', 60, 'sixty more');
  assert.throws(() => budget.paid('reader', 10, 'one more'), (err: unknown) => err instanceof budget.BudgetSpent && err.status === 429 && err.kind === 'reader');
  // Upload-Post enforces its own plan: a posts budget only ever warns.
  fresh(t, { YAPPED_BUDGET_POSTS_MONTH: '1' });
  assert.equal(budget.budgetBlock('posts'), null);
});

test('the reader voice and the painter ask the budget before they reach fal', async (t) => {
  fresh(t, { FAL_KEY: 'stand-in-not-a-key', YAPPED_BUDGET_READER_DAY: '1', YAPPED_BUDGET_IMAGES_DAY: '1' });
  const calls = standInFetch(t, () => new Response(JSON.stringify({ audio: { url: 'https://example.invalid/a.mp3' } }), { status: 200 }));
  const { speak } = await import('../src/voice/fal-tts.js');
  const { paint } = await import('../src/cohost/paint.js');
  const persona = { voice: { model: 'fal-ai/elevenlabs/tts/turbo-v2.5', voice: 'Brian' } } as Parameters<typeof speak>[0];
  await speak(persona, 'Number one, the Hulk.');
  assert.equal(calls.length, 1);
  const kept = fs.readFileSync(budget.ledgerFile(), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { kind: string; units: number });
  assert.deepEqual(kept.map((e) => [e.kind, e.units]), [['reader', 21]]);

  budget.noteSpend('reader', 5, 'spent');
  budget.noteSpend('images', 5, 'spent');
  await assert.rejects(speak(persona, 'Number two.'), /reader voice budget for today is spent/);
  await assert.rejects(paint('a gremlin'), /image generation budget for today is spent/);
  assert.equal(calls.length, 1, 'nothing reached fal once the budgets were spent');
});

test('a model call is refused once the model budget is spent, keeps what it cost, and a live game has a reserve', async (t) => {
  fresh(t, { OPENROUTER_API_KEY: 'stand-in-not-a-key', YAPPED_BUDGET_MODELS_DAY: '0.05' });
  const sse = () =>
    new Response(['data: {"choices":[{"delta":{"content":"fine"}}]}', 'data: {"choices":[],"usage":{"cost":0.04}}', 'data: [DONE]', ''].join('\n\n'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const calls = standInFetch(t, sse);
  const { getLlm } = await import('../src/llm/llm.js');
  const llm = getLlm()!;
  assert.equal((await llm.complete('openai/gpt-test', [{ role: 'user', content: 'hi' }])).text, 'fine');
  assert.equal(budget.spentOf('models').day, 0.04);
  await llm.complete('openai/gpt-test', [{ role: 'user', content: 'again' }]);
  assert.equal(calls.length, 2);
  // $0.08 of $0.05: spent. The next call never leaves the machine, and says why.
  await assert.rejects(llm.complete('openai/gpt-test', [{ role: 'user', content: 'once more' }]), /language models budget for today is spent.*plain rules.*editing stops/);
  assert.equal(calls.length, 2);
  // With a live session open, the referee and the judges keep answering inside the reserve ($2 by default).
  liveSessions.open += 1;
  t.after(() => {
    liveSessions.open -= 1;
  });
  await llm.complete('openai/gpt-test', [{ role: 'user', content: 'is that a bid?' }]);
  assert.equal(calls.length, 3);
});

test('the brief writer falls back to plain rules when the model budget is spent', async (t) => {
  fresh(t, { OPENROUTER_API_KEY: 'stand-in-not-a-key', YAPPED_BUDGET_MODELS_DAY: '0.01' });
  const calls = standInFetch(t, () => new Response('', { status: 500 }));
  budget.noteSpend('models', 1, 'spent');
  const { modelBriefWriter } = await import('../src/production/brief.js');
  const writer = await modelBriefWriter(2000);
  assert.ok(writer);
  // Null is what tells makeBrief to write with plain rules.
  assert.equal(await writer.write('system', 'user'), null);
  assert.equal(calls.length, 0);
});

test('health has one spending line: fine with today\'s figures, degraded near a budget, down when one is spent', (t) => {
  fresh(t, { YAPPED_BUDGET_MODELS_DAY: '1' });
  let line = budget.spendingHealth();
  assert.equal(line.component, 'spending');
  assert.equal(line.state, 'ok');
  assert.match(line.detail, /Nothing paid for yet today/);
  budget.noteSpend('models', 0.85, 'test');
  line = budget.spendingHealth();
  assert.equal(line.state, 'degraded');
  assert.match(line.detail, /Language models: \$0\.85 today of \$1\.00/);
  budget.noteSpend('models', 0.2, 'test');
  line = budget.spendingHealth();
  assert.equal(line.state, 'down');
  assert.match(line.detail, /editing stops/);
  // What is only near its budget is still said beside what is spent.
  budget.noteSpend('reader', 2.5, 'test');
  assert.match(budget.spendingHealth().detail, /editing stops.*Near a budget too\. Reader voice: \$2\.50 today of \$3\.00/);
});

test('the preflight never fails a recording over money: it warns and says what will be different', (t) => {
  fresh(t, { YAPPED_BUDGET_VOICE_DAY: '2' });
  let item = budget.spendingPreflight('gemini');
  assert.equal(item.state, 'ok');
  assert.match(item.detail, /\$2\.00 of today's live-voice budget left for Gemini Live/);
  const untrack = budget.trackOpenVoice('other-tab', () => 2.5);
  t.after(untrack);
  item = budget.spendingPreflight('chain-sonnet');
  assert.equal(item.state, 'warn');
  assert.match(item.detail, /live voice budget for today is spent/);
  assert.match(item.fix!, /You can still record: the cohost sits this one out/);
});

test('a retired cohost says one short line of its own, then goes offstage and its voice is closed', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const said: string[] = [];
  const told: HealthState[] = [];
  let closed = 0;
  let offstage = 0;
  let hungUp = 0;
  const cohost = { note: (text: string, respond?: boolean) => void said.push(`${respond}:${text}`), close: () => void (closed += 1) };
  const parts = { cohost: () => cohost, offstage: () => void (offstage += 1), hangUp: () => void (hungUp += 1), tell: (h: HealthState) => void told.push(h) };
  const r = retireCohost(parts, 'The live voice budget for today is spent.', true);
  assert.deepEqual(said, [`true:${SIGN_OFF_NOTE}`]);
  assert.deepEqual(told.map((h) => [h.component, h.state]), [['spending', 'down']]);
  assert.equal(closed, 0, 'not cut off mid-sentence');
  t.mock.timers.tick(10_000);
  assert.deepEqual([offstage, closed, hungUp, r.gone], [1, 1, 1, true]);
  assert.deepEqual(told.map((h) => h.component), ['spending', 'voice']);
  assert.match(told[1]!.detail, /recording and the game carry on/);

  // Over budget as it opened: nothing to sign off from, so it leaves at once without a word.
  said.length = 0;
  retireCohost(parts, 'spent', false);
  assert.deepEqual(said, []);
  assert.equal(closed, 2);

  // A cohost still being opened is waited for, then closed.
  let later: typeof cohost | null = null;
  const waiting = retireCohost({ ...parts, cohost: () => later }, 'spent', false);
  t.mock.timers.tick(3000);
  assert.equal(waiting.gone, false);
  later = cohost;
  t.mock.timers.tick(1000);
  assert.equal(waiting.gone, true);
  assert.equal(closed, 3);
});

test('a cohost retired before it is open is put offstage at once and closed within a moment of opening', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let offstage = 0;
  let closed = 0;
  let cohost: { note(): void; close(): void } | null = null;
  const r = retireCohost({ cohost: () => cohost, offstage: () => void (offstage += 1), hangUp: () => undefined, tell: () => undefined }, 'spent', false);
  assert.ok(offstage >= 1, 'offstage before it can greet anyone, so a greeting is held back');
  cohost = { note: () => assert.fail('no sign-off line: it said nothing'), close: () => void (closed += 1) };
  t.mock.timers.tick(100);
  assert.equal(closed, 1);
  assert.equal(r.gone, true);
});

test('a retired cohost stays offstage: no participation change puts a closed voice back on', () => {
  assert.equal(refusedWhileRetired(true, { type: 'participation', mode: 'active' }), true);
  assert.equal(refusedWhileRetired(true, { type: 'participation', mode: 'listening' }), true);
  assert.equal(refusedWhileRetired(true, { type: 'participation', mode: 'offstage' }), false);
  assert.equal(refusedWhileRetired(true, { type: 'mark' }), false, 'every other control works as before');
  assert.equal(refusedWhileRetired(false, { type: 'participation', mode: 'active' }), false);
});

test('a connection opened over a spent budget retires its cohost at once, without a line, not after the first few seconds', async (t) => {
  fresh(t, { YAPPED_BUDGET_VOICE_DAY: '0' });
  resetShows();
  const retired: [string, boolean][] = [];
  let spent = 0;
  const life = startLifespan(new URL('ws://localhost/live?persona=gremlin'), 'conn-open-over', { pulse: () => 0, spentUsd: () => spent, warn: () => undefined, end: () => assert.fail('nothing ends'), retire: (m, signOff) => retired.push([m, signOff]), everyMs: 60_000, bare: true });
  t.after(() => life.stop());
  await Promise.resolve();
  assert.equal(retired.length, 1);
  assert.equal(retired[0]![1], false, 'it has said nothing, so it has no sign-off line to say');
  spent = 0.5;
  life.check();
  assert.equal(retired.length, 1, 'asked once');
});

test('a cohost that has said nothing has no sign-off line even when its open line has already cost something', async (t) => {
  // A service billed by the open minute (grok, which a session counts as until its model is set) has spent
  // a little before any word: a session slow to reach its first look, on a loaded machine, had its silent
  // cohost asked for a sign-off line and closed only after the grace for it.
  fresh(t, { YAPPED_BUDGET_VOICE_DAY: '0' });
  resetShows();
  const retired: [string, boolean][] = [];
  const life = startLifespan(new URL('ws://localhost/live?persona=gremlin'), 'conn-open-minute', { pulse: () => 0, spentUsd: () => 0.003, talked: () => false, warn: () => undefined, end: () => assert.fail('nothing ends'), retire: (m, signOff) => retired.push([m, signOff]), everyMs: 60_000, bare: true });
  t.after(() => life.stop());
  await Promise.resolve();
  assert.deepEqual(retired.map(([, signOff]) => signOff), [false]);
  // And one that has been heard has its line, whatever it has cost.
  const heard = startLifespan(new URL('ws://localhost/live?persona=gremlin'), 'conn-heard', { pulse: () => 0, spentUsd: () => 0, talked: () => true, warn: () => undefined, end: () => assert.fail('nothing ends'), retire: (m, signOff) => retired.push([m, signOff]), everyMs: 60_000, bare: true });
  t.after(() => heard.stop());
  await Promise.resolve();
  assert.deepEqual(retired.map(([, signOff]) => signOff), [false, true]);
});

test('the persona\'s words are not written here: the sign-off note only asks for a short line of its own', () => {
  assert.match(SIGN_OFF_NOTE, /of your own/);
  assert.ok(SIGN_OFF_NOTE.length < 220);
});

test('every connection counts against the day\'s voice budget: warned near it, and the cohost retired at it while the session carries on', (t) => {
  fresh(t, { YAPPED_BUDGET_VOICE_DAY: '10' });
  resetShows();
  let spent = 0;
  const warned: HealthState[] = [];
  const ended: string[] = [];
  const retired: [string, boolean][] = [];
  const life = startLifespan(new URL('ws://localhost/live?persona=gremlin'), 'conn-budget', {
    pulse: () => 0,
    spentUsd: () => spent,
    warn: (h) => warned.push(h),
    end: (m) => ended.push(m),
    retire: (m, signOff) => retired.push([m, signOff]),
    bare: true,
  });
  t.after(() => life.stop());
  spent = 7;
  life.check();
  assert.deepEqual(warned, []);
  spent = 8.5;
  life.check();
  life.check();
  assert.equal(warned.length, 1, 'warned once');
  assert.equal(warned[0]!.component, 'spending');
  assert.match(warned[0]!.detail, /Live voice: \$8\.50 today of \$10\.00/);
  spent = 10.2;
  life.check();
  life.check();
  assert.equal(retired.length, 1);
  assert.match(retired[0]![0], /live voice budget for today is spent/);
  assert.equal(retired[0]![1], true, 'it has been talking, so it has a line to say');
  assert.deepEqual(ended, [], 'the connection, and so the recording, carries on');
  assert.equal(life.retiredBy(), 'budget');
  assert.equal(life.endedBy(), null);
});

test('without a way to retire the cohost, the day\'s budget only warns, and a show\'s ceiling retires rather than ends when it can', (t) => {
  fresh(t, { YAPPED_BUDGET_VOICE_DAY: '1' });
  resetShows();
  const warned: HealthState[] = [];
  const ended: string[] = [];
  const bare = startLifespan(new URL('ws://localhost/live'), 'conn-bare', { pulse: () => 0, spentUsd: () => 5, warn: (h) => warned.push(h), end: (m) => ended.push(m), bare: true });
  t.after(() => bare.stop());
  bare.check();
  bare.check();
  assert.deepEqual(ended, []);
  assert.deepEqual(warned.map((h) => [h.component, h.state]), [['spending', 'down']]);
  bare.stop();

  fresh(t, { YAPPED_BUDGET_VOICE_DAY: 'off', YAPPED_BUDGET_VOICE_MONTH: 'off' });
  const retired: string[] = [];
  const show = startLifespan(new URL('ws://localhost/live?show=budgeted'), 'conn-show', { pulse: () => 0, spentUsd: () => 41, warn: () => undefined, end: (m) => ended.push(m), retire: (m) => retired.push(m), bare: true });
  t.after(() => show.stop());
  show.check();
  assert.deepEqual(ended, []);
  assert.match(retired[0]!, /its \$40\.00 limit, so the cohost is sitting out the rest of it/);
  assert.equal(show.retiredBy(), 'cost');
});

test('a hung-up voice is not counted after it was closed, even on a service billed by the open minute', () => {
  const used = new LiveUsage();
  used.model = 'grok';
  used.heard(48_000 * 60); // a minute at 24 kHz, 16-bit
  used.hangUp(60_000);
  used.heard(48_000 * 600);
  used.spoke(48_000 * 10);
  const total = used.total(3_600_000);
  assert.equal(total.sessionSec, 60);
  assert.equal(total.spokeSec, 0);
  assert.deepEqual(total.cost, { usd: 0.08, from: 'minutes' });
});

// (The 60 s is the retirement's own wait for a cohost still being opened, budget/retire.ts: past it there
// is nothing left to close and the test fails. A clock of its own here failed under a loaded machine.)
test('a live session whose voice budget is already spent keeps going: the cohost is closed, the creator told, and nothing ends', { timeout: 60_000 }, async (t) => {
  const dir = fresh(t, { YAPPED_BUDGET_VOICE_DAY: '1' });
  fs.mkdirSync(path.join(dir, '_live-logs'), { recursive: true });
  fs.writeFileSync(path.join(dir, '_live-logs', 'usage.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), model: 'gemini', cost: { usd: 1.5 } })}\n`);
  const { EventEmitter } = await import('node:events');
  const { handleLiveSocket } = await import('../src/live/socket.js');
  const lease = await import('../src/live/open.js');
  lease.resetStudioLease();
  class Studio extends EventEmitter {
    readonly OPEN = 1;
    readyState = 1;
    received: string[] = [];
    send(data: unknown) {
      if (typeof data === 'string') this.received.push(data);
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.emit('close');
    }
    told = () => this.received.map((d) => JSON.parse(d) as { type: string; health?: HealthState; message?: string });
  }
  const studio = new Studio();
  t.after(() => studio.close());
  let closed = 0;
  let retired!: () => void;
  const gone = new Promise<void>((resolve) => (retired = resolve));
  const notes: string[] = [];
  const parts = {
    openCohost: () => ({ appendAudio: () => undefined, sendText: () => undefined, note: (text: string) => void notes.push(text), remember: () => undefined, interject: () => undefined, creatorTalkingFor: () => 0, interrupted: () => undefined, floorBusy: () => false, quietSince: () => 0, close: () => void ((closed += 1), retired()) }),
    createReader: () => ({ voice: 'test', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
    openEars: async () => null,
    think: async () => null,
    thinkWell: async () => null,
    judgeBid: async () => null,
  };
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, new URL('ws://localhost/live?persona=gremlin&memory=off&name=Joel&model=gemini'), parts as never);
  await gone; // the cohost is retired (closed)
  const told = studio.told();
  const spending = told.find((e) => e.type === 'health' && e.health?.component === 'spending');
  assert.match(spending!.health!.detail, /live voice budget for today is spent \(\$1\.50 of \$1\.00\)/);
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(studio.told().some((e) => e.type === 'health' && e.health?.component === 'voice' && e.health.state === 'down'), 'the creator is told the cohost is sitting out');
  // It had said nothing in this connection, so it leaves without a sign-off line, and nothing ends.
  assert.ok(!notes.some((n) => n.includes('voice time for today is used up')));
  assert.equal(studio.readyState, 1, 'the live connection, and the recording with it, carries on');
  assert.ok(!told.some((e) => e.type === 'error'), 'no error was sent');
  // Putting it back on (the creator's control, or a show's next state) is turned away: its voice is closed.
  const lastShow = () => studio.told().filter((e) => e.type === 'show').at(-1) as { state?: { participation?: string } } | undefined;
  assert.equal(lastShow()?.state?.participation, 'offstage');
  studio.emit('message', Buffer.from(JSON.stringify({ type: 'participation', mode: 'active' })), false);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(lastShow()?.state?.participation, 'offstage', 'still offstage');
});

/**
 * A live session that goes over the day's voice budget part way through: the cohost makes one sound
 * (muted or not), then a report from the voice service puts the day over, and a later look retires it.
 * Returns the notes it was sent and what the studio was told.
 */
async function retiredMidSession(t: TestContext, muted: boolean) {
  const dir = fresh(t, { YAPPED_BUDGET_VOICE_DAY: '1' });
  fs.mkdirSync(path.join(dir, '_live-logs'), { recursive: true });
  // Just under the day's budget when it opens: what this connection costs puts it over, at a later look.
  fs.writeFileSync(path.join(dir, '_live-logs', 'usage.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), model: 'gemini', cost: { usd: 0.995 } })}\n`);
  const { EventEmitter } = await import('node:events');
  const { handleLiveSocket } = await import('../src/live/socket.js');
  const lease = await import('../src/live/open.js');
  lease.resetStudioLease();
  class Studio extends EventEmitter {
    readonly OPEN = 1;
    readyState = 1;
    received: string[] = [];
    send(data: unknown) {
      if (typeof data === 'string') this.received.push(data);
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.emit('close');
    }
    told = () => this.received.map((d) => JSON.parse(d) as { type: string; health?: HealthState; message?: string });
  }
  const studio = new Studio();
  t.after(() => studio.close());
  let retired!: () => void;
  const gone = new Promise<void>((resolve) => (retired = resolve));
  const notes: string[] = [];
  let made!: () => void;
  const voiceMade = new Promise<void>((resolve) => (made = resolve));
  type Handlers = { onUsage: (usage: Record<string, unknown>) => void; onAudio: (pcm: Buffer, recordedLaugh?: boolean) => void };
  const parts = {
    openCohost: (_model: string, _persona: unknown, _setup: unknown, handlers: Handlers) => {
      setImmediate(() => {
        // Muted (the emergency mute) before it makes a sound: what it makes then is not played.
        if (muted) studio.emit('message', Buffer.from(JSON.stringify({ type: 'cohost-mute', on: true })), false);
        handlers.onAudio(Buffer.alloc(48_000), false);
        // Only then the cost that puts the day over its budget, so the sign-off is decided after that sound.
        handlers.onUsage({ promptTokenCount: 200_000, responseTokenCount: 2_000 });
        made();
      });
      return { appendAudio: () => undefined, sendText: () => undefined, note: (text: string) => void notes.push(text), remember: () => undefined, interject: () => undefined, creatorTalkingFor: () => 0, interrupted: () => undefined, floorBusy: () => false, quietSince: () => 0, close: () => retired() };
    },
    createReader: () => ({ voice: 'test', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
    openEars: async () => null,
    think: async () => null,
    thinkWell: async () => null,
    judgeBid: async () => null,
  };
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, new URL('ws://localhost/live?persona=gremlin&memory=off&name=Joel&model=gemini'), parts as never);
  await voiceMade;
  await gone; // the cohost is retired (closed)
  const spending = studio.told().find((e) => e.type === 'health' && e.health?.component === 'spending' && e.health.state === 'down');
  assert.match(spending?.health?.detail ?? '', /live voice budget for today is spent/);
  assert.equal(studio.readyState, 1, 'the live connection, and the recording with it, carries on');
  return { signedOff: notes.some((n) => n.includes('voice time for today is used up')) };
}

// (60 s: the budget is looked at every 5 s, and a loaded machine is slower still.)
test('a cohost retired over a spent voice budget leaves without a sign-off when it has cost something but none of its voice was heard', { timeout: 60_000 }, async (t) => {
  // Its open line has cost something (a report from the voice service), and the voice it made came while
  // it was muted, so it was never played: it has said nothing anyone heard, and has nothing to sign off.
  assert.equal((await retiredMidSession(t, true)).signedOff, false);
});

test('a cohost retired over a spent voice budget whose voice was heard says a line on the way out', { timeout: 60_000 }, async (t) => {
  assert.equal((await retiredMidSession(t, false)).signedOff, true);
});
