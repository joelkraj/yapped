import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, PreparedBatch } from '@yapped/shared';
import { readRejected } from '../assets/resolve.js';
import { bearsMark, thingMarks } from '../cohost/memory.js';
import { projectsDir, repoRoot } from '../config.js';
import { check, hasPicture } from '../game/decks.js';
import type { PairFacts, PairWinner } from '../cohost/pair.js';
import { pairFacts } from '../cohost/pair-store.js';
import { loadInterests, type Interest } from '../creator/interests.js';
import { pickedDecks } from './pitches.js';
import { freeTrends } from '../stream/candidates.js';
import { FRESH_FOR_MS, keptTrends, STALE_AFTER_MS, type Trend } from '../trends.js';

/**
 * What the producer knows before it prepares anything, gathered from this computer alone.
 *
 * - This week's topics as the planner last looked them up (trends.ts, projects/_plan/trends.json) while
 *   those are fresh, else the ones gathered for free from public feeds for the day (stream/candidates.ts,
 *   projects/_stream/topics/<day>.json), else the looked-up ones until they are a week old (weekTopics).
 *   Nothing is looked up here: a fresh search is a paid call, made only with the producer's model on.
 * - The research notes on what is drawing views elsewhere (research/themes.md).
 * - The decks in games/decks, whole: the producer sees every item.
 * - Past games: which deck each session played, how it ended (each side's lineup or board, from the
 *   session's events), and what the producer made of it afterwards (produce.json's Shorts).
 * - The record between Joel and Gremlin (cohost/pair-store.ts): who won what, what is disputed, the stake.
 * - Gremlin's own standing: his takes and what he always falls for or cannot stand (personas/<id>.json),
 *   how much he wanted each thing he has met (projects/_memory/<id>.character.json), and the running bits
 *   and moments his memory keeps (projects/_memory/<id>.table.jsonl).
 *
 * Reading only. A source that is missing or unreadable is reported as unavailable, never guessed at.
 */

export interface PastGame {
  sessionId: string;
  deckId: string;
  format: string;
  /** When it was recorded (from the session id). */
  at: string;
  /** What each ended with: an auction's lineup (with prices), a ranking's board from the top. */
  creator: { item: string; price?: number }[];
  cohost: { item: string; price?: number }[];
  /** The Shorts the producer cut from it, best first. */
  shorts: { title: string; rank?: number; score?: number }[];
  /** How long it ran, in minutes, when the events say. */
  minutes?: number;
  /** Who won it, as the pair record has it ('none': nobody, or not settled). Absent when the record has no row for it. */
  winner?: PairWinner;
}

export interface ThemeRow {
  views: string;
  theme: string;
  format: string;
  channel: string;
}

export interface PersonaStanding {
  takes: { topic: string; stance: string; conviction: number }[];
  loves: string[];
  hates: string[];
}

export interface Research {
  at: string;
  trends: Trend[];
  /** When the topics on file were looked up, whether or not they were fresh enough to use (none is used after a week). */
  trendsAt: string | null;
  /** Where this week's topics came from, as a reason's source says it: the looked-up file, or the free feeds' file. */
  trendsSource?: string;
  themes: ThemeRow[];
  decks: Deck[];
  /** When each deck's file was written (epoch ms), for stale facts. */
  deckWrittenAt: Record<string, number>;
  past: PastGame[];
  /** How much Gremlin wanted each thing he has met, by its plain name ("samurai sword"). */
  wants: Record<string, { want: number; why: string }>;
  /** Running bits and remembered moments, newest first. */
  bits: { kind: string; text: string; at: string }[];
  persona: PersonaStanding | null;
  /** The record between the two of them (P04's pair record), or null when there is none to read. */
  pair?: PairFacts | null;
  pictureExists: (rel: string) => boolean;
  /** Picture files a person looked at and turned down (games/decks/pictures/rejected.json): never offered as an item's picture. */
  rejectedPictures?: ReadonlySet<string>;
  sources: PreparedBatch['sources'];
  /** What Joel is into (projects/_memory/creator.interests.json), when there is a memory of it. */
  interests?: Interest[];
  /** Decks Joel picked from a morning pitch: they lead until played. */
  picked?: ReadonlySet<string>;
}

/** Research with nothing in it: the plain rules still prepare a deck from the deck alone. */
export function emptyResearch(now = Date.now()): Research {
  return { at: new Date(now).toISOString(), trends: [], trendsAt: null, themes: [], decks: [], deckWrittenAt: {}, past: [], wants: {}, bits: [], persona: null, pair: null, pictureExists: () => true, sources: [] };
}

