import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

/**
 * A Short's words and the record between the two (posting.ts draftCaptions): the model is told the true
 * record going into the game, anything it writes about a score, a win, a lead or a streak that the record
 * does not hold is put back to the plain words, with YAPPED_PAIR=off it is told nothing, and a clip cut
 * from inside a stream item is captioned as a reaction. A fake model only; nothing reaches a service.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-captions-pair-'));
const projects = path.join(root, 'projects');
fs.mkdirSync(projects, { recursive: true });
process.env.YAPPED_PROJECTS = projects;
process.env.YAPPED_CHANNELS = path.join(root, 'channels');
fs.mkdirSync(process.env.YAPPED_CHANNELS, { recursive: true });
process.env.YAPPED_CLAUDE = '0';
for (const key of ['YAPPED_MOCK_LLM', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'FAL_KEY', 'YAPPED_PAIR', 'YAPPED_PAIR_STAKE']) delete process.env[key];
globalThis.fetch = (() => Promise.reject(new Error('a test reached for the network'))) as typeof fetch;

const { draftCaptions, storedWords } = await import('../src/posting.js');
const { factsOf } = await import('../src/cohost/pair.js');
process.env.YAPPED_PERSONA = 'gremlin';
delete process.env.YAPPED_CREATOR;
type PairRow = import('../src/cohost/pair.js').PairRow;
type PairRecord = import('../src/cohost/pair-store.js').PairRecord;
type ChatMessage = import('../src/llm/llm.js').ChatMessage;

afterEach(() => {
  delete process.env.YAPPED_PAIR;
});

const names = { creator: 'Joel', cohost: 'Gremlin' };
const atOf = (sessionId: string) => {
  const m = /^(\d{4})-(\d\d)-(\d\d)-(\d\d)-(\d\d)-(\d\d)-/.exec(sessionId)!;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
};
const row = (sessionId: string, winner: PairRow['winner'], score: { creator: number; cohost: number }): PairRow => ({ sessionId, at: atOf(sessionId), deckId: 'bunker', title: 'Bunker', format: 'who-am-i', winner, score, why: 'test' });
// Joel 2, Gremlin 1, before the session the Short is from.
const rows = [row('2026-12-01-19-00-00-aaaaaa', 'creator', { creator: 3, cohost: 1 }), row('2026-12-02-19-00-00-bbbbbb', 'cohost', { creator: 0, cohost: 2 }), row('2026-12-03-19-00-00-cccccc', 'creator', { creator: 2, cohost: 1 })];
const record: PairRecord = { ...factsOf(rows, { names }), names, persona: 'gremlin', updatedAt: '2026-12-04T00:00:00.000Z', skipped: [] };

const SESSION = '2026-12-05-19-00-00-eeeeee';
const dir = path.join(projects, SESSION);
fs.mkdirSync(path.join(dir, 'edits'), { recursive: true });
fs.mkdirSync(path.join(dir, 'events'), { recursive: true });
fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ channel: 'main', persona: 'gremlin', creator: 'Joel' }));
const lines = [
  { t: 1, type: 'trace' },
  { t: 100, type: 'item', id: 'phone', kind: 'video', title: 'A phone that folds twice', source: 'The Verge', state: 'on' },
  { t: 160, type: 'item', id: 'phone', kind: 'video', title: 'A phone that folds twice', source: 'The Verge', state: 'off' },
];
fs.writeFileSync(path.join(dir, 'events', 'session.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
const edit = (id: string, startSec: number) => fs.writeFileSync(path.join(dir, 'edits', `${id}.json`), JSON.stringify({ id, title: 'Is a radio worth it???', cuts: [{ startSec, endSec: startSec + 20 }], captions: [] }));

function fakeModel(reply: object) {
  const calls: ChatMessage[][] = [];
  return {
    calls,
    llm: {
      name: 'Fake',
      complete: async (_model: string, messages: ChatMessage[]) => {
        calls.push(messages);
        return { text: JSON.stringify(reply), firstTokenMs: 1, totalMs: 1, costUsd: 0.01 };
      },
    },
  };
}

test("a title that claims a score the record does not hold is put back to the plain title, and the true record is what the model was told", async () => {
  edit('false-score', 10);
  const fake = fakeModel({ caption: 'is a radio worth it #ai #auction', youtube_title: 'Gremlin goes 5-0???', youtube_description: 'they argue about a radio #ai #shorts' });
  const words = await draftCaptions(SESSION, 'false-score', undefined, { llm: fake.llm, pair: record });
  assert.equal(words.youtubeTitle, 'Is a radio worth it???');
  // The rest of what it wrote says nothing false and stays.
  assert.equal(words.caption, 'is a radio worth it #ai #auction');
  assert.equal(fake.calls.length, 1);
  const told = fake.calls[0]!.map((m) => m.content).join('\n');
  assert.match(told, /True facts you may use, or leave out/);
  assert.match(told, /Joel and Gremlin, from 3 recorded games: Joel has won 2 and Gremlin 1/);
  assert.match(told, /Joel plays party games against Gremlin, his AI friend/);
  const kept = await storedWords(dir, 'false-score');
  assert.equal(kept?.by, 'model');
  assert.match(kept?.why ?? '', /the title said "5-0"/);
});

test('a true score is kept', async () => {
  edit('true-score', 10);
  const fake = fakeModel({ caption: 'joel leads 2-1 and gremlin wants it back #ai #auction', youtube_title: 'Is a radio worth it???', youtube_description: 'Joel leads 2-1 going in. #ai #shorts' });
  const words = await draftCaptions(SESSION, 'true-score', undefined, { llm: fake.llm, pair: record });
  assert.equal(words.caption, 'joel leads 2-1 and gremlin wants it back #ai #auction');
  assert.equal(words.youtubeDescription, 'Joel leads 2-1 going in. #ai #shorts');
  assert.equal((await storedWords(dir, 'true-score'))?.why, undefined);
});

test('with YAPPED_PAIR=off the model is told nothing about the record, and a score it makes up is still put back', async () => {
  process.env.YAPPED_PAIR = 'off';
  edit('pair-off', 10);
  const fake = fakeModel({ caption: 'joel leads 2-1 #ai #auction', youtube_title: 'Is a radio worth it???', youtube_description: 'a radio #ai #shorts' });
  const words = await draftCaptions(SESSION, 'pair-off', undefined, { llm: fake.llm, pair: record });
  const told = fake.calls[0]!.map((m) => m.content).join('\n');
  assert.doesNotMatch(told, /True facts/);
  assert.doesNotMatch(told, /recorded game/);
  assert.equal(words.caption, 'Is a radio worth it??? #ai #gaming');
});

test('a Short cut from inside a stream item is captioned as the two of them reacting to it', async () => {
  edit('inside-item', 120);
  const fake = fakeModel({ caption: 'would you fold your phone twice #ai #tech', youtube_title: 'Would you fold a phone twice???', youtube_description: 'they react #ai #shorts' });
  await draftCaptions(SESSION, 'inside-item', undefined, { llm: fake.llm, pair: record });
  const system = fake.calls[0]!.find((m) => m.role === 'system')!.content;
  assert.match(system, /reacting to a video on their stream, "A phone that folds twice" \(from The Verge\)/);
  assert.match(system, /never one for a game/);
  assert.deepEqual((await storedWords(dir, 'inside-item'))?.context, { kind: 'item', title: 'A phone that folds twice', source: 'The Verge', itemKind: 'video' });
  // Outside the item: the game prompt.
  edit('outside-item', 10);
  const game = fakeModel({ caption: 'x #ai #auction', youtube_title: 'Is a radio worth it???', youtube_description: 'x #ai #shorts' });
  await draftCaptions(SESSION, 'outside-item', undefined, { llm: game.llm, pair: record });
  assert.doesNotMatch(game.calls[0]!.find((m) => m.role === 'system')!.content, /reacting to/);
});

test('the record is read from the recordings themselves when none is handed in', async () => {
  // Three finished games before the session, in their own folders: Joel 2, Gremlin 1.
  for (const [sessionId, creator, cohost] of [['2026-12-01-19-00-00-aaaaaa', 3, 1], ['2026-12-02-19-00-00-bbbbbb', 0, 2], ['2026-12-03-19-00-00-cccccc', 2, 1]] as const) {
    const at = path.join(projects, sessionId);
    fs.mkdirSync(path.join(at, 'events'), { recursive: true });
    fs.writeFileSync(path.join(at, 'session.json'), JSON.stringify({ channel: 'main', persona: 'gremlin', creator: 'Joel' }));
    fs.writeFileSync(path.join(at, 'events', 'session.jsonl'), `${JSON.stringify({ t: 300, type: 'game', format: 'who-am-i', title: 'Who Am I', phase: 'finished', score: { creator, cohost } })}\n`);
  }
  edit('from-disk', 10);
  const fake = fakeModel({ caption: 'gremlin leads 2-1 #ai #auction', youtube_title: 'Is a radio worth it???', youtube_description: 'a radio #ai #shorts' });
  const words = await draftCaptions(SESSION, 'from-disk', undefined, { llm: fake.llm });
  assert.match(fake.calls[0]!.map((m) => m.content).join('\n'), /Joel and Gremlin, from 3 recorded games: Joel has won 2 and Gremlin 1/);
  // Gremlin does not lead.
  assert.equal(words.caption, 'Is a radio worth it??? #ai #gaming');
});
