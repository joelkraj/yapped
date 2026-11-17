/**
 * Render test: builds a small synthetic project (no camera needed), then
 * renders one hand-written edit to vertical and square and checks the result.
 *
 *   pnpm test:render
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { EditDecision, Shape, Timeline } from '@yapped/shared';
import { projectsDir, repoRoot } from '../src/config.js';
import { ffmpeg, probe } from '../src/ffmpeg.js';
import { LAYOUTS, renderShort } from '../src/render/render.js';
import { renderSpeakerShort } from '../src/render/speaker.js';

const projectDir = path.join(projectsDir, '_render-fixture');
const SESSION_SEC = 20;

async function buildFixture(): Promise<{ timeline: Timeline; avatar: string }> {
  await fsp.rm(projectDir, { recursive: true, force: true });
  for (const sub of ['tracks', 'deck', 'edits']) await fsp.mkdir(path.join(projectDir, sub), { recursive: true });
  const t = (name: string) => path.join(projectDir, 'tracks', name);

  // Stand-in for the creator camera: a moving test pattern with a running clock.
  await ffmpeg([
    '-f', 'lavfi', '-i', `testsrc2=s=1280x720:r=30`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', String(SESSION_SEC), '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', t('creator-cam.mp4'),
  ]);
  await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', String(SESSION_SEC), '-ac', '1', '-af', 'volume=0.3', t('creator-mic.wav')]);
  // Stand-in for the cohost voice: starts one second into the session.
  await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000', '-t', String(SESSION_SEC - 2), '-ac', '1', '-af', 'volume=0.3', t('cohost-voice.wav')]);

  const avatar = path.join(projectDir, 'deck', 'avatar-placeholder.png');
  await ffmpeg(['-f', 'lavfi', '-i', 'color=c=0x9b5de5:s=600x600', '-frames:v', '1', avatar]);

  const timeline: Timeline = {
    version: 1,
    sessionId: '_render-fixture',
    createdAt: new Date().toISOString(),
    durationSec: SESSION_SEC,
    tracks: [
      { id: 'creator-cam', kind: 'video', file: 'tracks/creator-cam.mp4', offsetSec: 0, durationSec: SESSION_SEC },
      { id: 'creator-mic', kind: 'audio', file: 'tracks/creator-mic.wav', offsetSec: 0, durationSec: SESSION_SEC, sampleRate: 48000 },
      { id: 'cohost-voice', kind: 'audio', file: 'tracks/cohost-voice.wav', offsetSec: 1, durationSec: SESSION_SEC - 2, sampleRate: 48000 },
    ],
  };
  await fsp.writeFile(path.join(projectDir, 'timeline.json'), JSON.stringify(timeline, null, 2));
  return { timeline, avatar };
}

const edit: EditDecision = {
  id: 'test-short',
  title: 'Render test',
  cuts: [
    { startSec: 2, endSec: 6 },
    { startSec: 10, endSec: 14 },
  ],
  captions: [
    {
      startSec: 2.2,
      endSec: 4,
      text: 'Thor at number four?',
      speaker: 'creator',
      words: [
        { text: 'Thor', startSec: 2.2, endSec: 2.6 },
        { text: 'at', startSec: 2.65, endSec: 2.8 },
        { text: 'number', startSec: 2.85, endSec: 3.25 },
        { text: 'four?', startSec: 3.3, endSec: 3.8 },
      ],
    },
    { startSec: 4.2, endSec: 5.8, text: "That's a rental-car ranking.", speaker: 'cohost' },
    { startSec: 10.05, endSec: 10.9, text: 'Next: Iron Man.', speaker: 'producer' },
    { startSec: 11, endSec: 13.5, text: 'Fine. FINE.\nBut I am noting this.', speaker: 'cohost' },
  ],
  boards: [
    {
      startSec: 0,
      endSec: 8,
      mode: 'auction',
      title: 'Strongest Marvel team',
      progress: 'ITEM 2 / 4',
      center: { label: 'Thor', picture: 'marvel-team/thor.jpg', meta: '$6 • JOEL', owner: 'creator' },
      sides: {
        creator: { name: 'Joel', stat: '$14 LEFT', slots: [{ label: 'Thor', picture: 'marvel-team/thor.jpg', meta: '$6' }, { label: 'OPEN' }, { label: 'OPEN' }, { label: 'OPEN' }] },
        cohost: { name: 'Gremlin', stat: '$20 LEFT', slots: [{ label: 'OPEN' }, { label: 'OPEN' }, { label: 'OPEN' }, { label: 'OPEN' }] },
      },
    },
    {
      startSec: 8,
      endSec: 20,
      mode: 'auction',
      title: 'Strongest Marvel team',
      progress: 'ITEM 4 / 4',
      sides: {
        creator: { name: 'Joel', stat: '$4 LEFT', slots: [{ label: 'Thor', picture: 'marvel-team/thor.jpg', meta: '$6' }, { label: 'Iron Man', picture: 'marvel-team/iron-man.jpg', meta: '$10' }] },
        cohost: { name: 'Gremlin', stat: '$8 LEFT', slots: [{ label: 'Hulk', picture: 'marvel-team/hulk.jpg', meta: '$12' }] },
      },
      footer: 'WHO WON? | WHICH BID THREW IT?',
      final: true,
    },
  ],
  layout: 'speaker',
  shots: [
    { startSec: 2, endSec: 4.1, on: 'creator' },
    { startSec: 4.1, endSec: 6, on: 'cohost' },
    { startSec: 10, endSec: 10.9, on: 'creator' },
    { startSec: 10.9, endSec: 14, on: 'cohost' },
  ],
  poses: [{ atSec: 2, pose: 'suspicious' }, { atSec: 4.1, pose: 'smug' }, { atSec: 10.9, pose: 'outraged' }],
  pops: [{ atSec: 10.05, picture: 'marvel-team/iron-man.jpg', name: 'Iron Man' }],
  sounds: [{ atSec: 2.2, name: 'bid' }, { atSec: 10.05, name: 'pop' }, { atSec: 11, name: 'sale' }],
  names: { creator: 'Joel', cohost: 'Gremlin' },
};
const expectedSec = edit.cuts.reduce((sum, c) => sum + (c.endSec - c.startSec), 0);

const { timeline, avatar } = await buildFixture();
await fsp.writeFile(path.join(projectDir, 'edits', `${edit.id}.json`), JSON.stringify(edit, null, 2));

let allPass = true;
for (const shape of ['vertical', 'square'] as Shape[]) {
  const began = Date.now();
  const outFile = await renderShort({ projectDir, timeline, edit, shape, avatarFile: avatar });
  const renderSec = (Date.now() - began) / 1000;
  const info = await probe(outFile);
  const video = info.streams.find((s) => s.codec_type === 'video');
  const audio = info.streams.find((s) => s.codec_type === 'audio');
  const layout = LAYOUTS[shape];

  const checks: [string, boolean, string][] = [
    ['size', video?.width === layout.width && video?.height === layout.height, `${video?.width}x${video?.height}`],
    ['length', Math.abs(info.durationSec - expectedSec) < 0.2, `${info.durationSec.toFixed(2)} s (expected ${expectedSec} s)`],
    ['audio', !!audio, audio ? `${audio.codec_name} ${audio.sample_rate} Hz` : 'missing'],
  ];
  // A still from inside the second cut, to eyeball layout and captions.
  const still = outFile.replace(/\.mp4$/, '.png');
  await ffmpeg(['-ss', '5', '-i', outFile, '-frames:v', '1', still]);

  console.log(`\n${shape}: ${outFile}`);
  console.log(`  rendered ${expectedSec} s of video in ${renderSec.toFixed(1)} s`);
  for (const [name, pass, detail] of checks) {
    console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}: ${detail}`);
    if (!pass) allPass = false;
  }
  console.log(`  still: ${still}`);
}

// The production renderer has different composition code: active-speaker shots, avatar, persistent
// board, item art, word highlighting, producer captions and result sounds. Exercise that path too.
{
  const began = Date.now();
  const outFile = await renderSpeakerShort({
    projectDir,
    timeline,
    edit,
    shape: 'vertical',
    avatarDir: path.join(repoRoot, 'personas', 'gremlin-avatar'),
    soundDir: path.join(projectsDir, '_sounds'),
  });
  const renderSec = (Date.now() - began) / 1000;
  const info = await probe(outFile);
  const video = info.streams.find((s) => s.codec_type === 'video');
  const audio = info.streams.find((s) => s.codec_type === 'audio');
  const checks: [string, boolean, string][] = [
    ['speaker size', video?.width === 1080 && video?.height === 1920, `${video?.width}x${video?.height}`],
    ['speaker length', Math.abs(info.durationSec - expectedSec) < 0.2, `${info.durationSec.toFixed(2)} s (expected ${expectedSec} s)`],
    ['speaker audio', !!audio, audio ? `${audio.codec_name} ${audio.sample_rate} Hz` : 'missing'],
  ];
  const still = outFile.replace(/\.mp4$/, '.png');
  await ffmpeg(['-ss', Math.max(0, expectedSec - 0.2).toFixed(2), '-i', outFile, '-frames:v', '1', still]);
  console.log(`\nspeaker: ${outFile}`);
  console.log(`  rendered ${expectedSec} s of video in ${renderSec.toFixed(1)} s`);
  for (const [name, pass, detail] of checks) {
    console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}: ${detail}`);
    if (!pass) allPass = false;
  }
  console.log(`  still: ${still}`);
}

console.log(allPass ? '\nRender test passed.' : '\nRender test FAILED.');
process.exit(allPass ? 0 : 1);
