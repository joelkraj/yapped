import fsp from 'node:fs/promises';
import path from 'node:path';
import { projectsDir } from '../config.js';
import { think } from '../game/think.js';
import { UserError } from '../http-util.js';
import { getLlm } from '../llm/llm.js';

/**
 * The cohost's long memory, kept by the producer.
 *
 * A live voice session cannot carry a long conversation: every turn is billed for all of it again, so
 * old turns are dropped. Memory is kept outside the session instead, as rows in a table on this
 * machine, and the producer puts the right row in front of the cohost at the right moment, as one of
 * the private notes it already gets during a game. To the viewer the cohost remembers; the voice
 * session itself stays short.
 *
 * The voice service only says what the creator said once they have finished, at the same moment the
 * cohost starts to answer, so a memory matched to their words reaches the cohost one reply late. Two
 * things are done ahead of the conversation to cover that: the session opens with the few memories
 * most likely to matter, and when the game puts something new on the table (a card, an item), what
 * the cohost remembers about it is whispered then, before anyone has spoken about it.
 *
 * In all:
 * - a session opens with what the cohost should have in mind: its own standing positions, a running
 *   joke, and anything about the game being played;
 * - when the game shows a new card or item, a memory about it is whispered at once;
 * - what the creator just said is matched against the table too, and a memory that fits is whispered
 *   for the replies after (rarely, and never the same one twice in a session);
 * - in a long session, the story so far is boiled down to a few lines every few minutes and whispered
 *   too, so the cohost keeps the thread after the early turns are gone;
 * - when a session ends, what is worth remembering from it is written into the table.
 *
 * How the table is kept:
 * - a row is tagged with the game and deck it came from, and with the person it is about when that is
 *   not the creator (someone in the chat, someone who sent money);
 * - the same thing learned again replaces the row it had, so the table holds what is true now;
 * - rows age by kind: what happened in a game fades in weeks unless it keeps coming up, a joke retires
 *   once it has been told a few times, and what is known about a person stays;
 * - everything said in the session is kept with its time, so "what did I say earlier?" in hour four is
 *   answered from hour one;
 * - a person who turns up again is greeted with what is remembered about them, and something left
 *   open about them ("has exams this week") is asked after in a quiet moment.
 */

export type MemoryKind = 'about-creator' | 'about-person' | 'happened' | 'running-bit' | 'cohost-said';
export const MEMORY_KINDS: MemoryKind[] = ['about-creator', 'about-person', 'happened', 'running-bit', 'cohost-said'];

export interface Memory {
  id: string;
  kind: MemoryKind;
  /** One plain sentence, written to the cohost: "Joel swore Thanos cannot fly." */
  text: string;
  /** When it happened, ISO date. */
  at: string;
  sessionId?: string;
  /** Times it has been whispered, and when last. */
  uses: number;
  lastUsedAt?: string;
  /** The kind of game it came from ("blind-auction"), and the deck, when it came from a game. */
  game?: string;
  deck?: string;
  /** Who it is about, when that is not the creator: a name from the chat, exactly as it is written there. */
  who?: string;
  /** Something left hanging that is worth asking after ("has exams this week"). Asked once, then closed. */
  open?: boolean;
}

const DAY_MS = 86_400_000;
/** How many days a row of each kind is kept after it was last written or used. What is known about people stays. */
const KEEP_DAYS: Record<MemoryKind, number> = { 'about-creator': Infinity, 'about-person': 365, happened: 45, 'running-bit': 60, 'cohost-said': 90 };
/** A joke that has been brought up this often has been told. */
const BIT_RETIRES_AFTER = 6;

/**
 * The table as it should be kept: rows nobody has needed for too long are gone, and when it is still
 * over its ceiling the least needed go first (never used and oldest), facts about people last.
 */
export function tidy(rows: Memory[], now = Date.now(), most = 400): Memory[] {
  const days = (iso?: string) => (iso ? (now - new Date(iso).getTime()) / DAY_MS : Infinity);
  const idle = (row: Memory) => Math.min(days(row.at), days(row.lastUsedAt));
  const kept = rows
    .filter((row) => idle(row) <= (KEEP_DAYS[row.kind] ?? 45) && !(row.kind === 'running-bit' && row.uses >= BIT_RETIRES_AFTER))
    // Something left open a month ago is no longer worth asking after.
    .map((row) => (row.open && days(row.at) > 30 ? { ...row, open: false } : row));
  if (kept.length <= most) return kept;
  const worth = (row: Memory) => (row.kind === 'about-creator' ? 1000 : row.kind === 'about-person' ? 500 : 0) + row.uses * 20 - idle(row);
  const out = new Set([...kept].sort((a, b) => worth(a) - worth(b)).slice(0, kept.length - most).map((row) => row.id));
  return kept.filter((row) => !out.has(row.id));
}

const file = (persona: string) => path.join(projectsDir, '_memory', `${persona}.table.jsonl`);

export async function loadMemories(persona: string): Promise<Memory[]> {
  try {
    return (await fsp.readFile(file(persona), 'utf8'))
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Memory);
  } catch {
    return [];
  }
}

