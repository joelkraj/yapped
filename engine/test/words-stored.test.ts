import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { forbidNetwork } from './fake-upload-post.js';

/**
 * A Short's words are drafted once and kept beside its edit (<session>/edits/<edit>.words.json): a second
 * ask pays for nothing, `fresh` drafts again, with no model the plain words are kept with the reason, and
 * the Publish tab's review card shows the kept words when the Short was never approved. A fake model
 * only; nothing reaches a service.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-words-stored-'));
const projects = path.join(root, 'projects');
const channelsDir = path.join(root, 'channels');
const pictures = path.join(root, 'pictures');
for (const dir of [projects, channelsDir, pictures]) fs.mkdirSync(dir, { recursive: true });
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = channelsDir;
process.env.YAPPED_EDITING = path.join(root, 'editing');
process.env.YAPPED_CLAUDE = '0';
for (const key of ['YAPPED_MOCK_LLM', 'UPLOAD_POST_API_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'FAL_KEY', 'YAPPED_PAIR']) delete process.env[key];
fs.writeFileSync(path.join(channelsDir, 'main.json'), JSON.stringify({ name: 'Main', persona: 'gremlin', posting: { profile: 'up-main', platforms: ['youtube'], times: ['17:00'], tiktokPrivacy: '' } }, null, 2));

const { draftCaptions, storedWords } = await import('../src/posting.js');
const { publishing } = await import('../src/publish/service.js');
const { reviewQueue } = await import('../src/publish/routes.js');
forbidNetwork();
type ChatMessage = import('../src/llm/llm.js').ChatMessage;

const SESSION = '2026-12-05-19-00-00-eeeeee';
const dir = path.join(projects, SESSION);
fs.mkdirSync(path.join(dir, 'edits'), { recursive: true });
fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ channel: 'main', persona: 'gremlin', creator: 'Joel' }));
const edit = (id: string, title = 'Is a radio worth it???', rendered = false) => {
  fs.writeFileSync(path.join(dir, 'edits', `${id}.json`), JSON.stringify({ id, title, cuts: [{ startSec: 10, endSec: 30 }], captions: [] }));
  if (rendered) {
    fs.mkdirSync(path.join(dir, 'edits', id), { recursive: true });
    fs.writeFileSync(path.join(dir, 'edits', id, 'speaker.mp4'), `video ${id}`);
  }
};
const wordsOn = (id: string) => path.join(dir, 'edits', `${id}.words.json`);

function fakeModel() {
  const calls: ChatMessage[][] = [];
  return {
    calls,
    llm: {
      name: 'Fake',
      complete: async (_model: string, messages: ChatMessage[]) => {
        calls.push(messages);
        return { text: JSON.stringify({ caption: `would you carry a radio ${calls.length} #ai #auction`, youtube_title: 'Is a radio worth it???', youtube_description: 'they argue about a radio #ai #shorts' }), firstTokenMs: 1, totalMs: 1, costUsd: 0.01 };
      },
    },
  };
}

test('the words are drafted once: a second ask calls no model, and fresh drafts again', async () => {
  edit('once');
  const fake = fakeModel();
  const first = await draftCaptions(SESSION, 'once', pictures, { llm: fake.llm, pair: null });
  const second = await draftCaptions(SESSION, 'once', pictures, { llm: fake.llm, pair: null });
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(second, first);
  assert.equal(first.caption, 'would you carry a radio 1 #ai #auction');
  const kept = JSON.parse(fs.readFileSync(wordsOn('once'), 'utf8'));
  assert.equal(kept.v, 1);
  assert.equal(kept.by, 'model');
  assert.deepEqual(kept.context, { kind: 'game' });
  assert.equal(kept.caption, first.caption);
  const again = await draftCaptions(SESSION, 'once', pictures, { llm: fake.llm, pair: null, fresh: true });
  assert.equal(fake.calls.length, 2);
  assert.equal(again.caption, 'would you carry a radio 2 #ai #auction');
  assert.equal((await storedWords(dir, 'once'))?.caption, again.caption);
});

test('with no model the plain words are kept, saying why, and drafted by a model once there is one', async () => {
  edit('plain');
  const words = await draftCaptions(SESSION, 'plain', pictures, { llm: null, pair: null });
  assert.deepEqual(words, { caption: 'Is a radio worth it??? #ai #gaming', youtubeTitle: 'Is a radio worth it???', youtubeDescription: 'Is a radio worth it??? #ai #shorts' });
  const kept = JSON.parse(fs.readFileSync(wordsOn('plain'), 'utf8'));
  assert.equal(kept.by, 'plain');
  assert.match(kept.why, /^No language model is set up, so these are the plain words/);
  assert.match(kept.why, /\.$/);
  // Still no model: the kept words, no new file needed.
  assert.deepEqual(await draftCaptions(SESSION, 'plain', pictures, { llm: null, pair: null }), words);
  // A model now: plain words are not final.
  const fake = fakeModel();
  assert.equal((await draftCaptions(SESSION, 'plain', pictures, { llm: fake.llm, pair: null })).caption, 'would you carry a radio 1 #ai #auction');
  assert.equal(fake.calls.length, 1);
});

test('a model that fails leaves the plain words with its reason', async () => {
  edit('failed');
  const words = await draftCaptions(SESSION, 'failed', pictures, { llm: { name: 'Broken', complete: async () => { throw new Error('The models budget for today is spent.'); } }, pair: null });
  assert.equal(words.youtubeTitle, 'Is a radio worth it???');
  const kept = JSON.parse(fs.readFileSync(wordsOn('failed'), 'utf8'));
  assert.equal(kept.by, 'plain');
  assert.match(kept.why, /The model could not write them, so these are the plain words: The models budget for today is spent\./);
});

test('a words file that cannot be read, or was written for an earlier cut, is treated as missing', async () => {
  edit('broken');
  fs.writeFileSync(wordsOn('broken'), '{ not json');
  assert.equal(await storedWords(dir, 'broken'), null);
  const fake = fakeModel();
  await draftCaptions(SESSION, 'broken', pictures, { llm: fake.llm, pair: null });
  assert.equal(fake.calls.length, 1);
  assert.equal((await storedWords(dir, 'broken'))?.by, 'model');
  // The edit is cut again under the same id with another title: its old words are not its words.
  edit('broken', 'Is a fog machine a gift???');
  assert.equal(await storedWords(dir, 'broken'), null);
  await draftCaptions(SESSION, 'broken', pictures, { llm: fake.llm, pair: null });
  assert.equal(fake.calls.length, 2);
});

test("the review card of a Short never approved carries the words kept for it", async () => {
  edit('card', 'Is a radio worth it???', true);
  edit('blank', 'Is a fog machine a gift???', true);
  const fake = fakeModel();
  const drafted = await draftCaptions(SESSION, 'card', pictures, { llm: fake.llm, pair: null });
  const pub = await publishing();
  const cards = await reviewQueue(pub, { doFetch: (() => Promise.reject(new Error('no network'))) as typeof fetch, apiKey: () => undefined, now: Date.now }, '', { noLooks: true, picturesRoot: pictures });
  const card = cards.find((c) => c.editId === 'card');
  assert.ok(card, JSON.stringify(cards.map((c) => c.editId)));
  assert.equal(card.captions.caption, drafted.caption);
  assert.equal(card.captions.youtubeTitle, drafted.youtubeTitle);
  assert.equal(card.captions.youtubeDescription, drafted.youtubeDescription);
  // One with no words kept starts blank, as before.
  assert.equal(cards.find((c) => c.editId === 'blank')?.captions.caption, '');
});

// ---------- When a Short is produced ----------

const { produce } = await import('../src/produce.js');
const { factsOf } = await import('../src/cohost/pair.js');
type Steps = NonNullable<NonNullable<Parameters<typeof produce>[1]>['steps']>;
type PairRow = import('../src/cohost/pair.js').PairRow;

const pairRow = (sessionId: string, winner: PairRow['winner'], score: { creator: number; cohost: number }): PairRow => {
  const m = /^(\d{4})-(\d\d)-(\d\d)-(\d\d)-(\d\d)-(\d\d)-/.exec(sessionId)!;
  return { sessionId, at: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`, deckId: 'bunker', title: 'Bunker', format: 'who-am-i', winner, score, why: 'test' };
};
const names = { creator: 'Joel', cohost: 'Gremlin' };
let made = 0;

async function recorded(opts: { test?: boolean } = {}) {
  const id = `2026-12-06-19-00-0${made}-pr0d0${made++}`;
  const at = path.join(projects, id);
  for (const sub of ['tracks', 'events', 'edits', 'deck']) fs.mkdirSync(path.join(at, sub), { recursive: true });
  fs.writeFileSync(path.join(at, 'session.json'), JSON.stringify({ channel: 'main', persona: 'gremlin', creator: 'Joel', ...(opts.test ? { test: true } : {}) }));
  fs.writeFileSync(path.join(at, 'deck', 'bunker.json'), JSON.stringify({ id: 'bunker', title: 'Build your doomsday bunker', format: 'blind-auction', items: [] }));
  fs.writeFileSync(path.join(at, 'timeline.json'), JSON.stringify({ durationSec: 120, tracks: [{ id: 'creator-mic', file: 'tracks/creator-mic.wav', offsetSec: 0 }, { id: 'cohost-voice', file: 'tracks/cohost-voice.wav', offsetSec: 0 }], events: 'events/session.jsonl' }));
  fs.writeFileSync(path.join(at, 'tracks', 'creator-mic.wav'), 'mic');
  fs.writeFileSync(path.join(at, 'tracks', 'cohost-voice.wav'), 'voice');
  fs.writeFileSync(path.join(at, 'events', 'session.jsonl'), '{"t":0,"type":"game"}\n');
  fs.writeFileSync(path.join(at, 'events', 'words.json'), '[{"speaker":"creator","startSec":1,"endSec":2,"text":"hi"}]');
  return { id, at };
}

function producing(sessionId: string) {
  const seen = { words: [] as string[], hooks: [] as (string | undefined)[], whole: [] as unknown[] };
  // Joel 2, Gremlin 1 before this session; a game after it is not on its card.
  const rows = [pairRow('2026-12-01-19-00-00-aaaaaa', 'creator', { creator: 3, cohost: 1 }), pairRow('2026-12-02-19-00-00-bbbbbb', 'cohost', { creator: 0, cohost: 2 }), pairRow('2026-12-03-19-00-00-cccccc', 'creator', { creator: 2, cohost: 1 }), pairRow('2026-12-20-19-00-00-ffffff', 'cohost', { creator: 0, cohost: 9 })];
  const steps: Partial<Steps> = {
    hasModel: () => false,
    pick: async () => [],
    whole: async (_dir, _timeline, _names, _measure, _notes, pair) => {
      seen.whole.push(pair);
      return { id: 'whole-game', title: 'Is a radio worth it???', stake: 'Human vs AI', why: 'the game', units: [], beats: [{ startSec: 80, endSec: 118 }], whole: true, complete: true };
    },
    turns: async () => [],
    build: async (o) => {
      seen.hooks.push(o.hook?.sub);
      return { id: o.id, title: o.title, layout: 'speaker', cuts: o.beats, captions: [] } as unknown as Awaited<ReturnType<Steps['build']>>;
    },
    render: async (o) => {
      const out = path.join(o.projectDir, 'edits', o.edit.id);
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, 'speaker.mp4'), `video of ${o.edit.id}`);
      return { file: path.join(out, 'speaker.mp4'), layout: 'speaker' as const };
    },
    episode: async () => {
      throw new Error('not in this test');
    },
    references: async () => new Set<string>(),
    pair: async () => ({ ...factsOf(rows, { names }), names, persona: 'gremlin', updatedAt: null, skipped: [] }),
    words: async (_session, editId) => void seen.words.push(editId),
  };
  return { steps, seen, sessionId };
}

test("a produced Short's opening card carries the score going into its game, and its words are drafted once it is rendered", async () => {
  const { id } = await recorded();
  const run = producing(id);
  const got = await produce(id, { steps: run.steps });
  assert.equal(got.status, 'done', got.error);
  assert.deepEqual(run.seen.hooks, ['Joel leads 2-1']);
  assert.deepEqual(run.seen.whole.map((pair) => (pair as { line: string }).line), ['Joel leads 2-1']);
  assert.deepEqual(run.seen.words, ['whole-game']);
  // Made again with nothing changed: the render is reused, and the words step is asked again (it keeps what it has).
  const again = producing(id);
  await produce(id, { steps: again.steps });
  assert.deepEqual(again.seen.hooks, []);
  assert.deepEqual(again.seen.words, ['whole-game']);
});

test('a test recording, and the switches off, keep the old card line and draft no words', async () => {
  const testRun = await recorded({ test: true });
  const run = producing(testRun.id);
  await produce(testRun.id, { steps: run.steps });
  assert.deepEqual(run.seen.hooks, ['Human vs AI']);
  assert.deepEqual(run.seen.words, []);

  process.env.YAPPED_PAIR_STAKE = 'off';
  process.env.YAPPED_WORDS_AT_PRODUCE = 'off';
  try {
    const { id } = await recorded();
    const off = producing(id);
    await produce(id, { steps: off.steps });
    assert.deepEqual(off.seen.hooks, ['Human vs AI']);
    assert.deepEqual(off.seen.words, []);
  } finally {
    delete process.env.YAPPED_PAIR_STAKE;
    delete process.env.YAPPED_WORDS_AT_PRODUCE;
  }
});

test('a failure to draft the words is one log line, never the Short', async () => {
  const { id } = await recorded();
  const run = producing(id);
  run.steps.words = async () => {
    throw new Error('the service is down');
  };
  const lines: string[] = [];
  const got = await produce(id, { steps: run.steps, log: (line) => lines.push(line) });
  assert.equal(got.status, 'done', got.error);
  assert.equal(got.shorts[0]!.rendered, true);
  assert.equal(got.shorts[0]!.error, undefined);
  assert.ok(lines.some((line) => /The words for "Is a radio worth it\?\?\?" could not be drafted: the service is down/.test(line)), lines.join('\n'));
});
