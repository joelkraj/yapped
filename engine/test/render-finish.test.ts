import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ffmpeg } from '../src/ffmpeg.js';
import { finishLoudness, LOUDNESS_TARGET, loudnessGain, measureLoudness, parseEbur128, TRUE_PEAK_CEILING } from '../src/render/render.js';
import { SAFE } from '../src/render/safe-zone.js';
import { MYSTERY, mysteryList, mysteryListSize, WHO, whoAmIScoreRows, whoAmIStampSounds } from '../src/render/studio.js';

// e1f767's "Joel's win" Short: six cuts, the solve at 54.09 (output 5.39), the reveal from 5.44 to the end.
const CUTS = [
  { startSec: 1.4, endSec: 2.2355 },
  { startSec: 6.3055, endSec: 7.739 },
  { startSec: 48.23, endSec: 49.68 },
  { startSec: 51.2455, endSec: 52.9155 },
  { startSec: 54.72, endSec: 58.52 },
  { startSec: 59.3255, endSec: 60.2355 },
];

test('Who Am I shows the score the solve made, beside the revealed card and inside the safe frame', () => {
  const score = [
    { startSec: 0, endSec: 5.39, value: { creator: 0, cohost: 0 } },
    { startSec: 5.39, endSec: 10.1, value: { creator: 1, cohost: 0 } },
  ];
  const rows = whoAmIScoreRows(score, [{ startSec: 5.44, endSec: 10.1 }], { creator: 'Joel', cohost: 'Gremlin' });
  const at = (sec: number) => rows.filter((row) => row.startSec <= sec && sec < row.endSec).map((row) => row.text.replace(/\{[^}]*\}/g, ''));
  assert.deepEqual(at(2), ['JOEL 0   GREMLIN 0']);
  // During the reveal (and the tick at 5.53) the 1-0 is on screen; it used to be hidden for the whole reveal.
  assert.deepEqual(at(6), ['JOEL 1\\NGREMLIN 0']);
  assert.deepEqual(at(10), ['JOEL 1\\NGREMLIN 0']);
  // Under the card's name, right of the card (the card is on the left), above the phone's own controls.
  const beside = rows.find((row) => row.startSec >= 5.44)!;
  assert.ok(beside.text.includes(`\\an8\\pos(${WHO.reveal.nameX},${WHO.reveal.scoreY})`), beside.text);
  assert.ok(WHO.reveal.nameX - 260 > WHO.reveal.x + WHO.reveal.size, 'the score is clear of the card');
  assert.ok(WHO.reveal.scoreY + 2 * WHO.reveal.scoreSize <= SAFE.bottom, 'two rows of score end above 1500');
  // A solve a sliver (0.04 s) before the reveal: the 1-0 is on screen through it, not blank.
  const sliver = whoAmIScoreRows([{ ...score[0], endSec: 5.4 }, { ...score[1], startSec: 5.4 }], [{ startSec: 5.44, endSec: 10.1 }], { creator: 'Joel', cohost: 'Gremlin' });
  const atSliver = (sec: number) => sliver.filter((row) => row.startSec <= sec && sec < row.endSec).map((row) => row.text.replace(/\{[^}]*\}/g, ''));
  for (let sec = 0; sec < 10.1; sec += 0.005) assert.equal(atSliver(sec).length, 1, `one score row at ${sec.toFixed(3)} s`);
  assert.deepEqual(atSliver(5.42), ['JOEL 1\\NGREMLIN 0']);
});

test('Who Am I keeps the score on screen when a reveal ends a sliver before the score changes', () => {
  const score = [
    { startSec: 0, endSec: 4.03, value: { creator: 1, cohost: 0 } },
    { startSec: 4.03, endSec: 8, value: { creator: 1, cohost: 1 } },
  ];
  const rows = whoAmIScoreRows(score, [{ startSec: 2, endSec: 4 }], { creator: 'Joel', cohost: 'Gremlin' });
  const at = (sec: number) => rows.filter((row) => row.startSec <= sec && sec < row.endSec).map((row) => row.text.replace(/\{[^}]*\}/g, ''));
  for (let sec = 0; sec < 8; sec += 0.005) assert.equal(at(sec).length, 1, `one score row at ${sec.toFixed(3)} s`);
  assert.deepEqual(at(4.01), ['JOEL 1\\NGREMLIN 0']);
});

test('Who Am I plays a yes or no sound at each tick or cross, the winning yes left to the win sound', () => {
  const stamps = [
    { atSec: 51.3955, kind: 'no' as const },
    { atSec: 54.86, kind: 'yes' as const },
    { atSec: 49.0, kind: 'yes' as const },
  ];
  const sounds = whoAmIStampSounds(stamps, CUTS, [5.53]);
  assert.deepEqual(
    sounds.map((s) => ({ name: s.name, at: Number(s.at.toFixed(2)) })),
    [
      { name: 'buzzer', at: 3.87 },
      { name: 'ding', at: 3.04 },
    ],
  );
  // A stamp the cut left out has no sound.
  assert.deepEqual(whoAmIStampSounds([{ atSec: 30, kind: 'no' }], CUTS, []), []);
});

