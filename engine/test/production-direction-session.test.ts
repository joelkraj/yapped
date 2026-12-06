import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { test, type TestContext } from 'node:test';
import type { GameState } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';

/**
 * Direction and participation through the live socket itself (brief section 14): a cohost offstage
 * says nothing while the recording goes on, a producer that falls over leaves the game playing and the
 * recording saving, and a private cue reaches the creator's monitor and nothing else. Every provider is
 * a stand-in; nothing leaves the machine.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-direction-session-'));
delete process.env.YAPPED_INITIATIVE;
const { handleLiveSocket } = await import('../src/live/socket.js');
const { createSession } = await import('../src/project.js');
type SessionParts = import('../src/live/socket.js').SessionParts;
type Set = import('../src/game/game.js').Set;
type LiveCohost = import('../src/live/grok-voice.js').LiveCohost;
type LiveCohostHandlers = import('../src/live/grok-voice.js').LiveCohostHandlers;

const START = Date.parse('2026-12-04T12:00:00Z');

/** Sound as loud as a voice, this long. */
const voice = (ms: number) => {
  const samples = Math.round((LIVE_SAMPLE_RATE * ms) / 1000);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 8) * 0.3 * 32767), i * 2);
  return pcm;
};
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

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
  command(body: Record<string, unknown>) {
    this.emit('message', Buffer.from(JSON.stringify(body)), false);
  }
  events() {
    return this.received.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as Record<string, unknown>);
  }
  /** Sound sent to be played. */
  audio() {
    return this.received.filter((d) => Buffer.isBuffer(d)) as Buffer[];
  }
}

interface Board {
  state: Record<string, unknown>;
  entry: Record<string, unknown>;
}

async function live(t: TestContext, query: Record<string, string>, opts: { board?: Board; createDirector?: SessionParts['createDirector']; moves?: string[] } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  const studio = new Studio();
  const logs: Record<string, unknown>[] = [];
  const calls: unknown[][] = [];
  let handlers!: LiveCohostHandlers;
  let set: Set | null = null;
  let ticks = 0;
  const cohost: LiveCohost = {
    appendAudio: () => undefined,
    sendText: (text) => void calls.push(['sendText', text]),
    note: (...args) => void calls.push(['note', ...args]),
    remember: (text) => void calls.push(['remember', text]),
    interject: (text) => void calls.push(['interject', text]),
    creatorTalkingFor: () => 0,
    interrupted: (ms) => void calls.push(['interrupted', ms]),
    floorBusy: () => false,
    quietSince: () => 0,
    close: () => undefined,
  };
  const board = opts.board;
  const parts: Partial<SessionParts> = {
    openCohost: (_model, _persona, _setup, h) => ((handlers = h), cohost),
    createReader: () => ({ voice: 'test', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
    openEars: async () => null,
    think: async () => null,
    thinkWell: async () => null,
    judgeBid: async () => null,
    onLog: (entry) => void logs.push(entry),
    ...(opts.createDirector ? { createDirector: opts.createDirector } : {}),
    ...(board
      ? {
          createGame: (_deck, given) => {
            set = given;
            return {
              rules: 'TEST RULES',
              tools: [],
              lines: [],
              start: () => undefined,
              onCreatorSaid: () => undefined,
              onCohostMove: () => ({ ok: true }),
              onAction: () => undefined,
              tick: () => void (ticks += 1),
              state: () => board.state as unknown as GameState,
              logEntry: () => ({ ...board.entry }),
              memories: () => [],
              // A bid said aloud is a move: the sentences the game was given, in order.
              ...(opts.moves ? { onCohostSentence: (text: string) => (opts.moves!.push(text), /\bbid\b/i.test(text) ? { moved: text } : null) } : {}),
            };
          },
        }
      : {}),
  };
  const url = new URL(`ws://localhost/live?${new URLSearchParams({ persona: 'gremlin', memory: 'off', name: 'Joel', model: 'gemini', ...query })}`);
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, url, parts);
  await settle();
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 50) {
      t.mock.timers.tick(Math.min(50, left));
      await settle();
    }
  };
  return {
    studio,
    logs,
    calls,
    pass,
    handlers: () => handlers,
    set: () => set!,
    ticks: () => ticks,
    asked: () => calls.filter((call) => call[0] === 'note' && call[2] === true).map((call) => String(call[1])),
    named: (name: string) => calls.filter((call) => call[0] === 'note' && call[4] === name).map((call) => String(call[1])),
    /** The voice says a whole reply of its own accord. */
    voiceReplies(reply: number, text: string) {
      handlers.onEvent({ type: 'cohost-start', reply, latencyMs: null });
      handlers.onAudio(Buffer.alloc(Math.round(LIVE_SAMPLE_RATE * 0.5) * 2, 1));
      handlers.onEvent({ type: 'cohost-text', delta: text });
      handlers.onEvent({ type: 'cohost-done' });
    },
    close: () => studio.close(),
  };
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

