import fsp from 'node:fs/promises';
import path from 'node:path';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { repoRoot } from '../config.js';
import { isBoast } from './chemistry.js';
import { caughtAt, teasedAsAI } from './dig.js';

/**
 * The cohost's laugh.
 *
 * Asked to laugh in the middle of a game, the live voice mostly does not, and when it does it says
 * "ha ha ha" as words, which is the quickest way there is to hear that nobody is there. Asked for
 * nothing but a laugh it can do a real one, some of the time. So its laughs are recorded once, in its
 * own voice, and only the takes a listening model marks as real are kept (`scripts/make-laughs.ts`,
 * `personas/<id>-sounds/laughs/`). When the creator says something meant to be funny, one is put at
 * the head of the cohost's reply: the same audio stream, so it is heard, recorded, and in the Short.
 */

const BYTES_PER_MS = (LIVE_SAMPLE_RATE * 2) / 1000;
/** A laugh in front of a line is short: a longer take is faded out here. */
export const LONGEST_LAUGH_MS = 1700;
/** Laughing at everything is as false as never laughing. */
export const LAUGH_EVERY_MS = 20_000;
/** And not at every joke even then: five laughs in one short game, one at each joke, sounded like a button being pressed. */
export const LAUGH_CHANCE = 0.7;
/** A laugh waits this long for the reply it belongs in front of; after that the moment has gone. */
export const LAUGH_KEEPS_MS = 3000;

/** The recorded laughs of a persona. Empty when it has none: it then does not laugh this way. */
export async function loadLaughs(persona: string): Promise<Buffer[]> {
  const dir = path.join(repoRoot, 'personas', `${persona}-sounds`, 'laughs');
  try {
    const files = (await fsp.readdir(dir)).filter((file) => file.endsWith('.pcm')).sort();
    return (await Promise.all(files.map((file) => fsp.readFile(path.join(dir, file))))).map((pcm) => shortened(pcm));
  } catch {
    return [];
  }
}

/** A take cut to the longest a laugh in front of a line may be, with the end faded so it does not stop dead. */
export function shortened(pcm: Buffer, longestMs = LONGEST_LAUGH_MS): Buffer {
  const most = Math.floor((longestMs * BYTES_PER_MS) / 2) * 2;
  if (pcm.length <= most) return pcm;
  const out = Buffer.from(pcm.subarray(0, most));
  const fade = Math.min(most, Math.floor((250 * BYTES_PER_MS) / 2) * 2);
  for (let i = most - fade; i + 1 < most; i += 2) out.writeInt16LE(Math.round(out.readInt16LE(i) * ((most - i) / fade)), i);
  return out;
}

/**
 * One call to the quick model for each whole sentence of the creator's: is it a shot at the cohost,
 * is it meant to be funny, or neither. (The shot is what cohost/dig.ts is about.)
 *
 * Two verdicts come before the shot, and are tested in that order (2026-11-25). CAUGHT: of 32 lines
 * this judge called a shot in 15 sessions, about 9 were fair complaints that the cohost had got
 * something wrong, and each got the roast ("No, we need to fix your memory here." "My hardware is
 * perfectly fine."). LIFE: he brought something from outside the game in 11 times, none got a question
 * back, and "I'm having french fries right now. You can't eat. How does that feel?" was roasted as a
 * shot. What each then does is in live/socket.ts (see `caught` and `life` there).
 *
 * And a third, BOAST, also ahead of the shot (2026-11-25): "What are you talking about? I always beat
 * you at this game." was judged a shot and got hurt feelings back, and he made at least seven plain
 * boasts in those sessions that the patterns in cohost/chemistry.ts let by. A boast is held, and given
 * back to him when it fails (see `boastHeard` in live/socket.ts).
 *
 * And ASKED, split out of LIFE (2026-11-25, test game auction-gemini-scripted t=102.2): "What were you
 * even doing last night?" was judged their own life, so the game was held and the cohost was told to
 * ask them about "it", and it asked about the cartoons it had just said it watched. A question about
 * the cohost itself is answered from its own small life, and the game goes on (see `askedAbout` in
 * live/socket.ts). It comes after LIFE: a line about their own day that ends on a question to it
 * ("I'm having fries. You can't eat. How does that feel?") is still their day.
 *
 * Teased about being an AI is not a shot (the creator's decision of 2026-11-25): the cohost is the AI
 * friend whose glitches and limits are a joke the two of them share, and its character answers such a
 * tease with one back or a laugh at itself, never the roast. So the judge is told so, and a SHOT on a
 * line that cohost/dig.ts knows for such a tease (`teasedAsAI`) is read as no shot.
 *
 * CAUGHT since 2026-11-25's second judging (rank 8) needs a slip named: it took in "being lost in the
 * game" and "bidding against itself", and jabs at how the cohost plays were judged catches ("You couldn't
 * even bid on a dog's bone without my help, Gremlin.", mystery-sonnet-scripted t=43.9, and "Bidding like
 * that, you'd lose a fight to a toaster, Gremlin.", mystery-gemini-scripted t=51.4), as was a sentence of
 * his that trailed off ("Wait, the Rock, so I was just... um, yeah.", t=132.5). Each then got an apology
 * for a slip nobody made. A slip said in so many words is still caught by the patterns in cohost/dig.ts
 * before this judge is asked. (The quoted jabs are for this judge, which says one word; never for the voice.)
 */
