import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { GameState } from '@yapped/shared';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';

/**
 * A whole session, offline: handleLiveSocket with a stand-in for the voice, the reader, the ears, the
 * quick model and the game (SessionParts), driven by hand on a mocked clock. Until 2026-11-25 none of
 * the session's own wiring (Set.cue's rules for when a cue may leave, a catch, a life line, a boast, the
 * open-talk clock, the chain's fixed words) had run anywhere but in a real game.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-session-run-'));
delete process.env.YAPPED_INITIATIVE;
const { handleLiveSocket, LIFE_CUE, LIFE_PAUSE_MS, ASKED_CUE, NOT_ENGLISH, PLAIN_AFTER_ONE, PLAIN_FROM_HERE } = await import('../src/live/socket.js');
const { AI_TEASED, caughtCue, SHOT_REVERSED, SHOT_TAKEN } = await import('../src/cohost/dig.js');
const { JOKE_HEARD } = await import('../src/cohost/laughs.js');
const { RECITED, SPENT } = await import('../src/cohost/worn.js');
const { quieter } = await import('../src/live/socket.js');
const { sameLine } = await import('../src/live/chain-voice.js');
const { MURMUR_LINES } = await import('../src/cohost/murmurs.js');
type SessionParts = import('../src/live/socket.js').SessionParts;
type Set = import('../src/game/game.js').Set;
type LiveCohost = import('../src/live/grok-voice.js').LiveCohost;
type LiveCohostHandlers = import('../src/live/grok-voice.js').LiveCohostHandlers;
type LiveCohostOptions = import('../src/live/grok-voice.js').LiveCohostOptions;
type EarsOptions = import('../src/live/ears.js').EarsOptions;
type EarsTiming = import('../src/live/ears.js').EarsTiming;

const START = Date.parse('2026-11-25T12:00:00Z');
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Sound as loud as a voice, this long. */
const voice = (ms: number) => {
  const samples = Math.round((LIVE_SAMPLE_RATE * ms) / 1000);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 8) * 0.3 * 32767), i * 2);
  return pcm;
};

/** The studio's end of the socket. */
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
  type(text: string) {
    this.emit('message', Buffer.from(JSON.stringify({ type: 'text', text })), false);
  }
  speak(ms: number) {
    this.emit('message', voice(ms), true);
  }
}

/** The game: whatever the board says, and a record of what the session gave it. */
interface Script {
  board: Record<string, unknown>;
  said?: string[];
  paused?: number[];
  judged?: [string, string][];
  boastTaken?: boolean;
  whereItStands?: string;
  /** Whether the game waits on the cohost's move (Game.expectsCohostMove); left out, the game has no such test. */
  expectsMove?: boolean;
  onCreatorSaid?: (text: string, set: Set) => void;
}

async function session(
  t: TestContext,
  query: Record<string, string>,
  script: Script | null,
  opts: { chain?: boolean; verdict?: (said: string) => string | null; readerMs?: number; hears?: boolean; noEars?: boolean; extras?: (calls: unknown[][]) => Partial<import('../src/live/chain-voice.js').ChainExtras> } = {},
) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  const studio = new Studio();
  const calls: unknown[][] = [];
  let handlers!: LiveCohostHandlers;
  let options!: LiveCohostOptions;
  let setup = '';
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
    ...(opts.chain
      ? {
          heard: (text: string, answer?: boolean) => void calls.push(['heard', text, answer]),
          sayNow: (line: string, after?: string, then?: string) => (calls.push(['sayNow', line, after, then]), true),
        }
      : {}),
    // (A voice that hears the room, told what the producer heard and it did not.)
    ...(opts.hears ? { unheard: (text: string) => (calls.push(['unheard', text]), true) } : {}),
    ...(opts.extras?.(calls) ?? {}),
  };
  let earsHeard: ((text: string, final: boolean, ms: number, timing?: EarsTiming) => void) | null = null;
  let earsOptions: EarsOptions | null = null;
  let set: Set | null = null;
  let started = 0;
  if (script) {
    script.said ??= [];
    script.paused ??= [];
    script.judged ??= [];
  }
  const logs: Record<string, unknown>[] = [];
  const parts: Partial<SessionParts> = {
    openCohost: (_model, _persona, given, h, o = {}) => {
      setup = given;
      handlers = h;
      options = o;
      return cohost;
    },
    createReader: () => ({
      voice: 'test',
      prepare: async (lines: string[]) => ({ ready: lines.length, of: lines.length, failed: null }),
      get: () => (opts.readerMs ? Buffer.alloc(Math.round((LIVE_SAMPLE_RATE * opts.readerMs) / 1000) * 2) : null),
    }),
    openEars: async (onHeard, _trace, given = {}) => {
      // (A computer with no transcriber has no ears of the producer's own.)
      if (opts.noEars) return null;
      earsHeard = onHeard;
      earsOptions = given;
      return { hear: () => undefined, close: () => undefined };
    },
    think: async (_system, said) => opts.verdict?.(said) ?? null,
    thinkWell: async () => null,
    judgeBid: async () => null,
    onLog: (entry) => void logs.push(entry),
    ...(script
      ? {
          createGame: (_deck, given) => {
            set = given;
            return {
              rules: 'TEST RULES',
              tools: [],
              lines: [],
              start: () => void (started += 1),
              onCreatorSaid: (text) => {
                script.said!.push(text);
                script.onCreatorSaid?.(text, given);
              },
              onCohostMove: () => ({ ok: true }),
              onAction: () => undefined,
              tick: () => undefined,
              state: () => script.board as unknown as GameState,
              logEntry: () => ({ ...script.board }),
              memories: () => [],
              pause: (ms) => void script.paused!.push(ms),
              onJudged: (said, as) => {
                script.judged!.push([as, said]);
                return as === 'boast' ? script.boastTaken === true : undefined;
              },
              ...(script.whereItStands !== undefined ? { whereItStands: () => script.whereItStands! } : {}),
              ...(script.expectsMove !== undefined ? { expectsCohostMove: () => script.expectsMove === true } : {}),
            };
          },
        }
      : {}),
  };
  const url = new URL(`ws://localhost/live?${new URLSearchParams({ persona: 'gremlin', memory: 'off', name: 'Joel', ...query })}`);
  await handleLiveSocket(studio as unknown as import('ws').WebSocket, url, parts);
  await settle();
  /** Let this much time pass, in small steps, with whatever each step sets off. */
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
    setup: () => setup,
    set: () => set!,
    started: () => started,
    ears: () => ({
      final: (text: string, timing: Partial<EarsTiming> = {}) => earsHeard!(text, true, 0, { ms: 0, ...timing }),
      pause: (text: string, timing: Partial<EarsTiming> = {}) => earsHeard!(text, false, 0, { ms: 0, pause: true, ...timing }),
      options: earsOptions,
    }),
    /** What the cohost was asked to say. */
    asked: () => calls.filter((call) => call[0] === 'note' && call[2] === true).map((call) => call[1] as string),
    /** What it was told under a name. */
    named: (name: string) => calls.filter((call) => call[0] === 'note' && call[4] === name).map((call) => call[1] as string),
    traces: () => logs.filter((entry) => entry.type === 'trace').map((entry) => String(entry.what)),
    close: () => studio.close(),
  };
}

