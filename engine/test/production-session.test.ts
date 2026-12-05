import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { test, type TestContext } from 'node:test';
import type { AuctionDeck, Deck, GameState, ProductionBrief } from '@yapped/shared';

/**
 * A live session opened under a production (`?preset=` or `?brief=`, brief section 4): the order it
 * deals and where that came from, what the cohost is told, what blocks it, and production.json in the
 * recording's folder. And an ordinary session, opened as before, plays exactly as before.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-production-session-'));
const { handleLiveSocket } = await import('../src/live/socket.js');
const { sessionProduction } = await import('../src/production/session.js');
const { plainBrief, saveBrief } = await import('../src/production/brief.js');
const { decksDir } = await import('../src/game/decks.js');
const { createSession } = await import('../src/project.js');
type SessionParts = import('../src/live/socket.js').SessionParts;
type GameOptions = import('../src/game/game.js').GameOptions;
type LiveCohost = import('../src/live/grok-voice.js').LiveCohost;

const START = Date.parse('2026-11-25T12:00:00Z');
const realDeck = <D extends Deck = Deck>(id: string): D => JSON.parse(fs.readFileSync(path.join(decksDir, `${id}.json`), 'utf8')) as D;
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const allPictured = () => true;
const url = (query: Record<string, string>) => new URL(`ws://localhost/live?${new URLSearchParams(query)}`);

// ---------- The production on its own ----------

test('a session with neither a brief nor a preset has no production', async () => {
  assert.equal(await sessionProduction(url({ deck: 'draft-bunker' }), realDeck('draft-bunker'), { persona: 'gremlin' }), null);
});

test('a blind challenge deals from a fresh seed, records it, and hands the game the whole order and its dice', async () => {
  const deck = realDeck('draft-bunker');
  const saved: ProductionBrief[] = [];
  const made = (await sessionProduction(url({ preset: 'blind-challenge' }), deck, { persona: 'gremlin' }, { seed: () => 'seed-1', save: async (b) => void saved.push(b), pictureExists: allPictured, now: () => START, writtenAt: async () => START }))!;
  assert.equal(made.order.source, 'seeded');
  assert.equal(made.order.seed, 'seed-1');
  assert.deepEqual([...made.options.order!].sort(), deck.items.map((item) => item.id).sort());
  assert.equal(typeof made.options.dice, 'function');
  assert.equal(made.options.production?.policy.preset, 'blind-challenge');
  // A blind cohost is told nothing more than the game's own rules.
  assert.equal(made.cohostSetup, '');
  assert.equal(saved.length, 1, 'the plain brief is kept, so the record can point at it');
  assert.equal(made.entry.type, 'production');
  assert.equal((made.entry.order as { seed: string }).seed, 'seed-1');
  // The same seed deals the same game again.
  const again = (await sessionProduction(url({ preset: 'blind-challenge' }), deck, { persona: 'gremlin' }, { seed: () => 'seed-1', save: async () => undefined, pictureExists: allPictured, now: () => START, writtenAt: async () => START }))!;
  assert.deepEqual(again.options.order, made.options.order);
});

test('a curated brief is committed at Start if it was not before, and production.json says so', async () => {
  const deck = realDeck('draft-bunker');
  const brief = plainBrief({ deck, preset: 'produced-challenge', cohost: 'gremlin', now: START - 3_600_000, pictureExists: allPictured, id: 'curated-brief' });
  const made = (await sessionProduction(url({ brief: 'curated-brief' }), deck, { persona: 'gremlin' }, { load: async () => brief, pictureExists: allPictured, now: () => START, writtenAt: async () => START }))!;
  assert.deepEqual(made.order, { source: 'curated', ids: brief.order.ids, committedAt: new Date(START).toISOString() });
  assert.deepEqual(made.options.order, brief.order.ids);
  assert.equal(made.options.dice, undefined);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-production-record-'));
  await made.record(dir, START + 5_000);
  const record = JSON.parse(fs.readFileSync(path.join(dir, 'production.json'), 'utf8'));
  assert.equal(record.preset, 'produced-challenge');
  assert.equal(record.briefId, 'curated-brief');
  assert.equal(record.committedBeforeRecording, true);
  assert.equal(record.recordingStartedAt, new Date(START + 5_000).toISOString());
  assert.equal(record.briefed.creator, made.brief.briefing.creator);
  assert.equal(record.briefed.cohost, '');
  assert.deepEqual(record.order, made.order);
  // A brief for another game, or for another preset than the one asked for, is refused.
  await assert.rejects(sessionProduction(url({ brief: 'curated-brief' }), realDeck('marvel-team'), { persona: 'gremlin' }, { load: async () => brief }), /made for another game/);
  await assert.rejects(sessionProduction(url({ brief: 'curated-brief', preset: 'blind-challenge' }), deck, { persona: 'gremlin' }, { load: async () => brief }), /is a produced challenge, not a blind challenge/);
});

test('a deck with a problem that blocks recording is refused, and a blind creator is not told which item it is', async () => {
  const deck = realDeck('dream-pizza');
  let saved = 0;
  await assert.rejects(
    sessionProduction(url({ preset: 'blind-challenge' }), deck, { persona: 'gremlin' }, { save: async () => void (saved += 1), pictureExists: () => false, now: () => START }),
    (err: Error) => /problems? to fix before a produced recording/.test(err.message) && deck.items.every((item) => !err.message.toLowerCase().includes(item.name.toLowerCase())),
  );
  assert.equal(saved, 0, 'nothing is kept for a session that never started');
});

test('a briefing changed by hand in the file is checked again at Start: a blind cohost is never told an item', async () => {
  const deck = realDeck<AuctionDeck>('mystery-7c2e');
  const brief = plainBrief({ deck, preset: 'produced-challenge', cohost: 'gremlin', now: START, pictureExists: allPictured, id: 'tampered' });
  brief.briefing.cohost = 'Shrek is coming up third. Be loud about it.';
  const made = (await sessionProduction(url({ brief: 'tampered' }), deck, { persona: 'gremlin' }, { load: async () => brief, pictureExists: allPictured, now: () => START }))!;
  assert.doesNotMatch(made.cohostSetup, /shrek/i);
  assert.match(made.cohostSetup, /Be loud about it\./);
});

// ---------- Through the live socket ----------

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
}

/** A live session with stand-ins for everything that would reach a provider: the voice, the reader, the ears and the models. */
async function live(t: TestContext, query: Record<string, string>) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  const studio = new Studio();
  const logs: Record<string, unknown>[] = [];
  let setup = '';
  let options: GameOptions | null = null;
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
    openCohost: (_model, _persona, given) => ((setup = given), cohost),
    createReader: () => ({ voice: 'test', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
    openEars: async () => null,
    think: async () => null,
    thinkWell: async () => null,
    judgeBid: async () => null,
    onLog: (entry) => void logs.push(entry),
    createGame: (deck, _set, _name, _remembered, given = {}) => {
      options = given;
      return {
        rules: 'TEST RULES',
        tools: [],
        lines: [],
        start: () => undefined,
        onCreatorSaid: () => undefined,
        onCohostMove: () => ({ ok: true }),
        onAction: () => undefined,
        tick: () => undefined,
        state: () => ({ format: deck.format, phase: 'intro' }) as unknown as GameState,
        logEntry: () => ({}),
        memories: () => [],
      };
    },
  };
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, url({ persona: 'gremlin', memory: 'off', name: 'Joel', model: 'gemini', ...query }), parts);
  await settle();
  return { studio, logs, setup: () => setup, options: () => options, close: () => studio.close() };
}

