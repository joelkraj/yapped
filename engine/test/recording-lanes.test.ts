import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { LiveRecording } from '../src/live/recording.js';
import { compose } from '../src/live/compose.js';
import type { LaneManifest } from '../src/live/lane.js';
import { LiveRecordingBefore } from './fixtures/recording-before-lanes.js';
import { voice } from './fixtures/lane-voice.js';

// The capture side (project.ts) reads where projects live when it is first imported.
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-capture-'));

const RATE = LIVE_SAMPLE_RATE;
const here = path.dirname(fileURLToPath(import.meta.url));

/** A project folder whose camera side has already written its timeline (no camera track, so no preview is tried). */
async function project(name: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), `yapped-lanes-${name}-`));
  const timeline = { version: 1, sessionId: 'session', createdAt: '2026-11-25T03:13:11.000Z', durationSec: 400, tracks: [{ id: 'creator-mic', kind: 'audio', file: 'tracks/creator-mic.wav', offsetSec: -0.045, durationSec: 400, sampleRate: 48000 }] };
  await fsp.writeFile(path.join(dir, 'timeline.json'), JSON.stringify(timeline, null, 2));
  return dir;
}

/** One clock for both recordings: the old one reads Date.now, the new one is handed it. */
function fakeClock(t: TestContext, start: number) {
  let now = start;
  t.mock.method(Date, 'now', () => now);
  return { set: (at: number) => void (now = at), get now() { return now; }, clock: { now: () => now, mono: () => now - start } };
}

type Op =
  | { at: number; kind: 'attach' }
  | { at: number; kind: 'note'; entry: Record<string, unknown> }
  | { at: number; kind: 'audio'; reply: number; pcm: Buffer }
  | { at: number; kind: 'text'; reply: number; text: string }
  | { at: number; kind: 'played'; reply: number; atEpochMs: number; again: boolean }
  | { at: number; kind: 'held'; reply: number }
  | { at: number; kind: 'cut'; reply: number; heardMs: number };

interface Replay {
  startEpoch: number;
  attachAt: number;
  recorded: { lines: number; cohostReplies: number; readerLines: number; cut: number; voiceBytes: number };
  notes: { at: number; entry: Record<string, unknown> }[];
  replies: { reply: number; from: number; samples: number; text: string[] }[];
  acks: ({ at: number; op: 'played'; reply: number; atEpochMs: number; again?: boolean } | { at: number; op: 'held'; reply: number } | { at: number; op: 'cut'; reply: number; heardMs: number })[];
}

/** What the live socket told the recording in that session, in order: its events, each reply's sound and words as they arrived, and the studio's acknowledgements. */
function replayOps(fx: Replay): Op[] {
  const ops: Op[] = [{ at: fx.attachAt, kind: 'attach' }];
  for (const note of fx.notes) ops.push({ at: note.at, kind: 'note', entry: note.entry });
  for (const r of fx.replies) {
    const pcm = voice(r.reply, r.samples);
    if (r.reply < 0) {
      // The reader's line: sent whole, and timed by the engine itself, 80 ms on (as socket.ts does).
      ops.push({ at: r.from, kind: 'audio', reply: r.reply, pcm }, { at: r.from, kind: 'text', reply: r.reply, text: r.text.join('') }, { at: r.from, kind: 'played', reply: r.reply, atEpochMs: r.from + 80, again: false });
      continue;
    }
    // The cohost's: 100 ms frames, four times faster than it plays, each sentence's words with its first sound.
    const frames = Math.ceil(r.samples / 2400);
    for (let k = 0; k < frames; k++) {
      const at = r.from + k * 25;
      r.text.forEach((text, j) => Math.floor((j * frames) / r.text.length) === k && ops.push({ at, kind: 'text', reply: r.reply, text }));
      ops.push({ at, kind: 'audio', reply: r.reply, pcm: pcm.subarray(k * 4800, Math.min(pcm.length, (k + 1) * 4800)) });
    }
  }
  for (const ack of fx.acks) {
    if (ack.op === 'played') ops.push({ at: ack.at, kind: 'played', reply: ack.reply, atEpochMs: ack.atEpochMs, again: ack.again === true });
    else if (ack.op === 'held') ops.push({ at: ack.at, kind: 'held', reply: ack.reply });
    else ops.push({ at: ack.at, kind: 'cut', reply: ack.reply, heardMs: ack.heardMs });
  }
  return ops.map((op, seq) => ({ op, seq })).sort((a, b) => a.op.at - b.op.at || a.seq - b.seq).map(({ op }) => op);
}

/** Tell a recording what happened. The old one has no `held` (it never heard of it). */
function apply(recording: LiveRecording | LiveRecordingBefore, op: Op, attach: () => void): void {
  if (op.kind === 'attach') attach();
  else if (op.kind === 'note') recording.note(op.entry);
  else if (op.kind === 'audio') recording.replyAudio(op.reply, op.pcm);
  else if (op.kind === 'text') recording.replyText(op.reply, op.text);
  else if (op.kind === 'played') recording.played(op.reply, op.atEpochMs, op.again);
  else if (op.kind === 'held') (recording as LiveRecording).held?.(op.reply);
  else recording.cut(op.reply, op.heardMs);
}

