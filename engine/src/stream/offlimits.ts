import fsp from 'node:fs/promises';
import path from 'node:path';
import { repoRoot } from '../config.js';
import type { Candidate } from './candidates.js';

/**
 * What the stream planner never puts in the automatic plan: deaths, violence, crimes against people,
 * children, someone's health, music videos, and whatever channels and words Joel lists himself
 * (config/stream-off-limits.json, his to edit). Each thing left out is listed with the reason, and Joel
 * can put any of it back.
 *
 * A post found by a search whose author is not on Joel's list is never planned by itself either: it is
 * listed as "author not on your list". (A stranger's words go on the stream only once Joel has read them.)
 *
 * This is plain word matching: no model reads anything. It errs towards leaving out, because a thing left
 * out costs one press to restore and a death read out as a joke cannot be taken back.
 */

export interface OffLimitsTopic {
  id: string;
  label: string;
  patterns: string[];
}

export interface OffLimits {
  v: 1;
  topics: OffLimitsTopic[];
  /** Sources or authors never planned, matched whole and in any case. */
  neverChannels: string[];
  /** Words never planned when a title carries them. */
  neverTitleWords: string[];
  /** What marks a video as music: never planned, never the react. */
  musicPatterns: string[];
  /** Why the list in use is not the file's, in plain words. */
  problem?: string;
}

/** Why a thing was left out: one of the topics, the never-lists, music, or a stranger's post. */
export interface LeftOutWhy {
  id: string;
  label: string;
}

/** The list as shipped, used when the file is missing or broken. The same as config/stream-off-limits.json. */
export const DEFAULT_OFF_LIMITS: OffLimits = {
  v: 1,
  topics: [
    { id: 'deaths', label: 'a death', patterns: ['dead', 'dies', 'died', 'death', 'deaths', 'killed', 'killing', 'murder*', 'funeral', 'obituary', 'passed away', 'fatal*', 'body found', 'bodies'] },
    { id: 'violence', label: 'violence', patterns: ['shooting', 'shootings', 'shot dead', 'gunman', 'gunfire', 'stabbed', 'stabbing', 'massacre', 'bombing', 'airstrike*', 'terror*', 'hostage*', 'war crimes', 'violent attack'] },
    { id: 'crimes', label: 'a crime against a person', patterns: ['rape*', 'sexual assault', 'sexually assaulted', 'assault*', 'abuse*', 'abusing', 'kidnap*', 'trafficking', 'groom*', 'stalk*', 'harass*', 'domestic violence'] },
    { id: 'minors', label: 'a child or a minor', patterns: ['child', 'children', 'toddler', 'baby', 'babies', 'minors', 'underage', 'teen', 'teens', 'teenager*', 'schoolboy', 'schoolgirl', 'pupil*', 'year-old boy', 'year-old girl'] },
    { id: 'health', label: "someone's health", patterns: ['diagnos*', 'overdose*', 'self-harm', 'self harm', 'suicid*', 'cancer', 'hospitali*', 'terminal illness', 'rehab', 'eating disorder'] },
  ],
  neverChannels: [],
  neverTitleWords: [],
  musicPatterns: ['official video', 'official music video', 'lyric video', 'lyrics', 'VEVO', '- Topic', '(Audio)', 'official audio', 'music video'],
};

export const MUSIC: LeftOutWhy = { id: 'music', label: 'a music video' };
export const UNVETTED: LeftOutWhy = { id: 'unvetted', label: 'author not on your list' };

export const offLimitsFile = (repo = repoRoot) => path.join(repo, 'config', 'stream-off-limits.json');

const strings = (value: unknown, max = 80): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((one): one is string => typeof one === 'string').map((one) => one.replace(/\s+/g, ' ').trim().slice(0, max)).filter(Boolean))] : [];

/** The list as it is used: anything not shaped right is left out, and said. */
export function readOffLimits(raw: unknown): OffLimits {
  const from = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const wrong: string[] = [];
  const topics: OffLimitsTopic[] = [];
  for (const entry of Array.isArray(from.topics) ? (from.topics as Record<string, unknown>[]) : []) {
    const id = typeof entry?.id === 'string' ? entry.id.trim().slice(0, 40) : '';
    const label = typeof entry?.label === 'string' ? entry.label.trim().slice(0, 60) : '';
    const patterns = strings(entry?.patterns);
    if (!id || !label || !patterns.length) {
      wrong.push(`the topic ${id ? `"${id}"` : 'with no id'} needs an id, a label and some patterns`);
      continue;
    }
    topics.push({ id, label, patterns });
  }
  if (!Array.isArray(from.topics)) wrong.push('it lists no topics, so the shipped ones are used');
  return {
    v: 1,
    topics: Array.isArray(from.topics) ? topics : DEFAULT_OFF_LIMITS.topics,
    neverChannels: strings(from.neverChannels),
    neverTitleWords: strings(from.neverTitleWords),
    musicPatterns: Array.isArray(from.musicPatterns) ? strings(from.musicPatterns) : DEFAULT_OFF_LIMITS.musicPatterns,
    ...(wrong.length ? { problem: `Check config/stream-off-limits.json: ${wrong.join('; ')}.` } : {}),
  };
}