test('a session says whose it is, tells the cohost their name and how long its line really sounds, and traces what it was shown', async (t) => {
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, { board: { format: 'blind-auction', phase: 'intro' } });
  try {
    assert.deepEqual(run.logs.find((entry) => entry.type === 'names'), { type: 'names', creator: 'Joel', cohost: 'Gremlin' });
    assert.equal(run.options().creatorName, 'Joel');
    assert.equal(typeof run.options().soundingUntil, 'function');
    assert.equal(run.options().silentVoice, undefined, 'a silent voice only when a test session asks for it');
    assert.match(run.setup(), /^TEST RULES/);
    assert.match(run.setup(), /The creator's name is Joel\./);
    // (No chat is read in a test session, so its word for the people watching is not given to it.)
    assert.doesNotMatch(run.setup(), /stream's chat is on/);
    // The auction's ears get no hint: one made of bids misread "Yup." as "Nope.".
    assert.equal(run.ears().options?.hotwords, undefined);
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    assert.equal(run.started(), 1);
    assert.ok(run.traces().some((what) => what.startsWith('shown at start: first read ')));
    // A connection made again draws its examples again, and that draw is traced too.
    run.handlers().onTrace?.('reconnected');
    assert.equal(run.traces().filter((what) => what.startsWith('shown at start: ')).length, 2);
  } finally {
    run.close();
  }
});

test('a cue leaves only while it is still true, a reaction is marked as one, and a line of its own never goes while a live voice waits on their move', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' } };
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script);
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    const set = run.set();
    set.cue('They are thinking about your bid.', true, 0, { stillTrue: () => false });
    await run.pass(200);
    assert.deepEqual(run.asked(), []);
    assert.ok(run.traces().some((what) => what.startsWith('a cue was no longer true')));
    set.cue('A generator went to them for $6.', true, 0, { ifSilent: true });
    await run.pass(200);
    assert.deepEqual(run.calls.at(-1), ['note', 'A generator went to them for $6.', true, 0, false, true]);
    // A line it would start by itself, while the bid is theirs to answer: a voice that hears the room is deaf while it speaks.
    set.cue('Say something about your bunker.', true, 0, { unasked: true });
    await run.pass(200);
    assert.equal(run.asked().includes('Say something about your bunker.'), false);
    assert.ok(run.traces().some((what) => what.startsWith('a line of its own was not started')));
    // Between items it goes, once the microphone has been quiet long enough.
    script.board = { format: 'blind-auction', phase: 'sold' };
    set.cue('Say something about your bunker.', true, 0, { unasked: 2500 });
    await run.pass(200);
    assert.deepEqual(run.calls.at(-1), ['note', 'Say something about your bunker.', true, 0, false, false]);
  } finally {
    run.close();
  }
});

test('a question of theirs is answered before a game cue that is waiting to go', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'sold' } };
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script);
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.studio.type('Why would you even want a hot tub?');
    assert.deepEqual(run.calls.at(-1), ['sendText', 'Why would you even want a hot tub?']);
    run.set().cue('The next thing is a hot tub.', true);
    await run.pass(1000);
    assert.equal(run.asked().includes('The next thing is a hot tub.'), false);
    assert.ok(run.traces().some((what) => what.startsWith('a cue waits for the answer to their question to begin')));
    // Its answer begins: the cue goes after it.
    run.handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: 0 });
    await run.pass(300);
    assert.ok(run.asked().includes('The next thing is a hot tub.'));
  } finally {
    run.close();
  }
});

test('a catch, a line from their own day and a boast reach the cohost and the game as they were built to', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' }, whereItStands: 'you hold the bid on a generator, at $6' };
  const life = "I'm having french fries right now. You can't eat.";
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script, { verdict: (said) => (said === life ? 'LIFE' : null) });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    // Caught, in so many words: own it, with where the game truly stands. It rides on their typed line.
    run.studio.type('You already asked that.');
    assert.deepEqual(run.named('caught'), [caughtCue('You hold the bid on a generator, at $6.', false)]);
    await run.pass(1500);
    assert.equal(run.asked().length, 0, 'their typed line carried it: nothing more is asked');
    // Their own day: the game is held, and the cohost is told to stay with it.
    await run.pass(3000);
    run.studio.type(life);
    await run.pass(100);
    assert.deepEqual(script.paused, [LIFE_PAUSE_MS]);
    assert.deepEqual(run.named('life'), [LIFE_CUE]);
    // A boast the patterns know, from a typed line: offered to the game first, and held for the cohost when the game does not take it.
    await run.pass(6000);
    run.studio.type('I always beat you at this game.');
    await run.pass(100);
    assert.deepEqual(script.judged, [['boast', 'I always beat you at this game.']]);
    assert.equal(run.named('boast').length, 1);
    assert.match(run.named('boast')[0]!, /^They have just staked themselves on something: "I always beat you at this game"/);
  } finally {
    run.close();
  }
});

test('on a chain, a catch goes with their sentence and where the game stands, and a late word about their day asks for the line again', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' }, whereItStands: 'they hold the bid on a generator, at $4' };
  const life = "I'm having french fries right now. You can't eat.";
  const run = await session(t, { deck: 'draft-bunker', model: 'chain-sonnet' }, script, { chain: true, verdict: (said) => (said === life ? 'LIFE' : null) });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.studio.type('You already asked that.');
    // Known from the words before its writer is shown them: the word rides with the sentence, and so does where it stands.
    const told = run.calls.map((call) => call[0] === 'note' ? `${String(call[4])}: ${String(call[1])}` : `${String(call[0])}: ${String(call[1])}`);
    assert.deepEqual(told, [`caught: ${caughtCue('They hold the bid on a generator, at $4.', false)}`, 'true: Where it stands, for your eyes only: they hold the bid on a generator, at $4.', 'sendText: You already asked that.']);
    await run.pass(3000);
    // The quick model's word on their day comes after the writer was asked, and before a sound of its answer: asked again with it.
    run.studio.type(life);
    await run.pass(100);
    assert.deepEqual(script.paused, [LIFE_PAUSE_MS]);
    assert.deepEqual(run.asked(), [LIFE_CUE]);
  } finally {
    run.close();
  }
});

test('teased about being an AI, even when the quick model calls it a shot, gets no beat and no roast: its character answers it (2026-11-25)', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' } };
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script, { verdict: () => 'SHOT' });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.studio.type("You're just an AI, you can't win this.");
    await run.pass(3000);
    run.studio.type('I built you, so I know every trick you have.');
    await run.pass(100);
    assert.deepEqual(run.named('shot'), []);
    assert.equal(run.traces().filter((what) => what.startsWith('a shot at the cohost')).length, 0);
    // Since the second judging of 2026-11-25 (rank 3) the voice is told how to take it, from the words
    // alone, and it rides on their typed line: until then such a tease was only logged.
    assert.equal(run.traces().filter((what) => what.startsWith('teased about being an AI')).length, 2);
    assert.deepEqual(run.named('ai-tease').filter(Boolean), [AI_TEASED, AI_TEASED]);
    // A real insult is still the shot it was, with its beat and its roast.
    await run.pass(6000);
    run.studio.type("Shut up, I built you.");
    await run.pass(100);
    assert.deepEqual(run.named('shot'), [SHOT_TAKEN]);
    assert.ok(run.traces().some((what) => what.startsWith('a shot at the cohost ("Shut up, I built you.")')));
  } finally {
    run.close();
  }
});

test('an AI tease the quick model never sees, and one inside a clause it is not, and what is true of its board (rank 3 of 2026-11-25, second judging)', async (t) => {
  const item = (name: string) => ({ id: name, name });
  const script: Script = {
    board: {
      format: 'blind-auction',
      phase: 'bidding',
      players: { creator: { budget: 15, lineup: [{ item: item('Wi-Fi'), price: 5 }] }, cohost: { budget: 7, lineup: [{ item: item('A golden retriever'), price: 6 }, { item: item('A generator'), price: 7 }] } },
    },
  };
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script, { verdict: () => 'SHOT' });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    // Three words, so never put to the quick model: told all the same, with the board's true sums.
    run.studio.type('Okay, clanker.');
    await run.pass(100);
    assert.deepEqual(run.named('ai-tease'), [`${AI_TEASED} If the game comes up, this is what is true: you own a golden retriever ($6) and a generator ($7), and have $7 left.`]);
    // "Reboot, you sucker" is no "reboot you" (2026-11-25T21-36-23-210Z t=105.5): a shot, with his own buy to hit him with.
    await run.pass(6000);
    run.studio.type("Bet you're bidding on the Cobra Kai reboot, you sucker.");
    await run.pass(100);
    assert.equal(run.named('ai-tease').length, 1);
    assert.deepEqual(run.named('shot'), [`${SHOT_TAKEN} The true thing to hit them with: they paid $5 for Wi-Fi.`]);
  } finally {
    run.close();
  }
});

