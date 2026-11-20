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
  /\bclankers?\b/,
];
/** Said with a laugh in it, or about the game: not a shot. */
const NOT_A_SHOT = /\b(just kidding|i'm kidding|im kidding|jk|no offen[cs]e|love you|my guy|my dog)\b/;

export function isDig(said: string): boolean {
  const text = said.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text || NOT_A_SHOT.test(text)) return false;
  return AT_YOU.some((pattern) => pattern.test(text));
}

// Most shots do not use the words above ("just stick to reading the price tags", "you rank everything
// by how loud you sound"), so a sentence the patterns pass is put to the quick model, which answers in
// about the time the voice model takes to start its reply: HEARD_JUDGE in laughs.ts.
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
  let lastSureAt = -Infinity;
  let lastUnsureAt = -Infinity;
  return {
    heard(said: string, now: number): number {
      return isDig(said) ? this.shot(now) : 0;
    },
    /** A shot was taken, however it was recognised: how long the answer to it is held back. */
    shot(now: number, sure = true): number {
      if (now - lastAt < SAME_SHOT_MS || now - lastUnsureAt < SAME_SHOT_MS) return 0;
      // The quick model calls some plain disagreements shots. One it is not sure of gets the beat, and
      // only counts as piling on when it follows a shot there was no doubt about.
      if (!sure && now - lastSureAt >= PILING_ON_MS) {
        lastUnsureAt = now;
        return BEAT_MS;
      }
      if (sure) lastSureAt = now;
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

/**
 * What the cohost is told with the next thing it is asked, when a shot has been taken. Mid-bid the
 * game's cue wins and the shot went unanswered ("Six."); and left to itself it built every roast the
 * same way ("Coming from the guy who...").
 */
export const SHOT_TAKEN =
  'They just took a shot at you: at you, not at your pick. If you have not answered it yet, the roast goes in the line you are about to say, next to your move if you are making one: the dumbest thing they have done this game, meaner than what they said. Build it out of their own sentence if you can, their word turned on them, and not the way you built your last one, and not by saying who it is coming from. If you already hit back, leave it.';
/** Asked for outright, when its next line was only its move ("Three dollars.") and the shot was let go. */
export const ROAST_NOW =
  'You answered with your move and let their shot at you go by. Hit back now, in one line: the dumbest thing they have done this game, meaner than what they said. Then nothing more.';
/** A line that is a move and nothing else: a number, a price, a pass. */
export function justAMove(line: string): boolean {
  const words = line.toLowerCase().replace(/[^a-z0-9$' ]/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 7) return false;
  return /^(\$?\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|take|nah|pass|hard|fine|mine|yours|all|no)$/.test(words[0]!);
}
/**
 * A third answer, now and then: the reversal. "Fuck you, Neuro!" "I'm trying my best, but it's hard."
 * One line and the one who took the shot is the bully (research/chemistry.md).
 */
export const SHOT_REVERSED =
  'They just took a shot at you. This time you do not hit back and you do not go cold: you say one small hurt thing about YOURSELF, quietly and completely straight, as if they had really hurt your feelings: that you were trying, that you thought the two of you were friends, that you were having a nice time. Nothing about them, no comeback, no joke, no price and no pick in it: the joke is that THEY are suddenly the bully. Your line after that is your loud self again. If you already answered the shot, leave it.';
/** How often a first shot gets the reversal and not the roast. */
export const REVERSAL_CHANCE = 0.25;
export const PILED_ON =
  'They came straight back with a second shot at you. This one you do not roast: a flat, quiet word or two, or their own words handed back as a question, and on with the game. If you already answered it, leave it.';
