import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { micVoice } from '../src/live/mic-voice.js';
import { readFrom, roomScrap } from '../src/live/socket.js';

// The microphone as the studio sends it: 16-bit mono at the live rate, a tenth of a second at a time.
const BLOCK = LIVE_SAMPLE_RATE / 10;
type Wave = (i: number) => number;
const tone = (hz: number, level: number): Wave => (i) => Math.sin((2 * Math.PI * hz * i) / LIVE_SAMPLE_RATE) * level;
const mix = (...waves: Wave[]): Wave => (i) => waves.reduce((sum, wave) => sum + wave(i), 0);
let seed = 7;
const noise = (level: number): Wave => () => {
  // Uniform noise of this RMS, the same every run.
  seed = (seed * 16807) % 2147483647;
  return (seed / 2147483647 - 0.5) * level * Math.sqrt(12);
};
/** A voice: a fundamental and a few harmonics, most of it in the speech band. */
const voice = (level: number) => mix(tone(130, level * 0.3), tone(390, level * 0.6), tone(650, level * 0.5), tone(1040, level * 0.3));
/** The rumble on his microphone from 2026-11-27: two hums low down, as loud as it ran (RMS about 0.07). */
const rumble = mix(tone(59, 0.08), tone(129, 0.05));

/** Run `seconds` of the wave through the test; whether each tenth was a voice. */
function hear(mic: ReturnType<typeof micVoice>, seconds: number, wave: Wave, from = { at: 0 }): boolean[] {
  const loud: boolean[] = [];
  for (let block = 0; block < seconds * 10; block++) {
    const pcm = Buffer.alloc(BLOCK * 2);
    for (let i = 0; i < BLOCK; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(wave(from.at++) * 32767))), i * 2);
    loud.push(mic.hear(pcm)!.loud);
  }
  return loud;
}

test('a low rumble on the microphone is not a voice, and their voice over it is (2026-11-27T19-46-20)', () => {
  const mic = micVoice();
  const clock = { at: 0 };
  assert.deepEqual(hear(mic, 10, rumble, clock).filter(Boolean), [], 'the rumble read as talk');
  assert.ok(hear(mic, 1, mix(rumble, voice(0.15)), clock).every(Boolean));
  // And the moment they stop, it is quiet again.
  assert.deepEqual(hear(mic, 3, rumble, clock).slice(1).filter(Boolean), []);
});

test('the room rises to a steady noise in the speech band within seconds, and a voice above it still counts', () => {
  const mic = micVoice();
  const clock = { at: 0 };
  const hiss = noise(0.02);
  const room = hear(mic, 10, hiss, clock);
  assert.deepEqual(room.slice(60).filter(Boolean), [], 'still taken for talk after six seconds of it');
  // White hiss of 0.02 carries about 0.01 between 250 and 3400 Hz (the speech band has had a top since
  // 2026-12-04; it was 0.02 when the band ran to the top of the spectrum).
  assert.ok(mic.floor() > 0.007 && mic.floor() < 0.015, `the room is ${mic.floor()}`);
  assert.ok(hear(mic, 1, mix(hiss, voice(0.15)), clock).every(Boolean));
});

test('talk does not become the room: the gaps between syllables keep it down, however long they go on', () => {
  const mic = micVoice();
  const clock = { at: 0 };
  hear(mic, 2, () => 0, clock);
  // Twenty seconds of syllables, 0.24 s on and 0.06 s off, in a silent room.
  const syllables: Wave = (i) => ((i % (LIVE_SAMPLE_RATE * 0.3)) < LIVE_SAMPLE_RATE * 0.24 ? voice(0.15)(i) : 0);
  const talk = hear(mic, 20, syllables, clock);
  assert.ok(talk.filter(Boolean).length >= talk.length * 0.95, `${talk.filter(Boolean).length} of ${talk.length} tenths voiced`);
  assert.ok(talk.slice(-20).every(Boolean), 'the end of it read as quiet');
  assert.ok(mic.floor() < 0.005, `the room crept up to ${mic.floor()}`);
});

test('a quiet microphone is not taken for silence, and a breath is not a voice', () => {
  const mic = micVoice();
  const clock = { at: 0 };
  hear(mic, 2, () => 0, clock);
  assert.ok(hear(mic, 1, voice(0.02), clock).every(Boolean), 'a soft voice in a silent room was taken for silence');
  hear(mic, 2, () => 0, clock);
  assert.deepEqual(hear(mic, 1, noise(0.004), clock).filter(Boolean), []);
});

test('a stock phrase the ears were unsure of is the room; a sure one, or real words however unsure, are theirs', () => {
  // The rumble's own, 2026-11-27T19-46-20.
  assert.equal(roomScrap('Thank you.', { logprob: -0.81 }), true);
  assert.equal(roomScrap('you', { logprob: -0.96 }), true);
  assert.equal(roomScrap('Thank you.', { logprob: -0.54 }), true);
  assert.equal(roomScrap('Okay.', { nothing: true }), true);
  // His.
  assert.equal(roomScrap('Okay.', { logprob: -0.25 }), false);
  assert.equal(roomScrap('Thank you.', { logprob: -0.3 }), false);
  assert.equal(roomScrap('3', { logprob: -0.7 }), false, 'a bid read unsurely is still a bid');
  assert.equal(roomScrap('Why is the game so slow?', { logprob: -0.9 }), false);
  // No word on how sure: as it always was.
  assert.equal(roomScrap('Thank you.'), false);
  assert.equal(roomScrap('Thank you.', {}), false);
  // With a voice on the microphone in its stretch an unsure one is his: small.en's "Okay" at -0.53
  // between the studio's you-start and you-stop (2026-11-27T21-11-16 t=63). No words is still no words.
  assert.equal(roomScrap('Okay', { logprob: -0.53 }, true), false);
  assert.equal(roomScrap('You.', { logprob: -0.6 }, true), false);
  assert.equal(roomScrap('Okay.', { nothing: true }, true), true);
});

test('the stretch the ears read for a line is reckoned from the reading: its quiet, how far behind it came, and how much sound it read', () => {
  // That "Okay": read 0.5 s after his last sound, 1 s of sound with the half second of quiet that ended it.
  assert.equal(readFrom(63_000, { audio: 1000, quiet: 500, behind: 0 }), 63_000 - 500 - 400 - 300);
  // A reading that says nothing of it: about two seconds back.
  assert.equal(readFrom(10_000), 10_000 - 500 - 400 - 900 - 300);
});