// A take shown because of a thing in the deck tells the cohost that thing is coming. Every game played
// today keeps its things sealed until they are read (or hides them outright), so no game passes them:
// its takes reach the auction through the wants writer, which is handed all of them. (Review of 2026-11-25.)
for (const [deck, board, chain] of [
  ['marvel-team', { format: 'blind-auction', phase: 'intro' }, false],
  ['marvel-team', { format: 'blind-auction', phase: 'intro' }, true],
  ['who-marvel', { format: 'who-am-i', phase: 'intro' }, false],
  ['mystery-7c2e', { format: 'blind-auction', phase: 'intro', secret: true }, false],
] as const) {
  test(`a sealed deck's things never reach the voice, not even for finding its takes: ${deck}${chain ? ' on a chain' : ''} (2026-11-25)`, async (t) => {
    const run = await session(t, { deck, model: chain ? 'chain-sonnet' : 'gemini' }, { board: { ...board } }, { chain });
    try {
      assert.equal(run.options().deckItems, undefined);
      assert.doesNotMatch(run.setup(), /Scarlet Witch/);
    } finally {
      run.close();
    }
  });
}

test('a boast the game takes is not told to the cohost', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' }, boastTaken: true };
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script);
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.studio.type('I always beat you at this game.');
    await run.pass(100);
    assert.equal(script.judged!.length, 1);
    assert.deepEqual(run.named('boast'), []);
    assert.ok(run.traces().some((what) => what.includes('the game holds it')));
  } finally {
    run.close();
  }
});

test('on a chain in Who Am I: the ears get the names, "and my" is "Am I", the game\'s own yes is the answer, and a yes to its question is no echo', async (t) => {
  const script: Script = {
    board: { format: 'who-am-i', phase: 'asking', guesser: 'creator' },
    onCreatorSaid: (text, set) => void (/thor/i.test(text) && set.say?.('Yes!', 'They got it.')),
  };
  const run = await session(t, { deck: 'who-marvel', model: 'chain-sonnet' }, script, { chain: true });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    assert.match(run.ears().options?.hotwords ?? '', /^Am I .*Thor.*Hulk.*\? Do I\?$/);
    // A guess, as the transcriber wrote it: the game reads "Am I", answers with its own words at once, and the writer is not asked again.
    run.studio.speak(400);
    await run.pass(300);
    run.ears().final('and my thor?');
    assert.deepEqual(script.said, ['Am I thor?']);
    assert.ok(run.traces().some((what) => what.startsWith('ears: read "and my thor?" as "Am I thor?"')));
    assert.deepEqual(run.calls.filter((call) => call[0] === 'sayNow'), [['sayNow', 'Yes!', 'Am I thor?', 'They got it.']]);
    assert.deepEqual(run.calls.filter((call) => call[0] === 'heard'), []);

    // Its own card: it asks, and their "Yeah." begun as its line ends is the answer, not its voice coming back.
    const itsLine = async () => {
      run.handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: 0 });
      run.handlers().onAudio(Buffer.alloc(LIVE_SAMPLE_RATE * 2));
      run.handlers().onEvent({ type: 'cohost-text', delta: 'Am I a hero?' });
      run.handlers().onEvent({ type: 'cohost-done' });
      await run.pass(1100);
      run.studio.speak(100);
      await run.pass(200);
      run.ears().final('Yeah.');
    };
    script.board = { format: 'who-am-i', phase: 'asking', guesser: 'cohost' };
    await itsLine();
    assert.deepEqual(script.said, ['Am I thor?', 'Yeah.']);
    // (On their own card its lines are answers, and the same "Yeah." just after one is its own voice in the microphone.)
    script.board = { format: 'who-am-i', phase: 'asking', guesser: 'creator' };
    await run.pass(3000);
    await itsLine();
    assert.deepEqual(script.said, ['Am I thor?', 'Yeah.']);
    assert.ok(run.traces().some((what) => what === 'ears: took "Yeah." for the cohost\'s own voice in the microphone'));
  } finally {
    run.close();
  }
});

test('how long its line really sounds counts what is still waiting behind the reader', async (t) => {
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, { board: { format: 'blind-auction', phase: 'bidding' } }, { readerMs: 1000 });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    assert.equal(run.set().read('The next thing is a generator.'), 1000);
    run.handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: 0 });
    run.handlers().onAudio(Buffer.alloc((LIVE_SAMPLE_RATE * 2) / 2)); // half a second of its voice, behind the reader
    assert.equal(run.options().soundingUntil!(), START + 1000 + 120 + 500);
    await run.pass(1400);
    // Played now: it sounds until half a second after it went out, and nothing is waiting.
    const until = run.options().soundingUntil!();
    assert.ok(until > Date.now() && until <= Date.now() + 500, String(until - Date.now()));
  } finally {
    run.close();
  }
});

test('with no game on, it brings something up itself after eight to ten seconds of quiet, and not twice without their answer', async (t) => {
  const run = await session(t, { model: 'gemini' }, null);
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    await run.pass(7_000);
    assert.deepEqual(run.asked(), []);
    await run.pass(4_000);
    assert.equal(run.asked().length, 1);
    assert.match(run.asked()[0]!, /^It has gone quiet\. Bring something up yourself, one line: /);
    assert.equal(run.logs.filter((entry) => entry.type === 'initiative').length, 1);
    await run.pass(30_000);
    assert.equal(run.asked().length, 1, 'nobody answered: one line, and then quiet');
    run.studio.type('Not much, just working on the app today.');
    await run.pass(11_000);
    assert.equal(run.asked().length, 2);
    assert.match(run.asked()[1]!, /^It has gone quiet\./);
  } finally {
    run.close();
  }
});

test('after a game it conceded, the first line it starts itself is told so, and only that one (rank 26, review of 2026-11-25)', async (t) => {
  // auction-haiku-scripted 155.0 and 172.8: "I think you're winning." and then "Who buys that?" of his water purifier.
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, { board: { format: 'blind-auction', phase: 'finished', verdict: 'conceded' } });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    await run.pass(30_000);
    assert.equal(run.asked().length, 1);
    assert.match(run.asked()[0]!, /^It has gone quiet\. .* You conceded this game: they won\. Do not run down what they won with\.$/);
    run.studio.type('Not much, just working on the app today.');
    await run.pass(11_000);
    assert.equal(run.asked().length, 2);
    assert.doesNotMatch(run.asked()[1]!, /conceded/);
  } finally {
    run.close();
  }
});

// ---- Rank 41 and 44 of 2026-11-25: small sounds under their talk, the move at their pause under its
// own line, and its answer begun at their pause.

/** A chain voice's extras, as a stand-in that writes down what it is asked with the rest of what the cohost is told. */
function chainExtras(calls: unknown[][], made: string[] = MURMUR_LINES) {
  return {
    murmurs: () => (calls.push(['murmurs']), made),
    murmur: () => Buffer.alloc(Math.round(LIVE_SAMPLE_RATE * 0.3) * 2, 1),
    heardEarly: (text: string, along?: string) => {
      calls.push(['heardEarly', text, along]);
      return {
        confirm: (final: string) => (calls.push(['confirm', final]), sameLine(text, final)),
        drop: (why: string) => void calls.push(['drop', why]),
      };
    },
  };
}

