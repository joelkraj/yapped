/**
 * Sounds made in code for the speech tests: a voice with a moving pitch and moving formants, music with
 * chords and drums, a TV's noise, a room. Every generator is seeded, so a run is the same every time.
 * Nothing here is a recording.
 */
import { LIVE_SAMPLE_RATE } from '@yapped/shared';

export const RATE = LIVE_SAMPLE_RATE;
const TAU = 2 * Math.PI;

/** A seeded generator of uniform numbers in [0, 1). */
export function random(seed: number) {
  let state = seed % 2147483647 || 1;
  return () => {
    state = (state * 16807) % 2147483647;
    return (state - 1) / 2147483646;
  };
}

export const silence = (seconds: number) => new Float32Array(Math.round(seconds * RATE));

export function rms(sound: Float32Array, from = 0, to = sound.length): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += sound[i]! * sound[i]!;
  return to > from ? Math.sqrt(sum / (to - from)) : 0;
}

/** Scale a sound so the stretches `on` marks have this RMS. */
function scaleTo(sound: Float32Array, on: Uint8Array, level: number): Float32Array {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < sound.length; i++) if (on[i]) (sum += sound[i]! * sound[i]!), count++;
  const gain = count && sum ? level / Math.sqrt(sum / count) : 0;
  for (let i = 0; i < sound.length; i++) sound[i]! *= gain;
  return sound;
}

/** Laid end to end. */
export function join(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) out.set(part, at), (at += part.length);
  return out;
}

/** Added together, as long as the longest; `at` delays each part (seconds). */
export function mix(...parts: { sound: Float32Array; at?: number; gain?: number }[]): Float32Array {
  const length = Math.max(...parts.map((part) => Math.round((part.at ?? 0) * RATE) + part.sound.length));
  const out = new Float32Array(length);
  for (const { sound, at = 0, gain = 1 } of parts) {
    const start = Math.round(at * RATE);
    for (let i = 0; i < sound.length; i++) out[start + i]! += sound[i]! * gain;
  }
  return out;
}

/** A vowel's formants: where they start and end within a syllable (Hz). */
const VOWELS: [number, number][][] = [
  [[300, 700], [2300, 1200]], // "ee" to "ah"
  [[700, 450], [1200, 900]], // "ah" to "oh"
  [[500, 350], [1800, 2200]], // "eh" to "ee"
  [[650, 600], [1000, 1700]], // "aw" to "a"
];

export interface Speech {
  sound: Float32Array;
  /** Which samples are inside a syllable (1) and which are the gaps between them (0). */
  voiced: Uint8Array;
}

/**
 * Something like a person talking: syllables of a voiced sound (a pitch with its harmonics, shaped by
 * two formants that move through each syllable, the pitch gliding as speech does), a breathy
 * consonant at the start of some, and short gaps between. `level` is the RMS inside the syllables.
 */
export function speech(seconds: number, level: number, options: { pitch?: [number, number]; seed?: number; syllableMs?: [number, number]; gapMs?: [number, number] } = {}): Speech {
  const { pitch = [105, 150], seed = 11, syllableMs = [160, 280], gapMs = [50, 140] } = options;
  const next = random(seed);
  const length = Math.round(seconds * RATE);
  const sound = new Float32Array(length);
  const voiced = new Uint8Array(length);
  const phases = new Float64Array(40);
  let at = 0;
  let syllable = 0;
  while (at < length) {
    const on = Math.round(((syllableMs[0] + next() * (syllableMs[1] - syllableMs[0])) / 1000) * RATE);
    const off = Math.round(((gapMs[0] + next() * (gapMs[1] - gapMs[0])) / 1000) * RATE);
    const [[f1a, f1b], [f2a, f2b]] = VOWELS[syllable++ % VOWELS.length]!;
    const f0a = pitch[0] + next() * (pitch[1] - pitch[0]);
    const f0b = Math.max(pitch[0] * 0.85, f0a * (0.85 + next() * 0.3));
    // A consonant before some syllables: 40 ms of breathy noise high up.
    const consonant = next() < 0.5 ? Math.round(0.04 * RATE) : 0;
    let hiss = 0;
    for (let i = 0; i < consonant && at + i < length; i++) {
      hiss = 0.6 * hiss + (next() - 0.5);
      sound[at + i] = (next() - 0.5 - hiss * 0.3) * 0.25;
      voiced[at + i] = 1;
    }
    for (let i = 0; i < on && at + consonant + i < length; i++) {
      const s = i / on;
      const f0 = f0a + (f0b - f0a) * s;
      const f1 = f1a + (f1b - f1a) * s;
      const f2 = f2a + (f2b - f2a) * s;
      // A syllable swells and dies away.
      const shape = Math.sin(Math.PI * Math.min(1, s * 1.1)) ** 0.6;
      let value = 0;
      for (let k = 1; k < phases.length && k * f0 < 4000; k++) {
        phases[k] = (phases[k]! + (TAU * k * f0) / RATE) % TAU;
        const f = k * f0;
        const gain = 1 / (1 + ((f - f1) / 90) ** 2) + 0.7 / (1 + ((f - f2) / 130) ** 2) + 0.15 / (1 + ((f - 2600) / 200) ** 2) + 0.05 / k;
        value += Math.sin(phases[k]!) * gain;
      }
      sound[at + consonant + i] = value * shape + (next() - 0.5) * 0.02;
      voiced[at + consonant + i] = 1;
    }
    at += consonant + on + off;
  }
  scaleTo(sound, voiced, level);
  return { sound, voiced };
}

