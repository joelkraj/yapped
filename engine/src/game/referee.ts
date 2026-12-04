import { getLlm } from '../llm/llm.js';
import type { Judgement } from './game.js';
import { judgeWithin, type JudgeVia } from './think.js';

const MODEL = 'anthropic/claude-haiku-5.5';
const TIMEOUT_MS = 4000;

const RULING =
  'You are the referee of a live auction game between a creator and their cohost. You are given the state of the auction and one line the creator just said out loud (transcribed, so numbers may be words). ' +
  'Decide whether, in that line, the creator is placing their OWN bid on the current item right now. ' +
  'It is NOT a bid when they are talking about what something is worth, what money anyone has left, what the cohost bid or paid, a past item, a hypothetical, a question, a refusal, or a joke. ' +
  'Reply with JSON only: {"bid": <whole dollars>} if it is their bid, or {"bid": null} if it is not. When unsure, answer null.';

/**
 * The producer's second look at a line that mentions money but is not plainly
 * a bid ("twenty bucks for that?", "I'd pay thirty"). A small, fast language
 * model reads it with the state of the auction and answers one question: is
 * the creator placing their own bid right now, and for how much?
 *
 * A yes is the amount, and a no is the referee saying it is just talk (its own
 * doubt is a no: a wrong bid costs the creator money). A timeout, an error, no
 * model or a reply that cannot be read is unknown, and that is not a no: a
 * real bid is never thrown away because the referee did not answer (the game
 * decides what to do with it, see askReferee in blind-auction.ts).
 */
export async function judgeBidOutcome(line: string, situation: string, via: Pick<JudgeVia, 'llm'> & { timeoutMs?: number } = {}): Promise<Judgement<number>> {
  const llm = via.llm === undefined ? getLlm() : via.llm;
  if (!llm) return { kind: 'unknown', why: 'no-model', ms: 0 };
  const began = Date.now();
  return judgeWithin<number>(via.timeoutMs ?? TIMEOUT_MS, async (signal) => {
    const result = await llm.complete(
      MODEL,
      [
        { role: 'system', content: RULING },
        { role: 'user', content: `${situation}\nThe creator said: "${line}"` },
      ],
      undefined,
      signal,
    );
    const ms = Date.now() - began;
    const json = result.text.match(/\{[^{}]*\}/)?.[0];
    if (!json) return { kind: 'unknown', why: 'unparsed', ms, model: MODEL };
    let bid: unknown;
    try {
      bid = (JSON.parse(json) as { bid?: unknown }).bid;
    } catch {
      return { kind: 'unknown', why: 'unparsed', ms, model: MODEL };
    }
    if (bid === null || bid === 0) return { kind: 'no', ms, model: MODEL };
    return typeof bid === 'number' && Number.isInteger(bid) && bid > 0 ? { kind: 'yes', value: bid, ms, model: MODEL } : { kind: 'unknown', why: 'unparsed', ms, model: MODEL };
  });
}

/**
 * The same ruling as an amount, or null for anything but a yes: for a caller that cannot wait on an
 * unknown. Any doubt, error or delay counts as "not a bid" there.
 */
export async function judgeBid(line: string, situation: string): Promise<number | null> {
  const ruling = await judgeBidOutcome(line, situation);
  return ruling.kind === 'yes' ? ruling.value : null;
}
