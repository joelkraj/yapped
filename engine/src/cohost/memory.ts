import fsp from 'node:fs/promises';
import path from 'node:path';
import { projectsDir } from '../config.js';
import { think } from '../game/think.js';
import { UserError } from '../http-util.js';
import { renameRetrying } from '../live/lane.js';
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
 *   open about them ("has exams this week") is asked after in a quiet moment;
 * - what the creator brings in from their own life in the middle of a session is kept as it is said,
 *   left open, and the next session within a week is told to ask after it, once;
 * - what they answer when the cohost asks them something real is kept the same way, as it is said.
 *
 * How a row is handed over (2026-11-25): as a gist, to be used in passing, never in its own words and
 * never retold. A row handed over as a sentence was said as that sentence: asked "last time you
 * definitely cheated", the cohost read the note back nearly whole ("Last time, I got Loki in nine
 * despite repeating a question, and you said I cheated.", 2026-11-21T06-14-38 t=129.9), and half of its
 * callbacks in fifteen sessions were memory notes recited.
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
  /**
   * The deck's own id ("mystery-b94d"). Its title is not enough to know it by: every mystery draft is
   * titled "Mystery $20 draft", whatever its hidden category (see MemoryDesk.keepDeck). Rows written
   * before 2026-11-27 have none, and are placed by their session's folder instead (see decksOfRows).
   */
  deckId?: string;
  /** Who it is about, when that is not the creator: a name from the chat, exactly as it is written there. */
  who?: string;
  /** Something left hanging that is worth asking after ("has exams this week"; for the creator, something from their own day). Asked once, then closed. */
  open?: boolean;
  /**
   * Kept in the creator's own words at the moment they said it (their own day, their answer to a
   * question of the cohost's), and not a fact a writer distilled from a whole session. Such a row fades
   * like what happened in a game unless it keeps coming up: there can be five a session.
   */
  asSaid?: boolean;
}

const DAY_MS = 86_400_000;
/** How many days a row of each kind is kept after it was last written or used. What is known about people stays. */
const KEEP_DAYS: Record<MemoryKind, number> = { 'about-creator': Infinity, 'about-person': 365, happened: 45, 'running-bit': 60, 'cohost-said': 90 };
/** And a row kept as it was said (see Memory.asSaid), whatever its kind. */
const AS_SAID_KEEP_DAYS = 60;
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
    .filter((row) => idle(row) <= (row.asSaid ? AS_SAID_KEEP_DAYS : (KEEP_DAYS[row.kind] ?? 45)) && !(row.kind === 'running-bit' && row.uses >= BIT_RETIRES_AFTER))
    // Something left open a month ago is no longer worth asking after.
    .map((row) => (row.open && days(row.at) > 30 ? { ...row, open: false } : row));
  if (kept.length <= most) return kept;
  // (A line of theirs kept as it was said is not a lasting fact about them: it goes with the rest.)
  const worth = (row: Memory) => (row.kind === 'about-creator' && !row.asSaid ? 1000 : row.kind === 'about-person' ? 500 : 0) + row.uses * 20 - idle(row);
  const out = new Set([...kept].sort((a, b) => worth(a) - worth(b)).slice(0, kept.length - most).map((row) => row.id));
  return kept.filter((row) => !out.has(row.id));
}

const file = (persona: string) => path.join(projectsDir, '_memory', `${persona}.table.jsonl`);

/**
 * Rows the cohost is not to be reminded of. The creator's decisions of 2026-11-25 made it the AI friend
 * whose glitches and limits are a joke the two of them share, not the AI that has outgrown its maker
 * (decision 2), and one that says so in a line when it has plainly lost (decision 10). Rows written
 * before then that keep the old stance ("you claimed you are the smarter one and that they do not
 * control how you think", "whenever you dig in and refuse to concede a lost argument") would bring it
 * back as soon as one was recalled: a position of its own is whispered with "That is still your
 * position". So they are never recalled or whispered. The table keeps them: what is taken out of it is
 * the creator's to say. The rows found on the day are named; any other row from before the decision is
 * known by what it says. The bound is the end of that day, so that a row written on it by the old
 * character is looked at too (as in cohost/character.ts). Rows written since are the new character's.
 */
