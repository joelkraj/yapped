import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { LiveRecording } from '../src/live/recording.js';
import { compose } from '../src/live/compose.js';
import { voice } from './fixtures/lane-voice.js';

// The capture side (project.ts) reads where projects live when it is first imported.
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-capture-'));

const RATE = LIVE_SAMPLE_RATE;
const START = 1_800_000_000_000;

async function project(name: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), `yapped-crash-${name}-`));
  const timeline = { version: 1, sessionId: 'session', createdAt: '2027-01-15T08:00:00.000Z', durationSec: 60, tracks: [{ id: 'creator-mic', kind: 'audio', file: 'tracks/creator-mic.wav', offsetSec: 0, durationSec: 60, sampleRate: 48000 }] };
  await fsp.writeFile(path.join(dir, 'timeline.json'), JSON.stringify(timeline, null, 2));
  return dir;
}

function fakeClock(t: TestContext) {
  let now = START;
  t.mock.method(Date, 'now', () => now);
  return { set: (at: number) => void (now = at), clock: { now: () => now, mono: () => now - START } };
}

/**
 * Record with `play`, then leave the lane as a crash would (written, never sealed) in a project of its
 * own, and compose that. The recording itself is then saved, so nothing is left open. `old`: the lane is
 * left as a writer from before replies were marked done would have left it.
 */
async function crashed(t: TestContext, name: string, play: (recording: LiveRecording, clock: ReturnType<typeof fakeClock>) => void | Promise<void>, { old = false } = {}): Promise<string> {
  const clock = fakeClock(t);
  const live = await project(`${name}-live`);
  const recording = new LiveRecording({ clock: clock.clock, chunkSeconds: 1, flushMs: 3_600_000, checkpointMs: 0 });
  recording.attach(live, START, name);
  await play(recording, clock);
  await recording.flush();
  const dir = await project(name);
  await fsp.cp(path.join(live, 'lanes', name), path.join(dir, 'lanes', name), { recursive: true });
  await recording.save();
  if (old) {
    const file = path.join(dir, 'lanes', name, 'manifest.json');
    const { marksDone, ...manifest } = JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
    assert.equal(marksDone, true);
    await fsp.writeFile(file, JSON.stringify(manifest, null, 2) + '\n');
  }
  return dir;
}

