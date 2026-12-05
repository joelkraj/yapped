import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, DeckDraft, GameItem } from '@yapped/shared';
import { checkDeckShape } from '@yapped/game-core';
import { check, decksDir as liveDecksDir } from '../game/decks.js';
import { draftChecks, draftTitle, kindOf, listDrafts, newDraftId, saveDraft } from './drafts.js';

/**
 * Bring a folder of JSON decks in as drafts, for Joel to accept or discard on Today like any new deck.
 *
 * Written for the decks of the 30-video experiment, whose files were not found on this computer or in
 * the repository's history when this was written: so it reads the current deck format as it is, and a
 * few plain older shapes (items as bare names, the category under "category", "hiddenCategory" or
 * "secretCategory", a format word such as "mystery" or "ranking"). A file in any other shape is refused
 * and said why, never guessed at.
 *
 * Every hidden category and every answer must come through exactly: each string under a key that holds
 * one (category, hidden, secret, answer, reveal, solution, goal, topic, noun, lists, and every item's
 * name, aliases and number) has to be found, character for character, in the converted deck, or the file
 * is refused. The converted deck must also survive being written and read back unchanged, and pass the
 * deck checks (game/decks.ts and the portable core's). The id a deck had is kept when it is free; when it
 * is taken by a different deck it gets a suffix, and the draft records the file, the original id and the
 * file's hash either way, so every imported deck can be traced to where it came from.
 */

export interface ImportResult {
  file: string;
  /** What happened: imported as a draft, would be (a dry run), already imported or already a deck, or refused. */
  outcome: 'imported' | 'would-import' | 'already-imported' | 'already-a-deck' | 'refused';
  originalId?: string;
  deckId?: string;
  draftId?: string;
  format?: string;
  items?: number;
  /** Hidden categories and answers in the file that the converted deck does not carry (must be none). */
  lost: string[];
  /** Fields of an older shape that are now kept under the format's own name (a category becomes the goal, the noun or the topic). */
  dropped: string[];
  problems: string[];
}

const DECK_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
/** A secret deck's id that says nothing of its category, as the deck writer makes them. */
const NEUTRAL_SECRET_ID = /^mystery-[a-f0-9]{4,8}$/;
const slug = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '');
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** Keys whose strings are a hidden category or an answer: nothing under them may be lost. */
const SECRET_KEY = /categor|hidden|secret|answer|reveal|solution|^goal$|^topic$|^noun$|^lists?$|^of$/i;

const FORMAT_WORDS: Record<string, { format: Deck['format']; secret?: boolean }> = {
  'blind-auction': { format: 'blind-auction' },
  auction: { format: 'blind-auction' },
  draft: { format: 'blind-auction' },
  'auction-draft': { format: 'blind-auction' },
  mystery: { format: 'blind-auction', secret: true },
  'mystery-draft': { format: 'blind-auction', secret: true },
  'blind-ranking': { format: 'blind-ranking' },
  ranking: { format: 'blind-ranking' },
  rank: { format: 'blind-ranking' },
  'who-am-i': { format: 'who-am-i' },
  who: { format: 'who-am-i' },
  'scale-battle': { format: 'scale-battle' },
  scale: { format: 'scale-battle' },
  'guess-number': { format: 'guess-number' },
  number: { format: 'guess-number' },
  'top-ten': { format: 'top-ten' },
  top10: { format: 'top-ten' },
};

/** Every hidden category and answer a file holds, as written. */
export function secretsOf(raw: unknown): string[] {
  const out = new Set<string>();
  const walk = (value: unknown, key: string, inItems: boolean) => {
    if (typeof value === 'string') {
      if (value.trim() && (SECRET_KEY.test(key) || (inItems && /^(?:name|aliases|title)$/i.test(key)) || (inItems && key === '#'))) out.add(value.trim());
      return;
    }
    if (typeof value === 'number' && inItems && key === 'value') {
      out.add(String(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) walk(entry, key === 'items' || key === 'answers' || key === 'cards' ? '#' : key, inItems || key === 'items' || key === 'answers' || key === 'cards');
      return;
    }
    if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k, inItems);
  };
  walk(raw, '', false);
  return [...out];
}

