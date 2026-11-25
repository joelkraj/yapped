import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Persona } from '@yapped/shared';
import { projectsDir } from '../config.js';
import { cohostGivesUp, numbersIn, readCohostBid } from '../game/spoken.js';

/**
 * What stays the same about a cohost from one game to the next: what it wants, and how it is feeling.
 *
 * A cohost whose opinions are made fresh every game is nobody in particular. In an auction it used to
 * go for an item on the toss of a coin and walk away at a price worked out from its budget alone; in a
 * ranking its order was written from scratch. A person is predictable in character: you know what
 * they will hate before it is read out, and that they are still sore about last night.
 *
 * So two things are kept per cohost, in the projects folder beside its memories:
 * - how much it wants each thing it has met in a game (1 to 10) and why, in a few words. The next
 *   time that thing comes up, it wants it as much as it did, and for the same reason, put another
 *   way: what is kept is the number and the feeling, never the sentence (see WANTS_WRITER);
 * - the mood it left its last game in, which fades over a day or so and is there when the next begins.
 */

export interface Want {
  /** 1 (would not take it for free) to 10 (has to have it). */
  want: number;
  /** Why, in a few plain words: the reason it would give. */
  why: string;
  /**
   * On two things a game at most: one plain sentence of its own life with that kind of thing, starting
   * with "I" (see WANTS_WRITER and `livedFor`). Missing on every other thing.
   */
  lived?: string;
  at: string;
}

export interface Mood {
  /** 0 to 1, as the game's feelings keep them. */
  anger: number;
  glee: number;
  /** What it is about, as a clause: "they took the doctor off you for $7". */
  about: string;
  at: string;
}

export interface Standing {
  wants: Record<string, Want>;
  mood: Mood | null;
}

