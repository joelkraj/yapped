import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, PreparedBatch, PreparedChallenge, PreparedStyle } from '@yapped/shared';
import { projectsDir } from '../config.js';
import { deckChecks } from '../game/decks.js';
import { UserError } from '../http-util.js';
import { saveBrief, type BriefWriter } from './brief.js';
import { FRESH_FOR_MS } from '../trends.js';
import { hidesCategory } from './knowledge.js';
import { prepareWithModel, readItems } from './prepared.js';
import { gatherResearch, trendOf, type Research, type ResearchOptions } from './research.js';

/**
 * The producer as showrunner: a day's batch of prepared challenges, so Joel can sit down, pick one and
 * record it with one press.
 *
 * Which decks: the plain rules weigh what this computer knows (research.ts). This week's topic first when
 * a deck rides one; then the formats that draw on the reference channels (a mystery draft and Who Am I at
 * the top, an auction that builds one thing next, a ranking and a top ten last); a deck not played lately
 * over one played yesterday; one that blocks a recording (no pictures) only when nothing else is left.
 * Different formats across the batch, and at most one mystery draft, never one already recorded (its
 * category came out at the end of that game, so neither Joel nor Gremlin could play it blind). Only formats that already work are
 * ever prepared: no new kind of game is invented here.
 *
 * Which style: directed (the produced challenge) by default, the recommended start; every mystery draft
 * and Who Am I goes authentic (blind both ways: not knowing is the point); and a deck Gremlin has the most
 * opinions about goes semi-scripted, where both know the setup and take positions.
 *
 * Every challenge's brief is saved (projects/_briefs) with its order committed, so the Live screen opens
 * it with one press; the batch is kept in projects/_production/batches/<id>.json.
 *
 * The configured model writes the briefs' words only when Joel has turned it on (YAPPED_SHOWRUNNER_MODEL=on)
 * and asks for a new batch: about one call per challenge, plus one search for this week's topics when
 * those are more than a day and a half old. Otherwise, and whenever it fails, the plain rules do it all.
 */

export const batchesDir = () => path.join(projectsDir, '_production', 'batches');
const BATCH_ID = /^\d{4}-\d\d-\d\d-[a-f0-9]{4,8}$/;

