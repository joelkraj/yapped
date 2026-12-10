import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWatching, type MarkAsked } from '../src/live/watching.js';

/**
 * While a clip plays: the gate that gives the cohost silence, its failing open, the minute beat, and who
 * owns the open leave-out interval, case by case with a fake clock. Every case is run as the edit would
 * read its marks (editing/evidence.ts pairs them blindly: a second start while one is open is ignored, an
 * end closes whatever is open), and no case may leave the recording cut to its end or end an interval
 * the watch did not start.
 */

function rig(opts: { listen?: boolean } = {}) {
  let now = 1_000_000;
  const watch = createWatching({ now: () => now, ...opts });
  /** Every mark written, in order: its own, and the creator's. */
  const marks: { kind: 'exclude-start' | 'exclude-end'; by: 'own' | 'creator' }[] = [];
  const own = (asked: MarkAsked) => {
    if (asked === 'open') marks.push({ kind: 'exclude-start', by: 'own' });
    if (asked === 'close') marks.push({ kind: 'exclude-end', by: 'own' });
  };
  return {
    watch,
    marks,
    pass: (ms: number) => void (now += ms),
    play: () => own(watch.command({ on: true })),
    pause: () => own(watch.command({ on: false })),
    stopped: () => own(watch.onStopped()),
    creator: (kind: 'exclude-start' | 'exclude-end') => {
      const asked = watch.onCreatorMark(kind);
      marks.push({ kind, by: 'creator' });
      own(asked);
    },
    expire: () => {
      const said = watch.tick();
      if (said === 'expired') own(watch.onStopped());
      return said;
    },
  };
}

/** The intervals the edit would cut, read from the marks as editing/evidence.ts reads them. */
function intervals(marks: { kind: string }[]): { closed: number; open: boolean } {
  let open = false;
  let closed = 0;
  for (const mark of marks) {
    if (mark.kind === 'exclude-start' && !open) open = true;
    else if (mark.kind === 'exclude-end' && open) {
      open = false;
      closed += 1;
    }
  }
  return { closed, open };
}

/** No end of its own without a start of its own still open before it. */
function neverEndsWhatItDidNotStart(marks: { kind: string; by: string }[]) {
  let ownOpen = false;
  for (const mark of marks) {
    if (mark.by !== 'own') {
      if (mark.kind === 'exclude-end') ownOpen = false;
      continue;
    }
    if (mark.kind === 'exclude-start') ownOpen = true;
    else {
      assert.equal(ownOpen, true, `an end of its own with no start of its own open: ${JSON.stringify(marks)}`);
      ownOpen = false;
    }
  }
}

test('the gate: silence while a clip plays, the mic again when it stops; listening over a clip leaves the mic on', () => {
  const r = rig();
  assert.equal(r.watch.gated(), false);
  r.play();
  assert.equal(r.watch.gated(), true);
  assert.equal(r.watch.playing(), true);
  const quiet = r.watch.silence(960);
  assert.equal(quiet.length, 960);
  assert.ok(quiet.every((byte) => byte === 0));
  r.pause();
  assert.equal(r.watch.gated(), false);

  const listening = rig({ listen: true });
  listening.play();
  assert.equal(listening.watch.playing(), true, 'it still knows a clip plays');
  assert.equal(listening.watch.gated(), false, 'but hears them talk over it');
});

test('the gate fails open: 20 s with no word from the studio and the mic is heard again, said once', () => {
  const r = rig();
  r.play();
  r.pass(15_000);
  assert.equal(r.watch.command({ on: true }), null, 'a heartbeat opens nothing new');
  r.pass(19_000);
  assert.equal(r.expire(), null, 'the heartbeat kept it');
  r.pass(1_000);
  assert.equal(r.expire(), 'expired');
  assert.equal(r.watch.gated(), false);
  assert.equal(r.expire(), null, 'said once');
  assert.deepEqual(r.marks.map((m) => m.kind), ['exclude-start', 'exclude-end'], 'its own stretch is closed on expiry');
});

test('a beat once a minute while a clip plays, none otherwise', () => {
  const r = rig();
  assert.equal(r.watch.minuteBeat(), false);
  r.play();
  r.pass(59_000);
  assert.equal(r.watch.minuteBeat(), false);
  r.pass(1_000);
  assert.equal(r.watch.minuteBeat(), true);
  assert.equal(r.watch.minuteBeat(), false);
  r.pass(60_000);
  assert.equal(r.watch.minuteBeat(), true);
  r.pause();
  r.pass(120_000);
  assert.equal(r.watch.minuteBeat(), false);
});