async function sessionLines(dir: string): Promise<Record<string, unknown>[]> {
  return (await fsp.readFile(path.join(dir, 'events', 'session.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function placedLines(dir: string): Promise<Record<string, unknown>[]> {
  return (await fsp.readFile(path.join(dir, 'lanes', 'placed.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

test('a reply the crash cut short is placed as cut, with only the sentences whose sound was recorded', async (t) => {
  const dir = await crashed(t, 'timed', (recording, clock) => {
    // A whole first reply, played out before the second begins.
    clock.set(START + 100);
    recording.replyText(1, 'All done here.', true);
    recording.replyAudio(1, voice(1, RATE));
    recording.played(1, START + 200);
    recording.replyDone(1);
    // The second reply, sentence by sentence with each sentence's first sound, four times faster than it
    // plays: its second sentence has had half a second of sound when the engine dies.
    clock.set(START + 1_300);
    recording.replyText(2, 'First thing I say. ', true);
    recording.replyAudio(2, voice(2, 1.5 * RATE).subarray(0, RATE * 2));
    recording.played(2, START + 1_400);
    clock.set(START + 1_600);
    recording.replyText(2, 'And then the second one goes on.', true);
    recording.replyAudio(2, voice(2, 1.5 * RATE).subarray(RATE * 2));
  });

  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  const recovered = result.lanes[0]!.recovered!;
  assert.deepEqual(recovered.cutShort, { reply: 2, recordedSec: 1.5 });
  assert.match(recovered.note, /Reply 2 was still arriving when it stopped: only its first 1\.50 s were recorded/);

  const replies = (await sessionLines(dir)).filter((line) => line.type === 'cohost-reply');
  assert.deepEqual(replies[0], { t: 0.2, type: 'cohost-reply', reply: 1, durationSec: 1, cut: false, text: 'All done here.' });
  // All of its recorded sound is placed; the sentence the crash landed in is named apart, never as heard.
  assert.deepEqual(replies[1], { t: 1.4, type: 'cohost-reply', reply: 2, durationSec: 1.5, cut: true, text: 'First thing I say.', cutPartWay: 'And then the second one goes on.', cutByCrash: true });
  const placed = (await placedLines(dir)).find((p) => p.reply === 2)!;
  assert.equal(placed.cut, true);
  assert.equal(placed.cutByCrash, true);
  assert.equal(placed.samples, 1.5 * RATE);
  assert.deepEqual((placed.sentences as { heard: string }[]).map((sentence) => sentence.heard), ['all', 'part']);

  // Composing again gives the same record.
  const before = await fsp.readFile(path.join(dir, 'events', 'session.jsonl'));
  const again = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.deepEqual(again.lanes[0]!.recovered, recovered);
  assert.ok((await fsp.readFile(path.join(dir, 'events', 'session.jsonl'))).equals(before));
});

test('a reply whose words arrived ahead of its sound, cut short by a crash, claims none of them as heard', async (t) => {
  const dir = await crashed(t, 'untimed', (recording, clock) => {
    clock.set(START + 100);
    // Words for about four seconds of speech, and only 1.1 s of their sound.
    recording.replyText(1, 'Well that is the one line I had, and I meant every word of it.');
    recording.played(1, START + 200);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(0, 1.1 * RATE * 2));
  });
  await compose(dir, { staleAfterMs: 0, preview: false });
  const reply = (await sessionLines(dir)).find((line) => line.type === 'cohost-reply')!;
  assert.deepEqual(reply, { t: 0.2, type: 'cohost-reply', reply: 1, durationSec: 1.1, cut: true, text: '', cutPartWay: 'Well that is the one line I had, and I meant every word of it.', cutByCrash: true });
  // (No sentence positions are claimed for words that did not come with their sound.)
  assert.equal((await placedLines(dir))[0]!.sentences, undefined);
});

test('a last reply that had played out while the writer was still alive is not taken as cut by the crash', async (t) => {
  const dir = await crashed(t, 'over', async (recording, clock) => {
    clock.set(START + 100);
    recording.replyText(1, 'That was all of it.', true);
    recording.replyAudio(1, voice(1, RATE));
    recording.played(1, START + 200);
    recording.replyDone(1);
    await recording.flush();
    // Nothing more is said; the writer goes on checkpointing until the crash.
    clock.set(START + 5_000);
  });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.equal(result.lanes[0]!.recovered!.cutShort, null);
  const reply = (await sessionLines(dir)).find((line) => line.type === 'cohost-reply')!;
  assert.deepEqual(reply, { t: 0.2, type: 'cohost-reply', reply: 1, durationSec: 1, cut: false, text: 'That was all of it.' });
});

test('a last reply whose sound had all come in and played out, not yet marked done at the crash, is whole', async (t) => {
  // The voice marks a reply done only when it is over, which can be seconds after its last sound (it may
  // still be asking its model whether to say more): the crash landed in that wait.
  const dir = await crashed(t, 'waiting-done', async (recording, clock) => {
    clock.set(START + 100);
    recording.replyText(1, 'That was all of it. ', true);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(0, RATE * 2));
    recording.replyText(1, 'Every word.', true);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(RATE * 2));
    recording.played(1, START + 200);
    await recording.flush();
    // Nothing more comes in; the writer goes on checkpointing until the crash.
    clock.set(START + 5_000);
  });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.equal(result.lanes[0]!.recovered!.cutShort, null);
  const reply = (await sessionLines(dir)).find((line) => line.type === 'cohost-reply')!;
  assert.deepEqual(reply, { t: 0.2, type: 'cohost-reply', reply: 1, durationSec: 2, cut: false, text: 'That was all of it. Every word.' });
});

test('a reply not yet done whose sound stopped coming in long before the crash is still cut if its words need more sound', async (t) => {
  const dir = await crashed(t, 'stalled', async (recording, clock) => {
    clock.set(START + 100);
    recording.replyText(1, 'Well that is the one line I had, and I meant every word of it.');
    recording.played(1, START + 200);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(0, 1.1 * RATE * 2));
    await recording.flush();
    clock.set(START + 5_000);
  });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.deepEqual(result.lanes[0]!.recovered!.cutShort, { reply: 1, recordedSec: 1.1 });
});

test('a reply not yet done whose sound came in just before the writer was last seen alive is cut, though its words fit', async (t) => {
  const dir = await crashed(t, 'arriving', async (recording, clock) => {
    clock.set(START + 100);
    recording.replyText(1, 'First thing I say. ', true);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(0, RATE * 2));
    recording.played(1, START + 200);
    clock.set(START + 400);
    recording.replyText(1, 'And then the second one.', true);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(RATE * 2, RATE * 2 + 0.8 * RATE * 2));
    await recording.flush();
    // A checkpoint a moment later, with no more sound yet: it was still coming.
    clock.set(START + 1_400);
  });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.deepEqual(result.lanes[0]!.recovered!.cutShort, { reply: 1, recordedSec: 1.8 });
});

test('the recovery note says how far the recorded voice reaches on the session clock, not just when it was last written', async (t) => {
  // Twenty times faster than it plays (as the crash evidence's writer): two seconds of voice written in a tenth of one.
  const dir = await crashed(t, 'horizon', async (recording, clock) => {
    recording.played(1, START + 300);
    for (let k = 0; k < 20; k++) {
      clock.set(START + 200 + k * 5);
      recording.replyAudio(1, voice(1, 2 * RATE).subarray(k * 4800, (k + 1) * 4800));
    }
  });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  const recovered = result.lanes[0]!.recovered!;
  assert.equal(recovered.lastDataSec, 0.295);
  assert.equal(recovered.audioUntilSec, 2.3);
  assert.equal(result.cohostVoiceSec, 2.3);
  assert.match(recovered.note, /last written to at 0\.3 s on the session clock, and the cohost voice it recorded plays on to 2\.3 s/);
  assert.doesNotMatch(recovered.note, /anything after that/);
});

test('a reply the creator had already cut before the crash keeps the creator\'s cut', async (t) => {
  const dir = await crashed(t, 'creator-cut', (recording, clock) => {
    clock.set(START + 100);
    recording.replyText(1, 'One sentence here. ', true);
    recording.replyAudio(1, voice(1, RATE));
    recording.replyText(1, 'And another.', true);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(RATE * 2));
    recording.played(1, START + 200);
    clock.set(START + 1_000);
    recording.cut(1, 1_400);
  });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.equal(result.lanes[0]!.recovered!.cutShort, null);
  assert.equal(result.lanes[0]!.recovered!.audioUntilSec, 1.6);
  const reply = (await sessionLines(dir)).find((line) => line.type === 'cohost-reply')!;
  assert.deepEqual(reply, { t: 0.2, type: 'cohost-reply', reply: 1, durationSec: 1.4, cut: true, text: 'One sentence here.', cutPartWay: 'And another.' });
});

