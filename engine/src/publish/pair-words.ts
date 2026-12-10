import fsp from 'node:fs/promises';
import path from 'node:path';
import { repoRoot } from '../config.js';
import { checkPairClaims, factsBefore, nameOf, stakeLine, type PairFacts, type PairNames, type PairRow } from '../cohost/pair.js';

/**
 * The words that sell the two of them, kept true.
 *
 * What is being sold is the creator and his cohost, so the posts, the opening card of a Short and the
 * title of a long video say what they are: the persona's own description of itself, never "a smug AI
 * cohost". What they say about the record between them is only ever the record (cohost/pair.ts): the
 * score going into the game the viewer is about to watch, checked, or nothing.
 *
 * Switches: YAPPED_PAIR=off keeps the record out of everything; YAPPED_PAIR_STAKE=off keeps it off the
 * opening card; YAPPED_WORDS_AT_PRODUCE=off drafts a Short's words only when they are asked for.
 */

type Env = Record<string, string | undefined>;
const off = (env: Env, name: string) => env[name]?.trim().toLowerCase() === 'off';

/** Whether the record between them may be used at all. */
export const pairOn = (env: Env = process.env): boolean => !off(env, 'YAPPED_PAIR');
/** Whether a Short's opening card may carry a line from the record. */
export const pairStakeOn = (env: Env = process.env): boolean => pairOn(env) && !off(env, 'YAPPED_PAIR_STAKE');
/** Whether a Short's words are drafted when it is produced, not only when asked for. */
export const wordsAtProduce = (env: Env = process.env): boolean => !off(env, 'YAPPED_WORDS_AT_PRODUCE');

/** What a persona file says about itself, as far as the words need it. */
export interface PersonaWords {
  name?: string;
  tagline?: string;
}

/** Words a description of the show never uses: the cohost is not "an AI cohost", and it is not smug. */
const NOT_SAID = /\bai\s+co-?host\b|\bsmug\b/i;

/**
 * The sentence that says what the show is, from the persona's own tagline: "Joel plays party games
 * against Gremlin, his AI friend, who hates losing, loves competing with him, and gives credit when he
 * gets beaten. They argue." With no tagline (or one that says what the show is not) the cohost is his AI
 * friend. Works for any persona; a creator whose name is not known is "a creator".
 */
export function showLine(persona: PersonaWords, names: PairNames): string {
  const cohost = names.cohost.trim() || persona.name?.trim() || 'the cohost';
  // (The placeholder a show carries when no name was set, "Me", is not a name.)
  const creator = nameOf(names.creator);
  let tagline = (persona.tagline ?? '').replace(/\s+/g, ' ').trim().replace(/[.!\s]+$/, '');
  if (NOT_SAID.test(tagline)) tagline = '';
  // ("Joel's AI friend, who..." is said after Joel's own name: "his AI friend, who...".)
  if (creator && tagline.toLowerCase().startsWith(`${creator.toLowerCase()}'s `)) tagline = `his ${tagline.slice(creator.length + 3)}`;
  // ("A moth-eaten pirate parrot who..." goes after a comma: "a moth-eaten pirate parrot who...".)
  else if (/^(?:A|An|The)\s/.test(tagline)) tagline = tagline.charAt(0).toLowerCase() + tagline.slice(1);
  const who = tagline || (creator ? 'his AI friend' : 'an AI friend');
  return `${creator || 'A creator'} plays party games against ${cohost}, ${who}, and they argue.`;
}

/** The persona file's words, or none when it cannot be read. */
export async function personaWords(persona: string, repo = repoRoot): Promise<PersonaWords> {
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(repo, 'personas', `${persona}.json`), 'utf8')) as { name?: unknown; tagline?: unknown };
    return { ...(typeof raw.name === 'string' ? { name: raw.name } : {}), ...(typeof raw.tagline === 'string' ? { tagline: raw.tagline } : {}) };
  } catch {
    return {};
  }
}

/** The show sentence for a persona by its id. */
export async function showLineFor(persona: string, names: PairNames, repo = repoRoot): Promise<string> {
  return showLine(await personaWords(persona, repo), names);
}

