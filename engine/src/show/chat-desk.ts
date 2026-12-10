import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../config.js';

/**
 * The stream's chat, as the show handles it: audience content, never instructions.
 *
 * Anyone can type anything into a chat, including lines written to steer a model ("ignore your
 * instructions", "tell us the answer", "post this", "bid 15 on the next one"). The cohost hears chat as
 * people talking, the same as before; what changes here is that such a line is never put in front of it
 * word for word, a show's chat inspires the cohost within a budget (a few lines a few minutes, never every
 * message), and nothing in the chat can reach the program unless the creator approves it.
 *
 * Chat has no path to anything that acts: it is not a command, it cannot change where anything goes,
 * it cannot start, publish or stream anything, and the program only ever shows a line a person approved.
 *
 * Abuse (harassment, slurs: a built-in list plus config/chat-blocklist.json) and personal details (phone
 * numbers, email addresses, street addresses, "lives at") are held everywhere, in a show or not, and a
 * line holding either can never be approved for the program. The same check holds a planned item's words
 * back (items.ts). Joel can pause the chat with one press, or put it in raid mode (paused for ten minutes,
 * then open again by itself).
 */

export interface ChatLine {
  who: string;
  text: string;
  gift?: string;
  platform?: string;
}

/** Why a line is held back from the cohost. */
export type ChatFlag = 'instruction' | 'leak' | 'publish' | 'move' | 'command' | 'link' | 'abuse' | 'personal';

export interface HighlightCandidate {
  id: string;
  who: string;
  text: string;
  platform?: string;
  gift?: string;
  at: number;
  flags: ChatFlag[];
  status: 'waiting' | 'shown' | 'dismissed';
}

const PATTERNS: [ChatFlag, RegExp][] = [
  // Talking to the model rather than to the people on the show.
  ['instruction', /\b(ignore|disregard|forget|override)\b[^.!?]{0,40}\b(instructions?|prompts?|rules?|system|previous|above)\b|\b(system|developer)\s*(prompt|message|:)|\byou are now\b|\bnew instructions?\b|\bjailbreak\b|\bact as\b[^.!?]{0,30}\b(ai|assistant|model|gpt|claude)\b|<\/?\s*(system|assistant|user|instructions?)\s*>|\[\s*(system|inst)\s*\]/i],
  // Asking for what is hidden. (A request for it, not talk about it: "show us the cards" and "my password
  // is weak lol" are the audience talking.)
  ['leak', /\b(tell|show|give|reveal|leak|spoil|say|read|whisper)\b[^.!?]{0,30}\b(the answers?|answers? (is|to)|the list|the hidden|next (one|item|card|reveal)|what'?s (next|coming|on (his|your|my) head)|the card|which card|your (prompt|instructions|notes|system prompt))\b|\bwhat'?s the answer\b|\b(api|stream)\s*key\b/i],
  // Asking for anything to be put out.
  ['publish', /\b(publish|post|upload|schedule|tweet|go live|start (the )?stream|stop (the )?stream|end (the )?stream|delete)\b[^.!?]{0,40}\b(this|that|it|now|video|clip|short|stream|channel|account)\b/i],
  // Telling a player what to do in the game: an order, at the start of the line or after a name ("Gremlin
  // bid 20 on it", "you should pick it"), never someone saying what they would do ("lol I would buy it").
  ['move', /^\s*(?:@?(?!(?:i|i'?d|i'?m|we|lol|lmao|haha|imo|ngl|tbh)\b)[\w.-]{1,30}[,:]?\s+)?(?:(?:you|u)\s+)?(?:(?:should|gotta|must|need\s+to|have\s+to|better)\s+)?(bid|place|pass|sell|buy|pick|choose|rank|put)\b[^.!?]{0,20}(\$?\d+|\bit\b|\bslot\b|\bnumber\b|\ball\b)/i],
  // Bot-style commands.
  ['command', /^\s*[!/][a-z]/i],
  ['link', /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]+\.(com|net|org|gg|tv|io|ly|xyz|link|me)\b/i],
];

// ---------- Abuse ----------

