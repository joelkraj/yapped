import assert from 'node:assert/strict';
import os from 'node:os';
import { test } from 'node:test';
import type { HealthState } from '@yapped/shared';
import { HARD_MINUTES, MB_PER_MINUTE, WARN_MINUTES, diskHealth, readDisk, useFreeSpace, watchDisk } from '../src/live/disk.js';

/** Free space worth so many minutes of recording at the measured rate. */
const minutes = (n: number) => n * MB_PER_MINUTE * 1e6;

test('free space is read from the real disk and turned into minutes of recording', async () => {
  const reading = await readDisk(os.tmpdir());
  assert.notEqual(reading.level, 'unknown', reading.detail);
  assert.ok(reading.freeBytes > 0 && reading.totalBytes >= reading.freeBytes);
  assert.ok(Math.abs(reading.minutesLeft - reading.freeBytes / (MB_PER_MINUTE * 1e6)) < 1e-6);
});

test('below about two hours of recording the creator is warned; below the hard limit the optional work stops', async (t) => {
  let free = minutes(600);
  t.after(useFreeSpace(async () => ({ free, total: 2000e9 })));
  assert.equal((await readDisk('x')).level, 'ok');

  free = minutes(WARN_MINUTES - 40);
  const low = await readDisk('x');
  assert.equal(low.level, 'low');
  assert.match(low.detail, /about 80 minutes of recording at 115 MB a minute/);
  assert.equal(diskHealth(low).state, 'degraded');
  assert.equal(diskHealth(low).component, 'disk');

  free = minutes(HARD_MINUTES - 3);
  const critical = await readDisk('x');
  assert.equal(critical.level, 'critical');
  assert.match(critical.detail, /about 12 minutes of recording\. Renders and transcription are paused/);
  assert.equal(diskHealth(critical).state, 'down');
});

test('a disk whose space cannot be read is unknown, never fine', async (t) => {
  t.after(
    useFreeSpace(async () => {
      throw new Error('EIO');
    }),
  );
  const reading = await readDisk('x');
  assert.equal(reading.level, 'unknown');
  assert.equal(diskHealth(reading).state, 'unknown');
});

test('a long show is told when its disk runs low, reminded while it stays low, and not told again and again', async (t) => {
  let free = minutes(300);
  t.after(useFreeSpace(async () => ({ free, total: 2000e9 })));
  const clock = { at: 0 };
  const told: HealthState[] = [];
  const watch = watchDisk('x', (health) => told.push(health), { everyMs: 3_600_000, remindMs: 10 * 60_000, now: () => clock.at });
  t.after(() => watch.stop());
  await watch.check();
  assert.equal(told.length, 0, 'a disk with room was reported');

  free = minutes(110);
  clock.at += 30_000;
  await watch.check();
  assert.deepEqual(
    told.map((health) => health.state),
    ['degraded'],
  );
  // Five minutes on, still low: nothing new to say.
  clock.at += 5 * 60_000;
  await watch.check();
  assert.equal(told.length, 1);
  // Ten minutes after the warning: said again, so a show hours long does not forget it.
  clock.at += 5 * 60_000;
  await watch.check();
  assert.equal(told.length, 2);

  free = minutes(10);
  clock.at += 30_000;
  await watch.check();
  assert.equal(told.at(-1)!.state, 'down');

  // Space freed: said once that it is fine again.
  free = minutes(400);
  clock.at += 30_000;
  await watch.check();
  assert.equal(told.at(-1)!.state, 'ok');
  const count = told.length;
  clock.at += 60 * 60_000;
  await watch.check();
  assert.equal(told.length, count);
});
