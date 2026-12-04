import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logStart, measureLog, percentile, readLog, summarise, type LogEntry } from '../src/live/latency.js';

const here = path.dirname(fileURLToPath(import.meta.url));
/** The first minute of a real session (2026-11-25T03-13-11, chain-haiku), only the entries the report reads. */
const NAME = '2026-11-25T03-13-11-614Z-first-minute.jsonl';
const firstMinute = readLog(fs.readFileSync(path.join(here, 'fixtures', NAME), 'utf8'));

test("a log's start is read from its name, to the millisecond, so its tenths of a second line up with the studio's epoch times", () => {
  assert.equal(logStart('2026-11-27T22-05-56-011Z.jsonl'), Date.parse('2026-11-27T22:05:56.011Z'));
  assert.equal(logStart(NAME), Date.parse('2026-11-25T03:13:11.614Z'));
  assert.ok(Number.isNaN(logStart('notes.jsonl')));
  // The recording the studio began says when it began, at t=0.1 of the same log: they agree within 0.1 s.
  const played = firstMinute.find((entry) => entry.type === 'played' && entry.reply === 6)!;
  assert.ok(Math.abs((played.atEpochMs as number) - logStart(NAME) - 26_000) < 200);
});

test('replayed on a real minute: a reply is paired with the last thing asked of it, not a cue it overtook', () => {
  const samples = measureLog(NAME, firstMinute);
  const of = (stage: string) => samples.filter((one) => one.stage === stage).map((one) => [one.t, one.ms]);
  // "$3." was handed to the voice at 24.9 s; reply 6 began to play at 1795576417738 (26.1 s).
  assert.deepEqual(
    of('line-to-audible').find(([t]) => t === 24.9),
    [24.9, 1795576417738 - Date.parse('2026-11-25T03:13:11.614Z') - 24_900],
  );
  // The item's cue at 17.1 was overtaken by their line at 17.6 before any reply: it is not counted.
  assert.ok(!of('cue-to-audible').some(([t]) => t === 17.1));
  assert.deepEqual(of('cue-to-audible').map(([t]) => t), [0.1, 41.1]);
  // Their bid of $3, read 1.4 s after their last sound, was on the board 0.8 s after it.
  assert.deepEqual(samples.find((one) => one.stage === 'speech-to-reading' && one.t === 24.9)?.ms, 1400);
  assert.deepEqual(of('speech-to-intent'), [[24.9, 800], [33.4, 500]]);
  // Their voice inside reply 7 at 38.0 s, and the studio's interrupted message at 38.7.
  assert.deepEqual(of('interrupt-to-silence'), [[38.7, 700]]);
  // Every sample here is the route the session ran on.
  assert.ok(samples.every((one) => one.route === 'chain-haiku'));
  // No reader-played in a log of 2026-11-25: that stage has nothing, and is not made up.
  assert.equal(of('reader-delay').length, 0);
});

test('a line with no amount in it is never paired with the bid after it', () => {
  const entries: LogEntry[] = [
    { t: 1, type: 'model', model: 'chain-sonnet' },
    { t: 10, type: 'ears-heard', text: "All right, let's see what happens", timing: { quiet: 500, behind: 100 } },
    { t: 14, type: 'ears-heard', text: 'Seven.', timing: { quiet: 500, behind: 300 } },
    { t: 14.2, type: 'game', highBid: { by: 'creator', amount: 7 } },
  ];
  const intent = measureLog('2026-12-04T10-00-00-000Z.jsonl', entries).filter((one) => one.stage === 'speech-to-intent');
  assert.deepEqual(intent.map((one) => [one.t, one.ms]), [[14, 1000]]);
});

test('from the entries the engine now writes: reader delay and the talk-over decision are measured to the millisecond', () => {
  const entries: LogEntry[] = [
    { t: 0, type: 'model', model: 'gemini' },
    { t: 3.2, from: 'creator', type: 'reader-played', line: 1, atEpochMs: 1, sentAtEpochMs: 0, delayMs: 187, audioMs: 2100 },
    { t: 9.4, from: 'creator', type: 'reader-played', line: 2, atEpochMs: 1, sentAtEpochMs: 0, delayMs: 143, audioMs: 1800 },
    { t: 12, type: 'cohost-start', reply: 3 },
    { t: 12.6, type: 'you-start' },
    { t: 13.1, from: 'creator', type: 'talk-over', reply: 3, decision: 'hold', atEpochMs: 1, band: 0.03, room: 0.002, level: 0.05, spokeMs: 412 },
    { t: 13.5, from: 'creator', type: 'talk-over', reply: 3, decision: 'resume', atEpochMs: 1, band: 0.001, room: 0.002, level: 0.004 },
    { t: 13.6, from: 'creator', type: 'held', reply: 3 },
  ];
  const samples = measureLog('2026-12-04T10-00-00-000Z.jsonl', entries);
  assert.deepEqual(samples.filter((one) => one.stage === 'reader-delay').map((one) => one.ms), [187, 143]);
  // The decision's own evidence, not the tenth-of-a-second fallback (which would say 1000).
  assert.deepEqual(samples.filter((one) => one.stage === 'interrupt-to-silence').map((one) => one.ms), [412]);
  const rows = summarise(samples);
  assert.deepEqual(rows.find((row) => row.stage === 'reader-delay'), { stage: 'reader-delay', route: 'gemini', count: 2, p50: 143, p95: 187 });
});

test('percentiles are by nearest rank, and nothing for no samples', () => {
  const sorted = Array.from({ length: 20 }, (_, i) => (i + 1) * 100);
  assert.equal(percentile(sorted, 0.5), 1000);
  assert.equal(percentile(sorted, 0.95), 1900);
  assert.equal(percentile([700], 0.95), 700);
  assert.ok(Number.isNaN(percentile([], 0.5)));
});
