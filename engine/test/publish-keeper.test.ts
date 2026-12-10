import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { DiscoveryReport } from '@yapped/shared';

/**
 * The publish keeper (publish/keeper.ts) on a fake clock with fake work: it runs the read-only account check
 * itself before its first contact with Upload-Post, refuses to post when that fails (and says why), touches
 * the outbox only while a post is not final, never overlaps its runs, is off when switched off or without a
 * key, and never starts under the test runner unless a test asks. Nothing here reaches any network.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-keeper-'));
process.env.YAPPED_PROJECTS = path.join(root, 'projects');
process.env.YAPPED_CHANNELS = path.join(root, 'channels');
delete process.env.UPLOAD_POST_API_KEY;

const { accountCheckFirst, keeperFile, keeperLine, keeperState, noteAccountCheck, readKeeper, startPublishKeeper, RECHECK_MS } = await import('../src/publish/keeper.js');

const MIN = 60_000;
let n = 0;
/** A publishing folder of its own for each test. */
const freshRoot = () => path.join(root, `pub-${++n}`);
const envOf = (vars: Record<string, string>) => (name: string) => vars[name];
const WITH_KEY = envOf({ UPLOAD_POST_API_KEY: 'test-key' });

const report = (ok: boolean, at = new Date().toISOString()): DiscoveryReport => ({
  at,
  ok,
  ...(ok ? {} : { error: 'Upload-Post refused the API key.' }),
  uploadPostProfiles: ok ? ['up-main'] : [],
  accounts: [],
  destinations: ok ? [{ id: 'main.youtube', profileId: 'main', platform: 'youtube', uploadPostProfile: 'up-main', before: 'unverified', after: 'connected', change: 'connected', detail: '', held: [] }] : [],
  unclaimed: [],
  recorded: ok,
});

/** A fake clock and interval: fire() moves the clock one interval on, runs the keeper's tick and lets it finish. */
function fakeTimers(everyMs: number) {
  let clock = Date.parse('2026-12-09T09:00:00Z');
  let tick: (() => void) | null = null;
  let started = 0;
  const timers = {
    setInterval: ((fn: () => void, ms: number) => {
      assert.equal(ms, everyMs);
      started += 1;
      tick = fn;
      return { unref() {} } as unknown as NodeJS.Timeout;
    }) as unknown as typeof setInterval,
    clearInterval: (() => {
      tick = null;
    }) as unknown as typeof clearInterval,
  };
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
  };
  return {
    timers,
    now: () => clock,
    started: () => started,
    async fire(times = 1) {
      for (let i = 0; i < times; i += 1) {
        clock += everyMs;
        tick?.();
        await settle();
      }
    },
  };
}

test('with a key and an account check that fails: 30 minutes post nothing, the check ran once and the reason is said and kept', async () => {
  const where = freshRoot();
  const t = fakeTimers(5 * MIN);
  let checks = 0;
  let lookAfter = 0;
  const said: string[] = [];
  const stop = startPublishKeeper({ underTest: true, env: WITH_KEY, root: where, everyMs: 5 * MIN, timers: t.timers, now: t.now, log: (l) => said.push(l), check: async () => (checks++, report(false, new Date(t.now()).toISOString())), openWork: async () => true, lookAfter: async () => void lookAfter++ });
  assert.equal(keeperState(WITH_KEY, where), 'unchecked');
  await t.fire(6);
  assert.equal(lookAfter, 0);
  assert.equal(checks, 1, 'one check, not one every five minutes');
  assert.equal(keeperState(WITH_KEY, where), 'refused');
  assert.ok(said.some((l) => /failed: Upload-Post refused the API key\. Nothing is posted until a check passes/.test(l)), said.join('\n'));
  assert.match(keeperLine(WITH_KEY, where).line, /sends nothing: .*refused the API key/);
  assert.equal(readKeeper(where)?.check?.by, 'keeper');
  // An hour after the failed check it tries again.
  await t.fire(Math.ceil(RECHECK_MS / (5 * MIN)));
  assert.equal(checks, 2);
  assert.equal(lookAfter, 0);
  stop();
});

test('once the check passes, with open work for the first 11 minutes and none after, the outbox is looked after twice in 30 minutes', async () => {
  const where = freshRoot();
  const t = fakeTimers(5 * MIN);
  const start = t.now();
  let checks = 0;
  let lookAfter = 0;
  const said: string[] = [];
  const stop = startPublishKeeper({ underTest: true, env: WITH_KEY, root: where, everyMs: 5 * MIN, timers: t.timers, now: t.now, log: (l) => said.push(l), check: async () => (checks++, report(true)), openWork: async () => t.now() - start <= 11 * MIN, lookAfter: async () => void lookAfter++ });
  await t.fire(6);
  assert.equal(checks, 1);
  assert.equal(lookAfter, 2);
  assert.equal(keeperState(WITH_KEY, where), 'on');
  assert.ok(said.some((l) => /Checked the accounts with Upload-Post \(read only, recorded\): 1 profile reached, 1 of 1 destinations connected/.test(l)), said.join('\n'));
  assert.match(keeperLine(WITH_KEY, where).line, /sends approved and autopilot posts/);
  stop();
  await t.fire(2);
  assert.equal(lookAfter, 2, 'stopped');
});

