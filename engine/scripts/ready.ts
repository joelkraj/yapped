/**
 * Is tonight ready? One command, in plain lines, read only:
 *
 *   pnpm ready
 *
 * First where it runs from: the folder, the projects folder, and whether a .env was found there (never a
 * value from it). Then the setup check (scripts/check-setup.ts), today's prep, today's games (how many are
 * ready, which give no rule-built Short, and how many unplayed decks each kind has left), tonight's stream
 * plan (its problems, what was left out, the voice forecast against the budget), the OBS collection and
 * the watch page, the pair record, Restream's sign-in, the publish keeper, what costs money today, and
 * which keys are missing, by name only.
 *
 * It ends with two answers, "Tonight can be recorded" and "Tonight can be streamed", and exits 1 when
 * anything blocks either. It spends nothing and sends nothing anywhere: the setup check runs ffmpeg and
 * Python's import check on this computer, the rest reads files.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PreparedBatch } from '@yapped/shared';
import type { PaidStep, PrepStatus } from '../src/day.js';
import type { Readiness, Stock } from '../src/production/showrunner.js';
import type { Forecast } from '../src/stream/forecast.js';
import type { StreamPlan } from '../src/stream/plan.js';
import type { SetupReport } from './check-setup.js';

/** ok: a pass. warn: worth a look. problem: wrong, but tonight can go on. gap: something named that is missing. block: tonight cannot go on. */
export type ReadyLevel = 'ok' | 'warn' | 'problem' | 'gap' | 'block';
/** What a block stops: recording the games, going live, or both. */
export type Stops = 'record' | 'stream' | 'both';

export interface ReadyLine {
  level: ReadyLevel;
  text: string;
  stops?: Stops;
}

export interface ReadySection {
  title: string;
  lines: ReadyLine[];
}

export interface ReadyInput {
  /** whereLines() from config.ts: the folder, the projects folder, and whether a .env was found. */
  where: string[];
  setup: SetupReport;
  day: string;
  prep: PrepStatus | null;
  batch: PreparedBatch | null;
  readiness: Readiness | null;
  stock: Stock | null;
  plan: StreamPlan | null;
  /** The plan's voice forecast as it stands now (the budget left today and this month). */
  forecast: Forecast | null;
  /** The voice rate, dollars an hour, for the games' minutes. */
  voiceRate: number;
  /** The pair record in one line, or why it could not be read. */
  pair: { ok: true; line: string } | { ok: false; why: string };
  restream: { configured: boolean; connected: boolean };
  keeper: { state: string; line: string };
  paid: PaidStep[];
  /** Whether a setting is set (never its value). */
  isSet: (key: string) => boolean;
}