/** Wait, in real time, for a file written in the background. */
async function appears(file: string) {
  const until = performance.now() + 5_000;
  while (!fs.existsSync(file) && performance.now() < until) await settle();
  return fs.existsSync(file);
}

test('an ordinary session is opened exactly as before: no production, no order, no dice', async (t) => {
  const run = await live(t, { deck: 'draft-bunker' });
  try {
    const options = run.options()!;
    assert.ok(options, 'the game was made');
    assert.equal(options.production, undefined);
    assert.equal(options.order, undefined);
    assert.equal(options.dice, undefined);
    assert.ok(!run.logs.some((entry) => entry.type === 'production'));
  } finally {
    run.close();
  }
});

test('a session opened with a preset deals the recorded seed\'s order and logs the production', async (t) => {
  const run = await live(t, { deck: 'draft-bunker', preset: 'blind-challenge' });
  try {
    const options = run.options()!;
    assert.equal(options.production?.policy.preset, 'blind-challenge');
    assert.equal(options.production?.order.source, 'seeded');
    assert.match(options.production!.order.seed!, /^[0-9a-f]{12}$/);
    assert.deepEqual(options.order, options.production!.order.ids);
    assert.equal(typeof options.dice, 'function');
    const entry = run.logs.find((e) => e.type === 'production')!;
    assert.equal(entry.preset, 'blind-challenge');
    assert.equal(typeof entry.seq, 'number', 'kept, so the recording has it too');
    assert.deepEqual((entry.briefed as { cohost: string }).cohost, '');
    // The cohost's setup is the game's, as before.
    assert.match(run.setup(), /^TEST RULES/);
    assert.doesNotMatch(run.setup(), /THIS RECORDING|PLANNED BIT/);
  } finally {
    run.close();
  }
});

