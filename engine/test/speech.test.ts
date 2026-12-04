import assert from 'node:assert/strict';
import { test } from 'node:test';
import { speechDetector, type SpeechEvidence } from '@yapped/shared';
import { micVoice } from '../src/live/mic-voice.js';
import { talkOverEntry } from '../src/live/talk-over-log.js';
import { talkOverReport, talkOverWatch, type ReplyNow, type TalkOverAction } from '../../studio/src/talk-over.js';
import { HOLD_WITHIN_S } from '../../studio/src/hold.js';
import { RATE, echoOf, frames, mix, music, rms, room, speech, toInt16, tvNoise, join } from './fixtures/sounds.js';

// The talk-over rule and the evidence under it (shared/src/speech.ts, studio/src/talk-over.ts), on
// sounds made in code: a voice, a quiet one, a short bid, music with chords and drums, a TV, the
// cohost's own voice coming back in through the speakers, and a voice over music. The fault it was
// built for: music in the room taken for the creator talking, and a reply held and cut with nobody
// saying a word (2026-11-27T19-46-20, 26 to 28 s); scripts/talk-over-replay.ts replays that game's
// microphone.

/** The loudness bar the studio cut the cohost off on before, at the slider's default (88): whole-band RMS. */
const OLD_BAR = 0.0248;

/** Each 20 ms frame's evidence, given what the studio was playing at the time (a sound, or nothing). */
function evidence(sound: Float32Array, playing?: Float32Array, detector = speechDetector(RATE)): SpeechEvidence[] {
  const out: SpeechEvidence[] = [];
  for (const { frame, from } of frames(sound)) out.push(detector.frame(frame, playing ? rms(playing, from, Math.min(playing.length, from + frame.length)) : 0));
  return out;
}
/** The share of the frames whose middle falls where `inside` says, that were taken for a voice. */
function heardShare(all: SpeechEvidence[], inside: (sample: number) => boolean): number {
  const picked = all.filter((_, index) => inside(index * (RATE / 50) + RATE / 100));
  return picked.length ? picked.filter((e) => e.speech).length / picked.length : 0;
}
const shareOf = (all: SpeechEvidence[]) => all.filter((e) => e.speech).length / all.length;

/** Run the talk-over watch over a sound with a reply sounding from `replyFrom` seconds on; what it decided, and when. */
function watch(sound: Float32Array, opts: { ease?: number; replyFrom?: number; playing?: Float32Array; playedFrom?: number } = {}) {
  const { ease = 88, replyFrom = 0, playing, playedFrom = 2 } = opts;
  const ears = talkOverWatch(RATE, ease);
  const decisions: { t: number; action: TalkOverAction }[] = [];
  let gone = false;
  for (const { frame, from, index } of frames(sound)) {
    const t = index * 0.02;
    const reply: ReplyNow = { audible: t >= replyFrom, playedS: t - replyFrom + playedFrom, heldBefore: false, immune: false, held: null };
    const step = ears.hear(frame, playing ? rms(playing, from, Math.min(playing.length, from + frame.length)) : 0, gone ? { ...reply, audible: false } : reply);
    if (step.action === 'none') continue;
    decisions.push({ t, action: step.action });
    // Held or cut, it is no longer sounding (this watch does not start it again).
    gone = true;
  }
  return decisions;
}

