import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { GameState, LiveEvent, Persona } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';

/**
 * Persona v2 as the live session wires it, offline: handleLiveSocket with stand-ins for the voice, the
 * reader, the ears and the game (SessionParts), on a mocked clock. persona-v2.test.ts tests the pieces
 * (pauseBeforeReply, wornAcross, applyRevision); this tests that the session uses them: the version in
 * its log, a held reluctant start, resting runs across decks, the clean channel's check, and the
 * fallback to v1 when the persona file no longer fits the revision.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-persona-v2-live-'));
const channels = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-v2-live-channels-'));
fs.writeFileSync(path.join(channels, 'family.json'), JSON.stringify({ name: 'Family', persona: 'gremlin', language: 'clean', posting: { platforms: [], times: [] } }));
process.env.YAPPED_CHANNELS = channels;
delete process.env.YAPPED_INITIATIVE;
delete process.env.YAPPED_PERSONA_VERSION;
delete process.env.YAPPED_LANGUAGE;
// Nothing here may reach a service.
globalThis.fetch = (() => Promise.reject(new Error('a test reached for the network'))) as typeof fetch;

const { handleLiveSocket, createSlangCount } = await import('../src/live/socket.js');
const { openChainCohost } = await import('../src/live/chain-voice.js');
const { getPersona } = await import('../src/cohost/persona.js');
const { readRevision, sessionPersonaOf } = await import('../src/cohost/revision.js');
const { getChannel } = await import('../src/channels.js');
type SessionParts = import('../src/live/socket.js').SessionParts;
type LiveCohost = import('../src/live/grok-voice.js').LiveCohost;
type LiveCohostHandlers = import('../src/live/grok-voice.js').LiveCohostHandlers;
type LiveCohostOptions = import('../src/live/grok-voice.js').LiveCohostOptions;
type ChainWrite = import('../src/live/chain-voice.js').ChainWrite;

const START = Date.parse('2026-12-05T12:00:00Z');
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

const voice = (ms: number) => {
  const samples = Math.round((LIVE_SAMPLE_RATE * ms) / 1000);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 8) * 0.3 * 32767), i * 2);
  return pcm;
};

class Studio extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  received: { at: number; data: unknown }[] = [];
  send(data: unknown) {
    this.received.push({ at: Date.now(), data });
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
  speak(ms: number) {
    this.emit('message', voice(ms), true);
  }
  /** When the studio was told a reply had begun. */
  startedAt(): number[] {
    return this.received
      .filter((r): r is { at: number; data: string } => typeof r.data === 'string')
      .filter((r) => (JSON.parse(r.data) as { type: string }).type === 'cohost-start')
      .map((r) => r.at);
  }
}

async function session(t: TestContext, query: Record<string, string>, board: Record<string, unknown> | null) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  const studio = new Studio();
  const calls: unknown[][] = [];
  let handlers!: LiveCohostHandlers;
  let options!: LiveCohostOptions;
  const cohost: LiveCohost = {
    appendAudio: () => undefined,
    sendText: (text) => void calls.push(['sendText', text]),
    note: (...args) => void calls.push(['note', ...args]),
    remember: (text) => void calls.push(['remember', text]),
    interject: (text) => void calls.push(['interject', text]),
    creatorTalkingFor: () => 0,
    interrupted: () => undefined,
    floorBusy: () => false,
    quietSince: () => 0,
    close: () => undefined,
  };
  const logs: Record<string, unknown>[] = [];
  const parts: Partial<SessionParts> = {
    openCohost: (_model, _persona, _given, h, o = {}) => {
      handlers = h;
      options = o;
      return cohost;
    },
    createReader: () => ({ voice: 'test', prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }), get: () => null }),
    openEars: async () => null,
    think: async () => null,
    thinkWell: async () => null,
    judgeBid: async () => null,
    onLog: (entry) => void logs.push(entry),
    ...(board
      ? {
          createGame: () => ({
            rules: 'TEST RULES',
            tools: [],
            lines: [],
            start: () => undefined,
            onCreatorSaid: () => undefined,
            onCohostMove: () => ({ ok: true }),
            onAction: () => undefined,
            tick: () => undefined,
            state: () => board as unknown as GameState,
            logEntry: () => ({ ...board }),
            memories: () => [],
            pause: () => undefined,
            onJudged: () => undefined,
          }),
        }
      : {}),
  };
  const url = new URL(`ws://localhost/live?${new URLSearchParams({ persona: 'gremlin', memory: 'off', name: 'Joel', ...query })}`);
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, url, parts);
  await settle();
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 20) {
      t.mock.timers.tick(Math.min(20, left));
      await settle();
    }
  };
  return {
    studio,
    calls,
    logs,
    pass,
    handlers: () => handlers,
    options: () => options,
    named: (name: string) => calls.filter((call) => call[0] === 'note' && call[4] === name).map((call) => call[1] as string),
    traces: () => logs.filter((entry) => entry.type === 'trace').map((entry) => String(entry.what)),
    entry: (type: string) => logs.find((entry) => entry.type === type),
    close: () => studio.close(),
  };
}