test('with small sounds on, a chain voice says one of its own under a stretch of their talk: in the studio, the log and its ear, and not as their words', async (t) => {
  t.mock.method(Math, 'random', () => 0.1);
  const script: Script = { board: { format: 'blind-auction', phase: 'sold', players: { cohost: { lineup: [] } } } };
  const run = await session(t, { deck: 'draft-bunker', model: 'chain-sonnet', murmurs: 'on' }, script, { chain: true, extras: (calls) => chainExtras(calls) });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    // Its takes are asked for as the session opens.
    assert.ok(run.calls.some((call) => call[0] === 'murmurs'));
    const stretch = async (said: string) => {
      run.studio.speak(2500);
      await run.pass(300);
      run.ears().pause(said);
    };
    await stretch('so I was at the shop and they had this thing');
    const sent = () => run.studio.received.filter((data): data is string => typeof data === 'string').map((data) => JSON.parse(data) as { type: string; name?: string }).filter((event) => event.type === 'murmur');
    assert.deepEqual(sent().map((event) => event.name), ['Mm.']);
    assert.deepEqual(run.logs.filter((entry) => entry.type === 'murmur').map((entry) => entry.words), ['Mm.']);
    // Told what it said, under a name of its own: it waits for whatever it is shown next.
    assert.deepEqual(run.named('murmur'), ['You said "Mm." under them while they were talking.']);
    // (And before the answer begun at the same pause, which carries it.)
    const told = run.calls.findIndex((call) => call[0] === 'note' && call[4] === 'murmur');
    assert.ok(told >= 0 && told < run.calls.findIndex((call) => call[0] === 'heardEarly'));
    // Its own "Mm." back in through a phone's speaker is not a line of theirs.
    await run.pass(100);
    run.ears().final('Mm.');
    assert.ok(run.traces().includes('ears: took "Mm." for the cohost\'s own voice in the microphone'));
    assert.equal(run.calls.some((call) => call[0] === 'heard' && call[1] === 'Mm.'), false);
    // Not again inside fifteen seconds; then the other of the two, never the same twice running.
    await run.pass(5000);
    await stretch('and then the guy at the counter just looks at me and');
    assert.equal(sent().length, 1);
    await run.pass(12_000);
    await stretch('and then the guy at the counter just looks at me and');
    assert.deepEqual(sent().map((event) => event.name), ['Mm.', 'Yeah.']);
    // Six a game at most.
    for (let i = 0; i < 6; i++) {
      await run.pass(16_000);
      await stretch('and then the guy at the counter just looks at me and');
    }
    assert.equal(sent().length, 6);
    // (Its track in the recording has it at six tenths of its level.)
    assert.equal(quieter(Buffer.from([0x10, 0x27]), 0.6).readInt16LE(0), 6000);
  } finally {
    run.close();
  }
});

test('no small sound while the game waits on their move, or over a question; a voice that hears the room plays its recorded one', async (t) => {
  t.mock.method(Math, 'random', () => 0.1);
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding', highBid: { by: 'cohost', amount: 6 }, players: { cohost: { lineup: [] } } } };
  const run = await session(t, { deck: 'draft-bunker', model: 'chain-sonnet', murmurs: 'on' }, script, { chain: true, extras: (calls) => chainExtras(calls) });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.studio.speak(2500);
    await run.pass(300);
    run.ears().pause('so I was at the shop and they had this thing');
    assert.equal(run.logs.filter((entry) => entry.type === 'murmur').length, 0, 'their bid to beat or let go');
    // They hold the bid: the next move is its own, and the talk is theirs to fill.
    script.board = { ...script.board, highBid: { by: 'creator', amount: 7 } };
    run.studio.speak(2500);
    await run.pass(300);
    run.ears().pause('so what do you think I should do about the doctor then?');
    assert.equal(run.logs.filter((entry) => entry.type === 'murmur').length, 0, 'a question');
    run.studio.speak(2500);
    await run.pass(300);
    run.ears().pause('so I was at the shop and they had this thing');
    assert.equal(run.logs.filter((entry) => entry.type === 'murmur').length, 1);
  } finally {
    run.close();
  }
  t.mock.timers.reset();
  const live = await session(t, { model: 'gemini', murmurs: 'on' }, null);
  try {
    live.studio.speak(2500);
    await live.pass(300);
    live.ears().pause('so I was at the shop and they had this thing');
    assert.deepEqual(live.logs.filter((entry) => entry.type === 'murmur').map((entry) => [entry.name, entry.words]), [['mm', 'Mm.']]);
    assert.deepEqual(live.named('murmur'), ['You said "Mm." under them while they were talking.']);
  } finally {
    live.close();
  }
});

test('on a chain its answer is begun at their pause on talk, and the final reading confirms it, drops it, or their voice drops it first', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'sold', lastResult: { item: { name: 'A generator' }, winner: 'creator', price: 6 }, players: { cohost: { lineup: [] } } } };
  const run = await session(t, { deck: 'draft-bunker', model: 'chain-sonnet' }, script, { chain: true, extras: (calls) => chainExtras(calls) });
  const of = (kind: string) => run.calls.filter((call) => call[0] === kind).map((call) => call[1]);
  const standing = 'Where it stands, for your eyes only: A generator has gone to THEM for $6. That is settled.';
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    // Begun at the pause, with where the game stands for that answer; the final has the same words: it
    // goes out, and the line is not passed on again.
    run.studio.speak(1500);
    await run.pass(300);
    run.ears().pause('I think the generator is overrated.');
    assert.deepEqual(run.calls.filter((call) => call[0] === 'heardEarly'), [['heardEarly', 'I think the generator is overrated.', standing]]);
    assert.equal(run.calls.some((call) => call[0] === 'note' && call[1] === standing), false, 'only with the answer begun');
    await run.pass(300);
    run.ears().final('I think the generator is overrated.');
    assert.deepEqual(of('confirm'), ['I think the generator is overrated.']);
    assert.deepEqual(of('heard'), []);
    assert.ok(run.traces().some((what) => what.startsWith('the final reading confirmed the answer begun at their pause')));
    // The final has more words: dropped, and the final goes to the writer as ever.
    await run.pass(3000);
    run.studio.speak(1500);
    await run.pass(300);
    run.ears().pause('The hot tub is');
    await run.pass(300);
    run.ears().final('The hot tub is honestly the best thing in this whole bunker.');
    assert.deepEqual(of('heard'), ['The hot tub is honestly the best thing in this whole bunker.']);
    // (As ever, where the game stands goes in front of the final, now that the answer begun is not going.)
    assert.equal(run.calls.filter((call) => call[0] === 'note' && call[1] === standing).length, 1);
    // Their voice again first: dropped there and then.
    await run.pass(3000);
    run.studio.speak(1500);
    await run.pass(300);
    run.ears().pause('Wait, I have a question.');
    assert.equal(of('heardEarly').at(-1), 'Wait, I have a question.');
    await run.pass(20);
    run.studio.speak(400);
    assert.deepEqual(of('drop').at(-1), 'they went on talking');
    // Not on a move, one word, a scrap, or a call for the next item.
    script.board = { format: 'blind-auction', phase: 'bidding', highBid: { by: 'cohost', amount: 6 }, players: { cohost: { lineup: [] } } };
    const begun = of('heardEarly').length;
    for (const said of ['Seven.', 'Yeah.', 'Thank you.', 'Next one.']) {
      await run.pass(3000);
      run.studio.speak(1500);
      await run.pass(300);
      run.ears().pause(said);
      run.ears().final(said);
    }
    assert.equal(of('heardEarly').length, begun);
  } finally {
    run.close();
  }
  t.mock.timers.reset();
  process.env.YAPPED_CHAIN_EARLY = 'off';
  const off = await session(t, { deck: 'draft-bunker', model: 'chain-sonnet' }, { board: { format: 'blind-auction', phase: 'sold', players: { cohost: { lineup: [] } } } }, { chain: true, extras: (calls) => chainExtras(calls) });
  try {
    off.studio.speak(1500);
    await off.pass(300);
    off.ears().pause('I think the generator is overrated.');
    assert.equal(off.calls.some((call) => call[0] === 'heardEarly'), false);
  } finally {
    delete process.env.YAPPED_CHAIN_EARLY;
    off.close();
  }
});

