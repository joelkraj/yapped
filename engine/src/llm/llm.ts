import { AsyncLocalStorage } from 'node:async_hooks';
import { env } from '../env.js';
import { UserError } from '../http-util.js';
import { askClaude, claudeReady, isClaude } from './claude.js';
import { checkModels, noteModelSpend } from '../budget/budget.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmResult {
  text: string;
  /** Milliseconds until the first piece of the reply arrived. */
  firstTokenMs: number;
  totalMs: number;
  costUsd: number | null;
}

/**
 * What a piece of work has spent on language models. Run the work inside `spending.run(tally, ...)` and
 * every model call made within it, however deep, adds its cost to the tally.
 */
export interface Tally {
  usd: number;
  calls: number;
  /** Calls whose price the service did not report. */
  unpriced: number;
}
export const spending = new AsyncLocalStorage<Tally>();
function charge(costUsd: number | null, model: string) {
  noteModelSpend(costUsd, model); // the day's and month's model budget; a cost the service did not report is kept as unknown (budget/budget.ts)
  const tally = spending.getStore();
  if (!tally) return;
  tally.calls += 1;
  if (costUsd === null) tally.unpriced += 1;
  else tally.usd += costUsd;
}

export interface LlmProvider {
  /** Shown in the studio so it is clear which service is being billed. */
  name: string;
  /**
   * `signal` stops the request: a judge that has stopped waiting for an answer stops the call as well,
   * so an abandoned one is not still streaming (and billing) behind the next.
   */
  complete(model: string, messages: ChatMessage[], onDelta?: (text: string) => void, signal?: AbortSignal): Promise<LlmResult>;
}

interface StreamChunk {
  choices?: { delta?: { content?: string | null } }[];
  usage?: { cost?: number } | null;
  error?: { message?: string };
}

/**
 * One adapter for every service that speaks the OpenAI chat-completions
 * format. OpenRouter and fal's model router both do, so swapping between
 * them (or adding another) is a base URL and a header.
 */
function openAiCompatible(name: string, baseUrl: string, headers: Record<string, string>): LlmProvider {
  return {
    name,
    async complete(model, messages, onDelta, signal) {
      const began = performance.now();
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          // Room for models that think before answering; reply length is set by the prompt.
          max_tokens: 2000,
          reasoning: { effort: 'low' },
          usage: { include: true },
        }),
        signal: signal ? AbortSignal.any([AbortSignal.timeout(90_000), signal]) : AbortSignal.timeout(90_000),
      });
      if (!res.ok || !res.body) {
        const detail = (await res.text().catch(() => '')).slice(0, 300);
        throw new UserError(`${name} rejected the request for ${model} (${res.status}). ${detail}`, 502);
      }

      let text = '';
      let firstTokenMs = 0;
      let costUsd: number | null = null;
      let buffer = '';
      const decoder = new TextDecoder();
      for await (const bytes of res.body) {
        buffer += decoder.decode(bytes as Uint8Array, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let chunk: StreamChunk;
          try {
            chunk = JSON.parse(data) as StreamChunk;
          } catch {
            continue;
          }
          if (chunk.error?.message) throw new UserError(`${name}: ${chunk.error.message}`, 502);
          const delta = chunk.choices?.[0]?.delta?.content;
          if (delta) {
            if (!firstTokenMs) firstTokenMs = performance.now() - began;
            text += delta;
            onDelta?.(delta);
          }
          if (typeof chunk.usage?.cost === 'number') costUsd = chunk.usage.cost;
        }
      }
      const totalMs = performance.now() - began;
      if (!text.trim()) throw new UserError(`${name} returned an empty reply from ${model}.`, 502);
      charge(costUsd, model);
      return { text, firstTokenMs: firstTokenMs || totalMs, totalMs, costUsd };
    },
  };
}

