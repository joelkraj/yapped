import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { Deck } from '@yapped/shared';

/**
 * Today as the day's one sheet (studio/src/today/day.ts): the one free press, the priced presses that
 * never show an unknown cost as $0, the header line, the producer's hints, readiness and stock, tonight's
 * stream plan with Joel's edits, and the pair card's choices. The engine's own code makes the inputs where
 * it can (a real prepared challenge in the creator view, real readiness and stock, a real empty plan), so
 * the trimmed shapes on the studio side are checked against what the engine really sends. No network.
 */

const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-today-day-'));
process.env.YAPPED_PROJECTS = projects;
after(() => fs.rmSync(projects, { recursive: true, force: true }));
globalThis.fetch = (async () => {
  throw new Error('no network in a test');
}) as typeof fetch;

const day = await import('../../studio/src/today/day.js');
const { prepareChallenge, creatorChallenge } = await import('../src/production/prepared.js');
const { emptyResearch } = await import('../src/production/research.js');
const { readiness, stock } = await import('../src/production/showrunner.js');
const { planStream } = await import('../src/stream/plan.js');
const { decksDir } = await import('../src/game/decks.js');

const DAY = '2026-12-09';
const NOW = Date.parse('2026-12-09T15:00:00Z');
const today = path.join(import.meta.dirname, '..', '..', 'studio', 'src', 'today');
const code = (file: string) =>
  fs
    .readFileSync(path.join(today, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

/** A fake engine: every request it was sent, and the answer it gives. */
function fakeEngine(answer: (path: string, init?: { method?: string; body?: string }) => { status: number; body: unknown }) {
  const asked: { path: string; method: string; body: unknown }[] = [];
  const call: import('../../studio/src/today/day.js').EngineCall = async (p, init) => {
    asked.push({ path: p, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
    const a = answer(p, init);
    return { status: a.status, json: async () => a.body };
  };
  return { call, asked };
}

// ---------- The one free press ----------

test('Prepare today is POST /api/day/prepare with model false, and nothing else is requested by that press', async () => {
  const req = day.prepareRequest(DAY);
  assert.deepEqual(req, { path: '/api/day/prepare', method: 'POST', body: { day: DAY, model: false } });
  const result = { day: DAY, at: '2026-12-09T07:02:00.000Z', by: 'button', steps: [{ name: 'pair', state: 'done', detail: '3 games' }], spent: { usd: 0, unknownCalls: 0 } };
  const engine = fakeEngine(() => ({ status: 200, body: result }));
  const got = await day.send(engine.call, req, 'Preparing the whole day', day.readPrepResult);
  assert.equal(got.kind, 'ok');
  assert.equal(engine.asked.length, 1, 'one request');
  assert.deepEqual(engine.asked[0], { path: '/api/day/prepare', method: 'POST', body: { day: DAY, model: false } });
  // The priced press is a different request, and only it may carry model true.
  assert.deepEqual(day.pricedRequest('games', DAY).body, { day: DAY, model: true });
  assert.deepEqual(day.pricedRequest('sharpen', DAY), { path: '/api/stream/plan/sharpen', method: 'POST', body: { day: DAY, confirm: true } });
  // In the page, the free press sends exactly prepareRequest and nothing from the old batch-making path.
  const page = code('Today.tsx');
  assert.match(page, /send\(call, prepareRequest\(localDay\(\)\)/);
  assert.doesNotMatch(page, /prepareTodayBatch|PREPARE_TODAY_PATH|batches\/today|model: true/);
});

test('opening Today only reads', () => {
  for (const r of day.dayReads(DAY)) assert.equal(r.method, 'GET', r.path);
  assert.deepEqual(
    day.dayReads(DAY).map((r) => r.path),
    [`/api/day?day=${DAY}`, `/api/stream/plan?day=${DAY}`, '/api/pair', `/api/day/callbacks?day=${DAY}`],
  );
  assert.equal(day.estimateRequest('games').method, 'GET', 'asking the estimate spends nothing');
});

test('one button in studio/src/today prepares the day, not two', () => {
  const files = fs.readdirSync(today).filter((f) => f.endsWith('.tsx'));
  const labels = files.flatMap((f) => [...code(f).matchAll(/'Prepare today'|"Prepare today"|>\s*Prepare today\s*</g)].map(() => f));
  assert.deepEqual(labels, ['Today.tsx'], 'one "Prepare today" label');
  const presses = files.flatMap((f) => [...code(f).matchAll(/prepareRequest\(/g)].map(() => f));
  assert.deepEqual(presses, ['Today.tsx'], 'one press sends the free prepare');
  for (const f of files) assert.doesNotMatch(code(f), /Prepare today's plan/, `${f} still has the old button`);
});

// ---------- Money ----------

test('an estimate with unknown cost renders "calls of unknown cost" and never $0', () => {
  const view = day.estimateView({ lines: ['About one call per challenge: $0.00 so far today.', 'Two decks at most.'], budget: 'Models: $1.20 of $10.00 spent today.', blocked: null, usd: 0, unknownCalls: 5 });
  assert.equal(view.cost, '5 calls of unknown cost.');
  for (const line of [view.cost, ...view.lines]) assert.doesNotMatch(line, /\$0(?:\.00)?(?!\d|\.\d)/, line);
  assert.equal(view.budget, 'Models: $1.20 of $10.00 spent today.', 'the budget sentence is shown as the engine wrote it');
  // Not said at all: not known, never zero.
  const silent = day.estimateView({ lines: ['Sharpen: one call.'], budget: '', blocked: null });
  assert.match(silent.cost, /not known/);
  assert.doesNotMatch(silent.cost, /\$0/);
  const zeroUnknown = day.estimateView({ lines: ['It costs $0.'], budget: '', blocked: null, known: false, calls: 2 });
  assert.equal(zeroUnknown.cost, '2 calls of unknown cost.');
  assert.equal(zeroUnknown.lines[0], 'It costs an unknown amount.');
  // Known: said as it is.
  assert.equal(day.estimateView({ lines: [], budget: '', blocked: null, usd: 0.1, known: true }).cost, 'About $0.10.');
  // A blocked budget carries its sentence, and the card offers nothing to confirm.
  assert.equal(day.estimateView({ lines: [], budget: 'b', blocked: 'The models budget for today is spent.' }).blocked, 'The models budget for today is spent.');
  assert.equal(day.readEstimate({ nope: 1 }), null);
});

test('what was spent counts unknown calls instead of zeroing them', () => {
  assert.equal(day.spentLine({ usd: 0, unknownCalls: 2 }), 'Spent: 2 calls of unknown cost.');
  assert.equal(day.spentLine({ usd: 0.42, unknownCalls: 1 }), 'Spent: $0.42 known, plus 1 call of unknown cost.');
  assert.equal(day.spentLine({ usd: 0, unknownCalls: 0 }), 'Spent: $0.00.', 'the free prep truly spent nothing');
  assert.equal(day.spentLine({ unknownCalls: 0 }), 'Spent: not known.');
});

test('the paid steps fold: estimate or "unknown", whether the key is there, and the free fallback; never a key value', () => {
  const rows = day.paidRows([
    { step: 'Live voice (Gemini Live)', when: 'while recording or streaming', estimate: '$6.20 an hour', known: true, keyPresent: true, fallback: 'none: Gremlin sits out' },
    { step: "The producer's model", when: 'on the priced press', estimate: '$0', known: false, keyPresent: false, fallback: 'the plain rules' },
    { step: 'Video read', when: 'off', estimate: 'a few cents a video', known: false, keyPresent: true, fallback: "the feed's description" },
  ]);
  assert.deepEqual(
    rows.map((r) => [r.cost, r.key]),
    [
      ['$6.20 an hour', 'key set'],
      ['unknown', 'no key on this computer'],
      ['unknown (a guess: a few cents a video)', 'key set'],
    ],
  );
  assert.equal(rows[1]!.fallback, 'the plain rules');
});

// ---------- The header line ----------

test('the header says when the day was prepared, or why not', () => {
  assert.equal(day.prepLine({ state: 'failed', why: 'the pair record could not be read' }).text, 'Not prepared: the pair record could not be read');
  assert.equal(day.prepLine({ state: 'not-prepared', why: 'the engine was not running at 06:00' }).text, 'Not prepared: the engine was not running at 06:00');
  const at = new Date(2026, 11, 9, 7, 2).toISOString();
  assert.equal(day.prepLine({ day: DAY, at, by: 'timer', steps: [] }).text, 'Prepared 07:02 (by the morning timer)');
  const one = day.prepLine({ day: DAY, at, by: 'button', steps: [{ name: 'topics', state: 'failed', detail: 'No feed answered.' }] });
  assert.equal(one.text, 'Prepared 07:02 (from Today), 1 step failed');
  assert.equal(one.tone, 'warn');
  assert.deepEqual(
    day.stepLines({ day: DAY, at, by: 'button', steps: [{ name: 'topics', state: 'failed', detail: 'No feed answered.' }, { name: 'games', state: 'done', detail: '4 games' }] }).map((s) => s.text),
    ["This week's topics: failed. No feed answered.", "Today's games: done. 4 games"],
  );
  // GET /api/day as P18 answers it, and the prepare answer wrapped or not.
  const read = day.readDay({ status: { state: 'not-prepared', why: 'nobody has prepared today yet' }, paid: [{ step: 's', when: 'w', estimate: '', known: false, keyPresent: false, fallback: 'f' }], stock: null });
  assert.equal(read?.paid.length, 1);
  assert.equal(day.prepLine(read?.status).text, 'Not prepared: nobody has prepared today yet');
  assert.equal(day.readPrepResult({ result: { day: DAY, at, by: 'button', steps: [] } })?.by, 'button');
});

test('a route this engine does not have is a plain line, not a failure', async () => {
  const engine = fakeEngine((p) => (p.startsWith('/api/day') ? { status: 404, body: { error: 'not found' } } : { status: 409, body: { error: 'The models budget for today is spent.' } }));
  const absent = await day.send(engine.call, day.prepareRequest(DAY), 'Preparing the whole day', day.readPrepResult);
  assert.deepEqual(absent, { kind: 'absent', why: 'Preparing the whole day is not in this engine yet.' });
  const refused = await day.send(engine.call, day.pricedRequest('sharpen', DAY), 'Sharpening');
  assert.deepEqual(refused, { kind: 'error', why: 'The models budget for today is spent.' });
  const down = await day.send(async () => Promise.reject(new Error('Could not reach the engine.')), day.prepareRequest(DAY), 'x');
  assert.deepEqual(down, { kind: 'error', why: 'Could not reach the engine.' });
  // A real 404 with its own sentence (no plan for that day) is said as it is.
  assert.deepEqual(day.reach(404, { error: 'There is no plan for 2026-12-09 yet.' }, 'x'), { kind: 'error', why: 'There is no plan for 2026-12-09 yet.' });
});

// ---------- Games: hints, readiness, stock ----------

const deckFile = (format: string) => {
  for (const f of fs.readdirSync(decksDir).filter((n) => n.endsWith('.json'))) {
    const deck = JSON.parse(fs.readFileSync(path.join(decksDir, f), 'utf8')) as Deck;
    if (deck.format === format && !(deck as { goal?: unknown; hiddenCategory?: unknown }).hiddenCategory) return deck;
  }
  throw new Error(`no ${format} deck`);
};

test("the producer's hints show from the engine's creator view: hook, heat, payoff, needle, callback and clips, with no dealt item named", () => {
  const deck = deckFile('blind-ranking');
  const research = { ...emptyResearch(NOW), decks: [deck] };
  const { challenge } = prepareChallenge(deck, 'authentic', research, { cohost: 'gremlin', id: 'today-day-test', now: NOW });
  const view = creatorChallenge(challenge, deck);
  const hints = day.producerHints(view);
  assert.equal(hints.open, true);
  assert.ok(hints.hook, 'a hook for the first two seconds');
  assert.ok(hints.payoff, 'the payoff to land');
  assert.ok(hints.needle, 'what Gremlin will needle Joel about');
  assert.ok(hints.clips.length > 0, 'likely clips');
  assert.ok(!hints.payoff!.startsWith('Payoff to land'), 'the prefix is the label, not the text');
  // A blind game's creator view never names an item Joel will be dealt.
  const shown = JSON.stringify(hints).toLowerCase();
  for (const item of deck.items) assert.ok(!shown.includes(item.name.toLowerCase()), `"${item.name}" is not in the hints`);
  // The full producer's copy of the same blind game is not shown at all.
  assert.equal(day.producerHints({ ...challenge, view: 'full' }).open, false);
  // A game Joel is meant to know (planned entertainment) shows its hints from any copy.
  const planned = prepareChallenge(deck, 'semi-scripted', research, { cohost: 'gremlin', id: 'today-day-test-2', now: NOW }).challenge;
  const open = day.producerHints(planned);
  assert.equal(open.open, true);
  assert.ok(open.heat, 'the item to bring the heat on');
});

test('a checked rematch line and the score callback are picked out', () => {
  const hints = day.producerHints({
    view: 'creator',
    preset: 'blind-challenge',
    hooks: ['Rematch: Joel took the last one.', 'Rank fast food without knowing what comes next.'],
    plan: { conflicts: [], talkingPoints: ['Bring the heat on number one: where the first thing goes decides the game.', 'Payoff to land: both boards side by side.', 'Gremlin will needle Joel about the record: Gremlin leads 4-2.', 'Something else.'], callbacks: ['Gremlin leads 4-2 over Joel.', 'Running bit: the ketchup thing'], clipBets: ['Likely Short: the last reveal.'] },
  });
  assert.equal(hints.rematch, 'Rematch: Joel took the last one.');
  assert.equal(hints.hook, 'Rank fast food without knowing what comes next.');
  assert.equal(hints.heat, 'number one: where the first thing goes decides the game.');
  assert.equal(hints.payoff, 'both boards side by side.');
  assert.equal(hints.needle, 'the record: Gremlin leads 4-2.');
  assert.equal(hints.callback, 'Gremlin leads 4-2 over Joel.');
  assert.deepEqual(hints.clips, ['Likely Short: the last reveal.']);
});

test('readiness tags, and a kind with no unplayed deck is a warning row with what to do', () => {
  const challenges = [
    { id: 'pc-a', deckId: 'a', title: 'A', format: 'who-am-i', blocked: [], briefId: 'b-a', assets: [{ state: 'ready', detail: 'Every item dealt has its picture.' }] },
    { id: 'pc-b', deckId: 'b', title: 'B', format: 'blind-ranking', blocked: [{ severity: 'block', code: 'x', message: 'Too few items have pictures for a game.' }], briefId: 'b-b', assets: [{ state: 'missing', detail: '2 items have no picture and no name card.' }] },
  ] as never;
  const r = readiness({ challenges });
  const tags = (id: string) => day.readinessTags(day.readinessFor(r, id)!).map((t) => t.text);
  assert.deepEqual(tags('pc-b'), ['Not ready', 'Pictures missing', 'Brief saved', 'Too few items have pictures for a game.']);
  const a = day.readinessFor(r, 'pc-a')!;
  if (!a.ruleBuiltShort) assert.ok(tags('pc-a').includes('Gives no rule-built Short'));
  assert.ok(day.readinessTags({ ...a, ruleBuiltShort: false }).some((t) => t.text === 'Gives no rule-built Short' && t.tone === 'warn'));
  assert.equal(day.readinessFor(undefined, 'pc-a'), null);

  // Real stock from the engine: no decks at all, so every kind is empty and warned.
  const counted = stock({ decks: [], past: [] });
  const rows = day.stockRows(counted);
  assert.ok(rows.length > 0);
  const mystery = rows.find((row) => /^Mystery draft/.test(row.text));
  assert.ok(mystery, 'the mystery draft kind is listed even with no decks');
  assert.equal(mystery.text, 'Mystery draft: 0 unplayed decks');
  assert.equal(mystery.warn, true);
  assert.equal(mystery.advice, "Turn the producer's model on to draft new ones, or replay.");
  assert.deepEqual(day.stockRows({ kinds: [{ kind: 'k', word: 'Who am I', decks: 3, unplayed: 3, daysLeftAtTwoADay: 1, line: '' }], decks: 3, unplayed: 3, lines: [] }), [{ text: 'Who am I: 3 unplayed decks, 1 day left at two a day', warn: false }]);
});

// ---------- Tonight's stream plan ----------

const item = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'headline', title: `Title ${id}`, source: 'Dexerto', why: `Why ${id}`, summary: `Summary ${id}`, rights: 'link-only', origin: { from: 'news-rss', at: '2026-12-09T06:00:00Z' }, ...extra });
const fixturePlan = {
  day: DAY,
  rev: 3,
  minutes: 150,
  madeAt: '2026-12-09T06:00:00Z',
  madeBy: 'rules',
  title: 'Tonight',
  segments: [
    { id: 'news', part: 'news', kind: 'conversation', title: 'News and trends', minutes: 20, plan: { type: 'hits', items: [item('n1'), item('n2', { pinned: true }), item('n3', { fresh: true }), item('n4', { backup: true })] } },
    { id: 'story', part: 'story', kind: 'conversation', title: 'Second story', minutes: 10, problem: 'Second story: nothing found', plan: { type: 'story', items: [] } },
    { id: 'drama', part: 'drama', kind: 'conversation', title: 'Drama', minutes: 15, plan: { type: 'story', items: [item('d1', { stale: 'over a day old' })] } },
  ],
  leftOut: [{ candidate: { id: 'c1', title: 'A sad story', source: 'BBC' }, why: { id: 'deaths', label: 'Deaths and violence are left out' } }],
  problems: ['Second story: nothing found'],
  shows: {},
  forecast: { lines: ['145 minutes with Gremlin, about $15.00.'], fits: true, usd: 15, rateKnown: true },
};

test('the plan card: parts with minutes, sources, summaries and why, fresh apart, stale marked, problems as they are, left out with Restore', () => {
  const answer = day.readPlanAnswer({ day: DAY, plan: fixturePlan, forecast: fixturePlan.forecast });
  assert.ok(answer?.plan);
  const parts = day.planParts(answer.plan);
  assert.deepEqual(
    parts.map((p) => [p.title, p.minutes, p.items.map((r) => r.item.id), p.fresh.map((r) => r.item.id), p.problem ?? '']),
    [
      ['News and trends', 20, ['n1', 'n2', 'n4'], ['n3'], ''],
      ['Second story', 10, [], [], 'Second story: nothing found'],
      ['Drama', 15, ['d1'], [], ''],
    ],
  );
  assert.deepEqual(parts[0]!.items[1]!.tags, ['Pinned']);
  assert.deepEqual(parts[0]!.items[2]!.tags, ['Backup']);
  assert.deepEqual(parts[2]!.items[0]!.tags, ['Stale: over a day old']);
  assert.equal(parts[0]!.items[0]!.item.summary, 'Summary n1');
  assert.equal(answer.forecast?.lines[0], '145 minutes with Gremlin, about $15.00.');
  assert.deepEqual(day.leftOutRows(answer.plan), [{ candidateId: 'c1', title: 'A sad story', source: 'BBC', why: 'Deaths and violence are left out', edit: { op: 'restore', candidateId: 'c1' } }]);
  // No plan yet is an answer too.
  assert.deepEqual(day.readPlanAnswer({ day: DAY, plan: null, forecast: null }), { plan: null, forecast: null });
});

test("each item's edits are the plan's edit ops: move up and down by one, use a backup, pin, drop", () => {
  const segment = fixturePlan.segments[0] as never;
  const labels = (i: number) => day.itemEdits(segment, i).map((e) => e.label);
  assert.deepEqual(labels(0), ['Move down', 'Pin', 'Drop']);
  assert.deepEqual(labels(1), ['Move up', 'Move down', 'Unpin', 'Drop']);
  assert.deepEqual(labels(3), ['Move up', 'Use backup', 'Pin', 'Drop']);
  const edits = Object.fromEntries(day.itemEdits(segment, 1).map((e) => [e.label, e.edit]));
  assert.deepEqual(edits['Move up'], { op: 'move', itemId: 'n2', part: 'news', index: 0 });
  assert.deepEqual(edits['Move down'], { op: 'move', itemId: 'n2', part: 'news', index: 2 });
  assert.deepEqual(day.editRequest(DAY, { op: 'drop', itemId: 'n1' }), { path: '/api/stream/plan/edit', method: 'POST', body: { day: DAY, op: 'drop', itemId: 'n1' } });
  assert.deepEqual(day.refreshRequest(DAY), { path: '/api/stream/plan/refresh', method: 'POST', body: { day: DAY } });
  assert.deepEqual(day.showRequest(DAY, 'tonight'), { path: '/api/stream/plan/show', method: 'POST', body: { day: DAY, purpose: 'tonight' } });
  assert.deepEqual([...day.MINUTE_CHOICES], [90, 120, 150, 180]);
});

test("a real plan from the planner reads on the card: with nothing gathered, every part says so", async () => {
  const plan = planStream({ day: DAY, topicsFile: null, inbox: [], batch: null, pair: null, now: NOW });
  const answer = day.readPlanAnswer(JSON.parse(JSON.stringify({ day: DAY, plan, forecast: plan.forecast })));
  assert.ok(answer?.plan);
  const parts = day.planParts(answer.plan);
  assert.equal(parts.length, plan.segments.length);
  assert.equal(parts.reduce((n, p) => n + p.minutes, 0), plan.segments.reduce((n, s) => n + s.minutes, 0));
  assert.ok(parts.some((p) => p.problem), 'parts that found nothing say so');
  assert.ok((answer.forecast?.lines.length ?? 0) > 0, 'the forecast lines');
});

test('a find: a link, or pasted words with a handle and where from, with an optional picture', () => {
  assert.deepEqual(day.findRequest({}), { problem: "Paste a link, the post's words, or a screenshot." });
  assert.deepEqual(day.findRequest({ url: 'http://x.test/a' }), { problem: 'A link starts with https://.' });
  assert.deepEqual(day.findRequest({ text: '  hot take  ', author: '@someone', via: 'X' }), { path: '/api/stream/inbox', method: 'POST', body: { text: 'hot take', author: '@someone', via: 'X' } });
  assert.deepEqual(day.findRequest({ pictureDataUrl: 'data:image/gif;base64,AAAA' }), { problem: 'A screenshot is a PNG, JPEG or WebP picture.' });
  assert.equal((day.findRequest({ pictureDataUrl: 'data:image/png;base64,AAAA' }) as { body: { pictureDataUrl: string } }).body.pictureDataUrl, 'data:image/png;base64,AAAA');
});

// ---------- The pair ----------

const pairView = {
  persona: 'gremlin',
  names: { creator: 'Joel', cohost: 'Gremlin' },
  nameNote: '',
  score: { creator: 2, cohost: 4, draws: 0, disputed: 1, games: 6, streak: null, last: null },
  rows: [],
  disputed: [{ sessionId: '2026-12-08-20-00-00-aaaaaa', at: '2026-12-08T20:00:00Z', deckId: 'd', title: 'Rank fast food', format: 'blind-ranking', winner: 'none', claim: 'cohost', why: 'Gremlin called it its own.', canSettle: true }],
  open: [{ sessionId: '2026-12-07-20-00-00-bbbbbb', at: '2026-12-07T20:00:00Z', deckId: 'm', title: 'Mystery draft', format: 'blind-auction', winner: 'none', why: 'No result on the recording.', canSettle: true }],
  receipts: [
    { text: 'Joel paid $40 for a teddy bear.', sessionId: 's1', day: '2026-12-08' },
    { text: 'r2', sessionId: 's2', day: '2026-12-07' },
    { text: 'r3', sessionId: 's3', day: '2026-12-06' },
    { text: 'r4', sessionId: 's4', day: '2026-12-05' },
  ],
  stake: null,
  stakes: ['Loser reads chat in a funny voice'],
  canon: [{ id: 'c-1234', text: 'The ketchup incident', at: '2026-12-08T22:00:00Z', from: 'show:abc' }],
  screenLine: '',
  stakeLine: '',
  recordLine: 'Gremlin leads 4-2.',
  skipped: [],
  updatedAt: null,
};

test('a disputed game yields the three settle choices; a game left open can be called a draw', () => {
  const view = day.readPair(pairView)!;
  assert.equal(day.scoreLine(view), 'Gremlin leads 4-2. 2 games to settle.');
  const choices = day.settleChoices(view, view.disputed[0]!);
  assert.deepEqual(
    choices.map((c) => [c.label, c.request.body?.winner]),
    [
      ['Joel won', 'creator'],
      ['Gremlin won', 'cohost'],
      ['Leave it disputed', null],
    ],
  );
  for (const c of choices) assert.deepEqual([c.request.path, c.request.method, c.request.body?.sessionId], ['/api/pair/settle', 'POST', '2026-12-08-20-00-00-aaaaaa']);
  assert.deepEqual(day.settleChoices(view, view.open[0]!).map((c) => c.label), ['Joel won', 'Gremlin won', 'A draw']);
  // Before his name is set, the buttons still say who.
  assert.equal(day.settleChoices({ names: { creator: '', cohost: 'Gremlin' } }, view.disputed[0]!)[0]!.label, 'Joel won');
  assert.deepEqual(day.stakeRequest(null), { path: '/api/pair/stake', method: 'POST', body: { text: null } });
  assert.deepEqual(day.dropCanonRequest('c-1234'), { path: '/api/pair/canon/c-1234', method: 'DELETE' });
  assert.equal(day.readPair({ hello: 1 }), null);
});

test("last night's lines: each offered with keep and no, minus any already kept or already refused", () => {
  const callbacks = day.readCallbacks({ day: DAY, callbacks: [{ text: 'Gremlin swore off auctions forever', from: 'show:2026-12-08-abc' }, { text: 'The ketchup incident', from: 'show:2026-12-08-abc' }, { text: 'Joel owes Gremlin a song', from: 'show:2026-12-08-abc' }] })!;
  assert.equal(callbacks.length, 3);
  const rows = day.callbackRows(callbacks, pairView.canon, ['Joel owes Gremlin a song']);
  assert.deepEqual(rows, [{ text: 'Gremlin swore off auctions forever', from: 'show:2026-12-08-abc', keep: { path: '/api/pair/canon', method: 'POST', body: { text: 'Gremlin swore off auctions forever', from: 'show:2026-12-08-abc' } } }]);
  // The card offers "Keep as a callback" and "No" for each.
  const card = code('PairCard.tsx');
  assert.match(card, /Keep as a callback/);
  assert.match(card, />\s*No\s*</);
  // A bare array is read too; anything else is not a list.
  assert.equal(day.readCallbacks([{ text: 'x', from: 'show:1' }])?.length, 1);
  assert.equal(day.readCallbacks({ nope: true }), null);
});
