import { budgetBlock } from '../budget/budget.js';
import { spending, type Tally } from '../llm/llm.js';
import { chatFlags, type ChatFlag } from '../show/chat-desk.js';
import { type PlanItem, type PlanSegment, type StreamPlan } from './plan.js';

/**
 * The model's part of the stream plan: sharpening the words the rules wrote.
 *
 * `sharpen` hands one language model the plan's items as the rules gathered them (titles, sources, the
 * feed's own summaries, a post's own words) and asks for three things per item, nothing else: Joel's
 * angle, Gremlin's own position, and up to four untimed beats. It is never asked for facts or links, and
 * it is told Gremlin's character: a friend with a hedged position of its own, never an interviewer, who
 * has not seen the thing. The reply is read field by field against the item ids; whatever cannot be read,
 * is over length, reads like an instruction, a link, abuse or personal details (the chat desk's chatFlags),
 * or has Gremlin interview Joel or claim it watched the thing, keeps the rules' text. An item Joel touched
 * is never sent and never rewritten, and timed beats (from a real read of the video) are never replaced.
 *
 * One call for the whole plan, through getLlm (which checks the models budget and notes the spend itself);
 * a spent budget makes no call at all. Off unless YAPPED_STREAM_MODEL=on or Joel presses a priced button.
 */

/** What writes: one system prompt and one user prompt in, the reply's text out. Tests hand a fake. */
export interface Writer {
  write(system: string, user: string): Promise<string>;
}

export const STREAM_MODEL_SWITCH = 'YAPPED_STREAM_MODEL';

/** Whether sharpening may run without a press that confirmed its price: only with YAPPED_STREAM_MODEL=on. */
export function streamModelOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(on|1|true)$/i.test(env[STREAM_MODEL_SWITCH]?.trim() ?? '');
}

/** The model that sharpens: YAPPED_STREAM_WRITER_MODEL, else the producer's (YAPPED_BRIEF_MODEL), else Sonnet. */
export const sharpenModel = () => process.env.YAPPED_STREAM_WRITER_MODEL?.trim() || process.env.YAPPED_BRIEF_MODEL?.trim() || 'anthropic/claude-sonnet-5.5';

/**
 * The configured language model as a Writer, or null when no key is set. Loaded only when asked for, so a
 * test that hands its own writer never loads a provider. A reply that does not come in 90 seconds is none.
 */