/**
 * Every string and number the converted deck carries where the game reads it: its title, category,
 * topic, noun and lists, and each item's name, aliases, number and line. Text left in a field the game
 * never reads is not carried: an answer there would be lost to the game, so it counts as lost.
 */
function carried(deck: Deck): Set<string> {
  const out = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) out.add(value.trim());
    else if (typeof value === 'number') out.add(String(value));
    else if (Array.isArray(value)) value.forEach(add);
  };
  const d = deck as unknown as Record<string, unknown>;
  for (const key of ['title', 'goal', 'topic', 'noun', 'lists', 'build']) add(d[key]);
  for (const item of deck.items) [item.name, item.aliases, item.value, item.blurb].forEach(add);
  return out;
}

/** The hidden categories and answers of a file that its converted deck lost (the import refuses any). */
export function lostIn(raw: unknown, deck: Deck): string[] {
  const has = carried(deck);
  return secretsOf(raw).filter((s) => !has.has(s));
}

/** Item fields of the older shapes that are read as the name, and so are not kept as fields of their own. */
const NAME_KEYS = ['answer', 'title'];

function itemOf(entry: unknown, seen: Set<string>): GameItem | null {
  if (typeof entry === 'string') {
    const name = entry.trim();
    if (!name) return null;
    let id = slug(name) || `item-${seen.size + 1}`;
    while (seen.has(id)) id = `${id}-2`;
    seen.add(id);
    return { id, name };
  }
  if (!entry || typeof entry !== 'object') return null;
  const e = entry as Record<string, unknown>;
  const name = str(e.name) ?? str(e.answer) ?? str(e.title);
  if (!name) return null;
  let id = str(e.id) && DECK_ID.test(String(e.id)) ? String(e.id) : slug(name) || `item-${seen.size + 1}`;
  if (seen.has(id) && !str(e.id)) while (seen.has(id)) id = `${id}-2`;
  seen.add(id);
  // The item's own fields, as they are (a deck in the current format comes through unchanged).
  const rest = Object.fromEntries(Object.entries(e).filter(([k]) => !NAME_KEYS.includes(k)));
  return { ...rest, id, name } as GameItem;
}

/**
 * A file's deck in the current format, or why it cannot be one. A deck already in the current format
 * comes through as it is (field for field); an older plain shape is converted.
 */
