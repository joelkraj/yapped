import { ABOVE_ROOM, FRAME_MS, LIVE_SAMPLE_RATE, QUIETEST_VOICE, ROOM_SHARE, ROOM_SPAN_MS, SPEECH_FROM_HZ, SPEECH_TO_HZ, VOICED, speechDetector } from '@yapped/shared';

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

/**
 * Since 2026-12-04 the evidence is shared with the studio's talk-over rule (@yapped/shared's
 * speechDetector), so the two agree on what is a voice: the speech band (now also cut above 3400 Hz,
 * where a voice has little and hiss has plenty), the room's level, and a voice's pitch. A stretch is
 * theirs when it is loud enough by the rule above and some part of it repeats at a voice's pitch: music
 * in the room (its bass and drums), a TV's hiss or a chair are loud without being a voice.
 */

export { SPEECH_FROM_HZ, ROOM_SPAN_MS, ROOM_SHARE, ABOVE_ROOM, QUIETEST_VOICE } from '@yapped/shared';
/** The short windows the room is measured in: the gaps between words are this short, and they are what keep the room's level honest under talk. */
export const ROOM_WINDOW_MS = FRAME_MS;
/** The most that the bar learnt from their voice asks for (see MicVoice.voiceAt). */
export const VOICE_AT_MOST = 0.02;

export interface MicHeard {
  /** How loud the block was in the speech band (RMS, full scale 1). */
  level: number;
  /** Whether that is a voice: clearly above the room, loud enough to be theirs, and with a voice's pitch in it. */
  loud: boolean;
  /** The strongest a part of it repeated at a voice's pitch (0 to 1; 0 where nothing was loud enough to ask). */
  voicing: number;
  /** How long the block was. */
  ms: number;
}

export interface MicVoice {
  /** One block of microphone audio, 16-bit mono at the sample rate given; null for an empty block. */
  hear(pcm: Buffer | Int16Array): MicHeard | null;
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
  /** How strongly a voice repeats at its pitch; 0 is loudness alone, the rule before 2026-12-04. */
  voiced: number;
  /** Where the speech band ends; 0 for no end, as before 2026-12-04. */
  toHz: number;
}

/** The block as 16-bit samples, without copying where its bytes already line up. */
function samplesOf(pcm: Buffer | Int16Array): Int16Array {
  if (pcm instanceof Int16Array) return pcm;
  const count = pcm.length >> 1;
  if (pcm.byteOffset % 2 === 0) return new Int16Array(pcm.buffer, pcm.byteOffset, count);
  const out = new Int16Array(count);
  for (let i = 0; i < count; i++) out[i] = pcm.readInt16LE(i * 2);
  return out;
}

export function micVoice(rate = LIVE_SAMPLE_RATE, settings: Partial<MicVoiceSettings> = {}): MicVoice {
  const { fromHz = SPEECH_FROM_HZ, toHz = SPEECH_TO_HZ, sections = 2, roomMs = ROOM_SPAN_MS, roomShare = ROOM_SHARE, aboveRoom = ABOVE_ROOM, quietest = QUIETEST_VOICE, voiceAtMost = VOICE_AT_MOST, voiced = VOICED } = settings;
  const ears = speechDetector(rate, { fromHz, toHz, sections, roomMs, roomShare, aboveRoom, quietest, voiced });
  const frame = Math.max(1, Math.round((rate * FRAME_MS) / 1000));
  let room = ears.room();
  let voice = 0.04;
  const voiceAt = () => Math.min(voiceAtMost, Math.max(quietest, voice * 0.1));
  return {
    hear(pcm) {
      const samples = samplesOf(pcm);
      if (!samples.length) return null;
      // The bar their own voice sets is part of what a frame has to clear.
      ears.setQuietest(voiceAt());
      let sum = 0;
      let pitched = false;
      let voicing = 0;
      for (let at = 0; at < samples.length; at += frame) {
        const heard = ears.frame(samples.subarray(at, Math.min(samples.length, at + frame)));
        sum += heard.band * heard.band * heard.ms;
        if (heard.speech) pitched = true;
        voicing = Math.max(voicing, heard.voicing);
      }
      const ms = (samples.length / rate) * 1000;
      const level = Math.sqrt(sum / ms);
      // The room is the quietest tenth of the last six seconds, taken in fiftieths of a second (see
      // roomFloor in @yapped/shared). It can rise to a steady noise in seconds, and the gaps between words
      // keep it from creeping up under talk.
      room = ears.room();
      const loudEnough = level >= Math.max(quietest, room * aboveRoom, voiceAt());
      // Their voice is learnt from what is theirs: a rumble or music that is loud and has no voice in it
      // used to teach it too, and raise the bar for the quiet words after.
      if (pitched) voice = Math.max(level, voice * 0.9995);
      else voice = voice * 0.9995;
      return { level, loud: loudEnough && pitched, voicing, ms };
    },
    floor: () => room,
    voiceLevel: () => voice,
    voiceAt,
  };
}
