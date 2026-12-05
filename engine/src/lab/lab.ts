import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type {
  LabEntry,
  LabReveal,
  LabRun,
  LabScoreRequest,
  LabTurn,
  LabVariant,
  LeaderboardRow,
  Persona,
  Scenario,
} from '@yapped/shared';
import { repoRoot } from '../config.js';
import { buildSystemPrompt, getPersona, parseReply } from '../cohost/persona.js';
import { UserError } from '../http-util.js';
import { getLlm, type ChatMessage, type LlmProvider } from '../llm/llm.js';

const scenariosFile = path.join(repoRoot, 'lab', 'scenarios.json');
const runsDir = path.join(repoRoot, 'lab', 'runs');
const RUN_ID = /^[a-zA-Z0-9-]{1,60}$/;
const MODEL_ID = /^[a-zA-Z0-9._:/-]{3,100}$/;
const LABELS = ['A', 'B', 'C', 'D'];

/** What is kept on disk for each run. The mapping never goes to the studio until scoring. */
interface StoredRun {
  run: LabRun;
  mapping: Record<string, LabVariant>;
  scores?: LabScoreRequest;
}

export async function listScenarios(): Promise<Scenario[]> {
  return JSON.parse(await fsp.readFile(scenariosFile, 'utf8')) as Scenario[];
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
const average = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);

/** Play one scenario with one persona and model: the creator's lines are scripted, the replies are live. Exported for tests. */
export async function playScenario(llm: LlmProvider, persona: Persona, model: string, scenario: Scenario): Promise<Omit<LabEntry, 'label'>> {
  const messages: ChatMessage[] = [{ role: 'system', content: buildSystemPrompt(persona, scenario.setup) }];
  const turns: LabTurn[] = [];
  let cost: number | null = null;
  let unpriced = 0;
  let error: string | undefined;

  for (const creator of scenario.creatorLines) {
    messages.push({ role: 'user', content: creator });
    try {
      const result = await llm.complete(model, messages);
      messages.push({ role: 'assistant', content: result.text });
      const { emotion, text } = parseReply(result.text, persona);
      turns.push({ creator, emotion, text, firstTokenMs: result.firstTokenMs, totalMs: result.totalMs });
      // A reply with no price is counted apart, so a partial sum is never shown as the whole cost.
      if (result.costUsd !== null) cost = (cost ?? 0) + result.costUsd;
      else unpriced += 1;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      break;
    }
  }

  const spoken = turns.map((t) => t.text.toLowerCase()).join('\n');
  return {
    turns,
    stats: {
      avgFirstTokenMs: average(turns.map((t) => t.firstTokenMs)),
      avgTotalMs: average(turns.map((t) => t.totalMs)),
      avgWords: average(turns.map((t) => wordCount(t.text))),
      bannedHits: persona.bannedPhrases.filter((phrase) => spoken.includes(phrase.toLowerCase())),
      costUsd: cost,
      unpricedTurns: unpriced,
      error,
    },
  };
}

/** Run every variant through the scenario at once and hand them back under shuffled letters. */
export async function runLab(scenarioId: string, variants: LabVariant[]): Promise<LabRun> {
  const llm = getLlm();
  if (!llm) throw new UserError('No language-model key is set. Add OPENROUTER_API_KEY or FAL_KEY to the .env file and restart the engine.');
  if (!Array.isArray(variants) || variants.length < 1 || variants.length > LABELS.length) {
    throw new UserError(`Choose between 1 and ${LABELS.length} variants.`);
  }
  const scenario = (await listScenarios()).find((s) => s.id === scenarioId);
  if (!scenario) throw new UserError('Unknown scenario.', 404);
  for (const v of variants) {
    if (!MODEL_ID.test(v?.model ?? '')) throw new UserError(`"${v?.model}" is not a valid model id.`);
  }

  const results = await Promise.all(
    variants.map(async (variant) => ({
      variant,
      entry: await playScenario(llm, await getPersona(variant.personaId), variant.model, scenario),
    })),
  );

  // Shuffle so position on screen says nothing about which variant it is.
  for (let i = results.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [results[i], results[j]] = [results[j]!, results[i]!];
  }

  const createdAt = new Date().toISOString();
  const runId = `${createdAt.slice(0, 19).replace(/[:T]/g, '-')}-${randomBytes(3).toString('hex')}`;
  const mapping: Record<string, LabVariant> = {};
  const entries: LabEntry[] = results.map((r, i) => {
    mapping[LABELS[i]!] = r.variant;
    return { label: LABELS[i]!, ...r.entry };
  });
  const stored: StoredRun = { run: { runId, scenarioId, createdAt, entries }, mapping };
  await fsp.mkdir(runsDir, { recursive: true });
  await fsp.writeFile(path.join(runsDir, `${runId}.json`), JSON.stringify(stored, null, 2));
  return stored.run;
}