/** Where a reason says this week's topics came from. */
export const KEPT_TOPICS = 'projects/_plan/trends.json';
export const FREE_TOPICS = 'projects/_stream/topics (free feeds)';
export const topicsSource = (research: Pick<Research, 'trendsSource'>) => research.trendsSource ?? KEPT_TOPICS;

/** This week's topics, as a topic source hands them over: `from` names where, when it is not the looked-up file. */
export interface WeekTopics {
  at: string;
  trends: Trend[];
  from?: 'free feeds';
}

/**
 * This week's topics for the games, by file reads alone (nothing is looked up, so it costs nothing): the
 * looked-up topics while they are younger than a day and a half; else the ones gathered from public feeds
 * for the day (P05's freeTrends: today's file, or yesterday's while it is still fresh); else the looked-up
 * ones while they are under eight days old. With none of these, the empty list with when the looked-up
 * ones were found (so the research can say they are stale), or null when there were never any.
 */
export async function weekTopics(now: number, opts: { projects?: string; day?: string; timeZone?: string } = {}): Promise<WeekTopics | null> {
  const projects = opts.projects ?? projectsDir;
  const kept = JSON.parse(await fsp.readFile(path.join(projects, '_plan', 'trends.json'), 'utf8').catch(() => 'null')) as { at?: unknown; trends?: unknown } | null;
  const keptAt = typeof kept?.at === 'string' && Number.isFinite(Date.parse(kept.at)) ? kept.at : null;
  const keptTrends = keptAt && Array.isArray(kept!.trends) ? (kept!.trends as Trend[]) : [];
  const age = keptAt ? now - Date.parse(keptAt) : Infinity;
  if (keptTrends.length && age < FRESH_FOR_MS) return { at: keptAt!, trends: keptTrends };
  const free = await freeTrends(opts.day ?? localDayOf(now, opts.timeZone), { projects, now }).catch(() => null);
  if (free?.trends.length) return { at: free.at, trends: free.trends, from: 'free feeds' };
  if (keptTrends.length && age < STALE_AFTER_MS) return { at: keptAt!, trends: keptTrends };
  return keptAt ? { at: keptAt, trends: [] } : null;
}

