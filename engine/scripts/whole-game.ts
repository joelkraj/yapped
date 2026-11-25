/**
 * Cut a recorded game down to one whole-game Short and print it as the viewer will hear it.
 *
 *   npx tsx scripts/whole-game.ts <sessionId> [--plain] [--make]
 *
 * --plain  leave the model out: only what the game's own record keeps
 * --make   also build the edit and render the video
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { getChannel, sessionInfo } from '../src/channels.js';
import { projectsDir, repoRoot } from '../src/config.js';
import { buildEdit } from '../src/render/autoedit.js';
import { beatsFor, sessionUnits } from '../src/render/moments.js';
import { renderShort } from '../src/render/layout.js';
import { planWholeGame, shortSpan, turnMoments, wholeGameMoment } from '../src/render/whole-game.js';

const [sessionId, ...flags] = process.argv.slice(2);
if (!sessionId) throw new Error('Which session? npx tsx scripts/whole-game.ts <sessionId>');
const projectDir = path.join(projectsDir, sessionId);
const timeline = JSON.parse(await fsp.readFile(path.join(projectDir, 'timeline.json'), 'utf8')) as Timeline;
const info = await sessionInfo(projectDir);
const channel = await getChannel(info.channel);
const persona = info.persona ?? channel.persona;
const names = { creator: info.creator ?? channel.creator, cohost: persona[0]!.toUpperCase() + persona.slice(1) };
const { units, events } = await sessionUnits(projectDir, timeline);
const who = (i: number) => (units[i]!.speaker === 'cohost' ? names.cohost : units[i]!.speaker === 'producer' ? 'Reader' : names.creator).toUpperCase();

// Who Am I, a turn at a time: one Short for each card, not one for the game.
const turns = await turnMoments(projectDir, timeline, names);
if (turns.length) {
  const deck = (events as { type: string; title?: string }[]).find((event) => event.type === 'game' && event.title)?.title;
  const avatarDir = path.join(repoRoot, 'personas', `${persona}-avatar`);
  for (const each of turns) {
    // (Where it starts and ends, to hold against the reference: the title line or the card going on, and within six seconds of the reveal.)
    const from = each.units[0];
    console.log(`${each.title}  [${each.stake}]  ${each.why}  ${each.beats[0]!.startSec.toFixed(1)}s to ${each.beats[0]!.endSec.toFixed(1)}s, opening on "${from === undefined ? '' : units[from]!.text}"`);
    if (!flags.includes('--make')) continue;
    const edit = await buildEdit({ projectDir, timeline, id: each.id, title: each.title, beats: each.beats, hook: deck ? { text: deck, sub: each.stake || undefined } : undefined, names, avatarDir });
    await fsp.mkdir(path.join(projectDir, 'edits'), { recursive: true });
    await fsp.writeFile(path.join(projectDir, 'edits', `${each.id}.json`), JSON.stringify(edit, null, 2));
    const made = await renderShort({ projectDir, timeline, edit, persona, soundDir: path.join(projectsDir, '_sounds'), say: (line) => console.log(`   ${line}`) });
    console.log(`   rendered ${made.file}`);
  }
  process.exit(0);
}
const moment = flags.includes('--plain')
  ? (() => {
      const plan = planWholeGame(units, events);
      return plan ? { id: 'whole-game-plain', title: 'The whole game', stake: '', why: `${Math.round(plan.sec)} seconds by rule`, whole: true, units: plan.kept, beats: beatsFor(units, plan.kept, timeline) } : null;
    })()
  : await wholeGameMoment(projectDir, timeline, names);
if (!moment) {
  console.log('This session is not a game that can be cut whole.');
  process.exit(0);
}
const sec = moment.units.reduce((sum, i) => sum + units[i]!.endSec - units[i]!.startSec + 0.3, 0);
console.log(`${moment.title}  [${moment.stake}]\n${moment.why}\n${moment.units.length} lines, about ${Math.round(sec)} seconds of a ${Math.round(timeline.durationSec)}-second session\n`);
// Where an auction's Short starts and ends (rank 48): on the reader's first line, and within about eight seconds of its last.
const span = shortSpan(units, events);
if (span) console.log(`From ${units[span.first]!.startSec.toFixed(1)}s ("${units[span.first]!.text}") to ${units[span.last]!.endSec.toFixed(1)}s ("${units[span.last]!.text}")\n`);
let last = -1;
for (const i of moment.units) {
  if (last >= 0 && units[i]!.startSec - units[last]!.endSec > 3) console.log('   ...');
  console.log(`   ${units[i]!.startSec.toFixed(0).padStart(4)}s  ${who(i)}: ${units[i]!.text}`);
  last = i;
}
if (flags.includes('--make')) {
  const deck = (events as { type: string; title?: string }[]).find((event) => event.type === 'game' && event.title)?.title;
  const avatarDir = path.join(repoRoot, 'personas', `${persona}-avatar`);
  const edit = await buildEdit({ projectDir, timeline, id: moment.id, title: moment.title, beats: moment.beats, hook: deck ? { text: deck, sub: moment.stake || undefined } : undefined, names, avatarDir });
  await fsp.mkdir(path.join(projectDir, 'edits'), { recursive: true });
  await fsp.writeFile(path.join(projectDir, 'edits', `${moment.id}.json`), JSON.stringify(edit, null, 2));
  const made = await renderShort({ projectDir, timeline, edit, persona, soundDir: path.join(projectsDir, '_sounds'), say: (line) => console.log(line) });
  console.log(`
Rendered: ${made.file}`);
}
