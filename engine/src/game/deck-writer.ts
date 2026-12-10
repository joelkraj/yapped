import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, DeckSummary, GameFormat, GameItem } from '@yapped/shared';
import { lookUp, type LookedUp } from '../trends.js';
import { UserError } from '../http-util.js';
import { getLlm } from '../llm/llm.js';
import { check, decksDir, summarise } from './decks.js';
import { addPictures } from './pictures.js';

/** Writing a deck is a one-off job where the quality of the list is the whole point, so it gets a strong model. */
export const DECK_MODEL = 'anthropic/claude-sonnet-5.5';
const MODEL = DECK_MODEL;

export interface DeckRequest {
  format: GameFormat;
  /** What the game is about, in the creator's words: "basketball", "doomsday bunker". May be empty for a secret draft. */
  theme?: string;
  /** Blind auction only: keep the category from both players. The writer then picks or sharpens it itself. */
  secret?: boolean;
  /** What is new about the theme that the writer cannot know: a topic of this week, with the names in it. */
  notes?: string;
}

const COMMON = [
  'You write the deck for a two-player party game that is recorded for a YouTube Short. Two friends play it out loud: a human creator and an AI cohost who badly wants to win. The deck is the list of things the game is played with.',
  'What makes these videos work is the arguing, so every list needs things people have strong, different opinions about, and a few that are funny to get stuck with.',
  'Rules for every item:',
  '- "name" is how a person says it out loud: short, no brackets, no explanations. Everyone watching must know what it is without being told.',
  '- "blurb" is one plain line of eight words or fewer saying what it is, for a player who blanks on the name.',
  '- "aliases" are the other ways people say the name ("Spidey", "Peter Parker"). Leave it out when there are none.',
  '- No two items that are the same thing, and none that are so alike they would be confused when heard.',
  '- Nothing that would get a video pulled or demonetised: no sexual content, no slurs, no real tragedies, no real criminals or their victims, no private people.',
  'Reply with one JSON object and nothing else: no code fence, no comment.',
].join('\n');

const item = '{"name": "...", "blurb": "...", "aliases": ["..."]}';

