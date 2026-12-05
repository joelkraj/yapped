import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, DeckCheck, DeckDraft, DeckDraftView, GameFormat } from '@yapped/shared';
import { fallbackPicture } from '../assets/paths.js';
import { applyPlan, fallbacksOn, onDisk, planFromDisk, type ApplyOptions } from '../assets/resolve.js';
import { projectsDir } from '../config.js';
import { assemble, deckPrompt, newDeckId, type DeckRequest } from '../game/deck-writer.js';
import { check, deckChecks, decksDir as liveDecksDir, redactChecks, showsPictures } from '../game/decks.js';
import { UserError } from '../http-util.js';
import { claudeCost } from '../llm/claude.js';
import { FRESH_FOR_MS, type Trend } from '../trends.js';
import { briefModel, type BriefWriter } from './brief.js';
import { hidesCategory, shownTitle } from './knowledge.js';
import { trendOf, type Research } from './research.js';

/**
 * New decks, for this week's topics that no deck covers, kept apart from the decks a recording can use
 * until Joel accepts one on Today.
 *
 * - Only the formats that already work are drafted (format-direction: copy the viral games unchanged):
 *   Who Am I, a blind ranking, a mystery draft, an auction draft, a top ten, a scale battle, guess the
 *   number. The topic rides inside the format; the format never changes for the topic.
 * - With the producer's model on, the model writes the deck with the deck writer's own instructions
 *   (game/deck-writer.ts), told this week's topic and its names. The deck is checked like any other
 *   (game/decks.ts check and deckChecks); an item with no picture counts as getting a plain name card,
 *   which is made on this computer when the deck is accepted.
 * - With no model, nothing is made up: the topics' structured data is a mixed list of names (characters,
 *   actors, platforms, places) that is not one kind of thing, so a deck built from it by rules would be
 *   a fake. Each topic becomes a 'needs-model' item instead: what it would be and what writing it would
 *   cost (an estimate).
 * - A draft lives in projects/_production/drafts/<id>.json. Accepting writes the deck into games/decks
 *   (never over another), makes its name cards, and moves the draft to _accepted/; discarding moves it to
 *   _discarded/. Nothing is deleted. A topic gets one draft: a written one, accepted or discarded, is never
 *   drafted again. A 'needs-model' item waits for the model rather than being final: with the model on,
 *   the next batch (or Joel's "Write it" press on Today, one deck) writes it in place, under the same id.
 */

export const draftsDir = () => path.join(projectsDir, '_production', 'drafts');
const DRAFT_ID = /^dd-\d{4}-\d\d-\d\d-[a-f0-9]{4,8}$/;
const FOLDERS = { pending: '', accepted: '_accepted', discarded: '_discarded' } as const;

/** The kinds of game a new deck can be, as Today names them: a deck format, or a mystery draft. */
export type DraftKind = GameFormat | 'mystery-draft';

/**
 * The order the producer reaches for a format when a topic has no deck, by what draws on the reference
 * channels (research/themes.md, what-works.md) and what a topic full of names suits: guessing who a
 * character is, ranking the entries, a mystery draft or an auction built round it. A top ten, a scale
 * battle and guess the number are proven formats too, but a week's topic rarely has a checkable top ten
 * or a scale to guess along, so the producer does not reach for them here; the deck writer still writes
 * them when Joel asks.
 */
export const DRAFT_KINDS: readonly DraftKind[] = ['who-am-i', 'blind-ranking', 'mystery-draft', 'blind-auction'];

export const KIND_WORD: Readonly<Record<DraftKind, string>> = {
  'who-am-i': 'Who Am I',
  'blind-ranking': 'Blind ranking',
  'mystery-draft': 'Mystery draft',
  'blind-auction': 'Auction draft',
  'top-ten': 'Guess the top 10',
  'scale-battle': 'Scale battle',
  'guess-number': 'Guess the number',
};

/** A kind's format, and whether the category is secret. */
const formatOf = (kind: DraftKind): { format: GameFormat; secret: boolean } => (kind === 'mystery-draft' ? { format: 'blind-auction', secret: true } : { format: kind, secret: false });

