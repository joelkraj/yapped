import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { HealthState } from '@yapped/shared';

/**
 * How long a live connection may run (live/lifespan.ts). An ordinary session keeps today's 30 minutes
 * and nothing else; a show (show=<id>) runs for hours with an idle limit and a cost ceiling, counted for
 * the show across its connections. The clock is a stand-in that moves only when told.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-lifespan-'));
delete process.env.YAPPED_MAX_SESSION_MINUTES;
delete process.env.YAPPED_SHOW_MAX_HOURS;
delete process.env.YAPPED_SHOW_IDLE_MINUTES;
delete process.env.YAPPED_SHOW_MAX_USD;
delete process.env.YAPPED_INITIATIVE;
delete process.env.YAPPED_PRODUCE_TESTS;
// The day's and month's live-voice budgets count for every connection now (budget/budget.ts) and are tested
// in budget.test.ts: here they are off, so each test sees only the limits it is about.
process.env.YAPPED_BUDGET_VOICE_DAY = 'off';
process.env.YAPPED_BUDGET_VOICE_MONTH = 'off';
const { sessionPolicy, startLifespan, resetShows } = await import('../src/live/lifespan.js');
const lease = await import('../src/live/open.js');
const disk = await import('../src/live/disk.js');

const MIN = 60_000;
const HOUR = 60 * MIN;

/** A connection's lifespan on a stand-in clock: what it warned, and whether and how it ended. */
function connection(t: TestContext, query: string, options: { spent?: () => number } = {}) {
  const clock = { at: 1_800_000_000_000 };
  let pulse = 0;
  const warned: HealthState[] = [];
  const ended: string[] = [];
  const life = startLifespan(new URL(`ws://localhost/live?${query}`), `conn-${Math.random().toString(36).slice(2)}`, {
    pulse: () => pulse,
    spentUsd: options.spent ?? (() => 0),
    warn: (health) => warned.push(health),
    end: (message) => ended.push(message),
    now: () => clock.at,
    bare: true,
  });
  t.after(() => life.stop());
  return {
    life,
    warned,
    ended,
    /** Move the clock on, someone saying something every `talkEveryMs` along the way. */
    pass(ms: number, talkEveryMs = 0) {
      const step = talkEveryMs || ms;
      for (let gone = 0; gone < ms; gone += step) {
        clock.at += Math.min(step, ms - gone);
        if (talkEveryMs) pulse += 1;
        life.check();
      }
    },
    talk() {
      pulse += 1;
      life.check();
    },
  };
}

test('an ordinary session keeps today\'s 30 minute limit and nothing else', (t) => {
  resetShows();
  const policy = sessionPolicy(new URL('ws://localhost/live?persona=gremlin&deck=abc'));
  assert.deepEqual([policy.kind, policy.maxMs, policy.idleMs, policy.maxUsd], ['ordinary', 30 * MIN, null, null]);
  // A show id that is not one is an ordinary session.
  assert.equal(sessionPolicy(new URL('ws://localhost/live?show=../../etc')).kind, 'ordinary');

  const quiet = connection(t, 'persona=gremlin', { spent: () => 999 });
  quiet.pass(29 * MIN); // no one says a word, and it costs a fortune: neither ends it
  assert.deepEqual(quiet.ended, []);
  assert.deepEqual(quiet.warned, []);
  quiet.pass(MIN);
  assert.equal(quiet.ended.length, 1);
  assert.match(quiet.ended[0]!, /reached the 30 minute limit/);
  assert.equal(quiet.life.endedBy(), 'max');
});

test('the ordinary ceiling ends the session when its timer fires, even if the wall clock was set back meanwhile', (t) => {
  resetShows();
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const quiet = connection(t, 'persona=gremlin');
  // A time sync during the session set the wall clock back a few seconds: by Date.now() the 30 minutes
  // are not quite up when the timer fires, and nothing in an ordinary session looks again.
  quiet.pass(30 * MIN - 5000);
  t.mock.timers.tick(30 * MIN);
  assert.equal(quiet.ended.length, 1, 'the session outlived its ceiling and kept billing');
  assert.match(quiet.ended[0]!, /reached the 30 minute limit/);
  assert.equal(quiet.life.endedBy(), 'max');
});

test('the ordinary limit is still set by YAPPED_MAX_SESSION_MINUTES', (t) => {
  process.env.YAPPED_MAX_SESSION_MINUTES = '45';
  t.after(() => delete process.env.YAPPED_MAX_SESSION_MINUTES);
  assert.equal(sessionPolicy(new URL('ws://localhost/live')).maxMs, 45 * MIN);
});

