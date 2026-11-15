/**
 * Build a Short from a recorded session and render it.
 *
 *   pnpm --filter @yapped/engine make-edit <project folder> <edit id> --beats 14.4-19.2,66-70.8,83.8-148.7
 *        [--title "..."] [--hook "GUESS YOUR MARVEL CHARACTER|Human vs AI"] [--creator Joel] [--no-render]
 *
 * The beats are the stretches of the session to use, in seconds. Everything else is worked out: the
 * silences come out, the frame follows whoever is talking, and captions, card tags, ticks and crosses,
 * sound effects and the avatar's faces are added. The edit is written to edits/<id>.json, where it can
 * be changed by hand and rendered again with render-edit.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Cut, Timeline } from '@yapped/shared';
import { repoRoot } from '../src/config.js';
import { probe } from '../src/ffmpeg.js';
import { buildEdit } from '../src/render/autoedit.js';
import { renderSpeakerShort } from '../src/render/speaker.js';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
const [projectArg, id] = args;
const beatsArg = flag('beats');
if (!projectArg || !id || !beatsArg) {
  console.error('usage: make-edit <project folder> <edit id> --beats 12.5-30,41-60 [--title ..] [--hook "TEXT|SUB"] [--creator NAME] [--no-render]');
  process.exit(1);
}
const projectDir = path.resolve(process.env.INIT_CWD ?? process.cwd(), projectArg);
const timeline = JSON.parse(await fsp.readFile(path.join(projectDir, 'timeline.json'), 'utf8')) as Timeline;
const beats: Cut[] = beatsArg.split(',').map((beat) => {
  const [startSec, endSec] = beat.split('-').map(Number);
  if (startSec === undefined || endSec === undefined || !(endSec > startSec)) throw new Error(`not a beat: ${beat}`);
  return { startSec, endSec };
});
const persona = process.env.YAPPED_PERSONA ?? 'gremlin';
const avatarDir = path.join(repoRoot, 'personas', `${persona}-avatar`);
const [hookText, hookSub] = (flag('hook') ?? '').split('|');

const edit = await buildEdit({
  projectDir,
  timeline,
  id,
  title: flag('title') ?? id,
  beats,
  hook: hookText ? { text: hookText, sub: hookSub } : undefined,
  names: { creator: flag('creator') ?? 'Me', cohost: persona[0]!.toUpperCase() + persona.slice(1) },
  avatarDir,
});
const editFile = path.join(projectDir, 'edits', `${id}.json`);
await fsp.writeFile(editFile, JSON.stringify(edit, null, 2));
const length = edit.cuts.reduce((sum, cut) => sum + (cut.endSec - cut.startSec), 0);
const shots = edit.shots?.length ?? 0;
console.log(`${editFile}\n${length.toFixed(1)} s in ${edit.cuts.length} cuts, ${shots} shots (${(length / Math.max(1, shots)).toFixed(1)} s each), ${edit.captions.length} captions, ${edit.stamps?.length ?? 0} stamps, ${edit.zooms?.length ?? 0} punch-ins`);

if (!args.includes('--no-render')) {
  const began = Date.now();
  const outFile = await renderSpeakerShort({ projectDir, timeline, edit, shape: 'vertical', avatarDir, soundDir: path.join(repoRoot, 'projects', '_sounds') });
  const info = await probe(outFile);
  console.log(`${outFile}\n${info.durationSec.toFixed(1)} s, rendered in ${((Date.now() - began) / 1000).toFixed(0)} s`);
}