test('a bid said over its own line, plainly theirs and with the studio holding the line, is taken at their pause and passed on to a voice that hears the room at once', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding', highBid: { by: 'cohost', amount: 6 }, players: { cohost: { lineup: [] } } } };
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script, { hears: true });
  const line = () => {
    run.handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: 0 });
    run.handlers().onAudio(Buffer.alloc(LIVE_SAMPLE_RATE * 2 * 3)); // three seconds of its line
  };
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    // Under its line, with nothing from the studio: it may be its own voice, and waits for the final.
    line();
    run.studio.speak(400);
    await run.pass(300);
    run.ears().pause('Seven.');
    assert.deepEqual(script.said, []);
    await run.pass(4000);
    // The studio holds the line under their voice: the bid is theirs, taken now and passed on in words.
    run.handlers().onEvent({ type: 'cohost-done' });
    line();
    run.studio.emit('message', Buffer.from(JSON.stringify({ type: 'held', reply: 1 })), false);
    run.studio.speak(400);
    await run.pass(300);
    run.ears().pause('Fine, seven dollars.');
    assert.deepEqual(script.said, ['Fine, seven dollars.']);
    assert.deepEqual(run.calls.filter((call) => call[0] === 'unheard'), [['unheard', 'Fine, seven dollars.']]);
    assert.ok(run.traces().some((what) => what.endsWith('under its own line, which they were talking over')));
    // Its final reading is not passed on a second time.
    await run.pass(200);
    run.ears().final('Fine, fine, seven dollars, fine.');
    await run.pass(3000);
    assert.equal(run.calls.filter((call) => call[0] === 'unheard').length, 1);
  } finally {
    run.close();
  }
});

test("the studio's talk-over decisions are written to the live log with their evidence, and a malformed one is not (2026-12-04)", async (t) => {
  const run = await session(t, { model: 'gemini' }, null);
  const send = (command: Record<string, unknown>) => run.studio.emit('message', Buffer.from(JSON.stringify(command)), false);
  try {
    send({ type: 'talk-over', reply: 2, decision: 'hold', atEpochMs: START + 1300, band: 0.031, room: 0.002, level: 0.05, voicing: 0.81, echo: 0.004, spokeMs: 400, note: 'not part of it' });
    send({ type: 'talk-over', reply: 2, decision: 'resume', atEpochMs: START + 1700, band: 0.001, room: 0.002, level: 0.004 });
    send({ type: 'talk-over', reply: 2, decision: 'mute', atEpochMs: START + 1800, band: 0.03, room: 0.002, level: 0.05 });
    send({ type: 'talk-over', reply: 2, decision: 'cut', atEpochMs: START + 1900, band: 'loud', room: 0.002, level: 0.05 });
    await run.pass(40);
    const written = run.logs.filter((entry) => entry.type === 'talk-over');
    assert.deepEqual(written, [
      { from: 'creator', type: 'talk-over', reply: 2, decision: 'hold', atEpochMs: START + 1300, band: 0.031, room: 0.002, level: 0.05, voicing: 0.81, echo: 0.004, spokeMs: 400 },
      { from: 'creator', type: 'talk-over', reply: 2, decision: 'resume', atEpochMs: START + 1700, band: 0.001, room: 0.002, level: 0.004 },
    ]);
  } finally {
    run.close();
  }
});

test('reader lines are numbered, and the studio saying when one was heard is logged with its delay, once, and only for a line that was sent (2026-12-04)', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' } };
  const run = await session(t, { deck: 'draft-bunker', model: 'chain-sonnet' }, script, { chain: true, readerMs: 1500 });
  const send = (command: Record<string, unknown>) => run.studio.emit('message', Buffer.from(JSON.stringify(command)), false);
  const readerEvents = () =>
    run.studio.received
      .filter((one): one is string => typeof one === 'string')
      .map((one) => JSON.parse(one) as { type: string; line?: number; text?: string })
      .filter((one) => one.type === 'reader');
  try {
    const sentAt = Date.now();
    run.set().read('Item one: a stand-up comedian.');
    await run.pass(400);
    run.set().read('Item two: a newborn baby.');
    assert.deepEqual(readerEvents().map((one) => [one.line, one.text]), [[1, 'Item one: a stand-up comedian.'], [2, 'Item two: a newborn baby.']]);
    // The first began to play 230 ms after it was sent, output latency and all.
    send({ type: 'reader-played', line: 1, atEpochMs: sentAt + 230 });
    send({ type: 'reader-played', line: 1, atEpochMs: sentAt + 900 }); // told twice: the first stands
    send({ type: 'reader-played', line: 7, atEpochMs: sentAt + 500 }); // never sent
    send({ type: 'reader-played', line: 2, atEpochMs: 'soon' });
    await run.pass(40);
    const written = run.logs.filter((entry) => entry.type === 'reader-played');
    assert.deepEqual(written, [{ from: 'creator', type: 'reader-played', line: 1, atEpochMs: sentAt + 230, sentAtEpochMs: sentAt, delayMs: 230, audioMs: 1500 }]);
    // And the log of what was sent carries the line's number, to pair them.
    assert.deepEqual(run.logs.filter((entry) => entry.type === 'reader' && 'text' in entry).map((entry) => entry.line), [1, 2]);
  } finally {
    run.close();
  }
});

// ---- The session review of 2026-11-25: Gemini's pieces of a sentence, a transcriber's scrap and the
// open-talk clock, and its slang in a stream with no game on.

/** Gemini writes their sentence down a piece at a time, each piece the sentence so far (see gemini-live.ts). */
const pieces = (run: { handlers: () => LiveCohostHandlers }, ...texts: string[]) => {
  run.handlers().onEvent({ type: 'you-start' });
  for (const text of texts) run.handlers().onEvent({ type: 'you-text', text });
};

test('on Gemini a piece of their sentence is never judged as the whole of it: with ears, their final reading is (review of 2026-11-25)', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' } };
  const judged: string[] = [];
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script, { verdict: (said) => (judged.push(said), said === 'My son just walked' ? 'LIFE' : 'NO') });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    await run.pass(3000);
    // "I said that" is how "I said that was the best pick tonight." begins, and "Say something" how
    // "Say something nice about my bunker." does: neither caught it out.
    pieces(run, 'I said that', 'I said that was the best pick tonight.');
    pieces(run, 'Say something', 'Say something nice about my bunker.');
    await run.pass(1500);
    assert.deepEqual(run.named('caught'), []);
    assert.deepEqual(run.asked(), []);
    // Four words of a sentence are not put to the quick judge, and a word on them does not hold the game.
    pieces(run, 'My son just walked', 'My son just walked past, anyway.');
    await run.pass(100);
    assert.deepEqual(judged, []);
    assert.deepEqual(script.paused, []);
    // Their final reading is the whole sentence, and that is judged, once.
    run.studio.speak(400);
    await run.pass(300);
    run.ears().final('My son just walked past, anyway.');
    await run.pass(100);
    assert.deepEqual(judged, ['My son just walked past, anyway.']);
  } finally {
    run.close();
  }
});

test("on Gemini with no ears of the producer's own, their sentence is judged once, whole, when they stop (review of 2026-11-25)", async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' } };
  const judged: string[] = [];
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script, { noEars: true, verdict: (said) => (judged.push(said), said === 'My son just walked' ? 'LIFE' : 'NO') });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    await run.pass(3000);
    pieces(run, 'My son just walked', 'My son just walked past, anyway.');
    await run.pass(100);
    assert.deepEqual(judged, []);
    run.handlers().onEvent({ type: 'you-stop' });
    await run.pass(100);
    assert.deepEqual(judged, ['My son just walked past, anyway.']);
    assert.deepEqual(script.paused, []);
    // A catch in so many words is still known from the words, from the whole of them.
    await run.pass(6000);
    pieces(run, 'You already', 'You already asked that.');
    assert.deepEqual(run.named('caught'), []);
    run.handlers().onEvent({ type: 'you-stop' });
    assert.equal(run.named('caught').length, 1);
  } finally {
    run.close();
  }
});

test("with no game on, a transcriber's scrap of a noise is not their answer: the open-talk clock stays quiet (review of 2026-11-25)", async (t) => {
  const run = await session(t, { model: 'gemini' }, null);
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    await run.pass(11_000);
    assert.equal(run.asked().length, 1);
    await run.pass(10_000);
    // Nobody is there. A chair scrapes, loud on the microphone, and Whisper writes its "You.".
    run.studio.speak(300);
    await run.pass(200);
    run.ears().final('You.');
    await run.pass(15_000);
    assert.equal(run.asked().length, 1, 'one line, and then quiet');
    // A line of theirs is an answer.
    run.studio.speak(1500);
    await run.pass(200);
    run.ears().final('Not much, just working on the app today.');
    await run.pass(15_000);
    assert.equal(run.asked().length, 2);
  } finally {
    run.close();
  }
});

