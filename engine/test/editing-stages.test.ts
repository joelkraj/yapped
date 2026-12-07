import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Cut } from '@yapped/shared';

// produce() reads where the projects are when it is loaded, so the temporary folder is set first.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-stages-'));
process.env.YAPPED_PROJECTS = root;
const { produce } = await import('../src/produce.js');
const { referencedEdits } = await import('../src/editing/references.js');
const { graphFromFile } = await import('../src/editing/graph.js');
const { Stages } = await import('../src/editing/stages.js');
type Steps = NonNullable<Parameters<typeof produce>[1]>['steps'];
type Moment = Awaited<ReturnType<typeof import('../src/render/moments.js').pickMoments>>[number];

let n = 0;
/** A recorded session with nothing in it but what the stages hash: its record, transcript and tracks. */
async function session(): Promise<{ id: string; dir: string }> {
  const id = `2026-12-04-10-00-0${n}-test0${n++}`;
  const dir = path.join(root, id);
  for (const sub of ['tracks', 'events', 'edits']) await fsp.mkdir(path.join(dir, sub), { recursive: true });
  await fsp.writeFile(path.join(dir, 'timeline.json'), JSON.stringify({ durationSec: 120, tracks: [{ id: 'creator-mic', file: 'tracks/creator-mic.wav', offsetSec: 0 }, { id: 'cohost-voice', file: 'tracks/cohost-voice.wav', offsetSec: 0 }], events: 'events/session.jsonl' }));
  await fsp.writeFile(path.join(dir, 'tracks', 'creator-mic.wav'), 'mic');
  await fsp.writeFile(path.join(dir, 'tracks', 'cohost-voice.wav'), 'voice');
  await fsp.writeFile(path.join(dir, 'events', 'session.jsonl'), '{"t":0,"type":"game"}\n');
  await fsp.writeFile(path.join(dir, 'events', 'words.json'), '[{"speaker":"creator","startSec":1,"endSec":2,"text":"hi"}]');
  return { id, dir };
}

// (Marked great, so they clear the bar for a moment of its own, and apart from the whole game's stretch,
// so none is a copy of it: below the bar a pick is held and never built, see short-bar.test.ts.)
const moment = (id: string, beats: Cut[], whole = false): Moment => ({ id, title: id, stake: '', why: 'because', units: [0, 1], beats, ...(whole ? { whole: true } : {}), post: true, review: { hook: 9, payoff: 9, clarity: 8, conflict: 8, note: '' } });

/** Fake work that counts what it was asked to do, and writes small files where the real work would. */
function fakes(opts: { breakRender?: (id: string) => boolean; breakBuild?: (id: string) => boolean; picks?: () => Moment[] } = {}) {
  const calls = { pick: 0, whole: 0, build: [] as string[], render: [] as string[], episode: 0 };
  const refs = new Set<string>();
  const steps: Steps = {
    hasModel: () => true,
    pick: async () => {
      calls.pick++;
      return opts.picks?.() ?? [moment('first', [{ startSec: 10, endSec: 20 }]), moment('second', [{ startSec: 30, endSec: 40 }]), moment('third', [{ startSec: 50, endSec: 60 }])];
    },
    whole: async () => {
      calls.whole++;
      return moment('whole-game', [{ startSec: 70, endSec: 118 }], true);
    },
    turns: async () => [],
    build: async (o) => {
      calls.build.push(o.id);
      if (opts.breakBuild?.(o.id)) throw new Error('nobody says anything in those beats');
      return { id: o.id, title: o.title, layout: 'speaker', cuts: o.beats, captions: [] } as unknown as Awaited<ReturnType<NonNullable<Steps>['build'] & {}>>;
    },
    render: async (o) => {
      calls.render.push(o.edit.id);
      if (opts.breakRender?.(o.edit.id)) throw new Error('ffmpeg exited with code 1');
      const out = path.join(o.projectDir, 'edits', o.edit.id);
      await fsp.mkdir(out, { recursive: true });
      await fsp.writeFile(path.join(out, 'speaker.mp4'), `video of ${o.edit.id} ${JSON.stringify(o.edit.cuts)}`);
      return { file: path.join(out, 'speaker.mp4'), layout: 'speaker' as const };
    },
    episode: async (sessionId) => {
      calls.episode++;
      const out = path.join(root, sessionId, 'episode');
      await fsp.mkdir(out, { recursive: true });
      await fsp.writeFile(path.join(out, 'episode.mp4'), 'episode');
      const episode = { kind: 'episode' as const, title: 'The episode', description: '', chapters: [], durationSec: 100, thumbnailText: '', madeAt: '' };
      await fsp.writeFile(path.join(out, 'episode.json'), JSON.stringify(episode));
      return episode;
    },
    references: async () => refs,
  };
  return { steps, calls, refs };
}

