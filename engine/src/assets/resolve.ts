import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Deck, GameItem } from '@yapped/shared';
import { CARD_LOOK, cardSpec, renderCard, type CardSpec, type RunFfmpeg } from './card.js';
import { matchFile, type PictureFile } from './match.js';
import { FALLBACK_DIR, fallbackPicture, isFallbackPicture, pictureFile, picturesRoot } from './paths.js';
import type { PictureProvider } from './providers.js';

/**
 * Every deck item with a picture to show, resolved on this computer where it can be:
 *
 *   1. a picture file already here that is the item (assets/match.ts): the deck is pointed at it;
 *   2. a fallback name card made here (assets/card.ts), kept in `<deck>/_fallback/`, never written into
 *      the deck: a loaded deck shows it wherever the item has no real picture (withFallbackPictures);
 *   3. optional paid or online providers (assets/providers.ts), off unless switched on, tried only for
 *      items still without a real picture. The card from step 2 is still made, as the safety net.
 *
 * planDeck() says what would be done and changes nothing; applyPlan() does it.
 */

/** What an item shows now. */
export type PictureState = 'real' | 'fallback' | 'none';

/** Whether a picture is on disk, by its picture path. */
export type Exists = (rel: string) => boolean;
export const onDisk: Exists = (rel) => {
  const file = pictureFile(rel);
  return !!file && fs.existsSync(file);
};

/** Whether fallback name cards stand in for missing pictures: yes, unless YAPPED_FALLBACK_PICTURES=off. */
export const fallbacksOn = (env: NodeJS.ProcessEnv = process.env) => env.YAPPED_FALLBACK_PICTURES?.trim().toLowerCase() !== 'off';

/**
 * A real picture the item names and that is there; else its fallback card if that is there (and cards
 * are on); else none.
 */
export function pictureState(deckId: string, item: GameItem, exists: Exists = onDisk, env: NodeJS.ProcessEnv = process.env): PictureState {
  if (item.picture && !isFallbackPicture(item.picture) && exists(item.picture)) return 'real';
  if (!fallbacksOn(env)) return 'none';
  if (isFallbackPicture(item.picture) && exists(item.picture!)) return 'fallback';
  return exists(fallbackPicture(deckId, item.id)) ? 'fallback' : 'none';
}

/**
 * The deck as it should be shown: an item with no real picture shows its fallback card, when one has been
 * made. The deck file is not changed. YAPPED_FALLBACK_PICTURES=off turns this off.
 */
export function withFallbackPictures<D extends Deck>(deck: D, exists: Exists = onDisk, env: NodeJS.ProcessEnv = process.env): D {
  if (!fallbacksOn(env)) return deck;
  let changed = false;
  const items = deck.items.map((item) => {
    if (item.picture && exists(item.picture)) return item;
    const card = fallbackPicture(deck.id, item.id);
    if (!pictureFile(card) || !exists(card)) return item;
    changed = true;
    return { ...item, picture: card };
  });
  return changed ? ({ ...deck, items } as D) : deck;
}

/** Formats whose items are shown as pictures (as game/decks.ts showsPictures). */
export const pictured = (deck: Deck) => deck.format !== 'guess-number' && deck.format !== 'top-ten';

// ---------- What is on disk ----------

/** Every real picture file under the pictures folder (fallback cards are not candidates for step 1). */
export async function listPictureFiles(root: string = picturesRoot): Promise<PictureFile[]> {
  const out: PictureFile[] = [];
  for (const dir of await fsp.readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!dir.isDirectory() || dir.name === FALLBACK_DIR) continue;
    for (const file of await fsp.readdir(path.join(root, dir.name)).catch(() => [] as string[])) {
      const rel = `${dir.name}/${file}`;
      if (file.endsWith('.jpg') && pictureFile(rel)) out.push({ rel, deckId: dir.name });
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

/**
 * Pictures a person looked at and turned down, by picture path, with why: games/decks/pictures/rejected.json.
 * A rejected file is never matched to an item by step 1.
 */
export async function readRejected(root: string = picturesRoot): Promise<Map<string, string>> {
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(root, 'rejected.json'), 'utf8')) as { pictures?: Record<string, string> };
    return new Map(Object.entries(raw.pictures ?? {}));
  } catch {
    return new Map();
  }
}

