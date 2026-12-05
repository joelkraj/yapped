import type { Deck, GameItem } from '@yapped/shared';

/**
 * The simple icon on a fallback name card, chosen by plain rules: a word in the item's name first, then in
 * its aliases, then in its reader's line, then in what the deck is about, then the format's own icon. No
 * model is asked. The icon is drawn as a one-colour glyph (Segoe UI Emoji's outline form), so it reads as
 * a clean symbol on the card rather than a cartoon.
 */

/** Words (whole words, singular or plural) and the icon they bring. Earlier rows win. */
const RULES: [RegExp, string][] = [
  // People and characters.
  [/\b(?:bab(?:y|ies)|newborn|infant)\b/, '👶'],
  [/\b(?:karate|judo|kung fu|martial|black belt|ninja)\b/, '🥋'],
  [/\b(?:chef|cook)s?\b/, '🧑‍🍳'],
  [/\b(?:doctor|nurse|medic)s?\b/, '🩺'],
  [/\b(?:ex|exes|girlfriend|boyfriend|wife|husband)\b/, '💔'],
  [/\b(?:wrestler|bodybuilder|the rock|strongman|muscular|muscle)s?\b/, '💪'],
  [/\b(?:chihuahua|dog|puppy|retriever)s?\b/, '🐕'],
  [/\b(?:wallaby|wallabies|kangaroo)s?\b/, '🦘'],
  [/\b(?:glasses|sunglasses|nerd)\b/, '👓'],
  [/\b(?:spy|spies|agent|bond|007)\b/, '🕴'],
  [/\b(?:pokemon|trainer)s?\b/, '⚡'],
  [/\b(?:princess|queen|king)s?\b/, '👑'],
  [/\b(?:actor|actress|star)s?\b/, '🎬'],
  // Food and drink.
  [/\b(?:honey)\b/, '🍯'],
  [/\b(?:cheese|cheesy|mozzarella|parmesan)\b/, '🧀'],
  [/\b(?:taco|burrito)s?\b/, '🌮'],
  [/\b(?:cake|cupcake|birthday)s?\b/, '🎂'],
  [/\b(?:lasagne|lasagna|pasta|spaghetti|noodle)s?\b/, '🍝'],
  [/\b(?:hot ?dog|sausage|frank)s?\b/, '🌭'],
  [/\b(?:pizza)s?\b/, '🍕'],
  [/\b(?:burger|hamburger)s?\b/, '🍔'],
  [/\b(?:fries|chip|chips)\b/, '🍟'],
  [/\b(?:onion|funyun)s?\b/, '🧅'],
  [/\b(?:candy|candies|sweet|sweets|gummy|gummies|sour patch|skittles)\b/, '🍬'],
  [/\b(?:chocolate)\b/, '🍫'],
  [/\b(?:pop[- ]?tart|toast|toaster|bread|pastry|pastries)s?\b/, '🍞'],
  [/\b(?:olive)s?\b/, '🫒'],
  [/\b(?:mushroom)s?\b/, '🍄'],
  [/\b(?:pepper|jalape\w*|chil(?:i|e|li)|spicy|hot sauce)s?\b/, '🌶'],
  [/\b(?:bacon|ham|pork)\b/, '🥓'],
  [/\b(?:fish|fishing|tuna|anchov\w*)\b/, '🐟'],
  [/\b(?:food supply|supplies|canned|tins?|rations?)\b/, '🥫'],
  [/\b(?:coffee|tea)\b/, '☕'],
  [/\b(?:beer|wine|drink)s?\b/, '🍺'],
  [/\b(?:soda|cola|juice)s?\b/, '🥤'],
  [/\b(?:ice cream)\b/, '🍦'],
  [/\b(?:egg)s?\b/, '🥚'],
  [/\b(?:apple)s?\b/, '🍎'],
  [/\b(?:pineapple)s?\b/, '🍍'],
  // Places, weather, travel.
  [/\b(?:island|beach|tropical)s?\b/, '🏝'],
  [/\b(?:home|house|homecoming)s?\b/, '🏠'],
  [/\b(?:sky|skies|plane|airfield|airport|flight)\b/, '✈'],
  [/\b(?:earth|world|planet|globe)\b/, '🌍'],
  [/\b(?:fog|smoke|mist)\b/, '🌫'],
  [/\b(?:sun|sunny|summer)\b/, '☀'],
  [/\b(?:snow|winter|ice)\b/, '❄'],
  [/\b(?:fire|flame|flamethrower)s?\b/, '🔥'],
  [/\b(?:water|sea|ocean|pool|hot tub|jacuzzi|spa)\b/, '💧'],
  [/\b(?:car|cars|drive|driving)\b/, '🚗'],
  [/\b(?:boat|ship|yacht)s?\b/, '⛵'],
  [/\b(?:bank|money|cash|account|dollar|buck)s?\b/, '💰'],
  [/\b(?:prison|jail)s?\b/, '🔒'],
  // Things.
  [/\b(?:pipe|pipework|plumb\w*|wrench|tool|repair\w*)s?\b/, '🔧'],
  [/\b(?:gear|rifle|gun|weapon|armou?r)s?\b/, '🎯'],
  [/\b(?:deer|stag)s?\b/, '🦌'],
  [/\b(?:cat|kitten)s?\b/, '🐈'],
  [/\b(?:music|song|band|machine)s?\b/, '🎵'],
  [/\b(?:game|games|gaming|console)\b/, '🎮'],
  [/\b(?:phone|wi ?fi|internet)\b/, '📶'],
  [/\b(?:power|generator|electric\w*|battery)\b/, '⚡'],
  [/\b(?:book|books|reading)\b/, '📚'],
  [/\b(?:basketball)s?\b/, '🏀'],
  [/\b(?:football|soccer)\b/, '⚽'],
  [/\b(?:mission|missions|heist|job)s?\b/, '🎯'],
  [/\b(?:cartoon|show|tv|series)s?\b/, '📺'],
  [/\b(?:movie|film|cinema)s?\b/, '🎬'],
  [/\b(?:superpower|power|hero|heroes)s?\b/, '⚡'],
];

/** The format's own icon, when nothing in the words says more. */
const BY_FORMAT: Record<Deck['format'], string> = {
  'blind-auction': '⭐',
  'blind-ranking': '🏆',
  'who-am-i': '❓',
  'scale-battle': '⚖',
  'guess-number': '#',
  'top-ten': '🔟',
};

const words = (text: string | undefined) =>
  (text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const first = (text: string): string | null => {
  if (!text) return null;
  for (const [rule, icon] of RULES) if (rule.test(text)) return icon;
  return null;
};

/** What the deck is about, in its own words. */
export function deckSubject(deck: Deck): string {
  const parts: (string | undefined)[] = [deck.title];
  if ('noun' in deck) parts.push(deck.noun);
  if ('topic' in deck) parts.push(deck.topic);
  if ('goal' in deck && !(deck.format === 'blind-auction' && deck.secret)) parts.push(deck.goal);
  return parts.filter(Boolean).join(' ');
}

/**
 * The icon for one item. A secret category (a mystery draft) is never read for the icon: an icon chosen
 * from it on every card would give the game away.
 */
export function iconFor(item: GameItem, deck: Deck): string {
  return first(words(item.name)) ?? first(words((item.aliases ?? []).join(' '))) ?? first(words(item.blurb)) ?? first(words(deckSubject(deck))) ?? BY_FORMAT[deck.format];
}