const file = (persona: string) => path.join(projectsDir, '_memory', `${persona}.character.json`);
/** A thing's name as a key: "A doctor" and "a Doctor." are one thing. */
export const thing = (name: string) => name.toLowerCase().replace(/^(?:a|an|the)\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Wants written before this are left behind (see loadStanding). */
const WANTS_SINCE = '2026-11-19T04:00:00.000Z';

/**
 * A reason that comes from a hate the character no longer has: "the obvious favourite is never your
 * number one, on principle", dropped by the creator on 2026-11-25. 5 of the 37 wants kept then were
 * decided by it ("Everybody loves him, so no thanks", "Good, but everyone's favorite, so I stay away",
 * "Everybody calls him the best, so no"). A want decided for that reason is not held over: the thing is
 * decided afresh the next time it comes up. (It errs towards dropping: a want dropped by mistake is
 * only decided again.)
 */
const FROM_THE_DROPPED_HATE =
  /\b(?:every(?:body|one)|people|the whole (?:world|internet))\b[^.,;]{0,25}\b(?:lov|lik|favou?rite|agree|call|says?\b|pick|rate|hype|number one|greatest)|\b(?:the obvious (?:favou?rite|pick|choice|one)|on principle|too popular|overhyped)\b/i;
/**
 * Only a want written before the hate left the character (the creator's decision of 2026-11-25) can
 * have been decided by it. A later one that says what everyone thinks comes from what it still loves or
 * hates ("Everyone loves a dog and so do I"), and dropped every game, it would be decided afresh every
 * game. The bound is the end of that day, so that a want written on it by the old character is checked.
 */
const HATE_DROPPED_AT = '2026-11-26T00:00:00.000Z';

export async function loadStanding(persona: string): Promise<Standing> {
  try {
    const found = JSON.parse(await fsp.readFile(file(persona), 'utf8')) as Partial<Standing>;
    // (Until this moment the wants were not decided at all: the small model that wrote them gave the
    // things 10, 8, 6, 3 and 1 in the order they were listed, with a slogan beside each, so Kobe Bryant
    // was a 1 "because he matches my relentless competitive drive". Those are not opinions to keep.)
    // (And a reason kept from before 2026-11-25 that has it eat or drink something itself goes, as one
    // written now would: the thing keeps its number. See claimsABody.)
    const wants = Object.fromEntries(
      Object.entries(found.wants ?? {})
        .filter(([, want]) => want.at >= WANTS_SINCE && !(want.at < HATE_DROPPED_AT && FROM_THE_DROPPED_HATE.test(want.why ?? '')))
        .map(([key, want]) => [key, claimsABody(want.why ?? '') ? { ...want, why: '' } : want]),
    );
    return { wants, mood: found.mood ?? null };
  } catch {
    return { wants: {}, mood: null };
  }
}

export async function saveStanding(persona: string, standing: Standing): Promise<void> {
  await fsp.mkdir(path.dirname(file(persona)), { recursive: true });
  // The things it has met most lately are the ones most likely to come up again.
  const wants = Object.fromEntries(Object.entries(standing.wants).sort((a, b) => b[1].at.localeCompare(a[1].at)).slice(0, 400));
  await fsp.writeFile(file(persona), JSON.stringify({ wants, mood: standing.mood }, null, 2));
}

/** Anger halves in a day, glee in a third of one: a grudge outlasts a good mood. */
const HALF_LIFE_H = { anger: 24, glee: 8 };
/** Below this a feeling is not worth carrying into a game. */
export const MOOD_SHOWS = 0.3;

/** The mood as it is now, some hours after it was left. Null when it has worn off. */
export function moodNow(mood: Mood | null, now = Date.now()): Mood | null {
  if (!mood) return null;
  const hours = Math.max(0, (now - new Date(mood.at).getTime()) / 3_600_000);
  const anger = mood.anger * 0.5 ** (hours / HALF_LIFE_H.anger);
  const glee = mood.glee * 0.5 ** (hours / HALF_LIFE_H.glee);
  return Math.max(anger, glee) >= MOOD_SHOWS ? { ...mood, anger, glee } : null;
}

const ago = (iso: string, now: number) => {
  const hours = (now - new Date(iso).getTime()) / 3_600_000;
  return hours < 2 ? 'a little while ago' : hours < 14 ? 'earlier today' : hours < 40 ? 'yesterday' : `${Math.round(hours / 24)} days ago`;
};

/** How the mood it walks in with is put to the cohost, or '' when it walks in with none. */
export function moodLine(mood: Mood | null, now = Date.now()): string {
  const left = moodNow(mood, now);
  if (!left) return '';
  const about = left.about ? ` (${left.about}, ${ago(left.at, now)})` : ` from ${ago(left.at, now)}`;
  return left.anger >= left.glee
    ? `You walk into this still sore${about}. It shows from your first line: shorter with them, quicker to bite, and you want it back. You do not explain the mood unless they ask.`
    : `You walk into this still pleased with yourself${about}. It shows from your first line: a little too relaxed, a little too sure. You do not explain the mood unless they ask.`;
}

/**
 * A want's reason, as it is put to the cohost: what it is about, not words to say. Handed the reason
 * as written it said it as written, twice in one game ("Two. To undo every stupid mistake made.").
 */
export const reasonFor = (want: Want | null | undefined) => (want?.why ? `what it comes down to for you, said the plain way you would say it to a friend and not as a saying: ${want.why.toLowerCase()}` : '');

/** A sentence said as "I", turned round to "you": "I've watched every one of them" is "you've watched every one of them". */
export function asYou(sentence: string): string {
  return sentence
    .replace(/’/g, "'")
    .replace(/\bI'm\b/gi, "you're")
    .replace(/\bI am\b/gi, 'you are')
    .replace(/\bI was\b/gi, 'you were')
    .replace(/\bI'(ve|d|ll)\b/gi, "you'$1")
    .replace(/\bmyself\b/gi, 'yourself')
    .replace(/\bmine\b/gi, 'yours')
    .replace(/\bmy\b/gi, 'your')
    .replace(/\bme\b/gi, 'you')
    .replace(/\bI\b/gi, 'you')
    .replace(/[.!]+$/, '');
}

/**
 * A thing's sentence from its own life (`Want.lived`), as it is put to the cohost, or '' for a thing
 * that has none, which is all but two in a game. It is turned round to "you" so that it reads as
 * something true of the cohost and not as a line: a reason handed over as written was said as written
 * (see reasonFor), and turned round, the words that come out have to be its own. It is for one moment,
 * when the thing is read out or just after the cohost has won it, and whoever sends it sends it once.
 *
 * (2026-11-25. The hosts of the reference Shorts bring their own taste or life in on 8 content turns
 * in 100, nearly always starting from themselves; the cohost did on 3, and its best lines were the
 * ones that came out of what it always falls for: "Need it? No. But every old cartoon ever made, with
 * the villains. Lowkey I want it.")
 */
export const livedFor = (want: Want | null | undefined) => (want?.lived ? `True of you, to bring up once in words of your own that start with "I": ${asYou(want.lived)}.` : '');

/** Who the cohost is, for a writer that has to decide things as it would. */
export function characterOf(persona: Pick<Persona, 'name' | 'drive' | 'takes' | 'always'>): string {
  const takes = persona.takes.slice(0, 12).map((take) => `- ${take.topic}: ${take.stance}`).join('\n');
  return `${persona.name}. ${persona.drive}${takes ? `\nPositions ${persona.name} already holds:\n${takes}` : ''}${alwaysOf(persona)}`;
}

/** What it always falls for and cannot stand, as whoever decides for it is told. */
export function alwaysOf(persona: Pick<Persona, 'name' | 'always'>): string {
  const { loves = [], hates = [] } = persona.always ?? {};
  if (!loves.length && !hates.length) return '';
  return `\n${persona.name} ALWAYS falls for: ${loves.join('; ') || 'nothing in particular'}.\n${persona.name} can NEVER stand: ${hates.join('; ') || 'nothing in particular'}.`;
}

/**
 * What the writer of the wants is told. Three things in it date from 2026-11-25, each from what was
 * measured in fifteen recorded sessions:
 * - The sentence is not kept. The reason written for a want was saved, handed back to the writer as
 *   decided and handed to the cohost with the thing, every game, and it came out as written: "Big
 *   fire, and I'm the one holding it" in three sessions on two voices, "Useless without supplies" in
 *   eight lines of four sessions, 19 such lines in all. An earlier decision now keeps its number and
 *   what its reason is about, and its words are shown only so that they are not used again.
 * - The two sayings quoted for what it always falls for and never stands are described, not quoted:
 *   a line quoted to a writer comes back (5 of 37 stored wants were a version of the second).
 * - Two things a game get a sentence from its own life (`Want.lived`): the reference hosts start from
 *   themselves on 8 content turns in 100 and the cohost did on 3. No example of one is quoted, for
 *   the same reason. What such a sentence may not claim is checked in code (see livedIn).
 * And one from the creator's decision of 2026-11-25 that the cohost has no body: it has never tasted
 * anything and has strong opinions about food anyway, from watching people eat. "I would eat it every
 * single day." stood first among the right reasons; a reason now never has it eat, taste or drink (nor,
 * since a stored "I would drive it daily" was found the same day, drive, ride or wear anything), and
 * one that claims to from itself is dropped in code (see readWants).
 * The words "how much THIS player wants" are how the tests know this writer from the others.
 */
export const WANTS_WRITER = `You decide what one player in a two-player party game wants, as that player. You are given who they are, the game, the things that will come up in it, and what they decided about some of those things in earlier games.

For every thing, say how much THIS player wants it or rates it, from 1 (would not take it for free) to 10 (has to have it), and why, in four to nine words, the way they would say it out loud to a friend. Two of the things also get one sentence from the player's own life: the last rule says which and how.

Rules:
- Decide as the character, from who they are: what they care about, what they look down on. Not what a sensible person would pick.
- Decide each thing on its own. The order they are listed in means nothing, and the numbers are not a ladder to hand out down the list.
- The number and the reason go together: a high number has what is great about the thing, a low number has what is wrong with it.
- The reason is about the THING. Never about winning, losing, dominating, beating anyone or the game being played.
- Where the player is said to ALWAYS fall for a kind of thing or to NEVER stand one, and a thing here plainly is that kind, that settles it: 9 or 10 for the one, 1 or 2 for the other, and the reason says so plainly, in their own words, a different way each game. Do not stretch it to things that are not that kind.
- Opinions are uneven. Use the whole range: at least one thing at 9 or 10 and at least one at 1 or 2, and no more than two things on the same number.
- Where an earlier decision is given, keep the number within one point and keep what the reason is about, unless it plainly makes no sense in this game. Never the earlier wording: the earlier reason is shown so that you say it a different way this time, from a different side of the same feeling.
- The reason is a reason: what the thing does for this player, or fails to do. Not a joke, not an insult, not a description of the thing, nothing about the other player, no "you". No numbers in it.
- THE REASON IS SAID, NOT WRITTEN. It is one plain thing a person blurts on a call, from their own side and as "I" wherever it can be: something they would do with it, or how it makes them feel; failing those, a thing everybody knows about it. The player has no body, so a reason never has them eat, taste, drink, drive, ride or wear anything, or do anything else a body does: what they think of such a thing comes from watching. Right: "I would never let that one go." "Nobody could ever guard him." "It is the only one I would rewatch." "The fries are always cold." Wrong: "Greasy buckets taste like pure victory." "Pure heart beats raw height always." "Chaos fuels the creative spirit." Those are slogans: a balanced little saying with an abstract word in it (pure, victory, spirit, heart, chaos, greatness, legacy, essence) that nobody has ever said out loud. If it would look good on a poster, write it again as something you would say with your mouth full.
- Nothing made up about real people or real things: an opinion, or what is widely known.
- Use each thing's name exactly as given, without what is in brackets after it.
- TWO OF THE THINGS, AND ONLY TWO, ALSO GET ONE SENTENCE FROM THE PLAYER'S OWN LIFE with that kind of thing. Choose the two that sit nearest to what the player is said to ALWAYS fall for or NEVER stand; when nothing here is near either, the two they feel most strongly about. The sentence starts with "I" and is said the way the reason is: plain, out loud, with no numbers in it and nothing about the other player. It is something the player has done or keeps doing, not what they think of the thing: the reason already says that. Their life is small, recent and spent on their own: what they have watched, what they have played, what they have stayed up too late for, what they have wanted for a long time and are not allowed. So the sentence never reaches back to growing up, has nobody else in it, and is never about the player's body (nothing eaten, worn or hurt). Where an earlier sentence of this kind is given for a thing, what it says stays true: if that thing gets one again it is the same fact in new words, and you are free to choose two other things this time.

Reply with one line for each thing and nothing else, in this form:
Name | number | reason
and for the two things that get a sentence from the player's own life, in this form:
Name | number | reason | sentence`;

/** What the wants writer is asked: the character, the game, the things, and what was decided before. */
export function wantsAsk(character: string, game: string, items: { name: string; blurb?: string }[], before: Record<string, Want>): string {
  // An earlier decision goes back as its number and as words NOT to use again. (Shown as "9 (keeps me
  // alive)" it read as the decision itself, and the same sentence was written again every game.) One
  // with no reason is one a game worked out from what the cohost bought: only the number is known.
  const earlier = items.flatMap((item) => {
    const had = before[thing(item.name)];
    if (!had) return [];
    const why = had.why ? ` (said before as: "${had.why}"; same feeling, new words)` : '';
    const lived = had.lived ? ` (from their own life, said before as: "${had.lived}"; same fact, new words)` : '';
    return [`- ${item.name}: ${had.want}${why}${lived}`];
  });
  return `The player: ${character}\n\n${game}\n\nThe things:\n${items.map((item) => `- ${item.name}${item.blurb ? ` (${item.blurb})` : ''}`).join('\n')}${earlier.length ? `\n\nDecided in earlier games:\n${earlier.join('\n')}` : ''}`;
}

/**
 * What a sentence from its own life may not claim: a childhood, a family, a school, a body, or anyone
 * else in it. The cohost is an AI and its friend says so on camera (four times in the recorded games,
 * that it cannot eat), and a claimed childhood reads as a machine. The writer is told what
 * the life IS (small, recent, spent on its own); what it must not be is held here, as patterns, and a
 * sentence that claims more is dropped while the thing keeps its number and its reason. They err on
 * the side of dropping: "I can't get it out of my head" costs one sentence, and a made-up sister said
 * on camera costs more. (Whether it had a body was the creator's to decide, and until 2026-11-25 a
 * REASON could still say it would eat a thing. He decided it has none: see claimsABody.)
 */
const CLAIMS_A_PAST =
  /\b(?:childhood|as a (?:kid|child|boy|girl|baby|teen|teenager)|when i was (?:a|an|little|young|younger|small|growing|in|\d+|five|six|seven|eight|nine|ten|eleven|twelve|thirteen)|since i was|grew up|growing up|was born|my (?:mom|mum|mommy|dad|daddy|mother|father|parents?|folks|grand(?:ma|pa|mother|father|parents?)|brothers?|sisters?|uncle|aunt|cousins?|wife|husband|girlfriend|boyfriend|son|daughter|kids?|family|ex|teachers?|class|school|college)|(?:mom|mum|dad|grandma|grandpa) (?:made|used|always|would|had|took|got|bought|let|never)|(?:in|at|after|from) (?:high |middle |grade |elementary |primary )?school|(?:in|at|from) college|classmates?|in class|homework|recess)\b/i;
const CLAIMS_A_BODY =
  /\bmy (?:own )?(?:hands?|arms?|legs?|feet|foot|stomach|belly|gut|mouth|tongue|teeth|tooth|eyes?|ears?|face|head|back|knees?|fingers?|thumbs?|skin|hair|nose|neck|throat|chest|shoulders?|body|bones?|blood|lungs?|lap)\b|\b(?:ate|eat|eats|eaten|eating|tasted|tasting|drank|drink|drinks|drinking|swallow(?:ed|ing)?|chew(?:ed|ing)?|bit into|lick(?:ed|ing)?|smelled|smelt|threw up|thrown up|bled|sweat(?:ed|ing|s)?|allergic|sunburn(?:ed|t)?|haircuts?|hungry|thirsty)\b|(?<!\b(?:my|hard|disk|flash) )\b(?:drive|driving|drove|ride|riding|rode|wear|wearing|wore)\b(?!\s+(?:me|you|him|her|them|us)\b)/i;
/** For a sentence of its history only, and stricter: anyone else at all, however they are put ("a sister", "the kids", "you"), and a school by any road. */
const NOT_ALONE =
  /\b(?:you|your|yours|we|us|our|ours|my (?:friends?|buddy|buddies|roommates?|neighbou?rs?|boss|coworkers?|team)|mom|mum|mommy|dad|daddy|mother|father|parents|brothers?|sisters?|grand(?:ma|pa|mother|father|parents)|uncle|aunt|cousins?|wife|husband|girlfriend|boyfriend|daughter|kids?|family|(?<!old[- ])school|college|teachers?)\b/i;
/** One plain sentence: past this many words it is a story. */
const LIVED_WORDS = 18;

/**
 * A reason in which it eats, tastes or drinks something itself, or has a part of a body. The creator's
 * decision of 2026-11-25: it has no body, has never tasted anything, and has strong opinions about food
 * anyway, from watching people eat. So watching someone else do it is let through ("I've seen people
 * eat that"), and only a reason said from itself is looked at ("nobody is happy eating that" is fine).
 * (Driving, riding or wearing a thing as well, since a reader found "The original Bond car, I would
 * drive it daily" kept on 2026-11-25: "the same goes for anything else a body does", the creator's
 * words. "It drives me nuts" and a hard drive are not that.)
 */
const claimsABody = (reason: string) =>
  /\b(?:i|me|my)\b/i.test(reason) &&
  CLAIMS_A_BODY.test(reason.replace(/\b(?:watch\w*|seen|see|saw)\s+(?:\w+\s+){0,2}(?:eat|eats|eating|ate|drink|drinks|drinking|taste|tastes|tasting|drive|driving|drove|ride|riding|rode|wear|wearing|wore)\b/gi, ''));

/**
 * The sentence from its own life in what the writer put after a reason, or '' when there is none or it
 * is not one the cohost may say: it starts with "I", it is one sentence, it claims nothing above, and
 * it has no number in it and reads as no move, because a number the cohost says aloud is read as a bid
 * and "I'm out" as giving the thing up. (The "one" in "every one of them" is let through.)
 */
export function livedIn(raw: string | undefined): string {
  const sentence = ((raw ?? '').split(/(?<=[.!?])\s+/)[0] ?? '').replace(/’/g, "'").replace(/^[\s"]+|[\s"]+$/g, '').replace(/[.!]+$/, '').replace(/\s+/g, ' ').trim();
  const words = sentence.split(' ').length;
  if (!/^i(?:'|\s)/i.test(sentence) || sentence.endsWith('?') || words < 3 || words > LIVED_WORDS) return '';
  if (CLAIMS_A_PAST.test(sentence) || CLAIMS_A_BODY.test(sentence) || NOT_ALONE.test(sentence)) return '';
  if (/\d/.test(sentence) || numbersIn(sentence).some((n) => n !== 1)) return '';
  if (readCohostBid(sentence) !== null || cohostGivesUp(sentence)) return '';
  return sentence;
}

/** How many things in a game carry a sentence from its own life: one or two lines of it a game, as the reference hosts have. */
const LIVED_A_GAME = 2;

/** Read the writer's lines. Null unless every thing has a number from 1 to 10. */
export function readWants(reply: string | null | undefined, names: string[], at = new Date().toISOString()): Record<string, Want> | null {
  if (!reply) return null;
  const byKey = new Map(names.map((name) => [thing(name), name]));
  const out: Record<string, Want> = {};
  for (const raw of reply.split(/\r?\n/)) {
    const [name, number, why = '', lived] = raw.replace(/^[\s\-*\d.)]+(?=[A-Za-z])/, '').split('|').map((part) => part.trim());
    // (It sometimes gives the name with its description after it, in brackets.)
    const key = thing((name ?? '').replace(/\s*\(.*$/, ''));
    const want = Math.round(Number(number));
    if (!byKey.has(key) || !(want >= 1 && want <= 10) || out[key]) continue;
    // (A reason that claims a childhood, a family or, since 2026-11-25, a body is left blank: the game
    // plays that thing on its number alone.)
    const reason = why.replace(/[.!]+$/, '').replace(/\d+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const own = livedIn(lived);
    out[key] = { want, why: CLAIMS_A_PAST.test(reason) || claimsABody(reason) ? '' : reason, ...(own ? { lived: own } : {}), at };
  }
  if (Object.keys(out).length !== names.length) return null;
  // Asked for two, a writer may still hang a sentence on every thing. The two it feels most strongly
  // about keep theirs (the furthest from the middle of the scale, first come first on a tie).
  const withOne = Object.keys(out).filter((key) => out[key]!.lived);
  const kept = new Set([...withOne].sort((a, b) => Math.abs(out[b]!.want - 5.5) - Math.abs(out[a]!.want - 5.5)).slice(0, LIVED_A_GAME));
  for (const key of withOne) if (!kept.has(key)) delete out[key]!.lived;
  return out;
}
