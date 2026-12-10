import fsp from 'node:fs/promises';
import path from 'node:path';
import { projectsDir } from './config.js';
import { geminiKey } from './live/gemini-live.js';
import { checkModels, noteGeminiCall } from './budget/budget.js';

/**
 * What everybody is talking about this week.
 *
 * A game about the thing that came out on Thursday is found by people who are already looking for that
 * thing, and a stranger scrolling past already has a side. The models that plan and write games know
 * nothing newer than their training, so this asks one that can search, keeps what it found for a day
 * and a half, and hands the planner both the topics and the names in them.
 */

export interface Trend {
  /** What it is, in a few words: "GTA 6 is out". */
  topic: string;
  /** What happened and when, one sentence. */
  what: string;
  /** What people are split on about it. */
  argued: string;
  /** Names in it a game can be played with: characters, entries in the series, people, places. */
  things: string[];
}

interface Kept {
  at: string;
  trends: Trend[];
}

const file = path.join(projectsDir, '_plan', 'trends.json');
const MODEL = 'gemini-3.8-flash';
/** Older than this and it is looked up again. */
export const FRESH_FOR_MS = 36 * 3_600_000;
/** Older than this and it is not used at all: last week's topic played as this week's looks out of touch. */
export const STALE_AFTER_MS = 8 * 24 * 3_600_000;

const ASK = (today: string) => `Today is ${today}. Search the web first: answer only from what your searches find, never from memory. Find what people online are talking about most THIS WEEK (the last seven days, or coming in the next seven), in English-speaking countries, of the kind friends argue about for fun: a game, film, series, album or product that has just come out or is about to; a big match, fight, final, draft or award show; a celebrity or creator story everyone has a side on; a meme, a food or a brand having a moment; a ranking or list that has people angry.

Give the twelve biggest. Leave out anything a party game should not be made of: deaths, disasters, wars, crimes and trials, abuse, illness, elections and party politics.

For each one, the "things" are what a game would be played with: the eight to fourteen best known names inside it or around it (the characters, every entry in the series, the artists, the teams, the rivals it is being compared with). Use the exact names people say. Only what your search results support: no guesses.

Reply with JSON only, no code fence:
{"trends":[{"topic":"three to six words","date":"YYYY-MM-DD: the day it happened or comes out","what":"one sentence: what happened and when","argued":"one sentence: what people are split on","things":["...", "..."]}]}`;

/** Things a game is not made of, whatever the search brought back. */
const NOT_A_GAME = /\b(dead|dies|died|death|killed|murder|shooting|war|earthquake|hurricane|crash|rape|assault|abuse|trial|convict\w*|sentenc\w*|lawsuit|arrest\w*|cancer|election|suicide)\b/i;

const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The search model's reply as topics, with anything unfit for a game or too thin to play dropped. */
/** A topic dated more than this far back, or this far ahead, is not this week's. */
const OLDEST_MS = 10 * 24 * 3_600_000;
const FURTHEST_MS = 21 * 24 * 3_600_000;

/**
 * Whether a topic is this week's by the date the search gave it, or, with no date, by naming no earlier
 * year than this one: a model that answered from memory gave "Spotify Wrapped 2024" in December 2026.
 */
function thisWeeks(entry: Record<string, unknown>, text: string, now: number): boolean {
  const date = typeof entry.date === 'string' ? Date.parse(entry.date.slice(0, 10)) : NaN;
  if (Number.isFinite(date)) return date >= now - OLDEST_MS && date <= now + FURTHEST_MS;
  const year = new Date(now).getUTCFullYear();
  return !(text.match(/\b(?:19|20)\d{2}\b/g) ?? []).some((said) => Number(said) < year - (new Date(now).getUTCMonth() === 0 ? 1 : 0));
}

export function parseTrends(reply: string, now: number = Date.now()): Trend[] {
  let raw: { trends?: unknown };
  try {
    raw = JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] ?? '') as typeof raw;
  } catch {
    return [];
  }
  const out: Trend[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(raw.trends) ? (raw.trends as Record<string, unknown>[]) : []) {
    const topic = clean(entry?.topic, 60);
    const what = clean(entry?.what, 220);
    const argued = clean(entry?.argued, 220);
    const things = [...new Set((Array.isArray(entry?.things) ? entry.things : []).map((thing) => clean(thing, 50)).filter(Boolean))].slice(0, 14);
    const key = topic.toLowerCase();
    if (!topic || !what || seen.has(key) || things.length < 5) continue;
    if (NOT_A_GAME.test(`${topic} ${what}`)) continue;
    if (!thisWeeks(entry, `${topic} ${what}`, now)) continue;
    seen.add(key);
    out.push({ topic, what, argued, things });
  }
  return out.slice(0, 12);
}