test('one Short failing to render does not stop the others, and a restart does only what is left', async () => {
  const { id, dir } = await session();
  let broken = true;
  const run1 = fakes({ breakRender: (edit) => broken && edit === 'second' });
  const first = await produce(id, { steps: run1.steps });
  assert.equal(first.status, 'done');
  // The game kept whole is ranked first (2026-12-07), then the moments.
  assert.deepEqual(first.shorts.map((s) => [s.id, s.rendered]), [['whole-game', true], ['first', true], ['second', false], ['third', true]]);
  assert.match(first.shorts[2]!.error!, /render/);
  const book = JSON.parse(await fsp.readFile(path.join(dir, 'production', 'stages.json'), 'utf8')) as { stages: Record<string, { status: string; error?: string }> };
  assert.equal(book.stages['render:second']!.status, 'failed');
  assert.match(book.stages['render:second']!.error!, /ffmpeg exited/);
  assert.equal(book.stages['render:third']!.status, 'done');

  broken = false;
  const run2 = fakes();
  const second = await produce(id, { steps: run2.steps });
  // Nothing was chosen or built again, only the one render that failed was done again.
  assert.equal(run2.calls.pick, 0);
  assert.equal(run2.calls.whole, 0);
  assert.deepEqual(run2.calls.build, []);
  assert.deepEqual(run2.calls.render, ['second']);
  assert.equal(run2.calls.episode, 0);
  assert.ok(second.shorts.every((s) => s.rendered && !s.error));
  assert.ok(second.reused!.includes('render:first') && second.reused!.includes('episode'));
});

test('a render the process was killed in the middle of is done again, and only that one', async () => {
  const { id, dir } = await session();
  await produce(id, { steps: fakes().steps });
  // What a kill during the third render leaves: its stage still running, and no finished video.
  const file = path.join(dir, 'production', 'stages.json');
  const book = JSON.parse(await fsp.readFile(file, 'utf8')) as { stages: Record<string, { status: string; outputs: unknown[] }> };
  book.stages['render:third']!.status = 'running';
  book.stages['render:third']!.outputs = [];
  await fsp.writeFile(file, JSON.stringify(book));
  const again = fakes();
  await produce(id, { steps: again.steps });
  assert.deepEqual(again.calls.render, ['third']);
  // And a finished video that went missing is made again too.
  await fsp.rename(path.join(dir, 'edits', 'first', 'speaker.mp4'), path.join(dir, 'edits', 'first', 'moved-aside.mp4'));
  const third = fakes();
  await produce(id, { steps: third.steps });
  assert.deepEqual(third.calls.render, ['first']);
});

test('one Short whose edit cannot be built is recorded on its stage and the rest are made', async () => {
  const { id, dir } = await session();
  const run = fakes({ breakBuild: (edit) => edit === 'first' });
  const made = await produce(id, { steps: run.steps });
  assert.equal(made.status, 'done');
  assert.match(made.shorts[1]!.error!, /nobody says anything/);
  assert.deepEqual(run.calls.render, ['whole-game', 'second', 'third']);
  const stages = await Stages.open(dir);
  assert.equal(stages.get('edit:first')!.status, 'failed');
  assert.equal(stages.get('render:first'), undefined);
});

