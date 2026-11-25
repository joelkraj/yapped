/**
 * What a script can count in a line of talk: for the scorecard (ref-scorecard.ts), which sets a game
 * beside the Shorts it is measured against.
 *
 * The word lists here are the ones the studies of 2026-11-25 counted the reference hosts and Gremlin
 * with (the persona audit's for the hedges, the advert words, the bare move and the sentence count;
 * the auction study's for the first word), so a number printed from them can be set beside the
 * studies' own. They live in code and nowhere else: a word named in a prompt gets said.
 */

const NUM = '(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|\\$?\\d+)';
/** A bid and nothing else: the number, with or without the few words people put in front of one. */
const BARE_BID = new RegExp(`^\\W*(?:(?:i'?ll (?:go|bid|say|do|start at)|i'?m (?:going|at)|i bid|make it|okay|ok|fine|alright|all right|yeah|no|and)\\W+)*${NUM}(?:\\W+(?:dollars?|bucks?))?\\W*(?:${NUM}\\W*(?:dollars?|bucks?)?\\W*)*$`, 'i');
/** A thing given up and nothing else, in either show's words ("Take it." in the build-off, "You got it." in the mystery draft). */
const BARE_GIVE = new RegExp(`^\\W*(?:(?:okay|ok|fine|alright|all right|yeah|nah|no|ugh)\\W+)*(?:take (?:it|him|her|them)|you (?:can )?(?:have|got) (?:it|him|her|them)|(?:i'?m )?out|i pass|pass|(?:it|he|she)(?:'?s| is) (?:all )?yours|all yours|keep (?:it|him|her|them))\\W*(?:for ${NUM}(?: dollars?| bucks?)?)?\\W*$`, 'i');

const tidy = (text: string) => text.replace(/\[[^\]]*\]/g, ' ').replace(/’/g, "'").trim();
const sentences = (text: string) => tidy(text).split(/(?<=[.!?…])\s+/).filter((part) => /\w/.test(part));

/**
 * A bare bid or give-up: every sentence of the line is one ("Take it. It is all yours."). The shares
 * the references are counted in are of the lines that are NOT this, because four lines in ten of
 * theirs are a bare move and the talk is the rest.
 */
export const isBareMove = (text: string): boolean => {
  const parts = sentences(text);
  return parts.length > 0 && parts.every((part) => BARE_BID.test(part) || BARE_GIVE.test(part));
};

/** How many sentences a line is. */
export const sentencesIn = (text: string): number => sentences(text).length;

