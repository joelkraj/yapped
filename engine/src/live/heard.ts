/**
 * What of a reply was heard, when the creator cut it off.
 *
 * The chain voice hands its words out a sentence at a time, at the first sound of that sentence (see
 * chain-voice.ts), so where each sentence begins in the reply's sound is known exactly. Three places used
 * to guess the heard words from the share of characters played instead: a cut at a quarter of the sound
 * kept a quarter of the letters, which in a reply with a short first sentence and a long second one put
 * words into the record, the cohost's memory and the creator's subtitles that nobody heard, and in one
 * with a long first sentence dropped words that everybody did.
 *
 * Here the heard words are whole sentences: every sentence whose sound had finished playing. The sentence
 * the cut landed in is reported as partial, with how much of its sound was heard. Its words only count as
 * heard where the voice said when each word ended (provider alignment); without that, nothing pretends to
 * know which of its words were out.
 */

/** One sentence of a reply, where its sound begins (ms into the reply), and when each of its words ended if the voice said so. */
export interface Spoken {
  text: string;
  atMs: number;
  /** From the voice's own alignment, ms from the sentence's first sound. No voice in use sends this yet. */
  words?: { text: string; endMs: number }[];
}

export interface Heard {
  /** The words that were heard: whole sentences, and any words of the cut sentence that alignment says were out. */
  text: string;
  /** All of it was heard. */
  whole: boolean;
  /** The sentence the cut landed in, if it landed in one. `words` only when the voice said when its words ended. */
  partial: { text: string; heardMs: number; ms: number; words?: string } | null;
  /** What was never played (the cut sentence included). */
  unheard: string;
  /** Each sentence, where it sits in the reply, and how much of it was heard. */
  sentences: { text: string; fromMs: number; toMs: number; heard: 'all' | 'part' | 'none' }[];
}

/**
 * A sentence's sound ends on a breath of silence: cut in that breath, its words were all out. The breath
 * is taken as at most 150 ms, and never more than a third of the sentence (a one-word "Six." is short).
 */
const TAIL_MS = 150;

export interface HeardOptions {
  /** A cut this close to the end of the sound counts as the whole reply heard (the live paths used 250 ms, the recording 50 ms; each keeps its own). */
  wholeWithinMs?: number;
  /** The reply's sound is still arriving: its last sentence may go on past `totalMs`, so it is never taken as heard whole. */
  open?: boolean;
}

/** Turn `playedMs` of a reply's sound into what was heard of it, by sentence. */
export function heardOf(spans: readonly Spoken[], totalMs: number, playedMs: number, options: HeardOptions = {}): Heard {
  const ordered = [...spans].sort((a, b) => a.atMs - b.atMs);
  const whole = !options.open && playedMs >= totalMs - (options.wholeWithinMs ?? 250);
  const heard: string[] = [];
  const unheard: string[] = [];
  const sentences: Heard['sentences'] = [];
  let partial: Heard['partial'] = null;
  ordered.forEach((span, i) => {
    const fromMs = span.atMs;
    const toMs = Math.max(fromMs, ordered[i + 1]?.atMs ?? totalMs);
    const last = i === ordered.length - 1;
    const tail = options.open && last ? -Infinity : Math.min(TAIL_MS, (toMs - fromMs) / 3);
    if (whole || playedMs >= toMs - tail) {
      heard.push(span.text);
      sentences.push({ text: span.text, fromMs, toMs, heard: 'all' });
    } else if (playedMs > fromMs && !partial) {
      const into = playedMs - fromMs;
      const out = span.words?.filter((word) => word.endMs <= into).map((word) => word.text);
      const words = out?.length ? out.join(' ') : undefined;
      if (words) heard.push(words);
      partial = { text: span.text.trim(), heardMs: Math.round(into), ms: Math.round(toMs - fromMs), ...(words ? { words } : {}) };
      sentences.push({ text: span.text, fromMs, toMs, heard: 'part' });
      unheard.push(span.text);
    } else {
      unheard.push(span.text);
      sentences.push({ text: span.text, fromMs, toMs, heard: 'none' });
    }
  });
  const join = (parts: string[]) => parts.map((part) => part.trim()).filter(Boolean).join(' ');
  return { text: join(heard), whole, partial, unheard: join(unheard), sentences };
}

/**
 * The old estimate, for a voice whose words do not arrive with their sound (Gemini and Grok send theirs
 * as a running transcript, ahead of or behind the audio): the share of the letters that matches the share
 * of the sound played, back to the last whole word. Kept exactly as it was, so their records do not change.
 */
export function heardByShare(text: string, share: number): string {
  return text.slice(0, text.lastIndexOf(' ', Math.floor(text.length * Math.max(0, Math.min(1, share)))) + 1).trim();
}

/** The note a cut-off cohost is given about its last reply, so it does not refer back to words nobody heard. */
export function cutOffNote(heard: Heard): string {
  const partial = heard.partial;
  if (heard.text && partial && !partial.words) {
    return `The creator cut you off. They heard all of: "${heard.text}" Then they cut in part way through "${partial.text}", so they may not have heard the end of that. Nothing after it was said, so do not refer back to it.`;
  }
  if (heard.text) return `The creator cut you off. The only part of your last reply anyone heard was: "${heard.text}" The rest was never said, so do not refer back to it.`;
  if (partial) return `The creator cut you off part way through your first sentence, "${partial.text}", so they heard its start and not all of it. Nothing after it was said, so do not refer back to it.`;
  return 'The creator cut you off before any of your last reply was heard. It was never said, so do not refer back to it.';
}

/**
 * A reply's words as they go out, sentence by sentence, against how much of its sound had gone out before
 * each: what the live socket keeps for the reply now playing. Deltas that arrive at the same point in the
 * sound belong to one sentence (the lane journal merges them the same way).
 */
export class ReplyWords {
  private spans: Spoken[] = [];
  private ms = 0;

  /** A new reply has begun. */
  begin(): void {
    this.spans = [];
    this.ms = 0;
  }

  /** Its sound went out. */
  sound(ms: number): void {
    this.ms += ms;
  }

  /** Its words went out, just ahead of the sound that says them. Returns where in the reply they begin, in ms. */
  words(delta: string): number {
    const last = this.spans.at(-1);
    if (last && last.atMs === this.ms) last.text += delta;
    else this.spans.push({ text: delta, atMs: this.ms });
    return this.ms;
  }

  get soundMs(): number {
    return this.ms;
  }

  heard(playedMs: number): Heard {
    return heardOf(this.spans, this.ms, playedMs);
  }
}
