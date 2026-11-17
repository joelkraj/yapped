import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-memory-'));
const { MemoryDesk, keywords, loadMemories, recall, whisper } = await import('../src/cohost/memory.js');
type Memory = import('../src/cohost/memory.js').Memory;

const row = (id: string, text: string, extra: Partial<Memory> = {}): Memory => ({ id, kind: 'happened', text, at: '2026-11-10T12:00:00Z', uses: 0, ...extra });
const table = [
  row('thanos', 'You insisted Thanos can fly because the Gauntlet lets him warp space, and Joel never accepted it.', { kind: 'cohost-said' }),
  row('luck', 'Joel beat you 3-0 at Guess Your Marvel Character and you called every win luck.'),
  row('pizza', 'Joel paid nine dollars for anchovies in the pizza auction and regretted it.'),
  row('app', 'Joel builds an app called LimeFire and gets defensive when you judge it.', { kind: 'about-creator' }),
  ...Array.from({ length: 8 }, (_, i) => row(`filler-${i}`, `Joel played a game with you and the game was a close game number ${i}.`)),
];
const now = Date.parse('2026-11-16T12:00:00Z');

test('what was just said brings back the memory about it, and small talk brings back nothing', () => {
  assert.deepEqual(keywords("So, can Thanos actually FLY or not?"), ['thanos', 'actually', 'fly']);
  assert.equal(recall('wait can Thanos fly though', table, new Set(), now)?.id, 'thanos');
  assert.equal(recall('I am putting anchovies on this one', table, new Set(), now)?.id, 'pizza');
  assert.equal(recall('my app LimeFire is doing great', table, new Set(), now)?.id, 'app');
  // Words that are everywhere in the table are not a reason to bring anything up.
  assert.equal(recall('okay let us play the game then', table, new Set(), now), null);
  assert.equal(recall('yeah', table, new Set(), now), null);
  // One game word in common is not a reason either, however rare it happens to be in a small table.
  assert.equal(recall('alright, next round', [...table, row('round', 'Joel guessed Ant-Man to end the round.')], new Set(), now), null);
  // Already used this session: not again.
  assert.equal(recall('wait can Thanos fly though', table, new Set(['thanos']), now), null);
});

test('a memory is whispered as something remembered, with how long ago', () => {
  assert.match(whisper(table[0]!, now), /^Something you remember from 6 days ago: You insisted Thanos can fly/);
});

test('the desk whispers once, not too soon and not too often', async () => {
  const dir = path.join(process.env.YAPPED_PROJECTS!, '_memory');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'gremlin.table.jsonl'), table.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const notes: string[] = [];
  const start = Date.parse('2026-11-16T12:00:00Z');
  const desk = new MemoryDesk('gremlin', { creator: 'Joel', cohost: 'Gremlin' }, (text) => notes.push(text), () => undefined, start);
  await new Promise((r) => setTimeout(r, 50)); // the table loads
  desk.creatorSaid('seriously, can Thanos fly', start + 30_000);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /still your position/);
  desk.creatorSaid('I want anchovies', start + 40_000); // too soon after the last one
  assert.equal(notes.length, 1);
  desk.creatorSaid('Thanos cannot fly, admit it', start + 200_000); // that memory was used already
  assert.equal(notes.length, 1);
  desk.creatorSaid('I paid for anchovies again', start + 210_000);
  assert.equal(notes.length, 2);
  await new Promise((r) => setTimeout(r, 50));
  const kept = await loadMemories('gremlin');
  assert.equal(kept.find((r) => r.id === 'thanos')!.uses, 1);
  assert.equal(desk.transcript.length, 4);
});

test('a session opens with what matters for its game, and a card on the table brings back its memory at once', async () => {
  const notes: string[] = [];
  const start = Date.parse('2026-11-16T12:00:00Z');
  // A cohost of its own, so what the test above used does not count here.
  fs.writeFileSync(path.join(process.env.YAPPED_PROJECTS!, '_memory', 'parrot.table.jsonl'), table.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const desk = new MemoryDesk('parrot', { creator: 'Joel', cohost: 'Squawkbeard' }, (text) => notes.push(text), () => undefined, start);
  const opening = await desk.opening('Guess your Marvel character', start);
  assert.match(opening, /^Things you remember from before/);
  assert.match(opening, /Guess Your Marvel Character and you called every win luck/);
  // Its last position is in too, so it does not contradict itself.
  assert.match(opening, /Thanos can fly/);
  // Those are in mind already: the card showing Thanos does not whisper the same thing again.
  desk.onTable(['Thanos', 'Captain America'], start + 30_000);
  assert.equal(notes.length, 0);
  desk.onTable(['anchovies'], start + 31_000);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /anchovies/);
});