export interface ReadyReport {
  sections: ReadySection[];
  record: { ok: boolean; why: string[] };
  stream: { ok: boolean; why: string[] };
  exitCode: 0 | 1;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const money = (usd: number) => `$${usd.toFixed(2)}`;

/** The keys and settings this studio reads, each with what it is for. Only whether each is set is ever said. */
export const KEYS: { names: string[]; what: string; needed?: Stops }[] = [
  { names: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], what: "Gremlin's live voice (Gemini Live), the topic search and video reads", needed: 'both' },
  { names: ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY'], what: "the edit's reader, the words for each Short, the producer's model and sharpening" },
  { names: ['FAL_KEY'], what: 'the reader voice and Grok' },
  { names: ['OPENAI_API_KEY'], what: 'OpenAI realtime (optional)' },
  { names: ['ELEVENLABS_API_KEY'], what: 'the chain voice' },
  { names: ['UPLOAD_POST_API_KEY'], what: 'posting Shorts (the keeper and autopilot)' },
  { names: ['UPLOAD_POST_PROFILE'], what: 'the Upload-Post profile to post to' },
  { names: ['YAPPED_CREATOR'], what: 'your name in the pair record and its lines' },
  { names: ['YAPPED_PHONE_HOST'], what: 'the phone address' },
  { names: ['RESTREAM_CLIENT_ID'], what: 'reading stream chat through Restream' },
  { names: ['RESTREAM_CLIENT_SECRET'], what: 'reading stream chat through Restream' },
  { names: ['OBS_WEBSOCKET_PASSWORD'], what: 'the studio switching OBS scenes (with YAPPED_OBS=on); OBS by hand works without it' },
  { names: ['YOUTUBE_API_KEY'], what: "each planned video's length and whether it may be embedded (free quota)" },
];

/** Everything the report says, from what was gathered. Pure, so a test can hand it any state. */
export function readyReport(input: ReadyInput): ReadyReport {
  const sections: ReadySection[] = [];
  const section = (title: string) => {
    const lines: ReadyLine[] = [];
    sections.push({ title, lines });
    return (level: ReadyLevel, text: string, stops?: Stops) => lines.push({ level, text, ...(stops ? { stops } : {}) });
  };

  // ---- Where ----
  const where = section('Where this runs');
  for (const line of input.where) where(line.startsWith('.env: not found') ? 'warn' : 'ok', line);

  // ---- The setup check ----
  const setup = section('Setup (pnpm --filter @yapped/engine check-setup)');
  const label = (l: string) => input.setup.lines.find((one) => one.label === l);
  const STOPS: Record<string, Stops> = { ffmpeg: 'record', 'OBS scene collection': 'stream', 'OBS React scene': 'stream', 'Watch page': 'stream' };
  for (const line of input.setup.lines) {
    if (line.label === 'Restream') continue; // said once, below, as a named gap
    if (line.label === 'Gemini realtime') continue; // said with the keys, below
    const stops = STOPS[line.label];
    const level: ReadyLevel = line.state === 'ok' ? 'ok' : line.state === 'missing' && stops ? 'block' : line.state === 'missing' ? 'gap' : 'warn';
    setup(level, `${line.label}: ${line.detail}${line.fix && line.state !== 'ok' ? ` ${line.fix}` : ''}`, level === 'block' ? stops : undefined);
  }
  if (!label('OBS React scene') && label('OBS scene collection')?.state === 'ok') setup('warn', 'Whether the OBS collection has the React scene was not checked.');

  // ---- Today's prep ----
  const prep = section(`Today, ${input.day}`);
  if (!input.prep) prep('warn', "Today's prep could not be read.");
  else if (input.prep.state === 'prepared') prep(input.prep.steps.some((s) => s.state === 'failed') ? 'warn' : 'ok', input.prep.line);
  else prep('warn', `${input.prep.line} Run pnpm day, or press Prepare today on Today.`);

  // ---- The games ----
  const games = section("Today's games (to record)");
  let gameMinutes = 0;
  if (!input.batch) games('block', `No games are prepared for ${input.day}. Run pnpm day (or Prepare today on Today).`, 'record');
  else {
    const r = input.readiness;
    const ready = r ? r.ready : input.batch.challenges.length;
    const of = input.batch.challenges.length;
    gameMinutes = input.batch.challenges.reduce((sum, c) => sum + (Number.isFinite(c.minutes) ? c.minutes : 0), 0);
    if (!of) games('block', `The batch for ${input.day} has no games in it. Run pnpm day again.`, 'record');
    else if (!r) games('warn', `${plural(of, 'game')} prepared; whether each is ready could not be read.`);
    else {
      games(ready ? 'ok' : 'block', `Ready to record: ${ready} of ${of}.`, ready ? undefined : 'record');
      if (of < 4) games('warn', `${plural(of, 'game')} prepared, not four.`);
      for (const c of r.challenges) {
        const why = [!c.ready ? `not ready${c.blocked.length ? `: ${c.blocked.join('; ')}` : ''}` : '', c.ruleBuiltShort ? '' : 'gives no rule-built Short'].filter(Boolean).join(', ');
        games(why ? 'warn' : 'ok', `${c.title}${why ? `: ${why}` : ''}.`);
      }
    }
  }
  if (input.stock) {
    for (const kind of input.stock.kinds) {
      if (kind.unplayed > 0) games('ok', `${kind.word}: ${plural(kind.unplayed, 'unplayed deck')}, ${plural(kind.daysLeftAtTwoADay, 'day')} left at two a day.`);
      else games('problem', `${kind.word}: no unplayed deck left. Replays only until the producer's model drafts new ones.`);
    }
  } else games('warn', 'The deck stock could not be counted.');

  // ---- The stream ----
  const stream = section("Tonight's stream");
  if (!input.plan) stream('block', `There is no stream plan for ${input.day}. Run pnpm day (or Prepare today on Today).`, 'stream');
  else {
    const plan = input.plan;
    stream('ok', `${plan.title}: ${plural(plan.minutes, 'minute')} in ${plural(plan.segments.length, 'part')}, made by ${plan.madeBy === 'rules' ? 'the rules' : 'the rules and the model'}.`);
    for (const problem of plan.problems) stream('warn', problem);
    if (plan.leftOut.length) stream('ok', `${plural(plan.leftOut.length, 'thing')} left out (listed on Today under "Left out, and why").`);
    const gameParts = plan.segments.filter((s) => s.game || s.kind === 'challenge').length;
    if (gameParts > 1) stream('warn', `${plural(gameParts, 'game')} in tonight's plan: how the edit cuts a show recording with several games has not been seen on a real recording. One is safer.`);
    const f = input.forecast;
    if (!f) stream('warn', 'The voice forecast could not be made.');
    else {
      // (The forecast's problem lines each name what the plan needs and what is left: "This plan needs about ...".)
      const over = (line: string) => !f.fits && line.startsWith('This plan needs about');
      for (const line of f.lines) over(line) ? stream('block', line, 'stream') : stream('ok', line);
      if (!f.fits && !f.lines.some(over)) stream('block', `The plan needs about ${money(f.usd)} of live voice and does not fit what is left.`, 'stream');
    }
  }
  if (!input.restream.configured || !input.restream.connected) stream('gap', `Chat will not be read: ${!input.restream.configured ? 'there are no Restream app keys (RESTREAM_CLIENT_ID, RESTREAM_CLIENT_SECRET)' : 'not signed in to Restream'}. The stream goes out without Gremlin reading chat.`);
  else stream('ok', 'Restream: signed in; chat will be read.');

  // ---- The pair ----
  const pair = section('The pair record');
  pair(input.pair.ok ? 'ok' : 'warn', input.pair.ok ? input.pair.line : `The pair record could not be read: ${input.pair.why}`);

  // ---- Posting ----
  const posting = section('Posting');
  const KEEPER: Record<string, ReadyLevel> = { on: 'ok', off: 'warn', 'no-key': 'gap', unchecked: 'warn', refused: 'problem' };
  const word = input.keeper.state === 'unchecked' ? 'waiting for the account check' : input.keeper.state;
  posting(KEEPER[input.keeper.state] ?? 'warn', `Keeper ${word}: ${input.keeper.line}`);

  // ---- Money ----
  const cost = section('What it costs');
  const leftToday = input.forecast ? leftOf(input.forecast) : null;
  if (gameMinutes > 0) {
    const gamesUsd = Math.round((gameMinutes / 60) * input.voiceRate * 100) / 100;
    const streamUsd = input.forecast?.usd ?? 0;
    const both = Math.round((gamesUsd + streamUsd) * 100) / 100;
    cost('ok', `Recording the games: about ${gameMinutes} minutes with Gremlin, about ${money(gamesUsd)} of live voice.`);
    if (input.forecast) {
      const fits = leftToday === null || both <= leftToday;
      cost(fits ? 'ok' : 'warn', `The games and the stream together: about ${money(both)} of live voice${leftToday === null ? '' : `, ${money(leftToday)} left today`}${fits ? '.' : '. Gremlin would sit out before the end of the stream: record fewer games today or raise YAPPED_BUDGET_VOICE_DAY.'}`);
    }
  }
  for (const line of input.setup.lines.filter((l) => l.label.startsWith('Budget: ') && l.state !== 'ok')) cost('warn', `${line.label.slice(8)}: ${line.detail}${line.fix ? ` ${line.fix}` : ''}`);
  for (const step of input.paid) {
    if (!step.on && step.keyPresent) continue;
    const guess = step.estimate.replace(/\s*\(?not measured\)?/, '').trim();
    const estimate = step.known ? step.estimate : `not measured${guess ? ` (a guess: ${guess})` : ''}`;
    cost(step.keyPresent ? 'ok' : 'gap', `${step.step}: ${estimate}. ${step.when} ${step.keyPresent ? 'Key set.' : `No key on this computer: ${step.fallback}`}`);
  }

  // ---- Keys ----
  const keys = section('Keys (names only, never values)');
  const set: string[] = [];
  for (const key of KEYS) {
    const present = key.names.filter((name) => input.isSet(name));
    if (present.length) set.push(...present);
    else keys(key.needed ? 'block' : 'gap', `Missing ${key.names.join(' or ')}: ${key.what}.`, key.needed);
  }
  if (set.length) keys('ok', `Set: ${set.join(', ')}.`);

  // ---- The answers ----
  const all = sections.flatMap((s) => s.lines);
  const blocking = (which: 'record' | 'stream') => all.filter((l) => l.level === 'block' && (l.stops === which || l.stops === 'both')).map((l) => l.text);
  const record = blocking('record');
  const live = blocking('stream');
  return { sections, record: { ok: record.length === 0, why: record }, stream: { ok: live.length === 0, why: live }, exitCode: record.length || live.length ? 1 : 0 };
}

/** What is left of today's voice budget, from the forecast's own line, or null for no daily limit. */
function leftOf(f: Forecast): number | null {
  const line = f.lines.find((l) => l.startsWith('Voice budget left:'));
  const found = line?.match(/\$(\d+(?:\.\d+)?) today/);
  return found ? Number(found[1]) : null;
}

const MARK: Record<ReadyLevel, string> = { ok: 'ok     ', warn: 'warn   ', problem: 'PROBLEM', gap: 'GAP    ', block: 'BLOCKS ' };

/** The report in words. */
export function describeReady(report: ReadyReport): string[] {
  // Where it runs from comes first, as it is: which checkout, which projects folder, and whether a .env is there.
  const out: string[] = [...(report.sections[0]?.lines ?? []).map((line) => line.text), ''];
  for (const s of report.sections.slice(1)) {
    out.push(s.title);
    for (const line of s.lines) out.push(`  [${MARK[line.level]}] ${line.text}`);
    out.push('');
  }
  const answer = (what: string, a: { ok: boolean; why: string[] }) => (a.ok ? `${what}: yes.` : `${what}: no. ${a.why.join(' ')}`);
  out.push(answer('Tonight can be recorded', report.record));
  out.push(answer('Tonight can be streamed', report.stream));
  out.push('', 'Read only: nothing was sent anywhere and nothing was spent. The first real steps are in docs/studio/first-contact.md.');
  return out;
}

/** Gather everything from this computer. Reads files and runs the setup check; spends nothing. */
export async function gather(now = Date.now()): Promise<ReadyInput> {
  const [{ whereLines, projectsDir, repoRoot }, { env }, setupMod, day, showrunner, research, store, plan, forecastMod, keeper, restream] = await Promise.all([
    import('../src/config.js'),
    import('../src/env.js'),
    import('./check-setup.js'),
    import('../src/day.js'),
    import('../src/production/showrunner.js'),
    import('../src/production/research.js'),
    import('../src/stream/store.js'),
    import('../src/stream/plan.js'),
    import('../src/stream/forecast.js'),
    import('../src/publish/keeper.js'),
    import('../src/live/restream.js'),
  ]);
  const today = day.localDay(now);
  const setup = await setupMod.checkSetup(setupMod.realDeps());
  const prep = await day.prepStatus(today, { now }).catch(() => null);
  const batch = (await showrunner.listBatches().catch(() => [])).find((one) => one.day === today) ?? null;
  const gathered = await research.gatherResearch({ now, projects: projectsDir, repo: repoRoot, trends: async () => null, pair: false }).catch(() => null);
  const kept = await store.loadPlan(today, projectsDir).catch(() => null);
  const pair = await (async () => {
    try {
      const { pairFacts } = await import('../src/cohost/pair-store.js');
      const { recordLine } = await import('../src/cohost/pair.js');
      return { ok: true as const, line: recordLine(await pairFacts()) };
    } catch (err) {
      return { ok: false as const, why: err instanceof Error ? err.message : String(err) };
    }
  })();
  const status = await restream.restreamStatus(now).catch(() => ({ configured: false, connected: false }));
  const line = keeper.keeperLine();
  return {
    where: whereLines(),
    setup,
    day: today,
    prep,
    batch,
    readiness: batch && gathered ? showrunner.readiness(batch, gathered) : null,
    stock: gathered ? showrunner.stock(gathered) : null,
    plan: kept,
    forecast: kept ? plan.forecastOf(kept, {}, now) : null,
    voiceRate: forecastMod.voiceRate(),
    pair,
    restream: { configured: status.configured, connected: status.connected },
    keeper: { state: line.state, line: line.line },
    paid: day.paidSteps(),
    isSet: (key) => !!env(key)?.trim(),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const report = readyReport(await gather());
    console.log(process.argv.includes('--json') ? JSON.stringify(report, null, 2) : describeReady(report).join('\n'));
    process.exit(report.exitCode);
  } catch (err) {
    console.error(`pnpm ready could not finish: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