/** What the writer is asked for, per format. The settings that are not a matter of taste are fixed afterwards in code. */
function brief(req: DeckRequest): string {
  const theme = req.theme?.trim();
  switch (req.format) {
    case 'blind-auction':
      if (req.secret) {
        return [
          'GAME: a mystery draft. The two players each get $20 and four slots, and bid on eight things read out one at a time. Neither of them is told what the lineup is FOR until the end; the viewers see the category on screen the whole time. The laugh is the reveal: one player finds out their expensive lineup is a disaster for the category.',
          theme ? `The creator asked for something around: "${theme}". They must not be able to guess the exact category from that, so pick a specific, unexpected angle on it.` : 'Nobody has chosen a theme. Invent the category yourself: something specific and a little absurd.',
          'Good categories: "role models", "weapons for a fight to the death", "holidays", "things to bring to a first date", "roommates", "people to be stuck in a lift with".',
          'Write TEN items. The players only hear the names, so:',
          '- Half should be great for the category and half terrible for it, so the two lineups can end up wildly unequal.',
          '- The terrible ones must sound appealing when heard with no context (famous, strong, expensive, cool), and at least two of the great ones should sound unimpressive. That is how a player talks themselves into the wrong lineup.',
          '- No name may contain a word from the category, and the list as a whole must fit several possible categories, so they argue about what it is.',
          `JSON shape: {"goal": "the category, as it is said after 'The category was:'", "items": [${item}, ...]}`,
        ].join('\n');
      }
      return [
        'GAME: an auction draft. The two players each get $20 and four slots, and bid on eight things read out one at a time to build a lineup. The viewers decide whose lineup is better.',
        `THEME: "${theme}".`,
        'Write TEN items: two or three everyone will fight over, four or five solid ones, and two or three joke picks that are funny to get stuck with or to pay too much for.',
        `JSON shape: {"title": "Build your ... (six words or fewer)", "goal": "what the lineup is for, finishing the sentence 'build ...', e.g. 'the Marvel team that would win a fight against the other lineup'", "items": [${item}, ...]}`,
      ].join('\n');
    case 'who-am-i':
      return [
        'GAME: Who Am I. Each player has a card on their head that only the other can see, and asks yes-or-no questions to work out what it is.',
        `THEME: "${theme}".`,
        'Write FOURTEEN cards that are all the same kind of thing, each one famous enough that both players certainly know it, and different enough from the others that yes-or-no questions can tell them apart. Give every card its aliases: a guess only counts if the name is recognised.',
        'Also write TEN opening questions that suit any card in the deck and split it roughly in half, in the first person, seven words or fewer ("Am I a villain?").',
        `JSON shape: {"noun": "what every card is, singular, as in 'Guess your ...'", "openers": ["Am I ...?", ...], "items": [${item}, ...]}`,
      ].join('\n');
    case 'scale-battle':
      return [
        'GAME: the Guessing Scale Battle. Each player has a secret thing. They take turns naming things, and the other rates each from 0 to 100 for how close it is to their secret. The first to name the other\'s secret wins.',
        `THEME: "${theme}".`,
        'Write TWELVE secrets, all the same kind of thing, spread right across the category so that the ratings mean something (for food: different cuisines, sweet and savoury, hot and cold). Each must be a specific, everyday thing a player could plausibly land on by name, not a brand-new or obscure one. Give every one its aliases: a guess only counts if the name is recognised.',
        `JSON shape: {"noun": "what every secret is, singular: 'food', 'animal', 'NBA player'", "items": [${item}, ...]}`,
      ].join('\n');
    case 'guess-number':
      return [
        'GAME: Guess the Number. Each player is given a secret number of the same kind (an age, a yearly salary, a price). They ask each other what life is like at that number, then close in on it. The first to say the other\'s exact number wins.',
        `THEME: "${theme}".`,
        'Write EIGHT secret numbers. The comedy is the spread: a couple should be ordinary, and the rest absurdly small or absurdly large (an age of 4 and an age of 125; a salary of $5 and of $40 million). Use round numbers a person could actually arrive at by guessing.',
        'Also write EIGHT questions about life at that number that make the answer funny and never ask for the number itself ("What car would you drive on this salary?" "How many five-year-olds could you beat in a fight at this age?").',
        '"name" is the number as it is shown and said ("$42k", "125"); "value" is the plain number (42000, 125). No blurbs and no aliases in this game.',
        'JSON shape: {"noun": "what the number is, singular: \'age\', \'salary\'", "questions": ["...?", ...], "items": [{"name": "$42k", "value": 42000}, ...]}',
      ].join('\n');
    case 'top-ten':
      return [
        'GAME: Guess the Top 10. A player is told what a top ten list is OF and has to name the ten things on it. Each one they get goes up at its place; each wrong name is a miss.',
        `THEME: "${theme}".`,
        'Write FOUR different top ten lists around that theme. Each list must be one a person can reason their way towards: a real, checkable ranking by one plain measure (most sold, biggest, most watched, most followed, oldest, most valuable), where most people would get five or six and fight over the rest. Not a matter of taste ("best"), and not one where all ten are obvious.',
        'Each list is TEN entries, first place first, in the true order by that measure as well as you know it. If you are not sure of the order past the first few, pick a different list: a wrong list is worse than a dull one. No ties, no entry twice.',
        'Give every entry its aliases (short names, nicknames, common misspellings as they would be heard): a guess only counts if the name is recognised. No blurbs.',
        `JSON shape: {"title": "Guess the top 10: ... (six words or fewer)", "lists": [{"of": "what it is a list of, as said after 'Guess the top ten': 'best-selling video game consoles of all time'", "items": [${item}, ... ten of them]}, ... four lists]}`,
      ].join('\n');
    case 'blind-ranking':
      return [
        'GAME: a blind ranking. Five things are read out one at a time, and each player has to lock every one into a rank from 1 to 5 on their own board before the next is known. Nothing can be moved afterwards.',
        `THEME: "${theme}".`,
        'Write TEN items (five are dealt each game): two that are obviously top, two that are obviously bottom, and six that people genuinely disagree about. The trap of the game is using a top rank too early, so the list needs real range.',
        `JSON shape: {"topic": "what is being ranked and which way, as it is said: 'fast food chains, best to worst'", "items": [${item}, ...]}`,
      ].join('\n');
  }
}