test('ownership: play then pause opens and closes its own stretch, once each', () => {
  const r = rig();
  r.play();
  r.play();
  r.pause();
  r.pause();
  assert.deepEqual(r.marks, [
    { kind: 'exclude-start', by: 'own' },
    { kind: 'exclude-end', by: 'own' },
  ]);
  assert.deepEqual(intervals(r.marks), { closed: 1, open: false });
});

for (const [name, stop] of [
  ['an item change', 'item'],
  ['a segment change', 'segment'],
  ['the connection closing', 'close'],
] as const) {
  test(`ownership: play then ${name} closes its own stretch exactly once`, () => {
    const r = rig();
    r.play();
    r.stopped();
    // (Every exit path runs onStopped; a second one, say the connection closing after a segment change, adds nothing.)
    r.stopped();
    assert.deepEqual(r.marks, [
      { kind: 'exclude-start', by: 'own' },
      { kind: 'exclude-end', by: 'own' },
    ], stop);
    assert.deepEqual(intervals(r.marks), { closed: 1, open: false });
  });
}

test('ownership: play then expiry closes its own stretch', () => {
  const r = rig();
  r.play();
  r.pass(20_000);
  r.expire();
  r.stopped();
  assert.deepEqual(intervals(r.marks), { closed: 1, open: false });
  assert.equal(r.marks.length, 2);
});

test("ownership: with Joel's own Leave out open before the clip, playing and pausing emits nothing, and his end closes his", () => {
  const r = rig();
  r.creator('exclude-start');
  r.play();
  r.pause();
  assert.deepEqual(r.marks, [{ kind: 'exclude-start', by: 'creator' }], 'no mark of its own');
  r.play();
  r.stopped();
  assert.deepEqual(r.marks, [{ kind: 'exclude-start', by: 'creator' }], 'not on a connection close either');
  r.creator('exclude-end');
  assert.deepEqual(intervals(r.marks), { closed: 1, open: false });
  neverEndsWhatItDidNotStart(r.marks);
});

test("ownership: Joel's Leave out during the clip makes the stretch his; the pause ends nothing, his End does", () => {
  const r = rig();
  r.play();
  r.creator('exclude-start');
  r.pause();
  assert.deepEqual(r.marks.map((m) => `${m.by} ${m.kind}`), ['own exclude-start', 'creator exclude-start']);
  assert.deepEqual(intervals(r.marks), { closed: 0, open: true }, 'still left out: he has not ended it');
  r.creator('exclude-end');
  assert.deepEqual(intervals(r.marks), { closed: 1, open: false });
  neverEndsWhatItDidNotStart(r.marks);
  assert.deepEqual(r.watch.owner(), { ownOpen: false, creatorOpen: false });
});

test("ownership: Joel's End during the clip closes the stretch, and its own starts again while the clip still plays", () => {
  const r = rig();
  r.play();
  r.creator('exclude-end');
  assert.deepEqual(r.marks.map((m) => `${m.by} ${m.kind}`), ['own exclude-start', 'creator exclude-end', 'own exclude-start']);
  r.pause();
  assert.deepEqual(r.marks.map((m) => `${m.by} ${m.kind}`), ['own exclude-start', 'creator exclude-end', 'own exclude-start', 'own exclude-end']);
  assert.deepEqual(intervals(r.marks), { closed: 2, open: false });
  neverEndsWhatItDidNotStart(r.marks);
});

test("ownership: Joel's End with nothing playing opens nothing; his own pair before a clip leaves the clip to the watch", () => {
  const r = rig();
  r.creator('exclude-end');
  r.creator('exclude-start');
  r.creator('exclude-end');
  r.play();
  r.pause();
  assert.deepEqual(r.marks.map((m) => `${m.by} ${m.kind}`), ['creator exclude-end', 'creator exclude-start', 'creator exclude-end', 'own exclude-start', 'own exclude-end']);
  assert.deepEqual(intervals(r.marks), { closed: 2, open: false });
  neverEndsWhatItDidNotStart(r.marks);
});

test('a command that is not one changes nothing, and other marks are not leave-outs', () => {
  const r = rig();
  assert.equal(r.watch.command({ on: 'yes' } as unknown as { on: boolean }), null);
  assert.equal(r.watch.command(null as unknown as { on: boolean }), null);
  assert.equal(r.watch.playing(), false);
  r.play();
  assert.equal(r.watch.onCreatorMark('mark'), null);
  assert.equal(r.watch.onCreatorMark('bad-take'), null);
  assert.deepEqual(r.watch.owner(), { ownOpen: true, creatorOpen: false });
});