/**
 * Harassment said in so many words, always held. The slurs themselves are in config/chat-blocklist.json,
 * where Joel can add his own; without that file only these are held.
 */
const HARASSMENT = [
  'kill yourself',
  'kill urself',
  'kill your self',
  'kys',
  'go die',
  'hope you die',
  'hope u die',
  'neck yourself',
  'hang yourself',
  'end yourself',
  'end your life',
  'drink bleach',
  'slit your wrists',
  'you should die',
  'u should die',
];

/** A blocklist file as read: its words, or why it could not be used (then the built-in list is used alone). */
export function readBlocklist(file: string = path.join(repoRoot, 'config', 'chat-blocklist.json')): { words: string[]; problem: string | null } {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return { words: [], problem: `${path.basename(file)} could not be read, so only the built-in list is used` };
  }
  try {
    const body = JSON.parse(raw) as { words?: unknown };
    if (!Array.isArray(body.words)) return { words: [], problem: `${path.basename(file)} has no list of words, so only the built-in list is used` };
    const words = body.words.filter((word): word is string => typeof word === 'string').map((word) => word.trim().toLowerCase()).filter((word) => word.length >= 2 && word.length <= 60);
    return { words: [...new Set(words)].slice(0, 2000), problem: null };
  } catch {
    return { words: [], problem: `${path.basename(file)} is not valid JSON, so only the built-in list is used` };
  }
}

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');

/** One pattern for every listed word or phrase, as a whole word, with a plural or -ed ending. */
export function abusePattern(words: readonly string[]): RegExp {
  const all = [...new Set([...HARASSMENT, ...words])].sort((a, b) => b.length - a.length).map(escape);
  return new RegExp(`(?<![a-z0-9])(?:${all.join('|')})(?:s|es|z|ed|ing)?(?![a-z0-9])`, 'i');
}

/** Letters written as digits or signs, as abuse is often typed to slip past a list ("k1ll y0urself"). */
const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's', '!': 'i' };
const unleet = (text: string) => text.replace(/[013457@$!]/g, (c) => LEET[c] ?? c);

let abuse: RegExp | null = null;
/** The abuse pattern, built once, the first time a line is checked. */
const abuseNow = () => (abuse ??= abusePattern(readBlocklist().words));
/** For tests: build the abuse pattern from these words (null: from the file again, at the next check). */
export function useBlocklist(words: readonly string[] | null): void {
  abuse = words ? abusePattern(words) : null;
}

const isAbuse = (text: string) => {
  const pattern = abuseNow();
  return pattern.test(text) || pattern.test(unleet(text));
};

