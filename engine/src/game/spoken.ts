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
  new RegExp(`\\b(?:bid|go|raise(?: it| you)?(?: to)?|make it|say|i'm saying|i am saying|open(?: it)?(?: at| with)?|start(?: it)? at)\\s+\\$?(${NUMBER})\\b`, 'g'),
  // "Give it to me for two." "I'll have it for six." "Mine for four." (Said to a cohost that had bid one,
  // the first of these went unread for ten seconds: "The producer's not giving it to me.")
  new RegExp(`\\b(?:give|sell|hand)\\s+(?:it|him|her|that|this|them)\\s+(?:to\\s+me|over|here)\\s+for\\s+\\$?(${NUMBER})\\b`, 'g'),
  new RegExp(`\\b(?:i'll have|i will have|i want|mine|it's mine|it is mine)\\b[^.?!]{0,15}?\\bfor\\s+\\$?(${NUMBER})\\b`, 'g'),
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
  /\b(?:i(?:'ll| will|'m gonna| am gonna|'m going to| am going to| have to|'ll have to| gotta| got to| guess i| guess i'll| think i'll| just)? pass|i(?:'m| am) (?:out(?! of)|passing)|i(?:'m| am) done(?! (?:with|talking|arguing|playing))|pass(?:ing)? on (?:it|him|her|that|this)|you (?:can |could |go ahead and )?(?:have|take|keep) (?:it|him|her|that|them)|(?:it|he|she|that)(?:'s| is) (?:all )?yours|all yours|not bidding|no bid|i fold|too rich for me)\b|^pass[.!]*$/;
/**
 * The opposite of giving up, said with the same words: "I'm not letting you have it", "No way you can
 * have it", "I will never pass on a doctor", "If I pass you get it for nothing". Every one of these
 * read as a pass, and with the cohost's bid standing a pass sells the item.
 */
const NOT_GIVING =
  /\b(?:not|never|won't|wouldn't|can't|cannot|ain't|don't|didn't)\b(?:\s+[a-z']+){0,3}?\s+(?:let(?:ting)?|pass(?:ing)?|fold(?:ing)?|giv(?:e|ing))\b|\bno way\b|\b(?:if|unless|until|before|when|why would|should|make) (?:i|me) (?:pass|fold)\b/;
/**
 * Handing over the opening, not the item: "You go." "Go ahead." "Your turn." Only as a sentence of its
 * own. Inside a longer one it is talk ("Go ahead, tell me how a hot tub helps"), and that gave the item
 * away as well.
 */
const YOU_OPEN =
  /^(?:(?:okay|ok|fine|all right|alright|nah|no|man|bro|dude|buddy|well|so|yeah|then)\s+)*(?:you go(?: first| ahead)?|you open|you start|go ahead|your turn|just go)(?:\s+(?:man|bro|buddy|dude|then|first|already))?[.!]*$/;

/**
 * Handing the item over, which is how most items end on camera: "Take it." "Take it for six."
 * "Fine, you can have it for eight." The number in it is the price being conceded, not a bid, so
 * this is checked before anything is read as a bid. It has to open the sentence or follow "you":
 * "I'll take it for six" is still a bid.
 */
const HAND_OVER =
  /^(?:(?:okay|ok|fine|all right|alright|nah|no|nope|man|bro|dude|just|whatever|ugh|then|well|so|yeah|go ahead(?: and)?)\s+)*(?:(?:take|have|keep)\s+(?:it|him|her|that|them|this)\b|you\s+(?:can\s+|could\s+|go ahead and\s+)?(?:take|have|keep)\s+(?:it|him|her|that|them|this)\b)(?!\s+(?:easy|up|back|slow|slowly|personally|seriously|down|away|off|outside|real|from))/;

export type SpokenMove =
  /** `sure` is false when the line mentions an amount but may just be talk. */
  | { kind: 'bid'; amount: number; sure: boolean }
  /** With `opening`, they only told the other one to go first: that hands over the opening, never an item with a bid on it. */
  | { kind: 'let-go'; opening?: true }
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
    // "Five, five, five." said fast is one bid of five.
    .replace(new RegExp(`\\b(${NUMBER})(?: \\1\\b)+`, 'g'), '$1')
    // "Let's have the next one." is not a bid of a dollar.
    .replace(/\b(next|which|another|other|this|that|last|first) one\b/g, '$1 thing')
    .trim()
    // "I bid three" as a transcriber writes it when it mishears a short line: "a bed 3", "A bit 3.",
    // "Avid 5", "Hago five.", "I go for." Only when the line is nothing else.
    .replace(/^(?:uh+ |um+ )?(?:(?:a |i )?(?:bid|bit|bed|bet)|abid|avid|hago|i go|ago)\s+\$?([a-z0-9-]+)[.!]*$/, (_, n: string) => `i bid ${n === 'for' || n === 'fore' ? 'four' : n === 'to' || n === 'too' ? 'two' : n === 'won' ? 'one' : n}`);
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
  if (sentences.some((sentence) => (HAND_OVER.test(sentence.trim()) && !sentence.trim().endsWith('?')) || handoverPrices(sentence).length)) return { kind: 'let-go' };
  const closing = sentences.at(-1) ?? '';
  const bare = new RegExp(`^(?:okay|ok|fine|all right|alright|no|nah|yeah|yes|um|uh|uhh|and|then|make it|\\s)*\\$?(${NUMBER})(?:\\s+(?:dollars?|bucks?))?[.!]*$`).exec(closing);
  if (bare && sentences.length > 1) {
    const amount = toNumber(bare[1]!);
    if (amount !== null && amount > 0) return { kind: 'bid', amount, sure: true };
  }
  // A number with nothing round it but a groan is a bid, question mark and all: "Oh my god, six?" is
  // someone paying six and hating it. It was read as talk, the board never moved, and the next thirty
  // seconds of a game were the two of them working out what had happened.
  const groaned = new RegExp(`^(?:(?:okay|ok|fine|all right|alright|no|nah|yeah|yes|um+|uh+|and|then|oh|my|god|gosh|wow|whoa|jeez|geez|damn|dang|man|bro|dude|ugh|omg|well|so|make it)[\\s.]*)*\\$?(${NUMBER})(?:\\s+(?:dollars?|bucks?))?[.!?]*$`).exec(closing);
  if (groaned && !HAND_OVER.test(closing.trim())) {
    const amount = toNumber(groaned[1]!);
    if (amount !== null && amount > 0) return { kind: 'bid', amount, sure: true };
  }
  // A pass said in a sentence of its own beats a number that only might be a bid: "I'll pass. You can
  // have Wi-Fi for five." names the price being conceded, and the item sat unsold for 35 seconds.
  // (The service wrote the same breath as "Yeah, you can I'll pass.": the pass closes its sentence.)
  const passes = sentences.some((sentence) => /(?:^|\s)(?:i(?:'ll| will) pass|i(?:'m| am) (?:gonna|going to) pass|i fold)[.!]*$/.test(sentence.trim()) || /^(?:(?:yeah|no|nah|okay|ok|fine|well|so|then|ugh|alright|all right)[,\s]+)*(?:i pass|i(?:'m| am) out)[.!]*$/.test(sentence.trim()));
  if (passes && !best?.clear) return { kind: 'let-go' };
  if (best) {
    const sentence = sentenceAt(text, best.at);
    const talk = NEGATED.test(sentence) || ABOUT_SOMEONE_ELSE.test(sentence) || DESCRIBING.test(sentence) || sentence.trimEnd().endsWith('?');
    return { kind: 'bid', amount: best.amount, sure: best.clear && !talk };
  }
  // Sentence by sentence: a question is not a pass ("Should I pass?"), and neither is the opposite of one.
  // "Pass" in a sentence of a few words is a pass, however it is dressed: "Okay, pass." "Nah, pass on that."
  const gives = sentences.some((sentence) => {
    const one = sentence.trim();
    if (one.endsWith('?') || NOT_GIVING.test(one)) return false;
    // (As the ears wrote one breath of it, with no stops: "Let it pass I let it go you just take it".
    // It went unread, the item sat for 35 seconds, and the two of them argued over who had it.)
    if (/\b(?:i(?:'ll| will)? let it go|let it pass|you (?:just |can |could )?(?:take|have) it)\b/.test(one)) return true;
    // Naming the thing and not "it": "You can have ten years of food." (It went unread after "Alright,
    // I pass.", which did too, and the cohost bid against nobody for forty seconds.)
    if (/^(?:(?:okay|ok|fine|alright|all right|nah|no|yeah|well|so|then|ugh)[,\s]+)*you can (?:have|take|keep) (?!a look|a guess|a seat|your time|my word)\S/.test(one)) return true;
    return LET_GO_PATTERN.test(one) || (/\bpass\b/.test(one) && one.split(/\s+/).length <= 4);
  });
  if (gives) return { kind: 'let-go' };
  return sentences.some((sentence) => YOU_OPEN.test(sentence.trim())) ? { kind: 'let-go', opening: true } : null;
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

// The amount in a handover belongs to the other bidder. "I'll take it for six" is a raise,
// and "take it, I still have six dollars" quotes a budget, not the selling price.
const HANDOVER_QUOTE = new RegExp(
  // A bare imperative takes a pronoun. After "you can have", people also say the item name.
  String.raw`(?:^|[,;:—]\s*)(?:(?:fine|okay|ok|alright|all right|nah|no|nope|ugh|whatever|well|then|so|yeah|just|bro|man|dude|i guess)[, ]+)*(?:(?:go ahead and )?(?:take|have|keep) (?:it|him|her|that|this|them)(?: then)?|you (?:can |could |can just |go ahead and )?(?:take|have|keep) [\w'-]+(?: [\w'-]+){0,5}?|(?:(?:it|he|she|that)(?:'s| is) (?:all )?|all )?yours)\s+(?:for|at)\s+(?:just |only )?\$?(${NUMBER})\b(?!\s+(?:years?|days?|minutes?|seconds?|if|unless|or leave it)\b)`,
  'g',
);

function handoverPrices(sentence: string): number[] {
  const text = sentence.toLowerCase().replace(/’/g, "'").trim();
  if (text.endsWith('?') || NOT_GIVING.test(text) || /\b(?:if|unless) you\b/.test(text)) return [];
  return Array.from(text.matchAll(HANDOVER_QUOTE), (match) => toNumber(match[1]!)!);
}

export function wrongHandoverPrice(line: string, standing: number): boolean {
  return line.split(/(?<=[.!?])\s*/).some((sentence) => handoverPrices(sentence).some((price) => price !== standing));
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

const SOUND = '(?:ooh|oh|ew|ugh|ha|fine|okay|ok|yeah|nah|no|alright|all right|well|so|then)';
const COHOST_BIDS = [
  // The number alone, or after one sound: "Six." "Ooh, four." "Six dollars."
  new RegExp(`^(?:${SOUND}[,!.]?\\s+)?\\$?(${NUMBER})(?:\\s+(?:dollars?|bucks?))?[.!]*$`),
  // The number, then a comma or a dash and whatever rides on it: "Six, try me." "Three, just to spite you."
  new RegExp(`^(?:${SOUND}[,!.]?\\s+)?\\$?(${NUMBER})(?:\\s+(?:dollars?|bucks?))?\\s*[,\\u2014-]\\s*\\S`),
  // "Two dollars for power." "Two dollars and I'm cooking."
  new RegExp(`^\\$?(${NUMBER})\\s+(?:dollars?|bucks?)\\s+(?:for|and|on)\\b`),
  // "I'm going six." "I'll go six, I would die without it." "I'll do six." "Make it seven."
  new RegExp(`\\b(?:i'?m going(?: to)?|i'?ll (?:go|bid|do|say)|i (?:go|bid)|make it)\\s+\\$?(${NUMBER})\\b`),
  // "Six then." "Six it is."
  new RegExp(`^\\$?(${NUMBER})\\s+(?:then|it is)[.!]*$`),
];

/**
 * The bid in a sentence the COHOST said, when bids are made by saying them. The creator's reader above
 * is careful about talk that only mentions money; the cohost's bids come in the shapes it is asked to
 * use, a number with a reason or a jab riding on it, and one in ten of those went unread: the creator
 * heard "Six, try me" and got the item for five. A question and a refusal are still not bids.
 */
export function readCohostBid(sentence: string): number | null {
  const text = sentence.toLowerCase().trim();
  if (handoverPrices(text).length) return null;
  // The number first and something riding on it after a comma is a bid whatever the rest says: "Nine,
  // I'm not dying of smallpox." was heard as nine, and the "not" kept it off the board.
  const led = text.endsWith('?') ? null : new RegExp(`^(?:(?:okay|ok|fine|no|nah|yeah|then|so|ooh|oh|ugh)[, ]+)*\\$?(${NUMBER})(?: dollars?| bucks?)?\\s*[,;:\\u2014]\\s*\\S`).exec(text);
  if (led) {
    const amount = toNumber(led[1]!);
    if (amount !== null && amount > 0) return amount;
  }
  if (!text || text.endsWith('?') || NEGATED.test(text) || /\b(?:doesn'?t|don'?t|won'?t|can'?t|isn'?t)\b/.test(text)) return null;
  for (const pattern of COHOST_BIDS) {
    const amount = toNumber(pattern.exec(text)?.[1] ?? '');
    if (amount !== null && amount > 0) return amount;
  }
  const move = readSpokenMove(sentence);
  return move?.kind === 'bid' && move.sure ? move.amount : null;
}

/**
 * A sentence of the cohost's that gives the item up, in the forms people give things up in: "Take it."
 * "Take it for six." "Fine, you can have him." "I'm out." Not the taunts built on the same words
 * ("Have it your way." "Take that!" "Keep it coming."), which would hand the item over mid-fight.
 */
export function cohostGivesUp(sentence: string): boolean {
  const text = sentence.toLowerCase().trim();
  if (!text || text.endsWith('?') || NOT_GIVING.test(text)) return false;
  if (handoverPrices(text).length) return true;
  // Naming the thing and not "it", as a writer with a free hand does: "You can have the tub." "Keep the
  // cinema." "I'm out on the tub." "Enjoy your movies." (Each went unread in a test game on GPT-6.2 Sol,
  // and five seconds later it had to be asked again and gave the item up a second time.)
  const bare = text.replace(/,/g, '');
  if (/^(?:(?:fine|okay|ok|alright|all right|nah|no|ugh|whatever|well|then|so|yeah|just)\s+)*(?:you can |go ahead and )?(?:take|have|keep) (?:the|this) [\w' -]{2,40}[.!]*$/.test(bare)) return true;
  if (/^(?:(?:fine|okay|ok|alright|all right|nah|no|ugh|whatever|well|then|so|yeah)\s+)*(?:i'?m out(?: on [\w' -]{2,40})?|enjoy (?:your|the) [\w' -]{2,40})[.!]*$/.test(bare)) return true;
  // With something riding on it after a comma or an "and": "Take it, have fun." "Take it and choke."
  // (It went unread, and the item sat on the creator's bid for twenty seconds.) Not "Take it or leave it".
  if (new RegExp(`^(?:(?:fine|okay|ok|alright|all right|nah|no|ugh|whatever|well|then|so|yeah|just)[, ]+)*(?:you (?:can )?|go ahead and )?(?:take|have|keep) (?:it|him|her|them)(?: then)?(?: for \\$?(?:${NUMBER}))?(?: (?:dollars?|bucks?))?\\s*(?:[,;:\\u2014-]\\s*(?!or\\b|if\\b|unless\\b|but\\b|i dare\\b)\\S|\\s+and\\b)`).test(text)) return true;
  return new RegExp(`^(?:(?:fine|okay|ok|alright|all right|nah|no|ugh|whatever|well|then|so|yeah|just)\\s+)*(?:(?:you (?:can )?|go ahead and )?(?:take|have|keep) (?:it|him|her|them)(?: then)?(?: for \\$?(?:${NUMBER}))?(?: (?:dollars?|bucks?))?|i pass|i'?m out|i fold|(?:it|he|she)(?:'s| is) (?:all )?yours|all yours|too rich for me)[.!]*$`).test(text.replace(/,/g, ''));
}
