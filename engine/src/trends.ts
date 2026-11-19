import fsp from 'node:fs/promises';
import path from 'node:path';
import { projectsDir } from './config.js';
import { geminiKey } from './live/gemini-live.js';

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

const ASK = (today: string) => `Today is ${today}. Search for what people online are talking about most THIS WEEK, in English-speaking countries, of the kind friends argue about for fun: a game, film, series, album or product that has just come out or is about to; a big match, fight, final, draft or award show; a celebrity or creator story everyone has a side on; a meme, a food or a brand having a moment; a ranking or list that has people angry.

Give the twelve biggest. Leave out anything a party game should not be made of: deaths, disasters, wars, crimes and trials, abuse, illness, elections and party politics.

For each one, the "things" are what a game would be played with: the eight to fourteen best known names inside it or around it (the characters, every entry in the series, the artists, the teams, the rivals it is being compared with). Use the exact names people say. Only what your search results support: no guesses.

Reply with JSON only, no code fence:
{"trends":[{"topic":"three to six words","what":"one sentence: what happened and when","argued":"one sentence: what people are split on","things":["...", "..."]}]}`;

/** Things a game is not made of, whatever the search brought back. */
const NOT_A_GAME = /\b(dead|dies|died|death|killed|murder|shooting|war|earthquake|hurricane|crash|rape|assault|abuse|trial|convict\w*|sentenc\w*|lawsuit|arrest\w*|cancer|election|suicide)\b/i;

const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The search model's reply as topics, with anything unfit for a game or too thin to play dropped. */
export function parseTrends(reply: string): Trend[] {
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
      console.log(`[trends] the search model refused (${res.status})`);
      return null;
    }
    const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
    const text = (json.candidates?.[0]?.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? '').join('');
    const trends = parseTrends(text);
    return trends.length ? trends : null;
  } catch (err) {
    console.log(`[trends] could not look: ${err instanceof Error ? err.message : err}`);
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

/** The topics as the planner reads them. */
export const trendLines = (trends: Trend[]) => trends.map((t, i) => `${i + 1}. ${t.topic}. ${t.what}${t.argued ? ` Split on: ${t.argued}` : ''} Names: ${t.things.join(', ')}.`).join('\n');

/** The topic a planner's pick says it rides, matched loosely: it is asked for the topic's words back. */
export function trendFor(trends: Trend[], named: unknown): Trend | undefined {
  if (typeof named === 'number') return trends[named - 1];
  const want = clean(named, 80).toLowerCase();
  if (!want) return undefined;
  return trends.find((t) => t.topic.toLowerCase() === want) ?? trends.find((t) => t.topic.toLowerCase().includes(want) || want.includes(t.topic.toLowerCase()));
}

/** What the deck writer is told about a topic newer than it knows. */
export const trendNotes = (t: Trend) => `${t.topic}. ${t.what} People are split on: ${t.argued || 'whether it lives up to the talk'}. Names in it: ${t.things.join(', ')}.`;
