/**
 * Quick check of the cohost pipeline from the command line: plays one
 * scenario with one or more models and prints the conversation.
 * This makes real, billed model calls.
 *
 *   pnpm --filter @yapped/engine lab-smoke agree-bait anthropic/claude-sonnet-5.5 openai/gpt-6.1-sol
 */
import { listPersonas } from '../src/cohost/persona.js';
import { listScenarios, runLab } from '../src/lab/lab.js';

const [scenarioId = 'agree-bait', ...models] = process.argv.slice(2);
const persona = (await listPersonas())[0];
if (!persona) throw new Error('No personas found.');
const scenario = (await listScenarios()).find((s) => s.id === scenarioId);
if (!scenario) throw new Error(`No scenario called ${scenarioId}.`);

const variants = (models.length ? models : [persona.model]).map((model) => ({ personaId: persona.id, model }));
console.log(`Scenario: ${scenario.title}\nTests: ${scenario.whatItTests}\n`);
const run = await runLab(scenario.id, variants);

for (const entry of run.entries) {
  console.log(`--- ${entry.label} ---`);
  for (const turn of entry.turns) {
    console.log(`  YOU:    ${turn.creator}`);
    console.log(`  COHOST: [${turn.emotion}] ${turn.text}   (${Math.round(turn.firstTokenMs)} ms to first word)`);
  }
  const s = entry.stats;
  if (s.error) console.log(`  ERROR: ${s.error}`);
  console.log(
    `  avg ${Math.round(s.avgFirstTokenMs)} ms to first word, ${s.avgWords.toFixed(0)} words/reply, ` +
      `cost ${s.costUsd === null ? 'unknown' : '$' + s.costUsd.toFixed(4)}, banned phrases: ${s.bannedHits.join(', ') || 'none'}\n`,
  );
}
console.log(`(Which model is which letter is saved in lab/runs/${run.runId}.json)`);