test('in a game, which is cut into Shorts, little is whispered and it is said for strangers', async () => {
  const notes: string[] = [];
  const start = Date.parse('2026-11-16T12:00:00Z');
  const rows = [...table, row('birds', 'Joel is scared of pigeons and denies it.', { kind: 'about-creator' }), row('bit', 'You call Joel the Anchovy King whenever he overpays.', { kind: 'running-bit' }), row('chess', 'Joel lost to you at chess in eleven moves.')];
  fs.writeFileSync(path.join(process.env.YAPPED_PROJECTS!, '_memory', 'crow.table.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const desk = new MemoryDesk('crow', { creator: 'Joel', cohost: 'Crow' }, (text) => notes.push(text), () => undefined, start, true);
  const opening = await desk.opening('Can Thanos fly', start);
  assert.doesNotMatch(opening, /Anchovy King/);
  assert.match(opening, /never seen you two before/);
  // A fact about the creator does not come up unasked in a game...
  desk.creatorSaid('there is a pigeon outside my window', start + 40_000);
  assert.equal(notes.length, 0);
  // ...and nor does anything else they happen to mention: in a game a memory can only ride in with the
  // producer's next cue, which is too late to be about what was just said.
  desk.creatorSaid('I paid for anchovies', start + 80_000);
  desk.creatorSaid('So I lost at chess once', start + 120_000);
  assert.equal(notes.length, 0);
  // What is on the table does: the reader has just read it out.
  desk.onTable(['anchovies'], start + 160_000);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /never seen you two before/);
  // And asked outright, the creator gets the answer, at once.
  desk.creatorSaid('do you remember what I am scared of? pigeons?', start + 200_000);
  assert.equal(notes.length, 2);
  assert.match(notes[1]!, /scared of pigeons/);
});

test('a memory is whispered while the creator is still talking, and only once for that sentence', async () => {
  const notes: string[] = [];
  const start = Date.parse('2026-11-16T12:00:00Z');
  fs.writeFileSync(path.join(process.env.YAPPED_PROJECTS!, '_memory', 'owl.table.jsonl'), table.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const desk = new MemoryDesk('owl', { creator: 'Joel', cohost: 'Owl' }, (text) => notes.push(text), () => undefined, start);
  await desk.opening('', start);
  // The sentence so far, as the producer's ears report it a couple of times a second.
  desk.hearing('do you', start + 10_000);
  desk.hearing('do you remember what', start + 10_500);
  assert.equal(notes.length, 0);
  desk.hearing('do you remember what I paid for anchovies', start + 11_000);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /They just asked you about this/);
  assert.match(notes[0]!, /nine dollars for anchovies/);
  desk.hearing('do you remember what I paid for anchovies in the', start + 11_500);
  // And the voice service's own account of the same sentence, when they stop.
  desk.creatorSaid('Do you remember what I paid for anchovies in the auction?', start + 13_000);
  assert.equal(notes.length, 1);
  // Half-heard sentences are not kept as things that were said.
  assert.deepEqual(desk.transcript, ['JOEL: Do you remember what I paid for anchovies in the auction?']);
});

test('one common word in what the creator says is not a reason to remember something; a name is', () => {
  const rows = [...table, row('marvel', 'You lost 3-0 to Joel at the Marvel character guessing game and said you were the better player.')];
  // "better" is in a memory, and that is all the two have in common.
  assert.equal(recall('Time travel is way better.', rows, new Set(), now, true, true), null);
  assert.equal(recall('Okay, Thanos though', rows, new Set(), now, true, true)?.id, 'thanos');
  assert.equal(recall('I paid nine for anchovies', rows, new Set(), now, true, true)?.id, 'pizza');
});