const auction = (phase: string, cohostOwns: { item: string; price: number }[] = []) => ({
  state: { format: 'blind-auction', phase, itemNumber: 1, itemCount: 8, slots: 4, current: phase === 'bidding' ? { id: 'a-generator', name: 'A generator' } : null, players: { creator: { budget: 20, lineup: [] }, cohost: { budget: 20, lineup: cohostOwns.map((one) => ({ item: { id: 'a-generator', name: one.item }, price: one.price })) } }, unsold: [], highBid: null, lastResult: null, secret: false, goal: 'Survive in a bunker', style: 'draft', chooser: null },
  entry: { format: 'blind-auction', phase, itemNumber: 1, ...(phase === 'bidding' ? { item: 'A generator' } : {}), lineups: { creator: [], cohost: cohostOwns } },
});

test('a cohost offstage starts nothing and is heard saying nothing, the recording goes on, and it can be brought back', async (t) => {
  const run = await live(t, {});
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    const project = await createSession();
    run.studio.command({ type: 'recording', sessionId: project.id, startedAtEpochMs: Date.now() });
    run.studio.command({ type: 'participation', mode: 'offstage' });
    await run.pass(30_000);
    assert.deepEqual(run.asked(), [], 'no line of its own in thirty seconds of quiet');
    assert.ok(!run.logs.some((entry) => entry.type === 'initiative'));
    // Its voice answers something anyway: nobody hears it.
    run.voiceReplies(1, 'I have thoughts about that.');
    await run.pass(2_000);
    assert.deepEqual(run.studio.audio(), [], 'no sound was sent to be played');
    assert.ok(!run.studio.events().some((event) => event.type === 'cohost-start' || event.type === 'cohost-text'));
    assert.ok(run.calls.some((call) => call[0] === 'interrupted' && call[1] === 0), 'the voice is told none of it was heard');
    assert.ok(!run.logs.some((entry) => entry.type === 'cohost-said'));
    // A typed line is not answered either.
    run.studio.command({ type: 'text', text: 'Hey, what do you think?' });
    assert.ok(!run.calls.some((call) => call[0] === 'sendText'));
    // Brought back, it is heard, and starts things again.
    run.studio.command({ type: 'participation', mode: 'active' });
    run.voiceReplies(2, 'Back.');
    await run.pass(1_000);
    assert.equal(run.studio.audio().length, 1);
    await run.pass(12_000);
    assert.ok(run.asked().length >= 1, 'once back, it brings something up after a quiet stretch');
    // The recording carried on throughout: it is saved when the session ends.
    run.studio.command({ type: 'finalize' });
    const kept = await written(path.join(project.dir, 'events', 'session.jsonl'), /"participation"/);
    assert.match(kept, /"held-back"/);
    assert.match(kept, /"participation","mode":"offstage"/);
  } finally {
    run.close();
  }
});

test('a producer that falls over leaves the game ticking and the recording saving', async (t) => {
  const board = auction('bidding');
  const run = await live(t, { deck: 'draft-bunker', preset: 'produced-challenge' }, {
    board,
    createDirector: () => ({
      observe: () => {
        throw new Error('producer crashed');
      },
      tick: () => {
        throw new Error('producer crashed');
      },
      request: () => [],
    }),
  });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    const project = await createSession();
    run.studio.command({ type: 'recording', sessionId: project.id, startedAtEpochMs: Date.now() });
    await run.pass(1_000);
    const ticked = run.ticks();
    assert.ok(ticked > 0);
    Object.assign(board, auction('sold', [{ item: 'A generator', price: 12 }]));
    run.set().publish();
    await run.pass(2_000);
    assert.ok(run.ticks() > ticked, 'the game still ticks');
    const health = run.studio.events().filter((event) => event.type === 'health');
    assert.equal(health.length, 1, 'said once');
    assert.equal((health[0]!.health as { state: string }).state, 'down');
    assert.ok(!run.studio.events().some((event) => event.type === 'direction'));
    // The creator's own controls still work.
    run.studio.command({ type: 'mark', kind: 'mark', atEpochMs: Date.now() });
    assert.ok(run.studio.events().some((event) => event.type === 'marker'));
    run.studio.command({ type: 'finalize' });
    assert.match(await written(path.join(project.dir, 'events', 'session.jsonl'), /"marker"/), /"type":"game"/, 'the recording was saved, board and all');
    // (The session ends when the studio goes.)
    run.close();
    const editorial = JSON.parse(await written(path.join(project.dir, 'editorial.json'), /\}\s*$/));
    assert.equal(editorial.markers.length, 1);
    assert.ok(editorial.ledger.some((entry: { kind: string }) => entry.kind === 'choice'), 'the ledger was kept without the producer');
  } finally {
    run.close();
  }
});

