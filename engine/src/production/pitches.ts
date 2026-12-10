import fsp from 'node:fs/promises';
import path from 'node:path';
import type { GameFormat } from '@yapped/shared';
import { getChannel } from '../channels.js';
import { projectsDir } from '../config.js';
import { interestLines, loadInterests, matchDeck, mergeLearned, saveInterests, type InterestFile } from '../creator/interests.js';
import { listDecks } from '../game/decks.js';
import { UserError } from '../http-util.js';
import { getLlm } from '../llm/llm.js';
import { FORMATS, KINDS, PICK, researchFile } from '../plan.js';
import { currentTrends, trendFor, trendLines, trendNotes, type Trend } from '../trends.js';

/**
 * The morning pitch (Joel, 2026-12-09): the producer pitches about twenty games, Joel ticks the ones he
 * likes, as many as he wants or none, and only those are written. He needs four a day: when fewer than
 * four are liked, the producer pitches again, without the ones already shown. What he picks and passes
 * on goes into the interest memory, so tomorrow's pitches know him a little better.
 */

export const PITCH_COUNT = 20;
export const MORE_COUNT = 10;
/** Games a day: liked pitches below this bring another round. */
export const MINIMUM = 4;

export type PitchState = 'open' | 'liked' | 'passed' | 'building' | 'built' | 'failed';

export interface Pitch {
  id: string;
  round: number;
  format: GameFormat;
  theme: string;
  secret?: boolean;
  /** The topic of the week it rides, in its own words. */
  trend?: string;
  /** What the deck writer needs to know about that topic. */
  notes?: string;
  /** Said to Joel: why people would argue about it. */
  why: string;
  /** The interest of his it touches, when it touches one. */
  interest?: string;
  state: PitchState;
  deckId?: string;
  problem?: string;
}

export interface PitchDay {
  v: 1;
  day: string;
  createdAt: string;
  updatedAt: string;
  pitches: Pitch[];
  /** What the producer is doing now, said to Joel; null when idle. */
  working: string | null;
}

const folder = (projects = projectsDir) => path.join(projects, '_production', 'pitches');
const fileOf = (day: string, projects = projectsDir) => path.join(folder(projects), `${day}.json`);

export async function readPitches(day: string, projects = projectsDir): Promise<PitchDay | null> {
  try {
    return JSON.parse(await fsp.readFile(fileOf(day, projects), 'utf8')) as PitchDay;
  } catch {
    return null;
  }
}

async function savePitches(file: PitchDay, projects = projectsDir): Promise<void> {
  await fsp.mkdir(folder(projects), { recursive: true });
  file.updatedAt = new Date().toISOString();
  const part = `${fileOf(file.day, projects)}.${process.pid}.part`;
  await fsp.writeFile(part, JSON.stringify(file, null, 2));
  await fsp.rename(part, fileOf(file.day, projects));
}

/** The last fortnight's pitch days, newest first. */
export async function recentPitches(projects = projectsDir, days = 14): Promise<PitchDay[]> {
  const names = (await fsp.readdir(folder(projects)).catch(() => [] as string[])).filter((n) => /^\d{4}-\d\d-\d\d\.json$/.test(n)).sort().reverse().slice(0, days);
  const out: PitchDay[] = [];
  for (const name of names) {
    const one = await readPitches(name.slice(0, -5), projects);
    if (one) out.push(one);
  }
  return out;
}

/** Decks Joel picked from a pitch and that were written: they lead the day until they are played. */
export async function pickedDecks(projects = projectsDir): Promise<Set<string>> {
  const out = new Set<string>();
  for (const day of await recentPitches(projects)) for (const p of day.pitches) if (p.state === 'built' && p.deckId) out.add(p.deckId);
  return out;
}

/**
 * Picks written but not played yet, oldest pitch day first: a deck counts as played once a session folder
 * holds it (research.ts pastGame reads the same deck/ folder).
 */
export async function waitingPicks(projects = projectsDir): Promise<{ deckId: string; theme: string; day: string }[]> {
  const played = new Set<string>();
  for (const name of await fsp.readdir(projects).catch(() => [] as string[])) {
    if (!/^\d{4}-\d\d-\d\d-\d\d-\d\d-\d\d-[0-9a-f]{6}$/.test(name)) continue;
    for (const f of await fsp.readdir(path.join(projects, name, 'deck')).catch(() => [] as string[])) if (f.endsWith('.json')) played.add(f.slice(0, -5));
  }
  const out: { deckId: string; theme: string; day: string }[] = [];
  const seen = new Set<string>();
  for (const day of [...(await recentPitches(projects))].sort((a, b) => a.day.localeCompare(b.day)))
    for (const p of day.pitches)
      if (p.state === 'built' && p.deckId && !played.has(p.deckId) && !seen.has(p.deckId)) {
        seen.add(p.deckId);
        out.push({ deckId: p.deckId, theme: p.theme, day: day.day });
      }
  return out;
}