/** Run the same story through the old recording and a lane, letting the lane write as the session would (every second). */
async function both(t: TestContext, ops: Op[], startEpoch: number, options: ConstructorParameters<typeof LiveRecording>[0] = {}) {
  const clock = fakeClock(t, ops[0]!.at);
  const [oldDir, newDir] = await Promise.all([project('old'), project('new')]);
  const before = new LiveRecordingBefore();
  const after = new LiveRecording({ ...options, clock: clock.clock, flushMs: 3_600_000 });
  let flushedAt = clock.now;
  for (const op of ops) {
    clock.set(op.at);
    apply(before, op, () => before.attach(oldDir, startEpoch));
    apply(after, op, () => after.attach(newDir, startEpoch, '2026-11-25T03-13-11-614Z'));
    if (op.at - flushedAt >= 1000) {
      flushedAt = op.at;
      await after.flush();
    }
  }
  const [old, now] = await Promise.all([before.save(), after.save()]);
  return { oldDir, newDir, old: old!, now: now!, after };
}

const read = (dir: string, file: string) => fsp.readFile(path.join(dir, file));
const lines = async (dir: string) => (await fsp.readFile(path.join(dir, 'events', 'session.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);

test('a real session replayed through a lane composes to exactly the track, log and timeline the old end-of-session save wrote', async (t) => {
  // The bunker draft of 25 November (chain-haiku): its events, and the studio's played, held and
  // interrupted acknowledgements with their real timing, from its session.jsonl and live log.
  const fx = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'lane-replay-bunker.json'), 'utf8')) as Replay;
  const run = await both(t, replayOps(fx), fx.startEpoch);

  const [oldWav, newWav] = await Promise.all([read(run.oldDir, 'tracks/cohost-voice.wav'), read(run.newDir, 'tracks/cohost-voice.wav')]);
  assert.equal(newWav.length, oldWav.length);
  assert.ok(newWav.equals(oldWav), 'the cohost track differs from the old one');
  // (Except that the old save ran a reply's sentences together, "door.One dollar?", and a reply's text now
  // keeps the space between them: see compose.ts.)
  const respaced = (line: Record<string, unknown>) =>
    line.type === 'cohost-reply' && typeof line.text === 'string' ? { ...line, text: line.text.replace(/([a-z0-9][.!?]+["”')\]]*)(?=["“]?[A-Z])/g, '$1 ') } : line;
  const oldLog = await lines(run.oldDir);
  assert.notDeepEqual(oldLog.map(respaced), oldLog, 'the replayed session has no run-together sentences to check');
  assert.deepEqual(await lines(run.newDir), oldLog.map(respaced));
  assert.equal(String(await read(run.newDir, 'timeline.json')), String(await read(run.oldDir, 'timeline.json')));
  assert.deepEqual({ ...run.now, projectDir: '' }, { ...run.old, projectDir: '' });

  // And it is that session: as many voice lines and cut-offs as its real log, and a cohost track exactly as long as the one it recorded.
  const composed = await lines(run.newDir);
  assert.equal(composed.length, fx.recorded.lines);
  assert.equal(composed.filter((line) => line.type === 'cohost-reply').length, fx.recorded.cohostReplies);
  assert.equal(composed.filter((line) => line.type === 'reader-line').length, fx.recorded.readerLines);
  assert.equal(composed.filter((line) => line.cut === true).length, fx.recorded.cut);
  assert.equal(newWav.length - 44, fx.recorded.voiceBytes);

  // The lane is sealed, with every chunk's checksum, and the replies that were held and started again say so.
  const manifest = JSON.parse(await fsp.readFile(path.join(run.newDir, 'lanes', '2026-11-25T03-13-11-614Z', 'manifest.json'), 'utf8')) as LaneManifest;
  assert.equal(manifest.sealed, true);
  assert.equal(manifest.epoch, 1);
  assert.equal(manifest.clock.sessionStartEpochMs, fx.startEpoch);
  assert.ok(manifest.chunks.length >= 4 && manifest.chunks.every((chunk) => chunk.sealed && /^[0-9a-f]{64}$/.test(chunk.sha256 ?? '')));
  assert.deepEqual(manifest.gaps, []);
  const placed = (await fsp.readFile(path.join(run.newDir, 'lanes', 'placed.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { reply: number; heldAtSec?: number[]; playedAgain?: number });
  assert.deepEqual(placed.filter((p) => p.playedAgain).map((p) => p.reply), [25, 36]);
  assert.deepEqual(placed.filter((p) => p.heldAtSec).map((p) => p.reply), [25, 28, 36]);
});

test('the same session with its words handed over at their sound: a cut reply keeps the sentences heard, whole, and nothing else changes', async (t) => {
  // The bunker draft again, its cohost's words now marked as handed over with their first sound (as the
  // chain voice does), beside the same story told the old way.
  const fx = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'lane-replay-bunker.json'), 'utf8')) as Replay;
  const ops = replayOps(fx);
  const clock = fakeClock(t, ops[0]!.at);
  const [plainDir, timedDir] = await Promise.all([project('plain'), project('timed')]);
  const plain = new LiveRecording({ clock: clock.clock, flushMs: 3_600_000 });
  const timed = new LiveRecording({ clock: clock.clock, flushMs: 3_600_000 });
  const cohostReply = (reply: number) => reply > 0 && reply < 1_000_000;
  for (const op of ops) {
    clock.set(op.at);
    apply(plain, op, () => plain.attach(plainDir, fx.startEpoch, 'plain'));
    if (op.kind === 'text' && cohostReply(op.reply)) timed.replyText(op.reply, op.text, true);
    else apply(timed, op, () => timed.attach(timedDir, fx.startEpoch, 'timed'));
  }
  await Promise.all([plain.save(), timed.save()]);

  // The sound is the same: only what is said to have been heard of a cut reply changes.
  assert.ok((await read(timedDir, 'tracks/cohost-voice.wav')).equals(await read(plainDir, 'tracks/cohost-voice.wav')));
  const [before, after] = await Promise.all([lines(plainDir), lines(timedDir)]);
  assert.equal(after.length, before.length);
  const sentencesOf = new Map(fx.replies.map((r) => [r.reply, r.text.map((text) => text.trim())]));
  let cutLines = 0;
  let guessedWrong = 0;
  for (let i = 0; i < after.length; i++) {
    const [was, now] = [before[i]!, after[i]!];
    if (!(now.type === 'cohost-reply' && now.cut === true)) {
      assert.deepEqual(now, was);
      continue;
    }
    cutLines += 1;
    const { text, cutPartWay, ...rest } = now;
    const { text: guessed, ...restBefore } = was;
    assert.deepEqual(rest, restBefore);
    // Whole sentences of that reply, from its start, and nothing else.
    const sentences = sentencesOf.get(now.reply as number)!;
    const k = [...sentences.keys(), sentences.length].find((n) => sentences.slice(0, n).join(' ') === text);
    assert.ok(k !== undefined, `reply ${now.reply}: "${text}" is not whole sentences of "${sentences.join(' ')}"`);
    if (k < sentences.length) assert.ok(cutPartWay === undefined || sentences.slice(k).join(' ').startsWith(cutPartWay as string), `reply ${now.reply}: cut part way through "${cutPartWay}"`);
    if (guessed !== text) guessedWrong += 1;
  }
  assert.equal(cutLines, fx.recorded.cut);
  // (In this session the share of the letters and the whole sentences disagree on all 13 cut replies.)
  assert.ok(guessedWrong > 0, 'the old guess and the sentences agreed on every cut reply');

  // Each sentence is placed on the session clock, and a sentence marked heard had finished sounding before the cut.
  const placed = (await fsp.readFile(path.join(timedDir, 'lanes', 'placed.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { reply: number; startSample: number; samples: number; cut: boolean; sentences?: { text: string; startSample: number; samples: number; heard: string }[] });
  for (const p of placed.filter((p) => cohostReply(p.reply))) {
    assert.ok(p.sentences?.length, `reply ${p.reply} has its sentences`);
    const end = p.startSample + p.samples; // where the cut fell (or the reply ended)
    for (const sentence of p.sentences!) {
      if (sentence.heard === 'all') assert.ok(sentence.startSample + sentence.samples - 0.15 * RATE <= end, `reply ${p.reply}: "${sentence.text}" ends after the cut`);
      if (sentence.heard === 'none') assert.ok(sentence.startSample >= end, `reply ${p.reply}: "${sentence.text}" began before the cut`);
      if (sentence.heard === 'part') assert.ok(sentence.startSample < end && end < sentence.startSample + sentence.samples);
    }
    if (!p.cut) assert.ok(p.sentences!.every((sentence) => sentence.heard === 'all'));
  }
});

test('overlapping voices clip in the same order, and every odd thing the old save did with replies it still does', async (t) => {
  const start = 1_800_000_000_000;
  const at = (sec: number) => start + Math.round(sec * 1000);
  const ops: Op[] = [
    // Before the recording is tied to a project: kept, and written when it is.
    { at: at(-2), kind: 'note', entry: { type: 'ready', voice: 'x' } }, // before the camera started: left out
    { at: at(0.5), kind: 'note', entry: { type: 'game', phase: 'intro', board: { items: ['a', 'b'] } } },
    { at: at(0.6), kind: 'audio', reply: 1, pcm: voice(1, RATE, 26000) },
    { at: at(0.7), kind: 'attach' },
    // The reader, the cohost and a murmur on top of each other, loud enough to clip.
    { at: at(0.9), kind: 'audio', reply: -1, pcm: voice(-1, 2 * RATE, 30000) },
    { at: at(0.9), kind: 'text', reply: -1, text: 'First up: a flamethrower.' },
    { at: at(0.9), kind: 'played', reply: -1, atEpochMs: at(1), again: false },
    { at: at(1.0), kind: 'text', reply: 1, text: 'Six.' },
    { at: at(1.1), kind: 'text', reply: 1, text: ' Big fire, and I hold it.' },
    { at: at(1.4), kind: 'played', reply: 1, atEpochMs: at(1.5), again: false },
    { at: at(1.6), kind: 'played', reply: 1, atEpochMs: at(9), again: false }, // a second ack without `again` is ignored
    { at: at(2.0), kind: 'audio', reply: 1_000_001, pcm: voice(1_000_001, RATE / 2, 25000) },
    { at: at(2.0), kind: 'text', reply: 1_000_001, text: 'Mm.' },
    { at: at(2.0), kind: 'played', reply: 1_000_001, atEpochMs: at(2.08), again: false },
    // Cut off before any of it arrived: a cut for a reply never heard of is ignored.
    { at: at(3.0), kind: 'cut', reply: 7, heardMs: 100 },
    // Held under the creator's voice, started again, then cut off; audio still arriving after the cut is kept but not heard.
    { at: at(4.0), kind: 'text', reply: 2, text: 'Ha! Heard that one. Chat, he said the bad word.' },
    { at: at(4.0), kind: 'audio', reply: 2, pcm: voice(2, 2 * RATE) },
    { at: at(4.1), kind: 'played', reply: 2, atEpochMs: at(5), again: false },
    { at: at(4.2), kind: 'held', reply: 2 },
    { at: at(5.5), kind: 'played', reply: 2, atEpochMs: at(6), again: true },
    { at: at(6.8), kind: 'cut', reply: 2, heardMs: 800 },
    { at: at(6.9), kind: 'cut', reply: 2, heardMs: 1500 }, // only the first cut counts
    { at: at(7.0), kind: 'audio', reply: 2, pcm: voice(3, RATE) },
    // Never played; played before the camera started; empty.
    { at: at(8.0), kind: 'audio', reply: 3, pcm: voice(3, RATE) },
    { at: at(8.0), kind: 'text', reply: 3, text: 'Never heard.' },
    { at: at(8.5), kind: 'audio', reply: 4, pcm: voice(4, RATE) },
    { at: at(8.5), kind: 'played', reply: 4, atEpochMs: start - 500, again: false },
    { at: at(8.6), kind: 'played', reply: 5, atEpochMs: at(8.6), again: false },
    // Cut within 50 ms of its end: heard whole.
    { at: at(10), kind: 'audio', reply: 6, pcm: voice(6, RATE) },
    { at: at(10), kind: 'text', reply: 6, text: 'One dollar.' },
    { at: at(10.1), kind: 'played', reply: 6, atEpochMs: at(10.2), again: false },
    { at: at(11.3), kind: 'cut', reply: 6, heardMs: 970 },
    // An event that carries its own t keeps it, as before.
    { at: at(12), kind: 'note', entry: { type: 'odd', t: 3.5 } },
  ];
  const run = await both(t, ops, start, { chunkSeconds: 0.5 });
  const [oldWav, newWav] = await Promise.all([read(run.oldDir, 'tracks/cohost-voice.wav'), read(run.newDir, 'tracks/cohost-voice.wav')]);
  assert.ok(newWav.equals(oldWav), 'the mix differs from the old one');
  assert.equal(String(await read(run.newDir, 'events/session.jsonl')), String(await read(run.oldDir, 'events/session.jsonl')));
  // (Something did clip, so the order of adding mattered.)
  const samples = new Int16Array(newWav.buffer, newWav.byteOffset + 44, (newWav.length - 44) / 2);
  assert.ok(samples.some((s) => s === 32767) && samples.some((s) => s === -32768));

  // Composing again, a window of a quarter second at a time, changes nothing.
  await compose(run.newDir, { windowSeconds: 0.25 });
  assert.ok((await read(run.newDir, 'tracks/cohost-voice.wav')).equals(oldWav));
  assert.equal(String(await read(run.newDir, 'events/session.jsonl')), String(await read(run.oldDir, 'events/session.jsonl')));
});

test('composing a long lane holds a window of the track in memory, never the track', async (t) => {
  const start = 1_800_000_000_000;
  const clock = fakeClock(t, start);
  const dir = await project('long');
  const recording = new LiveRecording({ clock: clock.clock, flushMs: 3_600_000 });
  recording.attach(dir, start, 'long-connection');
  // Fifteen minutes of a show: a six-second reply every eight seconds, arriving in 100 ms pieces.
  const replies = (15 * 60) / 8;
  const line = voice(9, 6 * RATE);
  for (let reply = 1; reply <= replies; reply++) {
    clock.set(start + reply * 8000 - 500);
    recording.note({ type: 'cohost-start', reply });
    recording.replyText(reply, `Line ${reply}.`);
    for (let at = 0; at < line.length; at += 4800) recording.replyAudio(reply, line.subarray(at, at + 4800));
    recording.played(reply, start + reply * 8000);
    await recording.flush();
  }
  // While it was written, the lane held no more than a reply's worth of audio.
  assert.ok(recording.stats()!.highWaterBytes <= 6 * RATE * 2, `held ${recording.stats()!.highWaterBytes} bytes`);

  const trackSec = Math.floor(replies) * 8 + 6;
  const trackBytes = trackSec * RATE * 2;
  const gauge = () => {
    const { heapUsed, arrayBuffers } = process.memoryUsage();
    return heapUsed + arrayBuffers;
  };
  const baseline = gauge();
  let peak = baseline;
  const sampler = setInterval(() => (peak = Math.max(peak, gauge())), 2);
  const saved = await recording.save();
  clearInterval(sampler);
  peak = Math.max(peak, gauge());

  const wav = path.join(dir, 'tracks', 'cohost-voice.wav');
  assert.equal(fs.statSync(wav).size, 44 + trackBytes);
  assert.equal(saved!.cohostVoiceSec, trackSec);
  // The old save held every reply (32 MB here) and then a buffer the length of the track (43 MB).
  const grew = peak - baseline;
  assert.ok(grew < trackBytes / 4, `composing grew memory by ${(grew / 1e6).toFixed(1)} MB for a ${(trackBytes / 1e6).toFixed(1)} MB track`);
  // Spot check: the last reply is where it was played, sample for sample.
  const handle = await fsp.open(wav, 'r');
  const got = Buffer.alloc(line.length);
  await handle.read(got, 0, got.length, 44 + (trackSec - 6) * RATE * 2);
  await handle.close();
  assert.ok(got.equals(line));
});

test('a connection killed in the middle of writing leaves its finished chunks and events, and the recovery says what is missing', { timeout: 180_000 }, async (t) => {
  const dir = await project('killed');
  const start = Date.now();
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(here, 'fixtures', 'lane-writer-child.ts'), dir, String(start)], { cwd: path.join(here, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', (data) => (errors += data));
  const exited = new Promise((resolve) => child.on('exit', resolve));
  t.after(() => void child.kill('SIGKILL'));
  const manifestFile = path.join(dir, 'lanes', 'killed-connection', 'manifest.json');
  // The writer says when it is recording. Starting a node process with tsx took more than the 30 s below
  // on a loaded machine, so the 30 s for its chunks counts from there, not from the spawn.
  const attached = new Promise<void>((resolve) => child.stdout.on('data', (data) => void (String(data).includes('attached') && resolve())));
  await Promise.race([attached, exited]);
  let sealedBefore = 0;
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; ) {
    const manifest = await fsp.readFile(manifestFile, 'utf8').then((raw) => JSON.parse(raw) as LaneManifest, () => null);
    sealedBefore = manifest?.chunks.filter((chunk) => chunk.sealed).length ?? 0;
    if (sealedBefore >= 6) break;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.ok(sealedBefore >= 6, `the writer never got going: ${errors}`);
  child.kill('SIGKILL');
  await exited;

  const result = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.equal(result.lanes.length, 1);
  const lane = result.lanes[0]!;
  const recovered = lane.recovered!;
  assert.equal(lane.endedBy, 'recovered');
  // Every chunk it had sealed is there and checks out; the one it was writing is kept up to its last whole sample.
  assert.ok(recovered.chunks.verified >= sealedBefore, `verified ${recovered.chunks.verified} of ${sealedBefore}`);
  assert.deepEqual(recovered.chunks.damaged, []);
  assert.ok(recovered.lastCheckpoint && recovered.lastDataSec! > 0);
  assert.match(recovered.note, /not sealed/);
  // The voice arrived twenty times faster than it plays, so it reaches well past the last write, and the note says how far.
  assert.match(recovered.note, new RegExp(`last written to at ${recovered.lastDataSec!.toFixed(1)} s`));
  assert.ok(recovered.audioUntilSec! > recovered.lastDataSec! + 1, `voice to ${recovered.audioUntilSec} s, last written at ${recovered.lastDataSec} s`);
  assert.match(recovered.note, new RegExp(`plays on to ${recovered.audioUntilSec!.toFixed(1)} s`));
  assert.equal(lane.missingAudioSec, 0);

  // What was recovered is placed exactly: each reply where it was played, sample for sample, as far as it got.
  const wav = await read(dir, 'tracks/cohost-voice.wav');
  const placed = (await fsp.readFile(path.join(dir, 'lanes', 'placed.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { reply: number; startSample: number; samples: number });
  assert.ok(placed.length >= 2);
  for (const p of placed) {
    assert.equal(p.startSample, (p.reply - 1) * 2 * RATE);
    const heard = wav.subarray(44 + p.startSample * 2, 44 + (p.startSample + p.samples) * 2);
    assert.ok(heard.equals(voice(p.reply, 2 * RATE).subarray(0, p.samples * 2)), `reply ${p.reply} is not what was sent`);
  }
  // Its events are there up to where it stopped (the last reply's may have been written just before or after it).
  const started = (await lines(dir)).filter((line) => line.type === 'cohost-start').map((line) => line.reply as number);
  const count = (list: number[]) => (list.every((reply, i) => reply === i + 1) ? list.length : -1);
  assert.ok(count(started) > 0 && count(placed.map((p) => p.reply)) > 0 && Math.abs(count(started) - placed.length) <= 1, `events ${started} and voices ${placed.map((p) => p.reply)}`);
  // The last reply is recorded as cut by the crash exactly when the writer had not yet marked it done:
  // then the kill landed while its sound was still arriving, and it is placed as far as it got, its words
  // (which came ahead of its sound) not claimed as heard. One marked done is whole. So are the ones before it.
  const last = placed.at(-1)!;
  const recordedSec = Math.round((last.samples / RATE) * 1000) / 1000;
  // (Its whole lines: a line after the last newline was torn by the kill and is not read.)
  const segmentLines = (await fsp.readFile(path.join(dir, 'lanes', 'killed-connection', 'segments.jsonl'), 'utf8')).split('\n').slice(0, -1);
  const short = !segmentLines.map((line) => JSON.parse(line) as { kind: string; reply: number }).some((fact) => fact.kind === 'done' && fact.reply === last.reply);
  assert.deepEqual(recovered.cutShort, short ? { reply: last.reply, recordedSec } : null);
  const replies = (await lines(dir)).filter((line) => line.type === 'cohost-reply');
  for (const line of replies) {
    if (line.reply === last.reply && short) assert.deepEqual([line.cut, line.cutByCrash, line.text, line.cutPartWay], [true, true, '', `Line ${last.reply}.`]);
    else assert.deepEqual([line.cut, line.cutByCrash, line.text], [false, undefined, `Line ${line.reply as number}.`]);
  }

  // Composing again changes nothing.
  const again = await compose(dir, { staleAfterMs: 0, preview: false });
  assert.deepEqual(again.lanes[0]!.recovered, recovered);
  assert.ok((await read(dir, 'tracks/cohost-voice.wav')).equals(wav));
});

test('a torn tail: a half-written line is left out, missing audio is silence and counted, and a chunk that no longer matches its checksum is named', async (t) => {
  const start = 1_800_000_000_000;
  const clock = fakeClock(t, start);
  const whole = await project('whole');
  const recording = new LiveRecording({ clock: clock.clock, chunkSeconds: 1, flushMs: 3_600_000, checkpointMs: 0 });
  recording.attach(whole, start, 'torn');
  // Five replies of 1.5 s, played two seconds apart: 7.5 s of audio in eight one-second chunks.
  for (let reply = 1; reply <= 5; reply++) {
    clock.set(start + reply * 2000);
    recording.note({ type: 'cohost-start', reply });
    recording.replyAudio(reply, voice(reply, 1.5 * RATE));
    recording.played(reply, start + 1000 + (reply - 1) * 2000);
    recording.replyDone(reply);
  }
  await recording.flush();
  // The lane as a crash would have left it, in a project of its own.
  const torn = await project('torn');
  await fsp.cp(path.join(whole, 'lanes', 'torn'), path.join(torn, 'lanes', 'torn'), { recursive: true });
  await recording.save();
  const lane = path.join(torn, 'lanes', 'torn');
  // The last quarter second never reached the disk, each journal was cut off mid-line, and one byte of a sealed chunk changed.
  await fsp.truncate(path.join(lane, 'audio-000007.pcm'), 12_000);
  await fsp.appendFile(path.join(lane, 'segments.jsonl'), '{"kind":"audio","reply":6,"chu');
  await fsp.appendFile(path.join(lane, 'events.jsonl'), '{"at":18000000');
  const chunk1 = path.join(lane, 'audio-000001.pcm');
  const bytes = await fsp.readFile(chunk1);
  bytes[1000] ^= 0xff;
  await fsp.writeFile(chunk1, bytes);

  const result = await compose(torn, { staleAfterMs: 0, preview: false });
  const recovered = result.lanes[0]!.recovered!;
  assert.deepEqual(recovered.chunks.damaged, [1]);
  assert.equal(recovered.segments.tornBytes, '{"kind":"audio","reply":6,"chu'.length);
  assert.equal(recovered.events.tornBytes, '{"at":18000000'.length);
  assert.equal(recovered.events.lines, 5);
  assert.equal(recovered.missingAudioSec, 0.25);
  assert.match(recovered.note, /0\.25 s of reply audio/);
  assert.match(recovered.note, /Chunks 1 do not match/);
  assert.deepEqual(result.lanes[0]!.damagedChunks, [1]);

  // Everything else is exactly what the whole lane composed to.
  const expected = Buffer.from(await read(whole, 'tracks/cohost-voice.wav'));
  // (Reply 1 starts at 1 s, so the changed byte 1000 of chunk 1 is its byte 49 000; reply 5 starts at 9 s and lost its last 12 000 bytes.)
  expected[44 + 48_000 + 49_000] ^= 0xff;
  expected.fill(0, 44 + 9 * 48_000 + 60_000, 44 + 9 * 48_000 + 72_000);
  assert.ok((await read(torn, 'tracks/cohost-voice.wav')).equals(expected));
  // Reply 5 was still playing (9 s to 10.5 s) when the writer last wrote, at 10 s, but it was marked done:
  // all of it had arrived. It is whole, as in the whole lane (its lost quarter second is silence), and so is every line.
  assert.equal(recovered.cutShort, null);
  assert.equal(String(await read(torn, 'events/session.jsonl')), String(await read(whole, 'events/session.jsonl')));
});

test('two connections in one capture compose onto one timeline, each line saying whose it was', async (t) => {
  const start = 1_800_000_000_000;
  const clock = fakeClock(t, start);
  const dir = await project('two');
  const reference = await project('one');
  const before = new LiveRecordingBefore();
  before.attach(reference, start);
  // The first segment's connection, then the next one's (opened while the first's last line still plays).
  const first = new LiveRecording({ clock: clock.clock, chunkSeconds: 1, flushMs: 3_600_000 });
  const second = new LiveRecording({ clock: clock.clock, chunkSeconds: 1, flushMs: 3_600_000 });
  const say = (recording: LiveRecording, reply: number, sec: number, seconds: number, offset: number) => {
    clock.set(start + sec * 1000 - 300);
    const pcm = voice(reply + offset, seconds * RATE, 20000);
    recording.note({ type: 'cohost-start', reply });
    recording.replyText(reply, `Line ${reply} of ${offset ? 'two' : 'one'}.`);
    recording.replyAudio(reply, pcm);
    recording.played(reply, start + sec * 1000);
    // The same story told to the old recording as one connection (its replies numbered apart).
    before.note({ type: 'cohost-start', reply });
    before.replyText(reply + offset, `Line ${reply} of ${offset ? 'two' : 'one'}.`);
    before.replyAudio(reply + offset, pcm);
    before.played(reply + offset, start + sec * 1000);
  };
  clock.set(start + 500);
  first.attach(dir, start, 'segment-one');
  say(first, 1, 2, 3, 0);
  say(first, 2, 8, 4, 0);
  clock.set(start + 10_000);
  second.attach(dir, start, 'segment-two');
  say(second, 1, 11, 2, 100); // over the end of the first connection's last line
  say(second, 2, 20, 3, 100);
  await first.flush();

  // While the second is still recording, composing leaves it out and says why.
  await first.save();
  let result = await compose(dir, { preview: false });
  assert.deepEqual(result.skipped, [{ id: 'segment-two', why: 'it is still recording' }]);
  assert.equal(result.cohostVoiceSec, 12);

  const saved = await second.save();
  result = await compose(dir, { preview: false });
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(result.lanes.map((lane) => [lane.id, lane.epoch, lane.placed]), [['segment-one', 1, 2], ['segment-two', 2, 2]]);
  assert.equal(saved!.cohostVoiceSec, 23);
  await before.save();
  assert.ok((await read(dir, 'tracks/cohost-voice.wav')).equals(await read(reference, 'tracks/cohost-voice.wav')), 'the two lanes do not mix to the single-connection track');

  const composed = await lines(dir);
  assert.deepEqual(
    composed.map((line) => [line.t, line.type, line.reply, line.lane]),
    [
      [1.7, 'cohost-start', 1, 'segment-one'],
      [2, 'cohost-reply', 1, 'segment-one'],
      [7.7, 'cohost-start', 2, 'segment-one'],
      [8, 'cohost-reply', 2, 'segment-one'],
      [10.7, 'cohost-start', 1, 'segment-two'],
      [11, 'cohost-reply', 1, 'segment-two'],
      [19.7, 'cohost-start', 2, 'segment-two'],
      [20, 'cohost-reply', 2, 'segment-two'],
    ],
  );
  const timeline = JSON.parse(String(await read(dir, 'timeline.json'))) as { tracks: { id: string; durationSec: number }[]; events: string };
  assert.equal(timeline.tracks.find((track) => track.id === 'cohost-voice')?.durationSec, 23);
  assert.equal(timeline.events, 'events/session.jsonl');
});

test('a project recorded before lanes is left as it was', async () => {
  const dir = await project('old-style');
  await fsp.mkdir(path.join(dir, 'tracks'));
  await fsp.writeFile(path.join(dir, 'tracks', 'cohost-voice.wav'), 'the old track');
  const result = await compose(dir);
  assert.equal(result.lanes.length, 0);
  assert.equal(String(await read(dir, 'tracks/cohost-voice.wav')), 'the old track');
});

test('a wall clock set forwards mid-session is written down as a discontinuity, not hidden', async (t) => {
  const start = 1_800_000_000_000;
  let wall = start;
  let mono = 0;
  const dir = await project('clock');
  const recording = new LiveRecording({ clock: { now: () => wall, mono: () => mono }, flushMs: 3_600_000 });
  t.after(() => void recording.save().catch(() => undefined));
  recording.attach(dir, start, 'clock');
  for (let i = 1; i <= 10; i++) {
    wall += 1000;
    mono += 1000;
    // (A little drift is no step.)
    if (i % 4 === 0) wall += 40;
    if (i === 6) wall += 3_600_000;
    recording.note({ type: 'tick', i });
  }
  await recording.flush();
  const manifest = JSON.parse(await fsp.readFile(path.join(recording.laneDir!, 'manifest.json'), 'utf8')) as LaneManifest;
  assert.deepEqual(manifest.discontinuities.map((step) => [step.atSec, step.stepMs]), [[6, 3_600_000]]);
});

test('the creator mic has a real header from its first byte, a sidecar, and lengths brought up to date at a checkpoint', async () => {
  const capture = await import('../src/project.js');
  const session = await capture.createSession();
  const mic = capture.openTrack(session, { trackId: 'creator-mic', format: 'pcm', sampleRate: 48000 });
  const file = path.join(session.dir, 'tracks', 'creator-mic.wav');
  const settle = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  };
  await settle(() => fs.existsSync(file) && fs.statSync(file).size >= 44 && fs.existsSync(path.join(session.dir, 'tracks', 'creator-mic.json')));
  let header = fs.readFileSync(file).subarray(0, 44);
  assert.equal(header.toString('ascii', 0, 4), 'RIFF');
  assert.equal(header.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(header.readUInt16LE(22), 1);
  assert.equal(header.readUInt32LE(24), 48000);
  assert.equal(header.readUInt32LE(40), 0); // still recording: "read to the end"
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(session.dir, 'tracks', 'creator-mic.json'), 'utf8')).sampleRate, 48000);

  const second = Buffer.alloc(48000 * 2, 7);
  for (let i = 0; i < 20; i++) mic.append(second.subarray(i * 4800, (i + 1) * 4800));
  await settle(() => fs.statSync(file).size === 44 + 96000);
  await capture.checkpointSession(session);
  header = fs.readFileSync(file).subarray(0, 44);
  assert.equal(header.readUInt32LE(40), 96000);
  assert.equal(header.readUInt32LE(4), 36 + 96000);
  const sidecar = JSON.parse(fs.readFileSync(path.join(session.dir, 'tracks', 'creator-mic.json'), 'utf8')) as { sampleRate: number; channels: number; dataBytes: number };
  assert.deepEqual([sidecar.sampleRate, sidecar.channels, sidecar.dataBytes], [48000, 1, 96000]);
  mic.close();
});

test('after an engine restart a capture session can still be finished, and the lane its dead connection left goes on the timeline', async (t) => {
  const tools = await import('../src/ffmpeg.js').then((ffmpeg) => ffmpeg.run('ffmpeg', ['-version']).then(() => ffmpeg, () => null));
  if (!tools) return t.skip('ffmpeg is not installed');
  const capture = await import('../src/project.js');
  const session = await capture.createSession();
  // Two seconds of camera (fragmented, as the studio's recorder writes it) and of mic.
  const made = path.join(os.tmpdir(), `yapped-cam-${process.pid}.mp4`);
  await tools.ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=15', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', made]);
  const cam = capture.openTrack(session, { trackId: 'creator-cam', format: 'media', ext: 'mp4' });
  const mic = capture.openTrack(session, { trackId: 'creator-mic', format: 'pcm', sampleRate: 48000 });
  cam.append(await fsp.readFile(made));
  mic.append(Buffer.alloc(2 * 48000 * 2));
  // A live connection was recording into it; it died with the engine before sealing its lane.
  const start = Date.now() - 5000;
  const scratch = await project('scratch');
  const recording = new LiveRecording({ flushMs: 3_600_000 });
  recording.attach(scratch, start, 'died-with-the-engine');
  recording.note({ type: 'cohost-start', reply: 1 });
  recording.replyText(1, 'Hello there.');
  recording.replyAudio(1, voice(1, RATE));
  recording.played(1, start + 500);
  await recording.flush();
  await fsp.cp(recording.laneDir!, path.join(session.dir, 'lanes', 'died-with-the-engine'), { recursive: true });
  await recording.save();
  cam.close();
  mic.close();
  await new Promise((resolve) => setTimeout(resolve, 100));

  // The engine starts again: nothing in memory, only what is in the project.
  const restarted = (await import('../src/project.js?after-restart')) as typeof capture;
  const found = restarted.getSession(session.id);
  assert.ok(found, 'the session was not found after the restart');
  assert.deepEqual([...found.tracks.keys()].sort(), ['creator-cam', 'creator-mic']);
  assert.equal(found.tracks.get('creator-mic')!.sampleRate, 48000);
  assert.equal(found.tracks.get('creator-mic')!.bytes, 2 * 48000 * 2);
  // A studio reconnecting a track after the restart must not start the recorded file again from empty.
  assert.throws(() => restarted.openTrack(found, { trackId: 'creator-mic', format: 'pcm', sampleRate: 48000 }), /can only be finished/);
  assert.throws(() => restarted.openTrack(found, { trackId: 'guest-mic', format: 'pcm', sampleRate: 48000 }), /can only be finished/);
  assert.equal(fs.statSync(path.join(session.dir, 'tracks', 'creator-mic.wav')).size, 44 + 2 * 48000 * 2);

  const report = await restarted.finishSession(found, { wallDurationMs: 2000 } as never);
  assert.equal(report.mic.sampleRate, 48000);
  assert.ok(Math.abs(report.mic.durationSec - 2) < 0.01);
  const timeline = JSON.parse(String(await read(session.dir, 'timeline.json'))) as { tracks: { id: string; durationSec: number }[]; events?: string };
  assert.deepEqual(timeline.tracks.map((track) => track.id).sort(), ['cohost-voice', 'creator-cam', 'creator-mic']);
  assert.equal(timeline.events, 'events/session.jsonl');
  assert.equal(timeline.tracks.find((track) => track.id === 'cohost-voice')!.durationSec, 1.5);
  const composed = JSON.parse(String(await read(session.dir, 'lanes/composed.json'))) as { lanes: { recovered: { note: string } | null }[] };
  assert.match(composed.lanes[0]!.recovered!.note, /not sealed/);
  // Once finished, it is not found again.
  assert.equal(((await import('../src/project.js?another-restart')) as typeof capture).getSession(session.id), undefined);
});
