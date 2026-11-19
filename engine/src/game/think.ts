import { geminiKey } from '../live/gemini-live.js';
import { getLlm } from '../llm/llm.js';

/** Asked directly, this answers in under a second. The same job through a model router took two to six. */
const FAST_MODEL = 'gemini-3.1-flash-lite';
const SLOW_MODEL = 'anthropic/claude-haiku-5.5';

/**
 * A quick private thought for the producer: one question to a small, fast language model, kept apart
 * from the cohost's own model. Returns the reply, or null if there is no model, it fails, or it takes
 * too long. Whatever asks must be able to carry on without an answer.
 *
 * Speed is the point: the answer is wanted while the creator is still thinking about what to say.
 */
export async function think(system: string, user: string, timeoutMs = 4000): Promise<string | null> {
  const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs));
  try {
    return await Promise.race([quick(system, user).then((reply) => reply ?? slow(system, user)), late]);
  } catch {
    return null;
  }
}

/** For the few things worth a better answer than a fast one, asked once a game and not while anyone waits on it. */
const CAREFUL_MODEL = 'anthropic/claude-sonnet-5.5';

/**
 * A considered private thought: the same question to a better model, with longer to answer. Null if
 * there is none or it is late, and then the quick one is asked instead.
 */
export async function thinkWell(system: string, user: string, timeoutMs = 9000): Promise<string | null> {
  const llm = getLlm();
  const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs));
  const asked = llm
    ? llm
        .complete(CAREFUL_MODEL, [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ])
        .then((result) => result.text || null)
        .catch(() => null)
    : Promise.resolve(null);
  return (await Promise.race([asked, late])) ?? think(system, user);
}

async function quick(system: string, user: string): Promise<string | null> {
  const key = geminiKey();
  if (!key) return null;
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${FAST_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { maxOutputTokens: 300, thinkingConfig: { thinkingBudget: 0 } },
      }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    return json.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('') || null;
  } catch {
    return null;
  }
}

async function slow(system: string, user: string): Promise<string | null> {
  const llm = getLlm();
  if (!llm) return null;
  const result = await llm.complete(SLOW_MODEL, [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]);
  return result.text || null;
}