test('a stock phrase the ears were unsure of, with no voice on the microphone while it was read, is the room: not their subtitle, nothing the game or the cohost goes by; a sure one is theirs, and so is an unsure one over a voice (2026-11-27T19-46-20)', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'sold', players: { cohost: { lineup: [] } } } };
  const run = await session(t, { deck: 'draft-bunker', model: 'chain-sonnet' }, script, { chain: true });
  const subtitles = () =>
    run.studio.received
      .filter((one): one is string => typeof one === 'string')
      .map((one) => JSON.parse(one) as { type: string; text?: string })
      .filter((one) => one.type === 'you-text')
      .map((one) => one.text);
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    // The rumble on his microphone, read as "you" so far and "Thank you." in the end, at -0.9 and -0.81.
    // (His last word was a while before, outside the stretch it read: the rumble is no voice to the
    // microphone's own test, see mic-voice.ts.)
    run.studio.speak(800);
    await run.pass(2500);
    run.ears().pause('you', { logprob: -0.9 });
    run.ears().final('Thank you.', { logprob: -0.81, audio: 1200, quiet: 300, behind: 200 });
    await run.pass(3000);
    assert.deepEqual(subtitles(), []);
    assert.deepEqual(script.said, []);
    assert.equal(run.options().creatorSaidSince?.(0), '');
    assert.ok(run.traces().includes('ears: took "Thank you." for the room, not the creator (logprob -0.81)'));
    // His soft "Okay", read unsurely by small.en, with his voice on the microphone as it was said
    // (2026-11-27T21-11-16 t=63: it was lost with the room).
    run.studio.speak(800);
    await run.pass(200);
    run.ears().final('Okay', { logprob: -0.53, audio: 1000, quiet: 500, behind: 0 });
    assert.deepEqual(subtitles(), ['Okay']);
    await run.pass(3000);
    // Their own, read surely.
    run.studio.speak(800);
    await run.pass(200);
    run.ears().final('Thank you.', { logprob: -0.2 });
    assert.deepEqual(subtitles(), ['Okay', 'Thank you.']);
    assert.deepEqual(script.said, ['Okay', 'Thank you.']);
    assert.match(run.options().creatorSaidSince?.(0) ?? '', /Thank you\.$/);
  } finally {
    run.close();
  }
});

test(`a short word is judged before it is anyone's subtitle: the stray "you" of 2026-11-27T22-05-56 is not shown, and his real short replies are (2026-12-04)`, async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding', players: { cohost: { lineup: [] } } } };
  const run = await session(t, { deck: 'draft-bunker', model: 'chain-sonnet' }, script, { chain: true });
  const subtitles = () =>
    run.studio.received
      .filter((one): one is string => typeof one === 'string')
      .map((one) => JSON.parse(one) as { type: string; text?: string })
      .filter((one) => one.type === 'you-text')
      .map((one) => one.text);
  /** A stretch of his voice, then the ears' final reading of it, as the logs have them. */
  const line = async (text: string, timing: Partial<EarsTiming>, voiceMs = 1100) => {
    if (voiceMs) run.studio.speak(voiceMs);
    await run.pass(100);
    run.ears().final(text, { audio: 800, quiet: 500, behind: 100, ...timing });
    await run.pass(3000);
  };
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    // Line 41 of that log: a voice on the microphone from 9.1 to 10.2 s, read by medium as "you" at
    // -0.94. It went out as his subtitle, and only after that was it kept from the writer.
    await line('you', { logprob: -0.94, by: 'medium' });
    assert.deepEqual(subtitles(), []);
    assert.deepEqual(script.said, []);
    assert.ok(run.traces().some((one) => /^ears: took "you" for the room, not the creator \(logprob -0\.94, \d+ ms of voice in its stretch\)$/.test(one)), run.traces().join('\n'));
    // His own: a sure "you", an unsure one over his voice, and replies with more in them, however unsure.
    await line('you', { logprob: -0.3 });
    await line('You.', { logprob: -0.55 });
    await line('yeah you', { logprob: -0.9 });
    await line('you did', { logprob: -0.95 });
    assert.deepEqual(subtitles(), ['you', 'You.', 'yeah you', 'you did']);
    assert.deepEqual(script.said, ['you', 'You.', 'yeah you', 'you did']);
  } finally {
    run.close();
  }
});

test('its slang is counted by the stretch: a game, and with none as long as one of his games, and a voice that keeps what it is told is told once a stretch (review of 2026-11-25)', async (t) => {
  let reply = 0;
  const lines = (run: { handlers: () => LiveCohostHandlers }, ...texts: string[]) => {
    for (const text of texts) {
      run.handlers().onEvent({ type: 'cohost-start', reply: ++reply, latencyMs: 0 });
      run.handlers().onEvent({ type: 'cohost-text', delta: text });
      run.handlers().onEvent({ type: 'cohost-done' });
    }
  };
  const plainTalk = (n: number) => Array.from({ length: n }, (_, i) => `Plain talk, number ${reply + i}.`);
  const run = await session(t, { model: 'gemini' }, null);
  const kept = () => run.calls.filter((call) => call[0] === 'remember' && /online words/.test(String(call[1]))).map((call) => String(call[1]));
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    lines(run, 'Bro, that is wild.', 'Dude, no way you finished it.');
    assert.equal(kept().length, 1);
    // No game is on: it is not told about a game, nor that it has had them for good.
    assert.doesNotMatch(kept()[0]!, /game|rest of it/);
    lines(run, 'Bro, you have to try it.');
    assert.equal(kept().length, 1, 'told once for the stretch, not once more for every such line');
    // A stretch as long as one of his games later, the count starts again.
    lines(run, ...plainTalk(40));
    lines(run, 'Bro, what.');
    assert.equal(kept().length, 1);
    lines(run, 'Dude, no.');
    assert.equal(kept().length, 2);
  } finally {
    run.close();
  }
  // In a game the game is the stretch, however long it runs, and once it is over the count starts again.
  t.mock.timers.reset();
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' } };
  const game = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script);
  const keptInGame = () => game.calls.filter((call) => call[0] === 'remember' && /online words/.test(String(call[1]))).map((call) => String(call[1]));
  try {
    game.handlers().onEvent({ type: 'ready', voice: 'test' });
    lines(game, 'Bro, seven.', ...plainTalk(50), 'Dude, eight.');
    assert.equal(game.named('slang').length, 1);
    assert.match(game.named('slang')[0]!, /for this game\. None for the rest of it\.$/);
    script.board = { format: 'blind-auction', phase: 'finished' };
    lines(game, "Let's go!");
    assert.deepEqual(keptInGame(), []);
    lines(game, 'Bro, I won that.');
    assert.equal(keptInGame().length, 1);
  } finally {
    game.close();
  }
});

test('on a chain the session tells its voice when the slang share is spent, so a third "Bro, ..." line loses the word (rank 11, review of 2026-11-25)', async (t) => {
  // Until the review nothing passed slangSpent, and the chain's filter never ran in a session
  // (who-sonnet-replay: "bro" or "dude" in 7 of 48 lines).
  const { withoutSlangWords } = await import('../src/live/chain-voice.js');
  let reply = 0;
  const lines = (run: { handlers: () => LiveCohostHandlers }, ...texts: string[]) => {
    for (const text of texts) {
      run.handlers().onEvent({ type: 'cohost-start', reply: ++reply, latencyMs: 0 });
      run.handlers().onEvent({ type: 'cohost-text', delta: text });
      run.handlers().onEvent({ type: 'cohost-done' });
    }
  };
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' } };
  const run = await session(t, { deck: 'draft-bunker', model: 'chain-sonnet' }, script, { chain: true });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    const spent = (run.options() as { slangSpent?: (sentence: string) => boolean }).slangSpent;
    assert.equal(typeof spent, 'function');
    const third = 'Bro, that one is mine.';
    lines(run, 'Bro, seven.');
    assert.equal(spent!(third), false, 'one such line is its share and more');
    lines(run, 'Dude, eight.');
    assert.equal(spent!(third), true);
    assert.equal(spent!('That one is mine.'), false, 'a line with none of the words is never held up');
    // What the chain does with a sentence it is told of (see reply() in chain-voice.ts).
    assert.equal(withoutSlangWords(third), 'That one is mine.');
    // Once the game is over, the first line after it is a new stretch, not held to the game's count.
    script.board = { format: 'blind-auction', phase: 'finished' };
    assert.equal(spent!(third), false);
  } finally {
    run.close();
  }
});

