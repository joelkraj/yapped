/**
 * Prepare a day by hand: the pair record, the topics, four games and tonight's stream plan.
 *
 *   pnpm day                      # today; the paid steps run when the producer's model is on (a key is set)
 *   pnpm day --free               # today, free steps only: no paid call
 *   pnpm day --model              # today, the paid steps asked for: stops first if the models budget is spent
 *   pnpm day --tomorrow           # the night before
 *   pnpm day --read-videos        # with the model, read the react part's videos too
 *   pnpm day --minutes 120        # the length of a new stream plan
 *
 * It prints the result as a sheet and keeps it in projects/_stream/prep/<day>.json, where Today reads it.
 * Each step that fails is one line; the rest still run. What was spent is the ledger's own count.
 */
import { budgetBlock } from '../src/budget/budget.js';
import { readVideoDep, sharpenDep } from '../src/stream/model-routes.js';
import { estimate, localDay, localTime, modelByDefault, prepareDay, prepFile, videoReadsOn, type PrepResult } from '../src/day.js';

const has = (flag: string) => process.argv.includes(`--${flag}`);
function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

const now = Date.now();
const today = localDay(now);
const day = has('tomorrow') ? new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : today;
const minutesArg = arg('minutes');
const minutes = minutesArg === undefined ? undefined : Number(minutesArg);
if (minutes !== undefined && (!Number.isFinite(minutes) || minutes < 60 || minutes > 300)) {
  console.error('--minutes is a number from 60 to 300.');
  process.exit(1);
}
if (has('free') && has('model')) {
  console.error('Say --free or --model, not both.');
  process.exit(1);
}

let model = has('model') ? true : has('free') ? false : await modelByDefault();
if (model) {
  const priced = estimate({ what: 'day' });
  console.log('With the model, this prep may cost:');
  for (const line of priced.lines) console.log(`  ${line}`);
  console.log(`  ${priced.budget}`);
  const spent = budgetBlock('models');
  if (spent && has('model')) {
    console.log(spent);
    console.log('Nothing was prepared. Run pnpm day --free for the free steps.');
    process.exit(1);
  }
  if (spent) {
    console.log(`${spent} The free steps run instead.`);
    model = false;
  }
}

const result: PrepResult = await prepareDay({ day, by: 'command', model, readVideos: model && (has('read-videos') || videoReadsOn()), now, ...(minutes ? { minutes: Math.round(minutes) } : {}) }, { sharpen: sharpenDep, readVideo: readVideoDep });

console.log(`Day ${result.day}: prepared ${localTime(Date.parse(result.at))} by command, ${result.model ? 'with the paid steps' : 'free steps only'}.`);
console.log('Steps:');
for (const step of result.steps) console.log(`  ${step.state.padEnd(7)} ${step.name.padEnd(11)} ${step.detail}`);
console.log(`Games: ${result.games ? result.games.line : 'none prepared (see the games step).'}`);
for (const line of result.games?.readiness?.lines.slice(1) ?? []) console.log(`  ${line}`);
if (result.stream) {
  console.log(`Stream: ${result.stream.line}`);
  for (const problem of result.stream.problems) console.log(`  ${problem}`);
  for (const line of result.stream.forecast?.lines ?? []) console.log(`  ${line}`);
} else console.log('Stream: no plan (see the stream step).');
console.log(`Pair: ${result.pair ? result.pair.line : 'not read (see the pair step).'}`);
console.log(`spent: ${result.spent.line}`);
console.log(`Written to ${prepFile(result.day)}`);