export function convertDeck(raw: unknown, file: string): { deck: Deck | null; dropped: string[]; problems: string[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { deck: null, dropped: [], problems: ['Not a deck: the file is not one JSON object.'] };
  const r = raw as Record<string, unknown>;
  const base = path.basename(file, '.json');
  const word = String(r.format ?? r.type ?? r.game ?? '').toLowerCase().replace(/[\s_]+/g, '-');
  const kind = FORMAT_WORDS[word];
  if (!kind) return { deck: null, dropped: [], problems: [`Not a deck this can read: its format is ${word ? `"${word}"` : 'not given'} (one of ${Object.keys(FORMAT_WORDS).join(', ')}).`] };
  const rawItems = (Array.isArray(r.items) ? r.items : Array.isArray(r.answers) ? r.answers : Array.isArray(r.cards) ? r.cards : null) as unknown[] | null;
  if (!rawItems) return { deck: null, dropped: [], problems: ['Not a deck: it has no list of items (items, answers or cards).'] };
  const seen = new Set<string>();
  const items = rawItems.map((entry) => itemOf(entry, seen));
  if (items.some((i) => !i)) return { deck: null, dropped: [], problems: ['An item has no name.'] };
  const category = str(r.goal) ?? str(r.category) ?? str(r.hiddenCategory) ?? str(r.hidden_category) ?? str(r.secretCategory) ?? str(r.secret_category);
  const secret = r.secret === true || kind.secret === true || r.hiddenCategory !== undefined || r.hidden_category !== undefined || r.secretCategory !== undefined || r.secret_category !== undefined;
  // A secret deck's id becomes its file name in games/decks and its title on Today ("Mystery draft <last
  // part>"), so it must not say the category (the deck writer's rule, newDeckId): only a neutral
  // mystery-<hex> id is kept; any other gets a new neutral one, and the old id stays in importedFrom.
  const id = secret ? (str(r.id) && NEUTRAL_SECRET_ID.test(String(r.id)) ? String(r.id) : `mystery-${randomBytes(2).toString('hex')}`) : str(r.id) && DECK_ID.test(String(r.id)) ? String(r.id) : `${slug(base) || 'deck'}`.slice(0, 41);
  const known = new Set(['id', 'title', 'format', 'type', 'game', 'items', 'answers', 'cards', 'category', 'hiddenCategory', 'hidden_category', 'secretCategory', 'secret_category']);
  // Everything else the current format has a place for, kept field for field.
  const keep: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) if (!known.has(k)) keep[k] = v;
  // A deck already in the current format (its own format word, its own field names, items as objects)
  // gets no settings filled in: only an older shape is given the format's usual ones.
  const current = word === kind.format && Array.isArray(r.items) && ![...known].some((k) => k in r && !['id', 'title', 'format', 'items'].includes(k)) && (r.items as unknown[]).every((e) => e && typeof e === 'object');
  let deck: Record<string, unknown>;
  if (current) deck = { ...r, items };
  else switch (kind.format) {
    case 'blind-auction':
      deck = { budget: 20, slots: 4, itemsPerGame: Math.min(8, items.length), style: 'draft', ...keep, id, title: str(r.title) ?? (secret ? 'Mystery $20 draft' : `Build your ${category ?? base}`), format: 'blind-auction', goal: category ?? '', ...(secret ? { secret: true } : {}) };
      break;
    case 'blind-ranking':
      deck = { slots: 5, ...keep, id, title: str(r.title) ?? `Blind ranking: ${str(r.topic) ?? category ?? base}`, format: 'blind-ranking', topic: str(r.topic) ?? category ?? '' };
      break;
    default:
      deck = { ...keep, id, title: str(r.title) ?? base, format: kind.format, ...(category && !keep.noun ? { noun: category } : {}) };
  }
  deck.items = items;
  // Kept as they were: the deck's own fields, in the order the file had them (so a current deck is unchanged).
  const ordered: Record<string, unknown> = {};
  for (const k of Object.keys(r)) if (k in deck) ordered[k] = deck[k];
  for (const k of Object.keys(deck)) if (!(k in ordered)) ordered[k] = deck[k];
  deck = ordered;
  // What the older shapes said under another name and is now kept under the format's own.
  const dropped = [...known].filter((k) => k in r && !['id', 'title', 'format', 'items'].includes(k));
  try {
    return { deck: check(deck as unknown as Deck, `${base}.json`), dropped, problems: [] };
  } catch (err) {
    return { deck: null, dropped, problems: [err instanceof Error ? err.message : String(err)] };
  }
}

