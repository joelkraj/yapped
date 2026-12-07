import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Cut } from '@yapped/shared';

// The high bar for a moment of its own, and what happens below it (2026-12-07, Joel: "Don't offer below-bar
// picks"; "the banter or specific part of the game can make solo edits if it is absolutely a great clip").
// produce() reads where the projects are when it is loaded, so the temporary folder is set first.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-bar-'));
process.env.YAPPED_PROJECTS = root;
const { produce } = await import('../src/produce.js');
const { listShorts } = await import('../src/shorts.js');
const { soloVerdict, whyNotGreat, missingContext, GREAT_HOOK, GREAT_PAYOFF, GREAT_MEAN, MARKED_MIN } = await import('../src/render/moments.js');
type Steps = NonNullable<Parameters<typeof produce>[1]>['steps'];
type Moment = Awaited<ReturnType<typeof import('../src/render/moments.js').pickMoments>>[number];
type Unit = import('../src/render/moments.js').Unit;

const marks = (hook: number, payoff: number, clarity = 8, conflict = 8) => ({ hook, payoff, clarity, conflict, note: 'n' });
const moment = (id: string, beats: Cut[], review?: ReturnType<typeof marks>, extra: Partial<Moment> = {}): Moment => ({ id, title: id, stake: '', why: 'because', units: [], beats, post: true, ...(review ? { review } : {}), ...extra });

test('the bar is 8 for hook and payoff and 7.5 for the mean, or 7 and 7 when the creator marked it', () => {
  assert.deepEqual([GREAT_HOOK, GREAT_PAYOFF, GREAT_MEAN, MARKED_MIN], [8, 8, 7.5, 7]);
  // 8 and 8 with a mean of 7.5 is offered.
  assert.equal(whyNotGreat(moment('a', [], marks(8, 8, 7, 7))), null);
  // 8 and 7 is held, and says why.
  assert.match(whyNotGreat(moment('b', [], marks(8, 7)))!, /hook 8 and payoff 7: a solo moment needs 8 and 8/);
  // 8 and 8 with a mean under 7.5 is held.
  assert.match(whyNotGreat(moment('c', [], marks(8, 8, 6, 7)))!, /mean .* is 7\.3: a solo moment needs 7\.5/);
  // Marked while recording, 7 and 7 is enough.
  assert.equal(whyNotGreat(moment('d', [], marks(7, 7, 7, 7), { marked: 1 })), null);
  assert.match(whyNotGreat(moment('e', [], marks(7, 6, 7, 7), { marked: 1 }))!, /hook 7 and payoff 6: a solo moment needs 8 and 8, or 7 and 7 when the creator marked it/);
  // Under today's release gate it is held whatever its hook: the reviewer would not post it.
  assert.match(whyNotGreat(moment('f', [], marks(9, 9), { post: false }))!, /would not post it/);
  // No marks at all (the November picks) is held.
  assert.match(whyNotGreat(moment('g', []))!, /no reviewer marks/);
});

const unit = (speaker: Unit['speaker'], startSec: number, endSec: number, text: string): Unit => ({ speaker, startSec, endSec, text });

