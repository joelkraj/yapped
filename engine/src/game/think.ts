import { geminiKey } from '../live/gemini-live.js';
import { getLlm, type LlmProvider } from '../llm/llm.js';
import { checkModels, noteGeminiCall } from '../budget/budget.js';
import type { Judgement } from './game.js';

/** Asked directly, this answers in under a second. The same job through a model router took two to six. */
const FAST_MODEL = 'gemini-3.1-flash-lite';
const SLOW_MODEL = 'anthropic/claude-haiku-5.5';

/**
 * What a judge asks through, when not the real services: a test hands in a fetch and a model service
 * that never leave the machine. Left out, the real ones are used.
 */
export interface JudgeVia {
  /** Asks the quick model's service (Gemini). */
  doFetch?: typeof fetch;
  /** The key for it: null for none. */
  geminiKey?: string | null;
  /** The model router or Anthropic: null for none. */
  llm?: LlmProvider | null;
}

/**
 * One question to a model, given `timeoutMs` to answer. Past that the question is stopped, not just
 * no longer waited for (a judge left running is still billed, and on a slow service it queues behind the
 * next one), and the answer is unknown: never the same as a no. (2026-11-27: 5 of 76 thoughts were 4 s
 * timeouts, all read as "no", one of them a real request for the next item.)
 */
export async function judgeWithin<T>(timeoutMs: number, ask: (signal: AbortSignal) => Promise<Judgement<T>>): Promise<Judgement<T>> {
  const began = Date.now();
  const stop = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Judgement<T>>((resolve) => {
    timer = setTimeout(() => {
      stop.abort(new Error(`no answer within ${timeoutMs} ms`));
      resolve({ kind: 'unknown', why: 'timeout', ms: Date.now() - began });
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      ask(stop.signal).catch((): Judgement<T> => ({ kind: 'unknown', why: stop.signal.aborted ? 'timeout' : 'error', ms: Date.now() - began })),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A quick private thought for the producer: one question to a small, fast language model, kept apart
 * from the cohost's own model. A yes carries the reply; a timeout, a failure or no model at all is
 * unknown, with which of them it was. Whatever asks must be able to carry on without an answer.
 *
 * Speed is the point: the answer is wanted while the creator is still thinking about what to say.
 */
export async function thinkOutcome(system: string, user: string, timeoutMs = 4000, via: JudgeVia = {}): Promise<Judgement<string>> {
  const began = Date.now();
  return judgeWithin(timeoutMs, async (signal) => {
    const fast = await quick(system, user, signal, via);
    if (fast.reply) return { kind: 'yes', value: fast.reply, ms: Date.now() - began, model: FAST_MODEL };
    // (The quick model failed or is not there: the slower one is asked, in what is left of the time.)
    const llm = via.llm === undefined ? getLlm() : via.llm;
    if (!llm) return { kind: 'unknown', why: fast.why, ms: Date.now() - began };
    const result = await llm.complete(
      SLOW_MODEL,
      [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      undefined,
      signal,
    );
    return result.text ? { kind: 'yes', value: result.text, ms: Date.now() - began, model: SLOW_MODEL } : { kind: 'unknown', why: 'unparsed', ms: Date.now() - began, model: SLOW_MODEL };
  });
}

/**
 * The same thought as a plain reply, or null if there is none, it failed, or it took too long: for
 * whatever only needs an answer when there is one.
 */
export async function think(system: string, user: string, timeoutMs = 4000): Promise<string | null> {
  const thought = await thinkOutcome(system, user, timeoutMs);
  return thought.kind === 'yes' ? thought.value : null;
}

/** For the few things worth a better answer than a fast one, asked once a game and not while anyone waits on it. */
const CAREFUL_MODEL = 'anthropic/claude-sonnet-5.5';

/**
 * A considered private thought: the same question to a better model, with longer to answer. Null if
 * there is none or it is late, and then the quick one is asked instead.
 */
export async function thinkWell(system: string, user: string, timeoutMs = 9000): Promise<string | null> {
  const llm = getLlm();
  const careful = llm
    ? await judgeWithin<string>(timeoutMs, async (signal) => {
        const result = await llm.complete(
          CAREFUL_MODEL,
          [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          undefined,
          signal,
        );
        return result.text ? { kind: 'yes', value: result.text, ms: 0 } : { kind: 'unknown', why: 'unparsed', ms: 0 };
      })
    : null;
  return careful?.kind === 'yes' ? careful.value : think(system, user);
}

/** The quick model's reply, or why there is none: no key, or a failed request. */
async function quick(system: string, user: string, signal: AbortSignal, via: JudgeVia): Promise<{ reply: string | null; why: 'no-model' | 'error' }> {
  const key = via.geminiKey === undefined ? geminiKey() : via.geminiKey;
  if (!key) return { reply: null, why: 'no-model' };
  try {
    if (!via.doFetch) checkModels(); // the real service only: a spent budget is an unknown answer (budget/budget.ts)
    const res = await (via.doFetch ?? fetch)(`https://generativelanguage.googleapis.com/v1beta/models/${FAST_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { maxOutputTokens: 300, thinkingConfig: { thinkingBudget: 0 } },
      }),
      signal,
    });
    if (!res.ok) return { reply: null, why: 'error' };
    const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    if (!via.doFetch) noteGeminiCall(json, 'quick judge');
    return { reply: json.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('') || null, why: 'error' };
  } catch (err) {
    // (Stopped because the time ran out: the answer is already unknown, and says why.)
    if (signal.aborted) throw err;
    return { reply: null, why: 'error' };
  }
}
