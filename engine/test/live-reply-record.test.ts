import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';

/**
 * Each cohost reply's record in events/session.jsonl holds exactly its own words.
 *
 * In the chain-voice sessions of 25 Nov (2026-11-25-03-13-11-41a022 and 2026-11-25-03-20-26-d7678f) every
 * reply's record was one sentence behind its sound: it left out its own first sentence and ended with the
 * next reply's ("…Who do you think wins?Doctor's good, Joel, I'll give you that." is reply 57's record,
 * and "Doctor's good" is heard as reply 58 begins). The live log of the same sessions has each line
 * right (its cohost-said entries), so only the record was wrong. The chain voice of that night handed a
 * reply's first sentence over before that reply's start (chain-voice.ts at 7693b81), and the socket filed
 * whatever words came in under the reply last started.
 *
 * These replay that order with the lines of those sessions, as their live logs have them, through the
 * live socket and its recording, and read the record it writes.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-reply-record-'));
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
// Each wait returns as soon as what it waits for is there; the deadline is only when to give up: 60 s,
// because under a loaded machine 10 and 20 s were beaten by the load, not by anything missing.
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
  told(): Record<string, unknown>[] {
    return this.received.filter((data): data is string => typeof data === 'string').map((data) => JSON.parse(data) as Record<string, unknown>);
  }
}

const tone = (ms: number) => {
  const samples = Math.round((ms / 1000) * LIVE_SAMPLE_RATE);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 6) * 8000), i * 2);
  return pcm;
};

/** A reply as its live log has it (cohost-said), sentence by sentence, under the number it was played as. */
type Line = { reply: number; sentences: string[] };

/**
 * Plays `lines` through a live chain connection that is being recorded, the events in the order the
 * chain voice of 24 Nov sent them when `firstBeforeStart` is set (a reply's first sentence, then its
 * start, its sound, its other sentences each with their sound, its end), and returns the cohost-reply
 * records of the session the recording writes, and the live log's cohost-said lines.
 */
async function replay(t: import('node:test').TestContext, lines: Line[], firstBeforeStart: boolean) {
  const capture = await createSession();
  await fsp.writeFile(
    path.join(capture.dir, 'timeline.json'),
    JSON.stringify({ version: 1, sessionId: capture.id, createdAt: capture.createdAt, durationSec: 60, tracks: [] }, null, 2),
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
    createReader: () => ({ voice: 'test', prepare: async (all: string[]) => ({ ready: all.length, of: all.length, failed: null }), get: () => null }),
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
  studio.command({ type: 'recording', sessionId: capture.id, startedAtEpochMs: Date.now() - 200 });
  await until('the lane', () => fs.existsSync(path.join(capture.dir, 'lanes', logName.replace(/\.jsonl$/, ''), 'manifest.json')));

  for (const { reply, sentences } of lines) {
    const [first, ...rest] = sentences;
    if (firstBeforeStart) handlers.onEvent({ type: 'cohost-text', delta: first! });
    handlers.onEvent({ type: 'cohost-start', reply, latencyMs: 300 });
    if (!firstBeforeStart) handlers.onEvent({ type: 'cohost-text', delta: first! });
    handlers.onAudio(tone(first!.length * 8));
    for (const sentence of rest) {
      handlers.onEvent({ type: 'cohost-text', delta: ` ${sentence}` });
      handlers.onAudio(tone(sentence.length * 8));
    }
    handlers.onEvent({ type: 'cohost-done' });
    await until(`reply ${reply} reaching the studio`, () => studio.told().some((event) => event.type === 'cohost-start' && event.reply === reply));
    studio.command({ type: 'played', reply, atEpochMs: Date.now() });
    // (Each reply sounds after the one before it has ended.)
    await sleep(sentences.join(' ').length * 8 + 30);
  }

  studio.command({ type: 'finalize' });
  await until('the saved event', () => studio.told().find((event) => event.type === 'saved'));
  const read = (file: string) =>
    fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as Record<string, unknown>];
        } catch {
          return [];
        }
      });
  const records = read(path.join(capture.dir, 'events', 'session.jsonl')).filter((line) => line.type === 'cohost-reply');
  const said = read(path.join(logs, logName)).filter((line) => line.type === 'cohost-said').map((line) => line.text);
  return { records: new Map(records.map((line) => [line.reply as number, line.text as string])), said };
}

// 2026-11-25-03-13-11-41a022, replies 56 to 58: the live log's cohost-said lines (t=364.4, 373.9, 400.4).
const BUNKER_END: Line[] = [
  { reply: 56, sentences: ['Hunting for fuel.', "Sure, Joel, but you just said you'd hunt my food too."] },
  {
    reply: 57,
    sentences: [
      "Okay, the reader's asking who built it better.",
      'Honest answer, Joel: my food lasts ten years, and your generator dies when the fuel runs out.',
      "So I'm not sweating it.",
      'Who do you think wins?',
    ],
  },
  {
    reply: 58,
    sentences: [
      "Doctor's good, Joel, I'll give you that.",
      'But a doctor with no food is just a guy watching us starve.',
      "My ten years of cans beats your generator, and I'm sticking with it.",
    ],
  },
];

