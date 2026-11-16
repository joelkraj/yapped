// Reading game moves out of what the creator said. The transcriber may write
// numbers as digits ("25") or as words ("twenty-five"), so both are handled.
//
// The hard part is not finding a number, it is telling a bid from talk.
// "I'll go twenty" is a bid. "You only have twenty left", "he's not worth
// twenty bucks" and "why would you pay twenty?" are not. So every bid that is
// read comes with `sure`: true only when the line is plainly the creator's own
// bid. Anything else is a maybe, and the producer checks it before acting.

const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

const UNIT = Object.keys(UNITS).join('|');
const TEN = Object.keys(TENS).join('|');
/** One number, as digits or words, up to 999. */
const NUMBER = `(?:\\d{1,3}|(?:(?:a|${UNIT}) hundred(?: and)?(?: (?:${TEN})(?:[ -](?:${UNIT}))?| (?:${UNIT}))?)|(?:${TEN})(?:[ -](?:${UNIT}))?|${UNIT})`;

function toNumber(text: string): number | null {
  if (/^\d+$/.test(text)) return Number(text);
  let total = 0;
  for (const word of text.split(/[ -]/)) {
    if (word === 'and' || word === 'a') {
      if (word === 'a') total += 1;
      continue;
    }
    if (word === 'hundred') total = Math.max(1, total) * 100;
    else if (word in TENS) total += TENS[word]!;
    else if (word in UNITS) total += UNITS[word]!;
    else return null;
  }
  return total;
}

/** A whole number from 1 to 999 in words, the way it is said aloud: 25 -> "twenty-five". */
export function numberInWords(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999) return String(n);
  const unit = (v: number) => Object.keys(UNITS).find((word) => UNITS[word] === v)!;
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const tens = Math.floor(rest / 10) * 10;
  const below = rest < 20 ? (rest === 0 && hundreds ? '' : unit(rest)) : `${Object.keys(TENS).find((word) => TENS[word] === tens)}${rest % 10 ? `-${unit(rest % 10)}` : ''}`;
  return [hundreds ? `${unit(hundreds)} hundred` : '', below].filter(Boolean).join(' ');
}

/** Phrasings that are a bid by themselves: "I'll bid 20", "I'll take him for 14", "14 for him", "I'm at 30", or just "Forty!". */
const CLEAR_BIDS = [
  new RegExp(`\\b(?:bid|go|raise(?: it| you)?(?: to)?|make it|say)\\s+\\$?(${NUMBER})\\b`, 'g'),
  new RegExp(`\\b(?:take|grab|snag|claim)\\b[^.?!]{0,25}?\\bfor\\s+\\$?(${NUMBER})\\b`, 'g'),
  new RegExp(`\\b(${NUMBER})\\s+(?:for|on)\\s+(?:it|him|her|that|this|them)\\b`, 'g'),
  new RegExp(`\\bi(?:'m| am)\\s+(?:at|in for|in at)\\s+\\$?(${NUMBER})\\b`, 'g'),
  new RegExp(`^(?:okay|ok|fine|all right|alright|no|nah|nope|yeah|yes|um|uh|bro|man|[.!]|\\s)*\\$?(${NUMBER})(?:\\s+(?:dollars?|bucks?))?[.!]*$`, 'g'),
];
/** Phrasings that mention money and might be a bid: "$20", "20 bucks", "pay 20", "do 20". */
const POSSIBLE_BIDS = [
  new RegExp(`\\b(?:bidding|going(?: in)?(?: at| to| up to)?|pay|offer|do|give you|put(?: in| down)?|in (?:at|for)|get|have|buy|want)\\b[^.?!]{0,25}?\\$?(${NUMBER})\\b`, 'g'),
  new RegExp(`\\$(${NUMBER})\\b`, 'g'),
  new RegExp(`\\b(${NUMBER})\\$`, 'g'),
  new RegExp(`\\b(${NUMBER})\\s+(?:dollars?|bucks?)\\b`, 'g'),
];

