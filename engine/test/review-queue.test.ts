import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { ApprovalResult, ReviewCard } from '@yapped/shared';

/**
 * The long-show review queue: browsing a show's clips, new boundaries kept as revisions of their own (never
 * written over anything, and never on an id a post names or the producer's fork took), the work waiting
 * for the studio's lease, going back to any revision, a failed one tried again, a restart picking up what
 * was queued, the signed segment videos with range requests, and approving a revision through the
 * Publishing routes exactly as the Publishing tab does. Every network call goes to a stand-in.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-review-'));
const projects = path.join(root, 'projects');
const channelsDir = path.join(root, 'channels');
fs.mkdirSync(projects, { recursive: true });
fs.mkdirSync(channelsDir, { recursive: true });
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = channelsDir;
process.env.YAPPED_EDITING = path.join(root, 'editing');
fs.writeFileSync(path.join(channelsDir, 'main.json'), JSON.stringify({ name: 'Main', posting: { profile: 'up-main', platforms: ['tiktok', 'youtube'], times: [], tiktokPrivacy: '' } }, null, 2));

const { FakeUploadPost, forbidNetwork } = await import('./fake-upload-post.js');
const { makeLongShow, longShowSessionId, showBegunAt } = await import('./fixtures/long-show.js');
const { produce } = await import('../src/produce.js');
const { queueOf } = await import('../src/editing/long.js');
const { handleReview, sendReviewMedia } = await import('../src/review/routes.js');
const { handlePublishing } = await import('../src/publish/routes.js');
const { adjustClip, revertClip, retryRevision, resumeReview, setReviewDeps, settled, resetReviewWork, carryFaces, movedChapters, onSessionClock } = await import('../src/review/work.js');
const { onVideoClock } = await import('../src/editing/long-segments.js');
const { posesIn } = await import('../src/render/avatar.js');
const { withBounds, boundsProblem, readClip } = await import('../src/review/clips.js');
const { showView, listShows, reviewMediaLink, signedAt } = await import('../src/review/view.js');
const { reviewChoices, clipBounds, nudge, lengthWith, setFromPlayhead, steadyLink } = await import('../../studio/src/review/review-view.js');
type WindowInput = import('../src/editing/long-select.js').WindowInput;
type WindowProposal = import('../src/editing/long-select.js').WindowProposal;
type Steps = NonNullable<Parameters<typeof produce>[1]>['steps'];
type ShowView = import('../src/review/view.js').ShowView;

process.env.UPLOAD_POST_API_KEY = 'test-key';
const fake = new FakeUploadPost();
fake.users = [{ username: 'up-main', social_accounts: { tiktok: { id: 'tt-1', username: 'main_tt' }, youtube: { id: 'yt-1', username: 'MainYT' } } }];
forbidNetwork();

const good = { hook: 8, payoff: 8, clarity: 8, conflict: 8, premise: 8, coherent: 8, note: '' };
const plan = [
  { id: 'open', kind: 'conversation' as const, title: 'Hello', minutes: 10 },
  { id: 'draft-1', kind: 'challenge' as const, title: 'The $20 mystery draft', minutes: 25 },
  { id: 'talk', kind: 'conversation' as const, title: 'Is the AI a sore loser', minutes: 20 },
];

/** A synthetic show cut by the producer with stand-ins: two Shorts in the long conversation, and its segment videos. */
async function producedShow(id: string) {
  const s = await makeLongShow(projects, { sessionId: id, showId: `show-${id.slice(-4)}`, segments: plan });
  const chooser = {
    chooser: 'fake-model',
    choose: async (input: WindowInput): Promise<WindowProposal[]> => {
      if (input.segment.id !== 'talk' || ![2, 4].includes(input.window.n)) return [];
      return [{ title: input.window.n === 2 ? 'Does the samurai sword win???' : 'Is a fog machine a gift???', stake: 'Human vs AI', why: 'an argument', units: input.units.slice(0, 8).map((_, i) => i), review: good, post: true }];
    },
  };
  const steps: Steps = {
    hasModel: () => true,
    windowChooser: () => chooser,
    pick: async () => [],
    whole: async () => null,
    turns: async () => [],
    build: async (o) => ({ id: o.id, title: o.title, layout: 'speaker', cuts: o.beats, captions: [{ startSec: o.beats[0]!.startSec, endSec: o.beats[0]!.endSec, text: 'a line', speaker: 'creator' }], names: o.names }) as never,
    render: async (o) => {
      const out = path.join(o.projectDir, 'edits', o.edit.id);
      await fsp.mkdir(out, { recursive: true });
      await fsp.writeFile(path.join(out, 'speaker.mp4'), `producer video ${o.edit.id}`);
      return { file: path.join(out, 'speaker.mp4'), layout: 'speaker' as const };
    },
    renderSegment: async (o) => {
      await fsp.mkdir(o.outDir, { recursive: true });
      await fsp.writeFile(path.join(o.outDir, 'segment.mp4'), `segment ${o.candidate.segmentId} `.repeat(200));
      return { file: path.join(o.outDir, 'segment.mp4'), durationSec: o.candidate.durationSec };
    },
    episode: async () => {
      throw new Error('a long show has no single episode');
    },
    references: async () => new Set<string>(),
  };
  const made = await produce(s.sessionId, { steps, count: 3 });
  assert.equal(made.status, 'done', made.error);
  return s;
}