test('a cue goes to the creator\'s monitor and nowhere else; the cohost gets its motivation through the conductor', async (t) => {
  const board = auction('bidding');
  const run = await live(t, { deck: 'draft-bunker', preset: 'produced-challenge' }, { board });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.set().publish();
    // Gremlin pays $9 of its $20.
    Object.assign(board, auction('sold', [{ item: 'A generator', price: 9 }]));
    run.set().publish();
    await run.pass(200);
    const cues = run.studio.events().filter((event) => event.type === 'direction');
    assert.equal(cues.length, 1);
    const cue = cues[0]!.cue as { text: string; because: string[]; revision: number };
    assert.equal(cue.text, 'Make him defend that purchase');
    assert.ok(cue.because.length && cue.because.every((ref) => /#\d+$/.test(ref)), 'it says what it rests on');
    // Never spoken, never read, never put to the cohost.
    const everything = JSON.stringify(run.calls);
    assert.ok(!everything.includes(cue.text));
    assert.ok(!run.studio.events().some((event) => (event.type === 'producer' || event.type === 'reader') && String(event.text).includes(cue.text)));
    assert.deepEqual(run.named('producer-context'), ['You just spent big. Say briefly why it matters, then answer their actual objection.']);
    // The ledger is kept in the log and the recording.
    assert.ok(run.logs.some((entry) => entry.type === 'ledger' && (entry.entry as { kind: string }).kind === 'choice'));
    // Muted: it goes at once.
    run.studio.command({ type: 'direction-mute', on: true });
    const after = run.studio.events();
    assert.equal(after.filter((event) => event.type === 'direction').at(-1)!.cue, null);
    assert.equal((after.filter((event) => event.type === 'show').at(-1)!.state as { directionMuted: boolean }).directionMuted, true);
  } finally {
    run.close();
  }
});

test('an ordinary session gets no direction, and its cohost is passed every call exactly as before', async (t) => {
  const board = auction('bidding');
  const run = await live(t, { deck: 'draft-bunker' }, { board });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    Object.assign(board, auction('sold', [{ item: 'A generator', price: 15 }]));
    run.set().publish();
    run.set().cue('A generator went to you for $15.', true, 0, { ifSilent: true });
    await run.pass(2_000);
    assert.deepEqual(run.calls.find((call) => call[0] === 'note' && call[1] === 'A generator went to you for $15.'), ['note', 'A generator went to you for $15.', true, 0, false, true]);
    assert.ok(!run.studio.events().some((event) => event.type === 'direction' || event.type === 'show' || event.type === 'health'));
    assert.ok(!run.logs.some((entry) => entry.type === 'ledger' || entry.type === 'proposal'), 'no ledger is kept into an ordinary recording');
    run.voiceReplies(1, 'Mine.');
    await run.pass(500);
    assert.equal(run.studio.audio().length, 1);
  } finally {
    run.close();
  }
});

const tone = (ms: number) => Buffer.alloc(Math.round((LIVE_SAMPLE_RATE * ms) / 1000) * 2, 1);
const said = (run: { logs: Record<string, unknown>[] }) => run.logs.filter((entry) => entry.type === 'cohost-said').map((entry) => String(entry.text));
const told = (run: { calls: unknown[][] }) => run.calls.filter((call) => call[0] === 'interrupted').map((call) => call[1]);

test('muted after its line began and before any of it was heard: no move, no words said, nothing played', async (t) => {
  // (The latency gap: the voice has opened its reply, its sound is still on the way.)
  const moves: string[] = [];
  const run = await live(t, { deck: 'draft-bunker' }, { board: auction('bidding'), moves });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: null });
    await run.pass(150);
    run.studio.command({ type: 'cohost-mute', on: true });
    run.handlers().onEvent({ type: 'cohost-text', delta: 'I bid twelve. ' });
    run.handlers().onAudio(tone(2_000));
    run.handlers().onEvent({ type: 'cohost-text', delta: 'That generator is mine.' });
    run.handlers().onEvent({ type: 'cohost-done' });
    await run.pass(500);
    assert.deepEqual(moves, [], 'the bid never reached the board');
    assert.deepEqual(run.studio.audio(), [], 'none of it was played');
    assert.deepEqual(said(run), [''], 'nothing of it was said, so nothing of it is remembered');
    assert.deepEqual(told(run), [0], 'the voice is told none of it was heard, once');
  } finally {
    run.close();
  }
});

