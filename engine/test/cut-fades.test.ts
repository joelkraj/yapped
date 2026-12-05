import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ffmpeg } from '../src/ffmpeg.js';
import { audioSegment, CUT_FADE } from '../src/render/render.js';

const track = { id: 'creator-mic', file: 'mic.wav', offsetSec: 0 } as never;

test('every piece of sound a cut keeps fades in and out, and a very short piece is not all fade', () => {
  const graph = audioSegment(1, track, { startSec: 2, endSec: 5 }, 'm0', false);
  assert.match(graph, /afade=t=in:st=0:d=0\.0100/);
  assert.match(graph, /afade=t=out:st=2\.9800:d=0\.0200/);
  const short = audioSegment(1, track, { startSec: 2, endSec: 2.04 }, 'm1', true);
  assert.match(short, /afade=t=in:st=0:d=0\.0100/);
  assert.match(short, /afade=t=out:st=0\.0300:d=0\.0100/);
  // The pad for a track that runs out comes after the fade, so the fade is on the sound.
  assert.ok(short.indexOf('afade=t=out') < short.indexOf('apad'));
  assert.ok(CUT_FADE.inSec <= 0.02 && CUT_FADE.outSec <= 0.03, 'fades stay short');
});

test('a cut through a word leaves no click at the join, and a cut into digital silence no step (measured)', { timeout: 60_000 }, async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cut-fades-'));
  // A loud tone, then digital silence: the mic between words.
  const source = path.join(dir, 'mic.wav');
  await ffmpeg(['-f', 'lavfi', '-i', 'sine=f=440:d=1:sample_rate=48000', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-filter_complex', '[0:a]volume=0.5[t];[1:a]atrim=0:1[s];[t][s]concat=n=2:v=0:a=1', '-ac', '1', '-c:a', 'pcm_f32le', source]);
  // Two pieces: the first ends in the middle of the tone (at a peak of its phase, the worst click), the second starts in it at another phase, and a third starts in the silence.
  const cuts = [
    { startSec: 0.1, endSec: 0.4005682 },
    { startSec: 0.6, endSec: 0.9 },
    { startSec: 1.2, endSec: 1.5 },
  ];
  const parts = cuts.map((cut, i) => audioSegment(0, { ...track, file: source } as never, cut, `a${i}`, false));
  const out = path.join(dir, 'out.raw');
  await ffmpeg(['-i', source, '-filter_complex', [...parts, `${cuts.map((_, i) => `[a${i}]`).join('')}concat=n=${cuts.length}:v=0:a=1,aformat=channel_layouts=mono[o]`].join(';'), '-map', '[o]', '-f', 'f32le', out]);
  const bytes = await fsp.readFile(out);
  const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  // The biggest step between two samples anywhere: a 440 Hz tone at 0.5 moves at most 0.5 * 2π * 440 / 48000 = 0.029 a sample.
  let step = 0;
  for (let i = 1; i < samples.length; i++) step = Math.max(step, Math.abs(samples[i]! - samples[i - 1]!));
  assert.ok(step < 0.035, `largest sample-to-sample step ${step.toFixed(3)} (a click is a step of up to 1.0)`);
  // Both joins are quiet for a moment: the end of each piece is faded down, not cut off at full level.
  const at = (sec: number) => Math.round(sec * 48000);
  const join1 = at(cuts[0]!.endSec - cuts[0]!.startSec);
  assert.ok(Math.abs(samples[join1 - 1]!) < 0.01, `sample before the first join ${samples[join1 - 1]}`);
});
