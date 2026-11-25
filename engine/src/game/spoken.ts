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

/**
 * An opening bid of zero, as the creator says one: "Zero." "I'll go zero." "I'll take it for nothing."
 * "For free." In the muted drafts of The Last Picks it means "mine unless you want it": 18 of 64
 * openers (28%), and 15 of 64 things sold for nothing (counted 2026-11-25). Read only where a game
 * asks for it (a secret category, with no bid on the thing yet: see `readSpokenMove`), and never from
 * a question, a refusal or a sentence about somebody else. "Nothing." alone is not one: that is also
 * what anyone says when asked what they are thinking. (None of these has met the ears' spellings yet.)
 */
const ZERO_ALONE = /^(?:(?:okay|ok|fine|all right|alright|yeah|yes|um+|uh+|well|so|then|and)[\s.]+)*\$?(?:zero|0)(?:\s+(?:dollars?|bucks?))?[.!]*$/;
// (The zero ends what is said, or only money, the thing or a shrug comes after it: "I'd say zero people
// want that." opened a thing at zero, and it could go to them for nothing. 2026-11-25.)
const ZERO_BID = /\b(?:bid|go|say|open(?: it)?(?: at| with)?|start(?: it)?(?: off)?(?: at| with)?|i'm at|i am at)\s+\$?(?:zero|0)(?:\s+(?:dollars?|bucks?))?(?:\s+(?:for|on)\s+(?:it|him|her|them|that|this)(?:\s+(?:one|thing))?)?(?:\s+(?:then|i guess|for now))?[.!]*$/;
const FOR_NOTHING =
  /\b(?:i'll|i will|i'd|i would|i'm gonna|i am gonna|i'm going to|i am going to|let me|i)\s+(?:just\s+)?(?:take|have|grab|get)\s+(?:it|him|her|them|that|this|that thing|this thing)\s+for\s+(?:nothing|free|zero)\b|^(?:(?:okay|ok|fine|yeah|well|so|then)[\s.]+)*(?:mine\s+)?for\s+(?:nothing|free|zero)[.!]*$/;
const opensAtZero = (sentence: string) => {
  const one = sentence.trim();
  if (!one || one.endsWith('?') || NEGATED.test(one) || ABOUT_SOMEONE_ELSE.test(one)) return false;
  return ZERO_ALONE.test(one) || ZERO_BID.test(one) || FOR_NOTHING.test(one);
};

/**
 * The game move in a spoken line, if there is one. With several amounts in a line, the last one wins.
 * With `zeroOpens`, a bid of zero is read as well (amount 0): the caller says when one can be made.
 */
export function readSpokenMove(said: string, opts: { zeroOpens?: boolean } = {}): SpokenMove {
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
  // No number above zero in it: where zero can open, "Zero." and "I'll take it for nothing." do. ("Zero.
  // Actually two." is neither: the two is not plainly a bid, and the zero was taken back.)
  if (opts.zeroOpens && !numbersIn(text).some((n) => n > 0) && sentences.some(opensAtZero)) return { kind: 'bid', amount: 0, sure: true };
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

/**
 * ...and, where "You got it." gives a thing up (a draft whose category is a secret), the same words
 * with the price in them: "You got it for five." It was read as neither a bid nor a give-up, and the
 * creator heard the thing given up while the board did not move (2026-11-25). Only there, as "You got
 * it." is: in a build-off they are as often praise.
 */
const GOT_IT_QUOTE = new RegExp(
  String.raw`(?:^|[,;:${String.fromCharCode(0x2014)}]\s*)(?:(?:fine|okay|ok|alright|all right|nah|no|ugh|whatever|well|then|so|yeah|just|man|bro)[, ]+)*you got (?:it|him|her|that|this|them)(?: one)?\s+(?:for|at)\s+(?:just |only )?\$?(${NUMBER})\b(?!\s+(?:years?|days?|minutes?|seconds?|if|unless)\b)`,
  'g',
);

function handoverPrices(sentence: string, gotIt = false): number[] {
  const text = sentence.toLowerCase().replace(/’/g, "'").trim();
  if (text.endsWith('?') || NOT_GIVING.test(text) || /\b(?:if|unless) you\b/.test(text)) return [];
  return [...text.matchAll(HANDOVER_QUOTE), ...(gotIt ? text.matchAll(GOT_IT_QUOTE) : [])].map((match) => toNumber(match[1]!)!);
}

/** A give-up of the cohost's at a price that is not the standing one. With `gotIt`, as for cohostGivesUp. */
export function wrongHandoverPrice(line: string, standing: number, gotIt = false): boolean {
  return line.split(/(?<=[.!?])\s*/).some((sentence) => handoverPrices(sentence, gotIt).some((price) => price !== standing));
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
/** The bid said in so many words, wherever it sits in the sentence: "I'll go six", "I'm going six", "Make it seven". */
const SAYS_ITS_BID = COHOST_BIDS[3]!;
/** What it has left: "I've got seven left." "Seven left, so no." "You have $4 left, pal." */
const WHAT_IS_LEFT = new RegExp(`\\b${NUMBER}(?:\\s+(?:dollars?|bucks?))?\\s+left\\b`);
/**
 * A bid weighed out loud, not made: "If I go eight that's my whole board." "Do I go five here." "Should I go five?"
 * (And "Is it worth eight to me.": the three ways the auction asks for such a line to start are "Do I",
 * "Is it" and "If I", see blind-auction.ts.)
 */
const WEIGHS_A_BID = /^(?:(?:okay|ok|so|well|but|and|man|ugh|hm+|like|wait|hold on)[,. ]+)*(?:(?:if|do|should|can|could|would|when|unless)\s+i|is\s+it)\b/;
/** Whether a sentence of the cohost's is a bid being weighed out loud (see readCohostBid): talk, with its answer still to come. */
export const weighsABid = (sentence: string): boolean => {
  const text = sentence.toLowerCase().trim();
  return WEIGHS_A_BID.test(text) && !THEN_BIDS.test(text);
};
/** ...unless the weighing ends in the bid itself, after a comma: "If I have to, I'll go eight." */
const THEN_BIDS = new RegExp(`,\\s*(?:then\\s+)?i'?ll (?:go|bid|do|say)\\s+\\$?${NUMBER}\\b`);
/** A bid in so many words that closes the sentence after a comma, whatever came before it: "Eh, not my thing, I'll go two." (see readCohostBid) */
const TAKE_THEN_BID = new RegExp(`[,;:\\u2014]\\s*(?:so |then |but |and )?i'?ll (?:go|bid)\\s+\\$?(${NUMBER})(?: dollars?| bucks?)?[.!]*$`);
/** The cohost's opening bid of zero: the word alone, or with something riding on it after a comma ("Zero, I guess."), never "Zero chance." */
const ZERO_OPENER = /^(?:(?:okay|ok|fine|yeah|well|so|then|ooh|oh|ugh)[, ]+)*\$?(?:zero|0)(?: dollars?| bucks?)?(?:\s*[,;:—-]\s*\S.*)?[.!]*$/;
/**
 * A number thrown back at the front of a sentence, with something after it: "Seven? ...", "Seven, ...".
 * With the category a secret, a give-up after it makes the two of them a give-up (see readCohostBid).
 */
const ECHO_FIRST = new RegExp(`^(?:(?:okay|ok|fine|no|nah|yeah|then|so|ooh|oh|ugh|wow|whoa)[, ]+)*\\$?${NUMBER}(?: dollars?| bucks?)?\\s*[,;:?!\\u2014-]+\\s*(?=\\S)`);
/** ...or said in so many words: "I'll start at zero." "I'll go zero." "I'll take it for nothing." */
const ZERO_SAID = /\bi'?ll (?:(?:go|bid|do|say|start(?: it)?(?: off)?(?: at| with)?|open(?: it)?(?: at| with)?)\s+\$?(?:zero|0)\b|take (?:it|him|her|them|that|this) for (?:nothing|free|zero)\b)/;

/**
 * The bid in a sentence the COHOST said, when bids are made by saying them. The creator's reader above
 * is careful about talk that only mentions money; the cohost's bids come in the shapes it is asked to
 * use, a number with a reason or a jab riding on it, and one in ten of those went unread: the creator
 * heard "Six, try me" and got the item for five. A question and a refusal are still not bids.
 *
 * With `blind` (a draft whose category is a secret) three more shapes are bids, each one the game asks
 * for there: an opening bid of zero ("Zero." "I'll start at zero.", read as 0: the game says when one
 * can be made); "I'll go" and the number with a doubt riding on it after a comma, whatever the doubt
 * says ("I'll go four, I don't know what it is." was kept off the board by its "don't"); and the
 * number with "and I" or "but I" after it ("Two and I have no idea what this is.").
 */
export function readCohostBid(sentence: string, blind = false): number | null {
  const text = sentence.toLowerCase().trim();
  if (handoverPrices(text).length) return null;
  if (blind && text && !text.endsWith('?')) {
    // Their number thrown back and the thing given up in one breath is no bid, written down with a comma
    // or with its question mark: "Seven, you got it." "Seven? You can have it." (2026-11-25: the auction
    // now deals that give-up about one time in four, as the muted drafts' hosts say it, see ECHO_SHARE in
    // blind-auction.ts; read as a bid of their own number, the give-up after it was never taken.)
    if (ECHO_FIRST.test(text) && cohostGivesUp(text.replace(ECHO_FIRST, ''), true)) return null;
    const rides = new RegExp(`^(?:(?:okay|ok|fine|no|nah|yeah|then|so|ooh|oh|ugh)[, ]+)*(?:i'?ll (?:go|bid|do|say)\\s+\\$?(${NUMBER})(?: dollars?| bucks?)?\\s*[,;:\\u2014]\\s*\\S|\\$?(${NUMBER})(?: dollars?| bucks?)?\\s+(?:and|but)\\s+i\\b)`).exec(text);
    const amount = rides ? toNumber(rides[1] ?? rides[2]!) : null;
    if (amount !== null && amount > 0) return amount;
    if (ZERO_OPENER.test(text) || ZERO_SAID.test(text)) return 0;
  }
  // The number first and something riding on it after a comma is a bid whatever the rest says: "Nine,
  // I'm not dying of smallpox." was heard as nine, and the "not" kept it off the board.
  const led = text.endsWith('?') ? null : new RegExp(`^(?:(?:okay|ok|fine|no|nah|yeah|then|so|ooh|oh|ugh)[, ]+)*\\$?(${NUMBER})(?: dollars?| bucks?)?\\s*[,;:\\u2014]\\s*\\S`).exec(text);
  if (led) {
    const amount = toNumber(led[1]!);
    if (amount !== null && amount > 0) return amount;
  }
  // A word on the thing and then the bid in so many words, closing the sentence after a comma, is the
  // bid whatever the word was: "Eh, not my thing, I'll go two." (2026-11-25: an opener of the build-off
  // now and then carries a take on the thing first, see openingTake in blind-auction.ts. Said in one
  // sentence, a take with a "not" in it would have kept the bid that closes it off the board.)
  const closes = text.endsWith('?') ? null : TAKE_THEN_BID.exec(text);
  if (closes) {
    const amount = toNumber(closes[1]!);
    if (amount !== null && amount > 0) return amount;
  }
  if (!text || text.endsWith('?') || NEGATED.test(text) || /\b(?:doesn'?t|don'?t|won'?t|can'?t|isn'?t)\b/.test(text)) return null;
  // Money said in passing is talk (2026-11-25: the hosts of fifteen reference Shorts say a sum outside
  // a bid about 3.5 times each, and the cohost said none, because any number it said was a bid). Of 34
  // such sentences 26 already read as talk here: every one that starts with "I" or "You" and puts the
  // number after have, got, paid, spent or gone to. Two shapes did not: a bid weighed out loud, and
  // what is left. (Both come after the number-first reading above and give way to a bid said in so
  // many words: "Six, and I've got ten left." and "I'll go six, I've got ten left." were heard as six,
  // and the board has to match what was heard.)
  if (WEIGHS_A_BID.test(text) && !THEN_BIDS.test(text)) return null;
  if (WHAT_IS_LEFT.test(text) && !SAYS_ITS_BID.test(text)) return null;
  for (const pattern of COHOST_BIDS) {
    const amount = toNumber(pattern.exec(text)?.[1] ?? '');
    if (amount !== null && amount > 0) return amount;
  }
  const move = readSpokenMove(sentence);
  return move?.kind === 'bid' && move.sure ? move.amount : null;
}

/**
 * "You got it.", as the words that give a thing up: at the start of a sentence or after a comma, and
 * then the end, a comma with more behind it, or "and". ("You got it wrong." and "You got it for a
 * steal." have the words in them and give nothing up.)
 */
const YOU_GOT_IT =
  /(?:^|[,;:—-]\s*)(?:(?:fine|okay|ok|alright|all right|nah|no|ugh|whatever|well|then|so|yeah|just|man|bro)[, ]+)*you got (?:it|him|her|them|that(?: one)?|this one)(?:[, ]+(?:man|bro|buddy|dude|then))?\s*(?:[.!]*$|[,;:—-]\s*\S|\s+and\b)/;
/**
 * The creator saying "You got it." to give a thing up. The game says when that can be what it means
 * (the cohost holds the bid): here it is only whether the words are there, in a line with no number
 * in it, that is not a question and not the opposite ("No way you got it.").
 */
export function saysYouGotIt(said: string): boolean {
  const text = said.toLowerCase().replace(/’/g, "'").trim();
  if (numbersIn(text.replace(/\b(?:that|this) one\b/g, '')).length) return false;
  return text.split(/(?<=[.!?])\s+/).some((sentence) => {
    const one = sentence.trim();
    return !!one && !one.endsWith('?') && !NOT_GIVING.test(one) && YOU_GOT_IT.test(one);
  });
}

/**
 * A sentence of the cohost's that gives the item up, in the forms people give things up in: "Take it."
 * "Take it for six." "Fine, you can have him." "I'm out." Not the taunts built on the same words
 * ("Have it your way." "Take that!" "Keep it coming."), which would hand the item over mid-fight.
 *
 * With `gotIt` (a draft whose category is a secret), "You got it." gives the thing up as well: it is
 * how 31 of 55 give-ups are said in the muted drafts of The Last Picks, about half of them with a doubt
 * in the same breath ("You got it, I have no idea what that is."). As plain words they are also praise,
 * so only where the game asks for them, and never with more hanging straight off them ("You got it wrong.").
 */
export function cohostGivesUp(sentence: string, gotIt = false): boolean {
  // (There, their number thrown back first is part of the give-up, "Seven? You got it.", when the two are
  // written down as one: see readCohostBid. 2026-11-25.)
  const text = gotIt ? sentence.toLowerCase().trim().replace(ECHO_FIRST, '') : sentence.toLowerCase().trim();
  if (!text || text.endsWith('?')) return false;
  // (The doubt that rides on "You got it" is its own: "You got it, I wouldn't give a dollar for that."
  // gives the thing up, and was read as the opposite for its "wouldn't give". Only the words up to the
  // give-up are looked at for that. 2026-11-25.)
  const gave = gotIt ? YOU_GOT_IT.exec(text) : null;
  if (gave && !NOT_GIVING.test(text.slice(0, gave.index + gave[0].length))) return true;
  if (NOT_GIVING.test(text)) return false;
  if (handoverPrices(text, gotIt).length) return true;
  // Naming the thing and not "it", as a writer with a free hand does: "You can have the tub." "Keep the
  // cinema." "I'm out on the tub." "Enjoy your movies." (Each went unread in a test game on GPT-6.2 Sol,
  // and five seconds later it had to be asked again and gave the item up a second time.)
  const bare = text.replace(/,/g, '');
  // ("I'm good" in front counts like "fine" in front: "I'm good, you can have it." went unread, 2026-11-25.
  // "I'm good." alone is not a give-up: it is as often the answer to something they asked.)
  // (And its address words, bro, dude and man, since the review of 2026-11-25: "Bro, take it." and
  // "Dude, it's yours." left the item sitting, while "Okay, take it." was read. The chain takes the word
  // out only once its slang share is spent.)
  if (/^(?:(?:fine|okay|ok|alright|all right|nah|no|ugh|whatever|well|then|so|yeah|just|i'?m good|i am good|bro+|du+de+|man)\s+)*(?:you can |go ahead and )?(?:take|have|keep) (?:the|this) [\w' -]{2,40}[.!]*$/.test(bare)) return true;
  if (/^(?:(?:fine|okay|ok|alright|all right|nah|no|ugh|whatever|well|then|so|yeah|i'?m good|i am good|bro+|du+de+|man)\s+)*(?:i'?m out(?: on [\w' -]{2,40})?|enjoy (?:your|the) [\w' -]{2,40})[.!]*$/.test(bare)) return true;
  // With something riding on it after a comma or an "and": "Take it, have fun." "Take it and choke."
  // (It went unread, and the item sat on the creator's bid for twenty seconds.) Not "Take it or leave it".
  if (new RegExp(`^(?:(?:fine|okay|ok|alright|all right|nah|no|ugh|whatever|well|then|so|yeah|just|i'?m good|i am good|bro+|du+de+|man)[, ]+)*(?:you (?:can )?|go ahead and )?(?:take|have|keep) (?:it|him|her|them)(?: then)?(?: for \\$?(?:${NUMBER}))?(?: (?:dollars?|bucks?))?\\s*(?:[,;:\\u2014-]\\s*(?!or\\b|if\\b|unless\\b|but\\b|i dare\\b)\\S|\\s+and\\b)`).test(text)) return true;
  return new RegExp(`^(?:(?:fine|okay|ok|alright|all right|nah|no|ugh|whatever|well|then|so|yeah|just|i'?m good|i am good|bro+|du+de+|man)\\s+)*(?:(?:you (?:can )?|go ahead and )?(?:take|have|keep) (?:it|him|her|them)(?: then)?(?: for \\$?(?:${NUMBER}))?(?: (?:dollars?|bucks?))?|i pass|i'?m out|i fold|(?:it|he|she)(?:'s| is) (?:all )?yours|all yours|too rich for me)[.!]*$`).test(text.replace(/,/g, ''));
}
