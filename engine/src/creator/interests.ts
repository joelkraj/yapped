import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck } from '@yapped/shared';
import { projectsDir } from '../config.js';
import { getLlm } from '../llm/llm.js';

/**
 * What Joel is into: a living memory the producer reads when it picks and plans games, seeded from the
 * profile Joel wrote (projects/_memory/creator.profile.md) and brought up to date after every game,
 * stream and hangout from what he says himself.
 *
 * Joel's rules for it, kept here: one mention is never proof; engagement is not approval; talking about a
 * public figure is not support; a recent correction wins; it is an understanding of him, never a content
 * schedule, so it nudges the producer's choices and never decides them alone.
 */

/** confirmed: Joel said so. observed: he showed it in a session. inferred: listed or guessed, to be checked. temporary: tied to something happening now. dislike: he does not want it. unexplored: worth trying on him. */
export type InterestKind = 'confirmed' | 'observed' | 'inferred' | 'temporary' | 'dislike' | 'unexplored';
export const INTEREST_KINDS: InterestKind[] = ['confirmed', 'observed', 'inferred', 'temporary', 'dislike', 'unexplored'];

export interface Interest {
  id: string;
  topic: string;
  category: string;
  kind: InterestKind;
  /** 0 to 1: how sure the memory is that Joel enjoys it (for a dislike: how sure he does not). */
  confidence: number;
  source: 'profile' | 'session' | 'studio';
  firstSeen: string;
  lastSeen: string;
  /** What showed it, newest last (at most five). */
  evidence: { at: string; sessionId?: string; said: string }[];
  /** Sessions that already counted toward it: a session counts once, however often it is read. */
  sessions?: string[];
  /** Fine to bring up on camera. False: Joel's own business, for the producer only. */
  public: boolean;
  /** A note beside the name ("live-action adaptation"). */
  note?: string;
  /** For a temporary interest, or a raised priority: until when (ISO date). */
  until?: string;
  /** Raised for a while (Marvel around Avengers: Doomsday): added to the confidence until `until`. */
  boost?: number;
}

export interface InterestFile {
  v: 1;
  creator: string;
  updatedAt: string;
  /** Per category, the care Joel asked for ("Avoid revealing major spoilers without permission."). */
  rules: Record<string, string[]>;
  interests: Interest[];
}

export const interestsFile = (projects = projectsDir) => path.join(projects, '_memory', 'creator.interests.json');
export const profileFile = (projects = projectsDir) => path.join(projects, '_memory', 'creator.profile.md');

const newId = (at: string) => `${at.slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}`;
export const norm = (text: string) => text.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();

// ---------- Seeding from the profile ----------

/** The Marvel priority Joel asked to look at again after the Avengers: Doomsday release (18 Dec 2026). */
const PRIORITY_UNTIL = '2027-01-15';

function listKind(label: string, sectionSure: boolean): { kind: InterestKind; confidence: number } {
  if (/favou?rite/i.test(label)) return { kind: 'confirmed', confidence: 0.95 };
  if (/confirmed|watched|specifically enjoys/i.test(label)) return { kind: 'confirmed', confidence: 0.8 };
  // "Explore" in a section Joel called a confirmed interest is still his ground; elsewhere it is a guess to try.
  if (/explore|additional|potential/i.test(label)) return sectionSure ? { kind: 'inferred', confidence: 0.5 } : { kind: 'unexplored', confidence: 0.25 };
  return { kind: 'inferred', confidence: 0.5 };
}