const PITCH_EXTRA = `

THIS IS A PITCH LIST. The creator reads it over coffee and ticks the games he wants to play today; only those are written. So:
- Give a wide spread: different formats, different worlds, some riding this week's topics, some evergreen, and a few wildcards he would not expect.
- WHAT THE CREATOR IS INTO is given: he argues best about what he actually knows and loves, so about half the pitches should sit inside his interests, each a different one, and every one must still pass the stranger test (a stranger scrolling past takes a side). Never pitch anything marked NOT. An untried interest is worth one pitch to find out. Name the interest a pitch rides in "interest".
- WHAT HE PICKED AND PASSED ON lately is given: learn from it. More like what he picked; less like what he passed on, without dropping a whole field on one pass.
- Never pitch a theme already pitched today, or one the channel already has.`;

export interface PitchDeps {
  projects?: string;
  /** The model's reply (a test hands its own). */
  ask?: (system: string, user: string) => Promise<string>;
  now?: number;
  /** This week's topics and the decks on hand (a test hands its own; read from this computer by default). */
  trends?: Trend[];
  decks?: { format: string; title: string }[];
}

async function askModel(system: string, user: string): Promise<string> {
  const llm = getLlm();
  if (!llm) throw new UserError('Pitching games needs a language-model key (FAL_KEY or OPENROUTER_API_KEY) in the .env file.');
  const reply = await llm.complete(process.env.YAPPED_PLAN_MODEL ?? 'anthropic/claude-sonnet-5.5', [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]);
  return reply.text;
}