/** What a search of the web brought back about the theme: the writer builds from it, not from memory. */
export const looked = (found: LookedUp | null) =>
  found && found.things.length
    ? `

LOOKED UP ON THE WEB TODAY. Trust this over your own memory, which stops about a year back.${found.news ? `\nWhat has happened: ${found.news}` : ''}
Real things for this theme, with true facts about each:
${found.things.map((thing) => `- ${thing.name}${thing.facts.length ? `: ${thing.facts.join('; ')}` : ''}`).join('\n')}
Build the deck from these names where they fit the theme, spelt exactly as given, and take each one's description from its facts. You may add older things you are certain of. Never invent a name, or a detail about anything on this list.`
    : '';

const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** The facts that were looked up go with the items they are about, and the news with the deck. */
export function withFacts(deck: Deck, found: LookedUp | null): Deck {
  if (!found) return deck;
  for (const item of deck.items) {
    const names = [item.name, ...(item.aliases ?? [])].map(plain);
    const thing = found.things.find((entry) => names.includes(plain(entry.name)));
    if (thing?.facts.length) item.facts = thing.facts;
  }
  if (found.news && (deck.format === 'blind-ranking' || deck.format === 'blind-auction')) deck.news = found.news;
  return deck;
}

/** A topic of this week is newer than the writer knows: it is told, and told to use it. */
export const news = (notes?: string) =>
  notes
    ? `

THIS GAME RIDES SOMETHING NEW, from this week, which you may not know about. Trust this over your own memory:
${notes}
The new thing itself must be in the deck by its exact name, next to the famous older things it is being compared with, so a viewer who has only heard of it can still take a side. Use only names given here or that you are certain of: never invent a detail about something new. Add one more field to the JSON: "new": the exact names of the one or two items that ARE the new thing.`
    : '';

const slug = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const titled = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** The writer's items, cleaned up: an id each, no duplicates, nothing but the fields the game uses. */
function cleanItems(raw: unknown, numbers: boolean): GameItem[] {
  const seen = new Set<string>();
  const out: GameItem[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    const name = text((entry as GameItem)?.name, 60);
    const id = slug(name);
    if (!name || !id || seen.has(id)) continue;
    seen.add(id);
    const blurb = text((entry as GameItem).blurb, 90);
    const aliases = (Array.isArray((entry as GameItem).aliases) ? (entry as GameItem).aliases! : []).map((alias) => text(alias, 60)).filter((alias) => alias && slug(alias) !== id);
    const value = Number((entry as GameItem).value);
    if (numbers && !Number.isFinite(value)) continue;
    out.push({ id, name, ...(blurb && !numbers ? { blurb } : {}), ...(aliases.length && !numbers ? { aliases: aliases.slice(0, 5) } : {}), ...(numbers ? { value } : {}) });
  }
  return out;
}

/**
 * The first whole JSON object in a reply. A writer sometimes adds a note, or a second object, after the
 * deck ("Every Spider-Man movie" failed twice that way): from the first "{" to the last "}" is then not JSON.
 */
export function firstObject(reply: string): string | null {
  const start = reply.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < reply.length; i++) {
    const c = reply[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return reply.slice(start, i + 1);
  }
  return reply.match(/\{[\s\S]*\}/)?.[0] ?? null;
}

