import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';

/**
 * The recording as the live socket drives it: a studio connection tied to a capture session writes its
 * own lane (named after the connection) as the session goes, and on finalize the lane is sealed and
 * composed onto the project's timeline before the studio is told where it went. Everything outside the
 * engine is a stand-in (SessionParts), and the projects folder is a temporary one.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-recording-socket-'));
delete process.env.YAPPED_INITIATIVE;
delete process.env.YAPPED_PRODUCE_TESTS;
const { handleLiveSocket } = await import('../src/live/socket.js');
const { createSession } = await import('../src/project.js');
const { projectsDir } = await import('../src/config.js');
type LiveCohost = import('../src/live/grok-voice.js').LiveCohost;
type LiveCohostHandlers = import('../src/live/grok-voice.js').LiveCohostHandlers;
type SessionParts = import('../src/live/socket.js').SessionParts;

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Each wait returns as soon as what it waits for is there. Its deadline is only how long to give up after:
// 60 s, because under a loaded machine 5, 10 and 20 s were beaten by the load, not by anything missing.
async function until<T>(what: string, probe: () => T | undefined | null | false, ms = 60_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = probe();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

class Studio extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  received: unknown[] = [];
  send(data: unknown) {
    this.received.push(data);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
  command(command: Record<string, unknown>) {
    this.emit('message', Buffer.from(JSON.stringify(command)), false);
  }
  /** What it was told as JSON (audio went as Buffers). */
  told(): Record<string, unknown>[] {
    return this.received.filter((data): data is string => typeof data === 'string').map((data) => JSON.parse(data) as Record<string, unknown>);
  }
}

