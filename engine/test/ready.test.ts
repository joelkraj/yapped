import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * pnpm ready (scripts/ready.ts): each line from a hand-made state, the exit code, the voice forecast that
 * blocks naming both numbers, a kind with no unplayed deck as a problem line, Restream's sign-in as a
 * named gap, and keys said by name only. The last test runs the real command on an empty projects folder
 * with no key, as Joel's first run in a new folder would be.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-ready-'));
const { readyReport, describeReady } = await import('../scripts/ready.js');
const { forecast } = await import('../src/stream/forecast.js');
type ReadyInput = import('../scripts/ready.js').ReadyInput;
type StreamPlan = import('../src/stream/plan.js').StreamPlan;

const SECRET = 'sk-never-printed-0123456789';
const DAY = '2026-12-09';

const setupLine = (label: string, state: 'ok' | 'missing' | 'warn' | 'off', detail = `${label} detail.`, step = 6) => ({ step, label, state, detail });

function plan(minutes: { kind: string; minutes: number; game?: boolean }[]): StreamPlan {
  return {
    v: 1,
    day: DAY,
    rev: 1,
    minutes: minutes.reduce((sum, s) => sum + s.minutes, 0),
    madeAt: '2026-12-09T06:00:00Z',
    madeBy: 'rules',
    title: "Tonight's stream",
    segments: minutes.map((s, i) => ({ id: `p${i}`, part: `p${i}`, title: `Part ${i}`, kind: s.kind, minutes: s.minutes, plan: { type: 'open', items: [] }, ...(s.game ? { game: { challengeId: `c${i}`, title: 'A game', format: 'blind-ranking', hooks: [] } } : {}) })),
    leftOut: [{ candidate: { id: 'x' }, why: { id: 'death', label: 'a death' } }],
    dropped: [],
    seen: [],
    sources: [],
    problems: ['Second story: nothing found'],
    rules: [],
    shows: {},
  } as unknown as StreamPlan;
}

function state(over: Partial<ReadyInput> = {}): ReadyInput {
  const p = plan([{ kind: 'conversation', minutes: 60 }, { kind: 'challenge', minutes: 30, game: true }, { kind: 'break', minutes: 5 }]);
  return {
    where: ['Running from: C:/yapped', 'Projects folder: C:/yapped/projects', '.env: found here'],
    setup: {
      at: '2026-12-09T06:00:00Z',
      lines: [setupLine('ffmpeg', 'ok', 'ffmpeg 8.0.', 2), setupLine('OBS scene collection', 'ok'), setupLine('OBS React scene', 'ok'), setupLine('Watch page', 'ok'), setupLine('Restream', 'missing', 'no sign-in saved', 9), setupLine('Gemini realtime', 'ok', 'set', 12)],
      wouldSpend: [],
    },
    day: DAY,
    prep: { state: 'not-prepared', day: DAY, why: 'nobody has prepared today yet', line: 'Not prepared: nobody has prepared today yet.' },
    batch: { v: 1, id: `${DAY}-abcd`, createdAt: '2026-12-09T06:00:00Z', day: DAY, challenges: [{ minutes: 12 }, { minutes: 12 }, { minutes: 12 }, { minutes: 12 }] as never, sources: [] },
    readiness: {
      ready: 4,
      lines: ['Ready to record: 4 of 4.'],
      challenges: [
        { challengeId: 'a', deckId: 'a', title: 'Rank fast food', ready: true, pictures: 'ready', brief: true, blocked: [], ruleBuiltShort: true },
        { challengeId: 'b', deckId: 'b', title: 'Mystery draft', ready: true, pictures: 'ready', brief: true, blocked: [], ruleBuiltShort: false },
        { challengeId: 'c', deckId: 'c', title: 'Guess the hero: Marvel', ready: true, pictures: 'ready', brief: true, blocked: [], ruleBuiltShort: true },
        { challengeId: 'd', deckId: 'd', title: 'Secret duel: GTA', ready: true, pictures: 'ready', brief: true, blocked: [], ruleBuiltShort: true },
      ],
    },
    stock: {
      decks: 9,
      unplayed: 5,
      lines: [],
      kinds: [
        { kind: 'blind-ranking', word: 'Blind rankings', decks: 6, unplayed: 5, daysLeftAtTwoADay: 2, line: '' },
        { kind: 'who-am-i', word: 'Who am I', decks: 3, unplayed: 0, daysLeftAtTwoADay: 0, line: '' },
      ],
    } as never,
    plan: p,
    forecast: forecast({ segments: p.segments.map((s) => ({ kind: s.kind, minutes: s.minutes })), voiceLeft: { dayUsd: 40, monthUsd: 900 } }),
    voiceRate: 6.2,
    pair: { ok: true, line: 'Joel leads Gremlin 3-2 over 5 games.' },
    restream: { configured: true, connected: false },
    keeper: { state: 'unchecked', line: 'The keeper checks the accounts with Upload-Post (read only) before it sends anything.' },
    paid: [
      { step: 'Live voice (Gemini Live)', when: 'While Gremlin is on.', estimate: '$6.20 an hour', known: true, keyPresent: true, on: true, fallback: 'Gremlin sits out.' },
      { step: "A Short's words", when: 'Each Short.', estimate: '$0.01 to $0.03 a Short (not measured)', known: false, keyPresent: false, on: false, fallback: 'The working title.' },
    ],
    isSet: (key) => ['GOOGLE_API_KEY', 'ANTHROPIC_API_KEY', 'FAL_KEY', 'UPLOAD_POST_API_KEY'].includes(key),
    ...over,
  };
}

