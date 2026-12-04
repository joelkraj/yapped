import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Timeline } from '@yapped/shared';

// produce() reads where the projects are when it is loaded, so the temporary folder is set first.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-long-'));
process.env.YAPPED_PROJECTS = root;
delete process.env.YAPPED_LONG;
const { makeLongShow } = await import('./fixtures/long-show.js');
const { buildIndex, isLong } = await import('../src/editing/long-index.js');
const { pickLong, longOutputs, queueOf } = await import('../src/editing/long.js');
const { youtubeChapters, ffmetadata, onVideoClock, openAt } = await import('../src/editing/long-segments.js');
const { sameExchanges } = await import('../src/editing/lineage.js');
const { sessionUnits } = await import('../src/render/moments.js');
const { produce, postAfter, scoreOf } = await import('../src/produce.js');
type WindowInput = import('../src/editing/long-select.js').WindowInput;
type WindowProposal = import('../src/editing/long-select.js').WindowProposal;
type Steps = NonNullable<Parameters<typeof produce>[1]>['steps'];

const config = { windowSec: 240, overlapSec: 60 };
const names = { creator: 'Joel', cohost: 'Gremlin' };
const good = { hook: 8, payoff: 8, clarity: 8, conflict: 8, premise: 8, coherent: 8, note: '' };

/** A three-hour show: two challenges, conversations, chat and breaks between them. */
const plan = [
  { id: 'open', kind: 'conversation' as const, title: 'Hello and what happened this week', minutes: 20 },
  { id: 'draft-1', kind: 'challenge' as const, title: 'The $20 mystery draft', minutes: 25 },
  { id: 'break-1', kind: 'break' as const, title: 'Break', minutes: 10 },
  { id: 'chat-1', kind: 'chat' as const, title: 'Reading chat', minutes: 30 },
  { id: 'draft-2', kind: 'challenge' as const, title: 'The rematch', minutes: 25 },
  { id: 'talk', kind: 'conversation' as const, title: 'Is the AI a sore loser', minutes: 50 },
  { id: 'close', kind: 'conversation' as const, title: 'Goodbye', minutes: 20 },
];

let n = 0;
const show = async () => makeLongShow(root, { sessionId: `2026-12-04-20-00-0${n}-long0${n}`, showId: `sunday-show-${n++}`, segments: plan });
const timelineOf = async (dir: string) => JSON.parse(await fsp.readFile(path.join(dir, 'timeline.json'), 'utf8')) as Timeline;

/** A chooser that proposes nothing, but writes down everything it was shown. */
function recorder(propose: (input: WindowInput) => WindowProposal[] = () => []) {
  const seen: { window: string; units: number; context: number; spanSec: number; chars: number }[] = [];
  return {
    seen,
    chooser: {
      chooser: 'fake-model',
      choose: async (input: WindowInput) => {
        seen.push({ window: input.window.id, units: input.units.length, context: input.context.length, spanSec: input.window.endSec - input.window.contextStartSec, chars: JSON.stringify([input.units.map((u) => u.text), input.context.map((u) => u.text), input.notes, input.happened]).length });
        return propose(input);
      },
    },
  };
}

test('a three-hour show is indexed show, segment, window, sentence, in the order it happened', async () => {
  const s = await show();
  const timeline = await timelineOf(s.dir);
  assert.equal(timeline.durationSec, 180 * 60);
  const { units, events, editorial } = await sessionUnits(s.dir, timeline);
  assert.ok(isLong(events as never, timeline.durationSec));
  const index = await buildIndex({ projectDir: s.dir, timeline, units, events: events as never, editorial, showsDir: path.join(root, '_shows'), config });
  assert.equal(index.showId, s.showId);
  assert.equal(index.title, 'Sunday long show');
  assert.deepEqual(index.segments.map((seg) => [seg.id, seg.kind]), plan.map((p) => [p.id, p.kind]));
  // Segments follow each other with no gap, from 0 to the end.
  assert.equal(index.segments[0]!.startSec, 0);
  assert.equal(index.segments.at(-1)!.endSec, timeline.durationSec);
  for (let i = 1; i < index.segments.length; i++) assert.equal(index.segments[i]!.startSec, index.segments[i - 1]!.endSec);
  for (const seg of index.segments) assert.ok(Math.abs(seg.startSec - s.starts[seg.id]!) < 1, `${seg.id} starts where it was recorded`);
  // Every window is bounded, inside its segment, and points at the one before it.
  const windows = index.segments.flatMap((seg) => seg.windows);
  assert.ok(windows.length > 40, `${windows.length} windows`);
  for (const seg of index.segments) {
    for (const w of seg.windows) {
      assert.ok(w.endSec - w.contextStartSec <= config.windowSec + config.overlapSec + 15 + 1e-6, `${w.id} is bounded`);
      assert.ok(w.startSec >= seg.startSec && w.endSec <= seg.endSec);
      assert.equal(w.previous, w.n === 1 ? null : `${seg.id}~w${w.n - 1}`);
      for (const u of w.units) assert.ok(units[u]!.startSec >= w.startSec && units[u]!.startSec < w.endSec);
    }
  }
  // Every sentence can be chosen in at least one window.
  const covered = new Set(windows.flatMap((w) => w.units));
  assert.equal(covered.size, units.length);
  // A break has windows with nobody in them.
  assert.ok(index.segments.find((seg) => seg.id === 'break-1')!.windows.every((w) => w.units.length === 0));
});