/** Ask the producer for `count` pitches, none of them a theme already shown today. */
export async function pitchIdeas(day: PitchDay | null, count: number, deps: PitchDeps = {}): Promise<Omit<Pitch, 'id' | 'round' | 'state'>[]> {
  const projects = deps.projects ?? projectsDir;
  const now = deps.now ?? Date.now();
  const channel = deps.ask ? null : await getChannel(undefined).catch(() => null);
  const formats = FORMATS.filter((f) => !channel?.formats?.length || channel.formats.includes(f));
  const [decks, interests, recent, research, trends] = await Promise.all([
    deps.decks ? Promise.resolve(deps.decks) : listDecks().catch(() => []),
    loadInterests(projects),
    recentPitches(projects, 10),
    deps.ask ? Promise.resolve('') : fsp.readFile(researchFile, 'utf8').then((t) => t.slice(0, 5000), () => ''),
    deps.trends ? Promise.resolve(deps.trends) : currentTrends(now).then((t) => t.trends, () => [] as Trend[]),
  ]);
  const picked = recent.flatMap((d) => d.pitches.filter((p) => p.state === 'liked' || p.state === 'built' || p.state === 'building').map((p) => `- picked: ${p.theme} (${p.format})`)).slice(0, 25);
  const passed = recent.flatMap((d) => d.pitches.filter((p) => p.state === 'passed').map((p) => `- passed: ${p.theme} (${p.format})`)).slice(0, 25);
  const shown = (day?.pitches ?? []).map((p) => `- ${p.theme}`);
  const user = [
    `Formats offered:\n${formats.map((f) => `- ${f}. ${KINDS[f]}`).join('\n')}`,
    `Games the channel already has:\n${decks.map((d) => `- ${d.format}: ${d.title}`).join('\n') || '- none'}`,
    trends.length ? `This week's topics (looked up, newer than you know; trust the names given):\n${trendLines(trends)}` : '',
    `WHAT THE CREATOR IS INTO:\n${interestLines(interests, now).join('\n') || '- nothing on file yet'}`,
    picked.length || passed.length ? `WHAT HE PICKED AND PASSED ON lately:\n${[...picked, ...passed].join('\n')}` : '',
    shown.length ? `Already pitched today (never again):\n${shown.join('\n')}` : '',
    research ? `Research notes on other channels:\n${research}` : '',
    `Pitch ${count} games. Reply with JSON only: {"ideas":[{"format":"...","theme":"two to four words","trend":"the topic it rides, if any","interest":"the interest of his it rides, if any","secret":false,"why":"under 12 words, said to the creator"}]}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const text = await (deps.ask ?? askModel)(PICK + PITCH_EXTRA, user);
  let parsed: { ideas?: Record<string, unknown>[] };
  try {
    parsed = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? '') as typeof parsed;
  } catch {
    throw new UserError('The producer did not come back with pitches. Try again.', 502);
  }
  const seen = new Set([...(day?.pitches ?? []).map((p) => p.theme.toLowerCase()), ...decks.map((d) => d.title.toLowerCase())]);
  const out: Omit<Pitch, 'id' | 'round' | 'state'>[] = [];
  for (const idea of parsed.ideas ?? []) {
    const theme = String(idea.theme ?? '').trim().slice(0, 60);
    const format = idea.format as GameFormat;
    if (!theme || !formats.includes(format) || seen.has(theme.toLowerCase())) continue;
    seen.add(theme.toLowerCase());
    const trend = trendFor(trends, idea.trend);
    const interest = String(idea.interest ?? '').trim().slice(0, 60);
    out.push({
      format,
      theme,
      why: String(idea.why ?? '').trim().slice(0, 120),
      ...(format === 'blind-auction' && idea.secret === true ? { secret: true } : {}),
      ...(trend ? { trend: trend.topic, notes: trendNotes(trend) } : {}),
      ...(interest ? { interest } : {}),
    });
    if (out.length >= count) break;
  }
  return out;
}

const newId = () => Math.random().toString(36).slice(2, 8);

/** Today's pitches: made the first time, kept after (`fresh` throws the open ones away and pitches anew). */
export async function pitchDay(day: string, deps: PitchDeps & { fresh?: boolean } = {}): Promise<PitchDay> {
  const projects = deps.projects ?? projectsDir;
  const kept = await readPitches(day, projects);
  if (kept && !deps.fresh) return kept;
  const at = new Date(deps.now ?? Date.now()).toISOString();
  const file: PitchDay = kept ? { ...kept, pitches: kept.pitches.filter((p) => p.state !== 'open') } : { v: 1, day, createdAt: at, updatedAt: at, pitches: [], working: null };
  const round = Math.max(0, ...file.pitches.map((p) => p.round)) + 1;
  const ideas = await pitchIdeas(file, PITCH_COUNT, deps);
  file.pitches.push(...ideas.map((idea) => ({ ...idea, id: newId(), round, state: 'open' as const })));
  await savePitches(file, projects);
  return file;
}

const wanted = (p: Pitch) => p.state === 'liked' || p.state === 'building' || p.state === 'built';

/**
 * What Joel's picks and passes say about him, into the interest memory. A pick counts as interest shown
 * in what the pitch rides; a pass only lowers a little what it rides (one pass is not a dislike).
 */
export function learnFromPicks(file: InterestFile, liked: Pitch[], passed: Pitch[], at: string): void {
  const ofPitch = (p: Pitch) => matchDeck({ title: [p.theme, p.interest ?? '', p.trend ?? ''].join(' '), items: [] }, file.interests).filter((m) => m.row.kind !== 'dislike');
  mergeLearned(
    file,
    liked.map((p) => ({ topic: ofPitch(p)[0]?.row.topic ?? p.interest ?? p.theme, kind: 'observed', said: `Picked the pitch "${p.theme}" (${p.format}).`, category: 'From pitches' })),
    at,
    `pitch-${at.slice(0, 10)}`,
  );
  for (const p of passed) {
    const hit = ofPitch(p)[0];
    if (!hit) continue;
    hit.row.confidence = Math.max(0.1, Math.round((hit.row.confidence - 0.05) * 100) / 100);
    hit.row.evidence = [...hit.row.evidence, { at, said: `Passed on the pitch "${p.theme}" (${p.format}).` }].slice(-5);
  }
  file.updatedAt = at;
}

export interface ChooseDeps extends PitchDeps {
  /** Write one deck (the real deck writer by default). */
  build?: (p: Pitch) => Promise<{ id: string }>;
  /** Once the picks are written: put them into today's games. */
  afterBuild?: (deckIds: string[]) => Promise<void>;
  /** Wait for the liked ones to be written before answering (a test); the studio does not wait. */
  wait?: boolean;
}

/**
 * Joel's ticks. Liked ones are written at once, in the background; passed ones are kept as passed. When
 * fewer than four have been liked today, the producer pitches more (without what was already shown).
 */
export async function choosePitches(day: string, choice: { liked: string[]; passed: string[] }, deps: ChooseDeps = {}): Promise<PitchDay> {
  const projects = deps.projects ?? projectsDir;
  const file = await readPitches(day, projects);
  if (!file) throw new UserError('There are no pitches for that day yet.', 404);
  const at = new Date(deps.now ?? Date.now()).toISOString();
  const liked = file.pitches.filter((p) => choice.liked.includes(p.id) && (p.state === 'open' || p.state === 'passed'));
  const passed = file.pitches.filter((p) => choice.passed.includes(p.id) && p.state === 'open');
  for (const p of liked) p.state = 'liked';
  for (const p of passed) p.state = 'passed';
  const interests = await loadInterests(projects);
  if (interests && (liked.length || passed.length)) {
    learnFromPicks(interests, liked, passed, at);
    await saveInterests(interests, projects);
  }
  const want = file.pitches.filter(wanted).length;
  if (want < MINIMUM) {
    file.working = `You liked ${want} of ${MINIMUM}: finding more options`;
    await savePitches(file, projects);
    const round = Math.max(0, ...file.pitches.map((p) => p.round)) + 1;
    try {
      const more = await pitchIdeas(file, MORE_COUNT, deps);
      file.pitches.push(...more.map((idea) => ({ ...idea, id: newId(), round, state: 'open' as const })));
    } catch (err) {
      file.working = null;
      await savePitches(file, projects);
      throw err;
    }
    file.working = null;
  }
  await savePitches(file, projects);
  if (liked.length) {
    const writing = buildLiked(day, deps);
    if (deps.wait) await writing;
    else void writing;
  }
  return file;
}

let building = false;

/** Write every liked pitch not yet written, one at a time; then hand the new decks to today's games. */
export async function buildLiked(day: string, deps: ChooseDeps = {}): Promise<void> {
  if (building) return;
  building = true;
  const projects = deps.projects ?? projectsDir;
  const made: string[] = [];
  try {
    for (;;) {
      const file = await readPitches(day, projects);
      // (One left 'building' by an engine that stopped mid-write is written again.)
      const next = file?.pitches.find((p) => p.state === 'liked') ?? file?.pitches.find((p) => p.state === 'building');
      if (!file || !next) break;
      next.state = 'building';
      file.working = `Writing "${next.theme}"`;
      await savePitches(file, projects);
      try {
        const deck = await (deps.build ?? defaultBuild)(next);
        next.state = 'built';
        next.deckId = deck.id;
        made.push(deck.id);
      } catch (err) {
        next.state = 'failed';
        next.problem = err instanceof Error ? err.message : String(err);
      }
      file.working = null;
      await savePitches(file, projects);
    }
    if (made.length) await (deps.afterBuild ?? defaultAfterBuild)(made).catch((err) => console.log(`[pitches] the new decks could not go into today's games: ${err instanceof Error ? err.message : String(err)}`));
  } finally {
    building = false;
  }
}

