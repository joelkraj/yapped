/**
 * Whether a stretch of microphone carries a voice: the evidence for it, frame by frame, and a decision
 * with its reasons.
 *
 * The studio (cutting the cohost off when the creator talks over it) and the engine (waiting for a
 * quiet before the producer moves) used to answer this with two loudness rules of their own. Loudness
 * alone took a fan's rumble for talk (2026-11-27, see engine/src/live/mic-voice.ts), and music in the
 * room for the creator cutting in (2026-11-27T19-46-20: a reply held and then cut at 26 to 28 s with
 * nobody talking). So both now read the same evidence, here:
 *
 * - the level in the speech band (a fourth-order high-pass at 250 Hz, a low-pass at 3400 Hz), so a
 *   rumble or a hum is not a voice;
 * - that level against the whole band, as a share, for the log;
 * - the room: the level the quietest tenth of the last six seconds is under, taken in fiftieths of a
 *   second, so a steady noise (or music that goes on) becomes the room within seconds, while the gaps
 *   between words keep talk from ever becoming it;
 * - voicing: how strongly the sound repeats at a pitch a voice has (80 to 400 Hz), from the normalised
 *   autocorrelation. A voice's vowels do; hiss, a TV's static, drums and a breath do not;
 * - what the studio is playing itself (the cohost, the reader): its own voice coming back in through
 *   the speakers is not the creator talking, so the bar is raised to clear the loudest echo of it that
 *   a room gives back.
 *
 * Pure arithmetic on Float32Array (full scale 1) or Int16Array: no Buffer and nothing of Node's, so the
 * browser and the engine run the same code.
 */

/** Where the speech band starts. A man's fundamental (about 120 Hz) goes with the rumble; its harmonics carry the words. */
export const SPEECH_FROM_HZ = 250;
/** Where it ends: the telephone band's top, above which a voice has little but hiss has plenty. */
export const SPEECH_TO_HZ = 3400;
/** The frames the evidence is taken in: the gaps between words are this short. */
export const FRAME_MS = 20;
/** How far back the room's level is taken. */
export const ROOM_SPAN_MS = 6000;
/** The room is the level this share of those frames are quieter than. */
export const ROOM_SHARE = 0.1;
/** A voice is this many times the room. */
export const ABOVE_ROOM = 4;
/** And never quieter than this in the speech band, whatever the room: below it is a breath or a chair. */
export const QUIETEST_VOICE = 0.006;
/** The lowest and highest pitch taken for a voice. */
export const PITCH_FROM_HZ = 80;
export const PITCH_TO_HZ = 400;
/** A frame whose sound repeats at least this strongly at a voice's pitch is voiced. */
export const VOICED = 0.5;
/**
 * A loud frame without a pitch still counts this long after a voiced one: the consonants inside a word
 * ("s", "t", "f") have none, and a word is not two words because of them.
 */
export const UNVOICED_WITHIN_MS = 160;
/**
 * The most of what the studio plays that comes back into the microphone, as a share of its level: -15
 * dB, a laptop's speakers a foot or two from its microphone with the browser's echo cancelling off.
 */
export const ECHO_GAIN = 10 ** (-15 / 20);
/**
 * A voice has to clear that echo by this much (3 dB), so the echo's own peaks are not taken for one. (At
 * 6 dB, the creator talking over the cohost at an ordinary level was heard in 55% of their syllables;
 * at 3 dB in 69%, and an echo as loud as -12 dB still almost never counts.)
 */
export const ECHO_MARGIN = 1.4;
/** How long an echo of what was played can still be arriving: the room's reverberation and the sound card's delays. */
export const ECHO_TAIL_MS = 200;

/** One second-order section (RBJ's cookbook), its state kept from call to call. */
export function biquad(kind: 'highpass' | 'lowpass', rate: number, hz: number, q = Math.SQRT1_2): (x: number) => number {
  const w = (2 * Math.PI * Math.min(hz, rate * 0.45)) / rate;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  const b0 = (kind === 'highpass' ? (1 + cos) / 2 : (1 - cos) / 2) / a0;
  const b1 = (kind === 'highpass' ? -(1 + cos) : 1 - cos) / a0;
  const b2 = b0;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  return (x: number) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
  };
}

/**
 * The speech band: a fourth-order Butterworth high-pass (two sections) and a second-order low-pass.
 * Fourth-order because a second-order one leaves a 129 Hz rumble at a quarter of its strength, and the
 * longest quiet found in the two stalls of 2026-11-27T19-46-20 was 7 and 6 s through it, against 27 and
 * 48 s through this.
 */
export function speechBand(rate: number, fromHz = SPEECH_FROM_HZ, toHz = SPEECH_TO_HZ, sections: 1 | 2 = 2): (x: number) => number {
  const first = sections === 2 ? biquad('highpass', rate, fromHz, 0.5412) : biquad('highpass', rate, fromHz);
  const second = sections === 2 ? biquad('highpass', rate, fromHz, 1.3066) : (x: number) => x;
  const top = toHz > 0 && toHz < rate / 2 ? biquad('lowpass', rate, toHz) : (x: number) => x;
  return (x) => top(second(first(x)));
}