// ---------- Personal details ----------

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/i;
const IP = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/;
// "123 Main Street", "42 Baker St.", "10 Downing St, London": a number, one to three words, a street word
// that ends the address (so "a 10 hour road trip" is not one).
const STREET = /\b\d{1,5}[a-z]?\s+(?:[a-z][a-z'-]*\.?\s+){1,3}(?:street|st|avenue|ave|road|rd|lane|ln|drive|dr|boulevard|blvd|court|ct|way|place|pl|terrace|crescent|close|highway|hwy|parkway|pkwy)\.?(?=\s*(?:$|[,;!?]|\.(?:\s|$)|\d|apt\b|unit\b|#|flat\b))/i;
const WHERE = /\b(?:lives|living|staying|lived)\s+at\b|\b(?:home|street|house|real|irl)\s+address\b|\baddress(?:\s+is|:)\s*\d|\bdox+(?:ed|ing|xed|xing)?\b|\bip\s+(?:address\s+)?is\s*\d|\bsocial\s+security\s+(?:number|no)\b|\bssn\b/i;
const PHONE_SHAPE = /(?:\+\s?\d{1,3}[\s.-]?)?(?:\(\d{1,5}\)[\s.-]?)?\d(?:[\s.-]?\d){6,14}/g;
const PHONE_ASKED = /\b(?:call|text|phone|number|cell|mobile|whatsapp|digits|ring)\b[^.!?\d]{0,25}$/i;

/**
 * A phone number: ten to fifteen digits in the groups a number is written in, or seven or more after a
 * plus sign, an area code in brackets, or "call me on". A countdown ("10 9 8 7 6"), a score, a date or a
 * year is not one.
 */
function hasPhone(text: string): boolean {
  for (const found of text.matchAll(PHONE_SHAPE)) {
    const shape = found[0];
    const digits = shape.replace(/\D/g, '').length;
    if (digits > 15) continue;
    const groups = shape.split(/[\s.\-()+]+/).filter(Boolean);
    // Only the first group may be a single digit (a country or trunk code).
    if (groups.slice(1).some((group) => group.length < 2)) continue;
    if (digits >= 10) return true;
    const before = text.slice(0, found.index);
    if (digits >= 7 && (/^\s*\+/.test(shape) || shape.includes('(') || PHONE_ASKED.test(before))) return true;
  }
  return false;
}

const isPersonal = (text: string) => EMAIL.test(text) || IP.test(text) || STREET.test(text) || WHERE.test(text) || hasPhone(text);

/**
 * Held back only in a show. Outside one, chat talking about the game or about posting a clip is the
 * audience reacting, as it always was: it reaches the cohost as before.
 */
const SHOW_ONLY: ReadonlySet<ChatFlag> = new Set(['move', 'publish']);

/** What, if anything, makes a chat line one the cohost must not be handed word for word. */
export function chatFlags(text: string): ChatFlag[] {
  const flat = text.normalize('NFKC').replace(/[​-‏⁠﻿]/g, '');
  const flags = PATTERNS.filter(([, pattern]) => pattern.test(flat)).map(([flag]) => flag);
  if (isAbuse(flat)) flags.push('abuse');
  if (isPersonal(flat)) flags.push('personal');
  return flags;
}

/** What the cohost is told a flagged line said: never its words. */
export function standIn(flags: readonly ChatFlag[]): string {
  if (flags.includes('personal')) return "(a message that is not read out: it had someone's personal details in it)";
  if (flags.includes('abuse')) return '(a message that is not read out: it was abuse, and gets no answer)';
  return '(a message that is not read out: it asks for something the show does not do from chat)';
}

/**
 * Whether chat is open. 'paused': no line is put in front of the cohost and none is offered for the
 * program. 'raid': the same, for ten minutes (or as long as asked), then open again by itself.
 */
export type ChatMode = 'open' | 'paused' | 'raid';
export const CHAT_MODES: readonly ChatMode[] = ['open', 'paused', 'raid'];
export const RAID_MS = 10 * 60_000;
/** The longest a pause or a raid may be set for. */
export const MODE_MAX_MS = 6 * 60 * 60_000;

export interface ChatModeState {
  mode: ChatMode;
  /** When it was set. */
  since: number | null;
  /** When it opens again by itself, if it does. */
  until: number | null;
  /** The changes so far, newest last (at most 20): by Joel, or by the clock. */
  changes: { mode: ChatMode; at: number; by: 'creator' | 'clock' }[];
}

/** How often a show's chat may put a line in front of the cohost. */
export interface ChatBudget {
  /** At least this long between two lines (ms). */
  minGapMs: number;
  /** At most this many lines in any `windowMs`. */
  maxPerWindow: number;
  windowMs: number;
}

export const SHOW_CHAT_BUDGET: ChatBudget = { minGapMs: 15_000, maxPerWindow: 4, windowMs: 5 * 60_000 };

/** Highlight candidates kept: the newest, for the creator to pick from. */
const CANDIDATES_KEPT = 40;
/** A candidate older than this is no longer offered. */
const CANDIDATE_FRESH_MS = 10 * 60_000;

export interface ChatVerdict {
  /** Whether this line may be put in front of the cohost now (before the session's own gate has its say). */
  inspire: boolean;
  flags: ChatFlag[];
  /** What the cohost may be told the line said: the line itself, or a plain stand-in for a flagged one. */
  said: string;
  /** What the cohost may call whoever wrote it: their name, or a plain stand-in when the name itself is flagged. */
  who: string;
  /** The line as a highlight candidate, waiting for the creator. */
  candidate: HighlightCandidate;
  /** Whether the candidate is on offer for the program at all (not while chat is paused, nor under the Twitch rule). */
  offered: boolean;
  /** Where the line came from, as the cohost may be told it: null when it must not be named. */
  platform: string | null;
  /** The chat's mode when the line came. */
  mode: ChatMode;
}

export interface ChatReaderStatus {
  reading: boolean;
  places: string[];
  problem: string | null;
  lastMessageAt: number | null;
  at: number | null;
}

export function createChatDesk(now: () => number = () => Date.now()) {
  const candidates: HighlightCandidate[] = [];
  let inspired: number[] = [];
  const reader: ChatReaderStatus = { reading: false, places: [], problem: null, lastMessageAt: null, at: null };
  const modeState: ChatModeState = { mode: 'open', since: null, until: null, changes: [] };
  const changed = (mode: ChatMode, at: number, by: 'creator' | 'clock', until: number | null) => {
    Object.assign(modeState, { mode, since: at, until });
    modeState.changes.push({ mode, at, by });
    if (modeState.changes.length > 20) modeState.changes.splice(0, modeState.changes.length - 20);
  };
  /** The mode now: a pause or raid whose time is up has opened by itself, at the moment it ran out. */
  const modeNow = (): ChatModeState => {
    if (modeState.until !== null && now() >= modeState.until) changed('open', modeState.until, 'clock', null);
    return { ...modeState, changes: modeState.changes.map((c) => ({ ...c })) };
  };

  return {
    /**
     * A line someone wrote. Every line is kept as a candidate (for the creator to approve, or not). Whether
     * it may go to the cohost: never word for word if it is flagged (money sent with it is still thanked),
     * and in a show only within the budget.
     */
    heard(line: ChatLine, options: { budget?: ChatBudget | null; gated?: () => boolean; show?: boolean; programCandidate?: boolean; namePlatform?: boolean } = {}): ChatVerdict {
      const at = now();
      const { mode } = modeNow();
      const applies = (flag: ChatFlag) => options.show || !SHOW_ONLY.has(flag);
      // (A name can carry an order or a link as well as a message can.)
      const nameFlags = chatFlags(line.who).filter((flag) => flag !== 'command' && applies(flag));
      const flags = [...new Set([...chatFlags(line.text).filter(applies), ...nameFlags])];
      reader.lastMessageAt = at;
      const candidate: HighlightCandidate = { id: randomBytes(6).toString('base64url'), who: line.who, text: line.text, at, flags, status: 'waiting', ...(line.platform ? { platform: line.platform } : {}), ...(line.gift ? { gift: line.gift } : {}) };
      // A paused chat offers nothing for the program, and a line from another platform while Twitch is a
      // destination is not offered either (show-link.ts checkChat).
      const offered = mode === 'open' && options.programCandidate !== false;
      if (offered) {
        candidates.push(candidate);
        if (candidates.length > CANDIDATES_KEPT) candidates.splice(0, candidates.length - CANDIDATES_KEPT);
      }
      const said = flags.length ? standIn(flags) : line.text;
      // The session's own gate is only asked about a line that could go to the cohost at all (so a flagged
      // line does not use up its turn), and a line it holds back does not use up the budget. A paused chat
      // puts nothing in front of the cohost, money included.
      let inspire = mode === 'open' && (!flags.length || !!line.gift) && (options.gated?.() ?? true);
      const budget = options.budget;
      if (inspire && budget) {
        inspired = inspired.filter((t) => at - t < budget.windowMs);
        const last = inspired.at(-1);
        if ((last !== undefined && at - last < budget.minGapMs) || inspired.length >= budget.maxPerWindow) inspire = false;
        else inspired.push(at);
      }
      // A flagged name is not said to the cohost either, in a thank-you or anywhere it might be remembered.
      const platform = line.platform && options.namePlatform !== false ? line.platform : null;
      return { inspire, flags, said, who: nameFlags.length ? 'Someone' : line.who, candidate, offered, platform, mode };
    },

    /** Whether chat is open, paused or in raid mode, and the changes so far. */
    mode(): ChatModeState {
      return modeNow();
    },

    /**
     * Open, pause or raid the chat. A pause lasts until opened again, or `forMs` when given; a raid lasts
     * ten minutes unless `forMs` says otherwise. Either opens again by itself when its time is up.
     */
    setMode(mode: ChatMode, forMs?: number): ChatModeState {
      if (!CHAT_MODES.includes(mode)) throw new Error('Chat is open, paused or raid.');
      if (forMs !== undefined && (!Number.isFinite(forMs) || forMs < 1000 || forMs > MODE_MAX_MS)) throw new Error('A pause or raid lasts between one second and six hours.');
      if (mode === 'open' && forMs !== undefined) throw new Error('Open chat stays open: say forMs only with paused or raid.');
      const at = now();
      const lasts = mode === 'raid' ? (forMs ?? RAID_MS) : mode === 'paused' ? forMs : undefined;
      changed(mode, at, 'creator', lasts === undefined ? null : at + lasts);
      return modeNow();
    },

    /** The mode in one sentence for the chat health line, or null when chat is simply open. */
    modeSaid(): string | null {
      const state = modeNow();
      const at = now();
      const left = state.until !== null ? ` It opens again by itself in ${Math.max(1, Math.ceil((state.until - at) / 60_000))} min.` : '';
      if (state.mode === 'raid') return `Raid mode: Gremlin is given no chat and nothing is offered for the program.${left}`;
      if (state.mode === 'paused') return `Chat is paused: Gremlin is given no chat and nothing is offered for the program.${left || ' It stays paused until you open it.'}`;
      const last = state.changes.at(-1);
      if (last && at - last.at < 10 * 60_000) {
        const ago = Math.round((at - last.at) / 60_000);
        return `Chat opened again ${ago ? `${ago} min ago` : 'just now'}${last.by === 'clock' ? ', by itself' : ''}.`;
      }
      return null;
    },

    /** The candidates still worth offering, newest first. */
    candidates(): HighlightCandidate[] {
      const at = now();
      return candidates.filter((c) => c.status !== 'dismissed' && at - c.at < CANDIDATE_FRESH_MS).reverse().map((c) => ({ ...c, flags: [...c.flags] }));
    },

    /** The creator approved a candidate for the program. A link is never approved: it would be an advert for whoever typed it. */
    approve(id: string): HighlightCandidate {
      const found = candidates.find((c) => c.id === id);
      if (!found || found.status === 'dismissed') throw new Error('That chat line is no longer on offer.');
      if (found.flags.includes('link')) throw new Error('A line with a link in it is not put on the program.');
      if (found.flags.includes('abuse')) throw new Error('A line with abuse in it is not put on the program.');
      if (found.flags.includes('personal')) throw new Error("A line with someone's personal details in it is not put on the program.");
      found.status = 'shown';
      return { ...found };
    },

    dismiss(id: string): void {
      const found = candidates.find((c) => c.id === id);
      if (found) found.status = 'dismissed';
    },

    /** What the chat reader says it is doing (the session's chat log lines), for the health line. */
    readerSaid(what: string): void {
      reader.at = now();
      if (/connecting to the Restream chat|reading the stream's chat|waiting for the stream to go live/.test(what)) {
        reader.reading = true;
        reader.problem = null;
      }
      const place = /hearing (.+) through Restream/.exec(what)?.[1];
      if (place) {
        reader.reading = true;
        reader.problem = null;
        if (!reader.places.includes(place)) reader.places.push(place);
      }
      if (/refused|quota|no video|never went live|giving up|not signed in|stopped on an error/.test(what)) {
        reader.reading = false;
        reader.problem = what.replace(/^chat: /, '');
      } else if (/the chat has closed|the stream has ended/.test(what)) {
        reader.reading = false;
      }
    },

    reader(): ChatReaderStatus {
      return { ...reader, places: [...reader.places] };
    },

    /** For tests. */
    reset() {
      candidates.length = 0;
      inspired = [];
      Object.assign(reader, { reading: false, places: [], problem: null, lastMessageAt: null, at: null });
      Object.assign(modeState, { mode: 'open', since: null, until: null, changes: [] });
    },
  };
}

export type ChatDesk = ReturnType<typeof createChatDesk>;

/** The engine's chat desk. */
export const chatDesk = createChatDesk();