test('every Short and the episode say what kind of video they are', async () => {
  const { id, dir } = await session();
  const made = await produce(id, { steps: fakes().steps });
  assert.deepEqual(made.shorts.map((s) => s.kind), ['whole-game', 'moment', 'moment', 'moment']);
  assert.equal(made.episode?.kind, 'episode');
  const whole = JSON.parse(await fsp.readFile(path.join(dir, 'edits', 'whole-game.json'), 'utf8')) as { kind: string };
  assert.equal(whole.kind, 'whole-game');
  const stages = await Stages.open(dir);
  assert.equal(stages.get('render:first')!.contentKind, 'moment');
  assert.equal(stages.get('episode')!.contentKind, 'episode');
});

test('a changed transcript makes a new revision, and one a post names is made beside it, never over it', async () => {
  const { id, dir } = await session();
  const run1 = fakes();
  await produce(id, { steps: run1.steps });
  const postedVideo = await fsp.readFile(path.join(dir, 'edits', 'first', 'speaker.mp4'), 'utf8');
  const postedEdit = await fsp.readFile(path.join(dir, 'edits', 'first.json'), 'utf8');

  // The session is transcribed again (a better transcriber), and "first" has been approved for posting.
  await fsp.writeFile(path.join(dir, 'events', 'words.json'), '[{"speaker":"creator","startSec":1,"endSec":2.2,"text":"hi there"}]');
  const run2 = fakes({ picks: () => [moment('first', [{ startSec: 10, endSec: 21 }]), moment('second', [{ startSec: 30, endSec: 40 }]), moment('third', [{ startSec: 50, endSec: 60 }])] });
  run2.refs.add('first');
  const second = await produce(id, { steps: run2.steps });
  // The choice is made again from the new transcript (the old one is out of date) ...
  assert.equal(run2.calls.pick, 1);
  // ... the posted one goes to a new edit id, the others are rebuilt where they were.
  assert.deepEqual(run2.calls.build.sort(), ['first-r2', 'second', 'third', 'whole-game']);
  const first = second.shorts.find((s) => s.candidate === 'first')!;
  assert.deepEqual([first.id, first.revision, first.previous], ['first-r2', 2, 'first']);
  assert.equal(second.shorts.find((s) => s.candidate === 'second')!.revision, 2);
  assert.equal(await fsp.readFile(path.join(dir, 'edits', 'first', 'speaker.mp4'), 'utf8'), postedVideo);
  assert.equal(await fsp.readFile(path.join(dir, 'edits', 'first.json'), 'utf8'), postedEdit);
  assert.ok(fs.existsSync(path.join(dir, 'edits', 'first-r2', 'speaker.mp4')));
});

test('a render setting changed under a posted Short renders it again under a new id', async () => {
  const { id, dir } = await session();
  await produce(id, { steps: fakes().steps });
  const before = await fsp.readFile(path.join(dir, 'edits', 'second', 'speaker.mp4'), 'utf8');
  const run = fakes();
  run.refs.add('second');
  process.env.YAPPED_LAYOUT = 'speaker';
  try {
    const made = await produce(id, { steps: run.steps });
    assert.deepEqual(run.calls.render.sort(), ['first', 'second-r2', 'third', 'whole-game']);
    assert.equal(made.shorts.find((s) => s.candidate === 'second')!.id, 'second-r2');
  } finally {
    delete process.env.YAPPED_LAYOUT;
  }
  assert.equal(await fsp.readFile(path.join(dir, 'edits', 'second', 'speaker.mp4'), 'utf8'), before);
});