test('selection reads one window at a time, never the whole show, and a new marker reads only the windows it falls in', async () => {
  const s = await show();
  const timeline = await timelineOf(s.dir);
  const first = recorder();
  const one = await pickLong({ projectDir: s.dir, timeline, names, count: 3, channel: 'main', score: scoreOf, chooser: first.chooser, config, showsDir: path.join(root, '_shows') });
  const spoken = one.index.segments.flatMap((seg) => seg.windows).filter((w) => w.units.length);
  assert.equal(first.seen.length, spoken.length, 'each window with talk in it is read once');
  const { units } = await sessionUnits(s.dir, timeline);
  const most = Math.max(...first.seen.map((x) => x.units + x.context));
  assert.ok(most < units.length / 20, `a window shows at most ${most} of ${units.length} sentences`);
  assert.ok(Math.max(...first.seen.map((x) => x.spanSec)) <= config.windowSec + config.overlapSec + 15);
  // Zero moments is an answer: nothing to build, and the queue says so plainly.
  assert.equal(one.build.length, 0);

  // Again with nothing changed: nothing is read.
  const again = recorder();
  const two = await pickLong({ projectDir: s.dir, timeline, names, count: 3, channel: 'main', score: scoreOf, chooser: again.chooser, config, showsDir: path.join(root, '_shows') });
  assert.equal(again.seen.length, 0);
  assert.equal(two.selection.reused.length, one.index.segments.flatMap((seg) => seg.windows).length);

  // Joel marks a moment 100 minutes in, after the show: only the windows around it are read again.
  const at = 100 * 60 + 30;
  await fsp.writeFile(path.join(s.dir, 'editorial.json'), JSON.stringify({ markers: [{ id: 'm1', kind: 'mark', atSec: at }], exclusions: [], ledger: [] }));
  const marked = recorder();
  const three = await pickLong({ projectDir: s.dir, timeline, names, count: 3, channel: 'main', score: scoreOf, chooser: marked.chooser, config, showsDir: path.join(root, '_shows') });
  assert.ok(marked.seen.length >= 1 && marked.seen.length <= 3, `${marked.seen.length} windows read again`);
  for (const read of marked.seen) {
    const w = three.index.segments.flatMap((seg) => seg.windows).find((x) => x.id === read.window)!;
    assert.ok(w.contextStartSec <= at + 5 && w.endSec >= at - 20, `${w.id} (${w.contextStartSec}-${w.endSec}) touches the mark`);
  }
  // A leave-out works the same way, and what it covers is never shown to the chooser.
  await fsp.writeFile(path.join(s.dir, 'editorial.json'), JSON.stringify({ markers: [{ id: 'm1', kind: 'mark', atSec: at }, { id: 'x1', kind: 'exclude-start', atSec: 30 * 60 }, { id: 'x2', kind: 'exclude-end', atSec: 31 * 60 }], exclusions: [], ledger: [] }));
  const cut = recorder((input) => {
    for (const unit of [...input.units, ...input.context]) assert.ok(unit.endSec <= 30 * 60 || unit.startSec >= 31 * 60, 'a left-out sentence was shown');
    return [];
  });
  await pickLong({ projectDir: s.dir, timeline, names, count: 3, channel: 'main', score: scoreOf, chooser: cut.chooser, config, showsDir: path.join(root, '_shows') });
  assert.ok(cut.seen.length >= 1 && cut.seen.length <= 3, `${cut.seen.length} windows read again for the leave-out`);
});

