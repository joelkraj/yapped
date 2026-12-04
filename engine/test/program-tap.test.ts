import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AuctionState, GameState, LiveEvent } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';

/**
 * The one place a live session hands the program what it sends the studio (socket.ts, its send()):
 * a whole session, offline, with the same stand-ins as session-run.test.ts (no voice, no model, no
 * network), and the engine's own program watching it.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-program-tap-'));
delete process.env.YAPPED_INITIATIVE;
// A show's scene change moves OBS when OBS control is on: here it is off, whatever .env says.
(await import('../src/show/obs-link.js')).pinObsForTests('off');
const { handleLiveSocket } = await import('../src/live/socket.js');
const { program, programTap } = await import('../src/show/program.js');
type SessionParts = import('../src/live/socket.js').SessionParts;
type Set = import('../src/game/game.js').Set;
type LiveCohost = import('../src/live/grok-voice.js').LiveCohost;
type LiveCohostHandlers = import('../src/live/grok-voice.js').LiveCohostHandlers;

const START = Date.parse('2026-12-04T19:00:00Z');
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The studio's end of the socket. */
class Studio extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  received: LiveEvent[] = [];
  send(data: unknown) {
    if (typeof data === 'string') this.received.push(JSON.parse(data) as LiveEvent);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
}

const bottle = { id: 'a-bottle-of-wine', name: 'A bottle of wine', blurb: 'PRIVATE-blurb', aliases: ['PRIVATE-alias'], facts: ['PRIVATE-fact'], picture: 'mystery-b94d/a-bottle-of-wine.jpg' };
const board: AuctionState = {
  format: 'blind-auction', title: 'Mystery $20 draft', goal: '', secret: true, style: 'draft', phase: 'bidding', chooser: null,
  itemNumber: 2, itemCount: 8, slots: 4, current: bottle, highBid: { by: 'cohost', amount: 3 }, unsold: [],
  players: { creator: { budget: 20, lineup: [] }, cohost: { budget: 18, lineup: [] } }, lastResult: null,
};

test('a live session feeds the program through its one tap: the board and what is said reach it, the producer never does, and when the studio goes the board stays up', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  const studio = new Studio();
  let handlers!: LiveCohostHandlers;
  let set!: Set;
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
        tick: () => undefined,
        state: () => board as unknown as GameState,
        logEntry: () => ({}),
        memories: () => [],
        pause: () => undefined,
        onJudged: () => undefined,
      };
    },
  };
  const url = new URL(`ws://localhost/live?${new URLSearchParams({ persona: 'gremlin', memory: 'off', name: 'Joel', deck: 'mystery-b94d', model: 'gemini' })}`);
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, url, parts);
  await settle();
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 20) {
      t.mock.timers.tick(Math.min(20, left));
      await settle();
    }
  };
  const seen: string[] = [];
  const stop = program.subscribe((snapshot) => seen.push(JSON.stringify(snapshot)));
  try {
    // The session is on the program from the moment it opens, under its cohost's name.
    assert.equal(program.snapshot().cohost?.name, 'Gremlin');
    assert.equal(program.personaId(), 'gremlin');
    handlers.onEvent({ type: 'ready', voice: 'test' });
    await pass(100);
    assert.equal(program.snapshot().status, 'live');

    set.publish();
    await pass(100);
    assert.equal(program.snapshot().board?.current?.name, 'A bottle of wine');
    assert.equal(program.snapshot().scene, 'challenge');

    // The producer tells the creator something: the studio is sent it, the program is not.
    set.announce('PRIVATE: You could not beat $6 with $5 left.');
    await pass(100);
    assert.ok(studio.received.some((event) => event.type === 'producer' && event.text.includes('could not beat')), 'the studio was sent it');

    // The cohost speaks: its line is on the program while it is said.
    handlers.onEvent({ type: 'cohost-start', reply: 1, latencyMs: 400 });
    handlers.onEvent({ type: 'cohost-text', delta: 'Two dollars. Final offer.' });
    await pass(200);
    assert.ok(studio.received.some((event) => event.type === 'cohost-text'));
    assert.equal(program.snapshot().caption?.text, 'Two dollars. Final offer.');
    assert.equal(program.snapshot().cohost?.speaking, true);
    handlers.onEvent({ type: 'cohost-done' });
    await pass(3000);
    assert.equal(program.snapshot().caption, null);
    assert.equal(program.snapshot().cohost?.speaking, false);

    for (const snapshot of seen) assert.ok(!snapshot.includes('PRIVATE') && !snapshot.includes('could not beat'), snapshot.slice(0, 300));

    // The studio goes: the session leaves the program, its board stays up on the break card.
    studio.close();
    await pass(100);
    const after = program.snapshot();
    assert.equal(after.status, 'idle');
    assert.equal(after.cohost, null);
    assert.equal(after.scene, 'break');
    assert.equal(after.board?.current?.name, 'A bottle of wine');
  } finally {
    stop();
    studio.close();
  }
});

test('nothing that goes wrong on the program can stop a session: the tap writes it down once and carries on', () => {
  const ws = new EventEmitter();
  const errors: string[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => void errors.push(args.join(' '));
  let events = 0;
  try {
    const broken = {
      open: () => {
        throw new Error('the program broke');
      },
      close: () => {
        throw new Error('the program broke again');
      },
      event: () => {
        events++;
        throw new Error('and again');
      },
    } as unknown as Parameters<typeof programTap>[3];
    const tap = programTap(ws, 'session', () => ({ personaId: 'gremlin', cohostName: 'Gremlin', creatorName: 'Joel' }), broken);
    assert.doesNotThrow(() => tap({ type: 'you-start' }));
    assert.doesNotThrow(() => tap({ type: 'reader', text: 'Next up.', audio: Buffer.alloc(LIVE_SAMPLE_RATE).toString('base64') }));
    assert.doesNotThrow(() => ws.emit('close'));
    assert.equal(events, 2, 'it keeps handing events on');
    assert.equal(errors.length, 1, 'and says so once');
  } finally {
    console.error = realError;
  }
});