/** A deck's kind, as the batch counts kinds. */
export const kindOf = (deck: Deck): DraftKind => (hidesCategory(deck) ? 'mystery-draft' : deck.format);

/** What the deck writer is asked for a topic: the topic as the theme, and what it is and its names as this week's notes. */
export function requestFor(trend: Trend, kind: DraftKind): DeckRequest {
  const { format, secret } = formatOf(kind);
  const notes = [`${trend.topic}. ${trend.what}`, trend.argued ? `People are split on: ${trend.argued}` : '', `Names in it, as people say them: ${trend.things.join(', ')}.`].filter(Boolean).join('\n');
  return { format, theme: trend.topic.slice(0, 60), secret, notes };
}

/**
 * What writing one deck costs, as an estimate: one call to the model that writes it (the producer's,
 * YAPPED_BRIEF_MODEL, the same one that writes the briefs), two when the first reply comes back in the
 * wrong shape. The token counts are a deck writer's prompt and reply measured
 * by length (about 1,800 in; 1,500 to 2,500 out), not a bill. Pictures are not included: a name card
 * is free, a real picture is Joel's call.
 */
export function draftEstimate(model = briefModel()): DeckDraft['estimate'] {
  const priced = model.replace(/^anthropic\//, '').replace(/\./g, '-');
  const low = claudeCost(priced, { input_tokens: 1800, output_tokens: 1500 });
  const high = claudeCost(priced, { input_tokens: 1800, output_tokens: 2500 });
  if (low === null || high === null) return undefined;
  const cents = (usd: number, up: boolean) => (up ? Math.ceil(usd * 100) : Math.round(usd * 100)) / 100;
  return { usdLow: Math.max(0.01, cents(low, false)), usdHigh: cents(high * 2, true), detail: `One call to ${model} to write it, two if the first reply is the wrong shape (an estimate from typical prompt and reply lengths, not a bill). Pictures not included: items without one get a free name card.` };
}

const money = (usd: number) => `$${usd.toFixed(2)}`;
export const estimateWords = (e: DeckDraft['estimate']) => (e ? `est. ${money(e.usdLow)}–${money(e.usdHigh)}` : 'cost not known');

/**
 * The deck checks as they stand for a draft. An item with no picture is checked as showing its name card
 * (made when the deck is accepted), unless name cards are switched off, when it is checked as having none.
 */
export function draftChecks(deck: Deck, opts: { exists?: (rel: string) => boolean; now?: number } = {}): DeckCheck[] {
  const exists = opts.exists ?? onDisk;
  const cards = fallbacksOn() && showsPictures(deck) ? new Set(deck.items.map((item) => fallbackPicture(deck.id, item.id))) : new Set<string>();
  return deckChecks(deck, { pictureExists: (rel) => exists(rel) || cards.has(rel), now: opts.now ?? Date.now(), writtenAt: opts.now ?? Date.now() });
}

const blocks = (checks: DeckCheck[]) => checks.filter((c) => c.severity === 'block');

/** Whether Joel can accept it now. */
export const canAccept = (draft: DeckDraft) => draft.state === 'draft' && !!draft.deck && !blocks(draft.checks).length;

/** The title Joel sees: a mystery draft never says its category. */
export function draftTitle(kind: DraftKind, deck: Deck | undefined, topic?: string): string {
  if (deck) return shownTitle(deck);
  if (kind === 'mystery-draft') return topic ? `Mystery draft around "${topic}"` : 'Mystery draft';
  return topic ? `${KIND_WORD[kind]}: ${topic}` : KIND_WORD[kind];
}

/** What Joel's view says of an imported mystery draft's origin (the file and old id are in the producer's view). */
export const IMPORTED_SECRET = "Imported from a deck file. Its file name and old id are kept in the producer's view only, since they may say the category.";

/**
 * A draft as Joel may see it before playing it: no items, no hidden category, the deck's problems
 * without names. The full view (the producer's) has everything.
 */
export function draftView(draft: DeckDraft, view: 'creator' | 'full' = 'creator'): DeckDraftView {
  const { deck, ...rest } = draft;
  const itemCount = deck?.items.length ?? 0;
  if (view === 'full') return { ...rest, ...(deck ? { deck } : {}), view, itemCount, canAccept: canAccept(draft) };
  // An imported secret deck's file name and old id may say its category: Joel's view keeps neither.
  if (deck && hidesCategory(deck) && rest.importedFrom) {
    const { importedFrom: _f, ...kept } = rest;
    return { ...kept, why: kept.why.map((w) => (w.source === rest.importedFrom!.file ? { text: IMPORTED_SECRET, source: 'import' } : w)), checks: redactChecks(draft.checks), view, itemCount, canAccept: canAccept(draft) };
  }
  return { ...rest, checks: redactChecks(draft.checks), view, itemCount, canAccept: canAccept(draft) };
}

// ---------- Keeping them ----------

function draftFile(id: string, where: keyof typeof FOLDERS = 'pending'): string {
  if (!DRAFT_ID.test(id)) throw new UserError('Unknown deck draft.', 404);
  return path.join(draftsDir(), FOLDERS[where], `${id}.json`);
}

async function writeAtomic(file: string, text: string, flag: 'w' | 'wx' = 'w'): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  if (flag === 'wx') {
    // Never over another file: the deck folder is where recordings read from.
    await fsp.writeFile(file, text, { flag: 'wx' });
    return;
  }
  const part = `${file}.${randomBytes(3).toString('hex')}.part`;
  await fsp.writeFile(part, text);
  await fsp.rename(part, file);
}

