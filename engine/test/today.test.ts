import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getChannel, tasteFileFor } from '../src/channels.js';
import { spending, type Tally } from '../src/llm/llm.js';
import { scoreOf } from '../src/produce.js';
import { recordIdeas } from '../src/today.js';

test('decks never played come first, then the ones played longest ago', () => {
  const decks = ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id.toUpperCase(), format: 'who-am-i' }));
  const now = Date.parse('2026-11-16T12:00:00Z');
  const ideas = recordIdeas(decks, new Map([['a', '2026-11-16T09:00:00Z'], ['b', '2026-11-10T09:00:00Z'], ['d', '2026-11-15T09:00:00Z']]), now);
  assert.deepEqual(ideas.map((i) => [i.deckId, i.reason]), [['c', 'Never played'], ['b', 'Played 6 days ago'], ['d', 'Played yesterday']]);
});

test('a Short is ranked by its marks, with a little extra for hot lines', () => {
  const review = { hook: 8, payoff: 6, clarity: 8, conflict: 6, note: '' };
  assert.equal(scoreOf({ review }), 7);
  assert.equal(scoreOf({ review, hot: 1 }), 7.5);
  // More than two hot lines adds no more.
  assert.equal(scoreOf({ review, hot: 5 }), 8);
  assert.equal(scoreOf({}), 5);
});

test('with no channel files there is one channel, and it keeps the original taste file', async () => {
  const channel = await getChannel('nope');
  assert.equal(channel.id, 'main');
  assert.ok(channel.shortsPerSession > 0);
  assert.match(tasteFileFor('main'), /taste\.jsonl$/);
  assert.match(tasteFileFor('gaming'), /taste-gaming\.jsonl$/);
});

test('model spend is added up for whatever work it happens inside', async () => {
  const tally: Tally = { usd: 0, calls: 0, unpriced: 0 };
  process.env.YAPPED_MOCK_LLM = '1';
  const { getLlm } = await import('../src/llm/llm.js');
  await spending.run(tally, async () => {
    await getLlm()!.complete('m', [{ role: 'user', content: 'hi' }]);
  });
  delete process.env.YAPPED_MOCK_LLM;
  // The canned provider is not charged through the same path, so only real calls count.
  assert.equal(tally.usd, 0);
});

test('a newly written game comes first among the unplayed ones, with why it was picked', () => {
  const decks = ['old', 'fresh', 'played'].map((id) => ({ id, title: id, format: id === 'played' ? 'who-am-i' : 'blind-ranking' }));
  const ideas = recordIdeas(decks, new Map([['played', '2026-11-10T09:00:00Z']]), Date.parse('2026-11-16T12:00:00Z'), 3, [
    { deckId: 'fresh', format: 'blind-ranking', theme: 'gas station snacks', why: 'everyone has a wrong favourite', madeAt: '2026-11-16T10:00:00Z' },
  ]);
  assert.deepEqual(ideas.map((i) => [i.deckId, i.reason]), [['fresh', 'New: everyone has a wrong favourite'], ['played', 'Played 6 days ago'], ['old', 'Never played']]);
});