async function defaultBuild(p: Pitch): Promise<{ id: string }> {
  const { writeDeck } = await import('../game/deck-writer.js');
  return writeDeck({ format: p.format, theme: p.theme, ...(p.secret ? { secret: true } : {}), ...(p.notes ? { notes: p.notes } : {}) });
}

/**
 * The picked decks lead today's games: a new batch, made with them in it, unless a game of today's batch
 * has been recorded already, when they are added to it instead (a recorded game keeps its brief).
 */
async function defaultAfterBuild(deckIds: string[]): Promise<void> {
  const { listBatches, makeBatch, addToBatch } = await import('./showrunner.js');
  const { getDeck } = await import('../game/decks.js');
  const { localDay } = await import('../day.js');
  const day = localDay(Date.now());
  const batch = (await listBatches()).find((b) => b.day === day) ?? null;
  const recorded = batch ? await anyRecorded(batch.challenges.map((c) => c.briefId)) : false;
  if (!batch || !recorded) {
    // Four a day: the picks not played today lead the days after.
    await makeBatch({ day, count: MINIMUM });
    return;
  }
  for (const id of deckIds) {
    const deck = await getDeck(id).catch(() => null);
    if (deck && !batch.challenges.some((c) => c.deckId === id)) await addToBatch(deck, { batchId: batch.id });
  }
}

async function anyRecorded(briefIds: string[], projects = projectsDir): Promise<boolean> {
  const want = new Set(briefIds);
  for (const name of await fsp.readdir(projects).catch(() => [] as string[])) {
    if (!/^\d{4}-\d\d-\d\d-/.test(name)) continue;
    const prod = await fsp.readFile(path.join(projects, name, 'production.json'), 'utf8').then((t) => JSON.parse(t) as { briefId?: string }, () => null);
    if (!prod?.briefId || !want.has(prod.briefId)) continue;
    // A take that never finished (the engine stopped, the session was cut off) is not a recording to keep.
    const capture = await fsp.readFile(path.join(projects, name, 'capture.json'), 'utf8').then((t) => JSON.parse(t) as { finishedAt?: string | null }, () => null);
    if (capture?.finishedAt) return true;
  }
  return false;
}
