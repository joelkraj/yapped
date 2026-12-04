/**
 * Cut one session the way the engine does after a recording, and print where each stage got to.
 *
 *   npx tsx scripts/produce-session.ts <sessionId> [--fresh] [--no-render]
 *
 * --fresh      choose the Shorts again even if the last choice is still good
 * --no-render  build the edit decisions only
 *
 * Run it again after stopping it part way: it carries on from the stages that finished (see
 * src/editing/stages.ts; the record is the session's production/stages.json). Point YAPPED_PROJECTS at a
 * copy to try it on a recording without touching the original.
 */
import path from 'node:path';
import { projectsDir } from '../src/config.js';
import { produce } from '../src/produce.js';
import { Stages } from '../src/editing/stages.js';

const [sessionId, ...flags] = process.argv.slice(2);
if (!sessionId) throw new Error('Which session? npx tsx scripts/produce-session.ts <sessionId>');
const started = Date.now();
const stamp = () => `${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s`;
const production = await produce(sessionId, { fresh: flags.includes('--fresh'), render: !flags.includes('--no-render'), log: (line) => console.log(`${stamp()}  ${line}`) });
console.log(`\n${production.status}: ${production.step}${production.error ? ` (${production.error})` : ''}`);
if (production.reused?.length) console.log(`taken as they were: ${production.reused.join(', ')}`);
for (const short of production.shorts) console.log(`  ${short.rank}. [${short.kind}] ${short.id} r${short.revision ?? '-'} ${short.rendered ? `rendered (${short.layout})` : short.error ? `FAILED: ${short.error}` : 'not rendered'}`);
if (production.episode) console.log(`  episode: ${production.episode.title} (${Math.round(production.episode.durationSec)} s)`);
const stages = await Stages.open(path.join(projectsDir, sessionId));
console.log('\nstages:');
for (const stage of stages.all()) console.log(`  ${stage.id.padEnd(40)} ${stage.status.padEnd(7)} r${stage.revision} tries ${stage.attempts}${stage.outputs.length ? `  -> ${stage.outputs.map((o) => o.path).join(', ')}` : ''}${stage.error ? `  (${stage.error.split('\n')[0]})` : ''}${stage.notes?.length ? `  notes: ${stage.notes.join('; ')}` : ''}`);