test('the same exchange found by two overlapping windows is one candidate; a mostly-the-same cut is linked as an alternative', async () => {
  const s = await show();
  const timeline = await timelineOf(s.dir);
  // An exchange 65 to 85 minutes in sits in the overlap of two windows of "chat-1".
  const index = (await pickLong({ projectDir: s.dir, timeline, names, count: 3, channel: 'main', score: scoreOf, chooser: recorder().chooser, config, showsDir: path.join(root, '_shows') })).index;
  const chat = index.segments.find((seg) => seg.id === 'chat-1')!;
  const [a, b] = [chat.windows[1]!, chat.windows[2]!];
  const from = b.startSec + 5;
  const to = a.endSec - 5;
  const pick = (input: WindowInput, upTo: number): WindowProposal[] => {
    const units = input.units.map((u, i) => ({ u, i })).filter(({ u }) => u.startSec >= from && u.endSec <= upTo).map(({ i }) => i);
    return units.length >= 2 ? [{ title: 'Can the AI admit it was wrong???', stake: 'Human vs AI', why: 'it argues', units, review: good, post: true }] : [];
  };
  const same = recorder((input) => (input.window.id === a.id || input.window.id === b.id ? pick(input, to) : []));
  const once = await pickLong({ projectDir: s.dir, timeline, names, count: 3, channel: 'main', score: scoreOf, chooser: same.chooser, config, showsDir: path.join(root, '_shows'), fresh: true });
  assert.equal(once.candidates.length, 1);
  assert.deepEqual(once.candidates[0]!.moment.source!.windows.sort(), [a.id, b.id].sort());
  assert.equal(once.build.length, 1);

  // The later window cuts it a little shorter: two candidates, linked, the second offered beside the first.
  const alt = recorder((input) => (input.window.id === a.id ? pick(input, to) : input.window.id === b.id ? pick(input, to - 25) : []));
  const twice = await pickLong({ projectDir: s.dir, timeline, names, count: 3, channel: 'main', score: scoreOf, chooser: alt.chooser, config, showsDir: path.join(root, '_shows'), fresh: true });
  assert.equal(twice.candidates.length, 2);
  const [best, other] = twice.candidates;
  assert.equal(best!.sameExchangeAs[0]!.id, other!.moment.id);
  assert.equal(other!.alternativeTo, best!.moment.id);
  assert.ok(best!.sameExchangeAs[0]!.share >= 0.6);
  // Only one of them is built: Joel chooses the other from the queue if he wants it.
  assert.equal(twice.build.length, 1);
  const out = await longOutputs({ projectDir: s.dir, timeline, config, showsDir: path.join(root, '_shows') });
  assert.equal(out.candidates.length, 2);
});

