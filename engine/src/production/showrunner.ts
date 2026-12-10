import { interestWeight, matchDeck } from '../creator/interests.js';
import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, PreparedBatch, PreparedChallenge, PreparedStyle } from '@yapped/shared';
import { projectsDir } from '../config.js';
import { deckChecks } from '../game/decks.js';
import { UserError } from '../http-util.js';
import { saveBrief, type BriefWriter } from './brief.js';
import { hasRuleBuiltShort } from '../render/whole-game.js';
import { FRESH_FOR_MS } from '../trends.js';
import { hidesCategory } from './knowledge.js';
import { DRAFT_KINDS, draftNewDecks, KIND_WORD, kindOf, type DraftKind } from './drafts.js';
import { prepareChallenge, prepareWithModel, readItems } from './prepared.js';
import { gatherResearch, topicsSource, trendOf, weekTopics, type Research, type ResearchOptions } from './research.js';

/**
 * The producer as showrunner: a day's batch of prepared challenges, so Joel can sit down, pick one and
 * record it with one press.
 *
 * Which decks: the plain rules weigh what this computer knows (research.ts). This week's topic first when
 * a deck rides one; then the formats that draw on the reference channels (a mystery draft and Who Am I at
 * the top, an auction that builds one thing next, a ranking and a top ten last), and an evergreen theme
 * the research proved (food, superpowers, cartoons, Marvel, GTA, celebrities); a deck not played lately
 * over one played yesterday; one that blocks a recording (no pictures) only when nothing else is left. A
 * format that gives no Short made by rule (render/whole-game.ts) ranks below every one that does.
 * A day is four games by default: one or two ride this week's topics (none when nothing fits), the rest
 * evergreen; different formats across the batch (two of a kind at most), at most one mystery draft, never
 * one already recorded (its category came out at the end of that game, so neither Joel nor Gremlin could
 * play it blind), and never a deck Joel has played while an unplayed one is left (a replay says so on its
 * card). Only formats that already work are ever prepared: no new kind of game is invented here.
 *
 * Which style: directed (the produced challenge) by default, the recommended start; every mystery draft
 * and Who Am I goes authentic (blind both ways: not knowing is the point); and a deck Gremlin has the most
 * opinions about goes semi-scripted, where both know the setup and take positions.
 *
 * Every challenge's brief is saved (projects/_briefs) with its order committed, so the Live screen opens
 * it with one press; the batch is kept in projects/_production/batches/<id>.json.
 *
 * The configured model writes the briefs' words when it is on (by default whenever a language-model key is set; YAPPED_SHOWRUNNER_MODEL=off turns it off)
 * and asks for a new batch: about one call per challenge, one or two per new deck drafted (two decks at
 * most), plus one search for this week's topics when those are more than a day and a half old. Otherwise,
 * and whenever it fails, the plain rules do it all.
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
/**
 * Evergreen themes the research proved beyond food (research/themes.md, and Joel's list of 9 December
 * 2026): a stranger takes a side on these without this week's news.
 */
const EVERGREEN = /\b(superpowers?|cartoons?|marvel|avengers|gta|grand theft auto|celebrit(?:y|ies)|villains?|pok[eé]mon|anime|superheroes?|protagonists?|holidays?)\b/i;

/** At most this many of a day's games ride this week's topics: the rest stand on evergreen themes. */
export const MOST_TRENDING = 2;

