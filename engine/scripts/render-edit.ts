/**
 * Render a hand-written edit of a real session.
 *
 *   pnpm --filter @yapped/engine render-edit <project folder> <edit.json> [vertical|square]
 *
 * The edit file is an EditDecision: cuts, captions and labels on the session clock.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { EditDecision, Shape, Timeline } from '@yapped/shared';
import { repoRoot } from '../src/config.js';
import { probe } from '../src/ffmpeg.js';
import { renderShort } from '../src/render/render.js';
import { renderSpeakerShort } from '../src/render/speaker.js';

const [projectArg, editArg, shape = 'vertical'] = process.argv.slice(2);
if (!projectArg || !editArg) {
  console.error('usage: render-edit <project folder> <edit.json> [vertical|square]');
  process.exit(1);
}
const projectDir = path.resolve(process.env.INIT_CWD ?? process.cwd(), projectArg);
const editFile = path.resolve(process.env.INIT_CWD ?? process.cwd(), editArg);
const timeline = JSON.parse(await fsp.readFile(path.join(projectDir, 'timeline.json'), 'utf8')) as Timeline;
const edit = JSON.parse(await fsp.readFile(editFile, 'utf8')) as EditDecision;
const wanted = edit.cuts.reduce((sum, cut) => sum + (cut.endSec - cut.startSec), 0);
const began = Date.now();
const avatarDir = path.join(repoRoot, 'personas', `${process.env.YAPPED_PERSONA ?? 'gremlin'}-avatar`);
const outFile =
  edit.layout === 'speaker'
    ? await renderSpeakerShort({ projectDir, timeline, edit, shape: 'vertical', avatarDir, soundDir: path.join(repoRoot, 'projects', '_sounds') })
    : await renderShort({ projectDir, timeline, edit, shape: shape as Shape, avatarDir });
const info = await probe(outFile);
console.log(`${outFile}\n${info.durationSec.toFixed(1)} s (cuts add up to ${wanted.toFixed(1)} s), rendered in ${((Date.now() - began) / 1000).toFixed(0)} s`);
