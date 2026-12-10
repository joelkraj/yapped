import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Segment, ShowState } from '@yapped/shared';
import { productionParams } from '../../studio/src/production/bus.js';
import { createSegmentFlow, SOLO_RETRY_MS, type FlowTimer, type SegmentHost } from '../../studio/src/production/segment-flow.js';
import { broadcastAllowed, budgetLine, chipTone, movedOrder, newShowRequest, blankSegment, type PreflightView, type ShowView } from '../../studio/src/production/show-view.js';

/**
 * The studio's side of a show (studio/src/production/segment-flow.ts and show-view.ts): one live
 * connection per segment while the recording runs on, and the panel's sums. The host here stands in for
 * Live.tsx, closing its connection the way live-session.ts does (its onClose asks the flow first).
 */

const SEGMENTS: Segment[] = [
  { id: 'draft', kind: 'challenge', title: 'Draft', deckId: 'mystery-b94d', briefId: 'brief-1', participation: 'active', scene: 'challenge' },
  { id: 'talk', kind: 'conversation', title: 'Talk', participation: 'occasional', scene: 'conversation' },
  { id: 'outro', kind: 'break', title: 'Bye', participation: 'offstage', scene: 'ending' },
];
const state = (segmentId: string | null, segmentIndex: number, revision = 1): ShowState => ({ showId: 'show-1', segmentId, segmentIndex, startedAt: 0, revision, participation: 'active', scene: 'challenge', directionMuted: false, cohostMuted: false });

/** A timer driven by hand: `run(ms)` moves fake time on and fires what is due. */
function fakeTimer() {
  let at = 0;
  let next = 1;
  const due = new Map<number, { at: number; run: () => void }>();
  const timer: FlowTimer = {
    set(run, ms) {
      const id = next++;
      due.set(id, { at: at + ms, run });
      return id;
    },
    clear(handle) {
      due.delete(handle as number);
    },
  };
  const run = (ms: number) => {
    at += ms;
    for (const [id, t] of [...due].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at > at) continue;
      due.delete(id);
      t.run();
    }
  };
  return { timer, run, pending: () => due.size };
}

function studio(now = () => 0, timer = fakeTimer()) {
  const flow = createSegmentFlow(now, timer.timer);
  const log: string[] = [];
  const opened: { deck: string; params: Record<string, string> }[] = [];
  let live = false;
  let recording = true;
  let failOpen = false;
  let ended = 0;
  const solos: { on: boolean; why: string }[] = [];
  const host: SegmentHost = {
    async open(deck) {
      if (failOpen) throw new Error('the engine is away');
      opened.push({ deck, params: productionParams() });
      live = true;
      log.push(`open ${productionParams().segment ?? '-'}`);
      flow.opened();
    },
    async close() {
      live = false;
      log.push('close');
      // Live.tsx's onClose: the flow says whether the recording carries on.
      if (!flow.closed()) recording = false;
    },
    async end() {
      recording = false;
      ended++;
      log.push('end');
    },
    liveOpen: () => live,
    capturing: () => recording,
    problem: (text) => log.push(`problem: ${text}`),
    solo(on, why) {
      solos.push({ on, why });
      log.push(on ? 'solo' : 'voice back');
    },
  };
  flow.bind(host);
  /** What closed() answered for each drop: true means the recording carries on. */
  const carriedOn: boolean[] = [];
  /** The connection drops by itself. */
  const drop = () => {
    live = false;
    const on = flow.closed();
    carriedOn.push(on);
    if (!on) recording = false;
  };
  return {
    flow,
    host,
    log,
    opened,
    drop,
    carriedOn,
    solos,
    timer,
    ended: () => ended,
    recording: () => recording,
    /** Recording off for this session (no capture), as Live.tsx with 'Record' unticked or no camera. */
    noCapture: () => (recording = false),
    failOpen: (on: boolean) => (failOpen = on),
    settle: () => new Promise((resolve) => setTimeout(resolve, 0)),
  };
}