/** The list on file. A missing or broken file is the shipped list, with a line saying so. Never a throw. */
export async function loadOffLimits(repo = repoRoot): Promise<OffLimits> {
  const text = await fsp.readFile(offLimitsFile(repo), 'utf8').catch(() => null);
  if (text === null) return { ...DEFAULT_OFF_LIMITS, problem: 'config/stream-off-limits.json is missing, so the shipped list is used. Bring it back from git.' };
  try {
    return readOffLimits(JSON.parse(text));
  } catch {
    return { ...DEFAULT_OFF_LIMITS, problem: 'config/stream-off-limits.json cannot be read (it is not valid JSON), so the shipped list is used. Fix the file, or bring it back from git.' };
  }
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A pattern as a whole-word match: "murder*" matches "murdered", and spaces match any run of space. */
function wordPattern(pattern: string): RegExp {
  const open = pattern.endsWith('*');
  const body = escape(open ? pattern.slice(0, -1) : pattern).replace(/\s+/g, '\\s+');
  const start = /^[\p{L}\p{N}]/u.test(pattern) ? '(?<![\\p{L}\\p{N}])' : '';
  const end = open ? '[\\p{L}\\p{N}]*' : '';
  const stop = /[\p{L}\p{N}]\*?$/u.test(pattern) ? '(?![\\p{L}\\p{N}])' : '';
  return new RegExp(`${start}${body}${end}${stop}`, 'iu');
}

const compiled = new WeakMap<OffLimits, { topics: { why: LeftOutWhy; tests: RegExp[] }[]; words: RegExp[]; music: string[]; channels: Set<string> }>();
function prepared(list: OffLimits) {
  let have = compiled.get(list);
  if (!have) {
    have = {
      topics: list.topics.map((topic) => ({ why: { id: topic.id, label: topic.label }, tests: topic.patterns.map(wordPattern) })),
      words: list.neverTitleWords.map(wordPattern),
      music: list.musicPatterns.map((one) => one.toLowerCase()),
      channels: new Set(list.neverChannels.map((one) => one.toLowerCase().replace(/^@/, ''))),
    };
    compiled.set(list, have);
  }
  return have;
}

/** Whether a video is music: YouTube files it under Music, or its title or channel carries one of the music marks. */
export function isMusic(c: Pick<Candidate, 'kind' | 'title' | 'source' | 'music'>, list: OffLimits = DEFAULT_OFF_LIMITS): boolean {
  if (c.kind !== 'video') return false;
  if (c.music) return true;
  const said = `${c.title} ${c.source}`.toLowerCase();
  return prepared(list).music.some((mark) => said.includes(mark));
}

/**
 * Why a candidate is kept out of the automatic plan, or null when it may be planned. The never-lists come
 * first, then the topics (in the list's order), then music, then a stranger's post. Its title, its
 * description and a post's words are read.
 */
export function leftOutReason(c: Pick<Candidate, 'kind' | 'title' | 'source' | 'summary' | 'text' | 'author' | 'music' | 'vetted'>, list: OffLimits = DEFAULT_OFF_LIMITS): LeftOutWhy | null {
  const p = prepared(list);
  const who = [c.source, c.author ?? ''].map((one) => one.toLowerCase().replace(/^@/, ''));
  if (who.some((one) => one && p.channels.has(one))) return { id: 'never-channel', label: 'a channel or author on your never list' };
  if (p.words.some((test) => test.test(c.title))) return { id: 'never-word', label: 'a word on your never list' };
  const texts = [c.title, c.summary ?? '', c.text ?? ''];
  for (const topic of p.topics) if (texts.some((text) => text && topic.tests.some((test) => test.test(text)))) return topic.why;
  if (isMusic(c, list)) return MUSIC;
  if (c.kind === 'post' && !c.vetted) return UNVETTED;
  return null;
}