test('an edit decision changed by hand is a new revision and is rendered from, not rebuilt over', async () => {
  const { id, dir } = await session();
  await produce(id, { steps: fakes().steps });
  const file = path.join(dir, 'edits', 'third.json');
  const edit = JSON.parse(await fsp.readFile(file, 'utf8')) as { cuts: Cut[] };
  edit.cuts = [{ startSec: 51, endSec: 58 }];
  await fsp.writeFile(file, JSON.stringify(edit));
  const run = fakes();
  const made = await produce(id, { steps: run.steps });
  assert.deepEqual(run.calls.build, []);
  assert.deepEqual(run.calls.render, ['third']);
  assert.equal(made.shorts.find((s) => s.id === 'third')!.revision, 2);
  assert.match(await fsp.readFile(path.join(dir, 'edits', 'third', 'speaker.mp4'), 'utf8'), /"startSec":51/);
});

test('cutting a finished session again on purpose chooses anew', async () => {
  const { id } = await session();
  await produce(id, { steps: fakes().steps });
  const run = fakes();
  await produce(id, { steps: run.steps, fresh: true });
  assert.equal(run.calls.pick, 1);
  assert.equal(run.calls.whole, 1);
});

test('with no model the moments are none, and the whole game is still cut', async () => {
  const { id } = await session();
  const run = fakes();
  run.steps!.hasModel = () => false;
  run.steps!.pick = async () => {
    run.calls.pick++;
    throw new Error('Picking moments needs a language-model key');
  };
  const made = await produce(id, { steps: run.steps });
  assert.equal(made.status, 'done');
  assert.deepEqual(made.shorts.map((s) => [s.id, s.kind, s.rendered]), [['whole-game', 'whole-game', true]]);
  // Not tried again on the next run: with no model, no moments is the answer until a key is added.
  const again = fakes();
  again.steps!.hasModel = () => false;
  await produce(id, { steps: again.steps });
  assert.equal(again.calls.pick, 0);
});

test('the publishing records say which edits are named, whatever state their post is in', async () => {
  const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-refs-'));
  const s = '2026-12-01-10-00-00-abcdef';
  await fsp.mkdir(path.join(projects, '_publishing', 'outbox'), { recursive: true });
  await fsp.mkdir(path.join(projects, '_publishing', 'assets'), { recursive: true });
  await fsp.mkdir(path.join(projects, '_posting'), { recursive: true });
  await fsp.writeFile(path.join(projects, '_publishing', 'outbox', 'a.json'), JSON.stringify({ state: 'published', plan: { key: `${s}/posted-one`, asset: { path: `${s}/edits/posted-one/studio.mp4` } } }));
  await fsp.writeFile(path.join(projects, '_publishing', 'outbox', 'b.json'), JSON.stringify({ state: 'draft', plan: { key: `other-session/x`, asset: { path: `${s}/episode/episode.mp4` } } }));
  await fsp.writeFile(path.join(projects, '_publishing', 'assets', 'ma-1.json'), JSON.stringify({ source: { sessionId: s, editId: 'approved-one' }, revision: { path: `${s}/edits/approved-one/speaker.mp4` } }));
  await fsp.writeFile(path.join(projects, '_posting', 'posts.json'), JSON.stringify({ [`${s}/old-post`]: { status: 'posted' }, [`${s}/skipped`]: { status: 'skipped' } }));
  const { edits } = await referencedEdits(projects, s);
  assert.deepEqual([...edits].sort(), ['approved-one', 'episode', 'old-post', 'posted-one']);
  // A record that cannot be read might name anything: an error, never "names nothing".
  await fsp.writeFile(path.join(projects, '_publishing', 'outbox', 'broken.json'), '{ not json');
  await assert.rejects(referencedEdits(projects, s), /cannot be read/);
  await fsp.rename(path.join(projects, '_publishing', 'outbox', 'broken.json'), path.join(projects, 'broken.json.aside'));
  await fsp.writeFile(path.join(projects, '_posting', 'posts.json'), '{ half');
  await assert.rejects(referencedEdits(projects, s), /cannot be read/);
});