/** The cards already made for a deck, and what each was made from, so a renamed item gets a new card. */
interface CardManifest {
  look: number;
  cards: Record<string, CardSpec>;
}
const manifestFile = (deckId: string, root: string) => path.join(root, deckId, FALLBACK_DIR, 'cards.json');
async function readManifest(deckId: string, root: string): Promise<CardManifest> {
  try {
    const raw = JSON.parse(await fsp.readFile(manifestFile(deckId, root), 'utf8')) as CardManifest;
    return raw && typeof raw.cards === 'object' ? raw : { look: CARD_LOOK, cards: {} };
  } catch {
    return { look: CARD_LOOK, cards: {} };
  }
}
const sameSpec = (a: CardSpec | undefined, b: CardSpec) => !!a && JSON.stringify(a) === JSON.stringify(b);

// ---------- The plan ----------

export interface ItemPlan {
  itemId: string;
  name: string;
  /** What it shows today. */
  now: PictureState;
  /** Step 1: the existing file it will be pointed at. */
  link?: { rel: string; own: boolean };
  /** Step 2: its fallback card will be made (or made again, because the name or the look changed). */
  card?: CardSpec & { rel: string; remake: boolean };
  /** Step 3: the providers that would be asked, when switched on. */
  providers?: PictureProvider['id'][];
}

export interface DeckPicturePlan {
  deckId: string;
  /** False for a format that shows no pictures: nothing is planned. */
  pictured: boolean;
  items: ItemPlan[];
  /** Items with a real picture, now and after step 1. */
  real: { now: number; after: number };
  total: number;
}

export interface PlanInputs {
  files: PictureFile[];
  rejected?: ReadonlySet<string>;
  exists?: Exists;
  /** The cards already made, per item id (from the deck's _fallback/cards.json). */
  made?: Record<string, CardSpec>;
  madeLook?: number;
  providers?: PictureProvider[];
}

/** What resolving would do to one deck. Changes nothing. */
export function planDeck(deck: Deck, inputs: PlanInputs): DeckPicturePlan {
  const exists = inputs.exists ?? onDisk;
  const items: ItemPlan[] = [];
  if (!pictured(deck)) return { deckId: deck.id, pictured: false, items, real: { now: 0, after: 0 }, total: deck.items.length };
  let realNow = 0;
  let realAfter = 0;
  for (const item of deck.items) {
    const now = pictureState(deck.id, item, exists);
    if (now === 'real') {
      realNow++;
      realAfter++;
      continue;
    }
    const plan: ItemPlan = { itemId: item.id, name: item.name, now };
    const found = matchFile(item, deck, inputs.files, inputs.rejected);
    if (found) {
      plan.link = { rel: found.rel, own: found.own };
      realAfter++;
    } else {
      const rel = fallbackPicture(deck.id, item.id);
      if (pictureFile(rel)) {
        const spec = cardSpec(item, deck);
        const there = exists(rel);
        const current = there && inputs.madeLook === CARD_LOOK && sameSpec(inputs.made?.[item.id], spec);
        if (!current) plan.card = { ...spec, rel, remake: there };
      }
      if (inputs.providers?.length) plan.providers = inputs.providers.map((p) => p.id);
    }
    if (plan.link || plan.card || plan.providers) items.push(plan);
  }
  return { deckId: deck.id, pictured: true, items, real: { now: realNow, after: realAfter }, total: deck.items.length };
}

// ---------- Doing it ----------

export interface ApplyOptions {
  /** The pictures folder (a temporary one in tests). */
  root?: string;
  /** The deck file to point at step 1's files. Leave out to leave the deck file alone. */
  deckFile?: string;
  render?: (spec: CardSpec, out: string) => Promise<void>;
  run?: RunFfmpeg;
  providers?: PictureProvider[];
  log?: (line: string) => void;
}

export interface ApplyResult {
  linked: string[];
  carded: string[];
  provided: string[];
  failed: { itemId: string; why: string }[];
}

/**
 * Do what the plan says: point the deck file at step 1's files (only the picture field of those items
 * changes), make step 2's cards and record them, and ask switched-on providers. A card that cannot be made
 * is reported and the rest carry on.
 */
