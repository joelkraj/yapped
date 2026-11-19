import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Persona } from '@yapped/shared';
import { projectsDir } from '../config.js';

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
 *   time that thing comes up, it wants it as much as it did, and for the same reason;
 * - the mood it left its last game in, which fades over a day or so and is there when the next begins.
 */

export interface Want {
  /** 1 (would not take it for free) to 10 (has to have it). */
  want: number;
  /** Why, in a few plain words: the reason it would give. */
  why: string;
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

export async function loadStanding(persona: string): Promise<Standing> {
  try {
    const found = JSON.parse(await fsp.readFile(file(persona), 'utf8')) as Partial<Standing>;
    // (Until this moment the wants were not decided at all: the small model that wrote them gave the
    // things 10, 8, 6, 3 and 1 in the order they were listed, with a slogan beside each, so Kobe Bryant
    // was a 1 "because he matches my relentless competitive drive". Those are not opinions to keep.)
    const wants = Object.fromEntries(Object.entries(found.wants ?? {}).filter(([, want]) => want.at >= WANTS_SINCE));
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

export const WANTS_WRITER = `You decide what one player in a two-player party game wants, as that player. You are given who they are, the game, the things that will come up in it, and what they decided about some of those things in earlier games.

For every thing, say how much THIS player wants it or rates it, from 1 (would not take it for free) to 10 (has to have it), and why, in four to nine words, the way they would say it out loud to a friend.

Rules:
- Decide as the character, from who they are: what they care about, what they look down on. Not what a sensible person would pick.
- Decide each thing on its own. The order they are listed in means nothing, and the numbers are not a ladder to hand out down the list.
- The number and the reason go together: a high number has what is great about the thing, a low number has what is wrong with it.
- The reason is about the THING. Never about winning, losing, dominating, beating anyone or the game being played.
- Where the player is said to ALWAYS fall for a kind of thing or to NEVER stand one, and a thing here plainly is that kind, that settles it: 9 or 10 for the one, 1 or 2 for the other, and the reason says so in their words ("It has cheese on it. Done." "Everybody says that one. No."). Do not stretch it to things that are not that kind.
- Opinions are uneven. Use the whole range: at least one thing at 9 or 10 and at least one at 1 or 2, and no more than two things on the same number.
- Where an earlier decision is given, keep it within one point and keep what its reason is about, unless it plainly makes no sense in this game. If the earlier reason reads like a slogan, say the same thing plainly.
- The reason is a reason: what the thing does for this player, or fails to do. Not a joke, not an insult, not a description of the thing, nothing about the other player, no "you". No numbers in it.
- THE REASON IS SAID, NOT WRITTEN. It is one plain thing a person blurts on a call: something they would do with it, a thing everybody knows about it, or how it makes them feel. Right: "I would eat it every single day." "Nobody could ever guard him." "It is the only one I would rewatch." "The fries are always cold." Wrong: "Greasy buckets taste like pure victory." "Pure heart beats raw height always." "Chaos fuels the creative spirit." Those are slogans: a balanced little saying with an abstract word in it (pure, victory, spirit, heart, chaos, greatness, legacy, essence) that nobody has ever said out loud. If it would look good on a poster, write it again as something you would say with your mouth full.
- Nothing made up about real people or real things: an opinion, or what is widely known.
- Use each thing's name exactly as given, without what is in brackets after it.

Reply with one line for each thing and nothing else, in this form:
Name | number | reason`;

/** What the wants writer is asked: the character, the game, the things, and what was decided before. */
export function wantsAsk(character: string, game: string, items: { name: string; blurb?: string }[], before: Record<string, Want>): string {
  const earlier = items.flatMap((item) => {
    const had = before[thing(item.name)];
    return had ? [`- ${item.name}: ${had.want} (${had.why})`] : [];
  });
  return `The player: ${character}\n\n${game}\n\nThe things:\n${items.map((item) => `- ${item.name}${item.blurb ? ` (${item.blurb})` : ''}`).join('\n')}${earlier.length ? `\n\nDecided in earlier games:\n${earlier.join('\n')}` : ''}`;
}

/** Read the writer's lines. Null unless every thing has a number from 1 to 10. */
export function readWants(reply: string | null | undefined, names: string[], at = new Date().toISOString()): Record<string, Want> | null {
  if (!reply) return null;
  const byKey = new Map(names.map((name) => [thing(name), name]));
  const out: Record<string, Want> = {};
  for (const raw of reply.split(/\r?\n/)) {
    const [name, number, ...why] = raw.replace(/^[\s\-*\d.)]+(?=[A-Za-z])/, '').split('|').map((part) => part.trim());
    // (It sometimes gives the name with its description after it, in brackets.)
    const key = thing((name ?? '').replace(/\s*\(.*$/, ''));
    const want = Math.round(Number(number));
    if (!byKey.has(key) || !(want >= 1 && want <= 10) || out[key]) continue;
    out[key] = { want, why: why.join(' ').replace(/[.!]+$/, '').replace(/\d+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80), at };
  }
  return Object.keys(out).length === names.length ? out : null;
}