const SURE = /confirmed interest|strongest|high content priority|highly interested/i;
const RULE = /^(avoid|do not|don't|distinguish|respect|keep|separate|research emerging|reevaluate)\b/i;

/** The profile Joel wrote, as rows: every listed subject, with how sure it is, and the care asked for per category. */
export function seedFromProfile(text: string, at = new Date().toISOString(), creator = 'Joel'): InterestFile {
  const out: InterestFile = { v: 1, creator, updatedAt: at, rules: {}, interests: [] };
  const byTopic = new Map<string, Interest>();
  let category = '';
  let label = '';
  let sure = false;
  let boost = 0;
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const add = (topic: string, kind: InterestKind, confidence: number, note?: string) => {
    const key = norm(topic);
    if (!key) return;
    const old = byTopic.get(key);
    if (old) {
      // Listed in two places: the surer listing stands.
      if (confidence > old.confidence) Object.assign(old, { kind, confidence, category });
      return;
    }
    const row: Interest = { id: newId(at), topic, category, kind, confidence, source: 'profile', firstSeen: at, lastSeen: at, evidence: [{ at, said: 'In the profile Joel wrote.' }], public: true };
    if (note) row.note = note;
    if (boost) Object.assign(row, { boost, until: PRIORITY_UNTIL });
    byTopic.set(key, row);
    out.interests.push(row);
  };
  for (const line of lines) {
    if (!line) continue;
    const head = line.match(/^(\d+)\.\s+(.+)$/);
    if (head) {
      category = head[2]!.trim();
      label = '';
      // A category is "sure" when its own words say so; read ahead to its next heading.
      const at0 = lines.indexOf(line);
      const body: string[] = [];
      for (const next of lines.slice(at0 + 1)) {
        if (/^\d+\.\s/.test(next) || /^Persistent Learning/i.test(next)) break;
        body.push(next);
      }
      sure = body.some((l) => !l.startsWith('*') && SURE.test(l));
      boost = body.some((l) => /high content priority/i.test(l)) ? 0.2 : 0;
      // The category itself is an interest of his: the profile says he enjoys or is interested in it.
      add(category, 'inferred', sure ? 0.8 : 0.6);
      continue;
    }
    if (/^Persistent Learning/i.test(line)) break;
    if (!category) continue;
    const bullet = line.match(/^[*•-]\s+(.+)$/);
    if (bullet) {
      const [topic, note] = bullet[1]!.split(/\s+[—–-]\s+/);
      const { kind, confidence } = listKind(label, sure);
      add(topic!.trim(), kind, confidence, note?.trim());
      continue;
    }
    if (line.endsWith(':')) {
      label = line;
      continue;
    }
    if (RULE.test(line)) (out.rules[category] ??= []).push(line);
  }
  return out;
}

// ---------- Reading and writing ----------

export async function readInterests(projects = projectsDir): Promise<InterestFile | null> {
  try {
    const file = JSON.parse(await fsp.readFile(interestsFile(projects), 'utf8')) as InterestFile;
    return file && Array.isArray(file.interests) ? file : null;
  } catch {
    return null;
  }
}

export async function saveInterests(file: InterestFile, projects = projectsDir): Promise<void> {
  const target = interestsFile(projects);
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const part = `${target}.${process.pid}.part`;
  await fsp.writeFile(part, JSON.stringify(file, null, 2));
  await fsp.rename(part, target);
}

/** The memory, seeded from the profile the first time it is asked for. Null when there is neither. */
export async function loadInterests(projects = projectsDir): Promise<InterestFile | null> {
  const kept = await readInterests(projects);
  if (kept) return kept;
  const profile = await fsp.readFile(profileFile(projects), 'utf8').catch(() => '');
  if (!profile) return null;
  const seeded = seedFromProfile(profile);
  await saveInterests(seeded, projects);
  return seeded;
}

/** How sure, today: a raised priority counts only until its date, and a temporary interest fades after it. */
export function sureNow(row: Interest, now = Date.now()): number {
  const live = !row.until || Date.parse(row.until) >= now;
  if (row.kind === 'temporary' && !live) return Math.min(row.confidence, 0.2);
  return Math.min(1, row.confidence + (live && row.boost ? row.boost : 0));
}

// ---------- Matching a game to them ----------

/** Single words too common to mean the interest when they turn up in a game ("Dream pizza" is not Dream). */
const TOO_COMMON = new Set(['dream', 'apple', 'success', 'fame', 'motivation', 'discipline', 'ambition', 'competition', 'leadership', 'persuasion', 'negotiation', 'lighting', 'cameras', 'microphones', 'computers', 'smartphones', 'wearables', 'stocks', 'protein', 'nutrition', 'meta', 'fantasy', 'steam', 'parenting']);

/** The names a row is known by: its topic, and for a category ("Marvel, superheroes and cinematic universes") each part. */
export function namesOf(row: Pick<Interest, 'topic'>): string[] {
  const topic = row.topic.replace(/\(.*?\)/g, '').trim();
  if (/\bversus\b/i.test(topic)) return [];
  const parts = topic.split(/,\s*|\s+and\s+/).map((p) => p.trim()).filter(Boolean);
  const names = [topic, ...(parts.length > 1 ? parts : [])];
  return [...new Set(names.map(norm))].filter((n) => n.length >= 3 && !(n.split(' ').length === 1 && TOO_COMMON.has(n)) && n.split(' ').length <= 5);
}

const said = (text: string, name: string) => new RegExp(`(^|[^a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?($|[^a-z0-9])`).test(text);

export interface InterestMatch {
  row: Interest;
  sure: number;
}

/** The interests a game is about: named in its title, goal or topic, or an item that is one by name. Best first. */
export function matchDeck(deck: Pick<Deck, 'title' | 'items'> & { goal?: string; topic?: string; secret?: boolean }, rows: Interest[], now = Date.now()): InterestMatch[] {
  const head = norm([deck.title, deck.goal ?? '', deck.topic ?? ''].join(' '));
  const items = deck.items.map((i) => norm(i.name));
  const found: InterestMatch[] = [];
  for (const row of rows) {
    const names = namesOf(row);
    const hit = names.some((n) => said(head, n) || items.some((item) => item === n || (n.includes(' ') && said(item, n))));
    if (hit) found.push({ row, sure: sureNow(row, now) });
  }
  return found.sort((a, b) => Number(b.row.kind === 'dislike') - Number(a.row.kind === 'dislike') || b.sure - a.sure);
}

/** What the producer adds to a game's weight for Joel's interests, and the reason it gives. */
export function interestWeight(matches: InterestMatch[]): { score: number; reason: string | null; match: InterestMatch | null } {
  if (!matches.length) return { score: 0, reason: null, match: null };
  const dislike = matches.find((m) => m.row.kind === 'dislike');
  if (dislike) return { score: -3, reason: `Joel is not into "${dislike.row.topic}"`, match: dislike };
  const [best, ...rest] = matches;
  const score = best!.sure * 2 + Math.min(0.5, rest.filter((m) => m.sure >= 0.5).length * 0.25);
  const how = best!.row.kind === 'unexplored' ? 'not tried on Joel yet' : best!.row.kind;
  return { score: Math.round(score * 100) / 100, reason: `Joel's interest: "${best!.row.topic}" (${how})`, match: best! };
}

/** The interests to tell a planner about: the surest first, then a few to try, and every dislike. */
export function interestLines(file: InterestFile | null, now = Date.now(), most = 30): string[] {
  if (!file) return [];
  const rows = file.interests.filter((r) => r.public);
  const sure = rows.filter((r) => r.kind !== 'dislike' && r.kind !== 'unexplored').sort((a, b) => sureNow(b, now) - sureNow(a, now)).slice(0, most);
  const tryOn = rows.filter((r) => r.kind === 'unexplored').sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)).slice(0, 6);
  const not = rows.filter((r) => r.kind === 'dislike');
  return [
    ...sure.map((r) => `- ${r.topic} (${r.kind}${r.boost && sureNow(r, now) > r.confidence ? ', a priority right now' : ''})`),
    ...tryOn.map((r) => `- ${r.topic} (untried: might be his thing)`),
    ...not.map((r) => `- NOT: ${r.topic} (he is not into it)`),
  ];
}

