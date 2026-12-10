import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

/**
 * The morning timer (engine/src/day.ts startPrepTimer): on a fake clock it prepares once a day at the
 * first check at or after its time, never again that day, not at all when the day's prep file exists, and
 * once shortly after start when the engine starts after its time. It prints nothing on stdout and never
 * starts under the test runner without a clock of the test's own. prepStatus says the engine was not
 * running when the time passed with no file.
 */
const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-day-timer-'));
process.env.YAPPED_PROJECTS = projects;
globalThis.fetch = (async () => {
  throw new Error('no network in a test');
}) as typeof fetch;

const { startPrepTimer, startDayPrep, prepStatus, prepAt, videoReadsOn, localDay } = await import('../src/day.js');
type Schedule = import('../src/day.js').Schedule;

const MINUTE = 60_000;
const TZ = 'UTC';

/** A clock and timers the test moves by hand. */
function fakeTime(start: number) {
  let now = start;
  const every: (() => void)[] = [];
  const after: { fn: () => void; at: number }[] = [];
  const schedule: Schedule = {
    every: (fn) => {
      every.push(fn);
      return () => every.splice(every.indexOf(fn), 1);
    },
    after: (fn, ms) => {
      const one = { fn, at: now + ms };
      after.push(one);
      return () => {
        const i = after.indexOf(one);
        if (i >= 0) after.splice(i, 1);
      };
    },
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  /** Move the clock on minute by minute, firing what is due. */
  const run = async (ms: number) => {
    const end = now + ms;
    while (now < end) {
      now += MINUTE;
      for (const one of [...after]) {
        if (one.at <= now) {
          after.splice(after.indexOf(one), 1);
          one.fn();
          await settle();
        }
      }
      for (const fn of [...every]) fn();
      await settle();
      await settle();
    }
  };
  return { now: () => now, schedule, run };
}

test('over 48 hours with the prep at 07:00 the day is prepared exactly twice, at 07:00 each day', async () => {
  const time = fakeTime(Date.parse('2026-12-09T00:00:00Z'));
  const runs: { day: string; at: string; by: string }[] = [];
  const done = new Set<string>();
  const stop = startPrepTimer({
    at: '07:00',
    now: time.now,
    timeZone: TZ,
    schedule: time.schedule,
    prepared: async (day) => done.has(day),
    run: async (day, by) => {
      runs.push({ day, at: new Date(time.now()).toISOString().slice(11, 16), by });
      done.add(day);
    },
  });
  await time.run(48 * 60 * MINUTE);
  stop();
  assert.equal(runs.length, 2);
  assert.deepEqual(runs, [
    { day: '2026-12-09', at: '07:00', by: 'timer' },
    { day: '2026-12-10', at: '07:00', by: 'timer' },
  ]);
});

test('once a day even when the prep leaves no file (it failed to write): never again that day', async () => {
  const time = fakeTime(Date.parse('2026-12-09T06:00:00Z'));
  let runs = 0;
  const stop = startPrepTimer({ at: '07:00', now: time.now, timeZone: TZ, schedule: time.schedule, prepared: async () => false, run: async () => void (runs += 1) });
  await time.run(10 * 60 * MINUTE);
  stop();
  assert.equal(runs, 1);
});

test('a day already prepared is not prepared again', async () => {
  const time = fakeTime(Date.parse('2026-12-09T00:00:00Z'));
  const runs: string[] = [];
  const stop = startPrepTimer({ at: '07:00', now: time.now, timeZone: TZ, schedule: time.schedule, prepared: async (day) => day === '2026-12-09', run: async (day) => void runs.push(day) });
  await time.run(48 * 60 * MINUTE);
  stop();
  assert.deepEqual(runs, ['2026-12-10']);
});

test('started after its time on a day not prepared, it prepares once shortly after start', async () => {
  const time = fakeTime(Date.parse('2026-12-09T09:30:00Z'));
  const runs: { at: number; by: string }[] = [];
  const started = time.now();
  const stop = startPrepTimer({ at: '06:00', now: time.now, timeZone: TZ, schedule: time.schedule, firstAfterMs: 20_000, prepared: async () => false, run: async (_day, by) => void runs.push({ at: time.now(), by }) });
  await time.run(3 * 60 * MINUTE);
  stop();
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.by, 'start');
  assert.ok(runs[0]!.at - started <= MINUTE);
});