/** Record the scores for a run, then reveal which variant was behind each letter. */
export async function scoreRun(runId: string, req: LabScoreRequest): Promise<LabReveal> {
  if (!RUN_ID.test(runId)) throw new UserError('Unknown run.', 404);
  const file = path.join(runsDir, `${runId}.json`);
  const stored = JSON.parse(await fsp.readFile(file, 'utf8').catch(() => 'null')) as StoredRun | null;
  if (!stored) throw new UserError('Unknown run.', 404);

  const labels = stored.run.entries.map((e) => e.label);
  const scores: LabScoreRequest['scores'] = {};
  for (const label of labels) {
    const s = req?.scores?.[label];
    if (!s || typeof s.funny !== 'number' || s.funny < 0 || s.funny > 3) {
      throw new UserError(`Give ${label} a funny score from 0 to 3.`);
    }
    scores[label] = { funny: Math.round(s.funny), pushedBack: !!s.pushedBack, inCharacter: !!s.inCharacter };
  }
  const favourite = req.favourite && labels.includes(req.favourite) ? req.favourite : null;

  stored.scores = { scores, favourite };
  await fsp.writeFile(file, JSON.stringify(stored, null, 2));
  return { runId, mapping: stored.mapping };
}

/** Add up every scored run, per persona and model. */
export async function leaderboard(): Promise<LeaderboardRow[]> {
  const files = (await fsp.readdir(runsDir).catch(() => [])).filter((f) => f.endsWith('.json'));
  const totals = new Map<
    string,
    { variant: LabVariant; runs: number; wins: number; funny: number; pushed: number; inChar: number; firstMs: number; cost: number; costed: number }
  >();

  for (const file of files) {
    const stored = JSON.parse(await fsp.readFile(path.join(runsDir, file), 'utf8')) as StoredRun;
    if (!stored.scores) continue;
    for (const entry of stored.run.entries) {
      const variant = stored.mapping[entry.label];
      const score = stored.scores.scores[entry.label];
      if (!variant || !score) continue;
      const key = `${variant.personaId}|${variant.model}`;
      const t = totals.get(key) ?? { variant, runs: 0, wins: 0, funny: 0, pushed: 0, inChar: 0, firstMs: 0, cost: 0, costed: 0 };
      t.runs += 1;
      t.wins += stored.scores.favourite === entry.label ? 1 : 0;
      t.funny += score.funny;
      t.pushed += score.pushedBack ? 1 : 0;
      t.inChar += score.inCharacter ? 1 : 0;
      t.firstMs += entry.stats.avgFirstTokenMs;
      // Only fully priced runs go into the average: a part-priced one would pull it down.
      if (entry.stats.costUsd !== null && !entry.stats.unpricedTurns) {
        t.cost += entry.stats.costUsd;
        t.costed += 1;
      }
      totals.set(key, t);
    }
  }

  return [...totals.values()]
    .map((t) => ({
      personaId: t.variant.personaId,
      model: t.variant.model,
      runs: t.runs,
      wins: t.wins,
      avgFunny: t.funny / t.runs,
      pushbackRate: t.pushed / t.runs,
      inCharacterRate: t.inChar / t.runs,
      avgFirstTokenMs: t.firstMs / t.runs,
      avgCostUsd: t.costed ? t.cost / t.costed : null,
    }))
    .sort((a, b) => b.avgFunny - a.avgFunny || b.wins - a.wins);
}
