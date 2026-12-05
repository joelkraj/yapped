import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, DeckCheck, DeckSummary, GameItem } from '@yapped/shared';
import { pictureFile as assetFile, isFallbackPicture } from '../assets/paths.js';
import { pictureState, withFallbackPictures } from '../assets/resolve.js';
import { bearsMark, categoryMarks, thingMarks } from '../cohost/memory.js';
import { repoRoot } from '../config.js';
import { UserError } from '../http-util.js';

export const decksDir = path.join(repoRoot, 'games', 'decks');
const DECK_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** Throws a UserError naming what is wrong with a deck; returns it when nothing is. */
export function check(deck: Deck, file: string): Deck {
  const whole = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n > 0;
  const items = (least: number) => Array.isArray(deck.items) && deck.items.length >= least && deck.items.every((item) => item?.id && item?.name);
  if (!DECK_ID.test(deck.id ?? '') || !deck.title) throw new UserError(`${file}: a deck needs an id (lower-case letters, digits and dashes) and a title.`);
  switch (deck.format) {
    case 'who-am-i':
      if (!deck.noun) throw new UserError(`${file}: a Who Am I deck needs a noun ("Marvel character").`);
      if (deck.rounds !== undefined && !whole(deck.rounds)) throw new UserError(`${file}: rounds must be a whole number above zero.`);
      if (!items(2)) throw new UserError(`${file}: a Who Am I deck needs at least two cards, each with an id and a name.`);
      return deck;
    case 'scale-battle':
    case 'guess-number':
      if (!deck.noun) throw new UserError(`${file}: this deck needs a noun for what the secrets are ("food", "age").`);
      if (deck.rounds !== undefined && !whole(deck.rounds)) throw new UserError(`${file}: rounds must be a whole number above zero.`);
      if (!items(2)) throw new UserError(`${file}: this deck needs at least two secrets, each with an id and a name.`);
      if (deck.format === 'guess-number') {
        if (!deck.items.every((item) => typeof item.value === 'number' && Number.isFinite(item.value))) throw new UserError(`${file}: every secret in a Guess the Number deck needs a value (the number itself).`);
        if (new Set(deck.items.map((item) => item.value)).size !== deck.items.length) throw new UserError(`${file}: two secrets have the same value.`);
      }
      return deck;
    case 'blind-ranking':
      if (!deck.topic) throw new UserError(`${file}: a blind ranking needs a topic ("fast food chains, best to worst").`);
      if (deck.slots !== undefined && (!whole(deck.slots) || deck.slots < 2 || deck.slots > 10)) throw new UserError(`${file}: slots must be a whole number from 2 to 10.`);
      if (!items(deck.slots ?? 5)) throw new UserError(`${file}: a blind ranking needs at least as many items as ranks, each with an id and a name.`);
      return deck;
    case 'top-ten': {
      const size = deck.size ?? 10;
      if (!whole(size) || size < 3 || size > 10) throw new UserError(`${file}: size must be a whole number from 3 to 10.`);
      if (!Array.isArray(deck.lists) || deck.lists.length < 2 || !deck.lists.every((title) => typeof title === 'string' && title.trim())) throw new UserError(`${file}: a top ten deck needs at least two lists, each with what it is a list of.`);
      if (!items(deck.lists.length * size)) throw new UserError(`${file}: a top ten deck needs ${size} entries for each of its lists, in order, each with an id and a name.`);
      return deck;
    }
    case 'blind-auction':
      if (!deck.goal) throw new UserError(`${file}: an auction deck needs a goal.`);
      if (!whole(deck.budget) || !whole(deck.slots)) throw new UserError(`${file}: budget and slots must be whole numbers above zero.`);
      if (deck.style !== undefined && deck.style !== 'lineup' && deck.style !== 'draft') throw new UserError(`${file}: style is "lineup" or "draft".`);
      if (!items(deck.slots)) throw new UserError(`${file}: a deck needs at least as many items as slots, each with an id and a name.`);
      return deck;
    default:
      throw new UserError(`${file}: unknown game format "${(deck as { format?: string }).format}".`);
  }
}

/**
 * A deck as it is played and shown. An item with no real picture shows its fallback name card, when one has
 * been made (scripts/resolve-pictures.ts, assets/resolve.ts); the deck file itself is not changed.
 */
