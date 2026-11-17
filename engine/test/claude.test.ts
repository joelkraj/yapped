import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeCost, claudeId, isClaude } from '../src/llm/claude.js';

test('only Anthropic models are asked at Anthropic', () => {
  assert.equal(isClaude('anthropic/claude-sonnet-5.5'), true);
  assert.equal(isClaude('openai/gpt-6.1-sol'), false);
  assert.equal(isClaude('google/gemini-3.8-flash'), false);
});

test("a router's model name becomes Anthropic's own", () => {
  assert.equal(claudeId('anthropic/claude-sonnet-5.5'), 'claude-sonnet-5-5');
  assert.equal(claudeId('anthropic/claude-haiku-5.5'), 'claude-haiku-5-5');
  assert.equal(claudeId('anthropic/claude-opus-5.5'), 'claude-opus-5-5');
});

test('a reply is priced from its tokens', () => {
  // 10,000 in at $2 a million and 1,000 out at $10 a million.
  assert.equal(claudeCost('claude-sonnet-5-5', { input_tokens: 10_000, output_tokens: 1_000 }), 0.03);
  assert.equal(claudeCost('claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 0 }), 4);
  assert.equal(claudeCost('claude-haiku-5-5', { input_tokens: 1_000_000 / 10, output_tokens: 0 }), 0.01);
});

test('Haiku costs five times as much on a very long prompt', () => {
  assert.equal(claudeCost('claude-haiku-5-5', { input_tokens: 200_000, output_tokens: 0 }), 0.1);
});

test('cached input is cheaper to read and dearer to write', () => {
  const cost = claudeCost('claude-sonnet-5-5', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000 });
  assert.ok(Math.abs(cost! - (0.2 + 2.5)) < 1e-9);
});

test('a model with no listed price is left unpriced', () => {
  assert.equal(claudeCost('claude-something-new', { input_tokens: 5, output_tokens: 5 }), null);
});
