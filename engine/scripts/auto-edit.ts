/**
 * Turn a recorded session into Shorts with no choices to make.
 *
 *   pnpm shorts <project folder> [--count 3] [--creator Joel] [--no-render]
 *   pnpm shorts latest
 *
 * A model reads the whole session and picks the moments worth posting, best first. Each one is built
 * into an edit (edits/<id>.json) and rendered (edits/<id>/speaker.mp4). To change a Short afterwards,
 * edit its file and run render-edit on it.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { projectsDir, repoRoot } from '../src/config.js';
import { probe } from '../src/ffmpeg.js';
import { buildEdit } from '../src/render/autoedit.js';
import { pickMoments, scriptOf, tasteFile, type Verdict } from '../src/render/moments.js';
import { renderSpeakerShort } from '../src/render/speaker.js';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
// "rate" teaches the picker: pnpm shorts rate <project folder> <edit id> good|bad "why"
if (args[0] === 'rate') {
  const [, project, id, mark, ...why] = args;
  if (!project || !id || (mark !== 'good' && mark !== 'bad')) {
    console.error('usage: shorts rate <project folder> <edit id> good|bad "why"');
    process.exit(1);
  }
  const edit = JSON.parse(await fsp.readFile(path.join(path.resolve(process.env.INIT_CWD ?? process.cwd(), project), 'edits', `${id}.json`), 'utf8')) as { title: string; captions: { text: string; speaker?: string }[]; names?: { creator: string; cohost: string } };
  // The cut as it was heard: each speaker's caption cards joined back into lines.
  const script: string[] = [];
  let last = '';
  for (const cap of edit.captions) {
    const who = (cap.speaker === 'cohost' ? edit.names?.cohost : edit.names?.creator) ?? cap.speaker ?? '';
    if (who === last) script[script.length - 1] += ` ${cap.text}`;
    else script.push(`${who.toUpperCase()}: ${cap.text}`);
    last = who;
  }
  const verdict: Verdict = { good: mark === 'good', why: why.join(' '), title: edit.title, script };
  await fsp.mkdir(path.dirname(tasteFile), { recursive: true });
  await fsp.appendFile(tasteFile, `${JSON.stringify(verdict)}
`);
  console.log(`Noted: "${edit.title}" was ${mark}. The picker reads this the next time it runs.`);
  process.exit(0);
}
const projectArg = args[0];
if (!projectArg || projectArg.startsWith('--')) {
  console.error('usage: shorts <project folder | latest> [--count 3] [--creator NAME] [--no-render]');
  process.exit(1);
}

/** The most recent session that was saved with a timeline. */
function latestProject(): string {
  const found = fs
    .readdirSync(projectsDir)
    .filter((name) => !name.startsWith('_') && fs.existsSync(path.join(projectsDir, name, 'timeline.json')))
    .sort();
  if (!found.length) throw new Error(`no recorded sessions in ${projectsDir}`);
  return path.join(projectsDir, found.at(-1)!);
}

const projectDir = projectArg === 'latest' ? latestProject() : path.resolve(process.env.INIT_CWD ?? process.cwd(), projectArg);
const timeline = JSON.parse(await fsp.readFile(path.join(projectDir, 'timeline.json'), 'utf8')) as Timeline;
const persona = process.env.YAPPED_PERSONA ?? 'gremlin';
const avatarDir = path.join(repoRoot, 'personas', `${persona}-avatar`);
const names = { creator: flag('creator') ?? 'Me', cohost: persona[0]!.toUpperCase() + persona.slice(1) };

// The opening title is the game's own name, from the deck that was played.
const deckDir = path.join(projectDir, 'deck');
const deckFile = fs.existsSync(deckDir) ? fs.readdirSync(deckDir).find((name) => name.endsWith('.json')) : undefined;
const deckTitle = deckFile ? ((JSON.parse(await fsp.readFile(path.join(deckDir, deckFile), 'utf8')) as { title?: string }).title ?? '') : '';

console.log(`Reading ${path.basename(projectDir)} (${Math.round(timeline.durationSec)} s)...`);
const moments = await pickMoments(projectDir, timeline, names, Number(flag('count') ?? 3));
if (!moments.length) {
  console.log('Nothing in this session is worth a Short, according to the picker.');
  process.exit(0);
}

for (const [i, moment] of moments.entries()) {
  const marks = moment.review ? `   hook ${moment.review.hook}, payoff ${moment.review.payoff}, clarity ${moment.review.clarity}, conflict ${moment.review.conflict}. ${moment.review.note}\n` : '';
  console.log(`\n${i + 1}. ${moment.title}\n   ${moment.why}\n${marks}${(await scriptOf(projectDir, timeline, moment, names)).map((line) => `   | ${line}`).join('\n')}`);
  const edit = await buildEdit({
    projectDir,
    timeline,
    id: moment.id,
    title: moment.title,
    beats: moment.beats,
    hook: deckTitle ? { text: deckTitle, sub: moment.stake || undefined } : undefined,
    names,
    avatarDir,
  });
  await fsp.mkdir(path.join(projectDir, 'edits'), { recursive: true });
  await fsp.writeFile(path.join(projectDir, 'edits', `${moment.id}.json`), JSON.stringify(edit, null, 2));
  const length = edit.cuts.reduce((sum, cut) => sum + (cut.endSec - cut.startSec), 0);
  console.log(`   ${length.toFixed(1)} s, ${edit.shots?.length ?? 0} shots, ${edit.captions.length} captions, ${edit.stamps?.length ?? 0} stamps`);
  if (args.includes('--no-render')) continue;
  const outFile = await renderSpeakerShort({ projectDir, timeline, edit, shape: 'vertical', avatarDir, soundDir: path.join(projectsDir, '_sounds') });
  console.log(`   ${outFile} (${(await probe(outFile)).durationSec.toFixed(1)} s)`);
}
