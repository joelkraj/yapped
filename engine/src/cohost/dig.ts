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

/**
 * A shot at the cohost itself: at it, not at its pick or its lineup. ("Shut it" since 2026-11-25: with
 * "clanker" gone from here, "shut it, clanker" is a shot for its first two words.)
 */
const AT_YOU = [
  /\bshut (the \w+ )?up\b|\bshut it\b(?! (down|off|out))/,
  /\bnobody asked( you)?\b/,
  /\byou(('| a)re| r)? (\w+ ){0,2}(trash|garbage|terrible|awful|useless|worthless|pathetic|annoying|boring|stupid|dumb|an idiot|a moron|a clown|a joke|a loser|the worst|so bad|not funny|a fraud|a cheater|cheating)\b/,
  /\byou (really |just |actually |kind of |kinda )?(suck|stink|blow)\b/,
  /\bmute you\b/,
  /\byou (don't|do not|dont) know (anything|what you('re| are) (doing|talking about))\b/,
  /\byou have no (idea|clue|taste|friends)\b/,
  /\bi (hate|can't stand|cannot stand) you\b/,
  /\bwho (even )?asked you\b/,
];
/**
 * Teased about being an AI: that it is just a program, that they built it, that they could switch it
 * off, that it cannot eat. Until 2026-11-25 the first three were shots here and got the roast (or the
 * hurt-feelings reversal). The creator decided they are teasing between friends: the cohost is the AI
 * friend whose glitches and limits are a joke the two of them share, and it teases back or laughs at
 * itself (its character says how). So none of these is a shot. With a real insult in the same breath
 * ("you're just a stupid program", "shut it, clanker") the insult is what counts.
 */
const AS_AN_AI = [
  /\byou('re| are) (just|only|nothing but|literally) (a|an|some) (\w+ )?(ai|a i|robot|bot|program|computer|chatbot|machine|toaster|calculator)\b/,
  // (And with no "just" in front: "you're a robot" is calling it what it is. The games' own insult
  // patterns counted it as an insult on 2026-11-25; this is how they can tell it is not one.)
  /\byou('re| are) (such )?(a|an) (ai|a i|robot|bot|chatbot)\b/,
  /\b(i|we) (built|made|coded|created|programmed|own|wrote) you\b|\byou work for me\b/,
  /\b(turn|shut|switch) you off\b|\b(unplug|delete|uninstall|replace|reboot|reprogram) you\b/,
  /\byou (can't|cannot|cant|don't|do not|dont) (even )?(eat|taste|drink|smell|sleep|touch|walk|go outside|have a dog)\b/,
  /\byou (have|got) no (body|mouth|stomach|tongue|hands)\b|\byou (don't|do not|dont) (even )?have a (body|mouth|stomach|tongue)\b/,
  /\byou('re| are) not (even )?real\b/,
  /\bclankers?\b/,
];
/** Said with a laugh in it, or about the game: not a shot. */
const NOT_A_SHOT = /\b(just kidding|i'm kidding|im kidding|jk|no offen[cs]e|love you|my guy|my dog)\b/;

const plainWords = (said: string) => said.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();

export function isDig(said: string): boolean {
  const text = plainWords(said);
  if (!text || NOT_A_SHOT.test(text)) return false;
  return AT_YOU.some((pattern) => pattern.test(text));
}

/**
 * Whether they are teasing it about being an AI, and that is all (see AS_AN_AI). Such a line is for the
 * cohost's character to answer, with a tease back or a laugh at itself: never a shot's roast, its beat
 * of silence or the reversal.
 */
export function teasedAsAI(said: string): boolean {
  const text = plainWords(said);
  if (!text || isDig(said) || !AS_AN_AI.some((pattern) => pattern.test(text))) return false;
  // The tease must be all that is aimed at it. AT_YOU's word list is closed, so an insult it does not
  // know rode through with the tease ("I built you and you're a disgrace.") and lost the judge's SHOT
  // (review of 2026-11-25). With the tease taken out, anything still calling it something is not a tease.
  const rest = AS_AN_AI.reduce((left, pattern) => left.replace(new RegExp(pattern.source, 'g'), ' '), text);
  return !STILL_AT_YOU.test(rest);
}
/**
 * What is left of a line once its AI tease is taken out, if it still calls the cohost something. When it
 * matches, the tease is not all there is and the quick judge's verdict stands (it may still call it no
 * shot); so this errs towards matching. ("You're missing out" is doing, not calling: no -ing word counts.)
 */
const STILL_AT_YOU = /\byou(?:'re| are| r)\s+(?!(?:not|right|welcome|up|in|on|out|back|done|next|gonna|still|just kidding|kidding|joking)\b)(?:a |an |the |such a |so |really |just |literally )*(?![a-z]*ing\b)[a-z]{3,}|\byou (?:absolute|total|stupid|dumb|useless|pathetic|little|dirty|filthy)\b|\b(?:idiot|moron|loser|disgrace|clown|trash|garbage|joke|fraud|failure)\b/;

/**
 * Caught is not a shot. When the creator points at something the cohost got wrong (a question it had
 * already asked, a number it misheard, being lost in the game), that is a fair complaint, and the
 * hosts this is measured against own a slip in a word and make it the bit. Caught about 24 times in 15
 * sessions, the cohost owned it 4 times and defended, denied or roasted the other 20 (study of
 * 2026-11-25: "No, we need to fix your memory here." "My hardware is perfectly fine."), because such a
 * line was judged a shot and got the note below that asks for something meaner.
 *
 * These are the ways of saying it that leave no doubt, by what was caught. They are known from the
 * words alone, so on a voice that is shown their sentence the word in its ear goes with the sentence;
 * everything else is the quick model's to call (CAUGHT in HEARD_JUDGE, laughs.ts). The kind is kept so
 * that a second catch of the same kind in a session can be told from a first.
 */
export type Caught = 'repeat' | 'misheard' | 'lost' | 'own-bid' | 'noise' | 'quiet';
const CAUGHT: [Caught, RegExp][] = [
  ['repeat', /\byou already (?:asked|said) (?:me )?(?:that|this|it)\b|\b(?:already asked|asked (?:me )?that (?:already|before|twice)|same question (?:again|twice))\b|\byou(?:'ve| have) (?:asked|said) (?:me )?(?:that|this) (?:already|before|twice)\b|\b(?:fix|check) your memory\b/],
  // (Not "I bid four": that is a bid. "I said four" is what is said to someone who heard five.)
  ['misheard', /\b(?:that's|that is|thats) not what i (?:said|bid|asked)\b|\bi (?:did not|didn't|never) (?:say|bid|ask) that\b|^(?:no |nope |wait |bro |dude )*i said \w+(?: \w+)?(?: not \w+(?: \w+)?)?$|\byou (?:misheard|heard (?:me|that) wrong)\b/],
  ['own-bid', /\b(?:bidding|bid) against yourself\b|\byou already (?:have|hold|got) the (?:high |top |highest )?bid\b|\b(?:that's|that is|it's|it is) your own bid\b|\byou(?:'re| are) already the (?:high|top|highest) bidder\b/],
  // ("You lost" is the score, not this.)
  ['lost', /\byou(?:'re| are) (?:so |totally |completely |a little |a bit |kind of |kinda )?(?:lost|confused|busted|glitching|bugging|stuck)\b|\byou (?:got|were|seem) (?:stuck|lost|confused)\b|\byou (?:don't|do not|dont) know how (?:this|the) game works\b|\bare you (?:even )?(?:paying attention|listening|following|keeping up)\b/],
  ['noise', /\bwhat (?:was|is) that (?:noise|sound)\b|\bwhy (?:are|did) you (?:making|make) (?:that|a|those) (?:\w+ )?(?:noise|sound)s?\b|\byou (?:just )?made a (?:\w+ )?(?:noise|sound)\b/],
  // (Only as the whole of what was said: "were you there when it came out" is talk.)
  ['quiet', /^(?:hello |hey |yo |gremlin |uh |um )*(?:are )?you (?:still )?there$|\bwhy (?:are you|did you go|have you gone) (?:so )?quiet\b|\byou went (?:so )?quiet\b|^(?:come on |hello |hey |gremlin |bro |dude )*say something$/],
];
/** Which slip of the cohost's a line points at in so many words, or null when it points at none. */
export function caughtAt(said: string): Caught | null {
  const text = plainWords(said);
  if (!text) return null;
  return CAUGHT.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

/**
 * What the cohost is told when it has been caught: own it, and where the game truly stands in one
 * clause (33 of its lines in those sessions were wrong about the game, which is what it was being
 * caught at). The second time for the same kind of slip, it is a joke the two of them have by now.
 */
export const caughtCue = (state: string, twice: boolean) =>
  `They have caught you getting something wrong. Own it in one short line, laughing at yourself, and carry on. No defence and no comeback.${state.trim() ? ` ${state.trim()}` : ''}${
    twice ? ' That is twice: it is a running joke between you now, and you can name it as one.' : ''
  }`;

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

/** A shot that was taken: how it was recognised, and what it gets. */
export interface Shot {
  /** How long the answer to it is held back, in ms. 0 for one only the quick model saw. */
  beat: number;
  /** They came straight back with it after one there was no doubt about. */
  piledOn: boolean;
  /** The patterns matched: there is no doubt about it. */
  sure: boolean;
}

/**
 * Keeps count of the shots taken, and says what each gets: a beat of nothing for one, a long silence
 * for a second one in a row. Null for a sentence that is not a shot or was counted already.
 *
 * Only a shot the patterns are sure of is answered with silence. The quick model's shots were about a
 * third insults (11 of 32 in 15 sessions; the rest were fair complaints, boasts and plain talk), and
 * each held the answer 1.3 s all the same: on a line that was an argument, that was dead air (study of
 * 2026-11-25). One of those still gets the word in the cohost's ear, and holds nothing.
 */
export function createColdShoulder() {
  let lastLongAt = -Infinity;
  let lastSureAt = -Infinity;
  let lastUnsureAt = -Infinity;
  return {
    heard(said: string, now: number): Shot | null {
      return isDig(said) ? this.shot(now) : null;
    },
    /** A shot was taken, however it was recognised. */
    shot(now: number, sure = true): Shot | null {
      if (now - lastSureAt < SAME_SHOT_MS || now - lastUnsureAt < SAME_SHOT_MS) return null;
      // The quick model calls some plain disagreements shots. One it alone saw holds nothing, never
      // starts the count, and is only taken for piling on when it follows a shot there was no doubt about.
      if (!sure) {
        lastUnsureAt = now;
        return { beat: 0, piledOn: now - lastSureAt < PILING_ON_MS, sure: false };
      }
      const pilingOn = now - lastSureAt < PILING_ON_MS;
      lastSureAt = now;
      if (pilingOn && now - lastLongAt > LONG_AGAIN_AFTER_MS) {
        lastLongAt = now;
        return { beat: LONG_SILENCE_MS, piledOn: true, sure: true };
      }
      return { beat: BEAT_MS, piledOn: false, sure: true };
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
/**
 * A third answer, now and then: the reversal. "Fuck you, Neuro!" "I'm trying my best, but it's hard."
 * One line and the one who took the shot is the bully (research/chemistry.md). (Its line after that was
 * "your loud self again" until 2026-11-25. The creator's decision: it talks at talking volume, and loud
 * is for the two or three moments of a game that earn it, so loud is not its usual self.)
 */
export const SHOT_REVERSED =
  'They just took a shot at you. This time you do not hit back and you do not go cold: you say one small hurt thing about YOURSELF, quietly and completely straight, as if they had really hurt your feelings: that you were trying, that you thought the two of you were friends, that you were having a nice time. Nothing about them, no comeback, no joke, no price and no pick in it: the joke is that THEY are suddenly the bully. Your line after that is your usual self again. If you already answered the shot, leave it.';
/**
 * How often a first shot gets the reversal and not the roast. (0.25 until 2026-11-25. The creator's
 * decision: a real insult still gets a roast back, and the reversal is rare. It was chosen 9 times in
 * the recorded sessions and heard as meant none.)
 */
export const REVERSAL_CHANCE = 0.1;
/** (It ended "and on with the game" until 2026-11-25: its character never tells them to get back to the game, and a voice can say that as "Anyway. Next.") */
export const PILED_ON =
  'They came straight back with a second shot at you. This one you do not roast: a flat, quiet word or two, or their own words handed back as a question, and that is all. If you already answered it, leave it.';

/**
 * Which of the three a shot gets. The reversal only for a shot there is no doubt about (played on a
 * fair complaint the quick model took for an insult, the hurt little line is the cohost sulking at
 * being corrected), only when `mayReverse` (its line has no move to carry, which the reversal forbids,
 * and it has not had one this session: a second is a routine), and then by the dice.
 */
export function shotNote(shot: Shot, mayReverse: boolean, roll = Math.random()): { note: string; reversed: boolean } {
  if (shot.piledOn) return { note: PILED_ON, reversed: false };
  const reversed = shot.sure && mayReverse && roll < REVERSAL_CHANCE;
  return { note: reversed ? SHOT_REVERSED : SHOT_TAKEN, reversed };
}