/** Whether a deck's game gives a Short made by rule, with no model (a mystery draft is an auction). */
export const givesRuleBuiltShort = (deck: Pick<Deck, 'format'>) => hasRuleBuiltShort(deck.format);
export const NO_RULE_SHORT = 'gives no rule-built Short';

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
  /** Joel has recorded it before. */
  played?: boolean;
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
      } else if (!hidesCategory(deck) && EVERGREEN.test(title)) {
        // (Never said of a mystery draft: its theme is the secret.)
        score += 0.5;
        reasons.push(`evergreen: ${title.match(EVERGREEN)![0]!.toLowerCase()}`);
      }
      // What Joel is into: the game he argues best is one he knows (projects/_memory/creator.interests.json).
      if (research.interests?.length) {
        const mine = interestWeight(matchDeck(deck as never, research.interests, now));
        if (mine.reason) {
          score += mine.score;
          reasons.push(mine.reason);
        }
      }
      const plays = research.past.filter((p) => p.deckId === deck.id);
      // Picked by Joel from a morning pitch and not played yet: it leads.
      if (research.picked?.has(deck.id) && !plays.length) {
        score += 4;
        reasons.push('Joel picked it from the pitches');
      }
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
      // A game with no Short made by rule needs a model to cut anything from it: it ranks below every
      // deck whose game has one, whatever its score.
      if (!givesRuleBuiltShort(deck)) reasons.push(NO_RULE_SHORT);
      return { deck, score: Math.round(score * 100) / 100, blocked, spent, reasons, played: plays.length > 0 };
    })
    .sort((a, b) => Number(a.blocked) - Number(b.blocked) || Number(!givesRuleBuiltShort(a.deck)) - Number(!givesRuleBuiltShort(b.deck)) || b.score - a.score || a.deck.id.localeCompare(b.deck.id));
}

/** Whether a pick rides this week's topics (weighDecks says so first among its reasons). */
const rides = (pick: DeckPick) => pick.reasons.some((r) => r.startsWith('rides "'));

/**
 * The batch's decks and their styles: different formats (two of a kind at most), one mystery draft at most,
 * at most two riding this week's topics, and an unplayed deck before any Joel has played. A played deck
 * comes in only when the unplayed ones have run out, and is marked as a replay.
 */