export async function getDeck(id: string): Promise<Deck> {
  if (!DECK_ID.test(id)) throw new UserError('Unknown deck.', 404);
  const file = path.join(decksDir, `${id}.json`);
  try {
    return withFallbackPictures(check(JSON.parse(await fsp.readFile(file, 'utf8')) as Deck, `${id}.json`));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new UserError('Unknown deck.', 404);
    throw err;
  }
}

/**
 * A deck as the studio may see it: settings only, never the items. A deck whose category is a secret
 * also loses its title and goal, because the creator is one of the two people it is being kept from.
 */
export function summarise(deck: Deck): DeckSummary {
  const { items, ...summary } = deck;
  const shown = deck.format === 'blind-auction' && deck.secret ? { ...summary, title: `Mystery draft ${deck.id.split('-').at(-1)}`, goal: '' } : summary;
  return { ...shown, itemCount: items.length } as DeckSummary;
}

export async function listDecks(): Promise<DeckSummary[]> {
  const files = (await fsp.readdir(decksDir).catch(() => [] as string[])).filter((f) => f.endsWith('.json'));
  const decks = await Promise.all(files.map((f) => getDeck(f.slice(0, -5)).catch(() => null)));
  return decks.filter((deck): deck is Deck => deck !== null).map(summarise);
}

// ---------- Checks before recording ----------

/** Formats whose items are shown as pictures (the board, the card, the reveal in the edit). Guess the Number's are numbers; a top ten's are only read. */
export const showsPictures = (deck: Deck) => deck.format !== 'guess-number' && deck.format !== 'top-ten';

/** Formats where saying the item's name is the move, so how it is heard decides the game. */
const NAME_IS_THE_MOVE = new Set(['who-am-i', 'scale-battle', 'top-ten']);

/** Formats where the reader reads each item's line as it is revealed. */
const READ_OUT = new Set(['blind-auction', 'blind-ranking']);

/**
 * How many of a deck's items one game deals: the ones a reveal order has to get right. Who Am I a turn
 * at a time deals one card each unless YAPPED_WHO_CARDS asks for more (see game/who-am-i-turns.ts).
 */
export function dealCount(deck: Deck, whoStyle: 'turns' | 'together' = process.env.YAPPED_WHO_TOGETHER?.trim() === 'on' ? 'together' : 'turns'): number {
  const n = deck.items.length;
  switch (deck.format) {
    case 'blind-auction':
      return Math.min(n, deck.itemsPerGame ?? n);
    case 'blind-ranking':
      return Math.min(n, deck.slots ?? 5);
    case 'who-am-i':
      return whoStyle === 'together' ? 2 * Math.max(1, Math.min(deck.rounds ?? 3, Math.floor(n / 2))) : 2 * Math.max(1, Math.min(Number(process.env.YAPPED_WHO_CARDS) || 1, Math.floor(n / 2)));
    case 'scale-battle':
    case 'guess-number':
      return 2 * Math.max(1, Math.min(deck.rounds ?? 2, Math.floor(n / 2)));
    case 'top-ten':
      return 2 * (deck.size ?? 10);
  }
}

/** Where an item's picture is kept, or null for a path that is not one of ours (a real picture or a fallback card: assets/paths.ts). */
const pictureFile = (rel: string): string | null => assetFile(rel, path.join(decksDir, 'pictures'));

/**
 * Whether an item has a real picture: one was found, and the file is still there. A fallback name card
 * (`<deck>/_fallback/<item>.jpg`, which getDeck fills in for an item with none) does not count, so a
 * produced order still deals real pictures first (production/order.ts) and the brief still lists an item
 * showing a card as missing its picture. The deck checks tell a card from nothing (pictureState).
 */
export function hasPicture(item: GameItem, exists: (rel: string) => boolean = (rel) => !!pictureFile(rel) && fs.existsSync(pictureFile(rel)!)): boolean {
  return !!item.picture && !isFallbackPicture(item.picture) && exists(item.picture);
}

