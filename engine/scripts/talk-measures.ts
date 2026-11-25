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

/**
 * A line that hurries him: tells him to be quick, to bid, guess or decide now, to move on, or counts
 * the time at him. Nobody in the reference Shorts needs it (the cut does the pacing), and it is the
 * creator's own rule that Gremlin never does it (19 Nov: "This round is dragging" was taken out; 25
 * Nov: "Just bid." was its dodge of his question about the category).
 */
const RUSHES = new RegExp(
  [
    `\\bhurry(?: up)?\\b`,
    `\\bany day now\\b`,
    `\\btick[- ]?tock\\b`,
    `\\bclock(?:'s| is) ticking\\b`,
    `\\btime(?:'s| is) (?:up|running out)\\b`,
    `\\brunning out of time\\b`,
    `\\b(?:we|i) (?:don'?t|do not) have all day\\b`,
    `\\bmake up your mind\\b`,
    `\\b(?:just|so|come on,?|go on,?) (?:bid|guess|pick one|decide)\\b`,
    `\\bin or out\\b`,
    `\\b(?:guess|bid|decide|pick) already\\b`,
    `\\b(?:bid|guess) or (?:pass|fold|give up)\\b`,
    `\\blet'?s move (?:it|on)\\b`,
    `\\b(?:you'?re|you are) taking (?:forever|ages|so long)\\b`,
    `\\b(?:still|you) thinking\\?`,
    `\\b${NUM} seconds? (?:left|to go)\\b`,
  ].join('|'),
  'i',
);
export const rushesHim = (text: string): boolean => RUSHES.test(tidy(text));

/**
 * A guess out loud at what is still to come in the game ("I bet a car is coming.", "I'm holding out
 * for the big stuff."). About 28 lines in 12 of the 15 labelled build-off Shorts do it, and its pattern
 * hits in 24 of 80 (the auction study, 2026-11-25); Gremlin said it was saving but never what for.
 */
const EXPECTS = new RegExp(
  [
    `\\b(?:is|are|'s|'re) (?:still )?(?:coming|to come|on (?:the|its) way)\\b`,
    `\\bstill (?:to come|coming)\\b`,
    `\\b(?:there'?s|there is|there are) (?:gonna|going to) be\\b`,
    `\\b(?:i'?m|i am) (?:waiting|holding out|hoping) for\\b`,
    `\\bsaving(?: (?:it|up|myself|my \\w+))? for\\b`,
    `\\bholding out for\\b`,
    `\\bwait(?:ing)? (?:for|till|until) (?:the|a|an|something)\\b`,
  ].join('|'),
  'i',
);
export const guessesWhatIsComing = (text: string): boolean => EXPECTS.test(tidy(text));

/** Collecting on such a guess, or paying for it: it came ("Called it."), or it never did ("Never came. Threw it away for nothing."). */
const COLLECTS = /\b(?:i knew it|knew it|called it|told (?:you|ya)|there it is|never (?:came|showed(?: up)?|turned up)|(?:didn'?t|did not) (?:come|show up|turn up)|for nothing|should(?:'ve| have) (?:kept|bought|got|taken))\b/i;
export const collectsOnAGuess = (text: string): boolean => COLLECTS.test(tidy(text));

/**
 * A line about what a mystery draft is for, by its words: the words draft, category or theme, a
 * sentence that says what "it" or "this" is ("It's definitely silent films."), or what we are
 * building. It misses a hunch said bare ("People to hang out with?"), which the judge catches: this
 * is the free count for a scripted game, the judged one is the one to trust. On the three real
 * mystery drafts of 2026-11-21 it finds 2, 4 and 0 lines before the reveal.
 */
const ON_THE_CATEGORY = /\b(?:draft|category|theme)\b|\b(?:it'?s|it is|this is|is it|is this|has to be|must be|gotta be|got to be)\s+(?:definitely|clearly|obviously|probably|totally|for sure|all about|about)\b|\bwe'?re (?:building|drafting|making|doing|picking|collecting) (?:a|an|the|some)\b|\b(?:stuff|things|gear) (?:for|to)\b/i;
/** The sentences of a line that talk about the category, or none. */
export const categorySentences = (text: string): string[] => sentences(text).filter((part) => ON_THE_CATEGORY.test(part));
/** Said as a guess or asked: the hedge words, or a question (9 hedged and 4 asked of 20 guesses in the ten muted drafts). */
export const saidAsAGuess = (sentence: string): boolean => hedges(sentence) || /\?/.test(sentence) || /\b(?:i bet|could be|feels like|smells like|sounds like|looks like|i reckon)\b/i.test(tidy(sentence));
/** Said as certain: rank 15 of the plan of 2026-11-25 asks for none of these on the category (10 of its 10 statements were flat-certain, "definitely" in five). */
export const saidSure = (sentence: string): boolean => /\b(?:definitely|clearly|obviously|for sure|no doubt|guaranteed|a hundred percent|100 percent)\b/i.test(tidy(sentence));

/** His question about what the draft is: every real mystery session opened on one (seven asks in three). */
export const asksWhatTheDraftIs = (text: string): boolean =>
  /\bwhat (?:are|were) we (?:even )?(?:drafting|doing|building|bidding|buying)\b|\bwhat(?:'s| is| are) (?:this|these|the|we) (?:draft |category |drafting |all )?(?:for|about)\b|\bwhat(?:'s| is) (?:the|this) (?:category|draft|theme)\b|\bwhat (?:do|did) you (?:think|reckon|guess)\b[^.?!]{0,40}\b(?:draft|drafting|category|this is|it is|for|about)\b|\bwhat(?:'s| is) your (?:guess|hunch|theory)\b/i.test(tidy(text));

/** Its question to him about what he thinks the draft is (rank 15: one cue a game asks it). "Is this a camping draft?" is its own hunch, asked. */
export const asksHisGuess = (text: string): boolean =>
  /\?/.test(text) && /\b(?:your (?:guess|hunch|theory)|what do you (?:think|reckon|guess)|what(?:'s| is| are) (?:this|we|the) (?:draft|category|drafting|for|about)|any (?:idea|guesses?) (?:what|on))\b/i.test(tidy(text));

/** A bid weighed out loud, by how the plan asks for it (rank 28): a question to itself that starts "Do I", "Is it", "If I" or "Should I". */
export const weighsOutLoud = (text: string): boolean => /^(?:do i|is it|if i|should i)\b/i.test(tidy(text).replace(/^\W+/, ''));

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
