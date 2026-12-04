import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LlmProvider, LlmResult } from '../src/llm/llm.js';
import { judgeBidOutcome } from '../src/game/referee.js';
import { judgeWithin, thinkOutcome } from '../src/game/think.js';
import { MOVES_ON_JUDGE, movesOnAsk } from '../src/game/player.js';

/**
 * The producer's judges (the quick model, the referee) tell no answer apart from a no, and stop the
 * request they gave up on. Nothing here leaves the machine: the model service and the quick model's fetch
 * are stand-ins, handed in.
 */

const result = (text: string): LlmResult => ({ text, firstTokenMs: 1, totalMs: 1, costUsd: 0 });

/** A model service that answers after `ms`, or never; it records the signal each call was given, and whether it was stopped. */
function service(reply: string | Error | null, ms = 0) {
  const calls: { model: string; signal?: AbortSignal; stopped: boolean }[] = [];
  const llm: LlmProvider = {
    name: 'stand-in',
    complete: (model, _messages, _onDelta, signal) => {
      const call = { model, signal, stopped: false };
      calls.push(call);
      return new Promise<LlmResult>((resolve, reject) => {
        signal?.addEventListener('abort', () => {
          call.stopped = true;
          reject(signal.reason);
        });
        if (reply === null) return;
        setTimeout(() => (reply instanceof Error ? reject(reply) : resolve(result(reply))), ms);
      });
    },
  };
  return { llm, calls };
}

const SITUATION = 'Item up for auction: Your childhood teddy bear. High bid: $6, held by the cohost (Gremlin). The creator has $12 left; the cohost has $16 left.';

test('a referee that does not answer in time is stopped, and its answer is unknown, not a no', async () => {
  const { llm, calls } = service(null);
  const ruling = await judgeBidOutcome('I would pay seven for that', SITUATION, { llm, timeoutMs: 40 });
  assert.equal(ruling.kind, 'unknown');
  assert.equal(ruling.kind === 'unknown' && ruling.why, 'timeout');
  assert.ok(ruling.ms >= 30, `took ${ruling.ms} ms`);
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.signal, 'the request was given a signal');
  assert.equal(calls[0]!.stopped, true, 'and it was stopped');
});

test("a referee's yes is the amount, its null a no, and a reply it cannot read, a failure or no model at all are unknown", async () => {
  const ask = (reply: string | Error) => judgeBidOutcome('I would pay seven for that', SITUATION, { llm: service(reply).llm, timeoutMs: 1000 });
  const yes = await ask('{"bid": 7}');
  assert.deepEqual(yes.kind === 'yes' && yes.value, 7);
  assert.equal((await ask('{"bid": null}')).kind, 'no');
  assert.equal((await ask('{"bid": 0}')).kind, 'no', 'nothing bid');
  for (const garbled of ['Seven dollars, I think.', '{"bid": "seven"}', '{"bid": 7.5}', '{bid: 7}']) {
    const ruling = await ask(garbled);
    assert.equal(ruling.kind === 'unknown' && ruling.why, 'unparsed', garbled);
  }
  const failed = await ask(new Error('503 from the service'));
  assert.equal(failed.kind === 'unknown' && failed.why, 'error');
  const none = await judgeBidOutcome('I would pay seven for that', SITUATION, { llm: null });
  assert.equal(none.kind === 'unknown' && none.why, 'no-model');
});

test('a quick thought that times out is stopped at the quick model, and is unknown: "Got the rock who else" (2026-11-27T21-11-16)', async () => {
  // As logged: 4004 ms, and no reply. The quick model's fetch is held until it is stopped.
  const seen: { url: string; signal?: AbortSignal | null; stopped: boolean }[] = [];
  const doFetch = ((url: string, init?: RequestInit) => {
    const call = { url, signal: init?.signal, stopped: false };
    seen.push(call);
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        call.stopped = true;
        reject(init.signal!.reason);
      });
    });
  }) as typeof fetch;
  const slow = service(null);
  const thought = await thinkOutcome(MOVES_ON_JUDGE, movesOnAsk('Got the rock who else'), 40, { doFetch, geminiKey: 'test-key', llm: slow.llm });
  assert.equal(thought.kind === 'unknown' && thought.why, 'timeout');
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.stopped, true, 'the request was stopped, not left running');
  assert.equal(slow.calls.length, 0, 'and nothing else was asked after the time was up');
});

test('a quick thought falls back to the slower model when the quick one fails, inside the same time, and says which answered', async () => {
  const failing = (async () => new Response('busy', { status: 503 })) as typeof fetch;
  const slow = service('YES', 5);
  const thought = await thinkOutcome(MOVES_ON_JUDGE, movesOnAsk('Got the rock who else'), 1000, { doFetch: failing, geminiKey: 'test-key', llm: slow.llm });
  assert.equal(thought.kind, 'yes');
  assert.equal(thought.kind === 'yes' && thought.value, 'YES');
  assert.equal(thought.model, slow.calls[0]!.model);
  assert.ok(slow.calls[0]!.signal, 'the slower model is given the same signal');

  const answering = (async () =>
    new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'NO' }] } }] }), { status: 200 })) as typeof fetch;
  const quick = await thinkOutcome(MOVES_ON_JUDGE, movesOnAsk('Your lineup stinks.'), 1000, { doFetch: answering, geminiKey: 'test-key', llm: null });
  assert.equal(quick.kind === 'yes' && quick.value, 'NO', "the model's NO is an answer, the caller reads it");
  assert.match(quick.model ?? '', /gemini/);

  // No key and no model: unknown, and why.
  const none = await thinkOutcome(MOVES_ON_JUDGE, movesOnAsk('Got the rock who else'), 1000, { geminiKey: null, llm: null });
  assert.equal(none.kind === 'unknown' && none.why, 'no-model');
  // The quick model failing with nothing behind it is an error, not a no.
  const broken = await thinkOutcome(MOVES_ON_JUDGE, movesOnAsk('Got the rock who else'), 1000, { doFetch: failing, geminiKey: 'test-key', llm: null });
  assert.equal(broken.kind === 'unknown' && broken.why, 'error');
});

test('a judge that answers in time keeps its answer, and its timer does not outlive it', async () => {
  const began = Date.now();
  const answer = await judgeWithin<number>(5000, async () => ({ kind: 'yes', value: 7, ms: 1 }));
  assert.deepEqual(answer, { kind: 'yes', value: 7, ms: 1 });
  // (Were the 5 s timer left running, this test file would take 5 s to end; node:test reports it.)
  assert.ok(Date.now() - began < 1000);
  const thrown = await judgeWithin<number>(5000, async () => {
    throw new Error('socket hang up');
  });
  assert.equal(thrown.kind === 'unknown' && thrown.why, 'error');
});