test('with no show armed nothing changes: a dropped session ends the recording as before, and the chosen deck is used', async () => {
  const s = studio();
  assert.equal(s.flow.deck(), null);
  await s.host.open('my-deck');
  await s.flow.onState(state('talk', 1));
  assert.deepEqual(s.log, ['open -']);
  s.drop();
  assert.equal(s.recording(), false);
});

test('an armed show changes segment by closing one live connection and opening the next, the recording running on throughout', async () => {
  const s = studio();
  s.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: { draft: 'produced-challenge' } }, state('draft', 0));
  assert.equal(s.flow.deck(), 'mystery-b94d', 'Start opens the challenge with its deck');
  assert.deepEqual(productionParams(), { show: 'show-1', segment: 'draft', brief: 'brief-1', preset: 'produced-challenge' });
  await s.host.open(s.flow.deck()!);

  // The engine moved on (at a boundary) and said so on the open connection.
  await s.flow.onState(state('talk', 1, 2));
  assert.deepEqual(s.log, ['open draft', 'close', 'open talk']);
  assert.equal(s.recording(), true, 'the capture was never ended');
  assert.deepEqual(s.opened.at(-1), { deck: '', params: { show: 'show-1', segment: 'talk' } }, 'no deck, brief or preset for a conversation');
  // The new connection is told the same state as it joins: nothing happens twice.
  await s.flow.onState(state('talk', 1, 2));
  assert.equal(s.log.length, 3);

  // The show ends: the last connection is finished and the recording is ended, as End would.
  await s.flow.onState(state(null, 3, 5));
  assert.deepEqual(s.log.slice(3), ['close', 'end']);
});

test('a connection that keeps dropping makes the show solo: the recording carries on, and the voice is tried again every minute', async () => {
  let now = 0;
  const s = studio(() => now);
  s.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: {} }, state('talk', 1));
  await s.host.open('');
  for (let i = 0; i < 4; i++) {
    now += 10_000;
    s.drop();
    await s.settle();
    assert.equal(s.recording(), true, `drop ${i + 1}: the recording runs on`);
  }
  assert.deepEqual(s.carriedOn, [true, true, true, true], 'closed() said carry on every time');
  assert.deepEqual(s.log, ['open talk', 'open talk', 'open talk', 'open talk', 'solo'], 'reopened three times, then solo');
  assert.equal(s.ended(), 0, 'the recording was never ended');
  assert.deepEqual(s.solos, [{ on: true, why: 'The live connection keeps dropping.' }]);
  assert.equal(s.flow.state().voiceless, 'solo');
  // A minute of fake time on: the voice is tried again for the segment the show is on, and is back.
  s.timer.run(SOLO_RETRY_MS - 1);
  assert.equal(s.log.at(-1), 'solo', 'not before the minute');
  s.timer.run(1);
  await s.settle();
  assert.deepEqual(s.log.slice(-2), ['open talk', 'voice back']);
  assert.equal(s.host.liveOpen(), true);
  assert.equal(s.flow.state().voiceless, null);
  assert.equal(s.timer.pending(), 0, 'no retry left waiting');
});

test('a solo show keeps trying every minute for as long as the voice is away, and Retry tries at once', async () => {
  let now = 0;
  const s = studio(() => now);
  s.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: {} }, state('talk', 1));
  await s.host.open('');
  s.failOpen(true);
  // The first drop cannot be opened again: solo at once, with the reason.
  s.drop();
  await s.settle();
  assert.equal(s.recording(), true);
  assert.equal(s.flow.state().voiceless, 'solo');
  assert.match(s.solos[0]!.why, /could not be opened again: the engine is away/);
  for (let i = 0; i < 3; i++) {
    s.timer.run(SOLO_RETRY_MS);
    await s.settle();
    assert.equal(s.flow.state().voiceless, 'solo', 'still solo');
  }
  assert.match(s.solos.at(-1)!.why, /^Still offline: the engine is away/);
  assert.equal(s.timer.pending(), 1, 'one retry waiting, never a pile of them');
  // The desk's Retry, once the voice is back.
  s.failOpen(false);
  assert.equal(await s.flow.retry(), true);
  assert.equal(s.host.liveOpen(), true);
  assert.equal(s.timer.pending(), 0);
  assert.deepEqual(s.solos.at(-1), { on: false, why: '' });
  assert.equal(s.ended(), 0);
});

