import fsp from 'node:fs/promises';
import path from 'node:path';
import { repoRoot } from '../config.js';

/**
 * The small sounds a cohost makes while the creator is talking: "mm", a scoff, an "oh?".
 *
 * On a call, the one who is listening is not silent. The voice service cannot do this: it does not
 * listen and speak at once, so while the creator talks the cohost is a held breath, and a long
 * sentence of theirs lands in nothing. So the sounds are recorded once, in the cohost's own live
 * voice (`scripts/make-murmurs.ts`, kept in `personas/<id>-sounds/`), and the producer plays one
 * under the creator's sentence now and then: when they have been going for a while and take a
 * breath, never over a question, never when a move is being made, and not often.
 *
 * Since 2026-11-25 they go into the cohost's track of the recording as well, so they can be in a Short,
 * and a voice whose words are written in the engine (chain-voice.ts) makes its own in its own voice when
 * a session starts: the sounds recorded for Gemini Live are never played in another voice. In the
 * reference Shorts 26 of 879 labelled turns overlap the one before, and 80 more are reactions of three
 * words or fewer between the other's lines, 5.3 a Short (study of 2026-11-25). Off unless the studio
 * asks for them: whether a sound made beforehand passes the creator's ear is not known, and the one
 * made beforehand that was tried, the laugh, did not ("Don't ever laugh again. That was weird.").
 */

/** They have to have been talking this long before a sound is made under them. (3.5 s until 2026-11-25: the plan's 2.0 s, nearer the references' reactions.) */
export const MURMUR_AFTER_MS = 2000;
/** And this long has to have passed since the last one (12 s until 2026-11-25), aiming at about one a minute. */
export const MURMUR_EVERY_MS = 15_000;
/** And no more than this many in a game. */
export const MURMURS_A_GAME = 6;
/** What they have said in the stretch has to be this many words at least (8 until 2026-11-25). */
export const MURMUR_WORDS = 5;
/** Even then, only some of the time: a sound at every breath is a tic. */
export const MURMUR_CHANCE = 0.6;

/** What they are saying, as far as a small sound under it goes. A joke gets none (see murmurKind). */
export type MurmurKind = 'boast' | 'runsDown' | 'news' | 'along';

/**
 * What it says under them, by what they are saying, for a voice that makes its own (chain-voice.ts
 * makes two takes of each in its voice). A scoff at a boast, a protest when they run down a thing of
 * its own, surprise at news, and otherwise the sounds of following along. Nothing for a joke: the
 * creator's rule is no recorded laugh.
 */
export const MURMUR_SAYS: Record<MurmurKind, string[]> = {
  boast: ['Pff.', 'Okay...'],
  runsDown: ['No!', 'Hey.'],
  news: ['Oh?', 'Wait, what?'],
  along: ['Mm.', 'Yeah.'],
};
/** All of them, for making their takes. */
export const MURMUR_LINES: string[] = Object.values(MURMUR_SAYS).flat();
/**
 * The same, by the names of the sounds recorded for Gemini Live (scripts/make-murmurs.ts). "ha", the
 * laugh, is recorded and never chosen. "no", "ohh" and "what" were added on 2026-11-25 and are only
 * played once they have been recorded.
 */
const RECORDED: Record<MurmurKind, string[]> = {
  boast: ['pff', 'hm'],
  runsDown: ['no'],
  news: ['oh', 'ohh', 'what'],
  along: ['mm', 'mhm', 'hm'],
};

/** The recorded sounds of a persona, by name. Empty when it has none. */
export async function loadMurmurs(persona: string): Promise<Map<string, Buffer>> {
  const dir = path.join(repoRoot, 'personas', `${persona}-sounds`);
  const out = new Map<string, Buffer>();
  try {
    for (const file of await fsp.readdir(dir)) {
      if (file.endsWith('.pcm')) out.set(file.slice(0, -4), await fsp.readFile(path.join(dir, file)));
    }
  } catch {
    // No sounds recorded for this persona: it listens in silence, as before.
  }
  return out;
}

/**
 * Whether this is a moment for one: `soFar` is what they have said in this stretch, read at a breath.
 * `made` is how many there have been in this game, and `theirMove` whether the game is waiting on a
 * move of theirs (their thinking time, which is never filled).
 */
export function murmurDue(o: { talkingMs: number; sinceLastMs: number; soFar: string; dice: number; made?: number; theirMove?: boolean }): boolean {
  const text = o.soFar.trim();
  if (o.talkingMs < MURMUR_AFTER_MS || o.sinceLastMs < MURMUR_EVERY_MS || o.dice >= MURMUR_CHANCE) return false;
  if ((o.made ?? 0) >= MURMURS_A_GAME || o.theirMove === true) return false;
  // A question is waiting for an answer, not a noise; and a few words are not a stretch of talk.
  return !text.endsWith('?') && text.split(/\s+/).length >= MURMUR_WORDS;
}

/** Words that run a thing down: said with the name of a thing the cohost has, they are about its thing. */
const RUNS_DOWN = /\b(junk|trash|garbage|rubbish|useless|pointless|stupid|dumb|lame|terrible|awful|worst|waste|overpaid|overrated|ugly|sucks?|crap|rip-?off|ripped off)\b/;

/**
 * What they are saying, for a sound under it: a boast, a thing the cohost has (`owns`, by name) run
 * down, news, or anything else. Null for a joke, which gets no sound (no recorded laugh).
 */
export function murmurKind(soFar: string, owns: string[] = []): MurmurKind | null {
  const text = soFar.toLowerCase();
  const names = owns.map((name) => name.toLowerCase().replace(/^(?:a|an|the)\s+/, '').trim()).filter(Boolean);
  // (By the thing's whole name, or the last word of it: "your generator" for "A generator", "the food" for "Ten years of food".)
  const named = names.some((name) => text.includes(name) || ((name.split(/\s+/).at(-1) ?? '').length >= 4 && new RegExp(`\\b${name.split(/\s+/).at(-1)!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text)));
  if (named && RUNS_DOWN.test(text)) return 'runsDown';
  if (/\b(lol|ha ?ha|funny|hilarious|joking|kidding|you should have seen)\b/.test(text)) return null;
  if (/\b(i never lose|i always win|trust me|obviously|easily|i'?m the best|no contest|i guarantee|you can't beat)\b/.test(text)) return 'boast';
  if (/\b(guess what|you know what|actually|turns out|no wait|hold on|listen)\b/.test(text)) return 'news';
  return 'along';
}

const pickOf = (names: string[], dice: number) => (names.length ? names[Math.min(names.length - 1, Math.floor(dice * names.length))]! : null);

/**
 * Which recorded sound, for what they are saying (a voice that hears the room: see scripts/make-murmurs.ts).
 * Never the one made last. Null for a joke, or if none is to hand.
 */
export function murmurFor(soFar: string, have: string[], last: string, dice: number, owns: string[] = []): string | null {
  const kind = murmurKind(soFar, owns);
  return kind ? pickOf(RECORDED[kind].filter((name) => have.includes(name) && name !== last), dice) : null;
}

/** The same for a voice that makes its own (see MURMUR_SAYS): which words, of those it has a take of (`have`). */
export function murmurWordsFor(soFar: string, have: string[], last: string, dice: number, owns: string[] = []): string | null {
  const kind = murmurKind(soFar, owns);
  return kind ? pickOf(MURMUR_SAYS[kind].filter((words) => have.includes(words) && words !== last), dice) : null;
}