/** Stand-ins for the review's own build and render, recording what they were asked, and a lease the test holds. */
function work() {
  const calls = { build: [] as { id: string; beats: { startSec: number; endSec: number }[]; title: string; hook?: unknown; avatarDir: string }[], render: [] as string[], segments: [] as { outDir: string; pieces: { startSec: number; endSec: number }[]; chapters: { atSec: number; title: string }[] }[] };
  let release: () => void = () => undefined;
  let held = false;
  const lease = {
    hold() {
      held = true;
    },
    release() {
      held = false;
      release();
    },
  };
  let failBuild = false;
  setReviewDeps({
    free: (onWait) =>
      held
        ? new Promise<void>((resolve) => {
            onWait();
            release = resolve;
          })
        : Promise.resolve(),
    references: async () => named,
    build: async (o) => {
      if (failBuild) throw new Error('the transcript could not be read');
      calls.build.push({ id: o.id, beats: o.beats, title: o.title, hook: o.hook, avatarDir: o.avatarDir });
      // The build's plain faces, one per stretch, as autoedit's fallback gives when it has no art.
      return { id: o.id, title: o.title, layout: 'speaker', cuts: o.beats, captions: [], names: o.names, poses: o.beats.map((b) => ({ atSec: b.startSec, pose: 'smug' })) } as never;
    },
    render: async (o) => {
      calls.render.push(o.edit.id);
      const out = path.join(o.projectDir, 'edits', o.edit.id);
      await fsp.mkdir(out, { recursive: true });
      await fsp.writeFile(path.join(out, 'speaker.mp4'), `review video ${o.edit.id}`);
      return { file: path.join(out, 'speaker.mp4'), layout: 'speaker' as const };
    },
    renderSegment: async (o) => {
      calls.segments.push({ outDir: o.outDir, pieces: o.candidate.pieces, chapters: o.candidate.chapters });
      await fsp.mkdir(o.outDir, { recursive: true });
      await fsp.writeFile(path.join(o.outDir, 'segment.mp4'), 'reviewed segment');
      return { file: path.join(o.outDir, 'segment.mp4'), durationSec: o.candidate.durationSec };
    },
    log: () => undefined,
  });
  return {
    calls,
    lease,
    failing(on: boolean) {
      failBuild = on;
    },
  };
}
let named = new Set<string>();

const sha = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const view = async (sessionId: string) => (await showView(sessionId, 'tok'))!;
const clipOf = (v: ShowView, id: string) => v.clips.find((c) => c.entry.id === id)!;
const firstMoment = (v: ShowView) => v.clips.find((c) => c.entry.kind === 'moment' && c.entry.status === 'proposed')!;

test('new boundaries: kept as stretches inside them, the inner cuts as they were, and refused in plain words when they cannot be', () => {
  const spans = [
    { startSec: 10, endSec: 20 },
    { startSec: 25, endSec: 30 },
    { startSec: 40, endSec: 50 },
  ];
  assert.deepEqual(withBounds(spans, 8, 52), [
    { startSec: 8, endSec: 20 },
    { startSec: 25, endSec: 30 },
    { startSec: 40, endSec: 52 },
  ]);
  // A stretch wholly outside the new boundaries goes; the gap between the others stays cut.
  assert.deepEqual(withBounds(spans, 22, 45), [
    { startSec: 22, endSec: 30 },
    { startSec: 40, endSec: 45 },
  ]);
  // The studio shows the length the engine will keep, by the same rule.
  for (const [a, b] of [[8, 52], [22, 45], [12, 27], [0, 5]] as const) assert.equal(lengthWith(spans, { startSec: a, endSec: b }), withBounds(spans, a, b).reduce((n, s) => n + s.endSec - s.startSec, 0));
  assert.match(boundsProblem('moment', 30, 20, 100, [])!, /after the start/);
  assert.match(boundsProblem('moment', 10, 200, 100, withBounds(spans, 10, 200))!, /after the recording ends/);
  assert.match(boundsProblem('moment', 0, 99, 100, [{ startSec: 0, endSec: 99 }]) ?? '', /^$/, 'a 99 s Short is fine');
  assert.match(boundsProblem('moment', 0, 400, 1000, [{ startSec: 0, endSec: 400 }])!, /at most 180/);
  assert.match(boundsProblem('moment', 10, 11, 100, [{ startSec: 10, endSec: 11 }])!, /at least 3/);
  // The studio's side: nudging stays inside the recording and never crosses the other boundary.
  assert.deepEqual(nudge({ startSec: 10, endSec: 20 }, 'start', -15, 100), { startSec: 0, endSec: 20 });
  assert.deepEqual(nudge({ startSec: 10, endSec: 20 }, 'start', 30, 100), { startSec: 19.5, endSec: 20 });
  assert.deepEqual(nudge({ startSec: 10, endSec: 20 }, 'end', 500, 100), { startSec: 10, endSec: 100 });
  // Taking a boundary from the player says what it will do, and refuses a cut nobody meant rather than
  // quietly moving the other boundary.
  const b = { startSec: 581, endSec: 600 };
  assert.deepEqual(setFromPlayhead(b, [b], 'start', 590.2), { bounds: { startSec: 590.2, endSec: 600 } });
  assert.deepEqual(setFromPlayhead(b, [b], 'end', 590.2), { bounds: { startSec: 581, endSec: 590.2 } });
  assert.match((setFromPlayhead(b, [b], 'start', 605) as { why: string }).why, /after the end \(10:00\.0\)/);
  assert.match((setFromPlayhead(b, [b], 'end', 570) as { why: string }).why, /before the start \(9:41\.0\)/);
  assert.match((setFromPlayhead(b, [b], 'start', 599.5) as { why: string }).why, /under 1 s/);
  assert.match((setFromPlayhead(b, [b], 'end', 581.4) as { why: string }).why, /under 1 s/);
  assert.match((setFromPlayhead(b, [b], 'end', 600) as { why: string }).why, /already there/);
  assert.match((setFromPlayhead(b, [b], 'end', null) as { why: string }).why, /Play or seek/);
  // The length counts the producer's inner cuts: 18.5 s between the boundaries, but 0.9 s of it kept.
  assert.match((setFromPlayhead({ startSec: 10, endSec: 30 }, [{ startSec: 10, endSec: 12 }, { startSec: 29.6, endSec: 30 }], 'start', 11.5) as { why: string }).why, /under 1 s/);
});