test('a solo show follows the rundown, ends when the show is over, and End cancels the retry', async () => {
  const s = studio();
  s.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: {} }, state('draft', 0));
  await s.host.open('mystery-b94d');
  s.failOpen(true);
  // The next part cannot be opened while the capture runs: solo, not a dead end.
  await s.flow.onState(state('talk', 1, 2));
  assert.equal(s.flow.state().voiceless, 'solo');
  assert.equal(s.recording(), true);
  assert.match(s.solos[0]!.why, /^Could not open the next part: the engine is away/);
  // The show moves on to the break while solo: it holds no connection and is not called solo.
  await s.flow.onState(state('outro', 2, 3));
  assert.equal(s.flow.state().voiceless, 'break');
  assert.deepEqual(s.solos.at(-1), { on: false, why: '' });
  assert.equal(s.timer.pending(), 0);
  // The show is over: the recording is ended, as End would.
  await s.flow.onState(state(null, 3, 4));
  assert.equal(s.ended(), 1);
  assert.equal(s.recording(), false);

  // End while solo: the retry is cancelled and nothing opens after it.
  const t = studio();
  t.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: {} }, state('talk', 1));
  await t.host.open('');
  t.failOpen(true);
  t.drop();
  await t.settle();
  assert.equal(t.timer.pending(), 1);
  t.flow.ending();
  assert.equal(t.timer.pending(), 0, 'End cancels the retry');
  t.failOpen(false);
  t.timer.run(SOLO_RETRY_MS * 3);
  await t.settle();
  assert.equal(t.host.liveOpen(), false);
  assert.equal(await t.flow.retry(), false, 'Retry after End does nothing');
  // Disarming cancels it too.
  const u = studio();
  u.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: {} }, state('talk', 1));
  assert.equal(u.flow.goSolo('no voice ready'), true);
  assert.equal(u.timer.pending(), 1);
  u.flow.disarm();
  assert.equal(u.timer.pending(), 0);
});

test('with no recording running, a connection that keeps dropping ends the session as before', async () => {
  let now = 0;
  const s = studio(() => now);
  s.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: {} }, state('talk', 1));
  await s.host.open('');
  s.noCapture();
  for (let i = 0; i < 3; i++) {
    now += 10_000;
    s.drop();
    await s.settle();
  }
  now += 10_000;
  s.drop();
  assert.match(s.log.at(-1)!, /keeps dropping/);
  assert.deepEqual(s.solos, [], 'never solo without a recording');
  assert.equal(s.flow.goSolo('x'), false, 'Start cannot go solo without a recording either');
});

test('a break holds no voice connection: it is closed, nothing is opened, and the part after it opens from no connection', async () => {
  const segments: Segment[] = [SEGMENTS[1]!, { id: 'pause', kind: 'break', title: 'Pause', participation: 'offstage', scene: 'break' }, SEGMENTS[0]!];
  const s = studio();
  s.flow.arm({ showId: 'show-1', segments, presets: { draft: 'produced-challenge' } }, state('talk', 0));
  await s.host.open('');
  await s.flow.onState(state('pause', 1, 2));
  assert.deepEqual(s.log, ['open talk', 'close'], 'closed, and nothing opened for the break');
  assert.equal(s.host.liveOpen(), false);
  assert.equal(s.recording(), true);
  assert.equal(s.flow.state().voiceless, 'break');
  assert.deepEqual(s.solos, [], 'a break is not solo');
  // The panel's look says the same again: nothing happens twice.
  await s.flow.onState(state('pause', 1, 2));
  assert.deepEqual(s.log, ['open talk', 'close']);
  // The show moves on: the challenge opens with its deck, brief and preset.
  await s.flow.onState(state('draft', 2, 3));
  assert.deepEqual(s.log, ['open talk', 'close', 'open draft']);
  assert.deepEqual(s.opened.at(-1), { deck: 'mystery-b94d', params: { show: 'show-1', segment: 'draft', brief: 'brief-1', preset: 'produced-challenge' } });
  assert.equal(s.flow.state().voiceless, null);
  assert.equal(s.ended(), 0);
});

