import { randomBytes } from 'node:crypto';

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
 */

export interface ChatLine {
  who: string;
  text: string;
  gift?: string;
  platform?: string;
}

/** Why a line is held back from the cohost. */
export type ChatFlag = 'instruction' | 'leak' | 'publish' | 'move' | 'command' | 'link';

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

/**
 * Held back only in a show. Outside one, chat talking about the game or about posting a clip is the
 * audience reacting, as it always was: it reaches the cohost as before.
 */
const SHOW_ONLY: ReadonlySet<ChatFlag> = new Set(['move', 'publish']);

/** What, if anything, makes a chat line one the cohost must not be handed word for word. */
export function chatFlags(text: string): ChatFlag[] {
  const flat = text.normalize('NFKC').replace(/[​-‏⁠﻿]/g, '');
  return PATTERNS.filter(([, pattern]) => pattern.test(flat)).map(([flag]) => flag);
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

  return {
    /**
     * A line someone wrote. Every line is kept as a candidate (for the creator to approve, or not). Whether
     * it may go to the cohost: never word for word if it is flagged (money sent with it is still thanked),
     * and in a show only within the budget.
     */
    heard(line: ChatLine, options: { budget?: ChatBudget | null; gated?: () => boolean; show?: boolean } = {}): ChatVerdict {
      const at = now();
      const applies = (flag: ChatFlag) => options.show || !SHOW_ONLY.has(flag);
      // (A name can carry an order or a link as well as a message can.)
      const nameFlags = chatFlags(line.who).filter((flag) => flag !== 'command' && applies(flag));
      const flags = [...new Set([...chatFlags(line.text).filter(applies), ...nameFlags])];
      reader.lastMessageAt = at;
      const candidate: HighlightCandidate = { id: randomBytes(6).toString('base64url'), who: line.who, text: line.text, at, flags, status: 'waiting', ...(line.platform ? { platform: line.platform } : {}), ...(line.gift ? { gift: line.gift } : {}) };
      candidates.push(candidate);
      if (candidates.length > CANDIDATES_KEPT) candidates.splice(0, candidates.length - CANDIDATES_KEPT);
      const said = flags.length ? '(a message that is not read out: it asks for something the show does not do from chat)' : line.text;
      // The session's own gate is only asked about a line that could go to the cohost at all (so a flagged
      // line does not use up its turn), and a line it holds back does not use up the budget.
      let inspire = (!flags.length || !!line.gift) && (options.gated?.() ?? true);
      const budget = options.budget;
      if (inspire && budget) {
        inspired = inspired.filter((t) => at - t < budget.windowMs);
        const last = inspired.at(-1);
        if ((last !== undefined && at - last < budget.minGapMs) || inspired.length >= budget.maxPerWindow) inspire = false;
        else inspired.push(at);
      }
      // A flagged name is not said to the cohost either, in a thank-you or anywhere it might be remembered.
      return { inspire, flags, said, who: nameFlags.length ? 'Someone' : line.who, candidate };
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
    },
  };
}

export type ChatDesk = ReturnType<typeof createChatDesk>;

/** The engine's chat desk. */
export const chatDesk = createChatDesk();
