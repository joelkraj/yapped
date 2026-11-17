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
 */

export type MemoryKind = 'about-creator' | 'happened' | 'running-bit' | 'cohost-said';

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
export async function addMemory(persona: string, kind: MemoryKind, text: string): Promise<Memory> {
  const clean = text.trim().replace(/\s+/g, ' ').slice(0, 240);
  if (clean.length < 8) throw new UserError('Say a little more: one plain sentence.');
  if (!(['about-creator', 'happened', 'running-bit', 'cohost-said'] as string[]).includes(kind)) throw new UserError('Unknown kind of memory.');
  const at = new Date().toISOString();
  const row: Memory = { id: `${at.slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}`, kind, text: /[.!?]$/.test(clean) ? clean : `${clean}.`, at, uses: 0 };
  await saveMemories(persona, [...(await loadMemories(persona)), row].slice(-400));
  return row;
}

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
    // This reaches the cohost just after it has answered, so a position it held may already have been contradicted.
    memory.kind === 'cohost-said' ? 'That is still your position, but they have heard that case: if it comes up, make it with a different reason and in different words. If you just said otherwise, take it back in character the next time you speak. ' : ''
  }Bring it up only if it fits what was just said, once, in your own words. Do not say you were reminded.`;

const WRITE = `You keep the long-term memory of an AI cohost who plays games against a creator on camera, and argues with them. Below is one session. Pick out what the cohost should still know weeks from now. Good memories:
- about-creator: a lasting fact about the creator: what they like, hate, are bad at, keep doing, said about themselves.
- happened: how something ended, with the detail that makes it usable later ("lost 3-0 at Guess Your Marvel Character and called it luck").
- running-bit: a joke or phrase between the two of them that could come back.
- cohost-said: a position the cohost took and must stay consistent with ("insisted Thanos can fly because of the Gauntlet"). State the position and its reason in plain neutral words. Never keep the cohost's own phrasing: a line stored word for word is a line it says again, word for word, next game.
Rules: at most 6, fewer if little happened. Each is ONE plain sentence, written to the cohost as "you" and naming the creator. It must make sense with no other context, weeks later. Never invent: only what is in the session. Skip the mechanics of the game (who asked what) unless that is the story. Skip anything about the recording itself: glitches, screenshots, the app, the microphone, a test, "the coder", words that were misheard or said in another language.
Reply with JSON only: {"memories":[{"kind":"about-creator","text":"..."}]}`;

/** Write what is worth keeping from a finished session into the table. Returns the rows added. */
export async function rememberSession(persona: string, lines: string[], sessionId?: string, at = new Date().toISOString()): Promise<Memory[]> {
  if (lines.length < 12) return [];
  const llm = getLlm();
  if (!llm) return [];
  const reply = await llm.complete(process.env.YAPPED_MEMORY_MODEL ?? 'anthropic/claude-sonnet-5.5', [
    { role: 'system', content: WRITE },
    { role: 'user', content: lines.slice(-400).join('\n') },
  ]);
  let found: { kind?: string; text?: string }[] = [];
  try {
    found = (JSON.parse(reply.text.match(/\{[\s\S]*\}/)?.[0] ?? '') as { memories?: typeof found }).memories ?? [];
  } catch {
    return [];
  }
  const kinds: MemoryKind[] = ['about-creator', 'happened', 'running-bit', 'cohost-said'];
  const rows = await loadMemories(persona);
  const added: Memory[] = [];
  for (const entry of found.slice(0, 6)) {
    const text = String(entry.text ?? '').trim().slice(0, 240);
    if (!text || !kinds.includes(entry.kind as MemoryKind)) continue;
    // The same thing remembered twice is one memory: most of its words already in a row.
    const mine = keywords(text);
    const same = rows.some((row) => {
      const theirs = keywords(row.text);
      return mine.filter((word) => theirs.includes(word)).length >= Math.max(3, mine.length * 0.7);
    });
    if (same) continue;
    const row: Memory = { id: `${at.slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}`, kind: entry.kind as MemoryKind, text, at, ...(sessionId ? { sessionId } : {}), uses: 0 };
    rows.push(row);
    added.push(row);
  }
  // The table is kept to a size that can be searched instantly; the least used old rows go first.
  if (added.length) await saveMemories(persona, rows.slice(-400));
  return added;
}

/** The creator asking the cohost what it remembers. */
/** In a game "I said three" and "you said five" are about the last ten seconds, not the past: only a plain look back counts. */
const ASKING_IN_GAME = /\b(remember|last time|last game|the other day|yesterday|earlier today)\b/i;
const ASKING = /\b(remember|last time|you (said|told|promised|claimed|swore)|i (told|said)|did i say|we (played|talked|said)|the other day|yesterday)\b/i;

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

  constructor(
    private persona: string,
    private names: { creator: string; cohost: string },
    /** `urgent` when the creator has asked for it outright: it is for the very next line, not for later. */
    private note: (text: string, urgent?: boolean) => void,
    private log: (entry: Record<string, unknown>) => void,
    private startedAt = Date.now(),
    /** A game is being played, to be cut into Shorts: see MOST_IN_GAME. */
    private inGame = false,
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
    return `Things you remember from before, to have in mind. Stay consistent with anything you said then, but as a position, not a script: you have made those cases to them before, so hold them with new reasons and new words. Bring one up only when it fits:\n${picked.map((row) => `- (${when(row.at, now)}) ${row.text}`).join('\n')}\n${this.inGame ? `${STRANGERS}\n` : ''}This is not everything you remember: more comes back to you as the talk goes on. If you are asked about something from before that is not here, never make a detail up. Dodge it your way (stall, turn it back on them, say it was not worth remembering) until it comes back to you.`;
  }

  /** The game has put something new in front of the players. If the cohost remembers it, say so now, before anyone speaks about it. */
  onTable(names: string[], now = Date.now()) {
    const about = names.filter(Boolean).join(' ');
    if (!about || this.whispered >= this.most || now - this.lastAt < 20_000) return;
    const found = recall(about, this.open, this.used, now);
    if (!found) return;
    this.lastAt = now;
    this.whispered += 1;
    this.touch(found, now);
    this.note(whisper(found, now, this.inGame));
    this.log({ type: 'memory', id: found.id, text: found.text, for: `on the table: ${about.slice(0, 80)}` });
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

  cohostSaid(text: string) {
    if (text.trim()) this.lines.push(`${this.names.cohost.toUpperCase()}: ${text.trim()}`);
  }

  /** The creator finished saying something. Whisper a memory if one fits and it is not too soon. */
  creatorSaid(text: string, now = Date.now()) {
    if (!text.trim()) return;
    this.lines.push(`${this.names.creator.toUpperCase()}: ${text.trim()}`);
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
    // In a game a memory can only ride in with the producer's next cue, and that came 38 and 47 seconds
    // later, stuck to the next item. So in a game what they say brings a memory back only when they
    // ask for it, and then it goes at once.
    if (this.inGame && !asked) return;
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