/** The day it is on this computer (YYYY-MM-DD), as the showrunner counts days. */
function localDayOf(now: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** A thing's plain name, as the character file keeps it: lower case, no leading article. */
export const plainName = (name: string) => name.toLowerCase().replace(/^(?:a|an|the|your|my)\s+/, '').replace(/[^a-z0-9' -]+/g, ' ').replace(/\s+/g, ' ').trim();

const SESSION_ID = /^(\d{4})-(\d\d)-(\d\d)-(\d\d)-(\d\d)-(\d\d)-[0-9a-f]{6}$/;

/** The research notes' tables: "| 10M | theme | format |" rows, each under the channel heading it sits in. */
export function parseThemes(text: string): ThemeRow[] {
  const rows: ThemeRow[] = [];
  let channel = '';
  for (const line of text.split('\n')) {
    const heading = line.match(/^##\s+(.+)/);
    if (heading) {
      channel = heading[1]!.replace(/\s*\(.*$/, '').replace(/:.*$/, '').trim();
      continue;
    }
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 5) continue;
    const [, views, theme, format] = cells;
    if (!views || !theme || !format || !/^\d[\d.]*\s*[KM]\b/.test(views)) continue;
    rows.push({ views, theme: theme.replace(/\s+/g, ' '), format: format.toLowerCase(), channel });
  }
  return rows;
}

/** The last bytes of a file, for the final board of a long event log without reading all of it. */
async function tail(file: string, bytes: number): Promise<string> {
  const handle = await fsp.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

/** One recorded session's game, from its folder; null when it played none the producer can read. */
async function pastGame(dir: string, sessionId: string): Promise<PastGame | null> {
  const id = sessionId.match(SESSION_ID);
  if (!id) return null;
  const deckFiles = (await fsp.readdir(path.join(dir, 'deck')).catch(() => [] as string[])).filter((f) => f.endsWith('.json'));
  if (!deckFiles.length) return null;
  const deckId = deckFiles[0]!.slice(0, -5);
  let board: Record<string, unknown> | null = null;
  let lastT: number | undefined;
  const events = path.join(dir, 'events', 'session.jsonl');
  if (fs.existsSync(events)) {
    const text = await tail(events, 400_000).catch(() => '');
    for (const line of text.split('\n').reverse()) {
      if (!line.startsWith('{')) continue;
      try {
        const entry = JSON.parse(line) as Record<string, unknown>;
        if (lastT === undefined && typeof entry.t === 'number') lastT = entry.t;
        if (entry.type === 'game') {
          board = entry;
          break;
        }
      } catch {
        // (A line cut by the tail.)
      }
    }
  }
  const sides = { creator: [] as PastGame['creator'], cohost: [] as PastGame['cohost'] };
  if (board?.format === 'blind-auction') {
    const lineups = (board.lineups ?? {}) as Record<string, { item: string; price: number }[]>;
    for (const who of ['creator', 'cohost'] as const) sides[who] = (lineups[who] ?? []).map((row) => ({ item: row.item, price: row.price }));
  } else if (board?.format === 'blind-ranking') {
    const boards = (board.boards ?? {}) as Record<string, (string | null)[]>;
    for (const who of ['creator', 'cohost'] as const) sides[who] = (boards[who] ?? []).filter((name): name is string => !!name).map((item) => ({ item }));
  }
  const produce = JSON.parse(await fsp.readFile(path.join(dir, 'produce.json'), 'utf8').catch(() => '{}')) as { shorts?: { title?: string; rank?: number; score?: number }[] };
  const shorts = (produce.shorts ?? [])
    .filter((s) => typeof s.title === 'string' && s.title.trim())
    .map((s) => ({ title: s.title!.trim(), ...(typeof s.rank === 'number' ? { rank: s.rank } : {}), ...(typeof s.score === 'number' ? { score: s.score } : {}) }))
    .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
  const [, y, mo, d, h, mi, s] = id;
  return {
    sessionId,
    deckId,
    format: String(board?.format ?? ''),
    at: `${y}-${mo}-${d}T${h}:${mi}:${s}Z`,
    ...sides,
    shorts,
    ...(lastT !== undefined ? { minutes: Math.round((lastT / 60) * 10) / 10 } : {}),
  };
}

export interface ResearchOptions {
  projects?: string;
  repo?: string;
  persona?: string;
  now?: number;
  /**
   * This week's topics: what is on file by default (no search). The showrunner passes weekTopics, or a
   * refresh when the producer's model is on. A source that says `from` is named in the research's line.
   */
  trends?: (now: number) => Promise<WeekTopics | { at: string; trends: Trend[]; from?: string } | null>;
  pictureExists?: (rel: string) => boolean;
  /** Read the pair record (P04). False: none, as for research that must not touch it. A test may hand its own reader. */
  pair?: false | ((persona: string) => Promise<PairFacts | null>);
}

/** Gather everything the producer reads, from this computer. Never throws for a missing source: it says so in `sources`. */
export async function gatherResearch(opts: ResearchOptions = {}): Promise<Research> {
  const now = opts.now ?? Date.now();
  const projects = opts.projects ?? projectsDir;
  const repo = opts.repo ?? repoRoot;
  const persona = opts.persona ?? 'gremlin';
  const out = emptyResearch(now);
  const decksFolder = path.join(repo, 'games', 'decks');
  out.pictureExists = opts.pictureExists ?? ((rel) => fs.existsSync(path.join(decksFolder, 'pictures', ...rel.split('/'))));
  out.rejectedPictures = new Set((await readRejected(path.join(decksFolder, 'pictures'))).keys());
  const source = (name: string, state: 'used' | 'unavailable' | 'stale', detail: string) => out.sources.push({ name, state, detail });

  // This week's topics.
  try {
    const found = opts.trends ? await opts.trends(now) : { at: '', trends: await keptTrends(now) };
    const onFile = opts.trends ? null : JSON.parse(await fsp.readFile(path.join(projects, '_plan', 'trends.json'), 'utf8').catch(() => 'null')) as { at?: string } | null;
    const at = found?.at || onFile?.at || null;
    const free = found && 'from' in found && found.from === 'free feeds';
    // When the free feeds were simply not gathered for the day, that is the free fix; a look-up needs the model.
    const fix = opts.trends ? 'Press Prepare today to gather them from the free feeds, or turn the producer\'s model on to look them up.' : 'Turn the producer\'s model on to look them up.';
    if (found?.trends.length) {
      out.trends = found.trends;
      out.trendsAt = at;
      if (free) out.trendsSource = FREE_TOPICS;
      source('This week\'s topics', 'used', free ? `${found.trends.length} topics from free feeds, gathered ${at ? at.slice(0, 10) : 'recently'} (projects/_stream/topics).` : `${found.trends.length} topics looked up ${at ? at.slice(0, 10) : 'recently'} (projects/_plan/trends.json).`);
    } else if (at && now - Date.parse(at) >= STALE_AFTER_MS) {
      out.trendsAt = at;
      source('This week\'s topics', 'stale', `The topics on file were looked up ${at.slice(0, 10)}, more than a week ago, so none is used. ${opts.trends ? fix : 'Turn the producer\'s model on to look again.'}`);
    } else source('This week\'s topics', 'unavailable', `No topics on file. ${fix}`);
  } catch (err) {
    source('This week\'s topics', 'unavailable', `Could not be read: ${err instanceof Error ? err.message : String(err)}`);
  }

  // The research notes.
  const themesFile = path.join(repo, 'research', 'themes.md');
  const themesText = await fsp.readFile(themesFile, 'utf8').catch(() => '');
  if (themesText) {
    out.themes = parseThemes(themesText);
    const read = themesText.match(/Read on (\d{4}-\d\d-\d\d)/)?.[1];
    source('Research notes', 'used', `${out.themes.length} themes with view counts from research/themes.md${read ? ` (read ${read})` : ''}, and research/what-works.md.`);
  } else source('Research notes', 'unavailable', 'research/themes.md is missing.');

  // What Joel is into, and what he picked from the morning pitches.
  const interests = await loadInterests(projects).catch(() => null);
  if (interests) {
    out.interests = interests.interests;
    source('Joel\'s interests', 'used', `${interests.interests.length} interests on file (projects/_memory/creator.interests.json), updated ${interests.updatedAt.slice(0, 10)}.`);
  }
  out.picked = await pickedDecks(projects).catch(() => new Set<string>());

  // The decks, whole.
  for (const file of (await fsp.readdir(decksFolder).catch(() => [] as string[])).filter((f) => f.endsWith('.json'))) {
    try {
      const full = path.join(decksFolder, file);
      const deck = check(JSON.parse(await fsp.readFile(full, 'utf8')) as Deck, file);
      out.decks.push(deck);
      out.deckWrittenAt[deck.id] = (await fsp.stat(full)).mtimeMs;
    } catch {
      // (A deck that does not load is not offered; the deck list says why elsewhere.)
    }
  }
  source('Decks', out.decks.length ? 'used' : 'unavailable', `${out.decks.length} decks in games/decks.`);

  // Past games.
  const sessions = (await fsp.readdir(projects).catch(() => [] as string[])).filter((d) => SESSION_ID.test(d));
  for (const sessionId of sessions) {
    const game = await pastGame(path.join(projects, sessionId), sessionId).catch(() => null);
    if (game) out.past.push(game);
  }
  out.past.sort((a, b) => b.at.localeCompare(a.at));

  // The record between the two of them: who won each game, what is disputed, the stake (a file read;
  // rebuilt from the session folders when one is newer than it).
  if (opts.pair !== false) {
    try {
      const facts = opts.pair ? await opts.pair(persona) : await pairFacts(persona, { projects, repo });
      out.pair = facts && (facts.rows.length || facts.stake) ? facts : null;
      if (out.pair) {
        const bySession = new Map(out.pair.rows.map((row) => [row.sessionId, row.winner]));
        for (const game of out.past) {
          const winner = bySession.get(game.sessionId);
          if (winner) game.winner = winner;
        }
        const { score } = out.pair;
        source('The record between them', 'used', `${out.pair.rows.length} recorded game${out.pair.rows.length === 1 ? '' : 's'} on the pair record: ${score.games} with a result, ${score.disputed} disputed${out.pair.stake ? ', and a stake on the line' : ''}.`);
      }
      // (With no record nothing is said: the batch is what it was before there was one.)
    } catch (err) {
      out.pair = null;
      source('The record between them', 'unavailable', `Could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  source('Past games', out.past.length ? 'used' : 'unavailable', out.past.length ? `${out.past.length} recorded games, the latest ${out.past[0]!.at.slice(0, 10)}; ${out.past.filter((p) => p.shorts.length).length} with Shorts cut from them. No post has measured views yet unless the Learning tab says so.` : 'No recorded game found.');

  // Gremlin's standing and memory.
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(repo, 'personas', `${persona}.json`), 'utf8')) as { takes?: PersonaStanding['takes']; always?: { loves?: string[]; hates?: string[] } };
    out.persona = { takes: raw.takes ?? [], loves: raw.always?.loves ?? [], hates: raw.always?.hates ?? [] };
    source('Gremlin\'s standing opinions', 'used', `${out.persona.takes.length} takes, ${out.persona.loves.length} loves and ${out.persona.hates.length} hates (personas/${persona}.json).`);
  } catch {
    source('Gremlin\'s standing opinions', 'unavailable', `personas/${persona}.json could not be read.`);
  }
  try {
    const character = JSON.parse(await fsp.readFile(path.join(projects, '_memory', `${persona}.character.json`), 'utf8')) as { wants?: Record<string, { want?: number; why?: string }> };
    for (const [name, want] of Object.entries(character.wants ?? {})) if (typeof want.want === 'number') out.wants[plainName(name)] = { want: want.want, why: String(want.why ?? '') };
    source('What Gremlin wanted before', 'used', `${Object.keys(out.wants).length} things he has rated (projects/_memory/${persona}.character.json).`);
  } catch {
    source('What Gremlin wanted before', 'unavailable', 'No character file yet.');
  }
  try {
    const rows = (await fsp.readFile(path.join(projects, '_memory', `${persona}.table.jsonl`), 'utf8'))
      .split('\n')
      .flatMap((line) => {
        try {
          const row = JSON.parse(line) as { kind?: string; text?: string; at?: string };
          return row.text && row.kind ? [{ kind: row.kind, text: row.text, at: row.at ?? '' }] : [];
        } catch {
          return [];
        }
      });
    out.bits = rows.filter((row) => row.kind === 'running-bit' || row.kind === 'happened').sort((a, b) => b.at.localeCompare(a.at));
    source('Running bits', 'used', `${out.bits.filter((b) => b.kind === 'running-bit').length} running bits and ${out.bits.filter((b) => b.kind === 'happened').length} remembered moments.`);
  } catch {
    source('Running bits', 'unavailable', 'No memory table yet.');
  }
  return out;
}

/** Whether a text is about this thing: its whole name, or a distinctive word of it. */
export function mentions(text: string, name: string): boolean {
  const plain = plainName(name);
  // As a whole word (a plural allowed), never inside another: 'age' is not in 'garbage' or 'message'.
  // (plainName leaves only letters, digits, spaces, hyphens and apostrophes, so the name is safe in a pattern.)
  if (plain.length >= 3 && new RegExp(`(?<![a-z0-9])${plain}(?:s|es)?(?![a-z0-9])`).test(text.toLowerCase())) return true;
  const marks = thingMarks(name);
  return marks.length > 0 && bearsMark(text, marks);
}

/** The topic a deck rides, if any: its title, goal or items name the topic or several of its names. */
export function trendOf(deck: Deck, trends: Trend[]): Trend | null {
  const about = [deck.title, 'goal' in deck ? deck.goal : '', 'topic' in deck ? deck.topic : '', 'news' in deck ? (deck.news ?? '') : ''].join(' ');
  let best: { trend: Trend; hits: number } | null = null;
  for (const trend of trends) {
    const topicWords = thingMarks(trend.topic).filter((mark) => mark[0]!.length >= 4);
    const named = topicWords.length > 0 && topicWords.filter((mark) => bearsMark(about, [mark])).length >= Math.min(2, topicWords.length);
    // A word several of the topic's names share ('State' in Ohio State, Penn State, Boise State) says
    // nothing about which one is meant, so it is no hit: the state of Leonida is not a football team.
    const shared = new Set<string>();
    const seen = new Set<string>();
    for (const thing of trend.things) for (const [word] of new Set(thingMarks(thing).map((mark) => mark[0]!)).entries()) (seen.has(word) ? shared : seen).add(word);
    const named1 = (thing: string) => {
      const plain = plainName(thing);
      if (plain.length >= 3 && new RegExp(`(?<![a-z0-9])${plain}(?:s|es)?(?![a-z0-9])`).test(about.toLowerCase())) return true;
      const own = thingMarks(thing).filter((mark) => !shared.has(mark[0]!));
      return own.length > 0 && bearsMark(about, own);
    };
    const hits = trend.things.filter((thing) => deck.items.some((item) => plainName(item.name) === plainName(thing)) || named1(thing)).length;
    const score = (named ? 3 : 0) + hits;
    if (score >= 3 && (!best || score > best.hits)) best = { trend, hits: score };
  }
  return best?.trend ?? null;
}

/** Whether an item has its picture, by this research's view of the disk. */
export const pictured = (research: Pick<Research, 'pictureExists'>, item: Deck['items'][number]) => hasPicture(item, research.pictureExists);