export interface ImportOptions {
  now?: number;
  /** Write the drafts (otherwise a dry run: everything is checked, nothing is written). */
  apply?: boolean;
  /** The live decks folder, for ids already taken (a test's own). */
  decksDir?: string;
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/** Import every *.json file in a folder (not its subfolders) as a deck draft. */
export async function importFolder(folder: string, opts: ImportOptions = {}): Promise<ImportResult[]> {
  const now = opts.now ?? Date.now();
  const dir = opts.decksDir ?? liveDecksDir;
  const stat = await fsp.stat(folder).catch(() => null);
  if (!stat?.isDirectory()) throw new Error(`${folder} is not a folder.`);
  const files = (await fsp.readdir(folder)).filter((f) => f.toLowerCase().endsWith('.json')).sort();
  const drafts = await listDrafts({ all: true });
  const hashes = new Map(drafts.filter((d) => d.importedFrom?.sha256).map((d) => [d.importedFrom!.sha256!, d]));
  const takenIds = new Set(drafts.map((d) => d.deck?.id).filter((id): id is string => !!id));
  const results: ImportResult[] = [];
  for (const name of files) {
    const file = path.join(folder, name);
    const text = await fsp.readFile(file, 'utf8');
    const hash = sha(text);
    const result: ImportResult = { file, outcome: 'refused', lost: [], dropped: [], problems: [] };
    results.push(result);
    let raw: unknown;
    try {
      raw = JSON.parse(text.replace(/^﻿/, ''));
    } catch (err) {
      result.problems.push(`Not JSON: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    result.originalId = str((raw as Record<string, unknown> | null)?.id);
    const done = hashes.get(hash);
    if (done) {
      Object.assign(result, { outcome: 'already-imported', draftId: done.id, deckId: done.deck?.id });
      continue;
    }
    const { deck, dropped, problems } = convertDeck(raw, name);
    result.dropped = dropped;
    result.problems.push(...problems);
    if (!deck) continue;
    // A deck already in games/decks, the same field for field: nothing to import.
    const livePath = path.join(dir, `${deck.id}.json`);
    if (fs.existsSync(livePath)) {
      const live = JSON.parse(await fsp.readFile(livePath, 'utf8')) as Deck;
      if (JSON.stringify(live) === JSON.stringify(deck)) {
        Object.assign(result, { outcome: 'already-a-deck', deckId: deck.id, format: deck.format, items: deck.items.length });
        continue;
      }
    }
    // An id taken by a different deck (or another draft) gets a suffix; the draft records the original.
    if (fs.existsSync(livePath) || takenIds.has(deck.id)) {
      let next = '';
      // A secret deck gets another neutral id, so its title on Today stays "Mystery draft <hex>".
      do next = kindOf(deck) === 'mystery-draft' ? `mystery-${randomBytes(2).toString('hex')}` : `${deck.id.slice(0, 34)}-imp${randomBytes(1).toString('hex')}`;
      while (fs.existsSync(path.join(dir, `${next}.json`)) || takenIds.has(next));
      deck.id = next;
    }
    takenIds.add(deck.id);
    // Exactly: every hidden category and answer, and the deck survives being written and read back.
    result.lost = lostIn(raw, deck);
    const back = JSON.parse(JSON.stringify(deck)) as Deck;
    if (JSON.stringify(check(back, `${deck.id}.json`)) !== JSON.stringify(deck)) result.problems.push('The deck changed when written and read back.');
    const core = checkDeckShape(deck).filter((issue) => issue.severity === 'block');
    if (core.length) result.problems.push(...core.map((issue) => issue.message));
    Object.assign(result, { deckId: deck.id, format: kindOf(deck), items: deck.items.length });
    if (result.lost.length) result.problems.push(`${result.lost.length} hidden categor${result.lost.length === 1 ? 'y or answer' : 'ies or answers'} would not come through exactly.`);
    if (result.problems.length) continue;
    if (!opts.apply) {
      result.outcome = 'would-import';
      continue;
    }
    const draft: DeckDraft = {
      v: 1,
      id: newDraftId(now),
      createdAt: new Date(now).toISOString(),
      state: 'draft',
      format: kindOf(deck),
      title: draftTitle(kindOf(deck), deck),
      why: [{ text: `Imported from ${name}${result.originalId && result.originalId !== deck.id ? ` (its id there: ${result.originalId})` : ''}.`, source: file }],
      madeBy: 'import',
      deck,
      checks: draftChecks(deck, { now }),
      importedFrom: { file, ...(result.originalId ? { id: result.originalId } : {}), sha256: hash },
    };
    await saveDraft(draft);
    hashes.set(hash, draft);
    Object.assign(result, { outcome: 'imported', draftId: draft.id });
  }
  return results;
}
