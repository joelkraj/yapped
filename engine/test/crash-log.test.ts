import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * What is left behind when the engine stops on an error: one line in the crash log
 * (projects/_logs/crash.log), written without ever throwing itself; what is said when it cannot start
 * because its port is taken, and the exit code that tells its supervisor not to try again; and the
 * supervisor (scripts/run-engine.ts), which starts a crashed engine again a limited number of times and
 * writes each one down. Every log here is in a temporary folder, the engine that is really started is
 * given a port that is already taken (found free by the system, never 4747), and nothing is sent anywhere.
 */

const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-crash-'));
process.env.YAPPED_PROJECTS = projects;
const { EXIT, appendCrash, crashEntry, crashLogFile, noteCrash, startFailure } = await import('../src/crash-log.js');
const { RESTARTS, runOnce, supervise } = await import('../scripts/run-engine.js');
type Ended = import('../scripts/run-engine.js').Ended;
type CrashEntry = import('../src/crash-log.js').CrashEntry;

const here = path.dirname(fileURLToPath(import.meta.url));
const linesOf = (file: string) =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CrashEntry);
let made = 0;
/** A crash log of its own, in a folder that does not exist yet. */
const freshLog = () => path.join(projects, `case-${++made}`, '_logs', 'crash.log');

test('a thrown error is added to the crash log as one JSON line with when, what kind and what it said', () => {
  const file = freshLog();
  let said = '';
  try {
    throw new Error('the camera file went away');
  } catch (err) {
    said = noteCrash('uncaughtException', err, file);
  }
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.split('\n').length, 2, 'a crash is one line, ended with a line break');
  const [entry] = linesOf(file);
  assert.deepEqual(Object.keys(entry!), ['at', 'kind', 'message', 'stack']);
  assert.equal(entry!.kind, 'uncaughtException');
  assert.equal(entry!.message, 'the camera file went away');
  assert.ok(Math.abs(Date.parse(entry!.at) - Date.now()) < 60_000, entry!.at);
  assert.match(entry!.stack!, /crash-log\.test/);
  // What the terminal is told: what happened, and where it is written.
  assert.equal(said, `The engine stopped on an error it could not carry on from: the camera file went away. It is written down in ${file}.`);
});

test('the crash log is only ever added to, and is kept in the projects folder under _logs', () => {
  assert.equal(crashLogFile('/somewhere/projects'), path.join('/somewhere/projects', '_logs', 'crash.log'));
  assert.equal(crashLogFile(), path.join(projects, '_logs', 'crash.log'));
  const file = freshLog();
  assert.equal(appendCrash({ at: '2026-12-09T20:00:00.000Z', kind: 'uncaughtException', message: 'first' }, file), true);
  assert.equal(appendCrash({ at: '2026-12-09T20:00:05.000Z', kind: 'restart', message: 'second' }, file), true);
  assert.deepEqual(linesOf(file), [
    { at: '2026-12-09T20:00:00.000Z', kind: 'uncaughtException', message: 'first' },
    { at: '2026-12-09T20:00:05.000Z', kind: 'restart', message: 'second' },
  ]);
});

test('writing the crash down never throws, whatever was thrown and wherever the log cannot go', () => {
  // A file where the log's folder should be: the line cannot be written, and that is all that happens.
  const blocked = path.join(projects, 'a-file');
  fs.writeFileSync(blocked, 'in the way');
  const file = path.join(blocked, '_logs', 'crash.log');
  assert.equal(appendCrash({ at: new Date().toISOString(), kind: 'uncaughtException', message: 'lost' }, file), false);
  assert.match(noteCrash('uncaughtException', new Error('lost'), file), /lost\. It could not be written down in /);
  assert.equal(fs.readFileSync(blocked, 'utf8'), 'in the way');

  // Things that are not errors get thrown too.
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  for (const [thrown, message] of [
    ['just words', 'just words'],
    [{ code: 'E_ODD' }, '{"code":"E_ODD"}'],
    [undefined, 'undefined'],
    [null, 'null'],
    [loop, '[object Object]'],
    [new TypeError(''), 'TypeError'],
  ] as const) {
    const entry = crashEntry('uncaughtException', thrown, new Date('2026-12-09T20:00:00.000Z'));
    assert.equal(entry.message, message);
    assert.equal(entry.at, '2026-12-09T20:00:00.000Z');
  }
});