test('a question about the cohost itself holds no game and keeps nothing for the next cue (rank 11 of 2026-11-25)', async (t) => {
  // Test game auction-gemini-scripted t=102.2: judged their own life, the game was held, and the word
  // about their day rode in with the next item: "Which villains showed up in those cartoons? Three dollars."
  const script: Script = { board: { format: 'blind-auction', phase: 'sold' } };
  const asks = new Set(['Alright, Gremlin, forget the bunker. What were you even doing last night?', 'Do you even like dogs, Gremlin?']);
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script, { verdict: (said) => (asks.has(said) ? 'ASKED' : null) });
  const toldAsked = () => run.calls.filter((call) => call[0] === 'note' && call[1] === ASKED_CUE);
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.studio.type('Alright, Gremlin, forget the bunker. What were you even doing last night?');
    await run.pass(100);
    assert.deepEqual(script.paused, [], 'the game is not held');
    assert.deepEqual(run.named('life'), []);
    assert.deepEqual(run.named('about-it'), [ASKED_CUE]);
    assert.ok(run.traces().some((what) => what.startsWith('they asked about the cohost itself ("Alright, Gremlin')));
    // Nothing came back by itself: it is asked for, for that answer only.
    await run.pass(1300);
    assert.deepEqual(toldAsked().at(-1), ['note', ASKED_CUE, true, 0, true, true]);
    // Its answer had begun before the verdict, as on Gemini it mostly has: nothing is held to ride in with the game's next cue.
    await run.pass(6000);
    const before = toldAsked().length;
    run.studio.type('Do you even like dogs, Gremlin?');
    run.handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: 0 });
    await run.pass(3000);
    assert.ok(run.traces().some((what) => what.startsWith('they asked about the cohost itself ("Do you even like dogs')));
    assert.equal(toldAsked().length, before);
    assert.deepEqual(script.paused, []);
  } finally {
    run.close();
  }
});

test('on a chain, a late word that they asked about it asks for the line again, and the game is not held (2026-11-25)', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' } };
  const question = 'What were you even doing last night, Gremlin?';
  const run = await session(t, { deck: 'draft-bunker', model: 'chain-sonnet' }, script, { chain: true, verdict: (said) => (said === question ? 'ASKED' : null) });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.studio.type(question);
    await run.pass(100);
    assert.deepEqual(script.paused, []);
    assert.deepEqual(run.asked(), [ASKED_CUE]);
  } finally {
    run.close();
  }
});

test('a line in another language is logged, and the cohost is told quietly once, not asked to say it again (rank 29 of 2026-11-25)', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' } };
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script);
  let reply = 0;
  const line = (text: string) => {
    run.handlers().onEvent({ type: 'cohost-start', reply: ++reply, latencyMs: 0 });
    run.handlers().onEvent({ type: 'cohost-text', delta: text });
    run.handlers().onEvent({ type: 'cohost-done' });
  };
  const foreign = () => run.logs.filter((entry) => entry.type === 'trace' && entry.foreign === true);
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    // Test game auction-gemini-replay t=42.2, after "Okay if you say so.".
    line('Necesito ese perro en mi búnker.');
    assert.deepEqual(run.named('english'), [NOT_ENGLISH]);
    assert.equal(run.asked().length, 0, 'nothing is asked of it: the line cannot be unsaid');
    assert.equal(foreign().length, 1);
    assert.match(String(foreign()[0]!.what), /Necesito ese perro en mi búnker\./);
    // A second in a row is logged, and it is not told again.
    line('Quiero esta cosa para mi casa.');
    assert.equal(foreign().length, 2);
    assert.equal(run.named('english').length, 1);
    // An English line between, and the next one is told again.
    line('Five.');
    line('Necesito ese perro en mi búnker.');
    assert.equal(run.named('english').length, 2);
  } finally {
    run.close();
  }
});

test('a big word is told after one line on a voice that hears the room, and after two in six on a chain (rank 12 of 2026-11-25)', async (t) => {
  const lines = (run: { handlers: () => LiveCohostHandlers }, ...texts: string[]) => {
    let reply = 0;
    for (const text of texts) {
      run.handlers().onEvent({ type: 'cohost-start', reply: ++reply, latencyMs: 0 });
      run.handlers().onEvent({ type: 'cohost-text', delta: text });
      run.handlers().onEvent({ type: 'cohost-done' });
    }
  };
  const gemini = await session(t, { deck: 'draft-bunker', model: 'gemini' }, { board: { format: 'blind-auction', phase: 'bidding' } });
  try {
    gemini.handlers().onEvent({ type: 'ready', voice: 'test' });
    // auction-gemini-scripted t=17.9.
    lines(gemini, 'Three.', 'His skills are totally unproven.');
    assert.deepEqual(gemini.named('plain'), [PLAIN_AFTER_ONE]);
  } finally {
    gemini.close();
  }
  t.mock.timers.reset();
  const chain = await session(t, { deck: 'draft-bunker', model: 'chain-sonnet' }, { board: { format: 'blind-auction', phase: 'bidding' } }, { chain: true });
  try {
    chain.handlers().onEvent({ type: 'ready', voice: 'test' });
    lines(chain, 'Three.', 'His skills are totally unproven.');
    assert.deepEqual(chain.named('plain'), []);
    lines(chain, 'Food is definitely a bunker necessity.');
    assert.deepEqual(chain.named('plain'), [PLAIN_FROM_HERE]);
  } finally {
    chain.close();
  }
});

/** The cohost says these lines, one after another. */
let replies = 100;
const saysLines = (run: { handlers: () => LiveCohostHandlers }, ...texts: string[]) => {
  for (const text of texts) {
    run.handlers().onEvent({ type: 'cohost-start', reply: ++replies, latencyMs: 0 });
    run.handlers().onEvent({ type: 'cohost-text', delta: text });
    run.handlers().onEvent({ type: 'cohost-done' });
  }
};

test('the first sure insult of a session is always roasted; a later one may get the reversal, once (second judging of 2026-11-25)', async (t) => {
  // The dice at their lowest: until this judging the very first insult got the reversal on such a roll,
  // as it did in two scripted build-offs of three (2026-11-25T21-36-23-210Z and -212Z).
  t.mock.method(Math, 'random', () => 0);
  const script: Script = { board: { format: 'blind-auction', phase: 'sold' } };
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script);
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.studio.type("You're trash at this, nobody asked.");
    await run.pass(60_000);
    run.studio.type('Shut up, Gremlin.');
    await run.pass(60_000);
    run.studio.type("You're so annoying.");
    await run.pass(100);
    assert.deepEqual(run.named('shot').filter(Boolean), [SHOT_TAKEN, SHOT_REVERSED, SHOT_TAKEN]);
    assert.equal(run.traces().filter((what) => what === 'this shot gets the reversal, not the roast').length, 1);
  } finally {
    run.close();
  }
});

test('on a voice that hears the room, the word about a shot it answered by itself is let go, not left to ride the next cue (rank 2 of 2026-11-25, second judging)', async (t) => {
  const item = (name: string) => ({ id: name, name });
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding', players: { creator: { budget: 19, lineup: [{ item: item('A lift repairman'), price: 1 }] }, cohost: { budget: 14, lineup: [] } } } };
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script, { verdict: () => 'SHOT' });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    await run.pass(3000);
    // Heard by the voice itself: the word, with his own buy, waits for its answer to that line.
    run.studio.speak(400);
    await run.pass(300);
    run.ears().final("Shut the hell up, Gremlin. You're trash at this.");
    await run.pass(100);
    assert.deepEqual(run.named('shot'), [`${SHOT_TAKEN} The true thing to hit them with: they paid $1 for a lift repairman.`]);
    // Its own answer begins (after the beat): the word was for that answer, and is taken back, so the
    // next bid's cue does not carry it ("Four. Trusting one cable is stupid.", mystery-gemini-scripted t=57.4).
    run.handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: 0 });
    await run.pass(1500);
    assert.equal(run.named('shot').at(-1), '');
    assert.equal(run.asked().some((cue) => cue.startsWith(SHOT_TAKEN)), false, 'nor asked for on top of its answer');
    // A shot only the quick model saw, judged after its answer had begun: nothing is told at all.
    await run.pass(60_000);
    const before = run.named('shot').length;
    run.studio.type('You rank everything by how loud you sound.');
    run.handlers().onEvent({ type: 'cohost-start', reply: 2, latencyMs: 0 });
    await run.pass(2000);
    assert.ok(run.traces().some((what) => what.startsWith('a shot at the cohost ("You rank everything')));
    assert.equal(run.named('shot').length, before);
  } finally {
    run.close();
  }
});