test('produce on a long show: Shorts from windows, a review queue with evidence and lineage, chapters, segment videos, no one-prompt episode', async () => {
  const s = await show();
  const calls = { pick: 0, episode: 0, segments: [] as string[], build: [] as string[], windows: 0 };
  const chooser = {
    chooser: 'fake-model',
    choose: async (input: WindowInput): Promise<WindowProposal[]> => {
      calls.windows++;
      // Two windows of the long conversation have a moment; one has two cuts of it; one is below the bar.
      if (input.segment.id !== 'talk' || ![2, 5].includes(input.window.n)) return [];
      const units = input.units.slice(0, 8).map((_, i) => i);
      if (input.window.n === 5) return [{ title: 'Is a fog machine a gift???', stake: 'Human vs AI', why: 'a fight about a fog machine', units, review: good, post: true }, { title: 'A dull bit', stake: '', why: 'filler', units: input.units.slice(10, 14).map((_, i) => i + 10), review: { ...good, hook: 3 }, post: false }];
      return [{ title: 'Does the samurai sword win???', stake: 'Human vs AI', why: 'the sword again', units, review: good, post: true }];
    },
  };
  const steps: Steps = {
    hasModel: () => true,
    windowChooser: () => chooser,
    pick: async () => {
      calls.pick++;
      return [];
    },
    whole: async () => null,
    turns: async () => [],
    build: async (o) => {
      calls.build.push(o.id);
      return { id: o.id, title: o.title, layout: 'speaker', cuts: o.beats, captions: [] } as never;
    },
    render: async (o) => {
      const out = path.join(o.projectDir, 'edits', o.edit.id);
      await fsp.mkdir(out, { recursive: true });
      await fsp.writeFile(path.join(out, 'speaker.mp4'), 'video');
      return { file: path.join(out, 'speaker.mp4'), layout: 'speaker' as const };
    },
    renderSegment: async (o) => {
      calls.segments.push(o.candidate.segmentId);
      await fsp.mkdir(o.outDir, { recursive: true });
      await fsp.writeFile(path.join(o.outDir, 'segment.mp4'), `segment ${o.candidate.segmentId}`);
      return { file: path.join(o.outDir, 'segment.mp4'), durationSec: o.candidate.durationSec };
    },
    episode: async () => {
      calls.episode++;
      throw new Error('a long show has no single episode');
    },
    references: async () => new Set<string>(),
  };
  const made = await produce(s.sessionId, { steps, count: 3 });
  assert.equal(made.status, 'done', made.error);
  assert.equal(calls.pick, 0, 'the whole-session picker never sees a long show');
  assert.equal(calls.episode, 0);
  assert.equal(made.shorts.length, 2);
  assert.ok(made.shorts.every((short) => short.rendered && short.source?.segmentId === 'talk'));
  assert.equal(made.long!.showId, s.showId);
  assert.equal(made.long!.segments, plan.length);
  // The two challenges played to their result, and the conversations and chat had both of them: offered.
  // The break, with nobody in it, is not.
  assert.deepEqual(calls.segments.sort(), ['chat-1', 'close', 'draft-1', 'draft-2', 'open', 'talk'].sort());
  assert.equal(made.long!.segmentsRendered, 6);

  const queue = (await queueOf(s.dir))!;
  assert.equal(queue.nothing, undefined);
  const moment = queue.entries.find((e) => e.kind === 'moment' && e.status === 'proposed')!;
  assert.equal(moment.evidence, "awaiting Joel's performance review");
  assert.ok(moment.source.windows.length >= 1 && moment.source.spans.length >= 1);
  assert.ok(moment.source.events.length >= 1 && /^lane-\d+#\d+$/.test(moment.source.events[0]!), 'events are named by lane and seq');
  assert.ok(moment.rationale.why && moment.rationale.review);
  assert.ok(moment.lineage.editId && moment.lineage.inSegment === 'segment-talk');
  const below = queue.entries.find((e) => e.status === 'below-bar')!;
  assert.equal(below.title, 'A dull bit');
  const breakEntry = queue.entries.find((e) => e.id === 'segment-break-1');
  assert.equal(breakEntry, undefined, 'a break with nobody in it has nothing to review');
  const close = queue.entries.find((e) => e.id === 'segment-close')!;
  assert.equal(close.status, 'proposed');
  // Chapters for the archive: one per segment, in YouTube's form.
  const chapters = await fsp.readFile(path.join(s.dir, 'production', 'long', 'chapters.txt'), 'utf8');
  assert.match(chapters, /^0:00 Hello and what happened this week\n20:00 The \$20 mystery draft\n/);
  assert.match(chapters, /2:40:00 Goodbye/);
  assert.match(await fsp.readFile(path.join(s.dir, 'production', 'long', 'chapters.ffmeta'), 'utf8'), /^;FFMETADATA1/);

  // A restart reads no window and renders nothing again.
  calls.segments = [];
  calls.windows = 0;
  const again = await produce(s.sessionId, { steps, count: 3 });
  assert.equal(again.status, 'done');
  assert.equal(calls.windows, 0);
  assert.deepEqual(calls.segments, []);
  assert.ok(again.reused!.includes('segment:talk'));

  // A post names the talk segment's video, and then the recording changes under it: the video is held,
  // on that run and on every one after it, never made again over the posted file.
  const posted = await fsp.readFile(path.join(s.dir, 'production', 'long', 'segments', 'talk', 'segment.mp4'), 'utf8');
  await fsp.writeFile(path.join(s.dir, 'tracks', 'creator-mic.wav'), 'mic, copied again');
  for (const run of [1, 2]) {
    calls.segments = [];
    await produce(s.sessionId, { steps: { ...steps, references: async () => new Set(['segment-talk']) }, count: 3 });
    assert.ok(!calls.segments.includes('talk'), `run ${run} rendered the posted segment again`);
    assert.equal(await fsp.readFile(path.join(s.dir, 'production', 'long', 'segments', 'talk', 'segment.mp4'), 'utf8'), posted);
  }
});

test('a window the model could not read is read again on the next run, and only that window', async () => {
  const s = await show();
  let down = new Set<number>([3, 4]);
  const read: string[] = [];
  const chooser = {
    chooser: 'fake-model',
    choose: async (input: WindowInput): Promise<WindowProposal[]> => {
      read.push(input.window.id);
      if (input.segment.id === 'talk' && down.has(input.window.n)) throw new Error('the provider answered 500');
      return [];
    },
  };
  const steps: Steps = { hasModel: () => true, windowChooser: () => chooser, pick: async () => [], whole: async () => null, turns: async () => [], references: async () => new Set<string>(), renderSegment: async () => { throw new Error('not asked for'); } };
  const first = await produce(s.sessionId, { steps, render: false });
  assert.equal(first.status, 'done', first.error);
  assert.equal(first.long!.windowsFailed, 2);
  const total = read.length;

  // The provider is back: the next run reads the two that failed, nothing else.
  down = new Set();
  read.length = 0;
  const second = await produce(s.sessionId, { steps, render: false });
  assert.deepEqual(read.sort(), ['talk~w3', 'talk~w4']);
  assert.equal(second.long!.windowsFailed, undefined);
  // And the run after that reads none.
  read.length = 0;
  await produce(s.sessionId, { steps, render: false });
  assert.deepEqual(read, []);

  // Every window failing is a failure to say, not "nothing was worth a Short".
  const t = await show();
  const dead = { chooser: 'fake-model', choose: async (): Promise<WindowProposal[]> => { throw new Error('the provider answered 500'); } };
  const failed = await produce(t.sessionId, { steps: { ...steps, windowChooser: () => dead }, render: false });
  assert.equal(failed.status, 'failed');
  assert.match(failed.error!, /no window of the recording could be read/);
  assert.doesNotMatch(failed.step, /Nothing in this session was worth a Short/);
  assert.ok(total > 2);
});

test('a leave-out early in a show does not rename the Shorts after it', async () => {
  const s = await show();
  const timeline = await timelineOf(s.dir);
  // The talk segment's second window has a moment, 100 minutes after the leave-out below.
  const propose = recorder((input) => (input.segment.id === 'talk' && input.window.n === 2 ? [{ title: 'Is a fog machine a gift???', stake: 'Human vs AI', why: 'a fight', units: [0, 1, 2, 3, 4, 5], review: good, post: true }] : []));
  const before = await pickLong({ projectDir: s.dir, timeline, names, count: 3, channel: 'main', score: scoreOf, chooser: propose.chooser, config, showsDir: path.join(root, '_shows') });
  assert.equal(before.candidates.length, 1);
  await fsp.writeFile(path.join(s.dir, 'editorial.json'), JSON.stringify({ markers: [{ id: 'x1', kind: 'exclude-start', atSec: 30 * 60 }, { id: 'x2', kind: 'exclude-end', atSec: 31 * 60 }], exclusions: [], ledger: [] }));
  const after = await pickLong({ projectDir: s.dir, timeline, names, count: 3, channel: 'main', score: scoreOf, chooser: propose.chooser, config, showsDir: path.join(root, '_shows') });
  assert.equal(after.candidates.length, 1);
  assert.notDeepEqual(after.candidates[0]!.moment.units, before.candidates[0]!.moment.units, 'the sentences after the leave-out were numbered again');
  assert.equal(after.candidates[0]!.moment.id, before.candidates[0]!.moment.id);
});

test('autopilot posts nothing of a long recording; an ordinary session goes to it as before', async () => {
  const posted: string[] = [];
  const post = async (sessionId: string) => {
    posted.push(sessionId);
    return [];
  };
  const base = { status: 'done' as const, step: '', channel: 'main', startedAt: '', shorts: [], spend: { usd: 0, calls: 0, unpriced: 0 } };
  await postAfter('long-one', { ...base, long: { showId: 's', segments: 1, windows: 1, windowsRead: 1, windowsReused: 0, queue: 'q', chapters: 'c', segmentsOffered: 0, segmentsRendered: 0 } }, () => undefined, post);
  await postAfter('short-one', base, () => undefined, post);
  assert.deepEqual(posted, ['short-one']);
});

test('a segment video opens every track, the camera too, at its own offset', () => {
  // 0.8 s late: the stretch from 100 s is 99.2 s into the file.
  assert.deepEqual(openAt(100, 30, 0.8), { args: ['-ss', '99.200', '-t', '30.000'], delaySec: 0 });
  // A camera that starts 5 s after the segment does is held for those 5 s.
  assert.deepEqual(openAt(100, 30, 105), { args: ['-t', '25.000'], delaySec: 5 });
});

test('a long show with nothing worth posting is done, with zero Shorts and a plain reason', async () => {
  const s = await makeLongShow(root, { sessionId: '2026-12-04-21-00-00-quiet0', showId: 'quiet-show', segments: [{ id: 'chat', kind: 'chat', title: 'Chat', minutes: 15 }, { id: 'pause', kind: 'break', title: 'Break', minutes: 5 }] });
  const steps: Steps = { hasModel: () => true, windowChooser: () => recorder().chooser, pick: async () => [], whole: async () => null, turns: async () => [], references: async () => new Set<string>(), renderSegment: async () => { throw new Error('not asked for'); } };
  const made = await produce(s.sessionId, { steps, render: false });
  assert.equal(made.status, 'done');
  assert.equal(made.shorts.length, 0);
  assert.match(made.step, /Nothing in this session was worth a Short/);
  const queue = (await queueOf(s.dir))!;
  assert.equal(queue.counts.proposed, 0);
  // The chat segment still stands on its own; it is offered, not forced into a Short.
  assert.equal(queue.counts.segments, 1);
  // With no segment either, the queue says nothing is offered.
  const none = await makeLongShow(root, { sessionId: '2026-12-04-21-30-00-quiet1', showId: 'quiet-show-2', segments: [{ id: 'pause', kind: 'break', title: 'Break', minutes: 40 }, { id: 'chat', kind: 'chat', title: 'Chat', minutes: 1 }] });
  await produce(none.sessionId, { steps, render: false });
  assert.match((await queueOf(none.dir))!.nothing!, /Nothing in this recording is offered/);
});

test('a short ordinary session is still picked whole, as before', async () => {
  assert.equal(isLong([{}, {}], 20 * 60), false);
  assert.equal(isLong([{ segment: 'a' }], 120), true);
  assert.equal(isLong([], 31 * 60), true);
  assert.equal(isLong([{ segment: 'a' }], 120, { YAPPED_LONG: 'off' }), false);
});

test('chapters follow YouTube\'s rules, and go into ffmpeg\'s metadata escaped', () => {
  const { chapters, ok } = youtubeChapters([{ atSec: 3, title: 'Start' }, { atSec: 5, title: 'Too close' }, { atSec: 60, title: 'Middle' }, { atSec: 65, title: 'Middle, again' }, { atSec: 120, title: 'End' }]);
  assert.ok(ok);
  assert.deepEqual(chapters, [{ atSec: 0, title: 'Start' }, { atSec: 60, title: 'Middle, again' }, { atSec: 120, title: 'End' }]);
  assert.equal(youtubeChapters([{ atSec: 0, title: 'a' }, { atSec: 30, title: 'b' }]).ok, false);
  assert.match(ffmetadata('A=B', [{ atSec: 0, title: 'x;y' }], 10), /title=A\\=B[\s\S]*START=0\nEND=10000\ntitle=x\\;y/);
  assert.equal(onVideoClock(15, [{ startSec: 10, endSec: 20 }, { startSec: 30, endSec: 40 }]), 5);
  assert.equal(onVideoClock(25, [{ startSec: 10, endSec: 20 }, { startSec: 30, endSec: 40 }]), null);
  assert.equal(onVideoClock(35, [{ startSec: 10, endSec: 20 }, { startSec: 30, endSec: 40 }]), 15);
  const links = sameExchanges([{ id: 'a', spans: [{ startSec: 0, endSec: 10 }] }, { id: 'b', spans: [{ startSec: 2, endSec: 10 }] }, { id: 'c', spans: [{ startSec: 50, endSec: 60 }] }]);
  assert.deepEqual(links.get('a'), [{ id: 'b', share: 1 }]);
  assert.deepEqual(links.get('c'), []);
});
