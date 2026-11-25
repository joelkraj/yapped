/**
 * Two things the best pairs on camera do with each other that the cohost did not (research/chemistry.md),
 * done here as a word in its ear at the moment, not as rules it reads every turn.
 *
 * A boast is collected on. "I guarantee it's gonna be better than lasagna." The next item goes dead
 * last. "You guaranteed it! You guaranteed it!" The cohost called its own shots and never caught the
 * creator's.
 *
 * A verdict is given once. Asked "really think about my lineup, be honest here", it said that its
 * lineup had cooked theirs four times in five lines. A person asked to be honest gives one thing up.
 */

/**
 * Something the creator has just staked themselves on: a prediction, a promise, a boast about this game.
 *
 * Two things were wrong with these over fifteen real sessions (study of 2026-11-25). Three boasts were
 * held and one of them was "Yeah, I promise. Set aside.", which is a promise about procedure: so the
 * words that stake something ("I promise", "I swear", "I bet") only count with the stake after them
 * in the same sentence (see STAKES). And he made at least seven plain boasts the patterns let by, one
 * of which was judged a shot at the cohost ("I always beat you at this game. You have not won a single
 * round." "I win. I completely demolish you."): those are the last three patterns here. Whatever the
 * patterns still miss is the quick model's to call (BOAST in HEARD_JUDGE, laughs.ts).
 */