// 2026-11-25-03-20-26-d7678f, replies 6 to 8 (t=29.7, 31.4, 37.4): the middle one is a line of one
// sentence, which the record of that night gave wholly to the reply before ("…Joel.I'll go seven.").
const BUNKER_BIDS: Line[] = [
  { reply: 6, sentences: ['Six six six?', 'Huh?', "That's not even a real number, Joel."] },
  { reply: 7, sentences: ["I'll go seven."] },
  { reply: 8, sentences: ["He's guarding my door.", "Nobody's getting past."] },
];

for (const [name, lines] of [['41a022 replies 56-58', BUNKER_END], ['d7678f replies 6-8', BUNKER_BIDS]] as const) {
  test(`${name}, replayed in the order the chain of 24 Nov handed them over: each reply's record is its own words`, async (t) => {
    const { records, said } = await replay(t, lines, true);
    for (const { reply, sentences } of lines) assert.equal(records.get(reply), sentences.join(' '), `reply ${reply}`);
    // No glued sentences ("wins?Doctor's"), and what was said is as it always was.
    for (const text of records.values()) assert.doesNotMatch(text, /[.?!][A-Z]/);
    assert.deepEqual(said, lines.map(({ sentences }) => sentences.join(' ')));
  });
}

test('in the order the chain hands words over now (start first), the records are the same', async (t) => {
  const { records, said } = await replay(t, BUNKER_END, false);
  for (const { reply, sentences } of BUNKER_END) assert.equal(records.get(reply), sentences.join(' '), `reply ${reply}`);
  assert.deepEqual(said, BUNKER_END.map(({ sentences }) => sentences.join(' ')));
});

// ---- The chain voice itself: no word of a reply is handed over outside that reply (before its start,
// or between the end of one and the start of the next). On 24 Nov it handed each first sentence over
// before the start (chain-voice.ts at 7693b81); since 8b4e5b1 a sentence's words go with its first sound.
test("the chain hands every sentence over inside its own reply, after that reply has started", async () => {
  const { openChainCohost } = await import('../src/live/chain-voice.js');
  type ChainWrite = import('../src/live/chain-voice.js').ChainWrite;
  type LiveEvent = import('@yapped/shared').LiveEvent;
  type Persona = import('@yapped/shared').Persona;
  const realFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = (() => {
    requests += 1;
    return Promise.reject(new Error('a test reached for the network'));
  }) as typeof fetch;
  const persona = {
    id: 'test', name: 'Gremlin', tagline: '', model: 'none', voice: { provider: 'fal-elevenlabs', model: 'none', voice: 'none' },
    drive: 'You want to win.', speakingStyle: [], comedyMoves: [], bannedPhrases: [], limits: [], takes: [], emotions: ['neutral'],
  } as Persona;
  // Two replies of 41a022 (57 and 58), each of several sentences, as the writer wrote them.
  const script = [BUNKER_END[1]!.sentences.join(' '), BUNKER_END[2]!.sentences.join(' ')];
  const write: ChainWrite = async (_turns, _tools, stop, onText) => {
    const text = script.shift() ?? '';
    await sleep(5);
    if (stop.aborted) throw new DOMException('This operation was aborted', 'AbortError');
    if (text) onText(text);
    return { text, calls: [], usd: 0, counted: {} };
  };
  const events: LiveEvent[] = [];
  const cohost = openChainCohost('sonnet', persona, 'Tonight: a game.', { onEvent: (event) => events.push(event), onAudio: () => undefined }, { silentVoice: true, silentRush: 10, instantPlayback: true, write, dice: () => 0.99 });
  try {
    const done = () => events.filter((event) => event.type === 'cohost-done').length;
    cohost.heard!('That is the auction. Who built it better?');
    await until('the first reply', () => done() === 1);
    cohost.heard!('I think I win. I got a generator, a doctor, you can die from anything.');
    await until('the second reply', () => done() === 2);
  } finally {
    cohost.close();
    globalThis.fetch = realFetch;
  }
  let open: number | null = null;
  const byReply = new Map<number, string>();
  for (const event of events) {
    if (event.type === 'cohost-start') open = event.reply;
    else if (event.type === 'cohost-done') open = null;
    else if (event.type === 'cohost-text') {
      assert.notEqual(open, null, `"${event.delta.trim()}" was handed over with no reply started for it`);
      byReply.set(open!, (byReply.get(open!) ?? '') + event.delta);
    }
  }
  assert.equal(byReply.size, 2);
  // Each reply's words open with its own first sentence (the chain may still trim a word, so only the openings are compared).
  const [first, second] = [...byReply.values()];
  assert.match(first!, /^Okay, the reader's asking who built it better\./);
  assert.match(second!, /^Doctor's good/);
  assert.doesNotMatch(first!, /Doctor's good/);
  assert.equal(requests, 0);
});
