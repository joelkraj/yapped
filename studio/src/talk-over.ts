import { speechDetector, type LiveCommand, type SpeechEvidence } from '@yapped/shared';
import { holdStep, holdsReply, type Held } from './hold.js';

/**
 * Whether the creator is talking over the reply now playing, and what to do about it: nothing, hold
 * the reply to start again when they stop (hold.ts), or cut it off.
 *
 * It used to be the mic's loudness alone, against a quiet-room level that only learnt from what was
 * already quieter than the bar. Music in the room was louder than the bar for three quarters of a
 * game, so the room never learnt it and the music was the creator talking: in 2026-11-27T19-46-20 a
 * reply ("Nice. I'll take it.") was held 1.3 s in and cut 1.1 s into its second start, with nobody
 * saying a word. Now each 20 ms of the mic is read for a voice by the same evidence the engine uses
 * (@yapped/shared's speechDetector): the speech band against a room that does learn steady sound, a
 * voice's pitch, and an allowance for the studio's own sound coming back in through the speakers.
 *
 * No DOM here, so it is tested from engine/test like hold.ts.
 */

/** A breath between words is not the end of what the creator is saying. A pause longer than this is. */
export const BREATH_MS = 240;

/**
 * Turn the slider into the two things that decide a cut-off: the quietest voice that counts, and how
 * long the creator has to keep talking over the cohost before it gives way. At 0 that is a second of a
 * clear voice; at 100, about a third of a second of speech.
 *
 * It is never a single sound. A person who is talking does not stop dead because the other one said
 * "mm", scoffed, laughed or coughed, and a cohost that does feels like a machine: it used to take a
 * tenth of a second of almost any noise, and in one two-minute game that cut it off five times, twice
 * before it had said a word.
 *
 * The level was the whole band's, 0.06 at 0 to 0.02 at 100. It is the speech band's now, and lower,
 * since a sound has to have a voice's pitch to count as well as be loud: a quiet "seven" over the
 * cohost is a real answer.
 */
export function talkOverSettings(ease: number) {
  const t = Math.max(0, Math.min(100, ease)) / 100;
  return {
    /** The speech band's level (0 to 1) below which nothing counts as the creator speaking. */
    quietest: 0.03 - t * 0.024,
    /** How long the creator must keep talking over a reply that is already audible, in ms. */
    holdMs: Math.round(1000 - t * 700),
  };
}

/** Where the reply stands, as the session sees it at this frame. */
export interface ReplyNow {
  /** It can be heard: playing, not cut off, and sounding long enough that talk is talk over it. */
  audible: boolean;
  /** How far into its sound it is, in seconds. */
  playedS: number;
  /** It has been held once already. */
  heldBefore: boolean;
  /** The cohost is cutting in on purpose: talking does not shut it up for a moment. */
  immune: boolean;
  /** It is held, waiting for the creator to finish. */
  held: Held | null;
}

export type TalkOverAction = 'none' | 'hold' | 'cut' | 'resume' | 'drop';

export interface TalkOverStep {
  action: TalkOverAction;
  evidence: SpeechEvidence;
  /** How long they had been talking over it when it was decided (ms). */
  spokeMs: number;
}

export interface TalkOverWatch {
  /** One frame of the microphone (20 ms is what it is measured in), how loud the studio's own output is now (RMS), and where the reply stands. */
  hear(frame: Float32Array | Int16Array, playing: number, reply: ReplyNow): TalkOverStep;
  setEase(ease: number): void;
}

export function talkOverWatch(rate: number, ease: number): TalkOverWatch {
  let settings = talkOverSettings(ease);
  const ears = speechDetector(rate, { quietest: settings.quietest });
  let overMs = 0; // how long the creator has been talking over the reply now playing
  let gapMs = 0; // how long since their voice last carried
  return {
    setEase(value) {
      settings = talkOverSettings(value);
      ears.setQuietest(settings.quietest);
    },
    hear(frame, playing, reply) {
      const evidence = ears.frame(frame, playing);
      const ms = evidence.ms;
      if (reply.held) {
        // The reply is waiting for them to finish: it starts again in their first real pause, or is
        // dropped if they go on.
        const next = holdStep(reply.held, evidence.speech, ms);
        return { action: next === 'wait' ? 'none' : next, evidence, spokeMs: reply.held.talkMs };
      }
      if (!evidence.speech) {
        gapMs += ms;
        if (gapMs > BREATH_MS) overMs = 0;
        return { action: 'none', evidence, spokeMs: 0 };
      }
      gapMs = 0;
      // Only speech over a reply that can already be heard counts. The end of the creator's own
      // sentence, still sounding as the reply begins, is not them cutting in: that used to kill
      // replies before a word of them was out.
      if (!reply.audible) {
        overMs = 0;
        return { action: 'none', evidence, spokeMs: 0 };
      }
      overMs += ms;
      if (overMs < settings.holdMs || reply.immune) return { action: 'none', evidence, spokeMs: overMs };
      const spokeMs = overMs;
      overMs = 0;
      // Barely begun: it is held, to start again when they stop, instead of being thrown away.
      return { action: holdsReply(reply.playedS, reply.heldBefore) ? 'hold' : 'cut', evidence, spokeMs };
    },
  };
}

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;

/**
 * What the engine is told of a decision, for the live log: until now the studio's talk-over decisions
 * were made and never written down, so a cut with nobody talking could only be guessed at afterwards.
 */
export function talkOverReport(step: TalkOverStep, reply: number, atEpochMs: number): Extract<LiveCommand, { type: 'talk-over' }> | null {
  if (step.action === 'none') return null;
  const { evidence } = step;
  return {
    type: 'talk-over',
    reply,
    decision: step.action === 'drop' ? 'cut' : step.action,
    atEpochMs: Math.round(atEpochMs),
    band: round(evidence.band),
    room: round(evidence.room),
    level: round(evidence.level),
    voicing: round(evidence.voicing, 2),
    echo: round(evidence.echo),
    spokeMs: Math.round(step.spokeMs),
    ...(step.action === 'drop' ? { dropped: true } : {}),
  };
}