test('a show runs for hours while people talk, is warned ten minutes before six hours, and ends at six', (t) => {
  resetShows();
  const show = connection(t, 'show=friday-night&persona=gremlin');
  assert.equal(show.life.policy.kind, 'show');
  show.pass(5 * HOUR + 49 * MIN, 30_000);
  assert.deepEqual(show.ended, [], 'a show that was being talked through ended early');
  assert.deepEqual(show.warned, []);
  show.pass(2 * MIN, 30_000);
  assert.equal(show.warned.length, 1);
  assert.match(show.warned[0]!.detail, /ends in about \d+ minutes: it has a 6 hour limit/);
  show.pass(9 * MIN, 30_000);
  assert.equal(show.ended.length, 1);
  assert.match(show.ended[0]!, /6 hour limit/);
  assert.equal(show.life.endedBy(), 'max');
});

test('a show nobody talks in is warned before its idle limit and then closed, and talking puts the clock back', (t) => {
  resetShows();
  const show = connection(t, 'show=quiet-room');
  show.pass(17 * MIN);
  assert.deepEqual(show.warned, []);
  show.pass(MIN + 1);
  assert.equal(show.warned.length, 1);
  assert.equal(show.warned[0]!.component, 'voice');
  assert.match(show.warned[0]!.detail, /closes in 2 if it stays quiet/);
  // Someone speaks: the idle clock starts again, and so does its warning.
  show.talk();
  show.pass(19 * MIN);
  assert.deepEqual(show.ended, []);
  assert.equal(show.warned.length, 2);
  show.pass(MIN);
  assert.equal(show.ended.length, 1);
  assert.match(show.ended[0]!, /Nothing was said for 20 minutes/);
  assert.equal(show.life.endedBy(), 'idle');
});

test('a show\'s cost ceiling counts every connection of the show, warns at 80% and ends at the ceiling', (t) => {
  resetShows();
  let spentFirst = 0;
  const first = connection(t, 'show=long-one', { spent: () => spentFirst });
  spentFirst = 25;
  first.pass(4 * HOUR, 30_000);
  assert.deepEqual(first.ended, []);
  first.life.stop(); // the creator restarts the voice mid-show
  let spentSecond = 0;
  const second = connection(t, 'show=long-one', { spent: () => spentSecond });
  spentSecond = 6; // 31 of 40 for the show: under the warning
  second.talk();
  assert.deepEqual(second.warned, []);
  spentSecond = 8; // 33: past 80%
  second.talk();
  assert.equal(second.warned.length, 1);
  assert.match(second.warned[0]!.detail, /cost about \$33\.00 this show, of a \$40\.00 limit/);
  spentSecond = 15;
  second.talk();
  assert.equal(second.life.endedBy(), 'cost');
  assert.match(second.ended[0]!, /\$40\.00 limit/);
});

test('a show\'s six hours count from its first connection, not afresh for each one', (t) => {
  resetShows();
  const first = connection(t, 'show=marathon');
  first.pass(5 * HOUR, 60_000);
  first.life.stop();
  // A reconnect a minute later, on its own clock that starts where the first one's left off.
  const clock = { at: 1_800_000_000_000 + 5 * HOUR + MIN };
  const ended: string[] = [];
  let pulse = 0;
  const second = startLifespan(new URL('ws://localhost/live?show=marathon'), 'conn-again', { pulse: () => pulse, spentUsd: () => 0, warn: () => undefined, end: (message) => ended.push(message), now: () => clock.at, bare: true });
  t.after(() => second.stop());
  clock.at += 58 * MIN;
  pulse += 1;
  second.check();
  assert.deepEqual(ended, []);
  clock.at += 2 * MIN;
  pulse += 1;
  second.check();
  assert.equal(second.endedBy(), 'max');
});

class Studio extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  received: unknown[] = [];
  send(data: unknown) {
    this.received.push(data);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
  told(): Record<string, unknown>[] {
    return this.received.filter((data): data is string => typeof data === 'string').map((data) => JSON.parse(data) as Record<string, unknown>);
  }
}

