/**
 * Render a Short that has already been cut, in the studio: the creator and the cohost's puppet at one
 * desk, in one shot (see src/render/studio.ts). The creator is cut out of their camera on this machine,
 * which takes a few minutes for a minute of video. The speaker layout's render is left alone.
 *
 *   pnpm --filter @yapped/engine exec tsx scripts/studio-edit.ts <project folder | latest> <edit id | all>
 */
import '../src/env.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { EditDecision, Timeline } from '@yapped/shared';
import { projectsDir, repoRoot } from '../src/config.js';
import { renderStudioShort } from '../src/render/studio.js';

const [projectArg, id] = process.argv.slice(2);
if (!projectArg || !id) {
  console.error('usage: studio-edit <project folder | latest> <edit id | all>');
  process.exit(1);
}
const latest = () =>
  fs
    .readdirSync(projectsDir)
    .filter((name) => /^\d{4}-/.test(name) && fs.existsSync(path.join(projectsDir, name, 'timeline.json')))
    .sort()
    .at(-1);
const projectDir = projectArg === 'latest' ? path.join(projectsDir, latest() ?? '') : path.resolve(process.env.INIT_CWD ?? process.cwd(), projectArg);
const timeline = JSON.parse(await fsp.readFile(path.join(projectDir, 'timeline.json'), 'utf8')) as Timeline;
const persona = process.env.YAPPED_PERSONA ?? 'gremlin';
const ids = id === 'all' ? fs.readdirSync(path.join(projectDir, 'edits')).filter((name) => name.endsWith('.json')).map((name) => name.replace(/\.json$/, '')) : [id];
for (const one of ids) {
  const edit = JSON.parse(await fsp.readFile(path.join(projectDir, 'edits', `${one}.json`), 'utf8')) as EditDecision;
  const out = await renderStudioShort({
    projectDir,
    timeline,
    edit,
    shape: 'vertical',
    avatarDir: path.join(repoRoot, 'personas', `${persona}-puppet-avatar`),
    studioDir: path.join(repoRoot, 'personas', `${persona}-studio`),
    soundDir: path.join(projectsDir, '_sounds'),
    say: (line) => console.log(line),
  });
  console.log(`rendered ${out}`);
}