/** Turn the writer's reply into a deck, with the fixed settings for its format. Throws if it is not usable. */
export function assemble(req: DeckRequest, reply: string, id: string): Deck {
  const json = firstObject(reply);
  if (!json) throw new UserError('The deck came back in the wrong shape.', 502);
  const raw = JSON.parse(json) as Record<string, unknown>;
  const theme = text(req.theme, 60);
  const strings = (value: unknown, max: number) => (Array.isArray(value) ? value.map((entry) => text(entry, max)).filter(Boolean) : []);
  let deck: Deck;
  switch (req.format) {
    case 'blind-auction':
      deck = {
        id,
        title: req.secret ? 'Mystery $20 draft' : text(raw.title, 60) || `Build your ${theme} lineup`,
        format: 'blind-auction',
        goal: text(raw.goal, 140),
        budget: 20,
        slots: 4,
        itemsPerGame: 8,
        style: 'draft',
        ...(req.secret ? { secret: true } : {}),
        items: cleanItems(raw.items, false),
      };
      if (deck.items.length < 8) throw new UserError('The deck came back with too few items.', 502);
      break;
    case 'who-am-i': {
      const noun = text(raw.noun, 40) || theme;
      deck = { id, title: `Guess your ${noun}`, format: 'who-am-i', noun, rounds: 3, openers: strings(raw.openers, 60).slice(0, 12), items: cleanItems(raw.items, false) };
      if (deck.items.length < 6) throw new UserError('The deck came back with too few cards.', 502);
      break;
    }
    case 'scale-battle': {
      const noun = text(raw.noun, 40) || theme;
      deck = { id, title: `Guessing scale battle: ${noun}`, format: 'scale-battle', noun, rounds: 2, items: cleanItems(raw.items, false) };
      if (deck.items.length < 4) throw new UserError('The deck came back with too few secrets.', 502);
      break;
    }
    case 'guess-number': {
      const noun = text(raw.noun, 40) || theme;
      deck = { id, title: `Guess the ${noun}`, format: 'guess-number', noun, rounds: 2, questions: strings(raw.questions, 120).slice(0, 10), items: cleanItems(raw.items, true) };
      if (deck.items.length < 4) throw new UserError('The deck came back with too few numbers.', 502);
      break;
    }
    case 'top-ten': {
      // Only whole lists of ten are kept: a list that came back short would be dealt as nine and a stranger.
      const whole = (Array.isArray(raw.lists) ? (raw.lists as Record<string, unknown>[]) : []).map((list) => ({ of: text(list?.of, 100), items: cleanItems(list?.items, false).slice(0, 10) })).filter((list) => list.of && list.items.length === 10);
      if (whole.length < 2) throw new UserError('The deck came back with too few whole lists.', 502);
      // Ids are only unique within a list as they come back; across lists the same thing can turn up twice.
      deck = { id, title: text(raw.title, 60) || `Guess the top 10: ${theme}`, format: 'top-ten', lists: whole.map((list) => list.of), size: 10, items: whole.flatMap((list, n) => list.items.map((entry) => ({ ...entry, id: `${n + 1}-${entry.id}` }))) };
      break;
    }
    case 'blind-ranking': {
      const topic = text(raw.topic, 100) || theme;
      deck = { id, title: `Blind ranking: ${titled(topic.split(',')[0]!)}`, format: 'blind-ranking', topic, slots: 5, items: cleanItems(raw.items, false) };
      if (deck.items.length < 5) throw new UserError('The deck came back with too few items.', 502);
      break;
    }
    default:
      throw new UserError('Unknown game format.');
  }
  // The new thing a game of this week is about is always dealt.
  if (req.notes && (deck.format === 'blind-ranking' || deck.format === 'blind-auction')) {
    const fresh = strings(raw.new, 60).map(slug);
    const must = deck.items.filter((entry) => fresh.includes(entry.id)).map((entry) => entry.id).slice(0, 2);
    if (must.length) deck.must = must;
  }
  return check(deck, `${id}.json`);
}