const BOAST = [
  /\bmark my words\b|\btrust me\b|\bwatch (this|me)\b|\bjust watch\b/,
  /\b(this|that|the)( next)? (one|pick|item)('s| is) (mine|all mine|going (first|last|number one|at one))\b/,
  /\byou('re| are) (not|never) (getting|gonna get|going to get|beating|gonna beat|going to beat|winning)\b/,
  /\byou('ll| will) never\b|\bno way you\b|\byou can't beat\b/,
  /\bi('m| am) (gonna|going to|about to) (win|get|take|crush|destroy|cook|beat|smoke|sweep)\b/,
  /\bi (never|don't|do not) lose\b|\bi('ve| have) (already )?(got|won) this\b|\bi got this\b/,
  /\b(easy|free) (win|money|dub|w)\b|\bthis is (too )?easy\b/,
  /\bthere('s| is) no way (it|this|that|the next)\b/,
  // Their record, as they tell it: "I always beat you at this game." "You have not won a single round."
  /\bi always (win|beat|get|crush|destroy|cook|smoke)\b/,
  /\byou (have not|haven't|have never|never|ain't) (won|win|beat|beaten)\b/,
  // The game called before it is over: "I win." "I completely demolish you." Not "if I win", "do I win",
  // "I think I win", and not the last item ("I win that one").
  /(?<!\b(?:if|then|when|unless|once|until|did|do|does|can|could|would|should|how|may|might|whether|think|thinks|guess|means?|like) )\bi (completely |totally |just |already |easily )?(win\b(?! (this|that|if|when|unless)\b)|(demolish|destroy|crush|smoke|cook|beat) you\b)/,
];
/** The words that stake something, with what follows them in the sentence. */
const STAKES = /\bi (?:can )?(?:guarantee|promise|swear|bet you|bet)\b(.*)$/;
/** After them, a denial about what has already happened is not a stake: "I swear I said four." "I promise I didn't look." */
const ABOUT_THE_PAST = /^(?:you |that )*i (?:said|bid|asked|did|didn't|did not|never (?:said|bid|asked|did)|was|wasn't|was not)\b/;

const plain = (text: string) => text.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();

/** The sentence of a line in which they stake themselves on something, as they said it, or null when there is none. */
function stakedIn(said: string): string | null {
  const words = plain(said).split(' ').length;
  if (words < 3 || words > 30 || said.trim().endsWith('?')) return null;
  for (const sentence of said.trim().split(/(?<=[.!?])\s+/)) {
    const text = plain(sentence);
    if (BOAST.some((pattern) => pattern.test(text))) return sentence.trim();
    // A promise with nothing promised is procedure ("Yeah, I promise."), and so is one about the past.
    const rest = STAKES.exec(text)?.[1]?.trim() ?? '';
    if (rest.split(' ').filter(Boolean).length >= 2 && !ABOUT_THE_PAST.test(rest)) return sentence.trim();
  }
  // (Said across two sentences: "Easy win. Watch this.")
  return BOAST.some((pattern) => pattern.test(plain(said))) ? said.trim() : null;
}

export function isBoast(said: string): boolean {
  return stakedIn(said) !== null;
}

/**
 * Their boast in the few words that are handed back to them: the sentence that stakes something (or,
 * for one only the quick model saw, the first that is about themselves), eight words of it at most.
 * A line handed over word for word is said word for word, and their own words are quoted on purpose
 * only here: eight are enough to be theirs.
 */
export function boastWords(said: string): string {
  const sentences = said.trim().split(/(?<=[.!?])\s+/).filter(Boolean);
  const theirs = stakedIn(said) ?? sentences.find((sentence) => /\b(?:i|i'm|i'll|i've|my|me|mine)\b/i.test(sentence.replace(/[’`]/g, "'"))) ?? sentences[0] ?? '';
  return theirs.replace(/\s+/g, ' ').trim().split(' ').slice(0, 8).join(' ').replace(/[.,;:!?…"]+$/, '');
}

/**
 * How many boasts are held in a game: one. Collecting on every one is a tic, and of the three that
 * were held in fifteen sessions none was ever given back (study of 2026-11-25), so the one that is
 * held has to be the one that is collected.
 */
const BOASTS_A_GAME = 1;

/**
 * Says which of the creator's lines is worth holding on to, and what the cohost is told about it when
 * the game does not collect on it itself. (A game that knows when a boast has failed takes it and says
 * so at that moment: see the session's `boastHeard`. Left to remember it, the cohost never did.)
 */
export function createBoasts() {
  let held = 0;
  return {
    /** `sure`: the quick model has called it a boast, whatever the patterns make of it. */
    heard(said: string, sure = false): string {
      if (held >= BOASTS_A_GAME || !(sure || isBoast(said)) || !boastWords(said)) return '';
      held += 1;
      return `They have just staked themselves on something: "${boastWords(said)}". Say nothing about it now, and do not forget it. The moment it goes wrong for them (they lose the thing, pay too much for it, have to rank it low, turn out wrong), give them their own words back, once, loud. If it comes true instead, they have earned the gloat and you take it badly.`;
    },
  };
}

/**
 * The best pairs ask each other things about three times a minute, and one hands the other the floor
 * ("What's number one?"). Told to ask "about one line in five" in its character, the cohost asked
 * nothing in two games: its lines in a game are answers to the game's cues. So the game asks for the
 * question, at the moments where a person would want to know: now and then, never twice running.
 *
 * `firstToo` lets the first draw of a game be a question. It never could be: "the first disagreement
 * of a game is argued, not asked about", which is still how the ranking plays. Where the draw is
 * made at a moment the creator has just ended up with a thing, the first is a moment like any other.
 * (Over ten real auctions the question was dealt on 3 sales in a hundred, and the cohost asked the
 * creator 6 real questions in 70 minutes against 62 from them. The three times it was dealt it
 * worked: "What are you even powering down there?", answered at length. The auction draws at six in
 * ten, six a game at most, from its first sale to them. 2026-11-25.)
 */
export function createAsker(chance = 0.5, most = 4, firstToo = false) {
  let asked = 0;
  let last = !firstToo;
  return {
    next(dice = Math.random()): boolean {
      const ask = !last && asked < most && dice < chance;
      last = ask;
      if (ask) asked += 1;
      return ask;
    },
  };
}

/**
 * Told once, after its first line on a finished game. That line is not always a vote: a build-off can
 * end on a tease or on nothing new, with no vote given, and it was then told to stand by "the vote you
 * gave" (2026-11-25). So it is told how to answer the question when it comes, whatever it said before.
 */
export const VERDICT_GIVEN =
  'You have had your say. Leave room for them. If they ask who won, answer in one line and stand by it unless a new argument changes your mind. A good point about one pick deserves its own credit.';