/** The day it is for Joel (YYYY-MM-DD), in this computer's time zone unless one is given. */
export function dayOf(now: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** How a format draws on the reference channels (research/themes.md, what-works.md). */
function formatWeight(deck: Deck): number {
  if (hidesCategory(deck)) return 3;
  switch (deck.format) {
    case 'who-am-i':
      return 3;
    case 'blind-auction':
      return 2.5;
    case 'guess-number':
    case 'scale-battle':
      return 1.2;
    case 'blind-ranking':
      return 1;
    case 'top-ten':
      return 0.8;
  }
}

const FOOD = /\b(food|pizza|burger|snack|sandwich|burrito|cereal|candy|lunch|breakfast|dinner|dessert|taco|fries|fast food)\b/i;

export interface DeckPick {
  deck: Deck;
  score: number;
  blocked: boolean;
  /**
   * A mystery draft already recorded: its category was revealed at the end, Joel saw it and Gremlin's
   * memory keeps it, so it can never be played blind again. Never put in a batch.
   */
  spent: boolean;
  reasons: string[];
}

/** Every deck weighed for today, best first. */
export function weighDecks(research: Research, now: number): DeckPick[] {
  return research.decks
    .map((deck) => {
      const reasons: string[] = [];
      let score = formatWeight(deck);
      const trend = trendOf(deck, research.trends);
      if (trend) {
        // A topic looked up days ago may have passed: still a reason, a weaker one, and said to be old.
        const age = research.trendsAt ? now - Date.parse(research.trendsAt) : Infinity;
        const fresh = age < FRESH_FOR_MS;
        score += fresh ? 3 : 1.5;
        reasons.push(fresh ? `rides "${trend.topic}"` : `rides "${trend.topic}", from topics ${Number.isFinite(age) ? `${Math.floor(age / 86_400_000)} days old` : 'of unknown age'}`);
      }
      const title = [deck.title, 'goal' in deck ? deck.goal : '', 'topic' in deck ? deck.topic : ''].join(' ');
      if (FOOD.test(title)) {
        score += 0.5;
        reasons.push('food');
      }
      const plays = research.past.filter((p) => p.deckId === deck.id);
      if (!plays.length) {
        score += 1.5;
        reasons.push('never recorded');
      } else {
        const days = (now - Date.parse(plays[0]!.at)) / 86_400_000;
        if (days < 2) score -= 2;
        else if (days < 7) score -= 0.5;
        if (plays.length >= 3) score -= 1;
        reasons.push(`recorded ${plays.length}x, last ${Math.floor(days)} days ago`);
        if (plays.some((p) => p.shorts.some((s) => (s.score ?? 0) >= 6))) {
          score += 0.5;
          reasons.push('a past Short scored well');
        }
      }
      // A deck Gremlin has real opinions on is worth more: a stake the viewer can take a side on.
      const stakes = readItems(deck, research).filter((r) => r.stake >= 6).length;
      score += Math.min(1.5, stakes * 0.3);
      const spent = hidesCategory(deck) && plays.length > 0;
      if (spent) {
        // (Kept above a blocked deck in the list; chooseBatch never takes it either way.)
        score -= 5;
        reasons.push('its secret category is already known: played before');
      }
      const blocked = deckChecks(deck, { pictureExists: research.pictureExists, writtenAt: research.deckWrittenAt[deck.id], now }).some((c) => c.severity === 'block');
      if (blocked) score -= 10;
      return { deck, score: Math.round(score * 100) / 100, blocked, spent, reasons };
    })
    .sort((a, b) => b.score - a.score || a.deck.id.localeCompare(b.deck.id));
}

/** The batch's decks and their styles: different formats, one mystery draft at most. */
export function chooseBatch(picks: DeckPick[], count: number, research: Research): { deck: Deck; style: PreparedStyle }[] {
  const chosen: DeckPick[] = [];
  const perFormat = new Map<string, number>();
  const kind = (deck: Deck) => (hidesCategory(deck) ? 'mystery' : deck.format);
  for (const pass of [1, 2]) {
    for (const pick of picks) {
      if (chosen.length >= count) break;
      if (chosen.includes(pick) || pick.spent) continue;
      const k = kind(pick.deck);
      // First pass: one of each kind; second: a second of a kind (never a second mystery), blocked last.
      if (pass === 1 && (perFormat.get(k) ?? 0) >= 1) continue;
      if (pass === 2 && ((perFormat.get(k) ?? 0) >= 2 || k === 'mystery')) continue;
      if (pick.blocked && picks.filter((p) => !p.blocked && !p.spent && !chosen.includes(p)).length) continue;
      chosen.push(pick);
      perFormat.set(k, (perFormat.get(k) ?? 0) + 1);
    }
  }
  const styles = new Map<DeckPick, PreparedStyle>(chosen.map((pick) => [pick, 'directed']));
  // Every mystery draft and Who Am I is played blind both ways: not knowing is the game.
  for (const pick of chosen) if (kind(pick.deck) === 'mystery' || pick.deck.format === 'who-am-i') styles.set(pick, 'authentic');
  const opinionated = chosen
    // Never a mystery draft: coached, Joel would know the secret category, and not knowing it is the game.
    .filter((pick) => styles.get(pick) === 'directed' && !hidesCategory(pick.deck) && (pick.deck.format === 'blind-auction' || pick.deck.format === 'blind-ranking'))
    .map((pick) => ({ pick, takes: readItems(pick.deck, research).filter((r) => r.take || r.stake >= 8).length }))
    .sort((a, b) => b.takes - a.takes)[0];
  if (opinionated && opinionated.takes >= 2 && chosen.length >= 3) styles.set(opinionated.pick, 'semi-scripted');
  return chosen.map((pick) => ({ deck: pick.deck, style: styles.get(pick)! }));
}

export interface BatchOptions {
  now?: number;
  /** How many challenges: 3 to 6, 4 by default. */
  count?: number;
  cohost?: string;
  /** The model that writes the briefs' words, or null for the plain rules. */
  writer?: { write: BriefWriter; name: string } | null;
  /** Research already gathered (a test's), or how to gather it. */
  research?: Research;
  researchOptions?: ResearchOptions;
  timeZone?: string;
}

/** Make and keep a new batch. */
export async function makeBatch(opts: BatchOptions = {}): Promise<PreparedBatch> {
  const now = opts.now ?? Date.now();
  const research = opts.research ?? (await gatherResearch({ now, ...opts.researchOptions }));
  const count = Math.min(6, Math.max(3, Math.round(opts.count ?? 4)));
  const day = dayOf(now, opts.timeZone);
  const plan = chooseBatch(weighDecks(research, now), count, research);
  const challenges: PreparedChallenge[] = [];
  const sources = [...research.sources];
  let modelFailed = 0;
  for (const { deck, style } of plan) {
    const made = await prepareWithModel(deck, style, research, { cohost: opts.cohost ?? 'gremlin', now, pictureExists: research.pictureExists, writtenAt: research.deckWrittenAt[deck.id] }, opts.writer ?? null);
    if (opts.writer && made.brief.madeBy !== opts.writer.name) modelFailed += 1;
    await saveBrief(made.brief);
    challenges.push(made.challenge);
  }
  if (opts.writer) sources.push({ name: 'The producer\'s model', state: modelFailed ? 'unavailable' : 'used', detail: modelFailed ? `${opts.writer.name} gave no usable brief for ${modelFailed} of ${plan.length}: the plain rules wrote those.` : `${opts.writer.name} wrote the briefs' words; the order and the notes are the plain rules'.` });
  else sources.push({ name: 'The producer\'s model', state: 'unavailable', detail: 'Off: the plain rules on this computer prepared everything. Set YAPPED_SHOWRUNNER_MODEL=on to let the configured model write the briefs (about one call per challenge).' });
  const batch: PreparedBatch = { v: 1, id: `${day}-${randomBytes(3).toString('hex')}`, createdAt: new Date(now).toISOString(), day, challenges, sources };
  await saveBatch(batch);
  return batch;
}

export async function saveBatch(batch: PreparedBatch): Promise<void> {
  if (!BATCH_ID.test(batch.id)) throw new UserError('That is not a batch id.');
  const file = path.join(batchesDir(), `${batch.id}.json`);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const part = `${file}.${randomBytes(3).toString('hex')}.part`;
  await fsp.writeFile(part, JSON.stringify(batch, null, 2));
  await fsp.rename(part, file);
}

export async function loadBatch(id: string): Promise<PreparedBatch> {
  if (!BATCH_ID.test(id)) throw new UserError('Unknown batch.', 404);
  try {
    return JSON.parse(await fsp.readFile(path.join(batchesDir(), `${id}.json`), 'utf8')) as PreparedBatch;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new UserError('Unknown batch.', 404);
    throw err;
  }
}

/** Every kept batch, newest first. */
export async function listBatches(): Promise<PreparedBatch[]> {
  const files = (await fsp.readdir(batchesDir()).catch(() => [] as string[])).filter((f) => f.endsWith('.json'));
  const batches = await Promise.all(files.map((f) => loadBatch(f.slice(0, -5)).catch(() => null)));
  return batches.filter((b): b is PreparedBatch => !!b).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The challenge a saved brief was prepared as, if any. */
export async function challengeForBrief(briefId: string): Promise<PreparedChallenge | null> {
  for (const batch of await listBatches()) {
    const found = batch.challenges.find((c) => c.briefId === briefId);
    if (found) return found;
  }
  return null;
}

let making: Promise<PreparedBatch> | null = null;

/**
 * Today's batch: the newest made for today, or a new one by the plain rules when there is none (never the
 * model: opening the Today screen must not cost anything). Two asks at once get the same one.
 */
export async function todayBatch(opts: Omit<BatchOptions, 'writer'> = {}): Promise<PreparedBatch> {
  const day = dayOf(opts.now ?? Date.now(), opts.timeZone);
  const have = (await listBatches()).find((b) => b.day === day);
  if (have) return have;
  making ??= makeBatch({ ...opts, writer: null }).finally(() => {
    making = null;
  });
  return making;
}
