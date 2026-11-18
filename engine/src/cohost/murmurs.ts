import fsp from 'node:fs/promises';
import path from 'node:path';
import { repoRoot } from '../config.js';

/**
 * The small sounds a cohost makes while the creator is talking: "mm", a short laugh, a scoff.
 *
 * On a call, the one who is listening is not silent. The voice service cannot do this: it does not
 * listen and speak at once, so while the creator talks the cohost is a held breath, and a long
 * sentence of theirs lands in nothing. So the sounds are recorded once, in the cohost's own live
 * voice (`scripts/make-murmurs.ts`, kept in `personas/<id>-sounds/`), and the producer plays one
 * under the creator's sentence now and then: when they have been going for a while and take a
 * breath, never over a question, never when a move is being made, and not often.
 *
 * They are heard live and are not in the recording: a Short is cut from the two voice tracks.
 */

/** They have to have been talking this long before a sound is made under them. */
export const MURMUR_AFTER_MS = 3500;
/** And this long has to have passed since the last one. */
export const MURMUR_EVERY_MS = 12_000;
/** Even then, only some of the time: a sound at every breath is a tic. */
export const MURMUR_CHANCE = 0.6;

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

/** Whether this is a moment for one: `soFar` is what they have said in this stretch, read at a breath. */
export function murmurDue(o: { talkingMs: number; sinceLastMs: number; soFar: string; dice: number }): boolean {
  const text = o.soFar.trim();
  if (o.talkingMs < MURMUR_AFTER_MS || o.sinceLastMs < MURMUR_EVERY_MS || o.dice >= MURMUR_CHANCE) return false;
  // A question is waiting for an answer, not a noise; and a few words are not a stretch of talk.
  return !text.endsWith('?') && text.split(/\s+/).length >= 8;
}

/**
 * Which sound, for what they are saying: a laugh for a joke, a scoff for a boast, "oh?" for news,
 * and otherwise one of the sounds of following along. Never the one made last. Null if none is to hand.
 */
export function murmurFor(soFar: string, have: string[], last: string, dice: number): string | null {
  const text = soFar.toLowerCase();
  const first = (names: string[]) => names.filter((name) => have.includes(name) && name !== last);
  const pick = (names: string[]) => (names.length ? names[Math.min(names.length - 1, Math.floor(dice * names.length))]! : null);
  if (/\b(lol|ha ?ha|funny|hilarious|joking|kidding|you should have seen)\b/.test(text)) return pick(first(['ha'])) ?? pick(first(['mm', 'mhm']));
  if (/\b(i never lose|i always win|trust me|obviously|easily|i'?m the best|no contest|i guarantee|you can't beat)\b/.test(text)) return pick(first(['pff', 'hm']));
  if (/\b(guess what|you know what|actually|turns out|no wait|hold on|listen)\b/.test(text)) return pick(first(['oh', 'hm']));
  return pick(first(['mm', 'mhm', 'hm']));
}