test('a voice with a moving pitch and moving formants is heard, the gaps after it are not, and the browser and the engine read it alike', () => {
  const talk = speech(6, 0.08);
  const sound = join(mix({ sound: room(6) }, { sound: talk.sound }), room(3, 0.0007, 8));
  const all = evidence(sound);
  assert.ok(heardShare(all, (i) => talk.voiced[i] === 1) >= 0.8, `heard ${heardShare(all, (i) => talk.voiced[i] === 1)} of its syllables`);
  assert.equal(all.slice(-120).filter((e) => e.speech).length, 0, 'the quiet after it taken for talk');
  const voiced = all.filter((e) => e.speech);
  assert.ok(voiced.every((e) => e.reasons.includes('voice')));
  // The pitch it found is the voice's (105 to 150 Hz), or its octave.
  const pitches = voiced.filter((e) => e.voicing >= 0.5).map((e) => e.pitchHz);
  assert.ok(pitches.filter((hz) => (hz > 85 && hz < 170) || (hz > 190 && hz < 330)).length >= pitches.length * 0.9, `pitches ${pitches.slice(0, 10).join(' ')}`);
  // 16-bit samples, as the engine has them, give the same verdicts as the browser's floats.
  const asInt = evidence(Float32Array.from(toInt16(sound), (x) => x / 32767));
  const fromInt16: SpeechEvidence[] = [];
  const detector = speechDetector(RATE);
  const pcm = toInt16(sound);
  for (let from = 0; from + RATE / 50 <= pcm.length; from += RATE / 50) fromInt16.push(detector.frame(pcm.subarray(from, from + RATE / 50)));
  assert.equal(fromInt16.filter((e, i) => e.speech !== asInt[i]!.speech).length, 0);
});

test('quiet speech is still speech: a soft voice the old loudness bar never reached is heard, and cuts the cohost off', () => {
  const talk = speech(4, 0.012, { seed: 4 });
  const sound = mix({ sound: room(4) }, { sound: talk.sound });
  const all = evidence(sound);
  assert.ok(rms(talk.sound) < OLD_BAR, 'the fixture is not quiet');
  assert.ok(heardShare(all, (i) => talk.voiced[i] === 1) >= 0.65, `heard ${heardShare(all, (i) => talk.voiced[i] === 1)} of a quiet voice`);
  // Talked over by it for a second and more, a reply well under way gives way.
  const decisions = watch(join(room(2), sound), { replyFrom: 0 });
  assert.ok(decisions.some((d) => d.action === 'cut' && d.t > 2), JSON.stringify(decisions));
});

test('a 300 ms bid is heard as a voice by both rules, and is no cut-off by itself', () => {
  const bid = speech(0.3, 0.08, { seed: 2, syllableMs: [120, 150], gapMs: [20, 30] });
  const sound = join(room(3), mix({ sound: room(0.3, 0.0007, 4) }, { sound: bid.sound }), room(2, 0.0007, 6));
  const all = evidence(sound);
  const inBid = (i: number) => i >= 3 * RATE && i < 3.3 * RATE;
  assert.ok(heardShare(all, inBid) >= 0.6, `heard ${heardShare(all, inBid)} of the bid`);
  // The engine's ears (mic-voice) find a voice in it for at least a tenth of a second: it is talk, not the room.
  const engine = micVoice();
  const pcm = Buffer.from(toInt16(sound).buffer);
  const tenths: boolean[] = [];
  for (let at = 0; at + RATE / 5 <= pcm.length; at += RATE / 5) tenths.push(engine.hear(pcm.subarray(at, at + RATE / 5))!.loud);
  assert.ok(tenths.slice(30, 34).filter(Boolean).length >= 2, `voiced tenths around the bid: ${tenths.slice(29, 35).map(Number).join('')}`);
  // One short word over a reply is not talking over it (it never was: the slider's hold time).
  assert.deepEqual(watch(sound, { replyFrom: 0 }), []);
});

test('music with chords and drums at room level is the room: never the creator talking, however long the reply goes on (2026-11-27T19-46-20)', () => {
  const song = music(30, 0.06);
  const all = evidence(song);
  // Loud enough that the loudness rule took it for talk nearly all the time.
  const overOldBar = [...frames(song)].filter(({ frame }) => rms(frame) >= OLD_BAR).length / all.length;
  assert.ok(overOldBar > 0.8, `only ${overOldBar} of the music was over the old bar`);
  // Once it has played a few seconds (it was on before the game), almost none of it is a voice.
  assert.ok(shareOf(all.slice(300)) < 0.3, `${shareOf(all.slice(300))} of the music taken for talk`);
  for (const ease of [0, 88, 100]) {
    assert.deepEqual(watch(song, { ease, replyFrom: 6 }), [], `music cut the cohost off at ease ${ease}`);
    assert.deepEqual(watch(music(30, 0.15, 12), { ease, replyFrom: 6 }), [], `loud music cut the cohost off at ease ${ease}`);
  }
  // And the engine does not wait out the music for a quiet that never comes.
  const engine = micVoice();
  const pcm = Buffer.from(toInt16(song).buffer);
  let loud = 0;
  let tenths = 0;
  for (let at = 0; at + RATE / 5 <= pcm.length; at += RATE / 5) {
    const heard = engine.hear(pcm.subarray(at, at + RATE / 5))!;
    // (From ten seconds in: it was playing before the game began.)
    if (at < 10 * RATE * 2) continue;
    tenths++;
    if (heard.loud) loud++;
  }
  assert.ok(loud / tenths < 0.05, `${loud} of ${tenths} tenths of music taken for talk`);
});