export function chooseBatch(picks: DeckPick[], count: number, research: Research, lead: readonly string[] = []): { deck: Deck; style: PreparedStyle; replay?: true }[] {
  const chosen: DeckPick[] = [];
  const perFormat = new Map<string, number>();
  const kind = (deck: Deck) => (hidesCategory(deck) ? 'mystery' : deck.format);
  const played = (pick: DeckPick) => pick.played ?? research.past.some((p) => p.deckId === pick.deck.id);
  // Joel's picks from the pitches go first, before any rule of mix: he chose them. The ones he was shown
  // last (`lead`, the batch before this one) keep their order, so a day that rolls over at midnight shows
  // the same games he had not got to yet; then the rest of his picks, best first. Never one he has played.
  if (research.picked?.size) {
    const rank = (pick: DeckPick) => {
      const at = lead.indexOf(pick.deck.id);
      return at === -1 ? lead.length : at;
    };
    const waiting = picks.filter((pick) => research.picked!.has(pick.deck.id) && !played(pick) && !pick.spent && !pick.blocked);
    for (const pick of [...waiting].sort((a, b) => rank(a) - rank(b))) {
      if (chosen.length >= count) break;
      chosen.push(pick);
      perFormat.set(kind(pick.deck), (perFormat.get(kind(pick.deck)) ?? 0) + 1);
    }
  }
  // Unplayed first, one of each kind then a second; then, only when those ran out, played decks the
  // same way; the cap on topics is let go last of all, rather than leave the day short.
  const passes: { replay: boolean; perKind: 1 | 2; capTopics: boolean }[] = [
    { replay: false, perKind: 1, capTopics: true },
    { replay: false, perKind: 2, capTopics: true },
    { replay: true, perKind: 1, capTopics: true },
    { replay: true, perKind: 2, capTopics: true },
    { replay: true, perKind: 2, capTopics: false },
  ];
  for (const pass of passes) {
    for (const pick of picks) {
      if (chosen.length >= count) break;
      if (chosen.includes(pick) || pick.spent) continue;
      if (!pass.replay && played(pick)) continue;
      const k = kind(pick.deck);
      // One of each kind, then a second of a kind (never a second mystery), blocked last.
      if ((perFormat.get(k) ?? 0) >= pass.perKind || (pass.perKind === 2 && k === 'mystery' && (perFormat.get(k) ?? 0) >= 1)) continue;
      if (pass.capTopics && rides(pick) && chosen.filter(rides).length >= MOST_TRENDING) continue;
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
  return chosen.map((pick) => ({ deck: pick.deck, style: styles.get(pick)!, ...(played(pick) ? { replay: true as const } : {}) }));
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
  /** How many new decks to draft for topics no deck covers (2 by default; 0 for none). */
  drafts?: number;
  /** Why the producer's model was not used though it is on (its budget spent, say): said in the batch's sources instead of "Off". */
  modelOff?: string;
  /** The day the batch is for (YYYY-MM-DD): today in Joel's time zone by default, or tomorrow, prepared the night before. */
  day?: string;
  /** How a newly drafted deck's topic is looked up on the web (drafts.ts); a test's fake. */
  lookUp?: import('./drafts.js').DraftOptions['lookUp'];
}

/** The research options with this week's topics read the free way (weekTopics) unless the caller gave a source. */
export function withWeekTopics(opts: ResearchOptions = {}, day?: string, timeZone?: string): ResearchOptions {
  if (opts.trends) return opts;
  return { ...opts, trends: (now) => weekTopics(now, { ...(opts.projects ? { projects: opts.projects } : {}), ...(day ? { day } : {}), ...(timeZone ? { timeZone } : {}) }) };
}

/** How quickly a stranger gets the game from its first seconds: the opener should be one of these. */
const OPENS_FAST: Record<string, number> = { 'mystery-draft': 3, 'who-am-i': 2.5, 'blind-auction': 2.5, 'blind-ranking': 2, 'scale-battle': 1.5, 'guess-number': 1.5, 'top-ten': 1 };

/**
 * The running order of a day's batch, for entertainment rather than freshness alone: a strong opener (a
 * game a stranger gets in a second, on a topic that is current, with a stake in it), then the formats
 * alternated so no two of a kind run back to back, and anything held back at the end. Within those
 * rules the producer's own ranking (the order given) decides.
 */
export function runningOrder(challenges: PreparedChallenge[]): PreparedChallenge[] {
  const ready = challenges.filter((c) => !c.blocked.length);
  const held = challenges.filter((c) => c.blocked.length);
  if (ready.length < 2) return [...ready, ...held];
  const rank = (c: PreparedChallenge) => challenges.indexOf(c);
  const current = (c: PreparedChallenge) => c.why.some((w) => /^Topic is current/.test(w.text));
  const stakes = (c: PreparedChallenge) => Math.min(2, c.plan.conflicts.filter((line) => !/^If /.test(line)).length * 0.25);
  const openerScore = (c: PreparedChallenge) => (OPENS_FAST[c.format] ?? 1) + (current(c) ? 1.5 : 0) + stakes(c) - rank(c) * 0.3;
  const opener = [...ready].sort((a, b) => openerScore(b) - openerScore(a) || rank(a) - rank(b))[0]!;
  const out = [opener];
  const rest = ready.filter((c) => c !== opener).sort((a, b) => rank(a) - rank(b));
  while (rest.length) {
    const prev = out.at(-1)!.format;
    const next = rest.find((c) => c.format !== prev) ?? rest[0]!;
    rest.splice(rest.indexOf(next), 1);
    out.push(next);
  }
  return [...out, ...held];
}

/** The running bits these challenges were given, and how often. */
function bitsGiven(challenges: PreparedChallenge[]): Map<string, number> {
  const used = new Map<string, number>();
  for (const c of challenges) for (const line of c.plan?.callbacks ?? []) if (line.startsWith('Running bit: ')) used.set(line.slice(13), (used.get(line.slice(13)) ?? 0) + 1);
  return used;
}

/** Make and keep a new batch. */
export async function makeBatch(opts: BatchOptions = {}): Promise<PreparedBatch> {
  const now = opts.now ?? Date.now();
  const day = opts.day ?? dayOf(now, opts.timeZone);
  const research = opts.research ?? (await gatherResearch({ now, ...withWeekTopics(opts.researchOptions, day, opts.timeZone) }));
  const count = Math.min(6, Math.max(3, Math.round(opts.count ?? 4)));
  // The newest batch up to this day, for the order of Joel's picks he has not played yet.
  const before = research.picked?.size ? (await listBatches()).find((b) => b.day <= day) : undefined;
  const plan = chooseBatch(weighDecks(research, now), count, research, before?.challenges.map((c) => c.deckId) ?? []);
  const unplayed = plan.filter((p) => !p.replay).length;
  const challenges: PreparedChallenge[] = [];
  const sources = [...research.sources];
  let modelFailed = 0;
  // The running bits are shared out over the batch: a bit not about a particular deck is not handed to
  // several challenges while another is left, and each challenge gets its share of those left (at least one).
  const bitsUsed = new Map<string, number>();
  for (const [at, { deck, style, replay }] of plan.entries()) {
    const made = await prepareWithModel(deck, style, research, { cohost: opts.cohost ?? 'gremlin', now, pictureExists: research.pictureExists, writtenAt: research.deckWrittenAt[deck.id], bitsUsed, challengesLeft: plan.length - at }, opts.writer ?? null);
    if (opts.writer && made.brief.madeBy !== opts.writer.name) modelFailed += 1;
    await saveBrief(made.brief);
    // Said on the card, first: a replay, because the unplayed decks ran out; a game no rule cuts a Short from.
    const notes: PreparedChallenge['why'] = [];
    if (replay) notes.push({ text: `A replay: you have played this deck before. Only ${unplayed} unplayed deck${unplayed === 1 ? ' was' : 's were'} left for today's ${plan.length} games, so the stock has run out: accept a new deck on Today, or turn the producer's model on to draft more.`, source: 'projects (past games)' });
    if (!givesRuleBuiltShort(deck)) notes.push({ text: `This game ${NO_RULE_SHORT}: a Short of it needs the model to pick its moments.`, source: 'engine/src/render/whole-game.ts' });
    challenges.push(notes.length ? { ...made.challenge, why: [...notes.filter((n) => n.source !== 'engine/src/render/whole-game.ts'), ...made.challenge.why, ...notes.filter((n) => n.source === 'engine/src/render/whole-game.ts')] } : made.challenge);
  }
  // New decks for this week's topics that no deck covers: drafts for Joel to accept or discard on Today,
  // never added to the decks by themselves. With no model they are 'needs-model' items, never fake decks.
  const drafts = await draftNewDecks(research, { now, writer: opts.writer ?? null, taken: plan.map(({ deck }) => kindOf(deck)) as DraftKind[], max: opts.drafts ?? 2, exists: research.pictureExists, ...(opts.lookUp ? { lookUp: opts.lookUp } : {}) });
  const written = drafts.filter((d) => d.state === 'draft').length;
  if (!drafts.length && !research.trends.length) sources.push({ name: 'New decks', state: 'unavailable', detail: "No current topics on file, so no new deck was drafted. Press Prepare today to gather this week's from the free feeds, or turn the producer's model on to look them up and draft decks for them." });
  const replays = plan.filter((p) => p.replay).length;
  const riding = plan.filter(({ deck }) => trendOf(deck, research.trends)).length;
  sources.push({ name: 'The mix', state: 'used', detail: `${plan.length} games: ${riding} on this week's topics (${topicsSource(research)}), ${plan.length - riding} on evergreen themes, across ${new Set(plan.map(({ deck }) => kindOf(deck))).size} kinds of game${replays ? `; ${replays} ${replays === 1 ? 'is a replay' : 'are replays'}, as the unplayed decks ran out` : ''}.` });
  if (drafts.length) sources.push({ name: 'New decks', state: 'used', detail: `${drafts.length} topic${drafts.length === 1 ? '' : 's'} of this week had no deck: ${written ? `${written} drafted for you to accept or discard` : 'none written'}${drafts.length - written ? `, ${drafts.length - written} waiting for the model to write ${drafts.length - written === 1 ? 'it' : 'them'}` : ''}.` });
  const ordered = runningOrder(challenges);
  if (ordered.length > 1 && !ordered[0]!.blocked.length) sources.push({ name: 'Running order', state: 'used', detail: `Opens on ${ordered[0]!.title} (a game a stranger gets in seconds), then alternates formats; anything held back goes last.` });
  if (opts.writer) sources.push({ name: 'The producer\'s model', state: modelFailed ? 'unavailable' : 'used', detail: modelFailed ? `${opts.writer.name} gave no usable brief for ${modelFailed} of ${plan.length}: the plain rules wrote those.` : `${opts.writer.name} wrote the briefs' words; the order and the notes are the plain rules'.` });
  else if (opts.modelOff) sources.push({ name: 'The producer\'s model', state: 'unavailable', detail: `Not used: ${opts.modelOff} The plain rules on this computer prepared everything.` });
  else sources.push({ name: 'The producer\'s model', state: 'unavailable', detail: "Off: the plain rules on this computer prepared everything. The producer's model is on whenever a language-model key is set (YAPPED_SHOWRUNNER_MODEL=off turns it off, =on forces it): it writes the briefs (about one call per challenge) and new decks (one or two calls per deck, two decks at most)." });
  const batch: PreparedBatch = { v: 1, id: `${day}-${randomBytes(3).toString('hex')}`, createdAt: new Date(now).toISOString(), day, challenges: ordered, sources, ...(drafts.length ? { drafts: drafts.map((d) => d.id) } : {}) };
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

/**
 * A deck Joel has just accepted, prepared by the plain rules (free) and added to a batch: the one named,
 * else today's. When there is no batch for today yet, today's plan is made first (todayBatch, the plain
 * rules, as "Prepare today's plan" would), so accepting first never leaves the day with a one-game plan.
 * If that plan already has the deck, its challenge is the one returned (never the same deck twice). A
 * mystery draft and Who Am I go authentic, the rest directed, as in chooseBatch.
 */
export async function addToBatch(deck: Deck, opts: { batchId?: string; now?: number; cohost?: string; timeZone?: string; research?: Research; pictureExists?: (rel: string) => boolean } = {}): Promise<{ batchId: string; challengeId: string }> {
  const now = opts.now ?? Date.now();
  const research = opts.research ?? (await gatherResearch({ now }));
  const style: PreparedStyle = hidesCategory(deck) || deck.format === 'who-am-i' ? 'authentic' : 'directed';
  const pictureExists = opts.pictureExists ?? research.pictureExists;
  const named = opts.batchId ? await loadBatch(opts.batchId).catch(() => null) : null;
  const target = named ?? (await todayBatch({ now, ...(opts.cohost ? { cohost: opts.cohost } : {}), ...(opts.timeZone ? { timeZone: opts.timeZone } : {}), research: { ...research, pictureExists } }));
  const there = target.challenges.find((c) => c.deckId === deck.id);
  if (there) return { batchId: target.id, challengeId: there.id };
  // The batch's running bits stay spread: the ones its challenges already have count as given.
  const bitsUsed = bitsGiven(target.challenges);
  const made = prepareChallenge(deck, style, { ...research, pictureExists }, { cohost: opts.cohost ?? 'gremlin', now, pictureExists, writtenAt: now, bitsUsed });
  await saveBrief(made.brief);
  // The new deck is fresh: it goes in after any challenge already recorded or in hand, never ahead of the opener.
  const batch: PreparedBatch = { ...target, challenges: [...target.challenges, made.challenge] };
  await saveBatch(batch);
  return { batchId: batch.id, challengeId: made.challenge.id };
}

let making: Promise<PreparedBatch> | null = null;

/**
 * Today's batch: the newest made for today, or a new one by the plain rules when there is none (never the
 * model: opening the Today screen must not cost anything). Two asks at once get the same one.
 */
export async function todayBatch(opts: Omit<BatchOptions, 'writer'> = {}): Promise<PreparedBatch> {
  const day = opts.day ?? dayOf(opts.now ?? Date.now(), opts.timeZone);
  const have = (await listBatches()).find((b) => b.day === day);
  if (have) return have;
  making ??= makeBatch({ ...opts, day, writer: null }).finally(() => {
    making = null;
  });
  return making;
}

// ---------- Stock and readiness ----------

/** How many decks of one kind there are, how many Joel has not played, and how long those last. */
export interface KindStock {
  kind: DraftKind;
  word: string;
  decks: number;
  unplayed: number;
  /** Days of unplayed decks of this kind at two games of it a day. */
  daysLeftAtTwoADay: number;
  line: string;
}

export interface Stock {
  kinds: KindStock[];
  /** All kinds together. */
  decks: number;
  unplayed: number;
  lines: string[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The decks per kind of game, and how many Joel has not played (the test weighDecks uses: no recorded
 * session played it; a mystery draft once played is spent). Every kind a new deck can be drafted in is
 * listed even with none, so an empty kind shows. File reads only: research already gathered.
 */
export function stock(research: Pick<Research, 'decks' | 'past'>): Stock {
  const kinds: DraftKind[] = [...new Set<DraftKind>([...DRAFT_KINDS, ...research.decks.map(kindOf)])];
  const order = Object.keys(KIND_WORD) as DraftKind[];
  kinds.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const played = new Set(research.past.map((p) => p.deckId));
  const out = kinds.map((kind): KindStock => {
    const decks = research.decks.filter((deck) => kindOf(deck) === kind);
    const unplayed = decks.filter((deck) => !played.has(deck.id)).length;
    const days = Math.floor(unplayed / 2);
    return { kind, word: KIND_WORD[kind], decks: decks.length, unplayed, daysLeftAtTwoADay: days, line: `${KIND_WORD[kind]}: ${plural(unplayed, 'unplayed deck')}, ${plural(days, 'day')} left at two a day.` };
  });
  const unplayed = out.reduce((n, k) => n + k.unplayed, 0);
  return { kinds: out, decks: research.decks.length, unplayed, lines: out.map((k) => k.line) };
}

/** Whether one prepared challenge can be recorded now, and what it gives. */
export interface ChallengeReadiness {
  challengeId: string;
  deckId: string;
  title: string;
  /** Nothing blocks it and no dealt item is without a picture or a name card. */
  ready: boolean;
  /** The pictures of what is dealt: all there, name cards standing in, one command from fixed, or missing. */
  pictures: 'ready' | 'fallback' | 'fixable' | 'missing';
  /** Its brief is prepared and saved, so the Live screen opens it with one press. */
  brief: boolean;
  /** What stops it, as Joel may read it. */
  blocked: string[];
  /** Its game gives a Short made by rule (render/whole-game.ts), with no model. */
  ruleBuiltShort: boolean;
}

export interface Readiness {
  challenges: ChallengeReadiness[];
  ready: number;
  lines: string[];
}

const PICTURE_ORDER = ['ready', 'fallback', 'fixable', 'missing'] as const;

/**
 * Each challenge of a batch as ready or not, from what it already carries (its assets and blocked checks:
 * hand it the view Joel may see, and what blocks it is said without names), with the line "Ready to
 * record: N of M", and with research the stock lines after it.
 */
export function readiness(batch: Pick<PreparedBatch, 'challenges'>, research?: Pick<Research, 'decks' | 'past'>): Readiness {
  const challenges = batch.challenges.map((c): ChallengeReadiness => {
    const pictureStates = c.assets.filter((a) => /picture|name card/i.test(a.detail)).map((a) => a.state);
    const pictures = PICTURE_ORDER[Math.max(0, ...pictureStates.map((state) => PICTURE_ORDER.indexOf(state as (typeof PICTURE_ORDER)[number])).filter((i) => i >= 0))]!;
    const missing = c.assets.some((a) => a.state === 'missing');
    const format = c.format === 'mystery-draft' ? 'blind-auction' : c.format;
    return {
      challengeId: c.id,
      deckId: c.deckId,
      title: c.title,
      ready: !c.blocked.length && !missing,
      pictures,
      brief: !!c.briefId,
      blocked: c.blocked.map((check) => check.message),
      ruleBuiltShort: hasRuleBuiltShort(format),
    };
  });
  const ready = challenges.filter((c) => c.ready).length;
  const noShort = challenges.filter((c) => !c.ruleBuiltShort).length;
  const lines = [`Ready to record: ${ready} of ${challenges.length}.`];
  if (noShort) lines.push(`${plural(noShort, 'game')} ${noShort === 1 ? 'gives' : 'give'} no rule-built Short.`);
  if (research) lines.push(...stock(research).lines);
  return { challenges, ready, lines };
}