test('the mystery board fills the desk inside the safe frame and "Final Reveal" is off the faces', () => {
  // f9340e's final lists.
  const joel = ['A stand-up comedian', 'A pizza delivery guy', 'The Rock', 'A newborn baby'];
  const gremlin = ['Shrek', 'Snoop Dogg', 'A bagpipe player', 'Your ex'];
  const size = mysteryListSize([joel, gremlin], 4);
  // (70 and up when the lists could run to 1046 and 1780; inside 430 px a side and down to 1492 it is 60.)
  assert.ok(size >= 60, `list size ${size}`);
  const list = mysteryList(joel, 4, MYSTERY.listWidth, size);
  const rows = list.split('\\N').length;
  assert.ok(MYSTERY.listY + rows * size * 1.02 <= MYSTERY.listBottom);
  // b6e509's lists: every row at the one size (a long name used to shrink beside full-size empty rows), "A Lamborghini" whole on one line.
  const parents = [
    ['A homemade lasagne', 'A bottle of wine', 'A pet tiger', 'A bunch of flowers'],
    ['Your childhood teddy bear', 'A samurai sword', 'A firm handshake', 'A Lamborghini'],
  ];
  const even = mysteryListSize(parents, 4);
  assert.ok(even >= 56, `list size ${even}`);
  for (const won of parents) assert.deepEqual([...new Set([...mysteryList(won, 4, MYSTERY.listWidth, even).matchAll(/\\fs(\d+)/g)].map((m) => Number(m[1])))], [even]);
  assert.match(mysteryList(parents[1]!, 4, MYSTERY.listWidth, even), /4\. A Lamborghini/);
  // Six slots of long names still fit above the bottom of the frame.
  const long = Array.from({ length: 6 }, () => 'Your childhood teddy bear from the attic');
  const small = mysteryListSize([long], 6);
  assert.ok(small >= 34);
  assert.ok(MYSTERY.listY + mysteryList(long, 6, MYSTERY.listWidth, small).split('\\N').length * small * 1.02 <= SAFE.bottom);
  for (const x of Object.values(MYSTERY.listX)) assert.ok(x + MYSTERY.listWidth <= SAFE.right);
  // "Final Reveal" takes the title's place at the top of the frame, under the phone's own top bar and over
  // the wall above the two heads (it was on the desk, in front of the creator's chest).
  assert.ok(MYSTERY.titleY - MYSTERY.titleSize / 2 >= SAFE.top && MYSTERY.titleY + MYSTERY.titleSize / 2 <= 400, `title at ${MYSTERY.titleY}`);
});

test('ebur128 summary is read, and the gain is one number to the target', () => {
  const summary = '[Parsed_ebur128_0 @ x] Summary:\n\n  Integrated loudness:\n    I:         -17.1 LUFS\n    Threshold: -27.4 LUFS\n\n  True peak:\n    Peak:        0.5 dBFS';
  assert.deepEqual(parseEbur128(summary), { integrated: -17.1, truePeak: 0.5 });
  assert.equal(Number(loudnessGain(-17.1).toFixed(1)), 3.1);
  assert.equal(Number(loudnessGain(-11).toFixed(1)), -3);
  assert.equal(loudnessGain(-70), 0);
});

/** A test mix: a picture and a tone that is quiet for 4 s, then 20 dB louder for 4 s, with clipped peaks. */
async function testMix(dir: string, quietDb: number): Promise<string> {
  const file = path.join(dir, `mix${quietDb}.mkv`);
  const loudDb = quietDb + 20;
  const tone = `aevalsrc='(lt(t,4)*pow(10,${quietDb}/20)+gte(t,4)*pow(10,${loudDb}/20))*sin(2*PI*220*t)*(1+0.6*sin(2*PI*3*t))':d=8:s=48000`;
  await ffmpeg(['-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=30:d=8', '-f', 'lavfi', '-i', tone, '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'pcm_f32le', '-ac', '2', file]);
  return file;
}

async function levelBetween(file: string, from: number, to: number): Promise<number> {
  const { stderr } = await ffmpeg(['-nostats', '-ss', String(from), '-t', String(to - from), '-i', file, '-af', 'volumedetect', '-f', 'null', '-']);
  return Number(/mean_volume:\s+(-?[\d.]+) dB/.exec(stderr)![1]);
}

test('a Short too quiet and one too loud both come out at the target, under the true-peak ceiling, without pumping', { timeout: 120_000 }, async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'yapped-loud-'));
  try {
    for (const quietDb of [-40, -20]) {
      const mix = await testMix(dir, quietDb);
      const out = path.join(dir, `out${quietDb}.mp4`);
      const got = await finishLoudness(mix, out);
      const again = await measureLoudness(out);
      assert.ok(Math.abs(again.integrated - LOUDNESS_TARGET) <= 1, `${quietDb}: ${again.integrated} LUFS`);
      assert.ok(again.truePeak <= TRUE_PEAK_CEILING + 0.05, `${quietDb}: ${again.truePeak} dBTP`);
      assert.equal(got.integrated, again.integrated);
      // One gain for the whole video: the quiet part stays about 20 dB under the loud one (a riding
      // gain closes the gap). The loud part may lose a little to the limiter.
      const gap = (await levelBetween(out, 4.5, 7.5)) - (await levelBetween(out, 0.5, 3.5));
      assert.ok(gap >= 17 && gap <= 21, `${quietDb}: gap ${gap.toFixed(1)} dB`);
      assert.ok(fs.statSync(out).size > 0);
    }
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('the episode is no longer levelled by a one-pass loudnorm, but by the same finishing pass as the Shorts', async () => {
  const source = await fsp.readFile(path.join(import.meta.dirname, '..', 'src', 'episode.ts'), 'utf8');
  assert.doesNotMatch(source, /loudnorm=/);
  assert.match(source, /finishLoudness\(/);
});
