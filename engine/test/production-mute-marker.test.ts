import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { test, type TestContext } from 'node:test';
import type { LiveEvent } from '@yapped/shared';

/**
 * A mute reaches the edit. Muting direction (or the cohost) and lifting it again used to show only in the
 * live log, as a notice to the creator, so the edit could not tell a stretch where the cohost was silenced
 * or direction was off from one where nothing happened. Each change is now kept the way a creator's
 * marker is: on the session clock in the recording's events, and in editorial.json. Every provider is a
 * stand-in; nothing leaves the machine.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-mute-marker-'));
delete process.env.YAPPED_INITIATIVE;
const { createDirection } = await import('../src/production/direction.js');
const { readEditorial } = await import('../src/editing/evidence.js');
const { handleLiveSocket } = await import('../src/live/socket.js');
const { createSession } = await import('../src/project.js');
type SessionParts = import('../src/live/socket.js').SessionParts;
type LiveCohost = import('../src/live/grok-voice.js').LiveCohost;
type LiveCohostHandlers = import('../src/live/grok-voice.js').LiveCohostHandlers;

const START = Date.parse('2026-12-04T12:00:00Z');
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test('each mute and unmute is kept on the session clock and written into editorial.json, a repeated press once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  const kept: Record<string, unknown>[] = [];
  const sent: LiveEvent[] = [];
  let cut = 0;
  const direction = createDirection({
    connectionId: 'conn',
    production: null,
    deck: null,
    cohostName: 'Gremlin',
    send: (event) => void sent.push(event),
    keep: (entry) => void kept.push(entry),
    log: () => undefined,
    game: () => null,
    quietFor: () => 0,
    aside: () => undefined,
    cutCohost: () => void (cut += 1),
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-mute-editorial-'));
  direction.attach(dir, START);
  t.mock.timers.tick(4_000);
  direction.command({ type: 'direction-mute', on: true });
  direction.command({ type: 'direction-mute', on: true });
  t.mock.timers.tick(2_500);
  direction.command({ type: 'cohost-mute', on: true });
  t.mock.timers.tick(3_000);
  direction.command({ type: 'cohost-mute', on: false });
  direction.command({ type: 'direction-mute', on: false });
  // Nothing about what the cohost says changed: the mute still cut it off, once.
  assert.equal(cut, 1);
  const mutes = kept.filter((entry) => entry.type === 'mute');
  assert.deepEqual(mutes.map((entry) => [entry.what, entry.muted, entry.atSessionSec]), [
    ['direction', true, 4],
    ['cohost', true, 6.5],
    ['cohost', false, 9.5],
    ['direction', false, 9.5],
  ]);
  // (The older participation line for a cohost mute is still kept, for anything that reads it.)
  assert.equal(kept.filter((entry) => entry.type === 'participation').length, 2);
  // Its own entries read back are never taken for something that happened.
  for (const entry of mutes) direction.observe({ ...entry });
  await direction.close();
  // An ordinary session with no marks still gets the file, because something was muted in it.
  const record = JSON.parse(fs.readFileSync(path.join(dir, 'editorial.json'), 'utf8'));
  assert.deepEqual(record.mutes.map((one: { what: string; muted: boolean; atSec: number }) => [one.what, one.muted, one.atSec]), [
    ['direction', true, 4],
    ['cohost', true, 6.5],
    ['cohost', false, 9.5],
    ['direction', false, 9.5],
  ]);
  assert.deepEqual(record.markers, []);
  // The edit still reads the file as before.
  const editorial = await readEditorial(dir, [], 60);
  assert.equal(editorial.source, 'editorial.json');
  assert.deepEqual(editorial.exclusions, []);
});

test('an ordinary session with nothing marked or muted still gets no editorial.json', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  const direction = createDirection({
    connectionId: 'conn',
    production: null,
    deck: null,
    cohostName: 'Gremlin',
    send: () => undefined,
    keep: () => undefined,
    log: () => undefined,
    game: () => null,
    quietFor: () => 0,
    aside: () => undefined,
    cutCohost: () => undefined,
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-mute-none-'));
  direction.attach(dir, START);
  // Unmuting what was never muted is no change.
  direction.command({ type: 'cohost-mute', on: false });
  direction.command({ type: 'direction-mute', on: false });
  await direction.close();
  assert.equal(fs.existsSync(path.join(dir, 'editorial.json')), false);
});

// ---------- Through the live socket, into the composed recording ----------

class Studio extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  send() {}
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
  command(body: Record<string, unknown>) {
    this.emit('message', Buffer.from(JSON.stringify(body)), false);
  }
}

/** Wait, in real time, for a file written in the background to hold this; its text. */
async function written(file: string, holds: RegExp) {
  // (It returns as soon as the file holds it. 60 s, not 5: under a loaded machine the save took longer
  // than 5 s and the test then read an empty file, which said nothing about the product.)
  const until = performance.now() + 60_000;
  const read = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  while (!holds.test(read()) && performance.now() < until) await new Promise<void>((resolve) => setImmediate(resolve));
  return read();
}

test('a direction mute and a cohost mute reach the composed session events and editorial.json', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  const studio = new Studio();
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
    openCohost: (_model, _persona, _setup, h) => ((handlers = h), cohost),
    createReader: () => ({ voice: 'test', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
    openEars: async () => null,
    think: async () => null,
    thinkWell: async () => null,
    judgeBid: async () => null,
    onLog: () => undefined,
  };
  const url = new URL(`ws://localhost/live?${new URLSearchParams({ persona: 'gremlin', memory: 'off', name: 'Joel', model: 'gemini' })}`);
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, url, parts);
  await settle();
  try {
    handlers.onEvent({ type: 'ready', voice: 'test' });
    const project = await createSession();
    studio.command({ type: 'recording', sessionId: project.id, startedAtEpochMs: Date.now() });
    t.mock.timers.tick(1_000);
    studio.command({ type: 'direction-mute', on: true });
    studio.command({ type: 'cohost-mute', on: true });
    t.mock.timers.tick(1_000);
    studio.command({ type: 'cohost-mute', on: false });
    studio.command({ type: 'direction-mute', on: false });
    await settle();
    studio.command({ type: 'finalize' });
    const events = await written(path.join(project.dir, 'events', 'session.jsonl'), /"type":"mute"[\s\S]*"type":"mute"[\s\S]*"type":"mute"[\s\S]*"type":"mute"/);
    const mutes = events.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.type === 'mute');
    assert.deepEqual(mutes.map((line) => [line.what, line.muted]), [['direction', true], ['cohost', true], ['cohost', false], ['direction', false]]);
    assert.ok(mutes.every((line) => typeof line.atSessionSec === 'number'), 'each is on the session clock');
    studio.close();
    const editorial = JSON.parse(await written(path.join(project.dir, 'editorial.json'), /\}\s*$/));
    assert.deepEqual(editorial.mutes.map((one: { what: string; muted: boolean }) => [one.what, one.muted]), [['direction', true], ['cohost', true], ['cohost', false], ['direction', false]]);
  } finally {
    studio.close();
  }
});