test('a live connection writes its own lane while the session runs, and finalize seals and composes it onto the timeline', async (t) => {
  const capture = await createSession();
  // The camera side has finished, so its timeline is there for the voice track to be added to (no camera
  // track, so no preview is tried).
  await fsp.writeFile(
    path.join(capture.dir, 'timeline.json'),
    JSON.stringify({ version: 1, sessionId: capture.id, createdAt: capture.createdAt, durationSec: 30, tracks: [] }, null, 2),
  );

  const studio = new Studio();
  t.after(() => studio.close());
  let handlers!: LiveCohostHandlers;
  const cohost: LiveCohost = {
    appendAudio: () => undefined,
    sendText: () => undefined,
    note: () => undefined,
    remember: () => undefined,
    interject: () => undefined,
    creatorTalkingFor: () => 0,
    interrupted: () => undefined,
    floorBusy: () => false,
    quietSince: () => 0,
    close: () => undefined,
  };
  const parts: Partial<SessionParts> = {
    openCohost: (_model, _persona, _given, h) => {
      handlers = h;
      return cohost;
    },
    createReader: () => ({ voice: 'test', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
    openEars: async () => null,
    think: async () => null,
    thinkWell: async () => null,
    judgeBid: async () => null,
  };
  const url = new URL(`ws://localhost/live?${new URLSearchParams({ persona: 'gremlin', memory: 'off', name: 'Joel', model: 'gemini' })}`);
  const opened = Date.now();
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, url, parts);
  await settle();

  // The connection's id is its live log's name; its lane is named after it.
  const logs = path.join(projectsDir, '_live-logs');
  const connectionId = await until('the live log', () => fs.readdirSync(logs).find((file) => file.endsWith('.jsonl'))?.replace(/\.jsonl$/, ''));
  const startedAt = Date.now() - 200;
  studio.command({ type: 'recording', sessionId: capture.id, startedAtEpochMs: startedAt });
  const laneDir = path.join(capture.dir, 'lanes', connectionId);
  await until('the lane', () => fs.existsSync(path.join(laneDir, 'manifest.json')));

  // One reply: its words and a second of its sound, held under the creator's voice as it began, then played again.
  const samples = LIVE_SAMPLE_RATE;
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 8) * 9000), i * 2);
  handlers.onEvent({ type: 'cohost-start', reply: 1, latencyMs: 300 });
  handlers.onEvent({ type: 'cohost-text', delta: 'Bold of you to open with that.' });
  handlers.onAudio(pcm);
  handlers.onEvent({ type: 'cohost-done' });
  await until('the reply reaching the studio', () => studio.received.some((data) => Buffer.isBuffer(data)));
  const firstPlay = Date.now();
  studio.command({ type: 'played', reply: 1, atEpochMs: firstPlay });
  studio.command({ type: 'held', reply: 1 });
  const playedAgain = firstPlay + 700;
  studio.command({ type: 'played', reply: 1, atEpochMs: playedAgain, again: true });
  studio.command({ type: 'text', text: 'Okay that was fair.' });

  // While the session runs the lane is on disk, not only in memory.
  await until('the first flush', () => fs.existsSync(path.join(laneDir, 'segments.jsonl')) && fs.readFileSync(path.join(laneDir, 'segments.jsonl'), 'utf8').includes('"held"'));
  const running = JSON.parse(fs.readFileSync(path.join(laneDir, 'manifest.json'), 'utf8'));
  assert.equal(running.sealed, false);
  assert.equal(running.lane, connectionId);
  // The reply is marked done in the lane once all its sound is there, after that sound: recovery takes a
  // last reply with no done line as one a crash may have cut (see recoverLane).
  await until('the done line', () => fs.readFileSync(path.join(laneDir, 'segments.jsonl'), 'utf8').includes('"done"'));
  const facts = fs.readFileSync(path.join(laneDir, 'segments.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { kind: string; reply: number; bytes?: number });
  const doneAt = facts.findIndex((fact) => fact.kind === 'done' && fact.reply === 1);
  assert.ok(doneAt >= 0, 'reply 1 is marked done');
  assert.equal(facts[doneAt]!.bytes, pcm.length);
  assert.ok(facts.every((fact, i) => fact.kind !== 'audio' || fact.reply !== 1 || i < doneAt), 'all of its sound comes before its done line');

  studio.command({ type: 'finalize' });
  const saved = await until('the saved event', () => studio.told().find((event) => event.type === 'saved'));
  assert.equal(saved.projectDir, capture.dir);
  assert.equal(saved.onTimeline, true);
  assert.equal(saved.preview, null);
  assert.ok(Math.abs((saved.cohostVoiceSec as number) - ((playedAgain - startedAt) / 1000 + 1)) < 0.01, `cohost track ${saved.cohostVoiceSec} s`);

  const manifest = JSON.parse(fs.readFileSync(path.join(laneDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.sealed, true);
  assert.equal(manifest.endedBy, 'end');
  assert.equal(manifest.epoch, 1);
  assert.ok(manifest.chunks.length >= 1 && manifest.chunks.every((chunk: { sealed: boolean; sha256?: string }) => chunk.sealed && chunk.sha256));

  const placed = fs
    .readFileSync(path.join(capture.dir, 'lanes', 'placed.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const reply = placed.find((segment) => segment.reply === 1)!;
  assert.equal(reply.lane, connectionId);
  assert.equal(reply.playedAgain, 1, 'played again once');
  assert.equal((reply.heldAtSec as number[]).length, 1);
  assert.equal(reply.samples, samples);
  assert.equal(reply.startSample, Math.round(((playedAgain - startedAt) / 1000) * LIVE_SAMPLE_RATE));

  const lines = fs
    .readFileSync(path.join(capture.dir, 'events', 'session.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const said = lines.find((line) => line.type === 'cohost-reply');
  assert.equal(said?.text, 'Bold of you to open with that.');
  assert.ok(lines.some((line) => line.from === 'creator' && line.text === 'Okay that was fair.'));
  assert.ok(lines.every((line) => !('lane' in line)), 'one lane: the lines are as they always were');

  const timeline = JSON.parse(fs.readFileSync(path.join(capture.dir, 'timeline.json'), 'utf8'));
  assert.equal(timeline.events, 'events/session.jsonl');
  assert.ok(timeline.tracks.some((track: { id: string; file: string }) => track.id === 'cohost-voice' && track.file === 'tracks/cohost-voice.wav'));
  // (Well short of the 45 s a save would wait for a camera's timeline, live/recording.ts: it found this one there.)
  assert.ok(Date.now() - opened < 40_000, `took ${Date.now() - opened} ms`);
});

test('a chain reply cut off part way: the studio learns where each sentence sounds, and the record and the log keep only the sentences heard', async (t) => {
  const capture = await createSession();
  await fsp.writeFile(
    path.join(capture.dir, 'timeline.json'),
    JSON.stringify({ version: 1, sessionId: capture.id, createdAt: capture.createdAt, durationSec: 30, tracks: [] }, null, 2),
  );
  const studio = new Studio();
  t.after(() => studio.close());
  let handlers!: LiveCohostHandlers;
  const cut: number[] = [];
  const cohost: LiveCohost = {
    appendAudio: () => undefined,
    sendText: () => undefined,
    note: () => undefined,
    remember: () => undefined,
    interject: () => undefined,
    creatorTalkingFor: () => 0,
    interrupted: (playedMs) => void cut.push(playedMs),
    floorBusy: () => false,
    quietSince: () => 0,
    close: () => undefined,
  };
  const parts: Partial<SessionParts> = {
    openCohost: (_model, _persona, _given, h) => {
      handlers = h;
      return cohost;
    },
    createReader: () => ({ voice: 'test', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
    openEars: async () => null,
    think: async () => null,
    thinkWell: async () => null,
    judgeBid: async () => null,
  };
  const logs = path.join(projectsDir, '_live-logs');
  const before = new Set(fs.existsSync(logs) ? fs.readdirSync(logs) : []);
  const url = new URL(`ws://localhost/live?${new URLSearchParams({ persona: 'gremlin', memory: 'off', name: 'Joel', model: 'chain-haiku' })}`);
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, url, parts);
  await settle();
  const logName = await until('the live log', () => fs.readdirSync(logs).find((file) => file.endsWith('.jsonl') && !before.has(file)));
  const startedAt = Date.now() - 200;
  studio.command({ type: 'recording', sessionId: capture.id, startedAtEpochMs: startedAt });
  await until('the lane', () => fs.existsSync(path.join(capture.dir, 'lanes', logName.replace(/\.jsonl$/, ''), 'manifest.json')));

  // Reply 2 of the bunker draft, as the chain hands it over: each sentence's words, then its sound.
  const tone = (ms: number) => {
    const samples = Math.round((ms / 1000) * LIVE_SAMPLE_RATE);
    const pcm = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 6) * 8000), i * 2);
    return pcm;
  };
  handlers.onEvent({ type: 'cohost-start', reply: 1, latencyMs: 300 });
  handlers.onEvent({ type: 'cohost-text', delta: 'Knew it.' });
  handlers.onAudio(tone(700));
  handlers.onEvent({ type: 'cohost-text', delta: " Then let's see how you handle it." });
  handlers.onAudio(tone(900));
  await until('the reply reaching the studio', () => studio.told().filter((event) => event.type === 'cohost-text').length === 2);
  assert.deepEqual(studio.told().filter((event) => event.type === 'cohost-text').map((event) => event.atMs), [0, 700]);
  studio.command({ type: 'played', reply: 1, atEpochMs: Date.now() });
  // Talked over 0.9 s in: the second sentence had sounded for 0.2 s of its 0.9.
  studio.command({ type: 'interrupted', reply: 1, playedMs: 900 });
  handlers.onEvent({ type: 'cohost-done' });
  assert.deepEqual(cut, [900]);

  // (Read while it is being written: a line not finished yet is left for the next look.)
  const log = () =>
    fs
      .readFileSync(path.join(logs, logName), 'utf8')
      .split('\n')
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as Record<string, unknown>];
        } catch {
          return [];
        }
      });
  const said = await until('what it said, in the log', () => log().find((line) => line.type === 'cohost-said'));
  assert.equal(said.text, 'Knew it.');
  assert.ok(log().some((line) => line.type === 'trace' && /cut off part way through "Then let's see how you handle it\."/.test(String(line.what))));

  studio.command({ type: 'finalize' });
  await until('the saved event', () => studio.told().find((event) => event.type === 'saved'));
  const lines = fs
    .readFileSync(path.join(capture.dir, 'events', 'session.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const reply = lines.find((line) => line.type === 'cohost-reply')!;
  assert.equal(reply.cut, true);
  assert.equal(reply.text, 'Knew it.');
  assert.equal(reply.cutPartWay, "Then let's see how you handle it.");
  assert.equal(reply.durationSec, 0.9);
});