/** Open the live socket with stand-ins for everything outside the engine. */
async function openSocket(t: TestContext, query: Record<string, string>) {
  const { handleLiveSocket } = await import('../src/live/socket.js');
  type SessionParts = import('../src/live/socket.js').SessionParts;
  const studio = new Studio();
  t.after(() => studio.close());
  const parts: Partial<SessionParts> = {
    openCohost: () => ({ appendAudio: () => undefined, sendText: () => undefined, note: () => undefined, remember: () => undefined, interject: () => undefined, creatorTalkingFor: () => 0, interrupted: () => undefined, floorBusy: () => false, quietSince: () => 0, close: () => undefined }),
    createReader: () => ({ voice: 'test', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
    openEars: async () => null,
    think: async () => null,
    thinkWell: async () => null,
    judgeBid: async () => null,
  };
  const before = new Set(fs.existsSync(logs()) ? fs.readdirSync(logs()) : []);
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, new URL(`ws://localhost/live?${new URLSearchParams({ persona: 'gremlin', memory: 'off', name: 'Joel', model: 'gemini', ...query })}`), parts);
  const name = fs.readdirSync(logs()).find((file) => !before.has(file))!;
  return { studio, connectionId: name.replace(/\.jsonl$/, ''), log: () => fs.readFileSync(path.join(logs(), name), 'utf8') };
}
const logs = () => path.join(process.env.YAPPED_PROJECTS!, '_live-logs');
const until = async (what: string, probe: () => boolean, ms = 5000) => {
  for (const deadline = Date.now() + ms; !probe(); await new Promise((resolve) => setTimeout(resolve, 10))) if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
};

test('the live socket takes its lifespan from the URL, holds the studio while open, and tells the creator when the disk runs low', async (t) => {
  resetShows();
  lease.resetStudioLease();
  let free = 500e9;
  t.after(disk.useFreeSpace(async () => ({ free, total: 1000e9 })));

  const ordinary = await openSocket(t, {});
  await until('the lifespan entry', () => ordinary.log().includes('"type":"lifespan"'));
  assert.match(ordinary.log(), /"type":"lifespan","kind":"ordinary","maxMinutes":30,"idleMinutes":null,"maxUsd":null/);
  assert.ok(lease.studioHolders().some((holder) => holder.kind === 'live' && holder.sessionId === ordinary.connectionId));
  ordinary.studio.close();
  assert.ok(!lease.studioHolders().some((holder) => holder.sessionId === ordinary.connectionId), 'the closed connection still holds the studio');

  free = 60 * 115e6; // an hour of recording left
  const show = await openSocket(t, { show: 'friday-night' });
  await until('the lifespan entry', () => show.log().includes('"type":"lifespan"'));
  assert.match(show.log(), /"type":"lifespan","kind":"show","show":"friday-night","showStartedAt":"[^"]+","maxMinutes":360,"idleMinutes":20,"maxUsd":40/);
  await until('the disk warning', () => show.studio.told().some((event) => event.type === 'health'));
  const health = show.studio.told().find((event) => event.type === 'health')!.health as HealthState;
  assert.equal(health.component, 'disk');
  assert.equal(health.state, 'degraded');
  assert.match(health.detail, /about 60 minutes of recording/);
  show.studio.close();
  assert.deepEqual(lease.studioHolders(), []);
});

test("a show's cost limit says its calls of unknown cost with every figure, and warns that the limit cannot count them", (t) => {
  resetShows();
  const clock = { at: 1_800_000_000_000 };
  let pulse = 0;
  let spent = 0;
  let unknown = 0;
  const warned: HealthState[] = [];
  const ended: string[] = [];
  const parts = { pulse: () => pulse, spentUsd: () => spent, unknownCalls: () => unknown, warn: (h: HealthState) => warned.push(h), end: (m: string) => ended.push(m), now: () => clock.at, bare: true };
  const first = startLifespan(new URL('ws://localhost/live?show=unpriced'), 'conn-unpriced-1', parts);
  // An unpriced writer: nothing known is spent, but calls are made. Before, the show's limit said nothing at all.
  unknown = 2;
  pulse += 1;
  first.check();
  assert.equal(warned.length, 1, JSON.stringify(warned));
  assert.match(warned[0]!.detail, /2 calls of the live voice this show are of unknown cost/);
  assert.match(warned[0]!.detail, /only the \$0\.00 that is known/);
  first.stop(); // a restart mid-show: its unknown calls stay the show's
  unknown = 1;
  const second = startLifespan(new URL('ws://localhost/live?show=unpriced'), 'conn-unpriced-2', parts);
  t.after(() => second.stop());
  spent = 33;
  pulse += 1;
  second.check();
  assert.ok(warned.some((h) => /cost about \$33\.00 \+ 3 calls of unknown cost this show, of a \$40\.00 limit/.test(h.detail)), JSON.stringify(warned));
  spent = 41;
  pulse += 1;
  second.check();
  assert.match(ended[0]!, /\$41\.00 \+ 3 calls of unknown cost this show/);
});