export const HEARD_JUDGE = `Two friends are playing a party game on a call and teasing each other. One of them has just said the line you are given to the other. Answer with ONE word, the first of these that fits:
CAUGHT only if the speaker names a concrete slip of the listener's: a question it already asked, a number or fact it got wrong, a strange sound, going quiet. An insult about how the listener plays ("bidding like that", "you couldn't even...") is SHOT. A sentence that trails off unfinished is NO. Disagreeing with the listener's opinion of a thing is not CAUGHT.
LIFE if the speaker is talking about their own day, body, food, family or room. A tease that is also a way in ("you can't even eat") is LIFE.
ASKED if the speaker is asking the listener, out of curiosity, about the listener itself as a person: what it did, what it likes or fears, whether it likes them. A question about its moves in this game, or an insult put as a question, is not ASKED.
BOAST if the speaker is predicting or claiming how this game will go for themselves: that they will win it, that the next thing is theirs, that they always beat the listener at it. A promise about how they will play, or about what they are doing next, is not a boast.
SHOT only for a clear personal insult aimed at the listener that is none of the four above. Criticism of a pick, or the speaker owning a mistake of their own, is not a shot. Teasing the listener about being an AI (just a program, built by the speaker, cannot eat) is not a shot either.
PUNCHLINE for a finished funny observation, playful exaggeration, absurd image, or joke. If two friends could simply laugh together at what was said, this is PUNCHLINE. The possibility of adding another joke does not make it a setup.
FUNNY for a distinctly funny setup that invites the listener to play along. Use NO, not FUNNY, for a straightforward vote, game question, correction, or challenge.
NEWS if the speaker is telling the listener, as a fact, about something that has happened in the real world lately (a casting, a release, a trade, an announcement, a result), or insisting that it is true, or asking whether the listener has heard about it. Not an opinion, and not something about the game being played.
NO for anything else: a bid, a rank, a plain opinion, an argument, a question, ordinary talk.`;

/**
 * What the cohost is told when they made a joke and no recorded laugh answers it (laughs are off unless
 * the session asks for them). Until 2026-11-25's second judging (rank 7) a joke only ever bought a laugh,
 * and nothing reached the voice: "Bet she's already got a tiny bunker inside her stethoscope." got "Maybe
 * she does." (auction-gemini-scripted t=77.6), and "...sealing it with a dead raccoon." got the sale's
 * own-up (auction-sonnet-scripted t=45.9). The hosts play along: "Pillage my village?" "Basically."
 * (MIBL9soTOc4 24.3). It is not asked to laugh in words: a voice says "ha ha" as words (see above). And
 * "Okay, that one's funny." was the blind reader's tell for a graded answer to a joke, so it is told not
 * to rate it, without the word it said.
 */
export const JOKE_HEARD = 'That was a joke of theirs. Play along in a few words: take it one step further. No game point, and never rate it.';

/** The speaker owning a slip of their own: nobody has been caught, and nobody insulted. */
const OWN_SLIP = /\b(?:i overpaid|my (?:bad|mistake|fault)|i (?:messed|screwed) (?:that )?up|i (?:was|am|got (?:it|that)) wrong|i forgot)\b/i;

export type Verdict = 'caught' | 'life' | 'asked' | 'boast' | 'shot' | 'punchline' | 'funny' | 'news' | 'no';

export function verdictOf(reply: string | null | undefined, said?: string): Verdict {
  // Caught comes before everything, and their own life, a question about the cohost and a boast before the shot (see HEARD_JUDGE).
  if (/^\W*caught\b/i.test(reply ?? '')) return said !== undefined && OWN_SLIP.test(said) ? 'no' : 'caught';
  if (/^\W*life\b/i.test(reply ?? '')) return 'life';
  if (/^\W*asked\b/i.test(reply ?? '')) return 'asked';
  // (Asking is not staking anything: "Do you guarantee that?")
  if (/^\W*boast\b/i.test(reply ?? '')) return said !== undefined && said.trim().endsWith('?') ? 'no' : 'boast';
  if (/^\W*shot/i.test(reply ?? '')) {
    // The classifier only gets one line, sometimes just its tail. Don't treat self-criticism
    // or ordinary gameplay corrections as a personal attack. Explicit digs bypass this fallback.
    // (A line that points at a slip of the cohost's in so many words was never a shot: it is caught.)
    if (said !== undefined && caughtAt(said)) return 'caught';
    // (Nor was a boast: "I guarantee I win the next one" was judged a shot, and got hurt feelings back.)
    if (said !== undefined && isBoast(said)) return 'boast';
    // (Nor teasing about being an AI, since 2026-11-25, the creator's decision: "You're just an AI." is
    // long enough to be put to this judge, which can still call it a shot. It is for its character to
    // answer, with a tease back or a laugh at itself.)
    if (said !== undefined && teasedAsAI(said)) return 'no';
    if (said !== undefined && (!/\b(you|your|youre|gremlin)\b/i.test(said) || /\boverpaid\b/i.test(said) || OWN_SLIP.test(said))) return 'no';
    return 'shot';
  }
  if (/^\W*punchline\b/i.test(reply ?? '')) return 'punchline';
  return /^\W*funny/i.test(reply ?? '') ? 'funny' : /^\W*news/i.test(reply ?? '') ? 'news' : 'no';
}

/** Chooses the laughs: never the one before, and not too often. */
export function createLaughs(takes: Buffer[]) {
  let last: Buffer | null = null;
  let lastAt = -Infinity;
  return {
    have: takes.length > 0,
    /** An eligible take. Speech can continue before it plays, so choosing one never spends the cooldown. */
    choose(now: number, dice = Math.random()): Buffer | null {
      if (!takes.length || now - lastAt < LAUGH_EVERY_MS) return null;
      const others = takes.length === 1 ? takes : takes.filter((take) => take !== last);
      return others[Math.min(others.length - 1, Math.floor(dice * others.length))]!;
    },
    played(take: Buffer, now: number) {
      last = take;
      lastAt = now;
    },
  };
}
