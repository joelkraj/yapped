import type { EarsTiming } from './ears.js';

/**
 * Whether a short stock word the ears wrote down ("you", "Okay.", "Thank you.") was the creator, decided
 * once, before it is shown as their subtitle or goes anywhere else.
 *
 * Whisper writes these into a room with nobody talking, and the creator says them too. Two pieces of
 * evidence tell them apart: how sure the ears were of the reading, and whether the microphone carried a
 * voice (see mic-voice.ts) inside the stretch of sound that reading covers. The test used to be a voice
 * anywhere in the last stretch, and a voice exempted any reading however unsure: at 2026-11-27T22-05-56
 * t=10.2 medium read a breath as "you" at -0.94 with the microphone voiced, and it went out as his
 * subtitle before the stock-phrase filter further on dropped it for the writer.
 *
 * The readings of the evening (all four live logs of 2026-11-27, read for this):
 *   - his own, read with his voice on the microphone: "Okay." at -0.17 to -0.26 (small.en), "Okay"
 *     at -0.53 (small.en, 21-11-16 t=63 and 22-05-56 t=163);
 *   - the room (a fan's rumble, and breaths): "you" at -0.77 to -0.99, "Thank you." at -0.54 to -0.81,
 *     all from medium (whose "okay" at -0.53 in the rumble may or may not have been him).
 * So a sure reading is always theirs; a voiced one is theirs down to VOICED_SURE; below that, or unsure
 * with no voice in its own stretch, it is the room. Only a reading that is nothing but a stock phrase is
 * judged at all: "yeah you", "you did", a bid, any sentence with more in it, is never touched here, and
 * neither is a sure "you".
 */

/** How sure the ears must say they were of a stock phrase (its average log-probability) for it to be theirs on its own. */
export const STOCK_SURE = -0.5;
/**
 * How sure is still theirs when the microphone carried a voice in the reading's own stretch: his softest
 * real "Okay" read at -0.53, and of medium's 34 readings that evening five were as sure as this (-0.53
 * to -0.6, all in the rumble of 19-46-20, which the microphone no longer takes for a voice).
 */
export const VOICED_SURE = -0.6;
/** How much voice inside a reading's stretch makes it voiced: a tenth of a second, as the microphone's own test asks of a voice. */
export const VOICED_MS = 100;

/**
 * Roughly when the stretch of sound the ears read for a line began: the reading arrives `quiet` +
 * `behind` after the line's last sound, and read `audio` of sound, the half second of quiet that ended
 * the line among it (as scripts/mic-voice-check.ts reckons it), with 0.3 s to spare.
 */
export const readFrom = (now: number, timing?: Pick<EarsTiming, 'audio' | 'quiet' | 'behind'>) =>
  now - (timing?.quiet ?? 500) - (timing?.behind ?? 400) - Math.max(300, (timing?.audio ?? 1500) - 600) - 300;

/**
 * The stretch of sound a reading covers: from readFrom to its last sound, `quiet` + `behind` before it
 * arrived, with 0.2 s to spare at the end (the microphone's test lags a voice by a block or two).
 */
export const readSpan = (now: number, timing?: Pick<EarsTiming, 'audio' | 'quiet' | 'behind'>) => ({
  from: readFrom(now, timing),
  to: now - (timing?.quiet ?? 500) - (timing?.behind ?? 400) + 200,
});

/** Where the microphone carried a voice, for the last while: enough to look back over any reading. */
export interface VoiceTrail {
  /** A block of microphone audio from `from` to `to` (epoch ms) carried a voice. */
  voiced(from: number, to: number): void;
  /** How much of `from` to `to` carried a voice. */
  voicedMs(from: number, to: number): number;
}

export function voiceTrail(keepMs = 20_000): VoiceTrail {
  const stretches: { from: number; to: number }[] = [];
  return {
    voiced(from, to) {
      if (!(to > from)) return;
      const last = stretches.at(-1);
      // Blocks follow one another: one long stretch, not a thousand little ones.
      if (last && from >= last.from && from <= last.to + 1) last.to = Math.max(last.to, to);
      else stretches.push({ from, to });
      while (stretches.length && stretches[0]!.to < to - keepMs) stretches.shift();
    },
    voicedMs(from, to) {
      let ms = 0;
      for (const one of stretches) ms += Math.max(0, Math.min(to, one.to) - Math.max(from, one.from));
      return ms;
    },
  };
}

export type ShortWordReason = 'not-stock' | 'no-words' | 'sure' | 'voiced' | 'unsure-voiced' | 'unsure-unvoiced' | 'no-confidence';

export interface ShortWordVerdict {
  /** Whether it is the creator's: shown, and gone by. */
  keep: boolean;
  reason: ShortWordReason;
  /** How much voice was in its own stretch, where that was asked. */
  voicedMs?: number;
}

/**
 * The decision for one final reading. `stock`: the reading is nothing but a stock phrase (see
 * onlyStockPhrase in socket.ts). `voicedMs`: how much voice the microphone carried inside the reading's
 * own stretch (see readSpan and VoiceTrail).
 */
export function judgeShortWord(stock: boolean, timing: Pick<EarsTiming, 'logprob' | 'nothing'> | undefined, voicedMs: number): ShortWordVerdict {
  if (!stock) return { keep: true, reason: 'not-stock' };
  if (timing?.nothing === true) return { keep: false, reason: 'no-words', voicedMs };
  const sure = timing?.logprob;
  // Ears that say nothing of how sure they were (an older transcriber) are left to the tests after this
  // one, as before: a stock phrase with no voice in the last second and a half is the room (see heardLocally).
  if (typeof sure !== 'number') return { keep: true, reason: 'no-confidence', voicedMs };
  if (sure >= STOCK_SURE) return { keep: true, reason: 'sure', voicedMs };
  const voiced = voicedMs >= VOICED_MS;
  if (voiced && sure >= VOICED_SURE) return { keep: true, reason: 'voiced', voicedMs };
  return { keep: false, reason: voiced ? 'unsure-voiced' : 'unsure-unvoiced', voicedMs };
}