const firstWord = (text: string) => /[a-z']+/.exec(tidy(text).toLowerCase())?.[0] ?? '';
/** Whether a line opens on the speaker ("I", "I'm", "I'll", "my"): a quarter of the hosts' talk does. */
export const opensOnI = (text: string): boolean => ['i', "i'm", "i'll", "i'd", "i've", 'my'].includes(firstWord(text));

/** An opinion said as one: the words the hosts hedge with (8.2 lines in 100 in the build-off Shorts, 9.6 in the mystery draft). */
const HEDGE = /\b(?:i think|i guess|i mean|maybe|probably|kind of|kinda|sort of|i don'?t know|might|not sure|i feel like|honestly)\b/i;
export const hedges = (text: string): boolean => HEDGE.test(tidy(text));

/** Words that only make a thing sound bigger or surer, the kind an advert uses: 1.5 to 1.9 lines in 100 in all three shows, 15.7 from Gemini Live. */
const ADVERT = /\b(?:absolute(?:ly)?|complete(?:ly)?|total(?:ly)?|literal(?:ly)?|definite(?:ly)?|massive|pure(?:ly)?|ultimate|incredibl[ey]|entire(?:ly)?|clearly|obviously|perfect(?:ly)?|exactly|seriously|genuinely|basically|utterly|insane(?:ly)?|ridiculous(?:ly)?|actual(?:ly)?)\b/i;
export const advertWords = (text: string): boolean => ADVERT.test(tidy(text));

/** The mark of a point conceded and then countered in the same breath. */
export const butOrThough = (text: string): boolean => /\b(?:but|though)\b/i.test(tidy(text));

/**
 * A sum of money said in passing: what one has left, what the other spent, a price thrown back, what
 * one would have paid. Read by the words around the number, so "ten years of food" is not one. A
 * pattern, as it was in the study: it misses some and about one hit in seven is not money.
 */
const SUM = new RegExp(
  [
    `\\$\\s?\\d+`,
    `\\b${NUM}\\s+(?:dollars?|bucks?)\\b`,
    `\\b(?:for|at|to|spent|spend|paid|pay|paying|worth|cost|costs|have|has|had|got|only|last|with|down to|up to|past|over|under|than)\\s+(?:like\\s+|just\\s+|about\\s+|my\\s+|your\\s+|a\\s+)?${NUM}\\b(?!\\s+(?:years?|hours?|minutes?|seconds?|days?|weeks?|months?|times?|things?|items?|slots?|picks?|questions?|of\\b|more\\b|people|guys?|players?))`,
    `\\b${NUM}\\s+(?:left|to spend|to my name|in the bank)\\b`,
  ].join('|'),
  'i',
);
export const saysASum = (text: string): boolean => SUM.test(tidy(text));

/** Whether a question starts on its question word, with nothing in front of it (91% of the card-on-head questions do). */
export const startsOnQuestion = (text: string): boolean =>
  /^(?:am|are|is|was|were|do|does|did|can|could|would|will|have|has|had|should|who|what|when|where|why|how|which|whose)\b/i.test(tidy(text).replace(/^\W+/, ''));

const STOP = new Set('the a an of to for and or but is it its i you your my me that this in on at with not no so do got get have what are was be just they them'.split(' '));
/** Plain words, with the commonest short forms written out: a cue says "it is" and the voice says "it's". */
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/\b(it|that|there|he|she|what|who|here)'s\b/g, '$1 is')
    .replace(/\b(you|we|they)'re\b/g, '$1 are')
    .replace(/\bi'm\b/g, 'i am')
    .replace(/\b(i|you|we|they)'ve\b/g, '$1 have')
    .replace(/\b(i|you|we|they|he|she|it|that)'ll\b/g, '$1 will')
    .replace(/[^a-z0-9' ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/** A line as plain words, with every phrase in `leave` taken out (a gap is left where it was, so no run of words crosses it). */
const wordsLess = (text: string, leave: string[]): string[] => {
  let rest = ` ${plain(text)} `;
  for (const phrase of leave.map(plain).filter((one) => one.includes(' ')).sort((a, b) => b.length - a.length)) rest = rest.split(` ${phrase} `).join(' # ');
  return rest.trim().split(' ');
};

/**
 * The first run of `size` words a line has in common with a cue, or null. A run of small words alone
 * ("that is not a") is anybody's English, so two of the words have to carry something. This is how a
 * recited cue shows up in a log: "about how they bid like it is somebody else's money" came back as
 * "You bid like it's somebody else's money." (2026-11-20). `leave` is what a cue names that is the
 * line's to say anyway (the name of the thing on the table, his own words quoted back to it).
 */
export const sharedRun = (line: string, cue: string, leave: string[] = [], size = 4): string | null => {
  const cueWords = wordsLess(cue, leave);
  const runs = new Set<string>();
  for (let i = 0; i + size <= cueWords.length; i++) runs.add(cueWords.slice(i, i + size).join(' '));
  const words = wordsLess(line, leave);
  for (let i = 0; i + size <= words.length; i++) {
    const run = words.slice(i, i + size);
    if (!run.includes('#') && runs.has(run.join(' ')) && run.filter((word) => !STOP.has(word)).length >= 2) return run.join(' ');
  }
  return null;
};