async function saveMemories(persona: string, rows: Memory[]) {
  await fsp.mkdir(path.dirname(file(persona)), { recursive: true });
  await fsp.writeFile(file(persona), rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''));
}

/** Take a memory out of the table for good. Returns false if it was not there. */
export async function forgetMemory(persona: string, id: string): Promise<boolean> {
  const rows = await loadMemories(persona);
  const kept = rows.filter((row) => row.id !== id);
  if (kept.length === rows.length) return false;
  await saveMemories(persona, kept);
  return true;
}

/** Put a memory in by hand: something the creator wants the cohost to know. */
export async function addMemory(persona: string, kind: MemoryKind, text: string, who = ''): Promise<Memory> {
  const clean = text.trim().replace(/\s+/g, ' ').slice(0, 240);
  if (clean.length < 8) throw new UserError('Say a little more: one plain sentence.');
  if (!(MEMORY_KINDS as string[]).includes(kind)) throw new UserError('Unknown kind of memory.');
  const name = who.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (kind === 'about-person' && !name) throw new UserError('Say who it is about: their name as it shows in the chat.');
  const at = new Date().toISOString();
  const row: Memory = { id: newId(at), kind, text: /[.!?]$/.test(clean) ? clean : `${clean}.`, at, uses: 0, ...(kind === 'about-person' ? { who: name } : {}) };
  await saveMemories(persona, tidy([...(await loadMemories(persona)), row]));
  return row;
}

const newId = (at: string) => `${at.slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}`;
const sameName = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

const STOP = new Set(
  'the a an and or but so of to in on at for with from by is are was were be been am do does did have has had i you he she it we they me my your his her its our their this that these those what which who how why when where not no yes can could would should will just like really very about into than then them there here out up down over got get go going know think say said one two all any some more most much many too also only even still back off well right okay yeah gonna wanna let lets told tell tells said says saying remember remembers asked ask asks every time times happens happen happened thing things something anything'.split(
    ' ',
  ),
);

/** Words every game is full of. Alone, one of them says nothing about what is being talked about. */
const GAME_WORDS = new Set('round rounds game games card cards question questions guess guessed guessing turn turns win wins won lose loses lost play played playing next point points score first last pick picked bid bids'.split(' '));