test('a show in the review: its segments, chapters and clips, each Short playable, the segment videos by signed link, the source footage around a clip', async () => {
  resetReviewWork();
  work();
  const s = await producedShow('2026-12-04-20-00-00-rev001');
  await fsp.writeFile(path.join(s.dir, 'preview.mp4'), 'preview');
  const shows = await listShows();
  assert.deepEqual(shows.map((x) => x.sessionId), [s.sessionId]);
  assert.equal(shows[0]!.counts.proposed, 2);
  const v = await view(s.sessionId);
  assert.deepEqual(v.segments.map((x) => x.id), ['open', 'draft-1', 'talk']);
  assert.match(v.chapters.map((c) => `${c.clock} ${c.title}`).join('|'), /^0:00 Hello\|10:00 The \$20 mystery draft\|35:00 Is the AI a sore loser$/);
  const talk = v.segments.find((x) => x.id === 'talk')!;
  assert.match(talk.video!, /^\/review-media\/2026-12-04-20-00-00-rev001\/production\/long\/segments\/talk\/segment\.mp4\?e=\d+&s=/);
  const moment = firstMoment(v);
  assert.equal(moment.revisions.length, 1);
  assert.equal(moment.revisions[0]!.state, 'ready');
  assert.match(moment.revisions[0]!.url!, new RegExp(`^/media/${s.sessionId}/edits/${moment.entry.id}/speaker\\.mp4\\?`));
  assert.equal(moment.approveKey, `${s.sessionId}/${moment.entry.id}`);
  assert.equal(v.source!.kind, 'preview');
  assert.equal(moment.source!.fromSec, Math.round(Math.max(0, moment.entry.source.spans[0]!.startSec - 15) * 100) / 100);
  // A rendered segment video is approved as one video, `<session>/<clip>`, whatever its revision.
  const segment = clipOf(v, 'segment-talk');
  assert.equal(segment.approveKey, `${s.sessionId}/segment-talk`);
  assert.equal(segment.notApprovable, undefined);
  // The studio's choice of what to approve: only clips whose current revision is rendered and whose cut is
  // approved editorially, and only the destinations Joel ticked.
  const card = { key: moment.approveKey!, sessionId: s.sessionId, editId: moment.entry.id, captions: { caption: '', youtubeTitle: '', youtubeDescription: '' }, targets: [{ destinationId: 'main.tiktok', approvable: true }, { destinationId: 'main.youtube', approvable: false }] };
  const words = { [moment.entry.id]: { caption: 'cap', youtubeTitle: 'title', youtubeDescription: '' } };
  assert.deepEqual(reviewChoices(v.clips, [{ ...card, editorial: { state: 'waiting' } }] as unknown as ReviewCard[], { [moment.entry.id]: ['main.tiktok'] }, words), [], 'a cut not yet approved is not sent');
  const cards = [{ ...card, editorial: { state: 'approved' } }] as unknown as ReviewCard[];
  const items = reviewChoices(v.clips, cards, { [moment.entry.id]: ['main.tiktok', 'main.youtube'] }, words);
  assert.deepEqual(items, [{ sessionId: s.sessionId, editId: moment.entry.id, captions: { caption: 'cap', youtubeTitle: 'title', youtubeDescription: '' }, destinationIds: ['main.tiktok'] }]);
  assert.deepEqual(clipBounds(moment), { startSec: moment.revisions[0]!.startSec, endSec: moment.revisions[0]!.endSec });
});