test('muted mid-line: the studio\'s figure for what played is what was heard, and only those words stay said', async (t) => {
  const run = await live(t, { deck: 'draft-bunker' }, { board: auction('bidding') });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: null });
    // Four seconds of it arrive at once, faster than it plays.
    run.handlers().onAudio(tone(4_000));
    run.handlers().onEvent({ type: 'cohost-text', delta: 'Honestly that generator is overrated and I will tell you exactly why it is a terrible pick for a bunker.' });
    await run.pass(1_000);
    // The studio stops what it was sent and says how much played, then the mute goes (see commandLine).
    run.studio.command({ type: 'interrupted', reply: 1, playedMs: 700, muted: true });
    run.studio.command({ type: 'cohost-mute', on: true });
    run.handlers().onAudio(tone(4_000));
    run.handlers().onEvent({ type: 'cohost-done' });
    await run.pass(500);
    assert.equal(run.studio.audio().length, 1, 'nothing more was sent to be played');
    assert.deepEqual(told(run), [700], 'the voice is told what the studio played, not the engine\'s guess, and only once');
    const kept = said(run)[0]!;
    assert.ok(kept.length > 0 && kept.length < 30, `only the share heard (700 of 8000 ms) is kept as said: "${kept}"`);
    assert.ok('Honestly that generator is overrated'.startsWith(kept));
  } finally {
    run.close();
  }
});

test('muted with no studio report: the engine\'s own measure of what was heard is used instead', async (t) => {
  const run = await live(t, { deck: 'draft-bunker' }, { board: auction('bidding') });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: null });
    run.handlers().onAudio(tone(4_000));
    await run.pass(1_000);
    run.studio.command({ type: 'cohost-mute', on: true });
    assert.deepEqual(told(run), [1_000]);
  } finally {
    run.close();
  }
});

test('a reply waiting for its turn when the cohost is muted never goes out: not played, shown, moved on or said', async (t) => {
  const moves: string[] = [];
  const run = await live(t, { deck: 'draft-bunker' }, { board: auction('bidding'), moves });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    // They have just spoken: a quick answer waits a breath before it goes out.
    for (let i = 0; i < 20; i++) {
      run.studio.emit('message', Buffer.from(voice(50)), true);
      await run.pass(50);
    }
    const before = run.studio.events().length;
    run.handlers().onEvent({ type: 'cohost-start', reply: 2, latencyMs: 100 });
    run.handlers().onEvent({ type: 'cohost-text', delta: 'I bid twelve.' });
    run.handlers().onAudio(tone(1_500));
    run.handlers().onEvent({ type: 'cohost-done' });
    assert.ok(!run.studio.events().slice(before).some((event) => event.type === 'cohost-start'), 'it is waiting (else this test proves nothing)');
    run.studio.command({ type: 'cohost-mute', on: true });
    await run.pass(3_000);
    assert.ok(!run.studio.events().some((event) => event.type === 'cohost-start' || event.type === 'cohost-text'));
    assert.deepEqual(run.studio.audio(), []);
    assert.deepEqual(moves, []);
    assert.deepEqual(said(run), []);
    assert.ok(run.logs.some((entry) => entry.type === 'held-back' && entry.why === 'muted'));
    // Unmuted, the next one is heard.
    run.studio.command({ type: 'cohost-mute', on: false });
    run.voiceReplies(3, 'Fine.');
    await run.pass(3_000);
    assert.equal(run.studio.audio().length, 1);
  } finally {
    run.close();
  }
});

test('hold is what the engine says: asked for, then holding at the boundary, then carrying on', async (t) => {
  const board = auction('bidding');
  const run = await live(t, { deck: 'draft-bunker' }, { board });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    const shows = () => run.studio.events().filter((event) => event.type === 'show').map((event) => event.state as { held?: boolean; holding?: boolean });
    run.studio.command({ type: 'hold', on: true });
    assert.deepEqual(shows().at(-1), { ...shows().at(-1), held: true, holding: false });
    Object.assign(board, auction('sold'));
    await run.pass(1_000);
    assert.deepEqual(shows().at(-1), { ...shows().at(-1), held: true, holding: true }, 'the monitor learns it is holding now');
    run.studio.command({ type: 'hold', on: false });
    assert.deepEqual(shows().at(-1), { ...shows().at(-1), held: false, holding: false });
  } finally {
    run.close();
  }
});
