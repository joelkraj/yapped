/**
 * Plan a day's stream by plain rules from the topics on file, and print it.
 *
 *   pnpm --filter @yapped/engine stream-plan                       # today's plan: made if there is none, else shown
 *   pnpm --filter @yapped/engine stream-plan --day 2026-12-10      # another day
 *   pnpm --filter @yapped/engine stream-plan --minutes 120         # plan it again at another length
 *   pnpm --filter @yapped/engine stream-plan --refresh             # bring it up to date, keeping your edits
 *   pnpm --filter @yapped/engine stream-plan --sheet               # print the whole run sheet
 *
 * It reads projects/_stream/topics/<day>.json (gather it first with `pnpm --filter @yapped/engine topics`),
 * the inbox, the day's batch of games and the pair's record, and writes projects/_stream/plans/<day>.json.
 * It costs nothing: no model, no request.
 */
import { isDay, localDay } from '../src/stream/candidates.js';
import { forecastOf } from '../src/stream/plan.js';
import { runSheet } from '../src/stream/sheet.js';
import { loadPlan, planFile, planForDay, refreshForDay, setMinutes, savePlan } from '../src/stream/store.js';

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

const known = new Set(['--day', '--minutes', '--sheet', '--refresh']);
const unknown = process.argv.slice(2).filter((one, i, all) => one.startsWith('--') && !known.has(one) && !(i > 0 && ['--day', '--minutes'].includes(all[i - 1]!)));
if (unknown.length) {
  console.error(`Not understood: ${unknown.join(' ')}. Use --day YYYY-MM-DD, --minutes N, --refresh, --sheet.`);
  process.exit(1);
}

const day = arg('day') ?? localDay(Date.now());
if (!isDay(day)) {
  console.error(`"${day}" is not a day. Write it like 2026-12-10.`);
  process.exit(1);
}
const minutes = arg('minutes') === undefined ? undefined : Number(arg('minutes'));
if (minutes !== undefined && (!Number.isFinite(minutes) || minutes < 60 || minutes > 300)) {
  console.error('A stream is planned at 60 to 300 minutes.');
  process.exit(1);
}

let plan = await loadPlan(day);
if (process.argv.includes('--refresh')) plan = await refreshForDay(day);
else if (!plan) plan = await planForDay(day, minutes === undefined ? {} : { minutes });
if (minutes !== undefined && plan.minutes !== minutes) plan = await savePlan(setMinutes(plan, minutes));

const forecastNow = forecastOf(plan);
if (process.argv.includes('--sheet')) {
  process.stdout.write(runSheet(plan, forecastNow));
} else {
  console.log(`${plan.title}: ${plan.minutes} minutes, rev ${plan.rev}.`);
  let at = 0;
  for (const segment of plan.segments) {
    const main = segment.plan.items.filter((item) => !item.backup);
    const backups = segment.plan.items.length - main.length;
    console.log(`  ${String(at).padStart(3)} min  ${segment.title} (${segment.minutes} min)${main.length ? `: ${main.length} item${main.length === 1 ? '' : 's'}${backups ? ` and ${backups} backup${backups === 1 ? '' : 's'}` : ''}` : ''}`);
    for (const item of main.slice(0, 3)) console.log(`           - ${item.title} (${item.source})`);
    at += segment.minutes;
  }
  for (const line of plan.problems) console.log(`Problem: ${line}`);
  if (plan.leftOut.length) console.log(`Left out: ${plan.leftOut.length} (run with --sheet to see why).`);
  for (const line of forecastNow.lines) console.log(line);
}
console.log(`Kept in ${planFile(day)}`);
