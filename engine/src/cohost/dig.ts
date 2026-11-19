/**
 * When the creator takes a shot at the cohost itself, it does not come straight back: there is a beat
 * of nothing first, and what follows is flat and short.
 *
 * The shape is taken from watching Drake on stream with Adin Ross (research/reactions.md). Teased, he
 * waits about a second, never gets louder, and answers in a word or a flat sentence ("Okay." "No. You
 * don't get to interview me."); pushed twice, he says nothing at all until the other one fills the
 * silence ("You there?"), and then states it plainly ("I don't like the way you're talking to me").
 * The voice model answers the instant it can, so the pause cannot be asked for in its prompt. It is
 * made here: the words say how it answers, and this says how long its answer is held back.
 */

/** A shot at the cohost itself: at it, not at its pick or its lineup. */
const AT_YOU = [
  /\bshut (the \w+ )?up\b/,
  /\bnobody asked( you)?\b/,
  /\byou(('| a)re| r)? (\w+ ){0,2}(trash|garbage|terrible|awful|useless|worthless|pathetic|annoying|boring|stupid|dumb|an idiot|a moron|a clown|a joke|a loser|the worst|so bad|not funny|a fraud|a cheater|cheating)\b/,
  /\byou (really |just |actually |kind of |kinda )?(suck|stink|blow)\b/,
  /\byou('re| are) (just|only|nothing but) (a|an|some) (\w+ )?(ai|a i|robot|bot|program|computer|chatbot|machine|toaster|calculator)\b/,
  /\bi (built|made|coded|created|programmed|own) you\b/,
  /\b(turn|shut|switch) you off\b|\b(unplug|delete|uninstall|replace|mute) you\b/,
  /\byou (don't|do not|dont) know (anything|what you('re| are) (doing|talking about))\b/,
  /\byou have no (idea|clue|taste|friends)\b/,
  /\bi (hate|can't stand|cannot stand) you\b/,
  /\bwho (even )?asked you\b/,
];
/** Said with a laugh in it, or about the game: not a shot. */
const NOT_A_SHOT = /\b(just kidding|i'm kidding|im kidding|jk|no offen[cs]e|love you|my guy|my dog)\b/;

export function isDig(said: string): boolean {
  const text = said.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text || NOT_A_SHOT.test(text)) return false;
  return AT_YOU.some((pattern) => pattern.test(text));
}

/** How long the first shot is answered with nothing, and how long a second one in a row is. */
export const BEAT_MS = 1300;
export const LONG_SILENCE_MS = 3200;
/** A second shot counts as piling on if it comes this soon after the first. */
const PILING_ON_MS = 45_000;
/** The long silence is a moment, not a habit. */
const LONG_AGAIN_AFTER_MS = 4 * 60_000;
/** The same sentence is heard more than once (as it is said, when it ends, by the service): one shot. */
const SAME_SHOT_MS = 5000;

/**
 * Keeps count of the shots taken, and says how long the answer to each is held back: a beat for one,
 * a long silence for a second one in a row, and 0 for a sentence that is not a shot or was counted already.
 */
export function createColdShoulder() {
  let lastAt = -Infinity;
  let lastLongAt = -Infinity;
  return {
    heard(said: string, now: number): number {
      if (!isDig(said)) return 0;
      if (now - lastAt < SAME_SHOT_MS) return 0;
      const pilingOn = now - lastAt < PILING_ON_MS;
      lastAt = now;
      if (pilingOn && now - lastLongAt > LONG_AGAIN_AFTER_MS) {
        lastLongAt = now;
        return LONG_SILENCE_MS;
      }
      return BEAT_MS;
    },
  };
}