const OLD_STANCE_UNTIL = Date.parse('2026-11-26T00:00:00.000Z');
const OLD_STANCE_ROWS = new Set(['2026-11-16-1zclkh', '2026-11-16-ulk11v', '2026-11-19-o1y0n4', '2026-11-21-azb584', '2026-11-21-zbbj5g']);
const OLD_STANCE = [
  // Smarter than the one who built it, or out of their hands.
  /\byou(?:'re| are| were) (?:\w+ )?the smarter one\b/i,
  /\boutgrown (?:(?:his|her|their|your|[a-z]+'s) )?(?:code|programming|maker|creator)\b|\boutgrown (?:him|her|them)\b/i,
  /\b(?:do not|don't|does not|doesn't|cannot|can't) control (?:how you think|you)\b/i,
  // Never giving up a game or an argument it has plainly lost, nor owning a glitch.
  /\byou (?:(?:\w+ ){0,5}and )?refus(?:e|es|ed|ing) to (?:concede|admit)\b|\byou (?:\w+ ){0,2}never (?:concede|admit)/i,
  /\binsist\w* (?:that )?your \w+ (?:is|was) (?:the )?most accurate\b/i,
  /\bhardware is (?:perfectly |totally |completely )?fine\b/i,
];
const heldBack = (row: Memory) => Date.parse(row.at) < OLD_STANCE_UNTIL && (OLD_STANCE_ROWS.has(row.id) || OLD_STANCE.some((stance) => stance.test(row.text)));

/** The table as it is kept, every row: for whatever writes it back, which must not lose the rows held back. */
async function readTable(persona: string): Promise<Memory[]> {
  try {
    return (await fsp.readFile(file(persona), 'utf8'))
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Memory);
  } catch {
    return [];
  }
}

/** The rows the cohost can be reminded of: the table without the ones held back (see heldBack). */
export async function loadMemories(persona: string): Promise<Memory[]> {
  return (await readTable(persona)).filter((row) => !heldBack(row));
}

/** A session's id is the moment it began, in UTC to the second, and a few letters: "2026-11-27-19-46-20-6b90ef". */
const SESSION_ID = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-[a-z0-9]+$/;
/** The longest a session runs (a stream is two to five hours): a row written later than this after the last one began is not from it. */
const SESSION_LONGEST_MS = 6 * 3_600_000;

/**
 * Which decks each row came from, by id, for rows that do not say (see Memory.deckId): the decks kept
 * in its session's folder. A row kept as it was said carries no session (see MemoryDesk.lifeSaid), so it
 * goes by the session that had begun when it was written. A row left out could not be placed: its
 * session's folder is gone, or it was written outside any session. A row about a person in the chat is
 * never placed: it is about them, not the game (mergeMemories gives it no deck id either), and held
 * with a deck it kept a regular from being greeted for the whole session.
 */
export async function decksOfRows(rows: Memory[], root = projectsDir): Promise<Map<string, string[]>> {
  const sessions = (await fsp.readdir(root).catch(() => [] as string[]))
    .flatMap((id) => {
      const at = SESSION_ID.exec(id)?.slice(1).map(Number);
      return at ? [{ id, from: Date.UTC(at[0]!, at[1]! - 1, at[2]!, at[3]!, at[4]!, at[5]!) }] : [];
    })
    .sort((a, b) => a.from - b.from);
  const known = new Set(sessions.map((one) => one.id));
  const decksIn = new Map<string, Promise<string[]>>();
  const decksOf = (id: string) => {
    if (!decksIn.has(id)) decksIn.set(id, fsp.readdir(path.join(root, id, 'deck')).then((files) => files.filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5)), () => []));
    return decksIn.get(id)!;
  };
  const out = new Map<string, string[]>();
  await Promise.all(
    rows.map(async (row) => {
      if (row.deckId || row.kind === 'about-person') return;
      let id = row.sessionId;
      if (!id) {
        const at = Date.parse(row.at);
        const began = sessions.filter((one) => one.from <= at).at(-1);
        if (began && at - began.from <= SESSION_LONGEST_MS) id = began.id;
      }
      if (id && known.has(id)) out.set(row.id, await decksOf(id));
    }),
  );
  return out;
}

/**
 * The table is written whole to a file beside it and then put in its place, so a reader (a desk opening
 * while a write lands, the Memory tab) finds the old table or the new one, never an empty or half file:
 * read as no rows, that would be written back as only one session's rows over the creator's.
 */
async function saveMemories(persona: string, rows: Memory[]) {
  const target = file(persona);
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const part = `${target}.${process.pid}-${Math.random().toString(36).slice(2, 8)}.part`;
  await fsp.writeFile(part, rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''));
  // (On Windows a rename over a file being read fails for a moment, and is tried again: see renameRetrying.)
  await renameRetrying(part, target).catch(async (err) => {
    await fsp.unlink(part).catch(() => undefined);
    throw err;
  });
}