/** Ask the searching model. Null when there is no key or it could not answer. */
export async function findTrends(now = new Date()): Promise<Trend[] | null> {
  const key = geminiKey();
  if (!key) return null;
  try {
    checkModels(); // a spent model budget: no search, as with no key (budget/budget.ts)
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: ASK(now.toDateString()) }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 12000 },
      }),
      signal: AbortSignal.timeout(150_000),
    });
    if (!res.ok) {
      console.error(`[trends] the search model refused (${res.status})`);
      return null;
    }
    const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; groundingMetadata?: { webSearchQueries?: string[] } }[] };
    noteGeminiCall(json, 'trends search');
    // A reply that never searched is the model's memory, not this week: keep what is on file instead.
    if (!json.candidates?.[0]?.groundingMetadata?.webSearchQueries?.length) {
      console.error('[trends] the search model answered without searching, so its topics were not used');
      return null;
    }
    const text = (json.candidates?.[0]?.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? '').join('');
    const trends = parseTrends(text, now.getTime());
    return trends.length ? trends : null;
  } catch (err) {
    console.error(`[trends] could not look: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

async function kept(): Promise<Kept | null> {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8')) as Kept;
  } catch {
    return null;
  }
}

/**
 * This week's topics: what is on file while it is fresh, looked up again when it is not. With no way
 * to look, what is on file is used until it is a week old, and after that nothing is.
 */
export async function currentTrends(now = Date.now(), look: typeof findTrends = findTrends, again = false): Promise<{ at: string; trends: Trend[] }> {
  const have = await kept();
  const age = have ? now - Date.parse(have.at) : Infinity;
  if (have && age < FRESH_FOR_MS && !again) return have;
  const found = await look(new Date(now));
  if (found) {
    const fresh = { at: new Date(now).toISOString(), trends: found };
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, JSON.stringify(fresh, null, 2));
    return fresh;
  }
  return have && age < STALE_AFTER_MS ? have : { at: new Date(now).toISOString(), trends: [] };
}

/**
 * This week's topics as they are on file, with nothing looked up: for a live session, where the cohost
 * may bring one up when the talk has gone quiet (see cohost/initiative.ts). A session never pays for a
 * search of its own, so what the planner last found is what there is, and after a week it is nothing.
 */
export async function keptTrends(now = Date.now()): Promise<Trend[]> {
  const have = await kept();
  return have && Array.isArray(have.trends) && now - Date.parse(have.at) < STALE_AFTER_MS ? have.trends : [];
}

/** The topics as the planner reads them. */
export const trendLines = (trends: Trend[]) => trends.map((t, i) => `${i + 1}. ${t.topic}. ${t.what}${t.argued ? ` Split on: ${t.argued}` : ''} Names: ${t.things.join(', ')}.`).join('\n');

/** The topic a planner's pick says it rides, matched loosely: it is asked for the topic's words back. */
export function trendFor(trends: Trend[], named: unknown): Trend | undefined {
  if (typeof named === 'number') return trends[named - 1];
  const want = clean(named, 80).toLowerCase();
  if (!want) return undefined;
  return trends.find((t) => t.topic.toLowerCase() === want) ?? trends.find((t) => t.topic.toLowerCase().includes(want) || want.includes(t.topic.toLowerCase()));
}

/**
 * What the web says today about the things a game will be played with. The models that write a deck
 * and play it stop knowing about a year back: asked to rank the missions of a game that came out this
 * morning, they would make them up, and the cohost spoke of the game as not yet out.
 */
export interface LookedUp {
  /** What has happened in the last year that the theme rests on, as plain fact. Empty when nothing has. */
  news: string;
  things: { name: string; facts: string[] }[];
}

const LOOK_UP = (today: string, theme: string, game: string, notes: string) => `Today is ${today}. A party game for a video is being made: ${game}. Its theme, as the maker typed it: "${theme}".${notes ? ` It rides this news: ${notes}` : ''}

Search the web for what the game would be played with, and report only what is published and true today. If the theme is about something released or announced in the last twelve months, the things are its own parts where the theme asks for them (its characters, missions, songs, episodes, places, features), by their exact published names. If the theme compares it with older things, give those too. If you cannot find enough that is published, give fewer: never invent a name or a detail.

Reply with JSON only, no code fence:
{"news":"if anything in the theme is from the last twelve months: two or three plain sentences saying what happened and when, as fact, for someone who has heard nothing since last year. Otherwise an empty string.",
 "things":[{"name":"exact name","facts":["a true thing about it that two friends could argue from, twelve words or fewer", "..."]}]}
Ten to sixteen things, three to five facts each: at least one that everybody knows, and at least one that only someone who follows this closely would bring up (who nearly got the part, the issue it happened in, the record it broke).`;

export function parseLookUp(reply: string): LookedUp | null {
  let raw: { news?: unknown; things?: unknown };
  try {
    raw = JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] ?? '') as typeof raw;
  } catch {
    return null;
  }
  const things: LookedUp['things'] = [];
  for (const entry of Array.isArray(raw.things) ? (raw.things as Record<string, unknown>[]) : []) {
    const name = clean(entry?.name, 60);
    const facts = (Array.isArray(entry?.facts) ? entry.facts : []).map((fact) => clean(fact, 120)).filter(Boolean).slice(0, 5);
    if (name && !NOT_A_GAME.test(name) && !things.some((thing) => thing.name.toLowerCase() === name.toLowerCase())) things.push({ name, facts });
  }
  const news = clean(raw.news, 500);
  return things.length || news ? { news: NOT_A_GAME.test(news) ? '' : news, things: things.slice(0, 16) } : null;
}

/** Look the theme up. Null when there is no key or the search could not answer: the deck is then written from memory, as before. */
export async function lookUp(theme: string, game: string, notes = '', now = new Date()): Promise<LookedUp | null> {
  const key = geminiKey();
  if (!key || !theme.trim()) return null;
  try {
    checkModels();
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: LOOK_UP(now.toDateString(), theme, game, notes) }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 8000 },
      }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) {
      console.error(`[decks] the search model refused the look-up (${res.status})`);
      return null;
    }
    const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
    noteGeminiCall(json, 'deck theme look-up');
    return parseLookUp((json.candidates?.[0]?.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? '').join(''));
  } catch (err) {
    console.error(`[decks] could not look the theme up: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

/**
 * Something the creator has just told the cohost as news. The cohost's knowledge stops about a year
 * back, and told that an actor had been cast it called the creator a liar four times and laughed at
 * them. A friend who follows this stuff says "wait, really?" and then knows all about it. So it is
 * looked up while they are still talking about it, and the cohost is handed what is true.
 */
export interface Checked {
  verdict: 'true' | 'false' | 'unclear';
  what: string;
  details: string[];
}

const CHECK = (today: string, said: string, about: string) => `Today is ${today}. On a live show about ${about || 'pop culture'}, one host has just told the other this, as news: "${said}"

Search the web and say whether it is true as of today. Reply with JSON only, no code fence:
{"verdict":"true | false | unclear","what":"one or two plain sentences: what is actually the case, and when it happened or was reported","details":["three short things a fan who follows this closely would bring up about it: who else was up for it, what it means, what people are saying; twelve words or fewer each"]}
If it is a rumour or reported but not confirmed, the verdict is "unclear" and "what" says exactly how far it has got.`;

export function parseChecked(reply: string): Checked | null {
  try {
    const raw = JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] ?? '') as { verdict?: unknown; what?: unknown; details?: unknown };
    const verdict = /^true/i.test(String(raw.verdict)) ? 'true' : /^false/i.test(String(raw.verdict)) ? 'false' : 'unclear';
    const what = clean(raw.what, 320);
    const details = (Array.isArray(raw.details) ? raw.details : []).map((detail) => clean(detail, 110)).filter(Boolean).slice(0, 3);
    return what ? { verdict, what, details } : null;
  } catch {
    return null;
  }
}