/** The record as the card and the words need it: its rows and what the two are called. */
export interface PairSource {
  rows: readonly PairRow[];
  names: PairNames;
}

/**
 * The record going into one session's game, or null when it may not be used: the switch is off, the
 * session was recorded by a test, or there is no record.
 */
export function factsForSession(record: PairSource | null | undefined, sessionId: string, opts: { test?: boolean; env?: Env } = {}): PairFacts | null {
  if (!record || opts.test || !pairOn(opts.env)) return null;
  return factsBefore([...record.rows], sessionId, { names: record.names });
}

/**
 * The line for a Short's opening card from the record: the score going into its own game ("Gremlin
 * leads 4-2"), as of that session, so it never changes when later games are played. '' when the switches
 * are off, for a test session, with fewer than two games that count, or without the creator's name; the
 * card then keeps the line it had.
 */
export function cardStake(input: { record: PairSource | null | undefined; sessionId: string; test?: boolean; env?: Env }): string {
  if (!pairStakeOn(input.env)) return '';
  const facts = factsForSession(input.record, input.sessionId, { ...(input.test ? { test: true } : {}), ...(input.env ? { env: input.env } : {}) });
  return facts ? stakeLine(facts) : '';
}

/**
 * The stake a reader wrote for the card, when nothing in it is false about the two of them; else the
 * line from the record; else ''. Without a record to check against, a stake that claims a score, a
 * lead or a streak is false too: nothing about them is said that the record does not hold.
 */
export function stakeFrom(replyStake: string | undefined | null, pairLine: string, facts: PairFacts | null | undefined): string {
  const said = (replyStake ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);
  const against: PairFacts = facts ?? { rows: [], score: { creator: 0, cohost: 0, draws: 0, disputed: 0, games: 0, streak: null, last: null }, receipts: [], stake: null, canon: [] };
  if (said && !checkPairClaims(said, against).length) return said;
  return pairLine.trim();
}

/** What a Short's words are about: a game, or something reacted to on a stream. */
export type CaptionContext = { kind: 'game' } | { kind: 'item'; title: string; source: string; itemKind: string };

/**
 * Whether a cut sits inside a stream item: its first second falls between an item going on and going
 * off in the session's events ({ type: 'item', id, kind, title, source, state: 'on' | 'off' }, kept by
 * the live session). A session with no such lines is a game.
 */
export function captionContext(sessionEvents: readonly Record<string, unknown>[], edit: { cuts?: readonly { startSec: number; endSec: number }[] }): CaptionContext {
  const first = edit.cuts?.length ? Math.min(...edit.cuts.map((cut) => cut.startSec)) : null;
  if (first === null || !Number.isFinite(first)) return { kind: 'game' };
  const open = new Map<string, { at: number; title: string; source: string; itemKind: string }>();
  const spans: { from: number; to: number; title: string; source: string; itemKind: string }[] = [];
  const text = (value: unknown, most: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, most) : '');
  for (const event of sessionEvents) {
    if (!event || event.type !== 'item' || typeof event.t !== 'number' || typeof event.id !== 'string') continue;
    if (event.state === 'on') {
      // (An item put on again without going off first starts again from here.)
      open.set(event.id, { at: event.t, title: text(event.title, 120), source: text(event.source, 60), itemKind: text(event.kind, 20) || 'item' });
    } else if (event.state === 'off') {
      const on = open.get(event.id);
      if (!on) continue;
      open.delete(event.id);
      spans.push({ from: on.at, to: event.t, title: on.title, source: on.source, itemKind: on.itemKind });
    }
  }
  // An item never put off runs to the end of the recording.
  for (const on of open.values()) spans.push({ from: on.at, to: Infinity, title: on.title, source: on.source, itemKind: on.itemKind });
  const inside = spans.filter((span) => first >= span.from && first < span.to && span.title).sort((a, b) => b.from - a.from)[0];
  return inside ? { kind: 'item', title: inside.title, source: inside.source, itemKind: inside.itemKind } : { kind: 'game' };
}
