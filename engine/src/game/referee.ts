import { getLlm } from '../llm/llm.js';

const MODEL = 'anthropic/claude-haiku-5.5';
const TIMEOUT_MS = 4000;

/**
 * The producer's second look at a line that mentions money but is not plainly
 * a bid ("twenty bucks for that?", "I'd pay thirty"). A small, fast language
 * model reads it with the state of the auction and answers one question: is
 * the creator placing their own bid right now, and for how much?
 *
 * Returns the amount, or null when it is just talk. Any doubt, error or
 * delay counts as "not a bid": a missed bid costs the creator a repeat, a
 * wrong one costs them money.
 */
export async function judgeBid(line: string, situation: string): Promise<number | null> {
  const llm = getLlm();
  if (!llm) return null;
  const ask = llm.complete(MODEL, [
    {
      role: 'system',
      content:
        'You are the referee of a live auction game between a creator and their cohost. You are given the state of the auction and one line the creator just said out loud (transcribed, so numbers may be words). ' +
        'Decide whether, in that line, the creator is placing their OWN bid on the current item right now. ' +
        'It is NOT a bid when they are talking about what something is worth, what money anyone has left, what the cohost bid or paid, a past item, a hypothetical, a question, a refusal, or a joke. ' +
        'Reply with JSON only: {"bid": <whole dollars>} if it is their bid, or {"bid": null} if it is not. When unsure, answer null.',
    },
    { role: 'user', content: `${situation}\nThe creator said: "${line}"` },
  ]);
  try {
    const result = await Promise.race([ask, new Promise<null>((resolve) => setTimeout(() => resolve(null), TIMEOUT_MS))]);
    const json = result?.text.match(/\{[^{}]*\}/)?.[0];
    if (!json) return null;
    const bid = (JSON.parse(json) as { bid?: unknown }).bid;
    return typeof bid === 'number' && Number.isInteger(bid) && bid > 0 ? bid : null;
  } catch {
    return null;
  }
}