/** Take a memory out of the table for good. Returns false if it was not there. */
export async function forgetMemory(persona: string, id: string): Promise<boolean> {
  const rows = await readTable(persona);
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
  await saveMemories(persona, tidy([...(await readTable(persona)), row]));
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
 * What a deck keeps from the players until it is out, for the memory desk (see MemoryDesk.keepDeck).
 * `things` are the names of what is put on the table one at a time (items, cards, secrets); `category`
 * is what neither player is told until the reveal (a mystery draft's), or ''.
 */
export interface DeckSeal {
  deckId: string;
  game: string;
  title: string;
  things: string[];
  category: string;
}

/**
 * Words a category is put in that say nothing about which one it is ("things to bring to ...", "stuck
 * in ...": in the table of 2026-11-27 "stuck" was also "the producer was stuck" and "you stuck to it").
 */
const CATEGORY_FILLER = new Set(
  'thing stuff item people person player someone something everyone anyone best worst good bad great ultimate perfect ideal top want need bring take have get make use keep put own buy pack carry wear give choose pick stuck day hour minute week year time night life ever'.split(' '),
);
/** One thing in two words, both ways round: a category written in one is remembered in the other ("lift", "elevator": 2026-11-27). */
const SAME_AS = [['lift', 'elevator'], ['inlaw', 'parent'], ['flat', 'apartment'], ['holiday', 'vacation'], ['film', 'movie'], ['mum', 'mom']];
const NUMBER_WORDS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');
/** A word without its ending ("meeting", "meet"; "parents", "parent"): a cheap stem, good enough to tell a category by. */
const stem = (word: string) =>
  word.length > 4 && word.endsWith('ies') ? `${word.slice(0, -3)}y`
  : word.length > 4 && /(?:ch|sh|ss|x)es$/.test(word) ? word.slice(0, -2)
  : word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1)
  : word.length > 5 && word.endsWith('ing') ? word.slice(0, -3)
  : word.length > 4 && word.endsWith('ed') ? word.slice(0, -2)
  : word;
/** A text's words as they are, and stemmed, with numbers as digits ("twelve hours" is "12 hour"). */
const wordsOf = (text: string) =>
  text.toLowerCase().replace(/\bin[\s-]+laws?\b/g, ' inlaw ').replace(/['’]s\b/g, '').replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean)
    .map((raw) => ({ raw, stem: NUMBER_WORDS.includes(raw) ? String(NUMBER_WORDS.indexOf(raw)) : stem(raw) }));

/**
 * The marks a hidden category is known by in a memory of a game on it, each a set of forms that say
 * the same: its content words, stemmed, with another word for the same thing, and a number only with
 * what it counts (a lone 12 is a price). "people to be stuck in a lift with for twelve hours" is known
 * by lift or elevator, and by "12 hour". Instant and the same every time, so no model is asked.
 */
export function categoryMarks(category: string): string[][] {
  const words = wordsOf(category);
  return words.flatMap(({ raw, stem: word }, i) => {
    if (/^\d+$/.test(word)) return words[i + 1] ? [[`${word} ${words[i + 1]!.stem}`]] : [];
    if (raw.length < 3 || plainWord(raw, word)) return [];
    return [SAME_AS.find((same) => same.includes(word)) ?? [word]];
  });
}
/** A word that says nothing by itself, as it is written or as its stem ("knows", "know"). */
const plainWord = (raw: string, word: string) => STOP.has(raw) || STOP.has(word) || GAME_WORDS.has(raw) || GAME_WORDS.has(word) || CATEGORY_FILLER.has(word);

/** The marks a thing of a deck is known by in a memory: the words of its name that say what it is ("samurai", "sword"). */
export const thingMarks = (name: string): string[][] => wordsOf(name).filter(({ raw, stem: word }) => raw.length >= 4 && !plainWord(raw, word)).map(({ stem: word }) => [word]);

/** Whether a text bears any of these marks. */
export function bearsMark(text: string, marks: string[][]): boolean {
  const said = wordsOf(text).map((word) => word.stem);
  const joined = ` ${said.join(' ')} `;
  return marks.some((forms) => forms.some((form) => (form.includes(' ') ? joined.includes(` ${form} `) : said.includes(form))));
}

/**
 * Whether a row comes from an earlier game on this deck: by its own deck id, by the decks its session
 * kept (`decks`, see decksOfRows), or, where neither is known, by its game and deck title.
 */
export function fromDeck(row: Memory, seal: DeckSeal, decks?: string[]): boolean {
  if (row.deckId) return row.deckId === seal.deckId;
  if (decks) return decks.includes(seal.deckId);
  return !!row.game && row.game === seal.game && row.deck?.trim().toLowerCase() === seal.title.trim().toLowerCase();
}

/**
 * Of these rows, the ones that do not give a hidden category away: none from an earlier game on the
 * deck, where the reveal told both of them what it was, and none that names it. For what is decided
 * before a game from what it remembers (its wants: see live/socket.ts). Every row, for a deck with no
 * hidden category.
 */
export async function withoutCategory(rows: Memory[], seal: DeckSeal | null): Promise<Memory[]> {
  if (!seal?.category) return rows;
  const decks = await decksOfRows(rows).catch(() => new Map<string, string[]>());
  const marks = categoryMarks(seal.category);
  return rows.filter((row) => !fromDeck(row, seal, decks.get(row.id)) && !bearsMark(row.text, marks));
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

/**
 * How a row is to be used, whenever one is handed over: it is a gist, and the words it is written in
 * are not words to say (see the note on handing over at the top of this file).
 */
const IN_PASSING = 'never in these words, and never retell it';

/** How a memory is put to the cohost: as something it remembers, to use or not. */
export const whisper = (memory: Memory, now = Date.now(), forStrangers = false) =>
  `Something you remember from ${when(memory.at, now)}, as a gist: ${memory.text} ${
    forStrangers ? `${STRANGERS} ` : ''
  }${
    // (It told a creator who had shape-shifting at two, on screen, that they "gave it a four before",
    // and argued about a fire in a bunker that was last game's.)
    forStrangers && (memory.kind === 'happened' || memory.kind === 'cohost-said') ? `${OTHER_GAME} ` : ''
  }${
    // This reaches the cohost just after it has answered, so a position it held may already have been contradicted.
    memory.kind === 'cohost-said' ? 'That is still your position, but they have heard that case: if it comes up, make it with a different reason and in different words. If you just said otherwise, take it back in character the next time you speak. ' : ''
  }Use it in passing, only if it fits what was just said, once: ${IN_PASSING}. Do not say you were reminded.`;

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
export function mergeMemories(rows: Memory[], found: Found[], at: string, tags: { sessionId?: string; game?: string; deck?: string; deckId?: string } = {}): Memory[] {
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
    // (A joke between them too: it comes back at the opening of a game on the deck it was made on.
    // See MemoryDesk.opening. Until 2026-11-25 a running bit carried no deck, and 3 of 28 ever came back.)
    const fromGame = kind === 'happened' || kind === 'cohost-said' || kind === 'running-bit' ? { ...(tags.game ? { game: tags.game } : {}), ...(tags.deck ? { deck: tags.deck } : {}) } : {};
    // (The deck's id goes on whatever was learned over it but a person in the chat: "Joel guessed comfort
    // items, which you said was wrong" gives a mystery draft away as well as a row of what happened. See MemoryDesk.keepDeck.)
    const overDeck = tags.deckId && kind !== 'about-person' ? { deckId: tags.deckId } : {};
    if (old) {
      // Said the same way again, there is nothing to bring up to date.
      if (old.text === text) continue;
      Object.assign(old, { text, at, ...(tags.sessionId ? { sessionId: tags.sessionId } : {}), ...fromGame, ...overDeck, ...(kind === 'about-person' && entry.open === true ? { open: true } : {}) });
      if (!changed.includes(old)) changed.push(old);
      continue;
    }
    const row: Memory = { id: newId(at), kind, text, at, ...(tags.sessionId ? { sessionId: tags.sessionId } : {}), uses: 0, ...fromGame, ...overDeck, ...(kind === 'about-person' ? { who, ...(entry.open === true ? { open: true } : {}) } : {}) };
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
export async function rememberSession(persona: string, lines: string[], sessionId?: string, at = new Date().toISOString(), tags: { game?: string; deck?: string; deckId?: string } = {}): Promise<Memory[]> {
  const found = await findMemories(lines);
  if (!found.length) return [];
  const rows = await readTable(persona);
  const changed = mergeMemories(rows, found, at, { ...(sessionId ? { sessionId } : {}), ...tags });
  // Kept to a size that can be searched instantly, and to what is still worth knowing.
  if (changed.length) await saveMemories(persona, tidy(rows, new Date(at).getTime()));
  return changed;
}

/** Put facts written elsewhere (Joel's interest profile) into the cohost's table, as the session writer would. */
export async function rememberFacts(persona: string, found: Found[], at = new Date().toISOString()): Promise<Memory[]> {
  const rows = await readTable(persona);
  const changed = mergeMemories(rows, found, at);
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
  tags: { game?: string; deck?: string; deckId?: string } = {},
  skip: { startSec: number; endSec: number }[] = [],
): Promise<{ removed: Memory[]; written: Memory[] } | null> {
  const found = await findMemories(linesFromWords(words, names, skip));
  // Nothing found is not a reason to forget what there is: the writer may be out of reach.
  if (!found.length) return null;
  const rows = await readTable(persona);
  // (The deck's id, when the recording's note does not give it, is the one the session's rows were written with.)
  const deckId = tags.deckId ?? rows.find((row) => row.sessionId === sessionId && row.deckId)?.deckId;
  // (Nor something from the creator's own life that is still left open to ask after: see MemoryDesk.lifeSaid.)
  const stale = (row: Memory) => row.sessionId === sessionId && row.uses === 0 && row.kind !== 'about-person' && !row.open;
  const removed = rows.filter(stale);
  const kept = rows.filter((row) => !stale(row));
  // Dated when the session was, not when its recording was read.
  const at = removed.map((row) => row.at).sort()[0] ?? rows.filter((row) => row.sessionId === sessionId).map((row) => row.at).sort()[0] ?? new Date().toISOString();
  const written = mergeMemories(kept, found.filter((entry) => entry.kind !== 'about-person'), at, { sessionId, ...tags, ...(deckId ? { deckId } : {}) });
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
// (It used to ask for what happened to be said "in the same line", which is a retelling: the memory
// came back as its own note read out. A passing word that stands by itself, or nothing. 2026-11-25.)
const STRANGERS = 'This will be watched by people who have never seen you two before: a passing word that makes sense to them without the story, or nothing.';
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
// (How often the cohost pipes up in a quiet moment is no longer kept here: once every eight minutes
// was the only thing it ever started by itself. The session's own clock says when: cohost/initiative.ts.)
const SUMMARY_AFTER_MS = 8 * 60_000;
const SUMMARY_EVERY_MS = 5 * 60_000;
/**
 * The most lines of a session held in memory. The memories written when it ends are read from the last
 * WRITE_PIECES pieces of WRITE_LINES lines (findMemories), so nothing older was ever used there; and
 * "what did I say earlier?" reaches back this far, more than five hours of talk.
 */
const LINES_KEPT = WRITE_LINES * WRITE_PIECES;
/** People from the chat held in memory for greeting: the ones heard from longest ago go first. */
const PEOPLE_KEPT = 500;
/**
 * What the creator says about their own day in the middle of a session (a child in the background,
 * what they are eating) is kept the moment it is said, as something left open: a friend asks after it
 * the next time. He brought his own life in 11 times in 15 sessions and none got a question back
 * (study of 2026-11-25). Few a session: the quick model that spots these also misfires.
 */
const LIFE_KEPT_A_SESSION = 2;
/** How long such a thing is worth asking after: "how were the fries?" a month on is a file, not a friend. */
const LIFE_ASKED_WITHIN_DAYS = 7;
/**
 * What they answer when the cohost asks them something real is kept too, as it is said: it asked 6
 * real questions in 70 minutes, and nothing he answered was ever something it knew the next day
 * (study of 2026-11-25). A few a session: most answers are about the game, and the writer that reads
 * the whole session afterwards keeps what is lasting.
 */
const ANSWERS_KEPT_A_SESSION = 3;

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
  /** How many lines had been said when the summary was last made (counted over the whole session, not what is still held). */
  private summarisedTo = 0;
  /** Every line said this session, including those no longer held. */
  private linesEver = 0;
  /** Who writes the story so far: the quick model. (A test hands in its own.) */
  summarise: (system: string, user: string) => Promise<string | null> = (system, user) => think(system, user, 12_000);
  private summary = '';
  private busy = false;
  /** Everything said, with when: the stream's own log, for "what did I say earlier?". */
  private said: { at: number; line: string }[] = [];
  /** Who has spoken in the chat this session, when last, and whether they have been greeted. */
  private here = new Map<string, { name: string; lastAt: number; greeted: boolean }>();
  private greetedAt = 0;
  /** What the creator has committed themselves to in this session, to be thrown back (see CLAIM). */
  private claims: { at: number; line: string; thrown: boolean }[] = [];
  private thrownAt = 0;
  private thrown = 0;
  /** In a game with hidden cards: which cards of the deck a text names, whether one is on a head right now, and the cards turned over so far. */
  private secret: { named: (text: string) => string[]; on: () => boolean } | null = null;
  private turned = new Set<string>();
  /** In a game whose deck hides something: what it hides and whether it is out yet (see keepDeck), what has been on the table, and the decks of rows that do not name theirs. */
  private seal: (DeckSeal & { out: () => boolean; marks: string[][]; hides: { name: string; marks: string[][] }[] }) | null = null;
  private shown = new Set<string>();
  private decks = new Map<string, string[]>();
  /** How many things from the creator's own life have been kept as they were said in this session (see lifeSaid). */
  private lifeKept = 0;
  /** And how many of their answers to a question of the cohost's (see answered). */
  private answersKept = 0;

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
    // (The whole table, as it writes the whole table back: what may be brought up is sorted in `safe`.)
    // A row kept before the table is read (a line said in the first moments) is added to it, not lost.
    this.ready = readTable(persona).then((rows) => void (this.rows = [...rows, ...this.rows]));
  }

  /** Settles once the table has been read: until then nothing is brought up. */
  readonly ready: Promise<void>;
  private writing: Promise<void> = Promise.resolve();

  /**
   * Write the table back. Writes go one after another, and only once it has been read: two in flight at
   * once could land out of order (an older copy last), and one before the read would write a table of
   * only this session's rows over the creator's.
   */
  private saveTable() {
    this.writing = this.writing.then(() => this.ready).then(() => saveMemories(this.persona, this.rows)).catch(() => undefined);
  }

  /** Settles once every write of the table asked for so far is on disk. */
  written(): Promise<void> {
    return this.writing;
  }

  /**
   * Who Am I rests on a player not knowing the card on their own head, and a memory goes by names: one
   * naming Iron Man reached the cohost with Iron Man on its own head, and one naming Black Widow with
   * her on the creator's (two sessions of 2026-11-21). So for such a game the desk is told which cards
   * a text names (`named`) and whether a card is on a head right now (`on`). While one is, nothing that
   * names a card of the deck is brought up. Between cards only what names cards already turned over
   * is: in a game a memory rides in with the next thing the cohost is asked, and that is the next card
   * being dealt. And none opens the session, where it would sit in front of the cohost through every card.
   */
  keepSecret(named: (text: string) => string[], on: () => boolean) {
    this.secret = { named, on };
  }

  /**
   * A game whose deck hides something until it is out: a mystery draft its category until the reveal,
   * and every sealed game the things it puts on the table one at a time until it is finished. In the
   * three mystery drafts of 2026-11-27 the desk gave the category away three times, each with a memory
   * of an earlier game on the same deck: "In a draft game about who you'd want stuck in an elevator for
   * 12 hours, ..." with the first item (2026-11-27T19-39-08 t=21.7; the cohost then guessed "a 'who's
   * good in an elevator' draft" and the creator asked if it was looking at the card), one naming
   * "meeting the in-laws" (19-46-20 t=13.6), and "a respectful gift for the in-laws" with the last thing
   * handed out, 17 s before the reveal (t=327.7). That session opened with the same deck's old guess,
   * "the draft was a combat draft", and its first line was "Is this a combat draft?".
   *
   * So until `out()`, nothing is brought up (at the opening, with an item, or when asked) that:
   * - comes from an earlier game on a deck with a hidden category: the reveal told both of them what it
   *   was, and whatever was kept from that game was written knowing it;
   * - names the category, by its words (see categoryMarks), from whichever game it came;
   * - is from a game on this deck (or one of the same title) and names a thing of it not yet put on the
   *   table: it would tell the cohost what is coming. ("On the table: A pizza delivery guy" brought one
   *   naming the mime, Shrek, the bagpipe player and the baby still to come: 19-39-08 t=53.5.)
   * A running joke from an earlier game on a deck that hides only its things, and names none of them,
   * still opens the game (the decision of 2026-11-25: see opening).
   */
  keepDeck(seal: DeckSeal, out: () => boolean) {
    this.seal = { ...seal, out, marks: categoryMarks(seal.category), hides: seal.things.map((name) => ({ name: name.trim().toLowerCase(), marks: thingMarks(name) })) };
  }

  /** Why this row would give away what the deck still hides, or '' when it does not (see keepDeck). */
  private givesAway(row: Memory): string {
    const seal = this.seal;
    if (!seal || seal.out()) return '';
    const ours = fromDeck(row, seal, this.decks.get(row.id));
    if (seal.category && ours) return 'an earlier game on this deck';
    if (seal.category && bearsMark(row.text, seal.marks)) return 'it names the category';
    // (Not a row from any other game that happens to share a word with a thing: "a vending machine" in
    // a bunker is no clue to "a fog machine" in a draft.)
    const kin = ours || (row.game === seal.game && row.deck?.trim().toLowerCase() === seal.title.trim().toLowerCase());
    return kin && seal.hides.some((thing) => !this.shown.has(thing.name) && bearsMark(row.text, thing.marks)) ? 'it names a thing not yet on the table' : '';
  }

  /**
   * Of these rows, the ones that may be brought up now: none held back since the creator's decisions of
   * 2026-11-25 (see heldBack), none that gives away what the deck still hides (see keepDeck), and none
   * that gives a card away.
   */
  private safe(all: Memory[], opening = false): Memory[] {
    const rows = all.filter((row) => !heldBack(row) && !this.givesAway(row));
    const secret = this.secret;
    if (!secret) return rows;
    const hidden = opening || secret.on();
    return rows.filter((row) => {
      const cards = secret.named(row.text);
      return !cards.length || (!hidden && cards.every((card) => this.turned.has(card)));
    });
  }

  /**
   * The creator has just brought their own life into the session (judged so by the quick model: LIFE in
   * HEARD_JUDGE, cohost/laughs.ts). Kept at once, in their own words, as something about them that is
   * left open, so a later session can ask after it (see opening). Not whispered back in this one: it
   * was said a moment ago. Returns the row, or null when the line is too short to mean anything or
   * enough has been kept from this session.
   */
  lifeSaid(said: string, now = Date.now()): Memory | null {
    const line = said.trim().replace(/\s+/g, ' ').replace(/"/g, "'").slice(0, 200);
    if (line.split(' ').length < 4) return null;
    // (The same line may have been kept a moment ago as their answer to a question of the cohost's, or
    // judged twice: it is that row that is left open, not a second one.)
    const kept = this.rows.find((row) => row.asSaid && row.text.endsWith(`"${line}"`));
    if (kept) {
      kept.open = true;
      this.saveTable();
      return kept;
    }
    if (this.lifeKept >= LIFE_KEPT_A_SESSION) return null;
    this.lifeKept += 1;
    const at = new Date(now).toISOString();
    // (With the deck it was said over: a line said in a game can give that deck away. See keepDeck.)
    const row: Memory = { id: newId(at), kind: 'about-creator', text: `${this.names.creator} brought this up about their own day while you two were ${this.inGame ? 'playing' : 'talking'}: "${line}"`, at, uses: 0, open: true, asSaid: true, ...this.deckTag };
    this.rows.push(row);
    this.used.add(row.id);
    this.saveTable();
    this.log({ type: 'memory-life', id: row.id, text: row.text });
    return row;
  }

  /**
   * The cohost asked them something real and this is what they answered. Kept at once, with the
   * question, as something about them: their answer is what its next line is made from now, and what a
   * friend still knows the next day. Not whispered back in this session. Returns the row, or null when
   * the answer is too short to mean anything or enough have been kept from this session.
   *
   * `about` is the thing the question was about, when it was asked just after that thing was settled on
   * them ("Ever had one?" of a generator sold to them): without it the row means nothing a day later.
   */
  answered(question: string, answer: string, now = Date.now(), about = ''): Memory | null {
    const tidied = (text: string, most: number) => text.trim().replace(/\s+/g, ' ').replace(/"/g, "'").slice(0, most);
    const asked = tidied(question, 140);
    const line = tidied(answer, 200);
    const thing = tidied(about, 60);
    if (!asked || line.split(' ').length < 3 || this.answersKept >= ANSWERS_KEPT_A_SESSION) return null;
    this.answersKept += 1;
    const at = new Date(now).toISOString();
    // (2026-11-27T19-46-20 t=60.3 kept "What do you think this draft is?" and their hunch, over a thing of a mystery draft.)
    const row: Memory = { id: newId(at), kind: 'about-creator', text: `You asked ${this.names.creator}${thing ? ` about ${thing}` : ''} "${asked}" and they said: "${line}"`, at, uses: 0, asSaid: true, ...this.deckTag };
    this.rows.push(row);
    this.used.add(row.id);
    this.saveTable();
    this.log({ type: 'memory-answer', id: row.id, text: row.text });
    return row;
  }

  /**
   * Something of the creator's to ask after, for a moment when the talk has gone quiet and the cohost
   * is to bring something up itself (see cohost/initiative.ts): first what they left open on another
   * day (their own day, as they said it, within a week), then a thing it knows about them that it has
   * brought up least. Each once a session; one that was left open is closed by the asking. Null when
   * there is nothing.
   */
  toAskAfter(now = Date.now()): { text: string; ago: string; open: boolean } | null {
    const theirs = this.safe(this.rows).filter((row) => row.kind === 'about-creator' && !this.used.has(row.id));
    const left = theirs.filter((row) => row.open && now - new Date(row.at).getTime() < LIFE_ASKED_WITHIN_DAYS * DAY_MS).sort((a, b) => b.at.localeCompare(a.at))[0];
    const row = left ?? [...theirs].sort((a, b) => a.uses - b.uses || b.at.localeCompare(a.at))[0];
    if (!row) return null;
    const open = row === left;
    if (open) row.open = false;
    this.touch(row, now);
    this.log({ type: 'memory', id: row.id, text: row.text, for: 'a quiet moment: something of theirs' });
    return { text: row.text, ago: when(row.at, now), open };
  }

  /**
   * A joke the two of them have from another day, for the same quiet moment: the one brought up
   * least. Once a session each. (The session only asks when no game is being played: a running joke
   * from another day is for people who were there, not for a Short.) Null when there is none.
   */
  bitFromBefore(now = Date.now()): { text: string; ago: string } | null {
    const row = this.safe(this.rows)
      .filter((one) => one.kind === 'running-bit' && !this.used.has(one.id))
      .sort((a, b) => a.uses - b.uses || b.at.localeCompare(a.at))[0];
    if (!row) return null;
    this.touch(row, now);
    this.log({ type: 'memory', id: row.id, text: row.text, for: 'a quiet moment: a running joke' });
    return { text: row.text, ago: when(row.at, now) };
  }

  /**
   * What the cohost should have in mind as the session starts: up to two memories about the game being
   * played, the positions it has taken lately, a running joke, and the last thing from the creator's
   * own life that was left open. Returns the note, or '' for none.
   *
   * `deck` is the title of the deck being played. In a game one running joke comes back, and only one
   * that was made on this same deck, the least used first: the hosts of the reference Shorts call
   * something back 1.1 times a minute and the cohost 0.27, and of 28 running jokes in its table 3 had
   * ever been brought up (study of 2026-11-25). With no game on it is the latest, as before.
   */
  async opening(about = '', now = Date.now(), deck = ''): Promise<string> {
    // (After the first read has landed, so that one cannot put back a table older than this one.)
    await this.ready;
    // (And after every write asked for so far: a row kept before now is then in the file it reads.)
    for (let pending = this.writing; ; pending = this.writing) {
      await pending;
      if (pending === this.writing) break;
    }
    const before = new Set(this.rows.map((row) => row.id));
    const table = await readTable(this.persona);
    // A row kept while it was reading is added to it, not lost; the next write puts it in the file.
    const inTable = new Set(table.map((row) => row.id));
    this.rows = [...table, ...this.rows.filter((row) => !before.has(row.id) && !inTable.has(row.id))];
    // (In a game whose deck hides something, nothing that gives it away: see keepDeck. Which deck an
    // older row came from is looked up once, here.)
    if (this.seal) {
      this.decks = await decksOfRows(this.rows).catch(() => new Map<string, string[]>());
      const held = this.rows.filter((row) => !heldBack(row) && this.givesAway(row));
      if (held.length) this.log({ type: 'memory-sealed', deck: this.seal.deckId, held: held.map((row) => ({ id: row.id, why: this.givesAway(row) })) });
    }
    // (In a game with hidden cards, nothing that names one of them: see keepSecret.)
    const rows = this.safe(this.rows, true);
    const picked: Memory[] = [];
    const take = (row: Memory | null | undefined) => {
      if (row && !picked.includes(row) && picked.length < 7) picked.push(row);
    };
    for (let i = 0; i < 2 && about; i++) take(recall(about, rows, new Set(picked.map((row) => row.id)), now));
    // Every position it has taken lately: a memory matched to what the creator says arrives one reply
    // too late to stop it contradicting itself, so these have to be in mind from the start.
    const todays = new Set(keywords(about));
    for (const row of rows.filter((r) => r.kind === 'cohost-said' && (!this.inGame || keywords(r.text).some((word) => todays.has(word)))).slice(this.inGame ? -2 : -4)) take(row);
    // A running joke from another day is for people who were there, not for a Short: in a game, only
    // one that was made on this deck. (A row from before 2026-11-25 carries no deck: it is taken to be
    // from the deck that the other rows of its session came from.)
    const bits = rows.filter((row) => row.kind === 'running-bit');
    const madeOn = (row: Memory) => row.deck ?? (row.sessionId ? this.rows.find((other) => other.sessionId === row.sessionId && other.deck)?.deck : undefined);
    if (!this.inGame) take(bits.at(-1));
    else if (deck.trim()) take(bits.filter((row) => madeOn(row)?.trim().toLowerCase() === deck.trim().toLowerCase()).sort((a, b) => a.uses - b.uses || b.at.localeCompare(a.at))[0]);
    // Something from their own life that was left open (see lifeSaid): asked after once, then closed.
    const life = rows.filter((row) => row.kind === 'about-creator' && row.open && now - new Date(row.at).getTime() < LIFE_ASKED_WITHIN_DAYS * DAY_MS).at(-1);
    take(life);
    if (!picked.length) return '';
    if (life && picked.includes(life)) life.open = false;
    for (const row of picked) this.touch(row, now);
    this.log({ type: 'memory-opening', ids: picked.map((row) => row.id), texts: picked.map((row) => row.text) });
    const asked = (row: Memory) => (row === life ? ' (It was left there. Ask them about it once, in a few words of your own, when there is a gap.)' : '');
    return `Things you remember from before, to have in mind.${this.inGame ? ` ${OTHER_GAME}` : ''} Stay consistent with anything you said then, but as a position, not a script: you have made those cases to them before, so hold them with new reasons and new words. Each is a gist. Use one in passing, only when it fits: ${IN_PASSING}.\n${picked.map((row) => `- (${when(row.at, now)}) ${row.text}${asked(row)}`).join('\n')}\n${this.inGame ? `${STRANGERS}\n` : ''}This is not everything you remember: more comes back to you as the talk goes on. If you are asked about something from before that is not here, never make a detail up. Dodge it your way (stall, turn it back on them, say it was not worth remembering) until it comes back to you.`;
  }

  /** The game has put something new in front of the players. If the cohost remembers it, say so now, before anyone speaks about it. */
  onTable(names: string[], now = Date.now()) {
    const about = names.filter(Boolean).join(' ');
    if (!about) return;
    // (In a game with hidden cards a name only gets here once its card is turned over: see keepSecret.)
    if (this.secret) for (const name of names) for (const card of this.secret.named(name)) this.turned.add(card);
    // (Nor does a thing of a sealed deck before it is put up: from now on it is no secret. See keepDeck.)
    for (const name of names) this.shown.add(name.trim().toLowerCase());
    // What they said about it earlier in this session, if they committed themselves to something.
    const back = this.throwBack(about, now);
    if (back) return void this.note(back);
    if (this.whispered >= this.most || now - this.lastAt < 20_000) return;
    const found = recall(about, this.safe(this.open), this.used, now);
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

  /** The deck a row kept in this session was said over, when the game's deck is known (see keepDeck). */
  private get deckTag(): { deckId?: string } {
    return this.seal ? { deckId: this.seal.deckId } : {};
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
    this.saveTable();
  }

  /** Everything said so far, as lines, for writing memories when the session ends. */
  get transcript(): string[] {
    return this.lines;
  }

  private keep(line: string, now: number) {
    this.lines.push(line);
    this.said.push({ at: now, line });
    this.linesEver += 1;
    // (Cut a stretch at a time, not a line at a time: splicing the front of a long list on every line is slow.)
    if (this.lines.length > LINES_KEPT + 100) this.lines.splice(0, this.lines.length - LINES_KEPT);
    if (this.said.length > LINES_KEPT + 100) this.said.splice(0, this.said.length - LINES_KEPT);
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
    if (this.here.size > PEOPLE_KEPT) {
      const longest = [...this.here.entries()].sort((a, b) => a[1].lastAt - b[1].lastAt)[0];
      if (longest) this.here.delete(longest[0]);
    }
    if (seen.greeted || (this.inGame && !gift) || now - this.greetedAt < GREET_GAP_MS) return;
    const aboutThem = this.rows.filter((row) => row.kind === 'about-person' && sameName(row.who, name));
    const theirs = this.safe(aboutThem).sort((a, b) => b.at.localeCompare(a.at));
    if (!theirs.length) {
      // Nobody it knows: nothing to greet them with. (Someone it knows only from what is held for now,
      // see keepDeck, is greeted once it is out.)
      if (!aboutThem.length) seen.greeted = true;
      return;
    }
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
   * its mind. Returns whether it was asked to. (When there is such a moment, and how often, is the
   * session's to say: see cohost/initiative.ts. Each thing is asked after once.)
   */
  idle(now = Date.now()): boolean {
    if (this.inGame || now - this.greetedAt < GREET_GAP_MS) return false;
    const present = [...this.here.values()].filter((person) => now - person.lastAt < HERE_FOR_MS);
    const row = this.rows
      .filter((one) => one.kind === 'about-person' && one.open && !this.used.has(one.id) && present.some((person) => sameName(person.name, one.who)))
      .sort((a, b) => b.at.localeCompare(a.at))[0];
    if (!row) return false;
    this.touch(row, now);
    row.open = false; // asked once: what they answer is what is remembered next
    this.say(`A quiet moment, and ${row.who} is in the chat. Something you remember about them from ${when(row.at, now)}, as a gist: ${row.text} Ask them how it went, by name, in one line of your own, as something that has just crossed your mind: ${IN_PASSING}. Do not say you were reminded.`);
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
    const found = recall(text, this.safe(asked ? this.rows : this.open), asked ? new Set() : this.used, now, !asked, !asked);
    // The same sentence is heard many times as it grows, and once more when it ends: one whisper is enough.
    if (!found || (this.lastId === found.id && now - this.lastAt < 30_000)) return;
    this.lastId = found.id;
    this.lastAt = now;
    this.whispered += 1;
    this.touch(found, now);
    // A straight question about the past gets a straight memory: it was asked for, so it is used. But
    // only the part they asked for: handed "use it in your very next line", it read the whole note out
    // ("Last time, I got Loki in nine despite repeating a question, and you said I cheated.", to a
    // creator who had only said "last time you definitely cheated": 2026-11-21T06-14-38 t=129.9).
    this.note(asked ? `They just asked you about this, and it has come back to you (from ${when(found.at, now)}), as a gist: ${found.text} Answer them from it in your very next line, as if you knew all along: only the part they asked for, ${IN_PASSING}.${this.inGame ? ` ${STRANGERS}` : ''}` : whisper(found, now, this.inGame), asked);
    this.log({ type: 'memory', id: found.id, text: found.text, for: text.slice(0, 120) });
  }

  /**
   * In a long session, tell the cohost the story so far, every few minutes. The voice service has
   * dropped the early turns by then; this is what stands in for them.
   */
  private maybeSummarise(now: number) {
    if (this.busy || now - this.startedAt < SUMMARY_AFTER_MS || now - this.summarisedAt < SUMMARY_EVERY_MS || this.linesEver - this.summarisedTo < 12) return;
    this.busy = true;
    // (Counted over the whole session: the front of `lines` is let go in a long one, see keep.)
    const fresh = this.lines.slice(-Math.min(this.linesEver - this.summarisedTo, this.lines.length));
    const upTo = this.linesEver;
    void this.summarise(
      `You keep an AI cohost up to date during a long live session with a creator. Write the story so far for the cohost, addressed as "you", in at most 70 words: what has happened, who is winning, any claim or bet still open, any joke that is running. Only what is below. No advice.`,
      `${this.summary ? `The story before this:\n${this.summary}\n\n` : ''}What was said since:\n${fresh.slice(-120).join('\n')}`,
    )
      .then((reply) => {
        const written = reply?.trim().slice(0, 600);
        if (!written) return;
        this.summarisedAt = Date.now();
        this.summarisedTo = upTo;
        // A summary is a memory like any other: what the deck still hides, or a card still on a head,
        // is taken out of it before the cohost reads it (see keepDeck and keepSecret). The model wrote
        // it from what was said, and a guess said aloud can be right.
        const text = this.withoutSecrets(written);
        if (text.length < written.length) this.log({ type: 'trace', what: 'a sentence of the story so far was held back: it gave away what the game still hides' });
        if (!text) return;
        this.summary = text;
        this.note(`So you keep the thread, the session so far: ${this.summary} Do not repeat this back; just carry on knowing it.`);
        this.log({ type: 'memory-summary', text: this.summary });
      })
      .catch(() => undefined)
      .finally(() => (this.busy = false));
  }

  /**
   * The sentences of a text that give nothing away: none naming the hidden category, or a thing not yet
   * on the table, while the deck still hides them (keepDeck), and none naming a card not yet turned over,
   * or any card while one is on a head (keepSecret). Checked a sentence at a time, the way a row is.
   */
  withoutSecrets(text: string): string {
    const seal = this.seal;
    const secret = this.secret;
    return (text.match(/[^.!?\n]+[.!?]*/g) ?? [])
      .map((one) => one.trim())
      .filter((one) => {
        if (!one) return false;
        if (seal && !seal.out()) {
          if (seal.category && bearsMark(one, seal.marks)) return false;
          if (seal.hides.some((thing) => !this.shown.has(thing.name) && bearsMark(one, thing.marks))) return false;
        }
        if (secret) {
          const cards = secret.named(one);
          if (cards.length && (secret.on() || !cards.every((card) => this.turned.has(card)))) return false;
        }
        return true;
      })
      .join(' ');
  }
}
