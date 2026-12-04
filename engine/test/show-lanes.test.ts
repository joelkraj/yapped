import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { LiveCommand, LiveEvent, Timeline } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';

/**
 * A show records one capture across many live connections (one per segment, and another whenever one
 * drops). Here two real live sessions, offline, are recorded into one capture session the way the studio
 * does it: each writes a lane of its own without waiting for the camera, the second opens long after the
 * camera started, and once the camera has written its timeline the lanes are put together so both
 * segments' cohost voice and events are on it. Before this, the second connection's save replaced the
 * first's, and each save waited 45 s for a timeline the camera only writes at the end.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-show-lanes-'));
delete process.env.YAPPED_INITIATIVE;
(await import('../src/show/obs-link.js')).pinObsForTests('off');
const { handleLiveSocket } = await import('../src/live/socket.js');
const { createSession } = await import('../src/project.js');
const { composeLanes, lanesOf, recordingTarget } = await import('../src/show/lanes.js');
const { engineShows } = await import('../src/show/show-link.js');
type SessionParts = import('../src/live/socket.js').SessionParts;
type LiveCohost = import('../src/live/grok-voice.js').LiveCohost;
type LiveCohostHandlers = import('../src/live/grok-voice.js').LiveCohostHandlers;

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

class Studio extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  received: LiveEvent[] = [];
  send(data: unknown) {
    if (typeof data === 'string') this.received.push(JSON.parse(data) as LiveEvent);
  }
  say(command: LiveCommand) {
    this.emit('message', Buffer.from(JSON.stringify(command)), false);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
}

async function open(params: Record<string, string>) {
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
    openCohost: (_model, _persona, _setup, given) => {
      handlers = given;
      return cohost;
    },
    createReader: () => ({ voice: 'test', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
    openEars: async () => null,
    think: async () => null,
    thinkWell: async () => null,
    judgeBid: async () => null,
    onLog: () => undefined,
  };
  const url = new URL(`ws://localhost/live?${new URLSearchParams({ persona: 'gremlin', memory: 'off', name: 'Joel', model: 'gemini', ...params })}`);
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, url, parts);
  await settle();
  return { studio, handlers: () => handlers };
}

/** A second of a steady tone, loud enough to find again in the composed track. */
const tone = (amplitude: number, seconds = 0.5) => {
  const pcm = Buffer.alloc(Math.round(LIVE_SAMPLE_RATE * seconds) * 2);
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(amplitude, i);
  return pcm;
};

/** One segment's connection: it is recorded, says one line the studio plays, hears one chat line, and is finished. */
async function segment(showId: string, segmentId: string, capture: { id: string; startedAtEpochMs: number }, line: { text: string; amplitude: number; atSec: number }, chat: string) {
  const { studio, handlers } = await open({ show: showId, segment: segmentId });
  studio.say({ type: 'recording', sessionId: capture.id, startedAtEpochMs: capture.startedAtEpochMs });
  handlers().onEvent({ type: 'ready', voice: 'test' });
  await settle();
  studio.say({ type: 'chat', who: 'ana', text: chat });
  handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: 300 });
  handlers().onEvent({ type: 'cohost-text', delta: line.text });
  handlers().onAudio(tone(line.amplitude));
  handlers().onEvent({ type: 'cohost-done' });
  await sleep(20);
  studio.say({ type: 'played', reply: 1, atEpochMs: capture.startedAtEpochMs + line.atSec * 1000 });
  const began = Date.now();
  studio.say({ type: 'finalize' });
  for (let i = 0; i < 200 && !studio.received.some((e) => e.type === 'saved'); i++) await sleep(10);
  const saved = studio.received.find((e): e is Extract<LiveEvent, { type: 'saved' }> => e.type === 'saved');
  studio.close();
  await settle();
  return { saved, tookMs: Date.now() - began };
}