test('a port that is taken is said plainly and is not a crash; anything else at start is', () => {
  const taken = Object.assign(new Error('listen EADDRINUSE: address already in use 127.0.0.1:4799'), { code: 'EADDRINUSE' });
  assert.deepEqual(startFailure(taken, 4799), {
    said: 'The engine is already running on port 4799, or another program has that port. Close the other window, or set YAPPED_PORT in .env.',
    exit: 3,
    crash: false,
  });
  // A port that is not a port is Joel's to change as well.
  assert.deepEqual(startFailure(new RangeError('bad port'), Number.NaN), { said: 'YAPPED_PORT is not a port number. Set it to a number such as 4747 in .env, or take the line out.', exit: 3, crash: false });
  assert.equal(startFailure(Object.assign(new Error('listen EACCES'), { code: 'EACCES' }), 80).exit, 3);
  // Anything else is a crash: exit 1, which the supervisor answers by starting it again.
  assert.deepEqual(startFailure(new Error('a module would not load'), 4799), { said: 'The engine could not start: a module would not load.', exit: 1, crash: true });
  assert.deepEqual(EXIT, { crashed: 1, cannotStart: 3 });
});

/** A supervisor run on a made-up engine: each run ends as the next of `endings` says, and time moves only when told. */
function stand(endings: (Ended & { afterMs?: number })[]) {
  let now = Date.parse('2026-12-09T20:00:00.000Z');
  let runs = 0;
  const notes: CrashEntry[] = [];
  const said: string[] = [];
  const waits: number[] = [];
  const done = supervise({
    run: async () => {
      const ending = endings[runs++];
      if (!ending) throw new Error('the engine was started more often than the test allows');
      now += ending.afterMs ?? 1000;
      return { code: ending.code, signal: ending.signal };
    },
    now: () => now,
    wait: async (ms) => {
      waits.push(ms);
      now += ms;
    },
    note: (entry) => notes.push(entry),
    say: (line) => said.push(line),
  });
  return { done, notes, said, waits, runs: () => runs };
}
const crash: Ended = { code: 1, signal: null };

test('the supervisor starts a crashed engine again after two seconds and writes it in the crash log', async () => {
  const s = stand([crash, { code: 0, signal: null }]);
  assert.equal(await s.done, 0);
  assert.equal(s.runs(), 2);
  assert.deepEqual(s.waits, [2000]);
  assert.deepEqual(
    s.notes.map((n) => [n.kind, n.message]),
    [['restart', 'The engine crashed (exit code 1) and was started again: restart 1 of at most 5 in ten minutes.']],
  );
  assert.match(s.said[0]!, /^The engine crashed\. Starting it again in 2 seconds/);
});

test('it never starts the engine again after a normal close, a start that cannot work, or a stop from outside', async () => {
  const closed = stand([{ code: 0, signal: null }]);
  assert.equal(await closed.done, 0);
  const cannot = stand([{ code: 3, signal: null }]);
  assert.equal(await cannot.done, 3);
  assert.match(cannot.said[0]!, /could not start as it is set up .* was not started again/);
  const killed = stand([{ code: null, signal: 'SIGTERM' }]);
  assert.equal(await killed.done, 1);
  const odd = stand([{ code: 137, signal: null }]);
  assert.equal(await odd.done, 137);
  for (const s of [closed, cannot, killed, odd]) {
    assert.equal(s.runs(), 1);
    assert.deepEqual(s.notes, []);
    assert.deepEqual(s.waits, []);
  }
});