test('adjusting a Short: a new revision beside the old, built and rendered only once the studio is free, then reverted and nothing lost', async () => {
  resetReviewWork();
  const w = work();
  named = new Set();
  const s = await producedShow('2026-12-04-20-00-00-rev002');
  const v = await view(s.sessionId);
  const moment = firstMoment(v);
  const id = moment.entry.id;
  const original = path.join(s.dir, 'edits', `${id}.json`);
  const originalVideo = path.join(s.dir, 'edits', id, 'speaker.mp4');
  const before = { decision: sha(original), video: sha(originalVideo) };
  const r1 = moment.revisions[0]!;

  // The producer forked this Short once already (a post named it): the review's revision must not land on that id.
  await fsp.mkdir(path.join(s.dir, 'edits', `${id}-r2`));
  // And a post names r3 (an id that is nowhere on disk): that one is skipped too.
  named = new Set([`${id}-r3`]);

  w.lease.hold();
  const record = await adjustClip({ sessionId: s.sessionId, clipId: id, startSec: r1.startSec - 2, endSec: r1.endSec + 1.5, note: 'keep his setup' });
  assert.equal(record.current, 2);
  const r2 = record.revisions[1]!;
  assert.equal(r2.editId, `${id}-r4`);
  assert.equal(r2.state, 'queued');
  assert.equal(r2.parent, 1);
  assert.ok(fs.existsSync(path.join(s.dir, 'edits', `${id}-r4`)), 'the id is claimed on disk straight away');
  // While the studio is busy, nothing is built and nothing rendered.
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(w.calls.build.length, 0);
  assert.equal(w.calls.render.length, 0);
  let mid = clipOf(await view(s.sessionId), id);
  assert.equal(mid.approveKey, null, 'a revision still waiting cannot be approved');
  assert.match(mid.notApprovable!, /waiting its turn/);

  w.lease.release();
  await settled();
  assert.deepEqual(w.calls.build.map((b) => b.id), [`${id}-r4`]);
  assert.equal(w.calls.build[0]!.beats[0]!.startSec, Math.round((r1.startSec - 2) * 100) / 100);
  assert.equal(w.calls.build[0]!.beats.at(-1)!.endSec, Math.round((r1.endSec + 1.5) * 100) / 100);
  assert.deepEqual(w.calls.render, [`${id}-r4`]);
  // The producer's decision and video are exactly as they were.
  assert.equal(sha(original), before.decision);
  assert.equal(sha(originalVideo), before.video);
  const ready = (await readClip(s.dir, id))!;
  assert.equal(ready.revisions[1]!.state, 'ready');
  assert.equal(ready.revisions[1]!.video, `edits/${id}-r4/speaker.mp4`);
  assert.ok(ready.revisions[1]!.stage!.outputs.length === 2 && ready.revisions[1]!.stage!.key);
  mid = clipOf(await view(s.sessionId), id);
  assert.equal(mid.approveKey, `${s.sessionId}/${id}-r4`);
  assert.equal(mid.revisions.length, 2);
  assert.ok(mid.revisions[1]!.current && mid.revisions[1]!.url);

  // Back to the producer's cut: a pointer moves, a line is written, nothing goes.
  const back = await revertClip({ sessionId: s.sessionId, clipId: id, n: 1 });
  assert.equal(back.current, 1);
  assert.deepEqual(back.history.map((h) => h.action), ['adjust', 'rendered', 'revert']);
  assert.ok(fs.existsSync(path.join(s.dir, 'edits', `${id}-r4.json`)) && fs.existsSync(path.join(s.dir, 'edits', `${id}-r4`, 'speaker.mp4')));
  assert.equal(clipOf(await view(s.sessionId), id).approveKey, `${s.sessionId}/${id}`);
  await assert.rejects(revertClip({ sessionId: s.sessionId, clipId: id, n: 1 }), /already the one in use/);

  // A third revision made from the second, while the first is current, keeps the second's inner cuts.
  const third = await adjustClip({ sessionId: s.sessionId, clipId: id, startSec: r1.startSec, endSec: r1.endSec + 1.5, from: 2 });
  await settled();
  assert.equal(third.revisions[2]!.editId, `${id}-r5`);
  assert.equal(third.revisions[2]!.parent, 2);
  assert.equal((await readClip(s.dir, id))!.revisions[2]!.state, 'ready');
  // The same boundaries again are refused rather than made twice.
  await assert.rejects(adjustClip({ sessionId: s.sessionId, clipId: id, startSec: r1.startSec, endSec: r1.endSec + 1.5 }), /already has/);
  await assert.rejects(adjustClip({ sessionId: s.sessionId, clipId: id, startSec: r1.startSec, endSec: r1.startSec + 400 }), /at most 180/);
  await assert.rejects(adjustClip({ sessionId: s.sessionId, clipId: '../x', startSec: 1, endSec: 9 }), /not a clip/);
  await assert.rejects(adjustClip({ sessionId: '..', clipId: id, startSec: 1, endSec: 9 }), /not a session/);
});