const text = (report: ReturnType<typeof readyReport>) => describeReady(report).join('\n');
const linesAt = (report: ReturnType<typeof readyReport>, level: string) => report.sections.flatMap((s) => s.lines).filter((l) => l.level === level).map((l) => l.text);

test('a ready day: both answers yes, exit 0, where it runs from first', () => {
  const report = readyReport(state());
  assert.equal(report.record.ok, true, report.record.why.join(' '));
  assert.equal(report.stream.ok, true, report.stream.why.join(' '));
  assert.equal(report.exitCode, 0);
  const out = describeReady(report);
  assert.deepEqual(out.slice(0, 3), ['Running from: C:/yapped', 'Projects folder: C:/yapped/projects', '.env: found here']);
  assert.ok(out.includes('Tonight can be recorded: yes.'));
  assert.ok(out.includes('Tonight can be streamed: yes.'));
  assert.match(text(report), /Ready to record: 4 of 4\./);
  assert.match(text(report), /Mystery draft: gives no rule-built Short\./);
  assert.match(text(report), /1 thing left out/);
  assert.match(text(report), /Keeper waiting for the account check/);
  assert.match(text(report), /Recording the games: about 48 minutes with Gremlin, about \$4\.96 of live voice\./);
});

test('a five hour plan against a $25 voice day blocks going live, naming both numbers', () => {
  const p = plan([{ kind: 'conversation', minutes: 300 }]);
  const f = forecast({ segments: [{ kind: 'conversation', minutes: 300 }], voiceLeft: { dayUsd: 25, monthUsd: 900 } });
  const report = readyReport(state({ plan: p, forecast: f }));
  assert.equal(report.stream.ok, false);
  assert.equal(report.record.ok, true, 'recording the games is not stopped by the stream');
  assert.equal(report.exitCode, 1);
  const block = report.stream.why.find((line) => line.includes('$31.00') && line.includes('$25.00'));
  assert.ok(block, `a blocking line with both numbers: ${report.stream.why.join(' | ')}`);
  assert.match(text(report), /Tonight can be streamed: no\. This plan needs about \$31\.00 of live voice and \$25\.00 is left today/);
});

test('a kind with no unplayed deck is a problem line, not a pass', () => {
  const report = readyReport(state());
  assert.ok(linesAt(report, 'problem').some((l) => /^Who am I: no unplayed deck left/.test(l)));
  assert.ok(!linesAt(report, 'ok').some((l) => l.startsWith('Who am I:')));
  assert.match(text(report), /\[PROBLEM\] Who am I: no unplayed deck left/);
});

test('Restream: not signed in, or no app keys, is a named gap, never a pass', () => {
  const signedOut = readyReport(state());
  assert.ok(linesAt(signedOut, 'gap').includes('Chat will not be read: not signed in to Restream. The stream goes out without Gremlin reading chat.'));
  assert.equal(signedOut.stream.ok, true, 'it does not block going live');
  const noKeys = readyReport(state({ restream: { configured: false, connected: false } }));
  assert.ok(linesAt(noKeys, 'gap').some((l) => l.startsWith('Chat will not be read: there are no Restream app keys')));
  const signedIn = readyReport(state({ restream: { configured: true, connected: true } }));
  assert.ok(!linesAt(signedIn, 'gap').some((l) => l.startsWith('Chat will not be read')));
});