// ---------- Learning from a session ----------

const LEARN = `You keep the memory of what a creator, CREATOR, is into: his interests, favourites and dislikes. It is used to pick games and topics he will enjoy on his show. Below is one session (a game, a livestream or just hanging out) with his AI cohost, and the interests already on file.

Find what THIS session shows about what he enjoys or does not. Only from the lines he says himself (marked with his name): never from the cohost's lines, never from the chat.
- confirmed: he says it plainly ("my favourite is...", "I love...", "I've watched all of it", "I play it every day").
- observed: he shows real enthusiasm, knowledge or follow-up questions about it, without saying it is a favourite.
- dislike: he says he does not like it, is bored by it, or does not want it on the show.
- temporary: interest tied to something happening now (a release, an event) that may not last.
Rules: one passing mention is not an interest; talking about a public figure is not liking them; arguing about something hotly is engagement, not approval: say observed only for the topic, never that he likes a side. A correction he makes ("actually I never watched it") is a dislike or a removal: say so in "said". Be specific: "Death Note" or "the Lakers", not "anime" or "sports", unless it really was the whole field. Use the name already on file when it is the same thing. Mark public false for anything about his health, family or private business he would not want on camera.
At most 8, fewer when little showed. Nothing is fine.
Reply with JSON only: {"interests":[{"topic":"...","category":"a few words","kind":"confirmed|observed|dislike|temporary","said":"under 20 words: what he said or did that shows it","public":true}]}`;