test('a TV across the room, rising and falling, is not a voice', () => {
  const tv = tvNoise(30, 0.05);
  assert.ok([...frames(tv)].filter(({ frame }) => rms(frame) >= OLD_BAR).length > 0.5 * (tv.length / (RATE / 50)), 'the TV is quieter than the old bar');
  const all = evidence(tv);
  assert.ok(shareOf(all) < 0.02, `${shareOf(all)} of the TV taken for talk`);
  for (const ease of [0, 88, 100]) assert.deepEqual(watch(tv, { ease, replyFrom: 0 }), []);
});

test("the cohost's own voice coming back in at -15 dB is not the creator talking over it; the creator talking over it is", () => {
  const cohost = speech(10, 0.2, { pitch: [190, 240], seed: 21 });
  const backIn = mix({ sound: room(10.2) }, { sound: echoOf(cohost.sound, -15) });
  // Told what it is playing, none of its echo is a voice, and the reply is never cut off by it.
  assert.ok(shareOf(evidence(backIn, cohost.sound)) < 0.02);
  assert.deepEqual(watch(backIn, { playing: cohost.sound, replyFrom: 0 }), []);
  // Not told (the loudness rule never was), most of it would be: the allowance is what keeps it.
  assert.ok(shareOf(evidence(backIn)) > 0.3);
  // The creator talking over it at an ordinary level, from 4 s on: heard, and the reply gives way.
  const creator = speech(3, 0.1, { seed: 30 });
  const both = mix({ sound: backIn }, { sound: creator.sound, at: 4 });
  const all = evidence(both, cohost.sound);
  assert.ok(heardShare(all, (i) => i >= 4 * RATE && creator.voiced[i - 4 * RATE] === 1) >= 0.6, `heard ${heardShare(all, (i) => i >= 4 * RATE && creator.voiced[i - 4 * RATE] === 1)} of the creator over the cohost`);
  const decisions = watch(both, { playing: cohost.sound, replyFrom: 0 });
  assert.equal(decisions.length, 1, JSON.stringify(decisions));
  assert.ok(decisions[0]!.t >= 4 && decisions[0]!.t < 5.5 && decisions[0]!.action === 'cut', JSON.stringify(decisions));
});

test('a voice over music is heard, and cuts the cohost off within a moment of the slider hold', () => {
  const song = music(14, 0.06, 3);
  const creator = speech(4, 0.08, { seed: 8 });
  const sound = mix({ sound: song }, { sound: creator.sound, at: 8 });
  const all = evidence(sound);
  assert.ok(heardShare(all, (i) => i >= 8 * RATE && creator.voiced[i - 8 * RATE] === 1) >= 0.7);
  const decisions = watch(sound, { replyFrom: 6 });
  assert.equal(decisions.length, 1, JSON.stringify(decisions));
  // At the default the hold is 384 ms of talk; the gaps between syllables do not count towards it.
  assert.ok(decisions[0]!.t >= 8.3 && decisions[0]!.t < 9.2, JSON.stringify(decisions));
});