test("keys are said by name only; a missing voice key blocks both; the rest are named gaps", () => {
  const report = readyReport(state({ isSet: (key) => key === 'ANTHROPIC_API_KEY' }));
  const words = text(report);
  assert.ok(!words.includes(SECRET));
  assert.match(words, /Missing GEMINI_API_KEY or GOOGLE_API_KEY: Gremlin's live voice/);
  assert.equal(report.record.ok, false);
  assert.equal(report.stream.ok, false);
  for (const name of ['RESTREAM_CLIENT_ID', 'RESTREAM_CLIENT_SECRET', 'OBS_WEBSOCKET_PASSWORD', 'YOUTUBE_API_KEY']) assert.ok(linesAt(report, 'gap').some((l) => l.startsWith(`Missing ${name}`)), name);
  assert.match(words, /Set: ANTHROPIC_API_KEY\./);
});

test('nothing prepared, no OBS collection, no watch page: each blocks what it stops, and the exit is 1', () => {
  const report = readyReport(
    state({
      batch: null,
      readiness: null,
      plan: null,
      forecast: null,
      setup: { at: '', lines: [setupLine('ffmpeg', 'ok'), setupLine('OBS scene collection', 'missing', 'config/obs/Yapped-2.json is not made yet.'), setupLine('Watch page', 'missing', 'studio/dist/watch.html is not built.')], wouldSpend: [] },
    }),
  );
  assert.equal(report.exitCode, 1);
  assert.ok(report.record.why.some((l) => l.startsWith('No games are prepared for 2026-12-09')));
  assert.ok(report.stream.why.some((l) => l.startsWith('There is no stream plan for 2026-12-09')));
  assert.ok(report.stream.why.some((l) => l.includes('Yapped-2.json')));
  assert.ok(report.stream.why.some((l) => l.includes('watch.html')));
});

test('more than one game in tonight\'s plan is a warning; not one ready game blocks recording', () => {
  const p = plan([{ kind: 'challenge', minutes: 30, game: true }, { kind: 'challenge', minutes: 30, game: true }]);
  const report = readyReport(state({ plan: p, forecast: forecast({ segments: p.segments.map((s) => ({ kind: s.kind, minutes: s.minutes })), voiceLeft: { dayUsd: 40, monthUsd: 900 } }), readiness: { ready: 0, lines: [], challenges: [{ challengeId: 'a', deckId: 'a', title: 'Rank fast food', ready: false, pictures: 'missing', brief: false, blocked: ['Two pictures are missing.'], ruleBuiltShort: true }] } }));
  assert.ok(linesAt(report, 'warn').some((l) => l.startsWith("2 games in tonight's plan")));
  assert.equal(report.record.ok, false);
  assert.ok(report.record.why.includes('Ready to record: 0 of 4.'));
});

test('pnpm ready on an empty projects folder with no key: where first, ".env: not found here", and exit 1 naming what blocks', () => {
  const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-ready-empty-'));
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'SystemDrive', 'SYSTEMDRIVE', 'windir', 'WINDIR', 'ProgramData', 'ALLUSERSPROFILE', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'COMSPEC', 'ComSpec']) if (process.env[key] !== undefined) env[key] = process.env[key];
  env.YAPPED_PROJECTS = projects;
  // (No key of any kind, and the test runner's own marker is not passed on: this is the command as Joel runs it.)
  const tsx = path.join(engine, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const run = spawnSync(process.execPath, [tsx, 'scripts/ready.ts'], { cwd: engine, env, encoding: 'utf8', timeout: 120_000 });
  const out = run.stdout.split(/\r?\n/);
  assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
  assert.match(out[0]!, /^Running from: /);
  assert.equal(out[1], `Projects folder: ${projects}`);
  // (The worktree a test runs in has no .env; Joel's main checkout does, so there it says found.)
  assert.match(out[2]!, /^\.env: (not found here|found here)/);
  assert.match(run.stdout, /Tonight can be recorded: no\. No games are prepared for/);
  assert.match(run.stdout, /Tonight can be streamed: no\. .*There is no stream plan for/);
  assert.match(run.stdout, /Chat will not be read: /);
});