test('a failing prep is said on stderr (console.error), never stdout, and prepStatus says it did not finish', async () => {
  const time = fakeTime(Date.parse('2026-12-09T06:58:00Z'));
  const out: string[] = [];
  const err: string[] = [];
  // (The console, not the stream: under the test runner stdout also carries the runner's own reports.)
  const { log, info, error } = console;
  console.log = (...args: unknown[]) => void out.push(args.join(' '));
  console.info = (...args: unknown[]) => void out.push(args.join(' '));
  console.error = (...args: unknown[]) => void err.push(args.join(' '));
  let status;
  try {
    const stop = startPrepTimer({
      at: '07:00',
      now: time.now,
      timeZone: TZ,
      schedule: time.schedule,
      prepared: async () => false,
      run: async () => {
        throw new Error('the disk is full');
      },
    });
    await time.run(5 * MINUTE);
    status = await prepStatus('2026-12-09', { projects: fs.mkdtempSync(path.join(projects, 'x-')), now: time.now(), timeZone: TZ, env: { YAPPED_PREP_AT: '07:00' } });
    stop();
  } finally {
    Object.assign(console, { log, info, error });
  }
  assert.deepEqual(out, []);
  assert.ok(err.join('').includes('the disk is full'));
  assert.equal(status!.state, 'not-prepared');
  assert.match(status!.line, /the morning prep at 07:00 did not finish: the disk is full/);
});

test('prepStatus says the engine was not running when the time passed with no file', async () => {
  const empty = fs.mkdtempSync(path.join(projects, 'none-'));
  const at = Date.parse('2026-12-09T08:15:00Z');
  const status = await prepStatus('2026-12-09', { projects: empty, now: at, timeZone: TZ, env: { YAPPED_PREP_AT: '07:00' } });
  assert.equal(status.state, 'not-prepared');
  assert.equal(status.line, 'Not prepared: the engine was not running at 07:00.');
  const early = await prepStatus('2026-12-09', { projects: empty, now: Date.parse('2026-12-09T06:15:00Z'), timeZone: TZ, env: { YAPPED_PREP_AT: '07:00' } });
  assert.equal(early.line, 'Not prepared: nobody has prepared today yet; the morning prep runs at 07:00.');
  const off = await prepStatus('2026-12-09', { projects: empty, now: at, timeZone: TZ, env: { YAPPED_PREP_AT: 'off' } });
  assert.equal(off.line, 'Not prepared: nobody has prepared today yet.');
});

test('YAPPED_PREP_AT: 06:00 by default, off turns it off, a time is read as HH:MM', () => {
  assert.equal(prepAt({}), '06:00');
  assert.equal(prepAt({ YAPPED_PREP_AT: '' }), '06:00');
  assert.equal(prepAt({ YAPPED_PREP_AT: 'off' }), null);
  assert.equal(prepAt({ YAPPED_PREP_AT: '7:30' }), '07:30');
  assert.equal(prepAt({ YAPPED_PREP_AT: '25:00' }), '06:00');
  assert.equal(videoReadsOn({}), true);
  assert.equal(videoReadsOn({ NODE_TEST_CONTEXT: 'child' }), false);
  assert.equal(videoReadsOn({ YAPPED_VIDEO_READ: 'off' }), false);
});

test('under the test runner the timer never starts by itself', async () => {
  assert.ok(process.env.NODE_TEST_CONTEXT);
  let runs = 0;
  const stop = startPrepTimer({ at: '00:00', now: Date.now, prepared: async () => false, run: async () => void (runs += 1), firstAfterMs: 0, everyMs: 1 });
  const stopDay = startDayPrep({ projects: fs.mkdtempSync(path.join(projects, 'engine-')) });
  await new Promise((resolve) => setTimeout(resolve, 30));
  stop();
  stopDay();
  assert.equal(runs, 0);
  assert.equal(fs.existsSync(path.join(projects, '_stream', 'prep', `${localDay(Date.now())}.json`)), false);
});
