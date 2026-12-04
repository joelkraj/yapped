import type { Deck, KnowledgeLevel } from '@yapped/shared';
import { bearsMark, categoryMarks, thingMarks } from '../cohost/memory.js';

/**
 * Who may be told what about a deck before and during a round.
 *
 * The producer sees the whole prepared deck. A performer at 'blind' or 'outline' may know the rules and
 * the premise as the studio already shows it, and nothing that is dealt: no item, no hidden category
 * (a mystery draft's goal), no answer (a secret number, a top ten's lists). 'coached' and 'scripted'
 * may be told anything. Every text meant for a performer is checked here, whoever wrote it: the plain
 * fallback, a model, or Joel editing a brief.
 *
 * Matching is the memory desk's (cohost/memory.ts): a name is known by its distinctive words as well as
 * whole, so "the samurai one" gives away "A samurai sword". It errs on the side of calling something a
 * leak: a sentence lost from a briefing costs little, a spoiled blind round cannot be recorded again.
 */

/** What a text gave away, without naming it: the reason is shown to someone who must not learn it. */
export interface Leak {
  kind: 'item' | 'category' | 'answer' | 'list';
  /** The item it named, for the producer's own view only. */
  id?: string;
}

/** Levels that may be told what a round deals. */
export const mayKnowItems = (level: KnowledgeLevel) => level === 'coached' || level === 'scripted';

const norm = (text: string) => ` ${text.toLowerCase().replace(/['’]s\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;

/** Whether the deck keeps its category from both players (a mystery draft). */
export const hidesCategory = (deck: Deck) => deck.format === 'blind-auction' && deck.secret === true;

/**
 * The deck's title as the performers are shown it. A mystery draft's own title can name its category,
 * so it goes by the same name the studio gives it (game/decks.ts summarise).
 */
export const shownTitle = (deck: Deck) => (hidesCategory(deck) ? `Mystery draft ${deck.id.split('-').at(-1)}` : deck.title);

/** What a performer already knows from the studio and the rules: words in these are not a leak. */
export function publicPhrases(deck: Deck): string[] {
  const out = [shownTitle(deck)];
  switch (deck.format) {
    case 'blind-ranking':
      out.push(deck.topic);
      break;
    case 'blind-auction':
      if (!deck.secret) out.push(deck.goal, deck.noun ?? '');
      break;
    case 'who-am-i':
    case 'scale-battle':
    case 'guess-number':
      out.push(deck.noun);
      break;
    case 'top-ten':
      break;
  }
  return out.filter((phrase) => phrase.trim());
}

interface Sealed {
  kind: Leak['kind'];
  id?: string;
  phrases: string[];
  marks: string[][];
}

/** Everything a blind performer must not be told about this deck, each with how it would be recognised. */
function sealedOf(deck: Deck): { sealed: Sealed[]; numbers: number[] } {
  const known = publicPhrases(deck).join(' ');
  // A word of the public premise is no secret: "Grand Theft Auto" in a ranking of GTA games.
  const distinct = (marks: string[][]) => marks.filter((mark) => !bearsMark(known, [mark]));
  const sealed: Sealed[] = deck.items.map((item) => ({
    kind: 'item',
    id: item.id,
    phrases: [item.name, ...(item.aliases ?? [])],
    marks: distinct(thingMarks(item.name)),
  }));
  if (hidesCategory(deck) && deck.format === 'blind-auction') {
    sealed.push({ kind: 'category', phrases: [deck.goal, deck.noun ?? '', deck.title].filter(Boolean), marks: distinct([...categoryMarks(deck.goal), ...(deck.noun ? categoryMarks(deck.noun) : [])]) });
  }
  if (deck.format === 'top-ten') {
    for (const list of deck.lists) sealed.push({ kind: 'list', phrases: [list], marks: distinct(categoryMarks(list)) });
  }
  const numbers = deck.format === 'guess-number' ? deck.items.map((item) => item.value).filter((value): value is number => typeof value === 'number') : [];
  return { sealed, numbers };
}

/** Numbers as they are written in a text: "42,000", "42k", "$1.5m". */
function numbersIn(text: string): number[] {
  const out: number[] = [];
  for (const match of text.toLowerCase().matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k|m|thousand|million)?\b/g)) {
    const base = Number(match[1]!.replace(/,/g, ''));
    if (!Number.isFinite(base)) continue;
    const times = match[2] === 'k' || match[2] === 'thousand' ? 1000 : match[2] === 'm' || match[2] === 'million' ? 1_000_000 : 1;
    out.push(base * times);
  }
  return out;
}

/**
 * What this text gives away to a performer at this level, or nothing. 'coached' and 'scripted' may be
 * told everything, so nothing is a leak to them.
 */
export function leaksIn(text: string, deck: Deck, level: KnowledgeLevel): Leak[] {
  if (mayKnowItems(level) || !text.trim()) return [];
  const { sealed, numbers } = sealedOf(deck);
  // The public premise is taken out first, so an item whose name is inside it ("Grand Theft Auto" in
  // "a ranking of Grand Theft Auto games") is not found in it.
  let rest = norm(text);
  for (const phrase of publicPhrases(deck).map(norm).sort((a, b) => b.length - a.length)) if (phrase.trim()) rest = rest.split(phrase).join('  ');
  const leaks: Leak[] = [];
  for (const secret of sealed) {
    const named = secret.phrases.some((phrase) => {
      const said = norm(phrase);
      return said.trim().length >= 2 && rest.includes(said);
    });
    if (named || (secret.marks.length && bearsMark(rest, secret.marks))) leaks.push({ kind: secret.kind, ...(secret.id ? { id: secret.id } : {}) });
  }
  if (numbers.length && numbersIn(text).some((n) => numbers.includes(n))) leaks.push({ kind: 'answer' });
  return leaks;
}

/** The sentences of a text that give nothing away to this level, joined again. */
export function withinKnowledge(text: string, deck: Deck, level: KnowledgeLevel): string {
  if (mayKnowItems(level)) return text.trim();
  return (text.match(/[^.!?\n]+[.!?]*/g) ?? [])
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !leaksIn(sentence, deck, level).length)
    .join(' ');
}

/** A leak described for someone who must not learn what it was. */
export function describeLeak(leak: Leak): string {
  return leak.kind === 'item' ? 'an item' : leak.kind === 'category' ? 'the hidden category' : leak.kind === 'list' ? 'a hidden list' : 'an answer';
}