// Signs that a sentence with a number in it is talk, not the creator's bid.
const NEGATED = /\b(?:not|never|no way|ain't|nobody|neither)\b|n't\b/;
/** Someone else is the one bidding or paying: "you bid twenty", "he went for thirty", "why would you pay forty". */
const ABOUT_SOMEONE_ELSE = /\b(?:you|you're|he|she|they|gremlin|nobody|anyone|who)\b[^.?!]{0,30}\b(?:bid|bidding|paid|pay|paying|spent|spend|went|go|going|took|take|got|get|want|offered|said|say)\b/;
/** The number describes something rather than offering it: worth, left, cost, a guess, the past. */
const DESCRIBING = /\b(?:worth|left|remaining|budget|have|has|had|got|cost|costs|paid|spent|was|were|would|could|should|if|about|like|maybe|only|at least|more than|less than|over|under|times|slots?|items?|number|years?|movies?)\b/;

// Giving an item up. "Take him" alone is not here on purpose: "I'll take him
// for fourteen" is a bid, and it used to be misread as giving up.
const LET_GO_PATTERN =
  /\b(?:i(?:'ll| will)? pass|i(?:'m| am) (?:out|passing|done)|pass(?:ing)? on (?:it|him|her|that|this)|you (?:can |could |go ahead and )?(?:have|take|keep) (?:it|him|her|that|them)|(?:it|he|she|that)(?:'s| is) (?:all )?yours|all yours|not bidding|no bid|i fold|too rich for me|you go|you open|you start|go ahead|your turn|just go)\b|^pass[.!]*$/;

/**
 * Handing the item over, which is how most items end on camera: "Take it." "Take it for six."
 * "Fine, you can have it for eight." The number in it is the price being conceded, not a bid, so
 * this is checked before anything is read as a bid. It has to open the sentence or follow "you":
 * "I'll take it for six" is still a bid.
 */
const HAND_OVER =
  /^(?:(?:okay|ok|fine|all right|alright|nah|no|nope|man|bro|dude|just|whatever|ugh|then|well|so|yeah)\s+)*(?:(?:take|have|keep)\s+(?:it|him|her|that|them|this)\b|you\s+(?:can\s+|could\s+|go ahead and\s+)?(?:take|have|keep)\s+(?:it|him|her|that|them|this)\b)/;

export type SpokenMove =
  /** `sure` is false when the line mentions an amount but may just be talk. */
  | { kind: 'bid'; amount: number; sure: boolean }
  | { kind: 'let-go' }
  | null;

/** The sentence around a position in the text. */
function sentenceAt(text: string, at: number): string {
  const start = Math.max(text.lastIndexOf('.', at - 1), text.lastIndexOf('?', at - 1), text.lastIndexOf('!', at - 1)) + 1;
  const end = text.slice(at).search(/[.?!]/);
  return text.slice(start, end === -1 ? text.length : at + end + 1);
}

// Speech is occasionally written down in the wrong language ("drei" for "three"). The small numbers
// a bid is made of are mapped back, so the bid still counts.
const FOREIGN: Record<string, string> = {
  eins: 'one', zwei: 'two', drei: 'three', vier: 'four', 'fünf': 'five', funf: 'five', sechs: 'six', sieben: 'seven', acht: 'eight', neun: 'nine', zehn: 'ten',
  uno: 'one', dos: 'two', tres: 'three', cuatro: 'four', cinco: 'five', seis: 'six', siete: 'seven', ocho: 'eight', nueve: 'nine', diez: 'ten',
  nein: 'nine', fase: 'pass', paso: 'pass', pasa: 'pass', passe: 'pass', pas: 'pass',
  deux: 'two', trois: 'three', quatre: 'four', cinq: 'five', sept: 'seven', huit: 'eight', neuf: 'nine', dix: 'ten',
};

/** The game move in a spoken line, if there is one. With several amounts in a line, the last one wins. */
export function readSpokenMove(said: string): SpokenMove {
  const text = said
    .toLowerCase()
    .replace(/,/g, '')
    .replace(/[a-zà-ÿ]+/g, (word) => FOREIGN[word] ?? word)
    // "For a dollar" and "a buck" are one.
    .replace(/\b(?:a|a single) (dollar|buck)\b/g, 'one $1')
    .trim();
  let best: { amount: number; at: number; clear: boolean } | null = null;
  for (const [patterns, clear] of [[CLEAR_BIDS, true], [POSSIBLE_BIDS, false]] as const) {
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const amount = toNumber(match[1]!);
        if (amount === null || amount <= 0) continue;
        // Compare where the number itself sits, not where its phrase starts.
        const at = match.index + match[0].lastIndexOf(match[1]!);
        // Later in the line wins; at the same spot, a clear phrasing beats a possible one.
        if (!best || at > best.at || (at === best.at && clear)) best = { amount, at, clear };
      }
    }
  }
  // A closing sentence that is nothing but an amount is the plainest bid there is, whatever came before it:
  // "Uh, one dollar. Two dollars." is a bid of two.
  const sentences = text.split(/(?<=[.?!])\s+/).filter(Boolean);
  if (sentences.some((sentence) => HAND_OVER.test(sentence.trim()))) return { kind: 'let-go' };
  const closing = sentences.at(-1) ?? '';
  const bare = new RegExp(`^(?:okay|ok|fine|all right|alright|no|nah|yeah|yes|um|uh|uhh|and|then|make it|\\s)*\\$?(${NUMBER})(?:\\s+(?:dollars?|bucks?))?[.!]*$`).exec(closing);
  if (bare && sentences.length > 1) {
    const amount = toNumber(bare[1]!);
    if (amount !== null && amount > 0) return { kind: 'bid', amount, sure: true };
  }
  if (best) {
    const sentence = sentenceAt(text, best.at);
    const talk = NEGATED.test(sentence) || ABOUT_SOMEONE_ELSE.test(sentence) || DESCRIBING.test(sentence) || sentence.trimEnd().endsWith('?');
    return { kind: 'bid', amount: best.amount, sure: best.clear && !talk };
  }
  // "Pass" in a sentence of a few words is a pass, however it is dressed: "Okay, pass." "Nah, pass on that."
  const shortPass = sentences.some((sentence) => /\bpass\b/.test(sentence) && sentence.split(/\s+/).length <= 4);
  return shortPass || LET_GO_PATTERN.test(text) ? { kind: 'let-go' } : null;
}

/** Every plain number from 0 to 999 in a spoken line, in the order said: "Uh, thirty. No, forty-five." -> [30, 45]. */
export function numbersIn(said: string): number[] {
  const text = said.toLowerCase().replace(/,/g, '');
  const out: number[] = [];
  for (const match of text.matchAll(new RegExp(`\\b(${NUMBER})\\b`, 'g'))) {
    // "a hundred" is a number; the "one" in "that one" is not, but it cannot be told apart here, so callers decide what a stray small number means.
    const value = toNumber(match[1]!);
    if (value !== null) out.push(value);
  }
  return out;
}

/**
 * One amount of any size, the way people say ages, salaries and prices: "42", "$42k", "forty-two thousand",
 * "150,000", "1.5 million", "a hundred and fifty grand". Null when the text is not exactly one amount.
 */
export function spokenValue(said: string): number | null {
  const text = said.toLowerCase().replace(/[,$]/g, '').replace(/\b(?:dollars?|bucks?|years?(?: old)?|a year)\b/g, '').trim().replace(/[.?!]+$/, '').trim();
  const match = new RegExp(`^(\\d+(?:\\.\\d+)?|${NUMBER})\\s*(k|thousand|grand|m|mil|million|billion)?$`).exec(text);
  if (!match) return null;
  const base = /^\d/.test(match[1]!) ? Number(match[1]) : toNumber(match[1]!);
  if (base === null || !Number.isFinite(base)) return null;
  const scale = !match[2] ? 1 : /^(k|thousand|grand)$/.test(match[2]) ? 1e3 : match[2] === 'billion' ? 1e9 : 1e6;
  return Math.round(base * scale);
}