/** A room's own sound: faint hiss. */
export function room(seconds: number, level = 0.0007, seed = 3): Float32Array {
  const next = random(seed);
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++) out[i] = (next() - 0.5) * level * Math.sqrt(12);
  return out;
}

/** A note with a few harmonics, as a keyboard or a guitar has. */
function note(out: Float32Array, from: number, to: number, hz: number, gain: number) {
  for (let i = from; i < to && i < out.length; i++) {
    const t = (i - from) / RATE;
    const decay = Math.exp(-t * 0.6);
    let value = 0;
    for (let k = 1; k <= 6; k++) value += Math.sin(TAU * hz * k * t) / k ** 1.3;
    out[i]! += value * gain * decay;
  }
}

/**
 * Music in the room: a chord every two seconds (C, A minor, F, G, with the root in the bass), a kick
 * on every beat, a snare on two and four, and a hi-hat on the eighths, at 120 beats a minute. `level`
 * is its RMS over the whole band. Most of its energy is low (the bass and the kick), as the music in
 * 2026-11-27T19-46-20 was.
 */
export function music(seconds: number, level: number, seed = 5): Float32Array {
  const next = random(seed);
  const out = new Float32Array(Math.round(seconds * RATE));
  const chords = [[261.6, 329.6, 392], [220, 261.6, 329.6], [174.6, 220, 261.6], [196, 246.9, 293.7]];
  const bar = 2 * RATE;
  for (let start = 0, n = 0; start < out.length; start += bar, n++) {
    const chord = chords[n % chords.length]!;
    for (const hz of chord) note(out, start, start + bar, hz, 0.12);
    note(out, start, start + bar, chord[0]! / 4, 0.5);
  }
  const beat = RATE / 2;
  for (let start = 0, n = 0; start < out.length; start += beat / 2, n++) {
    // The hi-hat: a click of bright noise.
    let last = 0;
    for (let i = 0; i < 0.03 * RATE && start + i < out.length; i++) {
      const white = next() - 0.5;
      out[start + i]! += (white - last) * 0.15 * Math.exp(-i / (0.008 * RATE));
      last = white;
    }
    if (n % 2) continue;
    // The kick: a falling thump.
    for (let i = 0; i < 0.25 * RATE && start + i < out.length; i++) {
      const t = i / RATE;
      out[start + i]! += Math.sin(TAU * (50 + 80 * Math.exp(-t * 30)) * t) * 0.9 * Math.exp(-t * 14);
    }
    // The snare, on two and four: a crack of noise.
    if (n % 4 === 2) for (let i = 0; i < 0.15 * RATE && start + i < out.length; i++) out[start + i]! += (next() - 0.5) * 0.5 * Math.exp(-i / (0.04 * RATE));
  }
  return scaleTo(out, new Uint8Array(out.length).fill(1), level);
}

/**
 * A TV across the room: broadband noise, more of it low than high, its loudness rising and falling a
 * few times a second as a crowd or an audience does.
 */
export function tvNoise(seconds: number, level: number, seed = 9): Float32Array {
  const next = random(seed);
  const out = new Float32Array(Math.round(seconds * RATE));
  // Pink-ish noise: three smoothed noises of different speeds.
  let a = 0;
  let b = 0;
  let c = 0;
  let swell = 0.5;
  let target = 0.5;
  for (let i = 0; i < out.length; i++) {
    const white = next() - 0.5;
    a = 0.997 * a + white * 0.05;
    b = 0.96 * b + white * 0.2;
    c = 0.6 * c + white * 0.5;
    if (i % Math.round(RATE / 5) === 0) target = 0.3 + next() * 0.9;
    swell += (target - swell) * 0.0005;
    out[i] = (a + b + c + white * 0.3) * swell;
  }
  return scaleTo(out, new Uint8Array(out.length).fill(1), level);
}

/** The sound as it comes back into a microphone from the speakers: quieter, and a little late. */
export function echoOf(sound: Float32Array, db: number, delayMs = 60): Float32Array {
  const gain = 10 ** (db / 20);
  const delay = Math.round((delayMs / 1000) * RATE);
  const out = new Float32Array(sound.length + delay);
  for (let i = 0; i < sound.length; i++) out[i + delay] = sound[i]! * gain;
  return out;
}

/** The 20 ms frames the studio measures, in order. */
export function* frames(sound: Float32Array, ms = 20): Generator<{ frame: Float32Array; from: number; index: number }> {
  const size = Math.round((ms / 1000) * RATE);
  for (let from = 0, index = 0; from + size <= sound.length; from += size, index++) yield { frame: sound.subarray(from, from + size), from, index };
}

export const toInt16 = (sound: Float32Array) => Int16Array.from(sound, (x) => Math.max(-32768, Math.min(32767, Math.round(x * 32767))));