// In a lane from before replies were marked done, the crash's cut is judged from the words. The sound
// arrives several times faster than it plays, so a crash at almost any moment of the last reply's
// playing finds it still playing though every bit of it was recorded. Such a reply is whole.
test('in an old lane, a whole last reply still playing when the engine died is not taken as cut by the crash', async (t) => {
  const dir = await crashed(t, 'whole-timed', async (recording, clock) => {
    // Two sentences with their sound, all of it arrived by 0.2 s; it plays from 0.2 s to 2.2 s.
    clock.set(START + 100);
    recording.replyText(1, 'First thing I say. ', true);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(0, RATE * 2));
    recording.played(1, START + 200);
    recording.replyText(1, 'And then the second one.', true);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(RATE * 2));
    // The writer is alive at 1 s (a checkpoint), and dies while the reply is still playing.
    clock.set(START + 1_000);
    await recording.flush();
  }, { old: true });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  const recovered = result.lanes[0]!.recovered!;
  assert.equal(recovered.cutShort, null);
  assert.equal(recovered.audioUntilSec, 2.2);
  assert.doesNotMatch(recovered.note, /still arriving/);
  const reply = (await sessionLines(dir)).find((line) => line.type === 'cohost-reply')!;
  assert.deepEqual(reply, { t: 0.2, type: 'cohost-reply', reply: 1, durationSec: 2, cut: false, text: 'First thing I say. And then the second one.' });
  const placed = (await placedLines(dir))[0]!;
  assert.equal(placed.cut, false);
  assert.equal(placed.cutByCrash, undefined);
  assert.deepEqual((placed.sentences as { heard: string }[]).map((sentence) => sentence.heard), ['all', 'all']);
});