test('Start on a break, or with no voice ready, carries the show on without a connection', async () => {
  const s = studio();
  s.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: {} }, state('outro', 2));
  assert.equal(s.flow.wantsVoice(), false);
  assert.equal(s.flow.goSolo(''), true);
  assert.equal(s.flow.state().voiceless, 'break');
  assert.deepEqual(s.solos, []);
  const t = studio();
  t.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: {} }, state('talk', 1));
  assert.equal(t.flow.wantsVoice(), true);
  assert.equal(t.flow.goSolo('No voice is ready.'), true);
  assert.deepEqual(t.solos, [{ on: true, why: 'No voice is ready.' }]);
  // Once a voice is there, a minute later the segment the show is on is opened.
  t.timer.run(SOLO_RETRY_MS);
  await t.settle();
  assert.deepEqual(t.log, ['solo', 'open talk', 'voice back']);
});

test('End ends an armed show: its connection closing is not a drop, and nothing is opened again', async () => {
  const s = studio();
  s.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: {} }, state('talk', 1));
  await s.host.open('');
  // Live.tsx's End: it tells the flow first, then finishes the connection (whose onClose asks the flow).
  s.flow.ending();
  await s.host.close();
  await s.settle();
  assert.equal(s.recording(), false, 'the recording ends');
  assert.deepEqual(s.log, ['open talk', 'close'], 'no new connection after End');
  // A show event still arriving after End opens nothing either.
  await s.flow.onState(state('outro', 2, 3));
  assert.deepEqual(s.log, ['open talk', 'close']);
  // The next Start is the show again (on the segment it is on now), and a drop of that connection is reopened as before.
  await s.host.open('');
  s.drop();
  await s.settle();
  assert.equal(s.log.at(-1), 'open outro');
  assert.equal(s.host.liveOpen(), true);
});

test('End pressed while the next segment is opening closes that connection too', async () => {
  const s = studio();
  s.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: {} }, state('draft', 0));
  await s.host.open('mystery-b94d');
  const open = s.host.open.bind(s.host);
  s.host.open = async (deck) => {
    s.flow.ending(); // End, pressed while this connection was being made
    await open(deck);
  };
  await s.flow.onState(state('talk', 1, 2));
  assert.deepEqual(s.log, ['open draft', 'close', 'open talk', 'close']);
  assert.equal(s.host.liveOpen(), false);
});

test("a session already open when a show is armed is not the show's: it is never adopted, and its closing ends it as before", async () => {
  const s = studio();
  s.flow.disarm(); // (the production parameters are the studio's one set: start from none)
  await s.host.open('my-deck');
  s.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: {} }, state('draft', 0));
  // The panel's look at the engine says where the show stands: the ordinary session is not moved.
  await s.flow.onState(state('talk', 1, 2));
  assert.deepEqual(s.log, ['open -']);
  s.drop();
  await s.settle();
  assert.equal(s.recording(), false, 'it ended the way an ordinary session does');
  assert.deepEqual(s.log, ['open -']);
});

