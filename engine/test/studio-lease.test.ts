import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';

/**
 * The studio's resource lease (live/open.ts): heavy work (cutting, rendering, transcribing) waits for a
 * live session or a capture, however long it runs, and a lease left behind by an engine that died is
 * reclaimed only once nothing is found still recording. The clock, the process check and the free
 * space are stand-ins; the lease lives in a temporary projects folder.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-lease-'));
const lease = await import('../src/live/open.js');
const disk = await import('../src/live/disk.js');

const HOUR = 3_600_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A fresh projects folder and lease, a clock that only moves when told, and plenty of disk. */
function setup(t: TestContext, options: { alive?: (pid: number) => boolean } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-lease-'));
  const dir = path.join(root, '_leases');
  const clock = { at: Date.now() };
  lease.resetStudioLease();
  lease.configureStudioLease({ dir, now: () => clock.at, pidAlive: options.alive ?? (() => false), pollMs: 10, quiet: true, ttlMs: 30_000 });
  const putBack = disk.useFreeSpace(async () => ({ free: 500e9, total: 1000e9 }));
  t.after(() => {
    lease.resetStudioLease();
    putBack();
  });
  const read = () => JSON.parse(fs.readFileSync(path.join(dir, 'studio.json'), 'utf8')) as import('../src/live/open.js').StudioLease;
  const decisions = () =>
    fs.existsSync(path.join(dir, 'decisions.jsonl'))
      ? fs
          .readFileSync(path.join(dir, 'decisions.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { decision: string; what: string })
      : [];
  return { root, dir, clock, read, decisions };
}

/** A lease written by another engine process, as it stood when that process stopped renewing it. */
async function leftBehind(dir: string, renewedAt: number, owner: { pid: number; sessionId: string; kind: 'live' | 'capture' }) {
  await fsp.mkdir(dir, { recursive: true });
  const lease = { v: 1, owner, holders: [{ sessionId: owner.sessionId, kind: owner.kind, since: new Date(renewedAt - 600_000).toISOString() }], startedAt: new Date(renewedAt - 600_000).toISOString(), renewedAt: new Date(renewedAt).toISOString(), ttlMs: 30_000, releasedAt: null };
  await fsp.writeFile(path.join(dir, 'studio.json'), JSON.stringify(lease));
}

test('holding the studio writes the lease with its owner, renews it, and marks it released when let go', async (t) => {
  const { clock, read } = setup(t);
  const letGo = lease.holdStudio('2026-12-04T18-00-00-000Z', 'live');
  await lease.leaseWritten();
  const held = read();
  assert.deepEqual(held.owner, { pid: process.pid, sessionId: '2026-12-04T18-00-00-000Z', kind: 'live' });
  assert.equal(held.ttlMs, 30_000);
  assert.equal(held.releasedAt, null);
  assert.equal(held.startedAt, new Date(clock.at).toISOString());
  assert.equal(lease.liveSessions.open, 1);

  clock.at += 20_000;
  await lease.renewStudioLease();
  assert.equal(read().renewedAt, new Date(clock.at).toISOString());
  assert.equal(read().startedAt, held.startedAt);

  clock.at += 1000;
  letGo();
  letGo(); // a second call does nothing
  await lease.leaseWritten();
  const released = read();
  assert.equal(released.releasedAt, new Date(clock.at).toISOString());
  assert.equal(released.releasedBy, 'holder');
  assert.equal(lease.liveSessions.open, 0);
});

test('a render waits for a recording however long it runs: no timer lets it start (the old escape was an hour)', async (t) => {
  const { clock } = setup(t);
  const letGo = lease.holdStudio('show-connection', 'live');
  let started = false;
  let toldToWait = 0;
  const render = lease.studioFree(45_000, () => (toldToWait += 1)).then(() => (started = true));
  for (const hours of [0.5, 1, 1.01, 3, 6.5]) {
    clock.at += hours * HOUR - (clock.at % 1); // jump far ahead
    await sleep(30);
    assert.equal(started, false, `the render started ${hours} h into the recording`);
  }
  assert.equal(toldToWait, 1);
  assert.match((await lease.studioVerdict(45_000)).why, /in use here \(live show-connection\)/);

  // Let go: it still waits out the quiet that follows (a creator often starts the next game within the minute) ...
  letGo();
  clock.at += 10_000;
  await sleep(30);
  assert.equal(started, false);
  // ... and then starts.
  clock.at += 40_000;
  await render;
  assert.equal(started, true);
});

test('a capture holds the studio while a track is written, and lets go when its file is closed', async (t) => {
  setup(t);
  const project = await import('../src/project.js');
  const session = await project.createSession();
  const mic = project.openTrack(session, { trackId: 'creator-mic', format: 'pcm', sampleRate: 48000 });
  assert.deepEqual(
    lease.studioHolders().map((holder) => [holder.kind, holder.sessionId]),
    [['capture', session.id]],
  );
  assert.equal((await lease.studioVerdict()).free, false);
  mic.append(Buffer.alloc(9600));
  mic.close();
  for (let i = 0; i < 200 && lease.studioHolders().length; i++) await sleep(10);
  assert.deepEqual(lease.studioHolders(), []);
  assert.equal((await lease.studioVerdict()).free, true);
});

test('another engine\'s lease that is still being renewed keeps heavy work waiting', async (t) => {
  const { dir, clock } = setup(t);
  await leftBehind(dir, clock.at - 5000, { pid: 999_001, sessionId: 'other-engine-live', kind: 'live' });
  const verdict = await lease.studioVerdict();
  assert.equal(verdict.free, false);
  assert.match(verdict.why, /in use by live other-engine-live \(pid 999001\)/);
});

test('a stale lease whose process is still running is given a few ttls, and the wait is written down once', async (t) => {
  const { dir, clock, decisions } = setup(t, { alive: (pid) => pid === 999_002 });
  await leftBehind(dir, clock.at - 40_000, { pid: 999_002, sessionId: 'late-engine', kind: 'live' });
  // Polled every few seconds, as studioFree does: the age in the message changes each time, the decision does not.
  for (let i = 0; i < 8; i++) {
    const verdict = await lease.studioVerdict();
    assert.equal(verdict.free, false);
    assert.match(verdict.why, /still running/);
    clock.at += 5000;
  }
  await lease.decisionsWritten();
  assert.deepEqual(
    decisions().map((one) => one.decision),
    ['wait'],
  );
});

test('a process id in use is not proof the lease is held: past three ttls the files decide (Windows reuses ids)', async (t) => {
  // The engine crashed mid-show; on restart its old process id belongs to some unrelated process.
  const { root, dir, clock, read, decisions } = setup(t, { alive: (pid) => pid === 999_005 });
  const sessionId = 'crashed-show-connection';
  const log = path.join(root, '_live-logs', `${sessionId}.jsonl`);
  await fsp.mkdir(path.dirname(log), { recursive: true });
  await fsp.writeFile(log, '{"t":0}\n');
  const real = Date.now();
  clock.at = real;
  await leftBehind(dir, real - 10 * 60_000, { pid: 999_005, sessionId, kind: 'live' });

  // Its live log was written a moment ago: something is still recording under it, so it waits.
  let verdict = await lease.studioVerdict();
  assert.equal(verdict.free, false);
  assert.match(verdict.why, /live log of crashed-show-connection is still being written/);
  assert.equal(read().releasedAt, null);

  // Nothing written for a minute: reclaimed, though the id is still in use.
  clock.at = real + 60_000;
  verdict = await lease.studioVerdict();
  assert.equal(verdict.free, true, verdict.why);
  assert.equal(read().releasedBy, 'recovery');
  assert.match(read().why ?? '', /process id 999005 is in use/);
  await lease.decisionsWritten();
  assert.deepEqual(
    decisions().map((one) => one.decision),
    ['wait', 'reclaim'],
  );
});

test('a cut queued behind a stale lease with a reused process id does start', async (t) => {
  const { dir, clock } = setup(t, { alive: () => true });
  await leftBehind(dir, clock.at - 60_000, { pid: 999_006, sessionId: 'gone-engine', kind: 'capture' });
  let started = false;
  const cut = lease.studioFree(0).then(() => (started = true));
  await sleep(40);
  assert.equal(started, false, 'started while the lease was only two ttls old');
  clock.at += 60_000;
  await cut;
  assert.equal(started, true);
});

test('the creator can let go of a stuck lease once shown what is still being written', async (t) => {
  const { root, dir, clock, read } = setup(t, { alive: () => true });
  const sessionId = '2026-12-04-19-00-00-def456';
  const tracks = path.join(root, sessionId, 'tracks');
  await fsp.mkdir(tracks, { recursive: true });
  await fsp.writeFile(path.join(tracks, 'creator-mic.wav'), Buffer.alloc(100));
  const real = Date.now();
  clock.at = real;

  // Still renewed: an engine holds it, and the creator is told to end the session there.
  await leftBehind(dir, real - 5000, { pid: 999_007, sessionId, kind: 'capture' });
  let result = await lease.releaseStudioByCreator();
  assert.equal(result.released, false);
  assert.match(result.said, /an engine is holding it/);

  // Stale, but its mic was written a moment ago: refused, and told why.
  await leftBehind(dir, real - 120_000, { pid: 999_007, sessionId, kind: 'capture' });
  result = await lease.releaseStudioByCreator();
  assert.equal(result.released, false);
  assert.deepEqual(result.stillActive, [`${sessionId}'s creator-mic.wav is still being written`]);
  assert.equal(read().releasedAt, null);

  // Forced: let go, and it says what was still active when it was.
  result = await lease.releaseStudioByCreator({ force: true });
  assert.equal(result.released, true);
  assert.equal(read().releasedBy, 'creator');
  assert.match(read().why ?? '', /forced.*creator-mic.wav is still being written/);
  assert.equal((await lease.studioVerdict()).free, true);

  // Nothing held here or on disk: nothing to do.
  assert.match((await lease.releaseStudioByCreator()).said, /not held/);
  // Held by this process: the creator ends it instead.
  const letGo = lease.holdStudio('here-live', 'live');
  assert.match((await lease.releaseStudioByCreator({ force: true })).said, /held by this engine \(live here-live\)/);
  // (Let go and written before the next test points the lease at its own folder.)
  letGo();
  await lease.leaseWritten();
});

test('a stale lease of a dead process is reclaimed only once its capture files have stopped growing', async (t) => {
  const { root, dir, clock, read, decisions } = setup(t);
  // The engine died while the studio was capturing into this session: its mic was written a moment ago.
  const sessionId = '2026-12-04-18-00-00-abc123';
  const tracks = path.join(root, sessionId, 'tracks');
  await fsp.mkdir(tracks, { recursive: true });
  const mic = path.join(tracks, 'creator-mic.wav');
  await fsp.writeFile(mic, Buffer.alloc(1000));
  const real = Date.now();
  clock.at = real;
  await fs.promises.utimes(mic, new Date(real - 2000), new Date(real - 2000));
  await leftBehind(dir, real - 120_000, { pid: 999_003, sessionId, kind: 'capture' });

  let verdict = await lease.studioVerdict();
  assert.equal(verdict.free, false);
  assert.match(verdict.why, /creator-mic.wav is still being written/);
  assert.equal(read().releasedAt, null, 'the lease was reclaimed while its files were still growing');

  // A minute later nothing has been written: the files stopped with the process.
  clock.at = real + 60_000;
  verdict = await lease.studioVerdict();
  assert.equal(verdict.free, true, verdict.why);
  const reclaimed = read();
  assert.equal(reclaimed.releasedBy, 'recovery');
  assert.match(reclaimed.why ?? '', /pid 999003\) is not running and nothing is still recording/);
  await lease.decisionsWritten();
  assert.deepEqual(
    decisions().map((one) => one.decision),
    ['wait', 'reclaim'],
  );
});

test('a check of the actual state (OBS still recording, say) keeps a dead process\'s lease from being reclaimed', async (t) => {
  const { dir, clock, read } = setup(t);
  await leftBehind(dir, clock.at - 120_000, { pid: 999_004, sessionId: 'gone-live', kind: 'live' });
  let recording = true;
  const unwatch = lease.watchStudioState('obs', () => (recording ? 'OBS is still recording' : null));
  t.after(unwatch);
  assert.deepEqual(await lease.studioVerdict(), { free: false, why: 'OBS is still recording' });
  recording = false;
  assert.equal((await lease.studioVerdict()).free, true);
  assert.equal(read().releasedBy, 'recovery');
});

test('while the disk is below its hard limit heavy work waits, and nothing is deleted to make room', async (t) => {
  const { root } = setup(t);
  const original = path.join(root, 'some-session', 'tracks', 'creator-cam.mp4');
  await fsp.mkdir(path.dirname(original), { recursive: true });
  await fsp.writeFile(original, 'camera');
  let free = 10 * 115e6; // ten minutes of recording
  const putBack = disk.useFreeSpace(async () => ({ free, total: 1000e9 }));
  t.after(putBack);
  const verdict = await lease.studioVerdict();
  assert.equal(verdict.free, false);
  assert.match(verdict.why, /Renders and transcription are paused/);
  assert.match(verdict.why, /nothing has been deleted/);
  assert.ok(fs.existsSync(original));
  free = 200e9;
  assert.equal((await lease.studioVerdict()).free, true);
});

test('decisions made one straight after another are written down in the order they were made', async (t) => {
  const { dir, clock, decisions } = setup(t);
  await leftBehind(dir, clock.at - 120_000, { pid: 999_009, sessionId: 'many-checks', kind: 'live' });
  // A check that says something new each time it is asked, so each look is a decision of its own.
  let asked = 0;
  const stop = lease.watchStudioState('order', () => `check ${asked++} says busy`);
  t.after(stop);
  // Thirty looks at once: their decisions are made a moment apart, and appended while earlier ones are still on their way.
  const verdicts = await Promise.all(Array.from({ length: 30 }, () => lease.studioVerdict()));
  assert.ok(verdicts.every((verdict) => !verdict.free));
  const said = verdicts.map((verdict) => verdict.why);
  await lease.decisionsWritten();
  const written = decisions().map((one) => (one as unknown as { busy: string }).busy);
  assert.equal(written.length, 30);
  // In the order they were decided, which is the order the check was asked in.
  assert.deepEqual(written, Array.from({ length: 30 }, (_, i) => `check ${i} says busy`));
  assert.deepEqual([...said].sort(), [...written].sort());
});