test('with the publishing records unreadable, nothing is made over: a changed edit is forked, the episode held', async () => {
  const { id, dir } = await session();
  await produce(id, { steps: fakes().steps });
  const video = await fsp.readFile(path.join(dir, 'edits', 'first', 'speaker.mp4'), 'utf8');
  await fsp.writeFile(path.join(dir, 'events', 'words.json'), '[{"speaker":"creator","startSec":1,"endSec":2.4,"text":"hi you"}]');
  const run = fakes();
  run.steps!.references = async () => {
    throw new Error('the publishing record outbox/x.json cannot be read');
  };
  const made = await produce(id, { steps: run.steps });
  assert.deepEqual(run.calls.build.sort(), ['first-r2', 'second-r2', 'third-r2', 'whole-game-r2']);
  assert.equal(run.calls.episode, 0);
  assert.equal(await fsp.readFile(path.join(dir, 'edits', 'first', 'speaker.mp4'), 'utf8'), video);
  assert.equal(made.shorts.find((s) => s.candidate === 'first')!.id, 'first-r2');
});

test('a held episode stays held on every later run, not only the first', async () => {
  const { id, dir } = await session();
  await produce(id, { steps: fakes().steps });
  const file = path.join(dir, 'episode', 'episode.mp4');
  await fsp.writeFile(file, 'episode v1');
  await fsp.writeFile(path.join(dir, 'events', 'words.json'), '[{"speaker":"creator","startSec":1,"endSec":2.2,"text":"hi there"}]');
  for (const run of [1, 2, 3]) {
    const steps = fakes();
    steps.refs.add('episode');
    await produce(id, { steps: steps.steps, fresh: run === 3 });
    assert.equal(steps.calls.episode, 0, `run ${run} made the episode over the posted one`);
    assert.equal(await fsp.readFile(file, 'utf8'), 'episode v1');
    assert.equal((await Stages.open(dir)).get('episode')!.status, 'held');
  }
});

test('cutting again twice under posted revisions never lands two forks on one id', async () => {
  const { id, dir } = await session();
  // A stable candidate id, as a long show's is, and a build whose result differs each time, as the real one does.
  let build = 0;
  const picks = () => [moment('first', [{ startSec: 10, endSec: 20 }])];
  const steps = () => {
    const run = fakes({ picks });
    const inner = run.steps!.build!;
    run.steps!.build = async (o) => ({ ...(await inner(o)), cuts: [{ startSec: 10, endSec: 20 + ++build / 10 }] }) as never;
    return run;
  };
  await produce(id, { steps: steps().steps });
  const r1 = steps();
  r1.refs.add('first');
  await produce(id, { steps: r1.steps, fresh: true });
  assert.deepEqual(r1.calls.build.filter((x) => x.startsWith('first')), ['first-r2']);
  const posted = await fsp.readFile(path.join(dir, 'edits', 'first-r2', 'speaker.mp4'), 'utf8');
  const r2 = steps();
  r2.refs.add('first');
  r2.refs.add('first-r2');
  const made = await produce(id, { steps: r2.steps, fresh: true });
  assert.deepEqual(r2.calls.build.filter((x) => x.startsWith('first')), ['first-r3']);
  assert.equal(await fsp.readFile(path.join(dir, 'edits', 'first-r2', 'speaker.mp4'), 'utf8'), posted);
  const short = made.shorts.find((s) => s.candidate === 'first')!;
  assert.deepEqual([short.id, short.revision, short.previous], ['first-r3', 3, 'first-r2']);
});

test('an edit whose last run failed is still forked when a post names it and it is on disk', async () => {
  const { id, dir } = await session();
  await produce(id, { steps: fakes().steps });
  const video = await fsp.readFile(path.join(dir, 'edits', 'second', 'speaker.mp4'), 'utf8');
  await fsp.writeFile(path.join(dir, 'events', 'words.json'), '[{"speaker":"creator","startSec":1,"endSec":2.2,"text":"hi there"}]');
  // The rebuild in place fails part way (the post did not name it yet) ...
  await produce(id, { steps: fakes({ breakBuild: (edit) => edit === 'second' }).steps });
  assert.equal((await Stages.open(dir)).get('edit:second')!.status, 'failed');
  // ... and by the next run a post names the one on disk.
  const run = fakes();
  run.refs.add('second');
  await produce(id, { steps: run.steps });
  // (Revision 2 was the one that failed, so the new one beside it is the third.)
  assert.deepEqual(run.calls.build, ['second-r3']);
  assert.equal(await fsp.readFile(path.join(dir, 'edits', 'second', 'speaker.mp4'), 'utf8'), video);
});