test('a next segment that cannot be opened is said, and the recording is left running', async () => {
  const s = studio();
  s.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: {} }, state('draft', 0));
  await s.host.open('mystery-b94d');
  // (Not recording: with a recording running the show would go solo instead; see above.)
  s.noCapture();
  s.failOpen(true);
  await s.flow.onState(state('talk', 1, 2));
  assert.match(s.log.at(-1)!, /^problem: Could not open the next segment.*recording is still running/);
  assert.equal(s.flow.switching(), false);
});

test('another show, or a disarmed one, is not followed', async () => {
  const s = studio();
  s.flow.arm({ showId: 'show-1', segments: SEGMENTS, presets: {} }, state('draft', 0));
  await s.host.open('mystery-b94d');
  await s.flow.onState({ ...state('talk', 1), showId: 'show-2' });
  s.flow.disarm();
  assert.deepEqual(productionParams(), {});
  await s.flow.onState(state('talk', 1));
  assert.deepEqual(s.log, ['open draft']);
});

const view = (patch: Partial<ShowView['show']> = {}, budgetSec: number | null = 600): ShowView => ({
  ok: true,
  said: '',
  budgetSec,
  connections: 1,
  show: {
    rundown: { v: 1, showId: 'show-1', title: 'Friday', segments: SEGMENTS },
    state: { ...state('draft', 0), startedAt: 1_000_000 },
    begunAt: 0,
    endedAt: null,
    progress: { draft: { status: 'current', connections: 1 }, talk: { status: 'pending' }, outro: { status: 'pending' } },
    pending: null,
    controlled: false,
    autoAdvance: false,
    rehearsal: false,
    presets: {},
    ...patch,
  },
});

test("the panel's sums: time against budget, the order a move asks for, and chips that are only green when measured fine", () => {
  assert.deepEqual(budgetLine(view(), 1_000_000 + 190_000), { text: '3:10 of 10:00', over: false });
  assert.deepEqual(budgetLine(view(), 1_000_000 + 680_000), { text: '1:20 over 10:00', over: true });
  assert.equal(budgetLine(view({ progress: { draft: { status: 'current' } } }), 9e9)!.text, '10:00 budget, not started');
  assert.deepEqual(movedOrder(view(), 'outro', -1), ['outro', 'talk']);
  assert.equal(movedOrder(view(), 'draft', 1), null, 'the segment on now does not move');
  assert.equal(chipTone('unknown'), 'unknown');
  assert.equal(chipTone('stale'), 'unknown');
  assert.equal(chipTone('ok'), 'good');
  const made = newShowRequest(' Friday ', [blankSegment('challenge'), { ...blankSegment('conversation'), budgetMin: '5' }], 'produced-challenge');
  assert.deepEqual(made.presets, { 'challenge-1': 'produced-challenge' });
  assert.equal((made.segments[1] as { budgetSec?: number }).budgetSec, 300);
});

test('Start broadcast stays disabled until a fresh preflight passes, the show is out of rehearsal and the person has ticked it', () => {
  const at = Date.parse('2026-12-04T20:00:00Z');
  const passed: PreflightView = {
    at: new Date(at).toISOString(),
    canStart: true,
    blockers: [],
    destinations: [],
    items: [
      { id: 'obs-control', label: 'OBS control', state: 'ok', detail: '' },
      { id: 'stream-settings', label: 'Stream settings', state: 'ok', detail: '' },
    ],
  };
  assert.equal(broadcastAllowed(passed, view(), true, at), true);
  assert.equal(broadcastAllowed(passed, view(), false, at), false, 'not ticked');
  assert.equal(broadcastAllowed(passed, view({ rehearsal: true }), true, at), false, 'rehearsal');
  assert.equal(broadcastAllowed(passed, view(), true, at + 61_000), false, 'an old preflight');
  assert.equal(broadcastAllowed({ ...passed, items: [passed.items[0]!, { ...passed.items[1]!, state: 'unknown' }] }, view(), true, at), false, 'stream settings not known');
  assert.equal(broadcastAllowed(null, view(), true, at), false);
});
