/**
 * Build an existing Short again from the same moments, with whatever the editor does now (pictures,
 * new captions), and render it. The old edit is left alone; the new one is saved as <id>-v2 unless --as
 * names it.
 *
 *   pnpm rebuild-edit <project folder> <edit id> [--as new-id] [--no-render]
 */
import '../src/env.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { EditDecision, Timeline } from '@yapped/shared';
import { projectsDir, repoRoot } from '../src/config.js';
import { buildEdit } from '../src/render/autoedit.js';
import { renderSpeakerShort } from '../src/render/speaker.js';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
const [projectArg, id] = args;
if (!projectArg || !id) {
  console.error('usage: rebuild-edit <project folder> <edit id> [--as new-id] [--no-render]');
  process.exit(1);
}
const projectDir = path.resolve(process.env.INIT_CWD ?? process.cwd(), projectArg);
const timeline = JSON.parse(await fsp.readFile(path.join(projectDir, 'timeline.json'), 'utf8')) as Timeline;
const old = JSON.parse(await fsp.readFile(path.join(projectDir, 'edits', `${id}.json`), 'utf8')) as EditDecision;
const persona = process.env.YAPPED_PERSONA ?? 'gremlin';
const avatarDir = path.join(repoRoot, 'personas', `${persona}-avatar`);
const newId = flag('as') ?? `${id}-v2`;

const edit = await buildEdit({
  projectDir,
  timeline,
  id: newId,
  title: old.title,
  beats: old.cuts,
  hook: old.hook,
  names: old.names ?? { creator: 'Me', cohost: persona[0]!.toUpperCase() + persona.slice(1) },
  avatarDir,
});
await fsp.writeFile(path.join(projectDir, 'edits', `${newId}.json`), JSON.stringify(edit, null, 2));
console.log(`${newId}: ${edit.cuts.length} cuts, ${edit.pops?.length ?? 0} picture pops (${(edit.pops ?? []).map((pop) => pop.name).join(', ')}), card pictures: ${(edit.labels ?? []).some((l) => l.creatorPicture || l.cohostPicture) ? 'yes' : 'no'}`);
if (!args.includes('--no-render')) {
  const out = await renderSpeakerShort({ projectDir, timeline, edit, shape: 'vertical', avatarDir, soundDir: path.join(projectsDir, '_sounds') });
  console.log(`rendered ${out}`);
}
