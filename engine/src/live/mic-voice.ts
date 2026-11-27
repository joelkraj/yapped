import { LIVE_SAMPLE_RATE } from '@yapped/shared';

/**
 * Whether the creator's microphone carries their voice: speech, not the room.
 *
 * It used to be loudness alone, against a room level capped at 0.012. From the second game of
 * 2026-11-27 his microphone carried a low rumble (a fan, an appliance or air on the mic: median RMS
 * 0.048 against 0.001 in the first game, its energy below 300 Hz with peaks around 59 and 129 Hz),
 * which read as him talking for minutes on end. Nobody was ever quiet, the producer waited out its
 * longest clock after each sale (69 and 77 s), and Whisper wrote the rumble down as "you" and "Thank
 * you." (2026-11-27T19-46-20). So the level is taken on the speech band, with the rumble cut away, and
 * the room's level follows what the room actually is.
 *
 * Measured on that game's microphone (scripts/mic-voice-check.ts, which runs this and the rule before
 * it over the three recordings of the evening): through a fourth-order high-pass at 250 Hz the rumble
 * is 0.002 to 0.015 a tenth of a second, and his speech 0.03 to 0.4.
 */

/** Where the speech band starts. His voice's own fundamental (about 120 Hz) goes with the rumble; its harmonics carry the words. */
export const SPEECH_FROM_HZ = 250;
/** The short windows the room is measured in: the gaps between words are this short, and they are what keep the room's level honest under talk. */
export const ROOM_WINDOW_MS = 20;
/** How far back the room's level is taken. */
export const ROOM_SPAN_MS = 6000;
/** The room is the level this share of those short windows are quieter than. */
export const ROOM_SHARE = 0.1;
/** A voice is this many times the room. */
export const ABOVE_ROOM = 4;
/** And never quieter than this, whatever the room: below it is a breath or a chair. */
export const QUIETEST_VOICE = 0.006;
/** The most that the bar learnt from their voice asks for (see MicVoice.voiceAt). */
export const VOICE_AT_MOST = 0.02;

export interface MicHeard {
  /** How loud the block was in the speech band (RMS, full scale 1). */
  level: number;
  /** Whether that is a voice: clearly above the room, and loud enough to be theirs. */
  loud: boolean;
  /** How long the block was. */
  ms: number;
}

export interface MicVoice {
  /** One block of microphone audio, 16-bit mono at the sample rate given; null for an empty block. */
  hear(pcm: Buffer): MicHeard | null;
  /** The room's level now, in the speech band. */
  floor(): number;
  /** How loud their own voice runs: learnt as they talk, and slow to forget. */
  voiceLevel(): number;
  /**
   * The quietest sound that counts as their voice: a tenth of how loud they usually are, never above
   * 0.02 and never below 0.006. So a quiet microphone is not taken for silence, and a phone's room
   * noise is not taken for someone talking: on the phone the producer never found three seconds of
   * "silence" in which to read the next item, and waited out its longest clock. (0.03 and 0.008 on the
   * whole band before 2026-11-27; the speech band of his voice runs about three quarters of that.) In
   * the rumble it does as much as the room's level does: with the room's level alone, the median quiet
   * found in the two stalls of 19-46-20 was 0.6 and 0.4 s, and with both 3.1 and 1.9 s.
   */
  voiceAt(): number;
}

/** One second-order high-pass section (a biquad, RBJ's cookbook), its state kept from block to block. */
function highPass(rate: number, hz: number, q: number) {
  const w = (2 * Math.PI * hz) / rate;
  const alpha = Math.sin(w) / (2 * q);
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  const b0 = (1 + cos) / 2 / a0;
  const b1 = -(1 + cos) / a0;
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

/** What scripts/mic-voice-check.ts may try in place of the constants above (--try). */
export interface MicVoiceSettings {
  fromHz: number;
  /** Second-order sections: 2 is fourth-order. */
  sections: 1 | 2;
  roomMs: number;
  roomShare: number;
  aboveRoom: number;
  quietest: number;
  voiceAtMost: number;
}

export function micVoice(rate = LIVE_SAMPLE_RATE, settings: Partial<MicVoiceSettings> = {}): MicVoice {
  const { fromHz = SPEECH_FROM_HZ, sections = 2, roomMs = ROOM_SPAN_MS, roomShare = ROOM_SHARE, aboveRoom = ABOVE_ROOM, quietest = QUIETEST_VOICE, voiceAtMost = VOICE_AT_MOST } = settings;
  // Fourth-order Butterworth: two sections. A second-order one leaves the rumble's 129 Hz at a quarter
  // of its strength, and the longest quiet it found in the two stalls of 19-46-20 was 7 and 6 s, against
  // 27 and 48 s through this. (Lower, at 200 Hz, 11 and 19 s.)
  const first = sections === 2 ? highPass(rate, fromHz, 0.5412) : highPass(rate, fromHz, Math.SQRT1_2);
  const second = sections === 2 ? highPass(rate, fromHz, 1.3066) : (x: number) => x;
  const window = Math.max(1, Math.round((rate * ROOM_WINDOW_MS) / 1000));
  // The room's short windows, oldest first. It starts as a quiet room, so the first seconds of a session
  // are not taken for silence whatever is said in them.
  const windows = new Float64Array(Math.round(roomMs / ROOM_WINDOW_MS)).fill(0.002);
  let next = 0;
  let inWindow = 0;
  let windowSum = 0;
  let room = 0.002;
  let voice = 0.04;
  const voiceAt = () => Math.min(voiceAtMost, Math.max(quietest, voice * 0.1));
  return {
    hear(pcm) {
      const samples = pcm.length >> 1;
      if (!samples) return null;
      let sum = 0;
      for (let i = 0; i < samples; i++) {
        const s = second(first(pcm.readInt16LE(i * 2) / 32768));
        sum += s * s;
        windowSum += s * s;
        if (++inWindow === window) {
          windows[next] = Math.sqrt(windowSum / window);
          next = (next + 1) % windows.length;
          inWindow = 0;
          windowSum = 0;
        }
      }
      const level = Math.sqrt(sum / samples);
      voice = Math.max(level, voice * 0.9995);
      // The room is the quietest tenth of the last six seconds, taken in fiftieths of a second. It can rise
      // to a steady noise in seconds. It cannot creep up under a long sentence until the sentence itself
      // reads as silence, as the room level of the whole band once did (and was capped for): the gaps
      // between words hold it down. (A sound with no gaps in it at all, held for five and a half seconds,
      // does become the room. Nobody talks like that.)
      const sorted = Float64Array.from(windows).sort();
      room = sorted[Math.floor(sorted.length * roomShare)]!;
      return { level, loud: level >= Math.max(quietest, room * aboveRoom, voiceAt()), ms: (samples / rate) * 1000 };
    },
    floor: () => room,
    voiceLevel: () => voice,
    voiceAt,
  };
}