test('a revision that fails stays in the list with its reason, cannot be gone back to, and can be tried again', async () => {
  resetReviewWork();
  const w = work();
  named = new Set();
  const s = await producedShow('2026-12-04-20-00-00-rev003');
  const moment = firstMoment(await view(s.sessionId));
  const id = moment.entry.id;
  w.failing(true);
  await adjustClip({ sessionId: s.sessionId, clipId: id, startSec: moment.revisions[0]!.startSec + 1, endSec: moment.revisions[0]!.endSec });
  await settled();
  let record = (await readClip(s.dir, id))!;
  assert.equal(record.revisions[1]!.state, 'failed');
  assert.match(record.revisions[1]!.error!, /transcript could not be read/);
  const shown = clipOf(await view(s.sessionId), id);
  assert.match(shown.notApprovable!, /could not be made/);
  await revertClip({ sessionId: s.sessionId, clipId: id, n: 1 });
  await assert.rejects(revertClip({ sessionId: s.sessionId, clipId: id, n: 2 }), /nothing to go back to/);
  w.failing(false);
  await retryRevision({ sessionId: s.sessionId, clipId: id, n: 2 });
  await settled();
  record = (await readClip(s.dir, id))!;
  assert.equal(record.revisions[1]!.state, 'ready');
  assert.equal(record.current, 1, 'trying again does not move the clip off the revision Joel went back to');
  assert.deepEqual(record.history.map((h) => h.action), ['adjust', 'failed', 'revert', 'requeued', 'rendered']);
});

test('a segment trimmed: rendered into a folder of its own with the chapters moved, the producer\'s video untouched', async () => {
  resetReviewWork();
  const w = work();
  named = new Set();
  const s = await producedShow('2026-12-04-20-00-00-rev004');
  const segment = clipOf(await view(s.sessionId), 'segment-talk');
  const producerVideo = path.join(s.dir, 'production', 'long', 'segments', 'talk', 'segment.mp4');
  const before = sha(producerVideo);
  const r1 = segment.revisions[0]!;
  const record = await adjustClip({ sessionId: s.sessionId, clipId: 'segment-talk', startSec: r1.startSec + 30, endSec: r1.endSec - 60 });
  await settled();
  assert.equal(record.revisions[1]!.editId, 'production/review/segments/segment-talk-r2');
  assert.equal(w.calls.segments.length, 1);
  assert.equal(w.calls.segments[0]!.outDir, path.join(s.dir, 'production', 'review', 'segments', 'segment-talk-r2'));
  assert.equal(w.calls.segments[0]!.pieces[0]!.startSec, Math.round((r1.startSec + 30) * 100) / 100);
  assert.equal(sha(producerVideo), before);
  // Each chapter is where it was in the recording: on the new clock, 30 s earlier, and the first opens it.
  const old = (JSON.parse(await fsp.readFile(path.join(s.dir, 'production', 'long', 'segments.json'), 'utf8')) as { id: string; chapters: { atSec: number; title: string }[] }[]).find((x) => x.id === 'segment-talk')!.chapters;
  const got = w.calls.segments[0]!.chapters;
  assert.equal(got[0]!.atSec, 0);
  for (const c of got.slice(1)) assert.equal(c.atSec, Math.round((old.find((o) => o.title === c.title)!.atSec - 30) * 100) / 100, c.title);
  const shown = clipOf(await view(s.sessionId), 'segment-talk');
  assert.match(shown.revisions[1]!.url!, /^\/review-media\/.+\/production\/review\/segments\/segment-talk-r2\/segment\.mp4\?/);
});

test('a restart picks up what was queued, and it still waits for the studio', async () => {
  resetReviewWork();
  const w = work();
  named = new Set();
  const s = await producedShow('2026-12-04-20-00-00-rev005');
  const moment = firstMoment(await view(s.sessionId));
  w.lease.hold();
  await adjustClip({ sessionId: s.sessionId, clipId: moment.entry.id, startSec: moment.revisions[0]!.startSec, endSec: moment.revisions[0]!.endSec + 2 });
  // The engine stops with it queued.
  resetReviewWork();
  const again = work();
  again.lease.hold();
  assert.equal(await resumeReview(), 1);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(again.calls.build.length, 0);
  again.lease.release();
  await settled();
  assert.equal(again.calls.render.length, 1);
  assert.equal((await readClip(s.dir, moment.entry.id))!.revisions[1]!.state, 'ready');
  assert.equal(await resumeReview(), 0, 'once per process');
});

