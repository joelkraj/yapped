import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { env } from '../env.js';
import { UserError } from '../http-util.js';
import type { ChatMessage, LlmResult } from './llm.js';

/**
 * Claude, asked directly rather than through a reseller, so the work is billed to the creator's own
 * Anthropic account (and whatever credit it carries). The engine names models the way the routers do
 * ("anthropic/claude-sonnet-5.5"); Anthropic's own ids have no prefix and no dots.
 */

/** True if the model is one of Anthropic's, and so could be asked directly. */
export const isClaude = (model: string) => model.startsWith('anthropic/claude-');

/** The router's name for a model, as Anthropic spells it. */
export const claudeId = (model: string) => model.replace(/^anthropic\//, '').replaceAll('.', '-');

/**
 * Whether there is a way to sign in to Anthropic: a key or token in the .env file, or the sign-in that
 * `ant auth login` leaves on this computer. YAPPED_CLAUDE=0 switches the direct route off, =1 forces it.
 */
export function claudeReady(): boolean {
  const choice = env('YAPPED_CLAUDE');
  if (choice === '0') return false;
  if (choice === '1') return true;
  if (env('ANTHROPIC_API_KEY') || env('ANTHROPIC_AUTH_TOKEN') || env('ANTHROPIC_PROFILE')) return true;
  return fs.existsSync(path.join(os.homedir(), '.config', 'anthropic'));
}

/** Dollars per million tokens, in and out. Haiku costs five times as much on prompts past 100K tokens. */
const PRICES: [prefix: string, input: number, output: number][] = [
  ['claude-fable-5-2', 8, 40],
  ['claude-opus-5-5', 4, 20],
  ['claude-opus-5', 5, 25],
  ['claude-opus-4', 5, 25],
  ['claude-sonnet-5', 2, 10],
  ['claude-sonnet-4', 3, 15],
  ['claude-haiku-5-5', 0.1, 0.5],
  ['claude-haiku-4-5', 1, 5],
];

export interface ClaudeUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

/** What a reply cost, from the tokens it reports, or null for a model whose price is not listed here. */
export function claudeCost(model: string, usage: ClaudeUsage): number | null {
  const price = PRICES.find(([prefix]) => model.startsWith(prefix));
  if (!price) return null;
  let [, input, output] = price;
  const written = usage.cache_creation_input_tokens ?? 0;
  const read = usage.cache_read_input_tokens ?? 0;
  if (price[0] === 'claude-haiku-5-5' && usage.input_tokens + written + read > 100_000) {
    input *= 5;
    output *= 5;
  }
  // Writing to the cache costs a quarter more than plain input, and reading from it about a tenth.
  const inputTokens = usage.input_tokens + written * 1.25 + read * 0.1;
  return (inputTokens * input + usage.output_tokens * output) / 1_000_000;
}

/**
 * A client that talks to Anthropic itself, with this project's own key.
 *
 * Left to find its own way, the SDK goes wherever the computer's environment points it. The creator's
 * has ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN set for another tool's gateway, so every call from
 * the engine went there with this project's key and came back "401 token expired or incorrect": the
 * cohost was silent for a whole game (2026-11-24), and before that every direct call had been quietly
 * handed to the router. With a key in .env, the address and the key are said outright;
 * YAPPED_ANTHROPIC_BASE_URL is for sending it somewhere else on purpose.
 */
export function claudeClient(options: { maxRetries?: number; timeout?: number } = {}): Anthropic {
  const key = env('ANTHROPIC_API_KEY');
  if (!key) return new Anthropic(options); // a sign-in on this computer: the SDK knows where that lives
  return new Anthropic({ ...options, apiKey: key, authToken: null, baseURL: env('YAPPED_ANTHROPIC_BASE_URL') ?? 'https://api.anthropic.com' });
}

let client: Anthropic | undefined;

/** One reply from Claude, streamed. Throws the SDK's own errors, so the caller can tell them apart. `signal` stops it. */
export async function askClaude(model: string, messages: ChatMessage[], onDelta?: (text: string) => void, signal?: AbortSignal): Promise<LlmResult> {
  // No arguments: the SDK finds the key, the token or the saved sign-in by itself.
  client ??= claudeClient({ maxRetries: 1, timeout: 120_000 });
  const began = performance.now();
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const turns = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));

  let firstTokenMs = 0;
  const stream = client.beta.messages.stream({
    model: claudeId(model),
    // Room for the thinking as well as the answer; how long the answer is, the prompt decides.
    max_tokens: 16_000,
    output_config: { effort: 'low' },
    // If the model declines for policy reasons, Anthropic tries its stand-in model in the same call.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    ...(system ? { system } : {}),
    messages: turns,
  }, signal ? { signal } : undefined);
  stream.on('text', (delta) => {
    if (!firstTokenMs) firstTokenMs = performance.now() - began;
    onDelta?.(delta);
  });
  const message = await stream.finalMessage();
  const totalMs = performance.now() - began;

  if (message.stop_reason === 'refusal') {
    throw new UserError(`Claude declined to answer (${message.stop_details?.category ?? 'no reason given'}).`, 502);
  }
  const text = message.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
  if (!text.trim()) throw new UserError(`Claude returned an empty reply from ${model}.`, 502);
  // Priced by the model that answered, which is the stand-in when the first one declined.
  return { text, firstTokenMs: firstTokenMs || totalMs, totalMs, costUsd: claudeCost(message.model, message.usage) };
}