test('a session opened with a curated brief deals its order, and the recording gets production.json', async (t) => {
  const deck = realDeck('draft-bunker');
  const brief = await saveBrief(plainBrief({ deck, preset: 'produced-challenge', cohost: 'gremlin', now: START - 60_000, id: 'socket-curated' }));
  const run = await live(t, { deck: 'draft-bunker', brief: 'socket-curated' });
  try {
    const options = run.options()!;
    assert.deepEqual(options.order, brief.order.ids);
    assert.equal(options.production?.order.committedAt, new Date(START).toISOString());
    const project = await createSession();
    run.studio.command({ type: 'recording', sessionId: project.id, startedAtEpochMs: Date.now() });
    const file = path.join(project.dir, 'production.json');
    assert.ok(await appears(file), 'production.json is written when the camera starts');
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(record.briefId, 'socket-curated');
    assert.equal(record.committedBeforeRecording, true);
    assert.deepEqual(record.order.ids, brief.order.ids);
    assert.equal(record.briefed.creator, brief.briefing.creator);
    assert.equal(record.briefed.cohost, '');
    assert.equal(record.policy.knowledge.creator, 'outline');
  } finally {
    run.close();
  }
});

test('a coached cohost is told the plan after the game\'s rules', async (t) => {
  const run = await live(t, { deck: 'draft-bunker', preset: 'planned-entertainment' });
  try {
    assert.match(run.setup(), /^TEST RULES[\s\S]*THIS IS A PLANNED BIT, NOT A BLIND GAME/);
  } finally {
    run.close();
  }
});

test('a session whose deck blocks a produced recording is refused before the game is made, without naming the item', async (t) => {
  // The dream pizza blocks for its missing pictures only with the fallback name cards switched off: with
  // them on (the default since the deck pictures were resolved), a card stands in and it records.
  process.env.YAPPED_FALLBACK_PICTURES = 'off';
  t.after(() => delete process.env.YAPPED_FALLBACK_PICTURES);
  const deck = realDeck('dream-pizza');
  const run = await live(t, { deck: 'dream-pizza', preset: 'blind-challenge' });
  try {
    assert.equal(run.options(), null, 'no game was made');
    const error = run.studio.events().find((event) => event.type === 'error');
    assert.match(String(error?.message), /to fix before a produced recording/);
    for (const item of deck.items) assert.ok(!String(error?.message).toLowerCase().includes(item.name.toLowerCase()), item.name);
  } finally {
    run.close();
  }
});