export async function applyPlan(plan: DeckPicturePlan, deck: Deck, opts: ApplyOptions = {}): Promise<ApplyResult> {
  const root = opts.root ?? picturesRoot;
  const result: ApplyResult = { linked: [], carded: [], provided: [], failed: [] };
  const render = opts.render ?? ((spec: CardSpec, out: string) => renderCard(spec, out, opts.run));
  const links = new Map<string, string>();
  for (const step of plan.items) if (step.link) links.set(step.itemId, step.link.rel);

  // Step 3 (switched-on providers only). Their cards are still made below, as the safety net.
  const byId = new Map(deck.items.map((item) => [item.id, item]));
  for (const step of plan.items) {
    if (step.link || !opts.providers?.length) continue;
    for (const provider of opts.providers) {
      const got = await provider.find(byId.get(step.itemId)!, deck).catch((err: Error) => {
        result.failed.push({ itemId: step.itemId, why: `${provider.id}: ${err.message}` });
        return null;
      });
      if (got && !isFallbackPicture(got)) {
        links.set(step.itemId, got);
        result.provided.push(step.itemId);
        opts.log?.(`  ${provider.id}: ${step.name} -> ${got}`);
        break;
      }
    }
  }

  // Step 2: the cards, and a record of what each was made from.
  const cards = plan.items.filter((step) => step.card);
  if (cards.length) {
    const manifest = await readManifest(plan.deckId, root);
    if (manifest.look !== CARD_LOOK) manifest.cards = {};
    manifest.look = CARD_LOOK;
    for (const step of cards) {
      const { rel, remake: _remake, ...spec } = step.card!;
      const out = path.join(root, ...rel.split('/'));
      try {
        await render(spec, out);
        manifest.cards[step.itemId] = spec;
        result.carded.push(step.itemId);
        opts.log?.(`  card: ${step.name} ${spec.icon} -> ${rel}`);
      } catch (err) {
        result.failed.push({ itemId: step.itemId, why: `card: ${(err as Error).message.split('\n')[0]}` });
      }
    }
    await fsp.mkdir(path.dirname(manifestFile(plan.deckId, root)), { recursive: true });
    await fsp.writeFile(manifestFile(plan.deckId, root), `${JSON.stringify(manifest, null, 2)}\n`);
  }

  // Step 1 (and any provider's pictures): only the picture field of those items changes in the deck file.
  if (links.size && opts.deckFile) {
    const raw = JSON.parse(await fsp.readFile(opts.deckFile, 'utf8')) as Deck;
    for (const item of raw.items) {
      const rel = links.get(item.id);
      if (rel && fs.existsSync(path.join(root, ...rel.split('/')))) {
        item.picture = rel;
        if (!result.provided.includes(item.id)) result.linked.push(item.id);
      }
    }
    await fsp.writeFile(opts.deckFile, `${JSON.stringify(raw, null, 2)}\n`);
  }
  return result;
}

/** Plan with what is on disk: every real picture file, the rejected list, the deck's card record. */
export async function planFromDisk(deck: Deck, opts: { root?: string; providers?: PictureProvider[]; files?: PictureFile[]; rejected?: ReadonlySet<string> } = {}): Promise<DeckPicturePlan> {
  const root = opts.root ?? picturesRoot;
  const manifest = await readManifest(deck.id, root);
  const exists: Exists = (rel) => {
    const file = pictureFile(rel, root);
    return !!file && fs.existsSync(file);
  };
  return planDeck(deck, {
    files: opts.files ?? (await listPictureFiles(root)),
    rejected: opts.rejected ?? new Set((await readRejected(root)).keys()),
    exists,
    made: manifest.cards,
    madeLook: manifest.look,
    providers: opts.providers,
  });
}

/**
 * Make the fallback cards a deck is missing, and nothing else: no deck file is written and nothing leaves
 * the computer. Called after a picture search, so a new deck has a card for every item the search missed.
 */
export async function makeFallbackCards(deck: Deck, opts: { root?: string; render?: ApplyOptions['render'] } = {}): Promise<string[]> {
  const plan = await planFromDisk(deck, { root: opts.root });
  const cardsOnly: DeckPicturePlan = { ...plan, items: plan.items.filter((step) => step.card && !step.link).map(({ link: _l, providers: _p, ...step }) => step) };
  return (await applyPlan(cardsOnly, deck, { root: opts.root, render: opts.render })).carded;
}
