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
 * own, and compose that. The recording itself is then saved, so nothing is left open.
 */
async function crashed(t: TestContext, name: string, play: (recording: LiveRecording, clock: ReturnType<typeof fakeClock>) => void | Promise<void>): Promise<string> {
  const clock = fakeClock(t);
  const live = await project(`${name}-live`);
  const recording = new LiveRecording({ clock: clock.clock, chunkSeconds: 1, flushMs: 3_600_000, checkpointMs: 0 });
  recording.attach(live, START, name);
  await play(recording, clock);
  await recording.flush();
  const dir = await project(name);
  await fsp.cp(path.join(live, 'lanes', name), path.join(dir, 'lanes', name), { recursive: true });
  await recording.save();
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
    await recording.flush();
    // Nothing more is said; the writer goes on checkpointing until the crash.
    clock.set(START + 5_000);
  });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.equal(result.lanes[0]!.recovered!.cutShort, null);
  const reply = (await sessionLines(dir)).find((line) => line.type === 'cohost-reply')!;
  assert.deepEqual(reply, { t: 0.2, type: 'cohost-reply', reply: 1, durationSec: 1, cut: false, text: 'That was all of it.' });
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

// The sound arrives several times faster than it plays, so a crash at almost any moment of the last
// reply's playing finds it still playing though every bit of it was recorded. Such a reply is whole.
test('a whole last reply still playing when the engine died is not taken as cut by the crash', async (t) => {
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
  });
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

test('a whole reply whose words came ahead of its sound, still playing when the engine died, is whole', async (t) => {
  const dir = await crashed(t, 'whole-untimed', (recording, clock) => {
    clock.set(START + 100);
    recording.replyText(1, 'Short and sweet.');
    recording.played(1, START + 200);
    recording.replyAudio(1, voice(1, 1.2 * RATE));
  });
  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.equal(result.lanes[0]!.recovered!.cutShort, null);
  const reply = (await sessionLines(dir)).find((line) => line.type === 'cohost-reply')!;
  assert.deepEqual(reply, { t: 0.2, type: 'cohost-reply', reply: 1, durationSec: 1.2, cut: false, text: 'Short and sweet.' });
});