/**
 * The room's level: the quietest share of a span of short windows. It can rise to a steady noise in
 * seconds. It cannot creep up under a long sentence until the sentence reads as silence (as the room
 * level of the whole band once did, and was capped for): the gaps between words hold it down. A sound
 * with no gaps in it at all, held for most of the span, does become the room. Nobody talks like that.
 */
export function roomFloor(windows: number, share = ROOM_SHARE, start = 0.002) {
  // It starts as a quiet room, so the first seconds of a session are not taken for silence whatever is said in them.
  const levels = new Float64Array(Math.max(1, windows)).fill(start);
  const sorted = new Float64Array(levels.length);
  let next = 0;
  let room = start;
  return {
    push(level: number) {
      levels[next] = level;
      next = (next + 1) % levels.length;
      sorted.set(levels);
      sorted.sort();
      room = sorted[Math.floor(sorted.length * share)]!;
      return room;
    },
    level: () => room,
  };
}

/**
 * How strongly the sound repeats at a voice's pitch: the highest normalised autocorrelation over the
 * lags of 80 to 400 Hz, 0 (no pitch) to 1. `history` holds the band-passed sound at `rate`, newest last;
 * the last `window` samples are compared with themselves shifted back.
 */
export function pitchStrength(history: Float32Array, rate: number, window: number, fromHz = PITCH_FROM_HZ, toHz = PITCH_TO_HZ): { strength: number; hz: number } {
  const shortest = Math.max(1, Math.floor(rate / toHz));
  const longest = Math.min(history.length - window, Math.ceil(rate / fromHz));
  const end = history.length;
  let energy = 0;
  for (let n = end - window; n < end; n++) energy += history[n]! * history[n]!;
  if (energy <= 1e-10 || longest < shortest) return { strength: 0, hz: 0 };
  let best = 0;
  let bestLag = 0;
  // The shifted copy's energy, kept running as the lag grows.
  let shifted = 0;
  for (let n = end - window - shortest; n < end - shortest; n++) shifted += history[n]! * history[n]!;
  for (let lag = shortest; lag <= longest; lag++) {
    if (lag > shortest) {
      const enter = history[end - window - lag]!;
      const leave = history[end - lag]!;
      shifted += enter * enter - leave * leave;
    }
    let sum = 0;
    for (let n = end - window; n < end; n++) sum += history[n]! * history[n - lag]!;
    const r = shifted > 1e-10 ? sum / Math.sqrt(energy * shifted) : 0;
    if (r > best) {
      best = r;
      bestLag = lag;
    }
  }
  return { strength: Math.max(0, Math.min(1, best)), hz: bestLag ? rate / bestLag : 0 };
}

/** What one frame of microphone was, and why it was or was not taken for a voice. */
export interface SpeechEvidence {
  /** Level of the frame over the whole band, the lowest hum cut (RMS, full scale 1). */
  level: number;
  /** Level in the speech band. */
  band: number;
  /** The speech band's share of the whole band's energy (0 to 1). */
  share: number;
  /** How strongly it repeats at a voice's pitch (0 to 1), and at what pitch; 0 when it was too quiet to be worth asking. */
  voicing: number;
  pitchHz: number;
  /** The room's level in the speech band now. */
  room: number;
  /** The loudest echo of what the studio is playing that the microphone could be carrying, in the speech band. */
  echo: number;
  /** The level in the speech band a voice needs now: the quietest voice, the room, the echo. */
  needs: number;
  /** Loud enough, and with a voice's pitch in it or just after one. */
  speech: boolean;
  /** Why: 'voice', or what it fell short on. */
  reasons: SpeechReason[];
  /** How long the frame was. */
  ms: number;
}

export type SpeechReason = 'voice' | 'quiet' | 'room' | 'echo' | 'no pitch';

export interface SpeechSettings {
  fromHz: number;
  toHz: number;
  /** Second-order sections of the high-pass: 2 is fourth-order. */
  sections: 1 | 2;
  roomMs: number;
  roomShare: number;
  aboveRoom: number;
  /** The quietest voice, in the speech band. */
  quietest: number;
  /** How strongly a voiced frame repeats; 0 takes every loud frame for a voice (loudness alone). */
  voiced: number;
  unvoicedWithinMs: number;
  echoGain: number;
  echoMargin: number;
}

export interface SpeechDetector {
  /**
   * One frame of microphone (any length; FRAME_MS is what the room is measured in), and how loud what
   * the studio is playing is now (RMS of its output, full scale 1; 0 for nothing).
   */
  frame(samples: Float32Array | Int16Array, playing?: number): SpeechEvidence;
  /** The room's level now, in the speech band. */
  room(): number;
  /** Move the quietest voice, as the talk-over slider does. */
  setQuietest(level: number): void;
}