test('the session log says which version ran and in which language: v2 by default, v1 when asked, clean on a family channel', async (t) => {
  for (const [query, version, language] of [
    [{ model: 'gemini' }, 'v2', undefined],
    [{ model: 'gemini', personaVersion: 'v1' }, 'v1', undefined],
    [{ model: 'gemini', channel: 'family' }, 'v2', 'clean'],
  ] as const) {
    t.mock.timers.reset();
    const run = await session(t, query, null);
    try {
      const entry = run.entry('session')!;
      assert.equal(entry.personaVersion, version, JSON.stringify(query));
      assert.equal(entry.language, language);
      assert.equal(entry.fellBack, undefined);
    } finally {
      run.close();
    }
  }
});

test('the session log says which auction close was in force: adaptive by default, the fixed 8 s / 5 s with YAPPED_CLOSE_ADAPTIVE=off', async (t) => {
  const was = process.env.YAPPED_CLOSE_ADAPTIVE;
  try {
    for (const [setting, close] of [
      [undefined, { kind: 'adaptive', quietMs: 4000, liveMs: 6000, afterItsBidMs: 8000, afterMs: 5000, listenGraceMs: 2000, maxGraceMs: 9000 }],
      ['off', { kind: 'fixed', afterItsBidMs: 8000, afterMs: 5000, listenGraceMs: 2000, maxGraceMs: 9000 }],
    ] as const) {
      if (setting === undefined) delete process.env.YAPPED_CLOSE_ADAPTIVE;
      else process.env.YAPPED_CLOSE_ADAPTIVE = setting;
      t.mock.timers.reset();
      const run = await session(t, { model: 'gemini' }, null);
      try {
        assert.deepEqual(run.entry('session')!.close, close, `YAPPED_CLOSE_ADAPTIVE=${setting ?? '(blank)'}`);
      } finally {
        run.close();
      }
    }
  } finally {
    if (was === undefined) delete process.env.YAPPED_CLOSE_ADAPTIVE;
    else process.env.YAPPED_CLOSE_ADAPTIVE = was;
  }
});

test('the logged adaptive close keeps the timings it still runs on: the needle after a bid of the cohost\'s, and the holds', async () => {
  const { closeForLog } = await import('../src/live/socket.js');
  const { closeWindowFrom } = await import('../src/game/close-window.js');
  const set: Record<string, string> = { YAPPED_CLOSE_ADAPTIVE: 'on', YAPPED_CLOSE_AFTER_ITS_BID_MS: '10000', YAPPED_CLOSE_LIVE_MS: '3000', YAPPED_CLOSE_QUIET_MS: '3000' };
  const logged = closeForLog(closeWindowFrom((key) => set[key]));
  assert.deepEqual(logged, { kind: 'adaptive', quietMs: 3000, liveMs: 3000, afterItsBidMs: 10000, afterMs: 5000, listenGraceMs: 2000, maxGraceMs: 9000 });
});