/** What the writer is asked, as the system and user messages: the same for the deck writer and the producer's drafts. */
export function deckPrompt(req: DeckRequest, extra = ''): { system: string; user: string } {
  return { system: COMMON, user: brief(req) + news(req.notes) + extra };
}

/** A new deck's id: its format's prefix, its theme, four hex digits. A secret deck's id never names its theme. */
export function newDeckId(req: Pick<DeckRequest, 'format' | 'theme' | 'secret'>): string {
  const secret = req.format === 'blind-auction' && req.secret === true;
  // A secret deck's file name must not give the category away either.
  const prefix = { 'blind-auction': secret ? 'mystery' : 'draft', 'who-am-i': 'who', 'scale-battle': 'scale', 'guess-number': 'number', 'blind-ranking': 'rank', 'top-ten': 'top10' }[req.format];
  return [prefix, secret ? '' : slug(text(req.theme, 60)), randomBytes(2).toString('hex')].filter(Boolean).join('-');
}

const GAME_IS: Record<GameFormat, string> = {
  'blind-auction': 'a draft, where two players bid on things to build the better lineup',
  'who-am-i': 'a guessing game, where each player has to work out which thing is on their own card',
  'scale-battle': 'a guessing game about where things fall on a scale',
  'guess-number': 'a game of guessing a number about each thing',
  'blind-ranking': 'a blind ranking, where things are read out one at a time and ranked best to worst',
  'top-ten': 'a game of naming what is on a top-ten list',
};
export const FORMATS: GameFormat[] = ['blind-auction', 'who-am-i', 'scale-battle', 'guess-number', 'blind-ranking', 'top-ten'];

/**
 * Write a new deck for a format and a theme, and save it with the others. The studio gets back only the
 * summary: the items stay sealed, so the creator does not know what is in the game they asked for.
 */
export async function writeDeck(req: DeckRequest): Promise<DeckSummary> {
  if (!FORMATS.includes(req.format)) throw new UserError('Unknown game format.');
  const theme = text(req.theme, 60);
  const secret = req.format === 'blind-auction' && req.secret === true;
  if (!theme && !secret) throw new UserError('Give the game a theme: a word or two is enough ("basketball", "doomsday bunker").');
  const llm = getLlm();
  if (!llm) throw new UserError('No language-model key is set. Add OPENROUTER_API_KEY or FAL_KEY to the .env file and restart the engine.');
  const request: DeckRequest = { format: req.format, theme, secret, notes: text(req.notes, 1200) };
  const id = newDeckId(request);

  // What the web says about the theme today (see trends.ts): half a minute, and the difference between a
  // deck about this week and a deck about what the writer remembers of last year.
  const found = theme ? await lookUp(theme, GAME_IS[request.format], request.notes) : null;
  let problem: unknown;
  // A reply in the wrong shape is rare and a second go nearly always fixes it.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const prompt = deckPrompt(request, looked(found));
      const result = await llm.complete(MODEL, [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ]);
      const deck = withFacts(assemble(request, result.text, id), found);
      await fsp.mkdir(decksDir, { recursive: true });
      await fsp.writeFile(path.join(decksDir, `${id}.json`), `${JSON.stringify(deck, null, 2)}\n`);
      // Pictures are a nice-to-have: a deck that cannot get them still plays, with names on the cards.
      // They are found behind the creator's back, not in front of them: looking up and checking a
      // picture for each of ten things takes a minute or two, and the button said "Writing the game…"
      // for all of it, long after the game was written. The deck is playable now; its pictures are on
      // the cards of whichever game starts after they are in.
      void addPictures(deck)
        .then((found) => console.log(`[decks] ${deck.id}: ${found} of ${deck.items.length} pictures found`))
        .catch((err) => console.error('[decks] pictures failed:', err instanceof Error ? err.message : err));
      return summarise(deck);
    } catch (err) {
      problem = err;
    }
  }
  throw problem instanceof UserError ? problem : new UserError(`Could not write the deck: ${problem instanceof Error ? problem.message : String(problem)}`, 502);
}