/** The pitch is looked for at about 8 kHz: a voice's period needs no more, and it costs a ninth of 24 kHz. */
const PITCH_RATE = 8000;
/** How much sound each pitch reading compares with itself (ms): a few periods of the lowest voice. */
const PITCH_WINDOW_MS = 32;

export function speechDetector(rate: number, settings: Partial<SpeechSettings> = {}): SpeechDetector {
  const {
    fromHz = SPEECH_FROM_HZ,
    toHz = SPEECH_TO_HZ,
    sections = 2,
    roomMs = ROOM_SPAN_MS,
    roomShare = ROOM_SHARE,
    aboveRoom = ABOVE_ROOM,
    voiced = VOICED,
    unvoicedWithinMs = UNVOICED_WITHIN_MS,
    echoGain = ECHO_GAIN,
    echoMargin = ECHO_MARGIN,
  } = settings;
  let quietest = settings.quietest ?? QUIETEST_VOICE;
  const band = speechBand(rate, fromHz, toHz, sections);
  // The whole band, less what is below a voice altogether (a desk's thump, the mains): what the share is of.
  const whole = biquad('highpass', rate, 60);
  const room = roomFloor(Math.round(roomMs / FRAME_MS), roomShare);
  // The band-passed sound, kept at about 8 kHz for the pitch.
  const step = Math.max(1, Math.round(rate / PITCH_RATE));
  const pitchRate = rate / step;
  const window = Math.round((pitchRate * PITCH_WINDOW_MS) / 1000);
  const history = new Float32Array(window + Math.ceil(pitchRate / PITCH_FROM_HZ) + 1);
  let skip = 0;
  let sinceVoiced = Infinity; // ms since the last voiced frame
  // What was played lately: echo arrives a little after the sound left, and rings on a little.
  const played: { at: number; level: number }[] = [];
  let clockMs = 0;
  return {
    frame(samples, playing = 0) {
      const scale = samples instanceof Int16Array ? 1 / 32768 : 1;
      const count = samples.length;
      const ms = (count / rate) * 1000;
      let wholeSum = 0;
      let bandSum = 0;
      const fresh: number[] = [];
      for (let i = 0; i < count; i++) {
        const x = samples[i]! * scale;
        const w = whole(x);
        const b = band(x);
        wholeSum += w * w;
        bandSum += b * b;
        if (++skip >= step) {
          skip = 0;
          fresh.push(b);
        }
      }
      // Slide the new sound into the pitch history.
      if (fresh.length >= history.length) history.set(fresh.slice(fresh.length - history.length));
      else if (fresh.length) {
        history.copyWithin(0, fresh.length);
        history.set(fresh, history.length - fresh.length);
      }
      const level = count ? Math.sqrt(wholeSum / count) : 0;
      const bandLevel = count ? Math.sqrt(bandSum / count) : 0;
      const share = wholeSum > 1e-12 ? Math.min(1, bandSum / wholeSum) : 0;
      const roomNow = room.level();
      clockMs += ms;
      played.push({ at: clockMs, level: playing });
      while (played.length && played[0]!.at < clockMs - ECHO_TAIL_MS) played.shift();
      const loudestPlayed = played.reduce((most, one) => Math.max(most, one.level), 0);
      const echo = loudestPlayed * echoGain;
      const needs = Math.max(quietest, roomNow * aboveRoom, echo * echoMargin);
      const loud = bandLevel >= needs;
      // The pitch only matters for a frame loud enough to be a voice; the rest are not worth the arithmetic.
      const pitch = loud && voiced > 0 ? pitchStrength(history, pitchRate, window) : { strength: 0, hz: 0 };
      const isVoiced = voiced <= 0 || pitch.strength >= voiced;
      if (loud && isVoiced) sinceVoiced = 0;
      else sinceVoiced += ms;
      // A consonant inside a word: loud, no pitch, but just after a voiced frame.
      const speech = loud && (isVoiced || sinceVoiced <= unvoicedWithinMs);
      const reasons: SpeechReason[] = [];
      if (bandLevel < quietest) reasons.push('quiet');
      if (bandLevel < roomNow * aboveRoom) reasons.push('room');
      if (bandLevel < echo * echoMargin) reasons.push('echo');
      if (loud && !speech) reasons.push('no pitch');
      if (speech) reasons.push('voice');
      // The room learns from every frame, the creator's voice included: the gaps between words keep it honest.
      if (count) room.push(bandLevel);
      return { level, band: bandLevel, share, voicing: pitch.strength, pitchHz: pitch.hz, room: roomNow, echo, needs, speech, reasons, ms };
    },
    room: () => room.level(),
    setQuietest(level) {
      quietest = level;
    },
  };
}
