/**
 * How long each stage of a live session takes, from its live logs: p50 and p95, with how many samples,
 * for each recording mode (the voice route the session ran on).
 *
 *   npx tsx scripts/latency-report.ts [log files...] [--from 2026-11-25] [--to 2026-11-27] [--samples]
 *
 * With no files it reads every log in projects/_live-logs (YAPPED_PROJECTS to read another folder),
 * limited by --from and --to (dates in the file names, inclusive). --samples prints every sample too.
 * A stage that the logs cannot measure is listed as such, with why (see src/live/latency.ts for how
 * each one is measured). The logs are only read; nothing here leaves this computer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { projectsDir } from '../src/config.js';
import { measureLog, readLog, STAGES, summarise, type Sample } from '../src/live/latency.js';

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const from = flag('--from');
const to = flag('--to');
const given = args.filter((one, i) => !one.startsWith('--') && !(i > 0 && ['--from', '--to'].includes(args[i - 1]!)));

const dir = path.join(projectsDir, '_live-logs');
const files = given.length
  ? given
  : fs
      .readdirSync(dir)
      .filter((name) => name.endsWith('.jsonl'))
      .filter((name) => (!from || name.slice(0, 10) >= from) && (!to || name.slice(0, 10) <= to))
      .sort()
      .map((name) => path.join(dir, name));

const samples: Sample[] = [];
for (const file of files) samples.push(...measureLog(path.basename(file), readLog(fs.readFileSync(file, 'utf8'))));

console.log(`${files.length} live logs: ${files.map((file) => path.basename(file, '.jsonl')).join(', ')}`);
console.log('');
const rows = summarise(samples);
for (const stage of STAGES) {
  const mine = rows.filter((row) => row.stage === stage.id);
  console.log(`${stage.name}`);
  if (!mine.length) console.log(`  not measurable from these logs: ${stage.old}`);
  for (const row of mine) console.log(`  ${row.route.padEnd(14)} n=${String(row.count).padEnd(4)} p50 ${String(row.p50).padStart(6)} ms   p95 ${String(row.p95).padStart(6)} ms`);
  console.log(`  how: ${stage.how}`);
  console.log(`  resolution: ${stage.resolution}`);
  console.log('');
}
// Which logs each stage's samples came from: a log with none for a stage did not hold what it needs.
console.log('samples by log');
for (const file of files) {
  const name = path.basename(file);
  const mine = samples.filter((one) => one.log === name);
  const counts = STAGES.map((stage) => `${stage.id} ${mine.filter((one) => one.stage === stage.id).length}`).join(', ');
  console.log(`  ${path.basename(file, '.jsonl')} (${mine[0]?.route ?? 'no samples'}): ${counts}`);
}
console.log('');
if (args.includes('--samples')) for (const one of samples) console.log(`${one.stage}\t${one.route}\t${one.ms}\t${one.log}\tt=${one.t}`);
