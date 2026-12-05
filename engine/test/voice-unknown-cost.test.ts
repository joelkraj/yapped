import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Persona } from '@yapped/shared';

/**
 * A live voice call whose cost is not known (the chain's writer on a model with no price here, or a reply
 * that came back without its counts) is kept as a call of UNKNOWN cost, never as $0: in what the chain
 * reports, in the session's usage, in the week's live figure and in the voice budget. Nothing here reaches
 * a service.
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-voice-unknown-'));
process.env.YAPPED_PROJECTS = root;
for (const key of Object.keys(process.env)) if (key.startsWith('YAPPED_BUDGET_') || key.startsWith('YAPPED_PRICE_')) delete process.env[key];
globalThis.fetch = (() => Promise.reject(new Error('a test reached for the network'))) as typeof fetch;

const { openChainCohost, openaiCost } = await import('../src/live/chain-voice.js');
const { LiveUsage, recentUsage } = await import('../src/live/usage.js');
const budget = await import('../src/budget/budget.js');

const persona = {
  id: 'test', name: 'Gremlin', tagline: '', model: 'none', voice: { provider: 'fal-elevenlabs', model: 'none', voice: 'none' },
  drive: 'You want to win.', speakingStyle: [], comedyMoves: [], bannedPhrases: [], limits: [], takes: [], emotions: ['neutral'],
} as Persona;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => boolean, ms = 4000) => {
  const from = Date.now();
  while (!what() && Date.now() - from < ms) await pause(5);
  assert.ok(what(), 'waited for something that did not happen');
};

/** One reply from a chain whose writer reports the given cost; what the chain counted. */
async function oneReply(usd: number | null) {
  const used: Record<string, unknown>[] = [];
  let done = 0;
  const cohost = openChainCohost(
    'sonnet',
    persona,
    'Tonight: a game.',
    { onEvent: (event) => { if (event.type === 'cohost-done') done += 1; }, onAudio: () => undefined, onUsage: (usage) => used.push(usage) },
    { silentVoice: true, silentRush: 10, instantPlayback: true, dice: () => 0.99, write: async (_turns, _tools, _stop, onText) => {
      onText('Take that one.');
      return { text: 'Take that one.', calls: [], usd, counted: { model: 'claude-unlisted-9' } };
    } },
  );
  cohost.heard!('I never wanted the generator anyway, not really.');
  await until(() => done === 1);
  cohost.close();
  return used.filter((usage) => (usage.chain as { model?: string } | undefined)?.model === 'claude-unlisted-9');
}

test("the chain reports a writing of unknown cost as unknown, not as $0 or as tokens that would cost $0", async () => {
  const unknown = await oneReply(null);
  assert.equal(unknown.length, 1);
  assert.equal((unknown[0]!.chain as { unknown?: boolean }).unknown, true);
  assert.equal((unknown[0]!.chain as { usd?: unknown }).usd, null);
  // A priced writing is reported as before.
  const priced = await oneReply(0.002);
  assert.equal((priced[0]!.chain as { usd?: number }).usd, 0.002);
  assert.equal((priced[0]!.chain as { unknown?: boolean }).unknown, undefined);
  assert.ok((priced[0]!.input_tokens as number) > 0);
});

test("a session's usage, the week's live figure and the voice budget keep calls of unknown cost apart", () => {
  const used = new LiveUsage();
  used.model = 'chain-sonnet';
  used.counted({ input_tokens: 1000, output_tokens: 0, chain: { usd: 0.002 } });
  used.counted({ input_tokens: 0, output_tokens: 0, chain: { usd: null, unknown: true } });
  used.counted({ input_tokens: 0, output_tokens: 0, chain: { usd: null, unknown: true } });
  const total = used.total(60_000);
  assert.equal(total.unknownCalls, 2);
  assert.ok(total.cost.usd > 0, 'what is known is still counted');
  // A session with every call priced says nothing of unknown calls.
  const clean = new LiveUsage();
  clean.counted({ input_tokens: 1000, output_tokens: 0, chain: { usd: 0.002 } });
  assert.equal(clean.total(60_000).unknownCalls, undefined);

  const week = recentUsage([total, { ...total, unknownCalls: undefined }], 7, Date.parse(total.at) + 1000);
  assert.equal(week.unknownCalls, 2);
  assert.equal(week.sessions, 2);

  // The voice budget reads the closed session's line: its unknown calls are counted as unknown.
  const dir = fs.mkdtempSync(path.join(root, 'budget-'));
  budget.setBudgetRoot(dir);
  try {
    fs.mkdirSync(path.join(dir, '_live-logs'), { recursive: true });
    fs.writeFileSync(path.join(dir, '_live-logs', 'usage.jsonl'), `${JSON.stringify({ ...total, at: new Date().toISOString() })}\n`);
    const spent = budget.spentOf('voice');
    assert.equal(spent.unknown.day, 2);
    assert.match(budget.amountKnown('usd', spent.day, spent.unknown.day), /^\$\d+\.\d\d \+ 2 calls of unknown cost$/);
  } finally {
    budget.setBudgetRoot(null);
  }
});

test('a writing stopped part way (their voice came in before a word of it) is a call of unknown cost, not left out', async () => {
  const used: Record<string, unknown>[] = [];
  let done = 0;
  let asked = 0;
  const cohost = openChainCohost(
    'sonnet',
    persona,
    'Tonight: a game.',
    { onEvent: (event) => { if (event.type === 'cohost-done') done += 1; }, onAudio: () => undefined, onUsage: (usage) => used.push(usage) },
    { silentVoice: true, silentRush: 10, instantPlayback: true, dice: () => 0.99, write: async (_turns, _tools, stop, onText) => {
      asked += 1;
      if (asked === 1) {
        // The first writing hangs until it is stopped, as a service's stream does when it is cut.
        await new Promise((_, reject) => stop.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
      }
      onText('Take that one.');
      return { text: 'Take that one.', calls: [], usd: 0.002, counted: { model: 'claude-unlisted-9' } };
    } },
  );
  cohost.heard!('I never wanted the generator anyway, not really.');
  await until(() => asked === 1);
  cohost.heard!('Actually, wait, the generator is fine.');
  await until(() => done === 1);
  cohost.close();
  const chain = used.map((usage) => usage.chain as { usd?: unknown; unknown?: boolean; stopped?: boolean } | undefined).filter((c) => c && 'usd' in c);
  assert.equal(chain.filter((c) => c!.unknown === true && c!.stopped === true).length, 1, JSON.stringify(used));
  assert.equal(chain.filter((c) => c!.usd === 0.002).length, 1, JSON.stringify(used));
  const counted = new LiveUsage();
  for (const usage of used) counted.counted(usage);
  assert.equal(counted.total(60_000).unknownCalls, 1);
});

test('an OpenAI reply with only one of its counts is of unknown cost, never priced with the other as 0', () => {
  const price = { inUsd: 2, outUsd: 8 };
  assert.equal(openaiCost({ completion_tokens: 500 }, price), null);
  assert.equal(openaiCost({ prompt_tokens: 500 }, price), null);
  assert.equal(openaiCost({}, price), null);
  assert.ok(Math.abs(openaiCost({ prompt_tokens: 1000, completion_tokens: 100 }, price)! - (1000 * 2 + 100 * 8) / 1e6) < 1e-12);
  // A count of zero is a count: a reply that wrote nothing still cost what it read.
  assert.ok(Math.abs(openaiCost({ prompt_tokens: 1000, completion_tokens: 0 }, price)! - 0.002) < 1e-12);
});
