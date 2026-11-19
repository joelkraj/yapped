/**
 * What is trending this week, as the planner will see it. `--look` searches again even if what is on
 * file is fresh; `--plan [n]` also shows the games the planner would make of it (nothing is written).
 */
import { getChannel } from '../src/channels.js';
import { pickThemes } from '../src/plan.js';
import { currentTrends, findTrends, trendLines } from '../src/trends.js';

const args = process.argv.slice(2);
const { at, trends } = await currentTrends(Date.now(), findTrends, args.includes('--look'));
console.log(`Looked ${at}. ${trends.length} topics.\n${trendLines(trends)}`);
if (args.includes('--plan')) {
  const count = Number(args[args.indexOf('--plan') + 1]) || 5;
  for (const pick of await pickThemes(await getChannel(undefined), count)) console.log(`\n${pick.format}${pick.secret ? ' (mystery)' : ''}: ${pick.theme}\n  ${pick.why}${pick.notes ? `\n  rides: ${pick.notes.slice(0, 90)}…` : ''}`);
}