const MOCK_LINES = [
  '[outraged] Number three? For a man whose power is owning a bow?',
  '[smug] Never missing is a skill. So is parallel parking. Neither one stops a planet from exploding.',
  '[betrayed] Mid? She rewrote reality before breakfast. I am writing this down and I am bringing it up later.',
  '[deadpan] Bold. Wrong, but bold.',
];

/** Canned replies with a fake delay, for checking the studio without spending money. */
function mockProvider(): LlmProvider {
  let next = 0;
  return {
    name: 'Mock (canned lines, no real model)',
    async complete(_model, _messages, onDelta, signal) {
      const text = MOCK_LINES[next++ % MOCK_LINES.length]!;
      const firstTokenMs = 300 + Math.random() * 400;
      await new Promise((r) => setTimeout(r, firstTokenMs));
      signal?.throwIfAborted();
      onDelta?.(text);
      return { text, firstTokenMs, totalMs: firstTokenMs + 200, costUsd: 0 };
    },
  };
}

/**
 * Claude's models asked at Anthropic itself, everything else at the router. If Anthropic fails before
 * a word has arrived (a bad sign-in, no credit, an outage) the router answers instead, so a Short still
 * gets cut; the log says so, because that call is then billed to the router.
 */
function claudeFirst(router: LlmProvider | null): LlmProvider {
  return {
    name: router ? `Claude (Anthropic), ${router.name} for other models` : 'Claude (Anthropic)',
    async complete(model, messages, onDelta, signal) {
      if (!isClaude(model)) {
        if (!router) throw new UserError(`${model} is not a Claude model, and no other language-model key (FAL_KEY or OPENROUTER_API_KEY) is set.`, 400);
        return router.complete(model, messages, onDelta, signal);
      }
      let heard = false;
      try {
        const result = await askClaude(
          model,
          messages,
          (text) => {
            heard = true;
            onDelta?.(text);
          },
          signal,
        );
        charge(result.costUsd, model);
        return result;
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        // (Stopped on purpose is not a failure: nobody is waiting for the router's answer either.)
        if (heard || !router || signal?.aborted) throw err instanceof UserError ? err : new UserError(`Claude could not answer with ${model}. ${why}`, 502);
        console.warn(`[llm] Claude could not answer with ${model} (${why.slice(0, 200)}); asking ${router.name} instead.`);
        return router.complete(model, messages, onDelta, signal);
      }
    },
  };
}

/** The configured language-model service, or null if no key is set. */
export function getLlm(): LlmProvider | null {
  if (env('YAPPED_MOCK_LLM') === '1') return mockProvider();
  const router = getRouter();
  const llm = claudeReady() ? claudeFirst(router) : router;
  // Every call first asks whether the model budget allows it (budget/budget.ts): once it is spent, each
  // caller's own fallback takes over (plain rules, an unknown judgement, an edit that waits with the reason).
  return llm && { name: llm.name, complete: async (...args) => (checkModels(), llm.complete(...args)) };
}

/** A service that resells many companies' models behind one key. */
function getRouter(): LlmProvider | null {
  const openRouter = env('OPENROUTER_API_KEY');
  if (openRouter) {
    return openAiCompatible('OpenRouter', 'https://openrouter.ai/api/v1', {
      authorization: `Bearer ${openRouter}`,
      'x-title': 'Yapped',
    });
  }
  const fal = env('FAL_KEY');
  if (fal) {
    return openAiCompatible('fal', 'https://fal.run/openrouter/router/openai/v1', {
      authorization: `Key ${fal}`,
    });
  }
  return null;
}

/** Models offered in the lab by default. Any provider/model id can be typed in as well. */
export const LAB_MODELS = [
  'anthropic/claude-sonnet-5.5',
  'anthropic/claude-opus-5.5',
  'anthropic/claude-haiku-5.5',
  'openai/gpt-6.1-sol',
  'openai/gpt-6.1-terra',
  'google/gemini-4-carbon',
  'google/gemini-3.8-flash',
  'x-ai/grok-4.7',
];