/** Joel talks, then the cohost starts a reply that opens reluctant (a 1 s hint): when the studio hears of it. */
async function heldBy(t: TestContext, query: Record<string, string>, board: Record<string, unknown> | null, pauseMs = 1000) {
  const run = await session(t, { model: 'gemini', ...query }, board);
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.studio.speak(400);
    await run.pass(200);
    const asked = Date.now();
    // (latencyMs null: no natural-reply hold, so only the timing hint can hold it.)
    run.handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: null, pauseMs });
    run.handlers().onEvent({ type: 'cohost-text', delta: 'Fine. Good buy.' });
    run.handlers().onAudio(Buffer.alloc(LIVE_SAMPLE_RATE));
    run.handlers().onEvent({ type: 'cohost-done' });
    await run.pass(2000);
    const at = run.studio.startedAt();
    assert.equal(at.length, 1, 'the reply reached the studio');
    return { waited: at[0]! - asked, traces: run.traces() };
  } finally {
    run.close();
  }
}

test('on v2 a reply that opens reluctant is held by its hint, on v1 it is not, and never while a move is open', async (t) => {
  const v2 = await heldBy(t, {}, null);
  const held = v2.traces.find((what) => /opens reluctant or hesitant: held \d+ ms/.test(what));
  assert.ok(held, 'the hold is traced');
  const ms = Number(held!.match(/held (\d+) ms/)![1]);
  assert.ok(ms > 0 && ms <= 1000, `held ${ms} ms`);
  assert.ok(v2.waited >= ms - 20, `v2 delivered after ${v2.waited} ms, held ${ms}`);

  t.mock.timers.reset();
  const v1 = await heldBy(t, { personaVersion: 'v1' }, null);
  assert.ok(!v1.traces.some((what) => what.includes('opens reluctant')));
  assert.ok(v1.waited < 100, `v1 delivered after ${v1.waited} ms`);

  // A board open for bids: nothing is held for timing, on v2 either.
  t.mock.timers.reset();
  const bidding = await heldBy(t, { deck: 'draft-bunker' }, { format: 'blind-auction', phase: 'bidding' });
  assert.ok(!bidding.traces.some((what) => what.includes('opens reluctant')));
});

test('on a deck, v2 also reads its latest sessions on any deck for runs to rest, and v1 does not', async (t) => {
  for (const [version, across] of [['v2', true], ['v1', false]] as const) {
    t.mock.timers.reset();
    const run = await session(t, { model: 'gemini', deck: 'draft-bunker', personaVersion: version }, { format: 'blind-auction', phase: 'intro' });
    try {
      let known: string | undefined;
      for (let i = 0; i < 100 && !known; i++) {
        await run.pass(20);
        known = run.traces().find((what) => /runs of three words that it has said/.test(what));
      }
      assert.ok(known, `${version}: the worn runs are read`);
      assert.equal(/latest sessions on any deck/.test(known!), across, `${version}: ${known}`);
    } finally {
      run.close();
    }
  }
});

test('on a clean channel a swear it says anyway is caught and it is told, and on a chain the sentence is held back', async (t) => {
  // The count itself: only on a clean channel, stand-ins and real ones.
  const gremlin = await getPersona('gremlin');
  const clean = createSlangCount({ ...gremlin, swears: false }, { clean: true });
  for (const line of ['Damn, that was cheap.', 'What the heck was that?', 'That is freaking expensive.', 'Holy shit.']) assert.equal(clean.swore(line), true, line);
  for (const line of ['That was cheap.', 'Hello there.', 'Classic move.']) assert.equal(clean.swore(line), false, line);
  assert.equal(createSlangCount(gremlin).swore('Damn, that was cheap.'), false, 'never on another channel');

  const family = await session(t, { model: 'gemini', channel: 'family' }, null);
  try {
    family.handlers().onEvent({ type: 'ready', voice: 'test' });
    family.handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: 0 });
    family.handlers().onEvent({ type: 'cohost-text', delta: 'Damn, that was cheap.' });
    family.handlers().onEvent({ type: 'cohost-done' });
    assert.ok(family.traces().includes('a swear word on a clean channel: told none at all'));
    assert.ok(family.calls.some((call) => (call[0] === 'note' || call[0] === 'remember') && /family audience/.test(String(call[1]))));
  } finally {
    family.close();
  }

  t.mock.timers.reset();
  const main = await session(t, { model: 'gemini' }, null);
  try {
    main.handlers().onEvent({ type: 'ready', voice: 'test' });
    main.handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: 0 });
    main.handlers().onEvent({ type: 'cohost-text', delta: 'Damn, that was cheap.' });
    main.handlers().onEvent({ type: 'cohost-done' });
    assert.ok(!main.traces().some((what) => what.includes('clean channel')));
  } finally {
    main.close();
  }

  t.mock.timers.reset();
  const chain = await session(t, { model: 'chain-sonnet', channel: 'family' }, null);
  try {
    const spent = (chain.options() as { slangSpent?: (sentence: string) => boolean }).slangSpent!;
    assert.equal(spent('Damn, that was cheap.'), true);
    assert.equal(spent('That was cheap.'), false);
  } finally {
    chain.close();
  }
});