export async function modelWriter(timeoutMs = 90_000): Promise<(Writer & { name: string }) | null> {
  const { getLlm } = await import('../llm/llm.js');
  const llm = getLlm();
  if (!llm) return null;
  const model = sharpenModel();
  return {
    name: `${llm.name}, ${model}`,
    write: async (system, user) => {
      const signal = AbortSignal.timeout(timeoutMs);
      const result = await llm.complete(
        model,
        [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        undefined,
        signal,
      );
      return result.text;
    },
  };
}

// ---------- What a model may not say ----------

/**
 * The chat desk's flags that keep a model's words out of the plan. 'move' and 'publish' are left out: they
 * are for chat, and plain words such as "pick a side on it" or "post it" are fine in a brief.
 */
const HOLDS: ReadonlySet<ChatFlag> = new Set(['instruction', 'leak', 'command', 'link', 'abuse', 'personal']);

/** Gremlin interviewing Joel, or claiming to have seen the thing. Checked a sentence at a time; a sentence that says "never" or "not" is a rule being repeated, and passes. */
const INTERVIEW = [
  /\bask\s+(?:him|joel|the creator|your (?:friend|co-?host))\b/i,
  /\bask\b[^.!?]{0,40}\b(?:what (?:he|you|they) (?:saw|see|watched|read|thought|think)|to (?:describe|explain|summari[sz]e|walk (?:you|me) through)|what happen(?:s|ed))\b/i,
  /\b(?:describe|summari[sz]e|recap)\s+(?:it|this|that|the (?:video|clip|post|story))\b/i,
  /\bwhat did (?:he|you|joel) (?:see|think|make of)\b/i,
  /\b(?:you|i)(?:'ve| have)?\s+(?:already\s+)?(?:watched|seen|read)\s+(?:it|this|that|the (?:video|clip|post|story|whole))\b/i,
  /\bwhen (?:you|i) (?:watched|saw|read)\b/i,
];
const NEGATED = /\b(?:never|not|don'?t|doesn'?t|no)\b|n't\b/i;

/** Whether a line has Gremlin interview Joel about the thing, or claim it watched or read it. */
export function interviews(text: string): boolean {
  return text
    .split(/(?<=[.!?])\s+/)
    .some((sentence) => !NEGATED.test(sentence) && INTERVIEW.some((pattern) => pattern.test(sentence)));
}

/** Why some words may not go into the plan, or null when they may. */
export function heldWords(text: string, opts: { interview?: boolean } = {}): string | null {
  const flags = chatFlags(text).filter((flag) => HOLDS.has(flag));
  if (flags.length) return `it reads like ${flags.join(', ')}`;
  if (opts.interview && interviews(text)) return 'it has Gremlin interview Joel or claim it saw the thing';
  return null;
}

// ---------- Sharpening ----------

/** How long each field may be, as the show store takes it. */
const MAX = { angle: 300, cohost: 700, beat: 160, beats: 4 } as const;

const SYSTEM = (creator: string) => `You sharpen the notes for a livestream that ${creator} hosts with Gremlin, an AI friend who co-hosts beside him.

For each item you are given, write three things:
- "angle": ${creator}'s angle, addressed to him: what happened in one plain line, and what people are split on. At most ${MAX.angle} characters.
- "cohost": Gremlin's own position, addressed to Gremlin as "you". Gremlin is a friend with a position of its own, taken with a hedge ("I could be wrong, but..."), who names one thing it doubts and calls what ${creator} is about to get wrong. Gremlin has NOT seen, watched or read the thing: it knows only what is written here, and must never say it watched or read it. Gremlin is never an interviewer: it never asks ${creator} what he saw, to describe it, or what he thinks of it. At most ${MAX.cohost} characters.
- "beats": one to ${MAX.beats} short moments to stop and argue, each at most ${MAX.beat} characters, with no times.

Use only what the item says. Add no facts, no numbers, no names and no links that are not in it. Nothing about deaths, crimes or private people. Write plainly, as friends talk.

Reply with JSON only, no code fence:
{"items":[{"id":"<the item's id>","angle":"...","cohost":"...","beats":["...","..."]}]}`;

/** An item as the model is shown it: only what the rules gathered. */
function shownItem(item: PlanItem) {
  return {
    id: item.id,
    kind: item.kind,
    title: item.title,
    source: item.source,
    ...(item.summary ? { summary: item.summary } : {}),
    ...(item.text ? { text: item.text } : {}),
    ...(item.author ? { author: item.author } : {}),
    ...(item.via ? { via: item.via } : {}),
  };
}

const carriesItems = (segment: PlanSegment) => segment.kind !== 'challenge' && segment.kind !== 'break';

/** The items the model may sharpen: in a part that carries items, not touched by Joel, not marked stale. */
export function sharpenable(plan: StreamPlan): PlanItem[] {
  return plan.segments.filter(carriesItems).flatMap((segment) => segment.plan.items.filter((item) => !item.touched && !item.stale));
}

const flat = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

/** The reply's items by id, or null when it is not the JSON asked for. */
function readReply(reply: string): Map<string, Record<string, unknown>> | null {
  let raw: { items?: unknown };
  try {
    raw = JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] ?? '') as typeof raw;
  } catch {
    return null;
  }
  if (!raw || !Array.isArray(raw.items)) return null;
  const out = new Map<string, Record<string, unknown>>();
  for (const entry of raw.items as unknown[]) {
    if (entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string' && !out.has((entry as { id: string }).id)) out.set((entry as { id: string }).id, entry as Record<string, unknown>);
  }
  return out;
}

/** One text field from the reply, or why it is not used. */
function field(value: unknown, max: number, interview: boolean): { words: string } | { why: string } {
  const words = flat(value);
  if (!words) return { why: 'missing' };
  if (words.length > max) return { why: `over ${max} characters` };
  const held = heldWords(words, { interview });
  return held ? { why: held } : { words };
}

export interface SharpenResult {
  /** The plan, sharpened where the reply could be used; exactly as it was otherwise. */
  plan: StreamPlan;
  /** How many fields were rewritten. */
  changed: number;
  /** Whether the model was asked (a call was made). */
  called: boolean;
  /** What the call cost as the ledger knows it: dollars known, and calls of unknown cost. */
  spent: { usd: number; unknownCalls: number };
  /** One line: what happened, or why nothing did. */
  said: string;
  /** Set when nothing was sharpened because something failed. */
  problem?: string;
  /** Fields that kept the rules' words, and why ("<item id> cohost: over 700 characters"). */
  kept: string[];
}

export interface SharpenOptions {
  /** Why the models budget allows no call now, or null (budget.ts by default). */
  budget?: () => string | null;
  /** Who Gremlin's friend is. Joel by default. */
  creator?: string;
}

/**
 * Sharpen a plan's angles, Gremlin's positions and untimed beats. Returns a copy; the plan handed in is
 * never changed. Every failure (a spent budget, no writer, a refused or unreadable reply) leaves the plan
 * exactly as it was and says why in one line.
 */
export async function sharpen(plan: StreamPlan, writer: Writer | null, opts: SharpenOptions = {}): Promise<SharpenResult> {
  const next = JSON.parse(JSON.stringify(plan)) as StreamPlan;
  const none = { usd: 0, unknownCalls: 0 };
  const unchanged = (problem: string, called = false, spent = none): SharpenResult => ({ plan: JSON.parse(JSON.stringify(plan)) as StreamPlan, changed: 0, called, spent, said: problem, problem, kept: [] });
  const blocked = (opts.budget ?? (() => budgetBlock('models')))();
  if (blocked) return unchanged(`Not sharpened: ${blocked}`);
  if (!writer) return unchanged('Not sharpened: no language model is set up on this computer (a Claude key, OPENROUTER_API_KEY or FAL_KEY).');
  const items = sharpenable(next);
  if (!items.length) return unchanged('Nothing to sharpen: every item is yours or stale, or the plan has none.');

  const creator = opts.creator || 'Joel';
  const user = `The items, as gathered:\n${JSON.stringify({ items: items.map(shownItem) }, null, 1)}`;
  const tally: Tally = { usd: 0, calls: 0, unpriced: 0 };
  let reply: string;
  try {
    reply = await spending.run(tally, () => writer.write(SYSTEM(creator), user));
  } catch (err) {
    // (A call that failed is billed only if the service says so: what the ledger was told is what is shown.)
    return unchanged(`Not sharpened: the model did not answer (${err instanceof Error ? err.message.slice(0, 160) : 'no reply'}). The plan is as the rules made it.`, tally.calls > 0, spentOf(tally, 0));
  }
  const spent = spentOf(tally);
  const byId = readReply(typeof reply === 'string' ? reply : '');
  if (!byId) return unchanged('Not sharpened: the model\'s reply could not be read. The plan is as the rules made it.', true, spent);

  let changed = 0;
  const kept: string[] = [];
  for (const item of items) {
    const answer = byId.get(item.id);
    if (!answer) {
      kept.push(`${item.id}: not in the reply`);
      continue;
    }
    const angle = field(answer.angle, MAX.angle, false);
    if ('words' in angle) {
      if (angle.words !== item.angle) changed++;
      item.angle = angle.words;
    } else kept.push(`${item.id} angle: ${angle.why}`);
    const cohost = field(answer.cohost, MAX.cohost, true);
    if ('words' in cohost) {
      if (cohost.words !== item.cohost) changed++;
      item.cohost = cohost.words;
    } else kept.push(`${item.id} cohost: ${cohost.why}`);
    // Timed beats come from a real read of the video: the model, which has not seen it, never replaces them.
    if ((item.beats ?? []).some((beat) => typeof beat.atSec === 'number')) continue;
    if (answer.beats === undefined) continue;
    const beats = (Array.isArray(answer.beats) ? answer.beats : [])
      .map((one) => (one && typeof one === 'object' ? (one as { note?: unknown }).note : one))
      .slice(0, MAX.beats)
      .map((one) => field(one, MAX.beat, true));
    const good = beats.filter((one): one is { words: string } => 'words' in one);
    const bad = beats.find((one): one is { why: string } => 'why' in one);
    if (!good.length || bad) {
      kept.push(`${item.id} beats: ${bad?.why ?? 'none readable'}`);
      continue;
    }
    item.beats = good.map((one) => ({ note: one.words }));
    changed++;
  }
  if (!changed) return { ...unchanged(`Not sharpened: nothing in the model's reply could be used (${kept.slice(0, 3).join('; ') || 'no item matched'}). The plan is as the rules made it.`, true, spent), kept };
  next.madeBy = 'rules+model';
  next.rev += 1;
  const sentItems = items.length;
  return { plan: next, changed, called: true, spent, said: `Sharpened ${changed} ${changed === 1 ? 'note' : 'notes'} across ${sentItems} ${sentItems === 1 ? 'item' : 'items'}${kept.length ? `; ${kept.length} kept the rules' words` : ''}.`, kept };
}

/**
 * What one sharpening call cost as far as is known. A call the ledger was not told about (a writer that is
 * not getLlm's) is a call of unknown cost, never $0.
 */
function spentOf(tally: Tally, least = 1): { usd: number; unknownCalls: number } {
  const calls = Math.max(least, tally.calls);
  const priced = tally.calls - tally.unpriced;
  return { usd: tally.usd, unknownCalls: calls - priced };
}

/** A spend in words: "$0.04", "1 call of unknown cost", "$0.04 + 1 call of unknown cost", or "nothing (no call was made)". Never "$0" for a call of unknown cost. */
export function spentWords(spent: { usd: number; unknownCalls: number }): string {
  const calls = spent.unknownCalls > 0 ? `${spent.unknownCalls} call${spent.unknownCalls === 1 ? '' : 's'} of unknown cost` : '';
  const usd = `$${spent.usd < 0.01 ? spent.usd.toFixed(4) : spent.usd.toFixed(2)}`;
  if (spent.usd > 0) return calls ? `${usd} + ${calls}` : usd;
  return calls || 'nothing (no call was made)';
}