/** The words of a sentence that can identify what it is about. */
export function keywords(text: string): string[] {
  return [...new Set(text.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).map((w) => w.replace(/^'+|'+$|'s$/g, '')).filter((w) => w.length >= 3 && !STOP.has(w)))];
}

/**
 * The memory that best fits what was just said, or null when nothing really does.
 *
 * Matching is by shared words, weighted by how rare each word is across the table: "Thanos" in two
 * memories out of forty counts for a lot, "game" in thirty counts for almost nothing. It has to be
 * instant (it runs while people are talking), so no model is asked. A memory needs a rare word in
 * common, or several ordinary ones, to count at all.
 */
/** Whether this word is a name in the memory: written with a capital in the middle of a sentence ("Thanos", "LimeFire"). */
const isNameIn = (text: string, word: string) => {
  const parts = text.split(/\s+/);
  return parts.some((raw, i) => i > 0 && /^[A-Z]/.test(raw) && !/[.!?]$/.test(parts[i - 1]!) && raw.toLowerCase().replace(/[^a-z0-9']/g, '') === word);
};

/**
 * The memory that what was just said calls up, if any. With `strict`, one word in common is only
 * enough when it is a name: two unrelated memories were once whispered into a game because the
 * creator said "better".
 */
export function recall(said: string, rows: Memory[], skip: Set<string> = new Set(), now = Date.now(), rest = true, strict = false): Memory | null {
  const asked = keywords(said);
  if (!asked.length || !rows.length) return null;
  const words = rows.map((row) => keywords(row.text));
  const seenIn = new Map<string, number>();
  for (const list of words) for (const word of list) seenIn.set(word, (seenIn.get(word) ?? 0) + 1);
  const weight = (word: string) => Math.log((rows.length + 1) / (seenIn.get(word) ?? rows.length + 1));
  let best: { row: Memory; score: number } | null = null;
  rows.forEach((row, i) => {
    if (skip.has(row.id)) return;
    const shared = asked.filter((word) => words[i]!.includes(word));
    if (!shared.length) return;
    // "Next round" is not a reason to remember anything: one word in common has to be about something.
    if (shared.length === 1 && GAME_WORDS.has(shared[0]!)) return;
    if (strict && shared.length === 1 && !isNameIn(row.text, shared[0]!)) return;
    let score = shared.reduce((sum, word) => sum + weight(word), 0);
    // Something brought up in the last few days waits its turn, so one memory is not the whole act.
    const sinceUsed = row.lastUsedAt ? (now - new Date(row.lastUsedAt).getTime()) / 86_400_000 : Infinity;
    // (Not when the creator has asked for it outright: then it is wanted, however lately it came up.)
    if (rest && sinceUsed < 3) score *= 0.4;
    if (!best || score > best.score) best = { row, score };
  });
  // One rare word (a name), or a few common ones together.
  const bar = Math.max(1.2, Math.log(rows.length + 1) * 0.55);
  return best && (best as { score: number }).score >= bar ? (best as { row: Memory }).row : null;
}

const when = (iso: string, now = Date.now()) => {
  const days = Math.floor((now - new Date(iso).getTime()) / 86_400_000);
  return days <= 0 ? 'earlier today' : days === 1 ? 'yesterday' : days < 7 ? `${days} days ago` : days < 45 ? `${Math.round(days / 7)} weeks ago` : `${Math.round(days / 30)} months ago`;
};

/** How a memory is put to the cohost: as something it remembers, to use or not. */
export const whisper = (memory: Memory, now = Date.now(), forStrangers = false) =>
  `Something you remember from ${when(memory.at, now)}: ${memory.text} ${
    forStrangers ? `${STRANGERS} ` : ''
  }${
    // (It told a creator who had shape-shifting at two, on screen, that they "gave it a four before",
    // and argued about a fire in a bunker that was last game's.)
    forStrangers && (memory.kind === 'happened' || memory.kind === 'cohost-said') ? `${OTHER_GAME} ` : ''
  }${
    // This reaches the cohost just after it has answered, so a position it held may already have been contradicted.
    memory.kind === 'cohost-said' ? 'That is still your position, but they have heard that case: if it comes up, make it with a different reason and in different words. If you just said otherwise, take it back in character the next time you speak. ' : ''
  }Bring it up only if it fits what was just said, once, in your own words. Do not say you were reminded.`;

const WRITE = `You keep the long-term memory of an AI cohost who plays games against a creator on camera, and argues with them. Below is one session. Pick out what the cohost should still know weeks from now. Good memories:
- about-creator: a lasting fact about the creator: what they like, hate, are bad at, keep doing, said about themselves.
- happened: how something ended, with the detail that makes it usable later ("lost 3-0 at Guess Your Marvel Character and called it luck").
- running-bit: a joke or phrase between the two of them that could come back.
- cohost-said: a position the cohost took and must stay consistent with ("insisted Thanos can fly because of the Gauntlet"). State the position and its reason in plain neutral words. Never keep the cohost's own phrasing: a line stored word for word is a line it says again, word for word, next game.
- about-person: a lasting fact about someone else who was there, a name in the chat (lines marked CHAT or DONATION): what they said about themselves, what they sent, what they are in the middle of ("leetgamer5 has university exams this week and is nervous about maths"). Give "who": their name exactly as written. Set "open": true when it is something to ask after next time (an exam, a trip, a job interview, a game they are stuck on). Only what they said themselves; nothing guessed, nothing private they did not offer, no more than two per person.
Rules: at most 6, fewer if little happened. Each is ONE plain sentence, written to the cohost as "you" and naming the creator. It must make sense with no other context, weeks later. Never invent: only what is in the session. Skip the mechanics of the game (who asked what) unless that is the story. Skip anything about the recording itself: glitches, screenshots, the app, the microphone, a test, "the coder", words that were misheard or said in another language.
Reply with JSON only: {"memories":[{"kind":"about-creator","text":"..."},{"kind":"about-person","who":"leetgamer5","open":true,"text":"..."}]}`;

/** Write what is worth keeping from a finished session into the table. Returns the rows added. */
export type Found = { kind?: string; text?: string; who?: string; open?: boolean };

/**
 * Put what a session taught into the table. Something already known is not added again: the row it
 * had is brought up to date and keeps its place and its count, so the table says what is true now
 * (two sessions in one evening left two rows about the same argument, a day apart in wording).
 * Returns the rows that are new or changed.
 */
export function mergeMemories(rows: Memory[], found: Found[], at: string, tags: { sessionId?: string; game?: string; deck?: string } = {}): Memory[] {
  const changed: Memory[] = [];
  for (const entry of found) {
    const text = String(entry.text ?? '').trim().replace(/\s+/g, ' ').slice(0, 240);
    const kind = entry.kind as MemoryKind;
    const who = String(entry.who ?? '').trim().slice(0, 40);
    if (!text || !MEMORY_KINDS.includes(kind) || (kind === 'about-person' && !who)) continue;
    const mine = keywords(text);
    const overlap = (row: Memory) => mine.filter((word) => keywords(row.text).includes(word)).length;
    // About a person, half the words is the same fact told again; otherwise most of them.
    const old = rows.find((row) =>
      kind === 'about-person' ? row.kind === kind && sameName(row.who, who) && overlap(row) >= Math.max(2, mine.length * 0.5) : row.kind !== 'about-person' && overlap(row) >= Math.max(3, mine.length * 0.7),
    );
    const fromGame = kind === 'happened' || kind === 'cohost-said' ? { ...(tags.game ? { game: tags.game } : {}), ...(tags.deck ? { deck: tags.deck } : {}) } : {};
    if (old) {
      // Said the same way again, there is nothing to bring up to date.
      if (old.text === text) continue;
      Object.assign(old, { text, at, ...(tags.sessionId ? { sessionId: tags.sessionId } : {}), ...fromGame, ...(kind === 'about-person' && entry.open === true ? { open: true } : {}) });
      if (!changed.includes(old)) changed.push(old);
      continue;
    }
    const row: Memory = { id: newId(at), kind, text, at, ...(tags.sessionId ? { sessionId: tags.sessionId } : {}), uses: 0, ...fromGame, ...(kind === 'about-person' ? { who, ...(entry.open === true ? { open: true } : {}) } : {}) };
    rows.push(row);
    changed.push(row);
  }
  return changed;
}

/** How many lines of a session go to the writer at once, and how many such pieces of a long one are read. */
const WRITE_LINES = 350;
const WRITE_PIECES = 12;

/** What the writer finds worth keeping in a session's lines. Empty when there is no model to ask, or too little was said. */
async function findMemories(lines: string[]): Promise<Found[]> {
  if (lines.length < 12) return [];
  const llm = getLlm();
  if (!llm) return [];
  // A four-hour stream is thousands of lines: it is read a piece at a time, the latest pieces if there
  // are too many, so what happened in the first hour is remembered too.
  const pieces: string[][] = [];
  for (let from = 0; from < lines.length; from += WRITE_LINES) pieces.push(lines.slice(from, from + WRITE_LINES));
  const found: Found[] = [];
  for (const piece of pieces.slice(-WRITE_PIECES)) {
    if (piece.length < 12 && pieces.length > 1) continue;
    try {
      const reply = await llm.complete(process.env.YAPPED_MEMORY_MODEL ?? 'anthropic/claude-sonnet-5.5', [
        { role: 'system', content: WRITE },
        { role: 'user', content: piece.join('\n') },
      ]);
      found.push(...(((JSON.parse(reply.text.match(/\{[\s\S]*\}/)?.[0] ?? '') as { memories?: Found[] }).memories ?? []).slice(0, 6)));
    } catch {
      // That piece is lost; the others are still worth having.
    }
  }
  return found;
}

/** Write what is worth keeping from a finished session into the table. Returns the rows added or brought up to date. */
export async function rememberSession(persona: string, lines: string[], sessionId?: string, at = new Date().toISOString(), tags: { game?: string; deck?: string } = {}): Promise<Memory[]> {
  const found = await findMemories(lines);
  if (!found.length) return [];
  const rows = await loadMemories(persona);
  const changed = mergeMemories(rows, found, at, { ...(sessionId ? { sessionId } : {}), ...tags });
  // Kept to a size that can be searched instantly, and to what is still worth knowing.
  if (changed.length) await saveMemories(persona, tidy(rows, new Date(at).getTime()));
  return changed;
}

/** One word of a recording's transcript: what was said, by whom, and when (seconds into the session). */
export interface SaidWord {
  text: string;
  startSec: number;
  endSec: number;
  speaker: string;
}

/**
 * A recording's word-by-word transcript as the lines the memory writer reads: each speaker's words
 * run together until they stop for a moment, in the order the lines began. `skip` are stretches (the
 * reader naming an item, on the cohost's own track) that are nobody's talk.
 */
export function linesFromWords(words: SaidWord[], names: { creator: string; cohost: string }, skip: { startSec: number; endSec: number }[] = []): string[] {
  const out: { at: number; line: string }[] = [];
  for (const speaker of ['creator', 'cohost'] as const) {
    let run: SaidWord[] = [];
    const close = () => {
      if (run.length) out.push({ at: run[0]!.startSec, line: `${names[speaker].toUpperCase()}: ${run.map((word) => word.text).join(' ')}` });
      run = [];
    };
    for (const word of words.filter((one) => one.speaker === speaker).sort((a, b) => a.startSec - b.startSec)) {
      if (skip.some((span) => word.startSec >= span.startSec - 0.1 && word.startSec < span.endSec)) continue;
      if (run.length && word.startSec - run.at(-1)!.endSec > 1.2) close();
      run.push(word);
    }
    close();
  }
  return out.sort((a, b) => a.at - b.at).map((one) => one.line);
}

/**
 * Write a session's memories again, from its recording. The first writing is done the moment the
 * session ends, from what was heard live: quick, and wrong in ways the recording is not. A sentence
 * the live ears got wrong ("you know I love to do that" for "you're not allowed to do that") became
 * "Joel claims he loves copying you", and seven rows from two evenings had to be taken out by hand.
 * The recording's own transcript is made later, word by word from each voice track, and when it
 * exists the session's memories are written from it instead.
 *
 * The rows the session left that have never been brought up are taken out and written afresh. Rows
 * that have been brought up stay (they are part of what the two of them have said to each other by
 * now), and so does what is known about people in the chat, who are not on the recording.
 */
export async function rememberRecording(
  persona: string,
  words: SaidWord[],
  names: { creator: string; cohost: string },
  sessionId: string,
  tags: { game?: string; deck?: string } = {},
  skip: { startSec: number; endSec: number }[] = [],
): Promise<{ removed: Memory[]; written: Memory[] } | null> {
  const found = await findMemories(linesFromWords(words, names, skip));
  // Nothing found is not a reason to forget what there is: the writer may be out of reach.
  if (!found.length) return null;
  const rows = await loadMemories(persona);
  const stale = (row: Memory) => row.sessionId === sessionId && row.uses === 0 && row.kind !== 'about-person';
  const removed = rows.filter(stale);
  const kept = rows.filter((row) => !stale(row));
  // Dated when the session was, not when its recording was read.
  const at = removed.map((row) => row.at).sort()[0] ?? rows.filter((row) => row.sessionId === sessionId).map((row) => row.at).sort()[0] ?? new Date().toISOString();
  const written = mergeMemories(kept, found.filter((entry) => entry.kind !== 'about-person'), at, { sessionId, ...tags });
  await saveMemories(persona, tidy(kept, Date.now()));
  return { removed, written };
}

/** The creator asking the cohost what it remembers. */
/** In a game "I said three" and "you said five" are about the last ten seconds, not the past: only a plain look back counts. */
const ASKING_IN_GAME = /\b(remember|last time|last game|the other day|yesterday|earlier today)\b/i;
const ASKING = /\b(remember|last time|you (said|told|promised|claimed|swore)|i (told|said)|did i say|we (played|talked|said)|the other day|yesterday)\b/i;
/** Looking back at this session, not at another day: answered from what was said in it. */
const ASKING_EARLIER = /\b(earlier|a (?:minute|second|moment|while|bit) ago|(?:an|one|two|three|a couple of|a few) hours? ago|at the (?:start|beginning)|before the break)\b/i;
/** How far back a line has to be before it counts as "earlier": the last couple of minutes are still in the conversation. */
const EARLIER_MS = 120_000;

/** Ceilings on what the producer whispers in one session. */
// Long enough that the cohost is not forever bringing up the past, short enough to follow a conversation.
const GAP_MS = 30_000;
const MOST = 8;
/**
 * A game is cut into Shorts, and a Short is watched by someone who has never seen the channel. So in a
 * game the cohost is whispered little, only what raises the stakes (how a game ended, a position it
 * took), and is told to say it so a stranger follows.
 */
const MOST_IN_GAME = 2;
const IN_GAME_KINDS: MemoryKind[] = ['happened', 'cohost-said'];
const STRANGERS = 'This will be watched by people who have never seen you two before: if you bring it up, say in the same line what happened, so they follow it.';
const OTHER_GAME = 'That was another game: nothing that was bought, ranked, scored or said in it is part of this one, so never say it as if it were.';
/**
 * Something the creator committed themselves to: a thing they would never do, always do, bet on or
 * swore to. These are what a friend throws back an hour later ("you said you'd never pay more than
 * five, and here we are"), and the cohost only ever did it when asked what it remembered.
 */
const CLAIM =
  /\b(i (?:would |will |am |'m |'d |'ll )?never\b|i(?:'m| am) not (?:going to|gonna|paying|spending|buying|putting|ranking)|i (?:won't|will not|refuse to|would not|wouldn't)\b|no way (?:i|am i|i'm)|i (?:always|only ever)\b|i (?:hate|can't stand|don't need|do not need|don't want|do not want|don't care about)\b|nobody (?:needs|wants)\b|i (?:bet|promise|swear|guarantee)\b|mark my words|i(?:'m| am) saving)/i;
/** How long ago a thing has to have been said before throwing it back is a callback and not an echo. */
const CLAIM_AGES_MS = 60_000;
/** How many are thrown back in a session, and how far apart. */
const CALLBACKS = 2;
const CALLBACKS_IN_TALK = 6;
const CALLBACK_GAP_MS = 90_000;
/** A person is greeted once a session, and two greetings are kept this far apart. */
const GREET_GAP_MS = 45_000;
/** Someone who has said nothing for this long is taken to have left. */
const HERE_FOR_MS = 30 * 60_000;
/** How often, at most, the cohost pipes up to ask after something. */
const PIPE_UP_EVERY_MS = 8 * 60_000;
const SUMMARY_AFTER_MS = 8 * 60_000;
const SUMMARY_EVERY_MS = 5 * 60_000;

/**
 * The producer's memory desk for one live session: hears what is said, decides when to whisper.
 * `note` is how a private line reaches the cohost.
 */
export class MemoryDesk {
  private rows: Memory[] = [];
  private used = new Set<string>();
  private lines: string[] = [];
  private lastAt = 0;
  private lastId = '';
  private summarisedAt = 0;
  private summarisedTo = 0;
  private summary = '';
  private busy = false;
  /** Everything said, with when: the stream's own log, for "what did I say earlier?". */
  private said: { at: number; line: string }[] = [];
  /** Who has spoken in the chat this session, when last, and whether they have been greeted. */
  private here = new Map<string, { name: string; lastAt: number; greeted: boolean }>();
  private greetedAt = 0;
  private pipedAt = 0;
  /** What the creator has committed themselves to in this session, to be thrown back (see CLAIM). */
  private claims: { at: number; line: string; thrown: boolean }[] = [];
  private thrownAt = 0;
  private thrown = 0;

  constructor(
    private persona: string,
    private names: { creator: string; cohost: string },
    /** `urgent` when the creator has asked for it outright: it is for the very next line, not for later. */
    private note: (text: string, urgent?: boolean) => void,
    private log: (entry: Record<string, unknown>) => void,
    private startedAt = Date.now(),
    /** A game is being played, to be cut into Shorts: see MOST_IN_GAME. */
    private inGame = false,
    /** How the cohost is asked to say something now (a greeting, a question to someone in the chat). Without it, such things go as notes. */
    private say: (text: string) => void = (text) => note(text, true),
  ) {
    void loadMemories(persona).then((rows) => (this.rows = rows));
  }

  /**
   * What the cohost should have in mind as the session starts: up to two memories about the game being
   * played, the positions it has taken lately, and the last running joke. Returns the note, or '' for none.
   */
  async opening(about = '', now = Date.now()): Promise<string> {
    this.rows = await loadMemories(this.persona);
    const picked: Memory[] = [];
    const take = (row: Memory | null | undefined) => {
      if (row && !picked.includes(row) && picked.length < 7) picked.push(row);
    };
    for (let i = 0; i < 2 && about; i++) take(recall(about, this.rows, new Set(picked.map((row) => row.id)), now));
    // Every position it has taken lately: a memory matched to what the creator says arrives one reply
    // too late to stop it contradicting itself, so these have to be in mind from the start.
    const todays = new Set(keywords(about));
    for (const row of this.rows.filter((r) => r.kind === 'cohost-said' && (!this.inGame || keywords(r.text).some((word) => todays.has(word)))).slice(this.inGame ? -2 : -4)) take(row);
    // A running joke from another day is for people who were there, not for a Short.
    if (!this.inGame) take(this.rows.filter((row) => row.kind === 'running-bit').at(-1));
    if (!picked.length) return '';
    for (const row of picked) this.touch(row, now);
    this.log({ type: 'memory-opening', ids: picked.map((row) => row.id), texts: picked.map((row) => row.text) });
    return `Things you remember from before, to have in mind.${this.inGame ? ` ${OTHER_GAME}` : ''} Stay consistent with anything you said then, but as a position, not a script: you have made those cases to them before, so hold them with new reasons and new words. Bring one up only when it fits:\n${picked.map((row) => `- (${when(row.at, now)}) ${row.text}`).join('\n')}\n${this.inGame ? `${STRANGERS}\n` : ''}This is not everything you remember: more comes back to you as the talk goes on. If you are asked about something from before that is not here, never make a detail up. Dodge it your way (stall, turn it back on them, say it was not worth remembering) until it comes back to you.`;
  }

  /** The game has put something new in front of the players. If the cohost remembers it, say so now, before anyone speaks about it. */
  onTable(names: string[], now = Date.now()) {
    const about = names.filter(Boolean).join(' ');
    if (!about) return;
    // What they said about it earlier in this session, if they committed themselves to something.
    const back = this.throwBack(about, now);
    if (back) return void this.note(back);
    if (this.whispered >= this.most || now - this.lastAt < 20_000) return;
    const found = recall(about, this.open, this.used, now);
    if (!found) return;
    this.lastAt = now;
    this.whispered += 1;
    this.touch(found, now);
    this.note(whisper(found, now, this.inGame));
    this.log({ type: 'memory', id: found.id, text: found.text, for: `on the table: ${about.slice(0, 80)}` });
  }

  /**
   * Something has come up (an item on the table, a thing they have just said). If, earlier in this
   * session, they committed themselves to something it bears on, the cohost is handed their words to
   * throw back: unasked, the way a friend does. Rarely, and each thing once. Returns the note, or ''.
   */
  throwBack(about: string, now = Date.now()): string {
    if (this.thrown >= (this.inGame ? CALLBACKS : CALLBACKS_IN_TALK) || now - this.thrownAt < CALLBACK_GAP_MS) return '';
    const old = this.claims.filter((claim) => !claim.thrown && now - claim.at >= CLAIM_AGES_MS);
    if (!old.length) return '';
    // The one that what has come up is about: a word of some weight in common (there are too few of
    // these to weigh words by how rare they are, as the table of memories does), the most first.
    const asked = keywords(about).filter((word) => word.length >= 4 && !GAME_WORDS.has(word));
    const shared = (line: string) => asked.filter((word) => keywords(line).includes(word)).length;
    const claim = [...old].sort((a, b) => shared(b.line) - shared(a.line) || b.at - a.at)[0]!;
    if (!shared(claim.line)) return '';
    claim.thrown = true;
    this.thrown += 1;
    this.thrownAt = now;
    const minutes = Math.max(1, Math.round((now - claim.at) / 60_000));
    const text = `Something they said about ${minutes < 90 ? `${minutes} minute${minutes === 1 ? '' : 's'}` : `${Math.round(minutes / 60)} hours`} ago, which you have not forgotten: "${claim.line.slice(0, 200)}". If what is happening now goes against it, or proves it, throw it back at them, once, in your own words${this.inGame ? ', saying what they said so that someone who was not there follows' : ''}. If it does not fit, leave it alone.`;
    this.log({ type: 'memory-callback', minutes, line: claim.line.slice(0, 200), for: about.slice(0, 80) });
    return text;
  }

  /** How many memories this session may be whispered, and which ones may come up unasked. */
  private get most() {
    return this.inGame ? MOST_IN_GAME : MOST;
  }
  private get open(): Memory[] {
    return this.inGame ? this.rows.filter((row) => IN_GAME_KINDS.includes(row.kind)) : this.rows;
  }
  private whispered = 0;

  private touch(row: Memory, now: number) {
    this.used.add(row.id);
    row.uses += 1;
    row.lastUsedAt = new Date(now).toISOString();
    void saveMemories(this.persona, this.rows).catch(() => undefined);
  }

  /** Everything said so far, as lines, for writing memories when the session ends. */
  get transcript(): string[] {
    return this.lines;
  }

  private keep(line: string, now: number) {
    this.lines.push(line);
    this.said.push({ at: now, line });
  }

  cohostSaid(text: string, now = Date.now()) {
    if (text.trim()) this.keep(`${this.names.cohost.toUpperCase()}: ${text.trim()}`, now);
  }

  /**
   * Someone in the chat said something, or sent money with a message. It goes into the session's
   * record, so what they say about themselves is remembered. The first time a person the cohost
   * knows speaks in a session, it is told who they are and what it remembers, and asked to greet
   * them: once, by name, the way a regular is greeted. In a game only for someone who has sent money.
   */
  personSpoke(who: string, text: string, now = Date.now(), gift = '') {
    const name = who.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!name || !text.trim()) return;
    this.keep(`${gift ? `DONATION from ${name} (${gift.slice(0, 20)})` : `CHAT ${name}`}: ${text.trim().slice(0, 300)}`, now);
    const key = name.toLowerCase();
    const seen = this.here.get(key) ?? { name, lastAt: now, greeted: false };
    seen.lastAt = now;
    this.here.set(key, seen);
    if (seen.greeted || (this.inGame && !gift) || now - this.greetedAt < GREET_GAP_MS) return;
    const theirs = this.rows.filter((row) => row.kind === 'about-person' && sameName(row.who, name)).sort((a, b) => b.at.localeCompare(a.at));
    if (!theirs.length) return void (seen.greeted = true); // nobody it knows: nothing to greet them with
    seen.greeted = true;
    this.greetedAt = now;
    // What is settled about them goes with the greeting; what is open is kept for a quiet moment,
    // unless that is all there is.
    const known = theirs.find((row) => !row.open) ?? theirs[0]!;
    this.touch(known, now);
    if (known.open) known.open = false;
    this.say(
      `${name} is back in the chat${gift ? ` and has just sent ${gift}` : ''}. They were last here ${when(theirs[0]!.at, now)}, and you remember: ${known.text} Greet them by name in your next line, once, the way you would a regular who has just walked in${
        theirs[0] === known && !theirs.some((row) => row.open) ? '' : ', and leave the rest for later'
      }. One sentence in your own words, then back to what you were doing. Do not say you were reminded.`,
    );
    this.log({ type: 'memory', id: known.id, text: known.text, for: `${name} is back` });
  }

  /**
   * Nobody has said anything for a while and no game is on. If someone who is here left something
   * open last time (an exam, a trip), the cohost asks after it now, as a thing that has just crossed
   * its mind. Returns whether it was asked to.
   */
  idle(now = Date.now()): boolean {
    if (this.inGame || now - this.pipedAt < PIPE_UP_EVERY_MS || now - this.greetedAt < GREET_GAP_MS) return false;
    const present = [...this.here.values()].filter((person) => now - person.lastAt < HERE_FOR_MS);
    const row = this.rows
      .filter((one) => one.kind === 'about-person' && one.open && !this.used.has(one.id) && present.some((person) => sameName(person.name, one.who)))
      .sort((a, b) => b.at.localeCompare(a.at))[0];
    if (!row) return false;
    this.pipedAt = now;
    this.touch(row, now);
    row.open = false; // asked once: what they answer is what is remembered next
    this.say(`A quiet moment, and ${row.who} is in the chat. Something you remember about them from ${when(row.at, now)}: ${row.text} Ask them how it went, by name, in one line of your own, as something that has just crossed your mind. Do not say you were reminded.`);
    this.log({ type: 'memory', id: row.id, text: row.text, for: `a quiet moment: ${row.who}` });
    return true;
  }

  /** The line from earlier in this session that what was just said is about, if there is one. */
  private earlier(text: string, now: number): { at: number; line: string } | null {
    const old = this.said.filter((one) => now - one.at >= EARLIER_MS);
    const found = recall(text, old.map((one, i) => ({ id: String(i), kind: 'happened' as const, text: one.line, at: new Date(one.at).toISOString(), uses: 0 })), new Set(), now, false);
    return found ? old[Number(found.id)]! : null;
  }

  /** The creator finished saying something. Whisper a memory if one fits and it is not too soon. */
  creatorSaid(text: string, now = Date.now()) {
    if (!text.trim()) return;
    this.keep(`${this.names.creator.toUpperCase()}: ${text.trim()}`, now);
    const words = text.trim().split(/\s+/).length;
    if (words >= 4 && words <= 40 && CLAIM.test(text) && !text.trim().endsWith('?') && !this.claims.some((claim) => claim.line === text.trim())) {
      this.claims.push({ at: now, line: text.trim(), thrown: false });
      if (this.claims.length > 40) this.claims.shift();
    }
    this.maybeSummarise(now);
    this.consider(text, now);
  }

  /**
   * The creator is still talking, and this is the sentence so far (from the producer's own ears, when
   * this computer has them). A memory found now reaches the cohost before it starts to answer, which
   * one found after they stop does not.
   */
  hearing(soFar: string, now = Date.now()) {
    if (soFar.trim()) this.consider(soFar, now);
  }

  private consider(text: string, now: number) {
    // Asked outright what it remembers, it gets the answer whatever was whispered a moment ago.
    const asked = (this.inGame ? ASKING_IN_GAME : ASKING).test(text);
    // "When I said three earlier", "what did you call it at the start": that is about this session, and
    // the answer is in what was said in it, not in another day's game.
    if (!asked && ASKING_EARLIER.test(text)) {
      const line = this.earlier(text, now);
      if (!line || this.lastId === `line-${line.at}`) return;
      this.lastId = `line-${line.at}`;
      const minutes = Math.max(2, Math.round((now - line.at) / 60_000));
      this.note(`They are talking about something from earlier in this session. About ${minutes < 90 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`} ago this was said: "${line.line.slice(0, 200)}". If that is what they mean, answer with it in your very next line, as something you remember.`, true);
      this.log({ type: 'memory-earlier', minutes, line: line.line.slice(0, 200), for: text.slice(0, 120) });
      return;
    }
    // In a game a memory can only ride in with the producer's next cue, and that came 38 and 47 seconds
    // later, stuck to the next item. So in a game what they say brings a memory back only when they
    // ask for it, and then it goes at once.
    if (this.inGame && !asked) return;
    if (!asked && !this.inGame) {
      const back = this.throwBack(text, now);
      if (back) return void this.note(back);
    }
    if (this.whispered >= this.most + (asked ? 4 : 0) || (!asked && now - this.lastAt < GAP_MS)) return;
    // Asked for outright, a memory comes back even if it was used a moment ago or earlier in this session,
    // and whatever kind it is: the creator brought it up, so it is part of the scene.
    const found = recall(text, asked ? this.rows : this.open, asked ? new Set() : this.used, now, !asked, !asked);
    // The same sentence is heard many times as it grows, and once more when it ends: one whisper is enough.
    if (!found || (this.lastId === found.id && now - this.lastAt < 30_000)) return;
    this.lastId = found.id;
    this.lastAt = now;
    this.whispered += 1;
    this.touch(found, now);
    // A straight question about the past gets a straight memory: it was asked for, so it is used.
    this.note(asked ? `They just asked you about this, and it has come back to you (from ${when(found.at, now)}): ${found.text} Use it in your very next line, in your own words, as if you knew all along.${this.inGame ? ` ${STRANGERS}` : ''}` : whisper(found, now, this.inGame), asked);
    this.log({ type: 'memory', id: found.id, text: found.text, for: text.slice(0, 120) });
  }

  /**
   * In a long session, tell the cohost the story so far, every few minutes. The voice service has
   * dropped the early turns by then; this is what stands in for them.
   */
  private maybeSummarise(now: number) {
    if (this.busy || now - this.startedAt < SUMMARY_AFTER_MS || now - this.summarisedAt < SUMMARY_EVERY_MS || this.lines.length - this.summarisedTo < 12) return;
    this.busy = true;
    const fresh = this.lines.slice(this.summarisedTo);
    const upTo = this.lines.length;
    void think(
      `You keep an AI cohost up to date during a long live session with a creator. Write the story so far for the cohost, addressed as "you", in at most 70 words: what has happened, who is winning, any claim or bet still open, any joke that is running. Only what is below. No advice.`,
      `${this.summary ? `The story before this:\n${this.summary}\n\n` : ''}What was said since:\n${fresh.slice(-120).join('\n')}`,
      12_000,
    )
      .then((reply) => {
        const text = reply?.trim();
        if (!text) return;
        this.summary = text.slice(0, 600);
        this.summarisedAt = Date.now();
        this.summarisedTo = upTo;
        this.note(`So you keep the thread, the session so far: ${this.summary} Do not repeat this back; just carry on knowing it.`);
        this.log({ type: 'memory-summary', text: this.summary });
      })
      .finally(() => (this.busy = false));
  }
}