test('a reply talked over as it starts is still held and started again, or dropped if they go on (hold.ts)', () => {
  const talk = speech(0.8, 0.1, { seed: 12 }).sound;
  const ears = talkOverWatch(RATE, 88);
  const run = (sound: Float32Array, reply: Omit<ReplyNow, 'playedS'> & { playedS?: number }) => {
    for (const { frame } of frames(sound)) {
      const step = ears.hear(frame, 0, { playedS: 0.4, ...reply });
      // The session acts on the first decision (holds, starts again, drops), and the reply's state moves on.
      if (step.action !== 'none') return [step.action];
    }
    return [] as TalkOverAction[];
  };
  assert.ok(0.4 < HOLD_WITHIN_S);
  // Talked over 0.4 s in: held.
  assert.deepEqual(run(join(room(1), talk), { audible: true, heldBefore: false, immune: false, held: null }), ['hold']);
  // Held, and they stop: it starts again.
  assert.deepEqual(run(room(1), { audible: false, heldBefore: true, immune: false, held: { talkMs: 0, quietMs: 0 } }), ['resume']);
  // Held, and they go on: it is dropped.
  const held = { talkMs: 0, quietMs: 0 };
  assert.deepEqual(run(speech(2, 0.1, { seed: 13, gapMs: [20, 40] }).sound, { audible: false, heldBefore: true, immune: false, held }), ['drop']);
  // Cutting in on purpose, the cohost is not shut up.
  assert.deepEqual(run(join(room(1), talk), { audible: true, heldBefore: false, immune: true, held: null }), []);
});

test('each decision is reported with its evidence, and the engine logs only a well-formed one', () => {
  const evidenceOf = (over: Partial<SpeechEvidence> = {}): SpeechEvidence => ({ level: 0.05123456, band: 0.0312345, share: 0.6, voicing: 0.8123, pitchHz: 120, room: 0.002, echo: 0.01, needs: 0.02, speech: true, reasons: ['voice'], ms: 20, ...over });
  assert.equal(talkOverReport({ action: 'none', evidence: evidenceOf(), spokeMs: 0 }, 3, 1), null);
  const cut = talkOverReport({ action: 'cut', evidence: evidenceOf(), spokeMs: 400 }, 3, 1_700_000_000_000.4)!;
  assert.deepEqual(cut, { type: 'talk-over', reply: 3, decision: 'cut', atEpochMs: 1_700_000_000_000, band: 0.0312, room: 0.002, level: 0.0512, voicing: 0.81, echo: 0.01, spokeMs: 400 });
  const dropped = talkOverReport({ action: 'drop', evidence: evidenceOf(), spokeMs: 920 }, 4, 5)!;
  assert.equal(dropped.decision, 'cut');
  assert.equal(dropped.dropped, true);
  // What the engine writes down: the same, and nothing else it was sent.
  assert.deepEqual(talkOverEntry({ ...cut, extra: 'x'.repeat(10_000) } as typeof cut), { ...cut });
  assert.equal(talkOverEntry({ ...cut, decision: 'shout' as 'cut' }), null);
  assert.equal(talkOverEntry({ ...cut, band: Number.NaN }), null);
  assert.equal(talkOverEntry({ ...cut, reply: 1.5 }), null);
  // A voicing that cannot be one is left out; the rest of the decision is still kept.
  const { voicing: _voicing, ...withoutVoicing } = cut;
  assert.deepEqual(talkOverEntry({ ...cut, voicing: 7 }), withoutVoicing);
});

test('the slider still runs from hardest to easiest: a soft voice cuts in at 100 that does not at 0', () => {
  const soft = speech(3, 0.02, { seed: 40 });
  const sound = join(room(2), mix({ sound: room(3, 0.0007, 41) }, { sound: soft.sound }));
  assert.equal(watch(sound, { ease: 0 }).length, 0);
  assert.ok(watch(sound, { ease: 100 }).length >= 1);
  // And a voice at an ordinary level cuts in at either end, later at 0 than at 100.
  const ordinary = join(room(2), mix({ sound: room(3, 0.0007, 42) }, { sound: speech(3, 0.12, { seed: 43 }).sound }));
  const hardest = watch(ordinary, { ease: 0 })[0]!;
  const easiest = watch(ordinary, { ease: 100 })[0]!;
  assert.ok(hardest && easiest && easiest.t < hardest.t, `${easiest?.t} vs ${hardest?.t}`);
});