test("a jab at how it plays that the quick model calls a catch gets the roast, and a catch it only may have made is not owned as one (rank 8 of 2026-11-25, second judging)", async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' }, whereItStands: 'they hold the bid on Shrek, at $4' };
  const run = await session(t, { deck: 'draft-bunker', model: 'chain-sonnet' }, script, { chain: true, verdict: () => 'CAUGHT' });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    // mystery-sonnet-scripted t=43.9: it apologised for a question it never asked.
    run.studio.type("You couldn't even bid on a dog's bone without my help, Gremlin.");
    await run.pass(100);
    assert.deepEqual(run.named('caught'), []);
    assert.ok(run.traces().some((what) => what.includes('but it names no slip and is aimed at it: a shot')));
    assert.ok(run.asked().includes(SHOT_TAKEN), 'its answer is written again with the roast in front');
    // A line with a number in it may be a real catch: told to own it only if it really slipped.
    await run.pass(10_000);
    run.studio.type('Why did you just double bid four dollars?');
    await run.pass(100);
    assert.ok(run.asked().includes(caughtCue('They hold the bid on Shrek, at $4.', false, false)));
  } finally {
    run.close();
  }
});

test('a joke with no laugh to answer it reaches the voice, and an AI tease that is funny keeps its own word (rank 7 of 2026-11-25, second judging)', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'sold' } };
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script, { verdict: () => 'PUNCHLINE' });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    // auction-gemini-scripted t=76.6, answered "Maybe she does."
    run.studio.type("Bet she's already got a tiny bunker inside her stethoscope.");
    await run.pass(100);
    assert.deepEqual(run.named('joke'), [JOKE_HEARD]);
    assert.ok(run.traces().some((what) => what.endsWith('; its answer is told to play along')));
    await run.pass(10_000);
    run.studio.type("You're just a toaster with opinions.");
    await run.pass(100);
    assert.equal(run.named('joke').filter(Boolean).length, 1);
    assert.deepEqual(run.named('ai-tease'), [AI_TEASED]);
  } finally {
    run.close();
  }
});

test('a joke of theirs while its next line owes a move is not played along with: the move comes first (review of 2026-11-25)', async (t) => {
  // "No game point" in front of the game's order to answer a bid could leave the move out.
  // The stand-in game expects its answer to their bid.
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' }, expectsMove: true };
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script, { verdict: () => 'PUNCHLINE' });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    run.studio.type("Seven, and I'm sealing it with a dead raccoon.");
    await run.pass(100);
    assert.deepEqual(run.named('joke'), []);
    assert.ok(run.traces().some((what) => what.endsWith('; its next line owes a move, so it is not told to play along')));
    // Once the move is not owed, a joke is played along with as before.
    script.expectsMove = false;
    await run.pass(10_000);
    run.studio.type("Bet she's already got a tiny bunker inside her stethoscope.");
    await run.pass(100);
    assert.deepEqual(run.named('joke'), [JOKE_HEARD]);
  } finally {
    run.close();
  }
});

test('on a voice that hears the room, the word about their day goes in as its line ends, for the rest of the stretch (rank 14 of 2026-11-25, second judging)', async (t) => {
  const script: Script = { board: { format: 'blind-auction', phase: 'bidding' } };
  const fries = 'How does that feel that you can\'t eat? I\'m having fries right now.';
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, script, { verdict: (said) => (said === fries ? 'LIFE' : null) });
  const kept = () => run.calls.filter((call) => call[0] === 'remember' && call[1] === LIFE_CUE);
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    // Its answer had begun before the verdict, as on Gemini it mostly has (who-gemini-replay t=100.7).
    run.studio.type(fries);
    run.handlers().onEvent({ type: 'cohost-start', reply: 1, latencyMs: 0 });
    await run.pass(100);
    assert.deepEqual(script.paused, [LIFE_PAUSE_MS]);
    assert.equal(kept().length, 0, 'not on top of the answer it is giving');
    run.handlers().onEvent({ type: 'cohost-text', delta: 'I think about how people eat all the time anyway.' });
    run.handlers().onEvent({ type: 'cohost-done' });
    assert.equal(kept().length, 1);
    // Once: its next line does not put it in again.
    saysLines(run, 'Fair enough.');
    assert.equal(kept().length, 1);
  } finally {
    run.close();
  }
  // A writer keeps what it is told already: nothing more for it.
  t.mock.timers.reset();
  const chain = await session(t, { deck: 'draft-bunker', model: 'chain-sonnet' }, { board: { format: 'blind-auction', phase: 'bidding' } }, { chain: true, verdict: (said) => (said === fries ? 'LIFE' : null) });
  try {
    chain.handlers().onEvent({ type: 'ready', voice: 'test' });
    chain.studio.type(fries);
    await chain.pass(100);
    saysLines(chain, 'Wait, what kind?');
    assert.equal(chain.calls.filter((call) => call[0] === 'remember' && call[1] === LIFE_CUE).length, 0);
  } finally {
    chain.close();
  }
});

test('a sentence it has just said is told spent on a voice that hears the room, without being quoted back (rank 4 of 2026-11-25, second judging)', async (t) => {
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, { board: { format: 'blind-auction', phase: 'bidding' } });
  try {
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    // auction-gemini-scripted t=141.1 and 155.8.
    saysLines(run, "I can't. I have one dollar.", 'Take it.', "I can't. I have one dollar.");
    assert.deepEqual(run.named('spent'), [SPENT]);
    assert.ok(run.traces().some((what) => what.startsWith('it said "I have one dollar." again, or near enough')));
    // Bare moves are meant to sound alike.
    saysLines(run, 'Take it.', "I'll go two.", "I'll go two.", 'Take it for four.', 'Take it for four.');
    assert.equal(run.named('spent').length, 1);
  } finally {
    run.close();
  }
});

test('a line that was one of the examples it was shown is noted, told without the line, and not shown again (rank 1 of 2026-11-25, second judging)', async (t) => {
  const { buildSystemPrompt, getPersona, recitable } = await import('../src/cohost/persona.js');
  const gremlin = await getPersona('gremlin');
  const run = await session(t, { deck: 'draft-bunker', model: 'gemini' }, { board: { format: 'blind-auction', phase: 'bidding' } });
  try {
    // What its instructions were put together with, as the voice's own connection does it.
    buildSystemPrompt(gremlin, 'TEST', 'voice', 'blind-auction');
    const example = recitable().find((words) => words.split(/\s+/).length >= 5);
    assert.ok(example, 'an example of five words or more was shown');
    run.handlers().onEvent({ type: 'ready', voice: 'test' });
    saysLines(run, 'Fine, whatever you say.');
    assert.deepEqual(run.named('recited'), []);
    saysLines(run, example!);
    assert.deepEqual(run.named('recited'), [RECITED]);
    assert.ok(run.traces().some((what) => what === `recited an example: "${example!.slice(0, 80)}"`));
    assert.doesNotMatch(RECITED, /"/);
    // Its instructions put together again (Gemini Live reconnects about every ten minutes): never shown again this session.
    for (let i = 0; i < 20; i++) {
      buildSystemPrompt(gremlin, 'TEST', 'voice', 'blind-auction');
      assert.equal(recitable().includes(example!), false);
    }
  } finally {
    run.close();
  }
});