export async function saveDraft(draft: DeckDraft): Promise<DeckDraft> {
  await writeAtomic(draftFile(draft.id), JSON.stringify(draft, null, 2));
  return draft;
}

export async function loadDraft(id: string): Promise<DeckDraft> {
  try {
    return JSON.parse(await fsp.readFile(draftFile(id), 'utf8')) as DeckDraft;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new UserError('Unknown deck draft, or it was already accepted or discarded.', 404);
    throw err;
  }
}

async function readFolder(where: keyof typeof FOLDERS): Promise<DeckDraft[]> {
  const dir = path.join(draftsDir(), FOLDERS[where]);
  const files = (await fsp.readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith('.json') && DRAFT_ID.test(f.slice(0, -5)));
  const read = await Promise.all(files.map((f) => fsp.readFile(path.join(dir, f), 'utf8').then((t) => JSON.parse(t) as DeckDraft).catch(() => null)));
  return read.filter((d): d is DeckDraft => !!d).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The drafts waiting on Joel, newest first; with `all`, the accepted and discarded ones too. Reads only. */
export async function listDrafts(opts: { all?: boolean } = {}): Promise<DeckDraft[]> {
  const pending = await readFolder('pending');
  if (!opts.all) return pending;
  return [...pending, ...(await readFolder('accepted')), ...(await readFolder('discarded'))].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export const newDraftId = (now: number) => `dd-${new Date(now).toISOString().slice(0, 10)}-${randomBytes(3).toString('hex')}`;

/** Move a pending draft to its folder with its new state: written there first, then the pending file moved over it (nothing is deleted). */
async function settle(draft: DeckDraft, where: 'accepted' | 'discarded'): Promise<DeckDraft> {
  const to = draftFile(draft.id, where);
  await fsp.mkdir(path.dirname(to), { recursive: true });
  await fsp.rename(draftFile(draft.id), to);
  await writeAtomic(to, JSON.stringify(draft, null, 2));
  return draft;
}

// ---------- Drafting ----------

/**
 * This week's topics that no deck rides and no draft was made for, in the order they were found. Every
 * draft counts, in any state (a 'needs-model' item too: it is not made twice, it is written in place; see
 * waitingForModel).
 */
export function uncoveredTopics(research: Pick<Research, 'trends' | 'decks'>, drafted: Pick<DeckDraft, 'topic'>[]): Trend[] {
  const done = new Set(drafted.map((d) => d.topic?.toLowerCase()).filter(Boolean));
  return research.trends.filter((trend) => !done.has(trend.topic.toLowerCase()) && !research.decks.some((deck) => trendOf(deck, [trend])));
}

/** The 'needs-model' items still waiting (not discarded) whose topic is on file, each with its topic: what the model can write now. */
export function waitingForModel(trends: Trend[], pending: DeckDraft[]): { draft: DeckDraft; trend: Trend }[] {
  return pending
    .filter((d) => d.state === 'needs-model' && d.topic)
    .map((draft) => ({ draft, trend: trends.find((t) => t.topic.toLowerCase() === draft.topic!.toLowerCase()) }))
    .filter((x): x is { draft: DeckDraft; trend: Trend } => !!x.trend)
    .sort((a, b) => a.draft.createdAt.localeCompare(b.draft.createdAt));
}

const NEEDS_MODEL_SOURCE = 'engine/src/production/drafts.ts';

/**
 * A 'needs-model' item written by the model, in place: same id, same kind, same reasons (less the
 * "needs the model" line). When the model gives nothing usable it stays waiting, and says so.
 */
async function writeWaiting(draft: DeckDraft, trend: Trend, writer: { write: BriefWriter; name: string }, opts: { now: number; exists?: (rel: string) => boolean }): Promise<DeckDraft> {
  const kind = draft.format as DraftKind;
  const deck = await writeDraftDeck(requestFor(trend, kind), writer);
  const why = draft.why.filter((w) => w.source !== NEEDS_MODEL_SOURCE);
  if (!deck) return saveDraft({ ...draft, why: [...why, needsModelLine(`${writer.name} gave no usable deck this time. `, draft.estimate)] });
  const { estimate: _e, ...rest } = draft;
  return saveDraft({ ...rest, why, state: 'draft', title: draftTitle(kind, deck, trend.topic), madeBy: writer.name, deck, checks: draftChecks(deck, { exists: opts.exists, now: opts.now }) });
}

const needsModelLine = (failed: string, estimate: DeckDraft['estimate']): DeckDraft['why'][number] => ({
  text: `${failed}Needs the model to write this deck (${estimateWords(estimate)}). The plain rules will not build one from the topic's mixed list of names. Turn the producer's model on (YAPPED_SHOWRUNNER_MODEL=on), then press "Write it" here, or make a new batch with the model.`,
  source: NEEDS_MODEL_SOURCE,
});

/**
 * Joel's "Write it" press on a 'needs-model' item: the model writes that one deck (one call, two if the
 * first reply is the wrong shape). The topic must still be on file. The caller checks the model is on.
 */
export async function writeNeedsModel(id: string, writer: { write: BriefWriter; name: string }, trends: Trend[], opts: { now?: number; exists?: (rel: string) => boolean } = {}): Promise<DeckDraft> {
  const draft = await loadDraft(id);
  if (draft.state !== 'needs-model') throw new UserError('This deck is already written.', 409);
  const found = waitingForModel(trends, [draft])[0];
  if (!found) throw new UserError(`"${draft.topic ?? 'Its topic'}" is no longer among this week's topics on file, so there is nothing current to write it from. Discard it.`, 409);
  return writeWaiting(draft, found.trend, writer, { now: opts.now ?? Date.now(), ...(opts.exists ? { exists: opts.exists } : {}) });
}

/** Write one deck with the model, as the deck writer does: two tries at most. Null when it gave nothing usable. */
export async function writeDraftDeck(req: DeckRequest, writer: { write: BriefWriter }): Promise<Deck | null> {
  const id = newDeckId(req);
  const prompt = deckPrompt(req);
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await writer.write(prompt.system, prompt.user).catch(() => null);
    if (!reply) continue;
    try {
      return assemble(req, reply, id);
    } catch {
      // The wrong shape, or a deck the checks refuse: one more go.
    }
  }
  return null;
}

export interface DraftOptions {
  now?: number;
  /** The producer's model, or null: with none, each topic becomes a 'needs-model' item. */
  writer?: { write: BriefWriter; name: string } | null;
  /** Kinds already in today's batch: new decks go to the others first. */
  taken?: Iterable<DraftKind>;
  /** At most this many new decks per batch (2 by default). */
  max?: number;
  exists?: (rel: string) => boolean;
}

/** The next kind for a new deck: the first not in the batch nor drafted this time; else the first not drafted this time; else the first. */
export function nextKind(taken: ReadonlySet<DraftKind>, drafted: ReadonlySet<DraftKind> = new Set()): DraftKind {
  return DRAFT_KINDS.find((kind) => !taken.has(kind) && !drafted.has(kind)) ?? DRAFT_KINDS.find((kind) => !drafted.has(kind)) ?? DRAFT_KINDS[0]!;
}

/**
 * Draft new decks for this week's topics that no deck covers, and keep them as drafts (never in
 * games/decks). With a model: decks written and checked. Without: honest 'needs-model' items.
 */
export async function draftNewDecks(research: Pick<Research, 'trends' | 'decks' | 'trendsAt'>, opts: DraftOptions = {}): Promise<DeckDraft[]> {
  const now = opts.now ?? Date.now();
  const max = Math.max(0, Math.min(4, opts.max ?? 2));
  const all = await listDrafts({ all: true });
  const made: DeckDraft[] = [];
  // With the model on, the items that were waiting for it are written first, in place.
  if (opts.writer) for (const { draft, trend } of waitingForModel(research.trends, all).slice(0, max)) made.push(await writeWaiting(draft, trend, opts.writer, { now, ...(opts.exists ? { exists: opts.exists } : {}) }));
  const topics = uncoveredTopics(research, all).slice(0, max - made.length);
  const taken = new Set<DraftKind>([...(opts.taken ?? []), ...made.map((d) => d.format as DraftKind)]);
  const drafted = new Set<DraftKind>(made.map((d) => d.format as DraftKind));
  const age = research.trendsAt ? now - Date.parse(research.trendsAt) : null;
  for (const trend of topics) {
    const kind = nextKind(taken, drafted);
    drafted.add(kind);
    const why: DeckDraft['why'] = [
      { text: age !== null && age < FRESH_FOR_MS ? `Rides "${trend.topic}", this week: ${trend.what}` : `Rides "${trend.topic}", from topics looked up ${age === null ? 'at an unknown time' : `${Math.floor(age / 86_400_000)} days ago`} (check people still talk about it): ${trend.what}`, source: 'projects/_plan/trends.json', ...(research.trendsAt ? { at: research.trendsAt } : {}) },
      { text: `No deck rides it yet. ${KIND_WORD[kind]} is one of the formats that already work: the topic goes inside it unchanged.`, source: 'research/themes.md' },
    ];
    const base = { v: 1 as const, id: newDraftId(now), createdAt: new Date(now).toISOString(), format: kind, topic: trend.topic, why };
    const req = requestFor(trend, kind);
    const deck = opts.writer ? await writeDraftDeck(req, opts.writer) : null;
    let draft: DeckDraft;
    if (deck) {
      draft = { ...base, state: 'draft', title: draftTitle(kind, deck, trend.topic), madeBy: opts.writer!.name, deck, checks: draftChecks(deck, { exists: opts.exists, now }) };
    } else {
      const estimate = draftEstimate();
      const failed = opts.writer ? `${opts.writer.name} gave no usable deck this time. ` : '';
      draft = {
        ...base,
        state: 'needs-model',
        title: draftTitle(kind, undefined, trend.topic),
        madeBy: 'plain rules (not written)',
        checks: [],
        ...(estimate ? { estimate } : {}),
        why: [...why, needsModelLine(failed, estimate)],
      };
    }
    made.push(await saveDraft(draft));
  }
  return made;
}

// ---------- Joel's decision ----------

export interface AcceptOptions {
  now?: number;
  /** Where live decks are kept (games/decks): a test's own folder. */
  decksDir?: string;
  /** Where pictures are kept (games/decks/pictures), for the name cards. */
  picturesRoot?: string;
  /** How a name card is drawn (ffmpeg by default): a test's fake. */
  render?: ApplyOptions['render'];
  /** Prepare a challenge for the new deck and add it to a batch: returns where it went. */
  prepare?: (deck: Deck, draft: DeckDraft) => Promise<{ batchId: string; challengeId: string } | null>;
}

/**
 * Joel's accept: the deck goes into games/decks under its own id (never over another deck), its name
 * cards are made, and a challenge is prepared for it. The draft moves to _accepted/.
 */
export async function acceptDraft(id: string, opts: AcceptOptions = {}): Promise<{ draft: DeckDraft; cards: number; linked: number; problem?: string }> {
  const draft = await loadDraft(id);
  if (draft.state !== 'draft' || !draft.deck) throw new UserError(draft.state === 'needs-model' ? 'This deck is not written yet: it needs the model. Discard it, or turn the producer\'s model on (YAPPED_SHOWRUNNER_MODEL=on) and press "Write it".' : 'Only a written draft can be accepted.', 409);
  const now = opts.now ?? Date.now();
  // Checked again as it is now: the pictures or the switches may have changed since it was drafted.
  const deck = check(structuredClone(draft.deck), `${draft.deck.id}.json`);
  const checks = draftChecks(deck, { now });
  if (blocks(checks).length) {
    await saveDraft({ ...draft, checks });
    throw new UserError(`It cannot be accepted yet: ${blocks(redactChecks(checks)).map((c) => c.message).join(' ')}`, 409);
  }
  const dir = opts.decksDir ?? liveDecksDir;
  try {
    await writeAtomic(path.join(dir, `${deck.id}.json`), `${JSON.stringify(deck, null, 2)}\n`, 'wx');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new UserError(`A deck with the id ${deck.id} is already in games/decks: nothing was changed.`, 409);
    throw err;
  }
  // Pictures by the asset resolver, on this computer only: a picture file already here that is the item
  // is linked (step 1), every other item gets a plain name card (step 2). No provider is asked.
  let cards = 0;
  let linked = 0;
  let problem: string | undefined;
  if (showsPictures(deck)) {
    try {
      const root = opts.picturesRoot ? { root: opts.picturesRoot } : {};
      const plan = await planFromDisk(deck, root);
      const done = await applyPlan(fallbacksOn() ? plan : { ...plan, items: plan.items.filter((step) => step.link).map(({ card: _c, ...step }) => step) }, deck, { ...root, deckFile: path.join(dir, `${deck.id}.json`), ...(opts.render ? { render: opts.render } : {}) });
      cards = done.carded.length;
      linked = done.linked.length;
      if (done.failed.length) problem = `The deck is in, but ${done.failed.length} name card${done.failed.length === 1 ? '' : 's'} could not be made: run scripts/resolve-pictures.ts --apply ${deck.id}.`;
    } catch (err) {
      problem = `The deck is in, but its pictures could not be resolved (${err instanceof Error ? err.message : String(err)}): run scripts/resolve-pictures.ts --apply ${deck.id}.`;
    }
  }
  let accepted: DeckDraft['accepted'] = { deckId: deck.id };
  if (opts.prepare) {
    try {
      // The deck as it is now on disk: with any picture step 1 linked.
      const live = JSON.parse(await fsp.readFile(path.join(dir, `${deck.id}.json`), 'utf8')) as Deck;
      const where = await opts.prepare(live, draft);
      if (where) accepted = { ...accepted, ...where };
    } catch (err) {
      problem = [problem, `The deck is in, but no challenge was prepared for it (${err instanceof Error ? err.message : String(err)}): make a new batch.`].filter(Boolean).join(' ');
    }
  }
  const settled = await settle({ ...draft, checks, state: 'accepted', decidedAt: new Date(now).toISOString(), accepted }, 'accepted');
  return { draft: settled, cards, linked, ...(problem ? { problem } : {}) };
}

/** Joel's discard: the draft moves to _discarded/ and its topic is not drafted again. Nothing is deleted. */
export async function discardDraft(id: string, now = Date.now()): Promise<DeckDraft> {
  const draft = await loadDraft(id);
  if (draft.state !== 'draft' && draft.state !== 'needs-model') throw new UserError('Only a waiting draft can be discarded.', 409);
  return settle({ ...draft, state: 'discarded', decidedAt: new Date(now).toISOString() }, 'discarded');
}

/** Whether a deck id is free in the live decks folder. */
export const deckIdFree = (id: string, dir = liveDecksDir) => !fs.existsSync(path.join(dir, `${id}.json`));
