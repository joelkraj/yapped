import assert from 'node:assert/strict';
import test from 'node:test';
import { finishChain, LOUDNESS_TARGET, nextLoudnessGain } from '../src/render/render.js';

// 41a022's episode mix (rebuilt from the copy, 2026-12-05): -14.7 LUFS before, a hard-clipped mic at 0 dBFS,
// and through the limiter +1 dB came out at -16.1, +4 at -15.5, +7 at -14.8 and +10 at -14.0. The old pass
// stepped the gain by the shortfall alone and stopped at +7.2 dB and -15.0 LUFS.
const clippedMic = (gain: number) => (gain <= 1 ? -16.1 : gain <= 4 ? -16.1 + ((gain - 1) * 0.6) / 3 : gain <= 7 ? -15.5 + ((gain - 4) * 0.7) / 3 : -14.8 + ((gain - 7) * 0.8) / 3);

test('a mix whose loud parts are already at the limiter still reaches -14 within half a unit', () => {
  let gain = 0.7;
  const tried: { gain: number; integrated: number }[] = [];
  let got = clippedMic(gain);
  for (let attempt = 0; attempt < 8 && Math.abs(got - LOUDNESS_TARGET) > 0.5; attempt++) {
    tried.push({ gain, integrated: got });
    gain = nextLoudnessGain(tried);
    got = clippedMic(gain);
  }
  assert.ok(Math.abs(got - LOUDNESS_TARGET) <= 0.5, `${got.toFixed(2)} LUFS at +${gain.toFixed(1)} dB`);
});

test('an ordinary mix still takes a plain step, and a loud one is turned down', () => {
  assert.equal(nextLoudnessGain([{ gain: 2, integrated: -15 }]), 3);
  assert.ok(nextLoudnessGain([{ gain: 0, integrated: -10 }]) < 0);
  // Two tries that made it louder by a unit for a dB step as before.
  assert.ok(Math.abs(nextLoudnessGain([{ gain: 2, integrated: -16 }, { gain: 4, integrated: -14.6 }]) - (4 + 0.6 / 0.7)) < 1e-9);
});

test('the limiter works at four times the rate, so peaks between samples are caught before the encode', () => {
  // 6b90ef's episode: at 48 kHz a -2 dBFS limit came out at +0.6 dBTP and the ceiling was lowered until the
  // loudness was gone; four times over, +7 dB came out at -14.2 LUFS and -1.4 dBTP.
  assert.match(finishChain(7), /^volume=7\.00dB,aresample=192000,alimiter=[^,]*,aresample=48000$/);
  assert.match(finishChain(7, 1), /limit=0\.704/);
});