test('five restarts in ten minutes is the most: the sixth crash stops it, and says so in the log', async () => {
  assert.deepEqual(RESTARTS, { max: 5, withinMs: 600_000, waitMs: 2000 });
  const s = stand([crash, crash, crash, crash, crash, crash]);
  assert.equal(await s.done, 1);
  assert.equal(s.runs(), 6);
  assert.deepEqual(
    s.notes.map((n) => n.kind),
    ['restart', 'restart', 'restart', 'restart', 'restart', 'gave-up'],
  );
  assert.equal(s.notes.at(-1)!.message, 'The engine crashed 6 times in ten minutes, so it was not started again.');
  assert.match(s.said.at(-1)!, /read the last lines of the crash log, then start it by hand/);

  // Crashes spread out (one every three minutes) never add up to five in any ten minutes: each is restarted.
  const spread = stand([...Array.from({ length: 12 }, () => ({ ...crash, afterMs: 180_000 })), { code: 0, signal: null }]);
  assert.equal(await spread.done, 0);
  assert.equal(spread.runs(), 13);
  assert.equal(spread.notes.filter((n) => n.kind === 'restart').length, 12);
  assert.ok(spread.notes.every((n) => n.kind === 'restart'));
});

test('with real processes: one that ends with 1 is started again, and one that ends with 0 or 3 is not', async () => {
  // Small programs stand in for the engine: each only ends with the code it is told to.
  const endsWith = (code: number) => ['-e', `process.exit(${code})`];
  const real = async (codes: number[]) => {
    let runs = 0;
    const notes: CrashEntry[] = [];
    const ended = await supervise({ run: () => runOnce(endsWith(codes[runs++] ?? 0)), now: () => Date.now(), wait: async () => undefined, note: (entry) => notes.push(entry), say: () => undefined });
    return { ended, runs, restarts: notes.filter((n) => n.kind === 'restart').length };
  };
  assert.deepEqual(await runOnce(endsWith(1)), { code: 1, signal: null });
  assert.deepEqual(await real([1, 1, 0]), { ended: 0, runs: 3, restarts: 2 });
  assert.deepEqual(await real([1, 3, 1]), { ended: 3, runs: 2, restarts: 1 });
  assert.deepEqual(await real([0, 1]), { ended: 0, runs: 1, restarts: 0 });
});

test('the real engine, given a port something else has, says so, ends with 3 and writes no crash', async () => {
  // Something else on a port the system picked: the engine is pointed at that one, never at Joel's.
  const other = net.createServer();
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  const port = (other.address() as AddressInfo).port;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-crash-start-'));
  try {
    const { code, out, err } = await new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', path.join(here, '..', 'src', 'main.ts')], {
        cwd: path.join(here, '..'),
        env: { ...process.env, YAPPED_PORT: String(port), YAPPED_PROJECTS: folder, YAPPED_PROGRAM_PORT: 'off' },
      });
      let said = '';
      let failed = '';
      child.stdout.on('data', (data) => (said += data));
      child.stderr.on('data', (data) => (failed += data));
      child.once('error', reject);
      child.once('close', (exit) => resolve({ code: exit, out: said, err: failed }));
    });
    assert.equal(code, 3, `${out}\n${err}`);
    assert.ok(err.includes(`[engine] The engine is already running on port ${port}, or another program has that port. Close the other window, or set YAPPED_PORT in .env.`), err);
    // Before anything else it says which copy this is: the folder, the projects folder, and whether a .env is there.
    const lines = out.split(/\r?\n/);
    assert.match(lines[0]!, /^\[engine\] Running from: /);
    assert.equal(lines[1], `[engine] Projects folder: ${folder}`);
    assert.match(lines[2]!, /^\[engine\] \.env: (found here|not found here)/);
    assert.ok(!out.includes('listening on'), out);
    assert.ok(!fs.existsSync(crashLogFile(folder)), 'a taken port was written down as a crash');
  } finally {
    await new Promise<void>((resolve) => other.close(() => resolve()));
  }
});
