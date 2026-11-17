import type { LiveEvent } from '@yapped/shared';

/** One line of the conversation, as the studio shows it. */
export type Line = { who: 'you' | 'cohost' | 'producer' | 'reader'; text: string; open: boolean; latencyMs?: number | null; /** When a producer's ruling was made, so it can be shown for a few seconds. */ at?: number };

const closeAll = (lines: Line[], who: 'you' | 'cohost') => lines.map((line) => (line.who === who && line.open ? { ...line, open: false } : line));

/** Where this speaker's open line is, or -1. */
function openAt(lines: Line[], who: 'you' | 'cohost'): number {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i]!.who === who && lines[i]!.open) return i;
  return -1;
}

const wordsOf = (text: string) => text.toLowerCase().match(/[a-z0-9']+/g) ?? [];

/** Two accounts of one sentence: most of the shorter one's words are in the longer one. */
export function sameSentence(a: string, b: string): boolean {
  const [short, long] = wordsOf(a).length <= wordsOf(b).length ? [wordsOf(a), new Set(wordsOf(b))] : [wordsOf(b), new Set(wordsOf(a))];
  if (!short.length) return true;
  return short.filter((word) => long.has(word)).length / short.length >= 0.5;
}

/**
 * The cohost is speaking: one of its lines is still open.
 *
 * It used to be "its line is the last one on screen". But what the creator said is often written down
 * after the cohost has begun to answer it, and that put a new line under the cohost's: its window
 * stopped talking and the subtitles reshuffled, in the middle of its sentence.
 */
export const cohostTalking = (lines: Line[]): boolean => lines.some((line) => line.who === 'cohost' && line.open);

/**
 * What the phone shows beside the cohost's window: the cohost's line, and the creator's own while they
 * are the one talking and until the answer to them has words.
 *
 * While the cohost is speaking only its line is on screen, so nothing moves under a sentence that is
 * being said. And until a reply that has opened has words, the screen stays exactly as it was: it used
 * to go blank for a moment, or flash the "Just talk" hint, every time the cohost spoke twice in a row.
 */
export function onPhone(lines: Line[]): { cohost?: Line; you?: Line; hint: boolean } {
  const spoken = lines.filter((line) => (line.who === 'cohost' || line.who === 'you') && line.text);
  const onNow = [...lines].reverse().find((line) => line.who === 'cohost' && line.open && line.text);
  const cohost = onNow ?? spoken.filter((line) => line.who === 'cohost').at(-1);
  const you = !onNow && spoken.at(-1)?.who === 'you' ? spoken.at(-1) : undefined;
  // (The hint stays until there is a line to show in its place: taken away when the first reply opened,
  // it left nothing at all on screen for a moment.)
  return { cohost, you, hint: !cohost && !you };
}

/** What one event from the live session does to the lines on screen. */
export function linesAfter(prev: Line[], event: LiveEvent): Line[] {
  switch (event.type) {
    case 'producer':
      return [...prev, { who: 'producer', text: event.text, open: false, at: Date.now() }];
    case 'reader':
      return [...prev, { who: 'reader', text: event.text, open: false }];
    case 'you-start':
      // The studio and the voice service can both report the same start; keep one line.
      // Talking over the cohost closes its line where it stood.
      return openAt(prev, 'you') !== -1 ? prev : [...closeAll(prev, 'cohost'), { who: 'you', text: '', open: true }];
    case 'you-text': {
      // What the creator said arrives as growing versions of one sentence, and sometimes again,
      // written down better, from the producer's own ears.
      const mine = openAt(prev, 'you');
      if (mine !== -1) return [...prev.slice(0, mine), { ...prev[mine]!, text: event.text }, ...prev.slice(mine + 1)];
      const answer = openAt(prev, 'cohost');
      if (answer === -1) return [...prev, { who: 'you', text: event.text, open: true }];
      // The cohost is already answering. If this is the sentence it is answering, it belongs before
      // the answer: it replaces the earlier account of that sentence, or goes in ahead of the answer.
      const before = prev[answer - 1];
      if (before?.who === 'you') {
        if (sameSentence(before.text, event.text)) return [...prev.slice(0, answer - 1), { ...before, text: event.text }, ...prev.slice(answer)];
        // Something else, said while the cohost talks: it goes after, and the cohost's line stays open.
        return [...prev, { who: 'you', text: event.text, open: false }];
      }
      return [...prev.slice(0, answer), { who: 'you', text: event.text, open: false }, ...prev.slice(answer)];
    }
    case 'cohost-start':
      return [...closeAll(closeAll(prev, 'you'), 'cohost'), { who: 'cohost', text: '', open: true, latencyMs: event.latencyMs }];
    case 'cohost-text': {
      const its = openAt(prev, 'cohost');
      if (its === -1) return [...prev, { who: 'cohost', text: event.delta, open: true }];
      return [...prev.slice(0, its), { ...prev[its]!, text: prev[its]!.text + event.delta }, ...prev.slice(its + 1)];
    }
    case 'cohost-done':
      return closeAll(prev, 'cohost');
    default:
      return prev;
  }
}