export async function checkClaim(said: string, about = '', now = new Date()): Promise<Checked | null> {
  const key = geminiKey();
  if (!key || said.trim().split(/\s+/).length < 4) return null;
  try {
    checkModels();
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: CHECK(now.toDateString(), said.slice(0, 300), about) }] }], tools: [{ google_search: {} }], generationConfig: { temperature: 0.1, maxOutputTokens: 3000 } }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
    noteGeminiCall(json, 'news check');
    return parseChecked((json.candidates?.[0]?.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? '').join(''));
  } catch {
    return null;
  }
}

/** What the cohost is told once the news has been looked up. */
export function checkedNote(said: string, found: Checked): string {
  const lead = found.verdict === 'true' ? 'It is TRUE.' : found.verdict === 'false' ? 'It is NOT true.' : 'It is not settled.';
  const own = found.verdict === 'true' ? ' If you doubted them, they were right and you were behind: say so, loudly, and then have a take on it.' : found.verdict === 'false' ? ' You can tell them so, with what is actually the case.' : '';
  return `They told you: "${said.trim().slice(0, 160)}". It has just been looked up. ${lead} ${found.what}${found.details.length ? ` What a fan would bring up: ${found.details.join('; ')}.` : ''}${own} Bring it into your next line or two in your own words, as someone who follows this stuff: never say that you looked it up or were told.`;
}

/** What the deck writer is told about a topic newer than it knows. */
export const trendNotes = (t: Trend) => `${t.topic}. ${t.what} People are split on: ${t.argued || 'whether it lives up to the talk'}. Names in it: ${t.things.join(', ')}.`;