test('switched off: nothing starts at all; without a key: no check and no look-after', async () => {
  const where = freshRoot();
  const off = fakeTimers(5 * MIN);
  let calls = 0;
  const count = async () => void calls++;
  startPublishKeeper({ underTest: true, env: envOf({ UPLOAD_POST_API_KEY: 'k', YAPPED_PUBLISH_KEEPER: 'off' }), root: where, everyMs: 5 * MIN, timers: off.timers, check: async () => (calls++, report(true)), openWork: async () => true, lookAfter: count });
  assert.equal(off.started(), 0);
  assert.equal(keeperState(envOf({ UPLOAD_POST_API_KEY: 'k', YAPPED_PUBLISH_KEEPER: 'off' }), where), 'off');

  const none = fakeTimers(5 * MIN);
  startPublishKeeper({ underTest: true, env: envOf({}), root: where, everyMs: 5 * MIN, timers: none.timers, check: async () => (calls++, report(true)), openWork: async () => true, lookAfter: count });
  await none.fire(6);
  assert.equal(calls, 0);
  assert.equal(keeperState(envOf({}), where), 'no-key');
  assert.equal(fs.existsSync(keeperFile(where)), false);
});

test('under the test runner it never starts unless asked', () => {
  const t = fakeTimers(5 * MIN);
  const stop = startPublishKeeper({ env: WITH_KEY, root: freshRoot(), everyMs: 5 * MIN, timers: t.timers });
  assert.equal(t.started(), 0);
  stop();
});

test('a run still going is never overlapped by the next, and a failure is said once while the next runs are still made', async () => {
  const where = freshRoot();
  noteAccountCheck(report(true), 'account-check', where);
  const t = fakeTimers(5 * MIN);
  let started = 0;
  let release: () => void = () => undefined;
  const said: string[] = [];
  const stop = startPublishKeeper({ underTest: true, env: WITH_KEY, root: where, everyMs: 5 * MIN, timers: t.timers, log: (l) => said.push(l), check: async () => assert.fail('already checked'), openWork: async () => true, lookAfter: () => (started++, new Promise<void>((r) => (release = r))) });
  await t.fire(3);
  assert.equal(started, 1, 'one run at a time');
  release();
  await new Promise((r) => setImmediate(r));
  await t.fire(1);
  assert.equal(started, 2);
  release();
  stop();

  let tries = 0;
  const t2 = fakeTimers(5 * MIN);
  const stop2 = startPublishKeeper({ underTest: true, env: WITH_KEY, root: where, everyMs: 5 * MIN, timers: t2.timers, log: (l) => said.push(l), openWork: async () => true, lookAfter: async () => {
    tries += 1;
    throw new Error('disk full');
  } });
  await t2.fire(4);
  assert.equal(tries, 4, 'every run is still made');
  assert.equal(said.filter((l) => /disk full/.test(l)).length, 1, said.join('\n'));
  stop2();
});

test("Joel's own recorded check decides too, and an unreadable keeper file is no check at all", () => {
  const where = freshRoot();
  noteAccountCheck(report(true), 'account-check', where);
  assert.equal(keeperState(WITH_KEY, where), 'on');
  noteAccountCheck(report(false), 'account-check', where);
  assert.equal(keeperState(WITH_KEY, where), 'refused');
  fs.writeFileSync(keeperFile(where), '{ not json');
  assert.equal(keeperState(WITH_KEY, where), 'unchecked');
});

test("reading the keeper's state never opens the publishing records (which would carry the old posts file over)", () => {
  const projects = process.env.YAPPED_PROJECTS!;
  fs.mkdirSync(path.join(projects, '_posting'), { recursive: true });
  fs.writeFileSync(path.join(projects, '_posting', 'posts.json'), JSON.stringify({ posts: [] }));
  assert.equal(keeperState(WITH_KEY), 'unchecked');
  keeperLine(WITH_KEY);
  assert.equal(fs.existsSync(path.join(projects, '_publishing')), false, 'nothing opened or migrated');
});

test('the gate autopilot waits on: a check that throws is a failure, said and kept; a pass lets it go', async () => {
  const where = freshRoot();
  const said: string[] = [];
  const failed = await accountCheckFirst({ env: WITH_KEY, root: where, log: (l) => said.push(l), check: async () => {
    throw new Error('getaddrinfo ENOTFOUND');
  } });
  assert.equal(failed.ok, false);
  assert.match((failed as { why: string }).why, /could not run: getaddrinfo ENOTFOUND/);
  // Within the hour it does not ask again.
  let asked = 0;
  const again = await accountCheckFirst({ env: WITH_KEY, root: where, check: async () => (asked++, report(true)) });
  assert.equal(again.ok, false);
  assert.equal(asked, 0);
  // An hour on, it asks, and a pass lets posting go.
  const later = await accountCheckFirst({ env: WITH_KEY, root: where, now: () => Date.now() + RECHECK_MS + MIN, check: async () => (asked++, report(true)) });
  assert.deepEqual(later, { ok: true });
  assert.equal(asked, 1);
  // Off, or no key: it never stands in the way, and never asks.
  assert.deepEqual(await accountCheckFirst({ env: envOf({ YAPPED_PUBLISH_KEEPER: 'off', UPLOAD_POST_API_KEY: 'k' }), root: freshRoot(), check: async () => assert.fail('asked') }), { ok: true });
  assert.deepEqual(await accountCheckFirst({ env: envOf({}), root: freshRoot(), check: async () => assert.fail('asked') }), { ok: true });
});