test("a show's connections each record a lane without waiting for the camera, and the lanes are put together on its timeline", async () => {
  const session = await createSession();
  // The camera began 40 minutes ago: a later segment's connection opens long after it.
  const startedAtEpochMs = Date.now() - 40 * 60_000;
  session.createdAt = new Date(startedAtEpochMs - 500).toISOString();
  const capture = { id: session.id, startedAtEpochMs };
  const show = engineShows().create({ title: 'Lanes', segments: [{ id: 'draft', kind: 'conversation' }, { id: 'talk', kind: 'conversation' }] });
  engineShows().begin(show.rundown.showId);

  const first = await segment(show.rundown.showId, 'draft', capture, { text: 'First segment line.', amplitude: 3000, atSec: 2 }, 'hello from the first segment');
  const second = await segment(show.rundown.showId, 'talk', capture, { text: 'Second segment line.', amplitude: 7000, atSec: 2400 }, 'hello from the second segment');
  for (const one of [first, second]) {
    assert.ok(one.saved, 'each connection said where its part went');
    assert.equal(one.saved!.onTimeline, false);
    assert.ok(one.tookMs < 2000, `finished without waiting for the camera (${one.tookMs} ms)`);
  }
  assert.equal(lanesOf(session.dir).length, 2, 'two lanes, neither overwriting the other');
  assert.ok(!fs.existsSync(path.join(session.dir, 'tracks', 'cohost-voice.wav')), 'nothing written over the project yet');

  // The camera finishes and writes its timeline (as project.ts finishSession does); then the lanes go onto it.
  const durationSec = 2401;
  const timeline: Timeline = { version: 1, sessionId: session.id, createdAt: session.createdAt, durationSec, tracks: [{ id: 'creator-mic', kind: 'audio', file: 'tracks/creator-mic.wav', offsetSec: 0, durationSec, sampleRate: 48000 }] };
  fs.writeFileSync(path.join(session.dir, 'timeline.json'), JSON.stringify(timeline));
  const composed = await composeLanes(session.dir, { waitMs: 0 });
  assert.equal(composed!.onTimeline, true);

  const written = JSON.parse(fs.readFileSync(path.join(session.dir, 'timeline.json'), 'utf8')) as Timeline;
  const voice = written.tracks.find((track) => track.id === 'cohost-voice')!;
  assert.ok(voice, 'the cohost voice is on the timeline');
  assert.equal(written.events, 'events/session.jsonl');
  const wav = fs.readFileSync(path.join(session.dir, voice.file));
  const sampleAt = (sec: number) => wav.readInt16LE(44 + Math.round((sec + 0.1) * LIVE_SAMPLE_RATE) * 2);
  assert.equal(sampleAt(2), 3000, "the first segment's line is where it was heard");
  assert.equal(sampleAt(2400), 7000, "and so is the second's, forty minutes later");

  const events = fs.readFileSync(path.join(session.dir, 'events', 'session.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
  const said = events.filter((e) => e.type === 'cohost-reply').map((e) => [e.segment, e.text]);
  assert.deepEqual(said, [['draft', 'First segment line.'], ['talk', 'Second segment line.']]);
  assert.deepEqual(events.filter((e) => e.from === 'chat').map((e) => [e.segment, e.text]), [['draft', 'hello from the first segment'], ['talk', 'hello from the second segment']]);
  const times = events.map((e) => e.t as number);
  assert.deepEqual(times, [...times].sort((a, b) => a - b), 'one log, in order on the session clock');

  // Putting them together again gives the same recording.
  const before = fs.readFileSync(path.join(session.dir, 'events', 'session.jsonl'), 'utf8');
  await composeLanes(session.dir, { waitMs: 0 });
  assert.equal(fs.readFileSync(path.join(session.dir, 'events', 'session.jsonl'), 'utf8'), before);
  assert.deepEqual(fs.readFileSync(path.join(session.dir, voice.file)), wav);
});

test('an ordinary session is recorded into the project as before, and only near the camera start; a show connection checks against the capture', () => {
  const project = { dir: path.join(os.tmpdir(), 'p'), createdAt: new Date(Date.parse('2026-12-04T19:00:00Z')).toISOString() };
  const camera = Date.parse('2026-12-04T19:00:01Z');
  const ordinary = new URLSearchParams({ persona: 'gremlin' });
  const show = new URLSearchParams({ show: 'friday-show', segment: 'talk' });
  assert.deepEqual(recordingTarget(ordinary, project, camera, camera + 5_000), { dir: project.dir });
  assert.equal(recordingTarget(ordinary, project, camera, camera + 11 * 60_000), null, 'an ordinary session keeps its ten minutes');
  const lane = recordingTarget(show, project, camera, camera + 90 * 60_000)!;
  assert.ok(lane.dir.startsWith(path.join(project.dir, 'lanes')));
  assert.equal(lane.waitForTimelineMs, 0);
  assert.equal(recordingTarget(show, project, camera - 3 * 3_600_000, camera), null, 'a start time far from the capture is still nonsense');
  assert.equal(recordingTarget(show, project, Number.NaN, camera), null);
});
