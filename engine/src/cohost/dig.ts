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
  // (These three since 2026-11-25's second judging, rank 3. "I can retune you right now." was judged a
  // shot and its roast rode in with the next cue, who-gemini-replay t=315.3 and t=321.0; "how can you be
  // an AI that knows everything" (t=16.4) and "asking your server first" (auction-haiku-scripted t=42.7)
  // were nothing at all. Not "update you on" the score or "fix you a" plate, which are talk.)
  /\b(re ?tune|update|upgrade|patch|reset|debug|fix|rewire|recode|retrain) you\b(?! (on|in|about|later|when|tomorrow|up|a|an|some)\b)/,
  /\bhow (can|could|are|do) you (even )?(be |call yourself )?(an? )?(ai|a i|robot|bot|program|computer|chatbot)\b/,
  /\b(ask|asking|ping|pinging|check with|checking with|call|calling) your (servers?|code|coders?|programmers?|database|devs?|developers?|makers?)\b/,
  // ("You're a glorified calculator", mystery-gemini-scripted t=31.5, with no "just" in front; and since
  // the same judging "you can't even breathe", auction-haiku-scripted t=42.7, in the line below.)
  /\byou('re| are) (a|an) (glorified|fancy|talking|overgrown|walking) (ai|robot|bot|program|computer|chatbot|machine|toaster|calculator|autocomplete)\b/,
  /\byou (can't|cannot|cant|don't|do not|dont) (even )?(eat|taste|drink|smell|sleep|touch|walk|breathe|go outside|have a dog)\b/,
  /\byou (have|got) no (body|mouth|stomach|tongue|hands)\b|\byou (don't|do not|dont) (even )?have a (body|mouth|stomach|tongue)\b/,
  /\byou('re| are) not (even )?real\b/,
  /\bclankers?\b/,
];
/** Said with a laugh in it, or about the game: not a shot. */
const NOT_A_SHOT = /\b(just kidding|i'm kidding|im kidding|jk|no offen[cs]e|love you|my guy|my dog)\b/;

const plainWords = (said: string) => said.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim();
/**
 * The same, with a mark where a clause ends, so a tease is not read across one. "Bet you're bidding on the
 * Cobra Kai reboot, you sucker." was "reboot you", a tease, with its comma gone (2026-11-25T21-36-23-210Z
 * t=105.5, test game auction-gemini-scripted).
 */
const clauseWords = (said: string) => said.toLowerCase().replace(/[’`]/g, "'").replace(/[,;:.!?…]+/g, ' / ').replace(/[^a-z0-9'/ ]/g, ' ').replace(/\s+/g, ' ').trim();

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
  const text = clauseWords(said);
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
 * What the cohost is told when they tease it about being an AI (rank 3 of 2026-11-25's second judging).
 * Until then a tease it knew was only logged, and only its standing character said how to take one, which
 * Gemini Live does not keep in front of it: it talked about how an AI works inside ("It's all done
 * internally over time.", who-gemini-replay t=339.7), went flat ("Wow. Okay.", auction-sonnet-replay
 * t=96.8) or made up sums ("you're the one down five hundred dollars", auction-gemini-replay t=105.1).
 * The creator's decision: it is the AI friend whose glitches and limits are a joke the two of them share,
 * so a tease is teased back or laughed at, never roasted. No line is quoted: a quoted line comes back as
 * written. (The session adds one true clause of the board, so that a sum it says is the real one.)
 */
export const AI_TEASED = 'That was a tease about you being an AI, between friends. One line back, friendly: tease them back, or laugh at yourself for it, as the joke the two of you share. Nothing about how you work inside, and no disclaimer.';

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
 *
 * `sure`: the words named the slip (see caughtAt). One only the quick model saw may not be a slip at all,
 * and is not owned as one: told to own it, it apologised for a question it never asked ("Oh. Yeah, that's
 * on me, I did ask you that.", mystery-sonnet-scripted t=45.9) and praised a buy that was its own
 * (mystery-gemini-scripted t=133.2). Second judging of 2026-11-25, rank 8.
 *
 * (It ended "and carry on" until that judging, rank 10: with where the game stands after it, on the chain
 * that came out as handing him the turn, "Ask me.", who-sonnet-replay t=147.6.)
 */
export const caughtCue = (state: string, twice: boolean, sure = true) =>
  `${
    sure
      ? 'They have caught you getting something wrong. Own it in one short line, laughing at yourself, and leave it there. No defence and no comeback.'
      : 'They may be pointing at something you got wrong. If you really did, own it in one short line, laughing at yourself. If not, one short line back, true to the board.'
  }${state.trim() ? ` ${state.trim()}` : ''}${twice ? ' That is twice: it is a running joke between you now, and you can name it as one.' : ''}`;

// Most shots do not use the words above ("just stick to reading the price tags", "you rank everything
// by how loud you sound"), so a sentence the patterns pass is put to the quick model, which answers in
// about the time the voice model takes to start its reply: HEARD_JUDGE in laughs.ts.
/**
 * How long a shot there is no doubt about is answered with nothing. A second one in a row gets the same
 * beat: it had 3.2 s of silence and then a flat word until 2026-11-27, when the creator chose the tease
 * back the reference hosts give ("whatever feels like the refs"), and a tease back comes quickly.
 */
export const BEAT_MS = 1300;
/** A second shot counts as piling on if it comes this soon after the first. */
const PILING_ON_MS = 45_000;
/** The lighter answer to piling on is a moment, not a habit: until this long has passed, a shot is a shot. */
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
        return { beat: BEAT_MS, piledOn: true, sure: true };
      }
      return { beat: BEAT_MS, piledOn: false, sure: true };
    },
  };
}

/**
 * What the cohost is told with its answer to a shot. Mid-bid the game's cue wins and the shot went
 * unanswered ("Six."); and left to itself it built every roast the same way ("Coming from the guy who...").
 *
 * Since 2026-11-25's second judging (rank 2) the roast stands on something true, which the session hands
 * over after this from the board ("The true thing to hit them with: ..."). Asked for "the dumbest thing
 * they have done this game" with nothing handed over, it made one up: "You paid four dollars to chase
 * Snoop" when he had paid nothing (mystery-sonnet-scripted t=39.9). Asked to build it "out of their own
 * sentence", it took one from 28 s before (mystery-gemini-scripted t=37.8). The short, true form that
 * landed ("Yeah, and you paid five for Wi-Fi.", auction-haiku-scripted t=39.1) is no longer ruled out.
 */
export const SHOT_TAKEN =
  'They just took a shot at you: at you, not at your pick. Hit back in one short line, ten words at most, built on the true thing below if there is one: what they paid, lost or got stuck with this game. Never a fact that is not on the board, and not the way you built your last one. If you already hit back, leave it.';
/**
 * A third answer, now and then: the reversal. "Fuck you, Neuro!" "I'm trying my best, but it's hard."
 * One line and the one who took the shot is the bully (research/chemistry.md). (Its line after that was
 * "your loud self again" until 2026-11-25. The creator's decision: it talks at talking volume, and loud
 * is for the two or three moments of a game that earn it, so loud is not its usual self.)
 *
 * (Until 2026-11-25's second judging it gave three hurt things as examples, and they came back as
 * written: "I thought we were having fun." in auction-gemini-scripted t=57.7, "I was just trying, you
 * know." in auction-sonnet-scripted t=35.5. The hurt thing is described now, and none is given.)
 */
export const SHOT_REVERSED =
  'They just took a shot at you. This time you do not hit back and you do not go cold: you say one small hurt thing about YOURSELF, quietly and completely straight, in your own words, as if they had really hurt your feelings. Nothing about them, no comeback, no joke, no price and no pick in it: the joke is that THEY are suddenly the bully. Your line after that is your usual self again. If you already answered the shot, leave it.';
/**
 * How often a sure shot that may get the reversal does get it. (0.25 until 2026-11-25. The creator's
 * decision: a real insult still gets a roast back, and the reversal is rare. It was chosen 9 times in
 * the recorded sessions and heard as meant none.)
 */
export const REVERSAL_CHANCE = 0.1;
/**
 * Whether a sure shot may get the reversal at all, before the dice (see shotNote): only once this
 * session has had a sure shot answered with the roast (`roasted`), never twice in a session
 * (`reversed`), and never when its line is to carry a move.
 *
 * The creator's decision is that a real insult gets a roast back and the reversal is rare: once a
 * session at most, and only after a sure insult. In the second test run of 2026-11-25 it came in two
 * scripted build-offs of three (2026-11-25T21-36-23-210Z t=53.2, -212Z t=34.1). Nothing else was wrong:
 * each game is a session there, each opens its insults with a sure one, and that first one was rolled
 * for at one in ten, and came under it twice (the dice: nothing seeds them). So the first sure insult of
 * a session is always roasted now, and the reversal can only answer a later one: never in a session of
 * one insult, and in a long stream once at most, after he has heard the roast.
 */
export const reversalAllowed = (session: { roasted: number; reversed: boolean }, moveDue: boolean) => session.roasted >= 1 && !session.reversed && !moveDue;
/** (It ended "and on with the game" until 2026-11-25: its character never tells them to get back to the game, and a voice can say that as "Anyway. Next.") */
// (The creator's choice of 2026-11-27, over the flat word or two it had: every judge of the test games,
// the blind one too, read "Okay." to a second jab as a bot, and no reference host answers one that way.)
export const PILED_ON =
  'They came straight back with a second shot at you. Tease back, lighter than your first answer: their own word handed back as a question, or two to four words of your own, grinning. Never a bare okay, never hurt. If you already answered it, leave it.';

/**
 * Which of the three a shot gets. The reversal only for a shot there is no doubt about (played on a
 * fair complaint the quick model took for an insult, the hurt little line is the cohost sulking at
 * being corrected), only when `mayReverse` (see reversalAllowed: a sure insult has been roasted this
 * session already, it has not had a reversal, and its line has no move to carry), and then by the dice.
 */
export function shotNote(shot: Shot, mayReverse: boolean, roll = Math.random()): { note: string; reversed: boolean } {
  if (shot.piledOn) return { note: PILED_ON, reversed: false };
  const reversed = shot.sure && mayReverse && roll < REVERSAL_CHANCE;
  return { note: reversed ? SHOT_REVERSED : SHOT_TAKEN, reversed };
}