const ARTICLE = /^(?:a|an|the|your|my)\s+/;
const plain = (name: string) => name.toLowerCase().replace(/['’]s\b/g, 's').replace(/[^a-z0-9]+/g, ' ').trim().replace(ARTICLE, '');
const compact = (name: string) => plain(name).replace(/ /g, '');
const NUMERAL = /^(?:\d+|i{1,3}|iv|vi{0,3}|ix|x|xi{0,3}|one|two|three|four|five|six|seven|eight|nine|ten)$/;

/** The two names say the same words apart from a number ("GTA IV", "GTA V"): different things, easily misheard for each other. */
function differByNumber(a: string, b: string): boolean {
  const words = (name: string) => plain(name).split(' ').filter((w) => !NUMERAL.test(w));
  const [x, y] = [plain(a).split(' '), plain(b).split(' ')];
  return x.join(' ') !== y.join(' ') && words(a).join(' ') === words(b).join(' ') && [...x, ...y].some((w) => NUMERAL.test(w));
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 3) return 4;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

/** A rough key for how a name sounds, so "Kobe" and "Coby" or "Pho" and "Faux" meet. */
function soundKey(name: string): string {
  const s = compact(name).replace(/ph/g, 'f').replace(/ck|q|c(?=[aou])|k/g, 'k').replace(/c/g, 's').replace(/z/g, 's').replace(/x/g, 'ks').replace(/wh/g, 'w').replace(/gh/g, '');
  return (s[0] ?? '') + s.slice(1).replace(/[aeiouyhw]/g, '').replace(/(.)\1+/g, '$1');
}

/** Something speech recognition is likely to write differently from the deck: digits or symbols in a name, a bare acronym, a very short word. */
function hardToHear(item: GameItem): string | null {
  const said = (item.aliases ?? []).map(plain);
  if (/[&$@#+%]/.test(item.name)) return 'has a symbol in it';
  if (/\d/.test(item.name) && /[a-z]/i.test(item.name) && !said.some((alias) => !/\d/.test(alias))) return 'mixes letters and digits, with no alias written as it is said';
  if (/\b[A-Z]{2,5}\b/.test(item.name) && !said.length) return 'has an acronym in it and no alias';
  if (compact(item.name).length <= 3 && !said.length) return 'is very short, with no alias';
  return null;
}

export interface DeckCheckOptions {
  /** The order the game will deal, when it is known (committed, or dealt from a seed): pictures and must-haves are checked for the part of it one game plays. */
  dealt?: string[];
  /** When the deck was written (epoch ms, its file's time), for facts that go stale. */
  writtenAt?: number;
  now?: number;
  /** Whether a picture is on disk, by its path under games/decks/pictures. Looks when left out. */
  pictureExists?: (rel: string) => boolean;
  whoStyle?: 'turns' | 'together';
}

/** Facts looked up for a deck are trusted over the models' own memory; after this long they may be out of date. */
export const FACTS_KEEP_MS = 14 * 24 * 3600_000;

/** Most words a premise may take: past this, a viewer has not got it in one breath. */
const PREMISE_WORDS = 12;
/** Words a clause cannot end on: a goal cut there has lost its verb or its object. */
const DANGLING = /\b(?:that|which|who|whose|would|could|should|will|can|might|must|to|and|or|the|a|an|is|are|be|you|they|it)$/i;

/**
 * What an auction's lineup is for, as a viewer hears it. A deck's goal often ends "against the other
 * lineup" or ", beating the other lineup's" (the deck writer's own example reads that way), and that tail
 * tells a viewer nothing they cannot see: every auction holds two lineups up against each other. The
 * reference channels put the whole game on screen in a few words ("Muted $20 Draft"), so the tail goes and
 * what is left is the premise. Only a tail that hangs off a finished clause goes: "against"/"versus" the
 * other lineup, or ", beating" it after a comma. Where beating or going over the other lineup is the goal's
 * own verb ("the side that would beat the other lineup"), nothing goes, and a cut that would leave a clause
 * hanging ("... that would") keeps the goal whole. A goal that is long without the tail is still long.
 */
export function goalAsSaid(goal: string): string {
  const whole = goal.trim();
  const said = whole.replace(/(?:\s*,\s*(?:beating|over)|,?\s+(?:against|versus|vs\.?))\s+(?:the\s+)?other\s+(?:lineup|team|player|side)(?:['’]s)?\s*[.!]?$/i, '').trim().replace(/[,;]$/, '');
  return said && said !== whole && !DANGLING.test(said) ? said : whole;
}

/** The premise a viewer has to get in a breath: what the lineup is for (auction), the ranking, the card. */
export function premiseOf(deck: Deck): string {
  return deck.format === 'blind-auction' ? goalAsSaid(deck.goal) : deck.format === 'blind-ranking' ? deck.topic : deck.format === 'top-ten' ? '' : deck.noun;
}

/**
 * What is wrong with a deck before it is recorded. 'block' stops a produced recording until fixed; 'warn'
 * is worth fixing; 'info' is worth knowing. The plain check() above still guards every deck that is
 * played; these are the producer's, and they name items, so a blind creator is shown redactChecks().
 */
export function deckChecks(deck: Deck, opts: DeckCheckOptions = {}): DeckCheck[] {
  const checks: DeckCheck[] = [];
  const items = deck.items ?? [];
  const byId = new Map(items.map((item) => [item.id, item]));
  const names = (ids: string[]) => ids.map((id) => `"${byId.get(id)?.name ?? id}"`).join(', ');
  const add = (severity: DeckCheck['severity'], code: string, message: string, itemIds?: string[]) => checks.push({ severity, code, message, ...(itemIds?.length ? { itemIds: [...new Set(itemIds)] } : {}) });
  const count = dealCount(deck, opts.whoStyle);

  // Ids: an order, a must-have and a picture are all named by id.
  const seen = new Map<string, number>();
  for (const item of items) seen.set(item.id, (seen.get(item.id) ?? 0) + 1);
  const twice = [...seen].filter(([, n]) => n > 1).map(([id]) => id);
  if (twice.length) add('block', 'duplicate-id', `Two items share the id ${twice.map((id) => `"${id}"`).join(', ')}: an order or a must-have cannot say which one it means.`, twice);

  // Names, within what is played together (a top ten's lists are separate games).
  const size = deck.format === 'top-ten' ? (deck.size ?? 10) : items.length;
  const groups: GameItem[][] = [];
  for (let at = 0; at < items.length; at += size) groups.push(items.slice(at, at + size));
  // (Guess the Number's names are the numbers themselves, read by value: there is nothing to mishear.)
  const byNumber: string[][] = [];
  for (const group of deck.format === 'guess-number' ? [] : groups) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const [a, b] = [group[i]!, group[j]!];
        const pair = [a.id, b.id];
        // (Named from the items themselves: by id, two items sharing one would both read as the last.)
        const both = `"${a.name}", "${b.name}"`;
        const formsA = [a.name, ...(a.aliases ?? [])].map(plain);
        const formsB = [b.name, ...(b.aliases ?? [])].map(plain);
        if (plain(a.name) === plain(b.name)) add('block', 'duplicate-name', `${both} have the same name: nobody can tell which one is meant.`, pair);
        else if (formsA.some((form) => form && formsB.includes(form))) add(NAME_IS_THE_MOVE.has(deck.format) ? 'block' : 'warn', 'shared-alias', `${both} answer to the same name ("${formsA.find((form) => formsB.includes(form))}"): a guess or a caption could land on the wrong one.`, pair);
        else if (differByNumber(a.name, b.name)) byNumber.push(pair);
        else if (compact(a.name) === compact(b.name) || (compact(a.name).length >= 5 && editDistance(compact(a.name), compact(b.name)) <= 1)) add('block', 'near-duplicate-name', `${both} are nearly the same name: one is probably a duplicate or a typo.`, pair);
        else if (soundKey(a.name) === soundKey(b.name) || (compact(a.name).length >= 8 && editDistance(compact(a.name), compact(b.name)) <= 2)) add('warn', 'sounds-alike', `${both} sound alike: they may be heard as each other.`, pair);
      }
    }
  }

  if (byNumber.length) {
    // One line for the lot: a ranking of a numbered series has every pair of them.
    const ids = [...new Set(byNumber.flat())];
    const spoken = ids.every((id) => byId.get(id)?.aliases?.length);
    add(spoken ? 'info' : 'warn', 'differ-by-number', `${names(ids)} differ only by a number${spoken ? ': the reader has to say it clearly' : ': give each an alias written as it is said ("GTA five")'}.`, ids);
  }

  // Must-haves: always dealt, so each must exist and fit.
  const must = deck.format === 'blind-auction' || deck.format === 'blind-ranking' ? (deck.must ?? []) : [];
  const missing = must.filter((id) => !byId.has(id));
  if (missing.length) add('block', 'must-missing', `The deck must always deal ${missing.map((id) => `"${id}"`).join(', ')}, but has no item with that id.`);
  if (must.length > count) add('block', 'must-too-many', `The deck must always deal ${must.length} items, but a game only deals ${count}.`, must);
  if (opts.dealt) {
    const left = must.filter((id) => byId.has(id) && !opts.dealt!.slice(0, count).includes(id));
    if (left.length) add('block', 'must-left-out', `The order leaves out ${names(left)}, which the deck must always deal.`, left);
    const unknown = opts.dealt.filter((id) => !byId.has(id));
    if (unknown.length) add('block', 'order-unknown-item', `The order names ${unknown.map((id) => `"${id}"`).join(', ')}, which the deck does not have.`);
  }

  // Pictures, where the format shows them: a reveal with an empty card is a weaker shot, and a picture
  // looked for during the round stalls it. With the order known, only the dealt items matter. A fallback
  // name card (made on this computer: scripts/resolve-pictures.ts) counts as a picture, with a warning,
  // unless the deck says `"picturesRequired": true`.
  if (showsPictures(deck)) {
    const exists = opts.pictureExists ?? ((rel: string) => !!pictureFile(rel) && fs.existsSync(pictureFile(rel)!));
    const required = (deck as { picturesRequired?: boolean }).picturesRequired === true;
    const state = (item: GameItem) => pictureState(deck.id, item, exists);
    const shown = (item: GameItem) => state(item) === 'real' || (!required && state(item) === 'fallback');
    const without = (list: GameItem[]) => list.filter((item) => !shown(item)).map((item) => item.id);
    const carded = (list: GameItem[]) => (required ? [] : list.filter((item) => state(item) === 'fallback').map((item) => item.id));
    const needs = required ? 'real pictures (the deck requires them)' : 'pictures';
    const fix = 'run scripts/resolve-pictures.ts --apply to make name cards';
    let inScope = items;
    if (opts.dealt) {
      inScope = opts.dealt.slice(0, count).map((id) => byId.get(id)).filter((item): item is GameItem => !!item);
      const bare = without(inScope);
      if (bare.length) add('block', 'missing-picture', `${names(bare)} ${bare.length === 1 ? 'has' : 'have'} no ${required ? 'real picture' : 'picture'} but will be dealt: commit an order without ${bare.length === 1 ? 'it' : 'them'}, or add ${bare.length === 1 ? 'one' : needs}${required ? '' : ` (${fix})`}.`, bare);
    } else {
      const bare = without(items);
      if (items.length - bare.length < count) add('block', 'too-few-pictures', `Only ${items.length - bare.length} items have ${needs}, and a game deals ${count}: find pictures for more of them${required ? '' : `, or ${fix}`}.`, bare);
      else if (bare.length) add('warn', 'missing-picture', `${names(bare)} ${bare.length === 1 ? 'has' : 'have'} no picture; a produced order will leave ${bare.length === 1 ? 'it' : 'them'} out.`, bare);
    }
    const cards = carded(inScope);
    if (cards.length) add('warn', 'fallback-picture', `${names(cards)} ${cards.length === 1 ? 'shows a name card' : 'show name cards'} instead of a picture${opts.dealt ? ' when dealt' : ''}: fine to record, and a real picture would look better.`, cards);
  }

  // How the names will be heard.
  for (const item of deck.format === 'guess-number' ? [] : items) {
    const why = hardToHear(item);
    if (why) add('warn', 'misheard-name', `"${item.name}" ${why}: it is likely to be misheard or mis-captioned.`, [item.id]);
  }
  const noAliases = deck.format === 'guess-number' ? [] : items.filter((item) => !item.aliases?.length).map((item) => item.id);
  if (noAliases.length) {
    add(NAME_IS_THE_MOVE.has(deck.format) ? 'warn' : 'info', 'no-aliases', `${noAliases.length === items.length ? 'No item has aliases' : `${names(noAliases)} ${noAliases.length === 1 ? 'has' : 'have'} no aliases`} (other ways the name gets said)${NAME_IS_THE_MOVE.has(deck.format) ? ': a right guess said another way will be missed' : ''}.`, noAliases);
  }
  if (READ_OUT.has(deck.format)) {
    const inScope = opts.dealt ? items.filter((item) => opts.dealt!.slice(0, count).includes(item.id)) : items;
    const noLine = inScope.filter((item) => !item.blurb?.trim()).map((item) => item.id);
    if (noLine.length) add('warn', 'no-blurb', `${names(noLine)} ${noLine.length === 1 ? 'has' : 'have'} no line for the reader to say with the reveal.`, noLine);
  }

  // What the round hides, given away by what is read out.
  if (deck.format === 'blind-auction' && deck.secret) {
    const marks = categoryMarks(deck.goal);
    const hints = items.filter((item) => bearsMark(`${item.name}. ${item.blurb ?? ''}`, marks)).map((item) => item.id);
    if (hints.length) add('warn', 'hints-category', `${names(hints)} point${hints.length === 1 ? 's' : ''} at the hidden category in ${hints.length === 1 ? 'its' : 'their'} name or reader's line: it may give the game away when read.`, hints);
  }
  if (deck.format === 'top-ten') {
    deck.lists.forEach((list, i) => {
      const own = items.slice(i * size, (i + 1) * size).filter((item) => thingMarks(item.name).length && bearsMark(list, thingMarks(item.name)));
      if (own.length) add('warn', 'list-gives-answer', `The list "${list}" names ${names(own.map((item) => item.id))}, one of its own answers.`, own.map((item) => item.id));
    });
  }

  // The premise: a viewer has to get it in a breath.
  if (deck.format === 'blind-ranking' && !/\b(?:best|worst|most|least|top|bottom|favou?rite|greatest|biggest|smallest|strongest|weakest|overrated|underrated|first|last|\w+est)\b/i.test(deck.topic)) {
    add('warn', 'unclear-ranking', `"${deck.topic}" does not say which way the ranks go: say "best to worst" or what number one means.`);
  }
  // Weighed as it is said (premiseOf): an auction's "against the other lineup" tail never is.
  const premise = premiseOf(deck);
  if (premise && premise.split(/\s+/).filter(Boolean).length > PREMISE_WORDS) add('warn', 'long-premise', `"${premise}" takes too long to say: a viewer should get the premise in one breath.`);

  // Facts looked up when the deck was written go stale.
  const hasFacts = ('news' in deck && !!deck.news) || items.some((item) => item.facts?.length);
  if (hasFacts) {
    const now = opts.now ?? Date.now();
    if (opts.writtenAt === undefined) add('info', 'facts-undated', 'This deck has facts looked up on the web, and when they were looked up is not known.');
    else if (now - opts.writtenAt > FACTS_KEEP_MS) add('warn', 'stale-facts', `This deck's facts were looked up ${Math.floor((now - opts.writtenAt) / (24 * 3600_000))} days ago: check they are still true.`);
  }
  return checks;
}

/** The same checks for someone who must not learn the items (a blind creator): what is wrong, never which item. */
const REDACTED: Record<string, string> = {
  'duplicate-id': 'Two items share an id.',
  'duplicate-name': 'Two items have the same name.',
  'shared-alias': 'Two items answer to the same name.',
  'differ-by-number': 'Two items differ only by a number.',
  'near-duplicate-name': 'Two items have nearly the same name.',
  'sounds-alike': 'Two items sound alike.',
  'must-missing': 'The deck must always deal an item it does not have.',
  'must-too-many': 'The deck must always deal more items than a game deals.',
  'must-left-out': 'The order leaves out an item the deck must always deal.',
  'order-unknown-item': 'The order names an item the deck does not have.',
  'missing-picture': 'Some items have no picture.',
  'too-few-pictures': 'Too few items have pictures for a game.',
  'fallback-picture': 'Some items show a name card instead of a picture.',
  'misheard-name': 'An item\'s name is likely to be misheard.',
  'no-aliases': 'Some items have no aliases.',
  'no-blurb': 'Some items have no line for the reader.',
  'hints-category': 'An item may give the hidden category away.',
  'list-gives-answer': 'A list names one of its own answers.',
  'unclear-ranking': 'The ranking does not say which way the ranks go.',
  'long-premise': 'The premise takes too long to say.',
  'facts-undated': 'When this deck\'s facts were looked up is not known.',
  'stale-facts': 'This deck\'s facts may be out of date.',
};
export function redactChecks(checks: DeckCheck[]): DeckCheck[] {
  return checks.map(({ severity, code }) => ({ severity, code, message: REDACTED[code] ?? 'Something in the deck needs fixing.' }));
}