test('through the routes: the review reads and changes, segment videos by signed link with range requests, and a revision approved the way the Publishing tab approves it', async () => {
  resetReviewWork();
  work();
  named = new Set();
  const s = await producedShow('2026-12-04-20-00-00-rev006');
  const guard = { token: 'tok', tooMany: () => false, refuse: () => null } as unknown as Parameters<typeof handleReview>[3];
  const deps = { doFetch: fake.fetch, apiKey: () => 'test-key', now: Date.now };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const go = url.pathname.startsWith('/review-media/') ? sendReviewMedia(req, res, url, guard).then(() => true) : handleReview(req, res, url, guard).then((done) => done || handlePublishing(req, res, url, guard, deps));
    go.then((answered) => {
      if (!answered) res.writeHead(404).end();
    }).catch((err: Error & { status?: number }) => {
      res.writeHead(err.status ?? 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = <T>(route: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T; headers: http.IncomingHttpHeaders }> =>
    new Promise((resolve, reject) => {
      const req = http.request(`${base}${route}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => {
          let parsed: unknown = text;
          try {
            parsed = JSON.parse(text || '{}');
          } catch {
            // A video's bytes.
          }
          resolve({ status: res.statusCode!, body: parsed as T, headers: res.headers });
        });
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });

  const shown = await call<ShowView>(`/api/review/show?session=${s.sessionId}`);
  assert.equal(shown.status, 200);
  const talk = shown.body.segments.find((x) => x.id === 'talk')!;
  const part = await call<string>(talk.video!, undefined, { range: 'bytes=0-9' });
  assert.equal(part.status, 206);
  assert.equal(part.headers['content-range']?.startsWith('bytes 0-9/'), true);
  assert.equal(part.body, 'segment ta');
  const forged = talk.video!.replace(/s=[^&]+/, 's=forged');
  assert.equal((await call(forged)).status, 403);
  const elsewhere = reviewMediaLink('tok', s.sessionId, 'timeline.json');
  assert.equal((await call(elsewhere)).status, 403, 'only segment videos are served');
  assert.equal((await call('/api/review/show?session=..')).status, 404);

  const moment = firstMoment(shown.body);
  const adjusted = await call<{ current: number }>('/api/review/adjust', { sessionId: s.sessionId, clipId: moment.entry.id, startSec: moment.revisions[0]!.startSec - 1, endSec: moment.revisions[0]!.endSec });
  assert.equal(adjusted.status, 200);
  await settled();
  const after1 = await call<ShowView>(`/api/review/show?session=${s.sessionId}`);
  const clip = clipOf(after1.body, moment.entry.id);
  assert.equal(clip.approveKey, `${s.sessionId}/${moment.entry.id}-r2`);

  // The Publishing tab's own list has the revision as a card, and approving it goes to the outbox under its own key.
  const before = (await call<ReviewCard[]>('/api/publishing/review')).body.find((c) => c.key === clip.approveKey)!;
  assert.ok(before, 'the revision is a card in the Publishing review');
  assert.equal(before.editorial.state, 'waiting');
  assert.equal(before.section, 'shorts', 'a trim of a clip the editor picked is reviewed with the Shorts');
  // First the editorial approval (the cut is good), which sends nothing; then the destinations.
  const sentBefore = fake.sent.length;
  const ed = await call<{ state: string; via: string }>('/api/publishing/editorial', { sessionId: s.sessionId, editId: `${moment.entry.id}-r2`, approved: true });
  assert.equal(ed.status, 200, JSON.stringify(ed.body));
  assert.equal(ed.body.state, 'approved');
  assert.equal(fake.sent.length, sentBefore, 'approving the cut made no request');
  const cards = (await call<ReviewCard[]>('/api/publishing/review')).body;
  const card = cards.find((c) => c.key === clip.approveKey)!;
  assert.equal(card.editorial.state, 'approved');
  const items = reviewChoices(after1.body.clips, cards, { [moment.entry.id]: card.targets.filter((t) => t.approvable).map((t) => t.destinationId) }, { [moment.entry.id]: { caption: 'is a fog machine a gift #ai', youtubeTitle: 'Is a fog machine a gift???', youtubeDescription: '' } });
  assert.equal(items.length, 1);
  assert.equal(items[0]!.editId, `${moment.entry.id}-r2`);
  const approved = await call<{ results: ApprovalResult[] }>('/api/publishing/approve', { items });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.ok(approved.body.results.length >= 1 && approved.body.results.every((r) => r.key === clip.approveKey && r.ok), JSON.stringify(approved.body.results));
  // A post now names r2: going back and trimming again never reuses it, and the posted files are as they were.
  const postedVideo = sha(path.join(s.dir, 'edits', `${moment.entry.id}-r2`, 'speaker.mp4'));
  setReviewDeps({ references: async () => (await (await import('../src/editing/references.js')).referencedEdits(projects, s.sessionId)).edits });
  await call('/api/review/revert', { sessionId: s.sessionId, clipId: moment.entry.id, n: 1 });
  const third = await call<{ revisions: { editId: string }[] }>('/api/review/adjust', { sessionId: s.sessionId, clipId: moment.entry.id, startSec: moment.revisions[0]!.startSec - 3, endSec: moment.revisions[0]!.endSec });
  await settled();
  assert.equal(third.body.revisions[2]!.editId, `${moment.entry.id}-r3`);
  assert.equal(sha(path.join(s.dir, 'edits', `${moment.entry.id}-r2`, 'speaker.mp4')), postedVideo);
  // Approving is not posting by itself of anything else: the queue of the show is as the producer left it.
  assert.equal((await queueOf(s.dir))!.entries.find((e) => e.id === moment.entry.id)!.lineage.editId, moment.entry.id);

  // A segment video: its own section, offered only where long videos go, approved, then sent at the long-video time.
  const segKey = `${s.sessionId}/segment-talk`;
  const segCard = (await call<ReviewCard[]>('/api/publishing/review')).body.find((c) => c.key === segKey)!;
  assert.ok(segCard, 'the segment video is a card');
  assert.equal(segCard.section, 'segments');
  assert.equal(segCard.kind, 'segment');
  const segTargets = segCard.targets.filter((t) => !t.other);
  assert.ok(segTargets.filter((t) => t.approvable).every((t) => t.platform === 'youtube'), JSON.stringify(segTargets));
  const segYoutube = segTargets.find((t) => t.platform === 'youtube' && t.approvable)!;
  assert.ok(segYoutube, JSON.stringify(segTargets));
  assert.ok(!segTargets.find((t) => t.platform === 'tiktok')!.approvable, 'TikTok takes no segment videos');
  {
    const refused = await call<{ results: ApprovalResult[] }>('/api/publishing/approve', { items: [{ sessionId: s.sessionId, editId: 'segment-talk', captions: { caption: 'Talk', youtubeTitle: 'Is the AI a sore loser', youtubeDescription: 'The talk.' }, destinationIds: [segYoutube.destinationId] }] });
    assert.ok(!refused.body.results[0]!.ok && /Approve the cut first/.test(refused.body.results[0]!.detail));
    await call('/api/publishing/editorial', { sessionId: s.sessionId, editId: 'segment-talk', approved: true });
    const uploads = fake.uploads.length;
    const sent = await call<{ results: ApprovalResult[] }>('/api/publishing/approve', { items: [{ sessionId: s.sessionId, editId: 'segment-talk', captions: { caption: 'Talk', youtubeTitle: 'Is the AI a sore loser', youtubeDescription: 'The talk.' }, destinationIds: [segYoutube.destinationId] }] });
    assert.ok(sent.body.results.every((r) => r.ok), JSON.stringify(sent.body.results));
    const up = fake.uploads.slice(uploads);
    assert.deepEqual(up.map((u) => u.fields['platform[]']![0]), ['youtube']);
    assert.equal(up[0]!.fields.youtube_title![0], 'Is the AI a sore loser');
  }
});

test('reading the show again while a revision renders hands out the same links, so neither player reloads', async () => {
  resetReviewWork();
  const w = work();
  named = new Set();
  const s = await producedShow('2026-12-04-20-00-00-rev007');
  await fsp.writeFile(path.join(s.dir, 'preview.mp4'), 'preview');
  const moment = firstMoment(await view(s.sessionId));
  w.lease.hold();
  await adjustClip({ sessionId: s.sessionId, clipId: moment.entry.id, startSec: moment.revisions[0]!.startSec, endSec: moment.revisions[0]!.endSec + 2 });
  const hour = signedAt(Date.now()) + 3600_000;
  const links = (v: ShowView) => [v.source!.url, ...v.clips.flatMap((c) => c.revisions.map((r) => r.url)), ...v.segments.map((x) => x.video)];
  const a = (await showView(s.sessionId, 'tok', hour + 5_000))!;
  const b = (await showView(s.sessionId, 'tok', hour + 4_000 + 50 * 60_000))!;
  assert.ok(links(a).filter(Boolean).length >= 4);
  assert.deepEqual(links(b), links(a), 'polled within the hour: the same links');
  const c = (await showView(s.sessionId, 'tok', hour + 3600_000 + 1_000))!;
  assert.notEqual(c.source!.url, a.source!.url);
  // Over the hour the studio keeps the link it has while it has more than half an hour left.
  assert.equal(steadyLink(a.source!.url, c.source!.url, hour + 3600_000 + 1_000), a.source!.url);
  assert.equal(steadyLink(a.source!.url, c.source!.url, hour + 6 * 3600_000 - 10 * 60_000), c.source!.url, 'near its end the fresh one is taken');
  assert.equal(steadyLink(a.source!.url, links(a)[1] ?? null), links(a)[1] ?? null, 'another file: the new link');
  w.lease.release();
  await settled();
});

test('a trim asks no model for faces and paints nothing unless switched on: the faces come from the revision before', async () => {
  // Pure: faces carried by time; a new turn takes the face in effect, one before them all keeps the plain face.
  assert.deepEqual(
    carryFaces([{ atSec: 9, pose: 'smug' }, { atSec: 10, pose: 'smug' }, { atSec: 14, pose: 'smug' }, { atSec: 30, pose: 'smug' }], [{ atSec: 10, pose: 'shocked' }, { atSec: 12, pose: 'gleeful' }, { atSec: 20, pose: 'deadpan' }]),
    [{ atSec: 9, pose: 'smug' }, { atSec: 10, pose: 'shocked' }, { atSec: 14, pose: 'gleeful' }, { atSec: 30, pose: 'deadpan' }],
  );
  resetReviewWork();
  const w = work();
  named = new Set();
  const s = await producedShow('2026-12-04-20-00-00-rev008');
  const moment = firstMoment(await view(s.sessionId));
  const id = moment.entry.id;
  const producerEdit = path.join(s.dir, 'edits', `${id}.json`);
  const r1 = moment.revisions[0]!;
  const edit = JSON.parse(await fsp.readFile(producerEdit, 'utf8'));
  await fsp.writeFile(producerEdit, JSON.stringify({ ...edit, poses: [{ atSec: r1.startSec, pose: 'gleeful' }] }));
  await adjustClip({ sessionId: s.sessionId, clipId: id, startSec: r1.startSec, endSec: r1.endSec + 2 });
  await settled();
  assert.deepEqual(posesIn(w.calls.build[0]!.avatarDir), [], 'the build is given no faces to ask a model about');
  const made = JSON.parse(await fsp.readFile(path.join(s.dir, 'edits', `${id}-r2.json`), 'utf8'));
  assert.ok(made.poses.length && made.poses.every((p: { pose: string }) => p.pose === 'gleeful'), 'the producer\'s faces carried over');

  // A build-off whose pictures were never painted: refused with the reason, nothing built.
  setReviewDeps({ wouldPaint: () => true });
  await adjustClip({ sessionId: s.sessionId, clipId: id, startSec: r1.startSec, endSec: r1.endSec + 3 });
  await settled();
  const record = (await readClip(s.dir, id))!;
  assert.equal(record.revisions[2]!.state, 'failed');
  assert.match(record.revisions[2]!.error!, /YAPPED_REVIEW_PAINT=on/);
  assert.equal(w.calls.build.length, 1);
  process.env.YAPPED_REVIEW_PAINT = 'on';
  try {
    await retryRevision({ sessionId: s.sessionId, clipId: id, n: 3 });
    await settled();
    assert.equal((await readClip(s.dir, id))!.revisions[2]!.state, 'ready', 'switched on, it is made');
  } finally {
    delete process.env.YAPPED_REVIEW_PAINT;
  }
});

test('a revision made from one still waiting or failed takes the hook and names from the nearest built revision up its line', async () => {
  resetReviewWork();
  const w = work();
  named = new Set();
  const s = await producedShow('2026-12-04-20-00-00-rev009');
  const moment = firstMoment(await view(s.sessionId));
  const id = moment.entry.id;
  const producerEdit = path.join(s.dir, 'edits', `${id}.json`);
  const edit = JSON.parse(await fsp.readFile(producerEdit, 'utf8'));
  const hook = { text: 'WHO WINS THE SWORD', sub: 'Human vs AI' };
  await fsp.writeFile(producerEdit, JSON.stringify({ ...edit, hook, names: { creator: 'Joel', cohost: 'Gremlin' } }));
  const r1 = moment.revisions[0]!;
  w.failing(true);
  await adjustClip({ sessionId: s.sessionId, clipId: id, startSec: r1.startSec + 1, endSec: r1.endSec });
  await settled();
  assert.equal((await readClip(s.dir, id))!.revisions[1]!.state, 'failed');
  w.failing(false);
  await adjustClip({ sessionId: s.sessionId, clipId: id, startSec: r1.startSec + 1, endSec: r1.endSec + 2, from: 2 });
  await settled();
  const built = w.calls.build.find((b) => b.id === `${id}-r3`)!;
  assert.deepEqual(built.hook, hook);
  const made = JSON.parse(await fsp.readFile(path.join(s.dir, 'edits', `${id}-r3.json`), 'utf8'));
  assert.deepEqual(made.names, { creator: 'Joel', cohost: 'Gremlin' });
});

test('a segment trimmed past a gap keeps its chapters where they are in the recording', () => {
  const pieces = [{ startSec: 1982, endSec: 2500 }, { startSec: 2600, endSec: 3179 }];
  assert.equal(onVideoClock(2700, pieces), 618);
  assert.equal(onSessionClock(618, pieces), 2700);
  assert.equal(onSessionClock(518, pieces), 2600, 'a join is the start of the next piece');
  const moved = movedChapters([{ atSec: 0, title: 'Open' }, { atSec: 300, title: 'Early' }, { atSec: 618, title: 'Later' }, { atSec: 1090, title: 'Past the end' }], pieces, [{ startSec: 2610, endSec: 3000 }]);
  assert.deepEqual(moved, [{ atSec: 0, title: 'Open' }, { atSec: 0, title: 'Early' }, { atSec: 90, title: 'Later' }]);
  // Trimmed inside the first piece, the gap stays skipped.
  assert.deepEqual(movedChapters([{ atSec: 618, title: 'Later' }], pieces, [{ startSec: 2000, endSec: 2500 }, { startSec: 2600, endSec: 3179 }]), [{ atSec: 600, title: 'Later' }]);
});

test('a synthetic long show gets one session id per length, one the engine would make, and refuses a length it would have to round', () => {
  const ids = [1, 1.25, 1.3, 1.5, 3].map(longShowSessionId);
  assert.deepEqual(ids, ['2026-12-04-20-00-00-a10060', '2026-12-04-20-00-00-a10075', '2026-12-04-20-00-00-a10078', '2026-12-04-20-00-00-a10090', '2026-12-04-20-00-00-a10180']);
  assert.equal(new Set(ids).size, ids.length, 'no two lengths share a folder');
  for (const id of ids) {
    assert.match(id, /^\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d-[0-9a-f]{6}$/);
    assert.equal(showBegunAt(id), new Date(2026, 11, 4, 20, 0, 0).getTime());
  }
  for (const bad of [1.001, 0, -1, Number.NaN, 200]) assert.throws(() => longShowSessionId(bad), /whole number of minutes/);
});