test('a great moment is held when it needs more than three minutes with its context, opens on an answer to a missing question, or copies a game Short', () => {
  const units = [unit('cohost', 0, 2, 'Am I Thanos?'), unit('creator', 2.5, 3, 'No.'), unit('cohost', 3.5, 6, 'Then I am Black Widow.'), unit('creator', 7, 12, 'You are not even close, buddy.'), unit('creator', 40, 45, 'Something else entirely.')];
  const great = marks(9, 9);
  // Standing with its context, within three minutes, and not in a game Short: offered.
  assert.deepEqual(soloVerdict(moment('ok', [{ startSec: 0, endSec: 12 }], great), units, [{ title: 'The whole game', beats: [{ startSec: 30, endSec: 50 }] }]), { offered: true });
  // It plays over 175 s with what it needs: held, not cut short.
  const long = soloVerdict(moment('long', [{ startSec: 0, endSec: 12 }], great, { context: { restored: [], opened: [], playedSec: 190, tooLong: true } }), units, []);
  assert.equal(long.offered, false);
  assert.match((long as { why: string }).why, /does not stand within three minutes with the context it needs/);
  // It opens on "No." with "Am I Thanos?" left out.
  assert.match(missingContext(moment('bare', [{ startSec: 2.4, endSec: 12 }]), units)!, /answer to a question it leaves out \("Am I Thanos\?"\)/);
  assert.match((soloVerdict(moment('bare', [{ startSec: 2.4, endSec: 12 }], great), units, []) as { why: string }).why, /question it leaves out/);
  // 80% or more of it inside an offered game Short: a near-copy, held. A solo edit of a part of a game it overlaps less is offered.
  const copy = soloVerdict(moment('copy', [{ startSec: 0, endSec: 12 }], great), units, [{ title: 'The whole game', beats: [{ startSec: 0, endSec: 10 }] }]);
  assert.match((copy as { why: string }).why, /mostly the same stretch as "The whole game"/);
  assert.equal(soloVerdict(moment('part', [{ startSec: 0, endSec: 12 }], great), units, [{ title: 'The whole game', beats: [{ startSec: 6, endSec: 30 }] }]).offered, true);
  // A reader's line just before it, left out, is missing context too.
  const read = [unit('producer', 0, 3, 'Item three: a lasagne.'), unit('creator', 5, 6, 'Two dollars.')];
  assert.match(missingContext(moment('react', [{ startSec: 4.5, endSec: 6.5 }]), read)!, /reader's line it leaves out/);
  assert.equal(missingContext(moment('read', [{ startSec: 0, endSec: 6.5 }]), read), null);
});

let n = 0;
async function session(): Promise<{ id: string; dir: string }> {
  const id = `2026-12-07-10-00-0${n}-bar0${n++}`;
  const dir = path.join(root, id);
  for (const sub of ['tracks', 'events', 'edits']) await fsp.mkdir(path.join(dir, sub), { recursive: true });
  await fsp.writeFile(path.join(dir, 'timeline.json'), JSON.stringify({ durationSec: 120, tracks: [{ id: 'creator-mic', file: 'tracks/creator-mic.wav', offsetSec: 0 }, { id: 'cohost-voice', file: 'tracks/cohost-voice.wav', offsetSec: 0 }], events: 'events/session.jsonl' }));
  await fsp.writeFile(path.join(dir, 'tracks', 'creator-mic.wav'), 'mic');
  await fsp.writeFile(path.join(dir, 'tracks', 'cohost-voice.wav'), 'voice');
  await fsp.writeFile(path.join(dir, 'events', 'session.jsonl'), '{"t":0,"type":"game"}\n');
  await fsp.writeFile(path.join(dir, 'events', 'words.json'), '[{"speaker":"creator","startSec":1,"endSec":2,"text":"hi"}]');
  return { id, dir };
}

function fakes(picks: () => Moment[], opts: { rejects?: (id: string) => boolean } = {}) {
  const calls = { build: [] as string[], render: [] as string[] };
  const refs = new Set<string>();
  const steps: Steps = {
    hasModel: () => true,
    pick: async () => picks(),
    whole: async () => moment('whole-game', [{ startSec: 80, endSec: 118 }], undefined, { whole: true, complete: true }),
    turns: async () => [],
    build: async (o) => {
      calls.build.push(o.id);
      const rejects = opts.rejects?.(o.id) ?? false;
      return { id: o.id, title: o.title, layout: 'speaker', cuts: o.beats, captions: [], ...(rejects ? { evidence: { rejects: true, technical: ['the creator cannot be heard under the captions'] } } : {}) } as unknown as Awaited<ReturnType<NonNullable<Steps>['build'] & {}>>;
    },
    render: async (o) => {
      calls.render.push(o.edit.id);
      const out = path.join(o.projectDir, 'edits', o.edit.id);
      await fsp.mkdir(out, { recursive: true });
      await fsp.writeFile(path.join(out, 'speaker.mp4'), `video of ${o.edit.id}`);
      return { file: path.join(out, 'speaker.mp4'), layout: 'speaker' as const };
    },
    episode: async () => {
      throw new Error('not in this test');
    },
    references: async () => refs,
  };
  return { steps, calls, refs };
}

test('a pick below the bar is held: never built or rendered, ranked after the game and kept in the record with its reason, and not listed', async () => {
  const { id, dir } = await session();
  const run = fakes(() => [moment('great', [{ startSec: 10, endSec: 30 }], marks(9, 9)), moment('fine', [{ startSec: 40, endSec: 60 }], marks(8, 7))]);
  const got = await produce(id, { steps: run.steps });
  assert.equal(got.status, 'done', got.error);
  // The game first, then the great moment; the held one last, with why.
  assert.deepEqual(got.shorts.map((s) => [s.id, s.rank, !!s.held, s.rendered]), [['whole-game', 1, false, true], ['great', 2, false, true], ['fine', 3, true, false]]);
  assert.ok(got.shorts[2]!.belowBar);
  assert.match(got.shorts[2]!.why, /hook 8 and payoff 7/);
  assert.deepEqual(run.calls.build.sort(), ['great', 'whole-game']);
  assert.deepEqual(run.calls.render.sort(), ['great', 'whole-game']);
  assert.ok(!fs.existsSync(path.join(dir, 'edits', 'fine.json')));
  assert.match(got.step, /2 Shorts ready, 1 held below the bar/);
  const listed = (await listShorts('k', root)).filter((v) => v.sessionId === id).map((v) => v.id);
  assert.deepEqual(listed.sort(), ['great', 'whole-game']);
});

test('a session whose picks are all held offers the game alone, and with no game says nothing was offered', async () => {
  const { id } = await session();
  const run = fakes(() => [moment('meh', [{ startSec: 10, endSec: 30 }], marks(6, 7))]);
  run.steps!.whole = async () => null;
  const got = await produce(id, { steps: run.steps });
  assert.equal(got.status, 'done', got.error);
  assert.deepEqual(run.calls.build, []);
  assert.match(got.step, /No Shorts offered: 1 picked moment was held below the bar/);
});

test('a Short with a technical fault is held once built and is not rendered; its edit stays as the record', async () => {
  const { id, dir } = await session();
  const run = fakes(() => [moment('great', [{ startSec: 10, endSec: 30 }], marks(9, 9))], { rejects: (edit) => edit === 'great' });
  const got = await produce(id, { steps: run.steps });
  const short = got.shorts.find((s) => s.id === 'great')!;
  assert.ok(short.held && short.belowBar && !short.rendered);
  assert.match(short.why, /technical fault.*cannot be heard/);
  assert.deepEqual(run.calls.render, ['whole-game']);
  assert.ok(fs.existsSync(path.join(dir, 'edits', 'great.json')));
  // And the game itself, faulty, is held the same way.
  const { id: id2 } = await session();
  const run2 = fakes(() => [], { rejects: (edit) => edit === 'whole-game' });
  const got2 = await produce(id2, { steps: run2.steps });
  assert.ok(got2.shorts[0]!.held && !got2.shorts[0]!.rendered);
  assert.deepEqual(run2.calls.render, []);
});

test('a below-bar edit rendered before is put aside, not deleted, unless a post names it', async () => {
  const { id, dir } = await session();
  let review = marks(9, 9);
  const run1 = fakes(() => [moment('solo', [{ startSec: 10, endSec: 30 }], review), moment('other', [{ startSec: 40, endSec: 60 }], review)]);
  await produce(id, { steps: run1.steps });
  assert.ok(fs.existsSync(path.join(dir, 'edits', 'solo', 'speaker.mp4')));
  // Cut again: this time the reviewer's marks (stored with the picks) are under the bar.
  review = marks(7, 7);
  const run2 = fakes(() => [moment('solo', [{ startSec: 10, endSec: 30 }], review), moment('other', [{ startSec: 40, endSec: 60 }], review)]);
  run2.refs.add('other');
  const got = await produce(id, { steps: run2.steps, fresh: true });
  assert.ok(got.shorts.find((s) => s.id === 'solo')!.held);
  assert.ok(!fs.existsSync(path.join(dir, 'edits', 'solo.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'edits', 'solo')));
  const aside = await fsp.readdir(path.join(dir, 'production', 'superseded'));
  assert.ok(aside.some((name) => name.startsWith('solo-')), aside.join(', '));
  // The one a post names stays where it is, and still is not listed.
  assert.ok(fs.existsSync(path.join(dir, 'edits', 'other', 'speaker.mp4')));
  const listed = (await listShorts('k', root)).filter((v) => v.sessionId === id).map((v) => v.id);
  assert.deepEqual(listed, ['whole-game']);
});

test('an old fast cut, or a whole game now made in parts, is put aside when this run does not make it', async () => {
  const { id, dir } = await session();
  const run1 = fakes(() => []);
  run1.steps!.whole = async () => [moment('whole-game', [{ startSec: 0, endSec: 100 }], undefined, { whole: true }), moment('whole-game-tight', [{ startSec: 0, endSec: 60 }], undefined, { whole: true })] as never;
  await produce(id, { steps: run1.steps });
  assert.ok(fs.existsSync(path.join(dir, 'edits', 'whole-game-tight.json')));
  const run2 = fakes(() => []);
  run2.steps!.whole = async () => [moment('whole-game-p1', [{ startSec: 0, endSec: 50 }], undefined, { whole: true, part: 1, parts: 2 }), moment('whole-game-p2', [{ startSec: 50, endSec: 100 }], undefined, { whole: true, part: 2, parts: 2 })];
  const got = await produce(id, { steps: run2.steps, fresh: true });
  assert.deepEqual(got.shorts.map((s) => [s.id, s.part]), [['whole-game-p1', 1], ['whole-game-p2', 2]]);
  assert.ok(!fs.existsSync(path.join(dir, 'edits', 'whole-game-tight.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'edits', 'whole-game.json')));
  const listed = (await listShorts('k', root)).filter((v) => v.sessionId === id);
  assert.deepEqual(listed.map((v) => [v.id, v.part, v.parts]).sort(), [['whole-game-p1', 1, 2], ['whole-game-p2', 2, 2]]);
});

test('the listing keeps out a Short an older record put below the bar, even with its video on disk', async () => {
  const { id, dir } = await session();
  for (const edit of ['kept', 'doubted']) {
    await fsp.writeFile(path.join(dir, 'edits', `${edit}.json`), JSON.stringify({ title: edit, cuts: [{ startSec: 0, endSec: 5 }] }));
    await fsp.mkdir(path.join(dir, 'edits', edit), { recursive: true });
    await fsp.writeFile(path.join(dir, 'edits', edit, 'speaker.mp4'), 'v');
  }
  await fsp.writeFile(path.join(dir, 'produce.json'), JSON.stringify({ status: 'done', shorts: [{ id: 'kept', rank: 1, score: 8 }, { id: 'doubted', rank: 2, score: 5, belowBar: true, why: 'weak' }] }));
  const listed = (await listShorts('k', root)).filter((v) => v.sessionId === id);
  assert.deepEqual(listed.map((v) => v.id), ['kept']);
  assert.equal(listed[0]!.belowBar, undefined);
});

test('a whole-game step that fails puts nothing aside: the game Short made before stays listed', async () => {
  // (2026-12-07 review: a failure of the whole-game step left no candidates, and every game Short of the
  // last run was put aside as "no longer made", so the game dropped out of the feed until a good run.)
  const { id, dir } = await session();
  const run1 = fakes(() => []);
  await produce(id, { steps: run1.steps });
  assert.ok(fs.existsSync(path.join(dir, 'edits', 'whole-game', 'speaker.mp4')));
  for (const failing of ['whole', 'turns'] as const) {
    const run2 = fakes(() => []);
    run2.steps!.whole = failing === 'whole' ? async () => { throw new Error('the deck could not be read'); } : async () => null;
    if (failing === 'turns') run2.steps!.turns = async () => { throw new Error('the rounds could not be read'); };
    const lines: string[] = [];
    await produce(id, { steps: run2.steps, fresh: true, log: (line: string) => lines.push(line) } as never);
    assert.ok(fs.existsSync(path.join(dir, 'edits', 'whole-game.json')), `${failing}: ${lines.join(' | ')}`);
    assert.ok(fs.existsSync(path.join(dir, 'edits', 'whole-game', 'speaker.mp4')));
    assert.ok(lines.some((line) => /could not be read/.test(line)), lines.join(' | '));
    const listed = (await listShorts('k', root)).filter((v) => v.sessionId === id).map((v) => v.id);
    assert.deepEqual(listed, ['whole-game'], failing);
  }
});

test("a long recording's below-bar Shorts stay in its review queue's listing, with the reason; a held one does not", async () => {
  // Long-form is unchanged by the solo bar (2026-12-07): its below-bar Shorts are still made for the long
  // Review queue, and Publish review reads this listing, so they must still be there to approve.
  const { id, dir } = await session();
  for (const edit of ['proposed', 'below', 'held']) {
    await fsp.writeFile(path.join(dir, 'edits', `${edit}.json`), JSON.stringify({ title: edit, cuts: [{ startSec: 0, endSec: 5 }] }));
    await fsp.mkdir(path.join(dir, 'edits', edit), { recursive: true });
    await fsp.writeFile(path.join(dir, 'edits', edit, 'speaker.mp4'), 'v');
  }
  await fsp.writeFile(path.join(dir, 'produce.json'), JSON.stringify({ status: 'done', long: { showId: null, segments: 1, windows: 2 }, shorts: [{ id: 'proposed', rank: 1, score: 8 }, { id: 'below', rank: 2, score: 5, belowBar: true, why: 'weak ending' }, { id: 'held', rank: 3, score: 5, belowBar: true, held: true, why: 'x' }] }));
  const listed = (await listShorts('k', root)).filter((v) => v.sessionId === id);
  assert.deepEqual(listed.map((v) => [v.id, !!v.belowBar, v.why ?? null, !!v.long]).sort(), [['below', true, 'weak ending', true], ['proposed', false, null, true]]);
});

test('a great moment held as a copy of the game is made after all when the game Short itself is held', async () => {
  // (2026-12-07 review: the copy check ran before anything was built, so a game Short held later for a
  // technical fault still kept a great moment of the same stretch from being offered.)
  const copy = () => [moment('same-stretch', [{ startSec: 85, endSec: 110 }], marks(9, 9))];
  const { id } = await session();
  const fine = fakes(copy);
  const got = await produce(id, { steps: fine.steps });
  const held = got.shorts.find((s) => s.id === 'same-stretch')!;
  assert.ok(held.held && held.belowBar && !held.rendered);
  assert.match(held.why, /mostly the same stretch as/);
  assert.deepEqual(fine.calls.build, ['whole-game']);
  const { id: id2 } = await session();
  const faulty = fakes(copy, { rejects: (edit) => edit === 'whole-game' });
  const got2 = await produce(id2, { steps: faulty.steps });
  assert.ok(got2.shorts.find((s) => s.id === 'whole-game')!.held);
  const offered = got2.shorts.find((s) => s.id === 'same-stretch')!;
  assert.ok(!offered.held && !offered.belowBar && offered.rendered, JSON.stringify(offered));
  assert.deepEqual(faulty.calls.render, ['same-stretch']);
  const listed = (await listShorts('k', root)).filter((v) => v.sessionId === id2).map((v) => v.id);
  assert.deepEqual(listed, ['same-stretch']);
});