test('in an old lane, a whole reply whose words came ahead of its sound, still playing when the engine died, is whole', async (t) => {
  const dir = await crashed(t, 'whole-untimed', (recording, clock) => {
    clock.set(START + 100);
    recording.replyText(1, 'Short and sweet.');
    recording.played(1, START + 200);
    recording.replyAudio(1, voice(1, 1.2 * RATE));
  }, { old: true });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.equal(result.lanes[0]!.recovered!.cutShort, null);
  const reply = (await sessionLines(dir)).find((line) => line.type === 'cohost-reply')!;
  assert.deepEqual(reply, { t: 0.2, type: 'cohost-reply', reply: 1, durationSec: 1.2, cut: false, text: 'Short and sweet.' });
});

// The writer now marks each reply done once all of its sound has arrived, so the crash's cut is known,
// not guessed: the guess above misses a crash late in a reply, and takes a fast voice's whole reply for cut.

test('a lane says from its first manifest that it marks each reply done, and the mark reaches the disk at once', async (t) => {
  const clock = fakeClock(t);
  const live = await project('marks-done');
  const recording = new LiveRecording({ clock: clock.clock, chunkSeconds: 1, flushMs: 3_600_000, checkpointMs: 3_600_000 });
  t.after(() => recording.save());
  recording.attach(live, START, 'marks');
  const lane = path.join(live, 'lanes', 'marks');
  assert.equal(JSON.parse(await fsp.readFile(path.join(lane, 'manifest.json'), 'utf8')).marksDone, true);
  recording.replyText(1, 'Hello.', true);
  recording.replyAudio(1, voice(1, RATE / 2));
  recording.replyDone(1);
  // (No flush is asked for, and the lane's own is an hour away.)
  const facts = async () => (await fsp.readFile(path.join(lane, 'segments.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
  for (const deadline = Date.now() + 2_000; !(await facts()).some((fact) => fact.kind === 'done'); ) {
    assert.ok(Date.now() < deadline, 'the done line never reached the disk');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.deepEqual((await facts()).map((fact) => fact.kind), ['text', 'audio', 'done']);
  assert.deepEqual((await facts()).at(-1), { kind: 'done', reply: 1, bytes: RATE, at: START });
});

test('a crash late in the last sentence of a reply not yet done cuts it there, though its words fit the sound that came', async (t) => {
  const dir = await crashed(t, 'late', (recording, clock) => {
    clock.set(START + 100);
    recording.replyText(1, 'First thing I say. ', true);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(0, RATE * 2));
    recording.played(1, START + 200);
    // Its second sentence has had 0.8 s of sound, enough for all of its words, when the engine dies.
    recording.replyText(1, 'And then the second one.', true);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(RATE * 2, RATE * 2 + 0.8 * RATE * 2));
  });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  const recovered = result.lanes[0]!.recovered!;
  assert.deepEqual(recovered.cutShort, { reply: 1, recordedSec: 1.8 });
  assert.match(recovered.note, /Reply 1 was still arriving when it stopped/);
  const reply = (await sessionLines(dir)).find((line) => line.type === 'cohost-reply')!;
  assert.deepEqual(reply, { t: 0.2, type: 'cohost-reply', reply: 1, durationSec: 1.8, cut: true, text: 'First thing I say.', cutPartWay: 'And then the second one.', cutByCrash: true });
  const placed = (await placedLines(dir))[0]!;
  assert.equal(placed.cutByCrash, true);
  assert.equal(placed.samples, 1.8 * RATE);
  assert.deepEqual((placed.sentences as { heard: string }[]).map((sentence) => sentence.heard), ['all', 'part']);

  // Composing again gives the same record.
  const before = await fsp.readFile(path.join(dir, 'events', 'session.jsonl'));
  const again = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.deepEqual(again.lanes[0]!.recovered, recovered);
  assert.ok((await fsp.readFile(path.join(dir, 'events', 'session.jsonl'))).equals(before));
});

test('a crash in the middle of a short reply whose words came ahead of its sound cuts it, though its words fit', async (t) => {
  const dir = await crashed(t, 'mid-untimed', (recording, clock) => {
    clock.set(START + 100);
    recording.replyText(1, 'Short and sweet.');
    recording.played(1, START + 200);
    recording.replyAudio(1, voice(1, 1.2 * RATE));
  });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.deepEqual(result.lanes[0]!.recovered!.cutShort, { reply: 1, recordedSec: 1.2 });
  const reply = (await sessionLines(dir)).find((line) => line.type === 'cohost-reply')!;
  assert.deepEqual(reply, { t: 0.2, type: 'cohost-reply', reply: 1, durationSec: 1.2, cut: true, text: '', cutPartWay: 'Short and sweet.', cutByCrash: true });
});

test('a crash just after a reply was done leaves it whole, though its words look like more than its sound', async (t) => {
  const dir = await crashed(t, 'just-done', (recording, clock) => {
    // A fast voice: a long line in 1.1 s, all of it arrived, still playing when the engine dies.
    clock.set(START + 100);
    recording.replyText(1, 'Well that is the one line I had, and I meant every word of it.');
    recording.played(1, START + 200);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(0, 1.1 * RATE * 2));
    recording.replyDone(1);
    clock.set(START + 150);
  });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  const recovered = result.lanes[0]!.recovered!;
  assert.equal(recovered.cutShort, null);
  assert.doesNotMatch(recovered.note, /still arriving/);
  const reply = (await sessionLines(dir)).find((line) => line.type === 'cohost-reply')!;
  assert.deepEqual(reply, { t: 0.2, type: 'cohost-reply', reply: 1, durationSec: 1.1, cut: false, text: 'Well that is the one line I had, and I meant every word of it.' });
  const placed = (await placedLines(dir))[0]!;
  assert.equal(placed.cut, false);
  assert.equal(placed.cutByCrash, undefined);
});

test('a timed reply done just before the crash, still playing, is whole, every sentence heard', async (t) => {
  const dir = await crashed(t, 'done-timed', async (recording, clock) => {
    clock.set(START + 100);
    recording.replyText(1, 'First thing I say. ', true);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(0, RATE * 2));
    recording.played(1, START + 200);
    recording.replyText(1, 'And then.', true);
    recording.replyAudio(1, voice(1, 2 * RATE).subarray(RATE * 2, RATE * 2 + 0.1 * RATE * 2));
    recording.replyDone(1);
  });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.equal(result.lanes[0]!.recovered!.cutShort, null);
  const reply = (await sessionLines(dir)).find((line) => line.type === 'cohost-reply')!;
  assert.deepEqual(reply, { t: 0.2, type: 'cohost-reply', reply: 1, durationSec: 1.1, cut: false, text: 'First thing I say. And then.' });
  assert.deepEqual(((await placedLines(dir))[0]!.sentences as { heard: string }[]).map((sentence) => sentence.heard), ['all', 'all']);
});

test('only the last reply can be cut by the crash: an earlier one with no done line stays whole', async (t) => {
  const dir = await crashed(t, 'earlier', (recording, clock) => {
    clock.set(START + 100);
    recording.replyText(1, 'Once.');
    recording.replyAudio(1, voice(1, RATE));
    recording.played(1, START + 200);
    clock.set(START + 1_300);
    recording.replyText(2, 'Twice.');
    recording.replyAudio(2, voice(2, RATE));
    recording.played(2, START + 1_400);
    recording.replyDone(2);
  });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.equal(result.lanes[0]!.recovered!.cutShort, null);
  const replies = (await sessionLines(dir)).filter((line) => line.type === 'cohost-reply');
  assert.deepEqual(replies.map((line) => [line.reply, line.cut, line.text]), [[1, false, 'Once.'], [2, false, 'Twice.']]);
});
