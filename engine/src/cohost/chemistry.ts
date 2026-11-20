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

/** Something the creator has just staked themselves on: a prediction, a promise, a boast about this game. */
const BOAST = [
  /\bi (can )?(guarantee|promise|swear|bet you|bet)\b/,
  /\bmark my words\b|\btrust me\b|\bwatch (this|me)\b|\bjust watch\b/,
  /\b(this|that|the)( next)? (one|pick|item)('s| is) (mine|all mine|going (first|last|number one|at one))\b/,
  /\byou('re| are) (not|never) (getting|gonna get|going to get|beating|gonna beat|going to beat|winning)\b/,
  /\byou('ll| will) never\b|\bno way you\b|\byou can't beat\b/,
  /\bi('m| am) (gonna|going to|about to) (win|get|take|crush|destroy|cook|beat|smoke|sweep)\b/,
  /\bi (never|don't|do not) lose\b|\bi('ve| have) (already )?(got|won) this\b|\bi got this\b/,
  /\b(easy|free) (win|money|dub|w)\b|\bthis is (too )?easy\b/,
  /\bthere('s| is) no way (it|this|that|the next)\b/,
];

export function isBoast(said: string): boolean {
  const text = said.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();
  const words = text.split(' ').length;
  if (words < 3 || words > 30 || said.trim().endsWith('?')) return false;
  return BOAST.some((pattern) => pattern.test(text));
}

/** How many boasts are held in a game, and how far apart: collecting on every one is a tic. */
const BOASTS_A_GAME = 3;
const BOAST_GAP_MS = 40_000;

/** Says which of the creator's lines are worth holding on to, and what the cohost is told about each. */
export function createBoasts() {
  let held = 0;
  let lastAt = -Infinity;
  return {
    heard(said: string, now: number): string {
      if (held >= BOASTS_A_GAME || now - lastAt < BOAST_GAP_MS || !isBoast(said)) return '';
      held += 1;
      lastAt = now;
      return `They have just staked themselves on something: "${said.trim().slice(0, 160)}". Say nothing about it now, and do not forget it. The moment it goes wrong for them (they lose the thing, pay too much for it, have to rank it low, turn out wrong), give them their own words back, once, loud. If it comes true instead, they have earned the gloat and you take it badly.`;
    },
  };
}

/**
 * The best pairs ask each other things about three times a minute, and one hands the other the floor
 * ("What's number one?"). Told to ask "about one line in five" in its character, the cohost asked
 * nothing in two games: its lines in a game are answers to the game's cues. So the game asks for the
 * question, at the moments where a person would want to know: now and then, never twice running.
 */
export function createAsker(chance = 0.5, most = 4) {
  let asked = 0;
  let last = true; // the first disagreement of a game is argued, not asked about
  return {
    next(dice = Math.random()): boolean {
      const ask = !last && asked < most && dice < chance;
      last = ask;
      if (ask) asked += 1;
      return ask;
    },
  };
}

/** Told once, after its verdict on a finished game. */
export const VERDICT_GIVEN =
  'You have given your verdict on this game. It stands, and it is said: do not give it again, in these words or any others, however they push. From here you are just two friends talking it over. If they ask you to be honest, to look at theirs again or to admit something, give up one true thing about their side, by name, through your teeth, and then say something you have not said yet.';