test('YAPPED_LANGUAGE is read however it is written', async () => {
  for (const [value, language] of [['Clean', 'clean'], [' SOFT ', 'soft'], ['clean', 'clean'], ['nope', undefined]] as const) {
    process.env.YAPPED_LANGUAGE = value;
    try {
      assert.equal((await getChannel('main')).language, language, JSON.stringify(value));
    } finally {
      delete process.env.YAPPED_LANGUAGE;
    }
  }
});

test('a persona file edited so that v2 no longer fits runs v1 for the session, and says why, instead of not starting', async () => {
  const base = await getPersona('gremlin');
  const revision = (await readRevision('gremlin', 'v2'))!;
  const fits = sessionPersonaOf(base, 'v2', revision, null);
  assert.equal(fits.version, 'v2');
  assert.equal(fits.fellBack, undefined);
  // As the studio's persona editor might save it: one line a v2 replacement points at, reworded.
  const target = revision.replace![0]!;
  const edited = structuredClone(base) as Persona & Record<string, string[]>;
  const at = edited[target.field]!.findIndex((line) => line.startsWith(target.startsWith));
  assert.ok(at >= 0);
  edited[target.field]![at] = `Reworded in the studio: ${edited[target.field]![at]}`;
  const fell = sessionPersonaOf(edited, 'v2', revision, 'clean');
  assert.equal(fell.version, 'v1');
  assert.deepEqual(fell.features, {});
  assert.match(fell.fellBack ?? '', /no .* line starts .* Running v1 for this session\./);
  // v1 as edited, with the channel's language still applied.
  assert.equal(fell.persona.swears, false);
  assert.deepEqual(fell.persona[target.field as 'limits'].slice(0, edited[target.field]!.length), edited[target.field]);
});

test('the chain voice puts the timing hint on the start of a reply that opens reluctant, and none on a quick one', async () => {
  const persona = {
    id: 'test', name: 'Gremlin', tagline: '', model: 'none', voice: { provider: 'fal-elevenlabs', model: 'none', voice: 'none' },
    drive: 'You want to win.', speakingStyle: [], comedyMoves: [], bannedPhrases: [], limits: [], takes: [], emotions: ['neutral'],
  } as Persona;
  const startOf = async (line: string) => {
    const events: LiveEvent[] = [];
    const write: ChainWrite = async (_turns, _tools, _stop, onText) => {
      onText(line);
      return { text: line, calls: [], usd: 0, counted: {} };
    };
    const cohost = openChainCohost('sonnet', persona, 'Tonight: a game.', { onEvent: (event) => events.push(event), onAudio: () => undefined }, { silentVoice: true, silentRush: 10, instantPlayback: true, write, dice: () => 0.99 });
    try {
      cohost.heard!('I got the generator for two, which is a steal.');
      const from = Date.now();
      while (!events.some((event) => event.type === 'cohost-start') && Date.now() - from < 4000) await new Promise((resolve) => setTimeout(resolve, 5));
      return events.find((event) => event.type === 'cohost-start') as (LiveEvent & { pauseMs?: number }) | undefined;
    } finally {
      cohost.close();
    }
  };
  assert.equal((await startOf('Fine. Good buy.'))?.pauseMs, 1000);
  const quick = await startOf('That was a waste of two.');
  assert.ok(quick, 'a quick reply starts');
  assert.equal(quick!.pauseMs, undefined);
});