test('an output a new leave-out makes impossible is put aside, not left on offer; one a post names is kept', async () => {
  const { id, dir } = await session();
  await produce(id, { steps: fakes().steps });
  // Joel leaves out a stretch: the episode would show it in the middle, and all of "third" is in it.
  await fsp.writeFile(path.join(dir, 'events', 'words.json'), '[{"speaker":"creator","startSec":1,"endSec":2.2,"text":"hi there"}]');
  const run = fakes({ breakBuild: (edit) => edit === 'third' || edit === 'second' });
  const { LeftOutError } = await import('../src/editing/evidence.js');
  const build = run.steps!.build!;
  run.steps!.build = async (o) => {
    if (o.id === 'third' || o.id === 'second') throw new LeftOutError('everything in it is in a stretch the creator left out or flagged as a bad take');
    return build(o);
  };
  run.steps!.episode = async () => {
    run.calls.episode++;
    throw new LeftOutError('The creator left out 0:50-1:00, in the middle of the game; a full episode in one piece would show it, so none is made.');
  };
  run.refs.add('second-was-not-posted');
  await produce(id, { steps: run.steps });
  assert.equal(run.calls.episode, 1);
  for (const gone of ['episode/episode.mp4', 'edits/third.json', 'edits/third/speaker.mp4', 'edits/second.json']) assert.ok(!fs.existsSync(path.join(dir, gone)), `${gone} is still offered`);
  const aside = await fsp.readdir(path.join(dir, 'production', 'superseded'));
  assert.ok(aside.some((name) => name.startsWith('episode-')) && aside.some((name) => name.startsWith('third-')));

  // One a post names stays where it is.
  const { id: id2, dir: dir2 } = await session();
  await produce(id2, { steps: fakes().steps });
  await fsp.writeFile(path.join(dir2, 'events', 'words.json'), '[{"speaker":"creator","startSec":1,"endSec":2.2,"text":"hi there"}]');
  const named = fakes();
  named.refs.add('third');
  named.steps!.build = async (o) => {
    throw new LeftOutError(`all of ${o.id} is left out`);
  };
  await produce(id2, { steps: named.steps });
  assert.ok(fs.existsSync(path.join(dir2, 'edits', 'third.json')) && fs.existsSync(path.join(dir2, 'edits', 'third', 'speaker.mp4')));
});

test('a filter graph longer than a Windows command line still reaches ffmpeg', async (t) => {
  const tools = await import('../src/ffmpeg.js').then((ffmpeg) => ffmpeg.run('ffmpeg', ['-version']).then(() => ffmpeg, () => null));
  if (!tools) return t.skip('ffmpeg is not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-graph-'));
  // Nine hundred cuts, the way a long whole-game Short's graph is built: well past 32,767 characters.
  const cuts = Array.from({ length: 900 }, (_, i) => `[0:v]trim=start=${(i * 0.004).toFixed(4)}:end=${(i * 0.004 + 0.002).toFixed(4)},setpts=PTS-STARTPTS[v${i}]`);
  const graph = [...cuts, `${cuts.map((_, i) => `[v${i}]`).join('')}concat=n=${cuts.length}:v=1:a=0[v]`];
  assert.ok(graph.join(';').length > 40_000);
  const args = await graphFromFile(graph, path.join(dir, 'graph.txt'));
  await tools.ffmpeg(['-f', 'lavfi', '-i', 'color=c=black:s=32x32:r=500:d=3', ...args, '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(dir, 'out.mp4')]);
  assert.ok(fs.statSync(path.join(dir, 'out.mp4')).size > 0);
});
