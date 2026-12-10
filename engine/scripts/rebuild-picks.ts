/**
 * Write again the picks of a day that could not be written, then put the day's picks into its games
 * (a fresh list of four, unless a finished take of the day's list exists).
 *   pnpm --filter @yapped/engine exec tsx scripts/rebuild-picks.ts [YYYY-MM-DD]
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { projectsDir } from '../src/config.js';
import { localDay } from '../src/day.js';
import { buildLiked, readPitches } from '../src/production/pitches.js';

const day = process.argv[2] ?? localDay(Date.now());
const file = await readPitches(day);
if (!file) throw new Error(`No pitches for ${day}.`);
let again = 0;
for (const p of file.pitches) if (p.state === 'failed') (p.state = 'liked'), delete p.problem, (again += 1);
await fsp.writeFile(path.join(projectsDir, '_production', 'pitches', `${day}.json`), JSON.stringify(file, null, 2));
console.log(`${again} pick${again === 1 ? '' : 's'} to write again.`);
await buildLiked(day, again ? {} : { build: async () => ({ id: '' }) });
const after = await readPitches(day);
for (const p of after!.pitches.filter((one) => ['built', 'failed'].includes(one.state))) console.log(`${p.state} | ${p.theme} | ${p.deckId ?? p.problem}`);