export type Learned = { topic?: string; category?: string; kind?: string; said?: string; public?: boolean };

const LEARN_LINES = 400;
const LEARN_PIECES = 4;

/**
 * Bring the memory up to date with what one session showed. A session counts once per interest, however
 * often it is read (live at the end, and again from the recording). Returns the rows added or changed.
 */
export function mergeLearned(file: InterestFile, learned: Learned[], at: string, sessionId?: string): Interest[] {
  const changed: Interest[] = [];
  for (const one of learned) {
    const topic = String(one.topic ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
    const kind = one.kind as InterestKind;
    if (!topic || !['confirmed', 'observed', 'dislike', 'temporary'].includes(kind)) continue;
    const evidence = { at, ...(sessionId ? { sessionId } : {}), said: String(one.said ?? '').trim().slice(0, 160) || 'Came up in a session.' };
    const key = norm(topic);
    const row = file.interests.find((r) => norm(r.topic) === key) ?? file.interests.find((r) => key.length > 3 && namesOf(r).includes(key));
    if (row) {
      const counted = !!sessionId && (row.sessions ?? []).includes(sessionId);
      if (counted && kind === 'observed') continue;
      if (kind === 'dislike') Object.assign(row, { kind, confidence: 0.9 });
      else if (kind === 'confirmed') Object.assign(row, { kind, confidence: Math.max(row.confidence, 0.9) });
      else if (kind === 'temporary') {
        if (row.kind !== 'confirmed' && row.kind !== 'observed') row.kind = 'temporary';
        row.until = new Date(Date.parse(at) + 30 * 86_400_000).toISOString().slice(0, 10);
      } else if (row.kind !== 'dislike') {
        // Seen again: surer, up to what only his own word can make certain.
        if (row.kind === 'unexplored' || row.kind === 'inferred' || row.kind === 'temporary') row.kind = 'observed';
        row.confidence = Math.min(0.85, Math.max(row.confidence, 0.4) + 0.1);
      }
      row.lastSeen = at;
      if (one.public === false) row.public = false;
      row.evidence = [...row.evidence, evidence].slice(-5);
      if (sessionId && !counted) row.sessions = [...(row.sessions ?? []), sessionId].slice(-20);
      changed.push(row);
    } else {
      const fresh: Interest = {
        id: newId(at),
        topic,
        category: String(one.category ?? '').trim().slice(0, 60) || 'From sessions',
        kind,
        confidence: kind === 'confirmed' ? 0.9 : kind === 'dislike' ? 0.9 : kind === 'temporary' ? 0.5 : 0.4,
        source: 'session',
        firstSeen: at,
        lastSeen: at,
        evidence: [evidence],
        ...(sessionId ? { sessions: [sessionId] } : {}),
        public: one.public !== false,
        ...(kind === 'temporary' ? { until: new Date(Date.parse(at) + 30 * 86_400_000).toISOString().slice(0, 10) } : {}),
      };
      file.interests.push(fresh);
      changed.push(fresh);
    }
  }
  if (changed.length) file.updatedAt = at;
  return changed;
}

export interface LearnOptions {
  projects?: string;
  /** The model's reply to a piece of the session (a test hands its own; none: the memory model). */
  ask?: (system: string, user: string) => Promise<string | null>;
}

/** Read a finished session for what it shows about Joel's interests, and keep it. Never throws. */
export async function learnInterests(lines: string[], creator: string, sessionId: string | undefined, at = new Date().toISOString(), opts: LearnOptions = {}): Promise<Interest[]> {
  try {
    const mine = lines.filter((l) => l.toUpperCase().startsWith(`${creator.toUpperCase()}:`));
    if (mine.length < 6) return [];
    // No model to ask: nothing is read or written.
    if (!opts.ask && !getLlm()) return [];
    const projects = opts.projects ?? projectsDir;
    const file = (await loadInterests(projects)) ?? { v: 1 as const, creator, updatedAt: at, rules: {}, interests: [] };
    const ask =
      opts.ask ??
      (async (system: string, user: string) => {
        const llm = getLlm();
        if (!llm) return null;
        const reply = await llm.complete(process.env.YAPPED_MEMORY_MODEL ?? 'anthropic/claude-sonnet-5.5', [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ]);
        return reply.text;
      });
    const known = file.interests
      .filter((r) => r.kind !== 'unexplored')
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, 80)
      .map((r) => `${r.topic} (${r.kind})`)
      .join('; ');
    const pieces: string[][] = [];
    for (let from = 0; from < lines.length; from += LEARN_LINES) pieces.push(lines.slice(from, from + LEARN_LINES));
    const learned: Learned[] = [];
    for (const piece of pieces.slice(-LEARN_PIECES)) {
      const text = await ask(LEARN.replaceAll('CREATOR', creator), `Interests on file: ${known || 'none yet'}\n\nThe session:\n${piece.join('\n')}`).catch(() => null);
      if (!text) continue;
      try {
        learned.push(...(((JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? '') as { interests?: Learned[] }).interests ?? []).slice(0, 8)));
      } catch {
        // That piece is lost; the others still count.
      }
    }
    const changed = mergeLearned(file, learned, at, sessionId);
    if (changed.length) await saveInterests(file, projects);
    return changed;
  } catch (err) {
    console.log(`[interests] could not learn from the session: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

// ---------- Changed by hand, from the studio ----------

export async function setInterest(id: string, change: { kind?: InterestKind; public?: boolean }, projects = projectsDir, at = new Date().toISOString()): Promise<Interest | null> {
  const file = await loadInterests(projects);
  const row = file?.interests.find((r) => r.id === id);
  if (!file || !row) return null;
  if (change.kind && INTEREST_KINDS.includes(change.kind)) {
    row.kind = change.kind;
    // Said by Joel himself: as sure as it gets.
    row.confidence = change.kind === 'confirmed' || change.kind === 'dislike' ? 0.95 : change.kind === 'unexplored' ? 0.25 : row.confidence;
    row.evidence = [...row.evidence, { at, said: `Set to ${change.kind} by Joel in the studio.` }].slice(-5);
  }
  if (typeof change.public === 'boolean') row.public = change.public;
  row.lastSeen = at;
  file.updatedAt = at;
  await saveInterests(file, projects);
  return row;
}

export async function addInterest(topic: string, kind: InterestKind, projects = projectsDir, at = new Date().toISOString()): Promise<Interest | null> {
  const file = (await loadInterests(projects)) ?? { v: 1 as const, creator: 'Joel', updatedAt: at, rules: {}, interests: [] };
  const clean = topic.trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!clean || !INTEREST_KINDS.includes(kind)) return null;
  const existing = file.interests.find((r) => norm(r.topic) === norm(clean));
  if (existing) return setInterest(existing.id, { kind }, projects, at);
  const row: Interest = { id: newId(at), topic: clean, category: 'Added by Joel', kind, confidence: kind === 'unexplored' ? 0.25 : 0.95, source: 'studio', firstSeen: at, lastSeen: at, evidence: [{ at, said: 'Added by Joel in the studio.' }], public: true };
  file.interests.push(row);
  file.updatedAt = at;
  await saveInterests(file, projects);
  return row;
}

export async function forgetInterest(id: string, projects = projectsDir): Promise<boolean> {
  const file = await loadInterests(projects);
  if (!file) return false;
  const before = file.interests.length;
  file.interests = file.interests.filter((r) => r.id !== id);
  if (file.interests.length === before) return false;
  await saveInterests(file, projects);
  return true;
}
