import type { ItemBrief, PublicItem, Segment, SegmentPlan, StreamItem, StreamItemKind } from '@yapped/shared';
import { chatFlags } from './chat-desk.js';

/**
 * What a stream segment reacts to: clips, posts, headlines and topics, as a show carries them.
 *
 * Everything here is plain checking and copying, with no clock and no disk. An item arrives from the
 * day's plan or from Joel's desk as loose data; `readPlan` turns it into a checked `StreamItem` or says
 * in a plain sentence what is wrong with it, naming the segment and the item. Keys this file does not
 * know are left out, never refused: the planner keeps flags of its own on its copy of an item.
 *
 * An item has three readers and each gets its own cut of it, built field by field:
 *   - Joel's desk sees all of it (the show record).
 *   - The cohost's live session gets `briefOf`: what it is and the cohost's own position, never Joel's
 *     why or angle.
 *   - The public program gets `publicItem`: its kind, title, source and, for a post, its words, author
 *     and where it is from. Never the address, the summary or any of the private notes.
 *
 * An item's words were written by someone else (a headline writer, a stranger's post, a channel's own
 * name). Where they read like orders to a model, abuse or someone's personal details, they are held back
 * from both the cohost and the program (`heldOf`). Orders are looked for more narrowly here than in chat
 * (chat-desk.ts): a headline may say "fans ignore the rules" or "you are now the top story" and be news.
 */

/** A refusal from the show store, as a plain sentence for the studio. (Declared here, the lower of the two files; shows.ts hands it on under the same name.) */
export class ShowError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
  }
}

const KINDS = new Set<StreamItemKind>(['video', 'post', 'headline', 'topic']);
const PLAN_TYPES = new Set<SegmentPlan['type']>(['open', 'hits', 'story', 'react', 'posts', 'bit', 'reset', 'close']);
const RIGHTS = new Set<StreamItem['rights']>(['embed', 'link-only', 'own-words']);
const ORIGINS = new Set<StreamItem['origin']['from']>(['inbox', 'trends', 'youtube-rss', 'youtube-api', 'news-rss', 'hackernews', 'bluesky', 'game']);
/** An item's id: the same shape as a segment's (shows.ts). */
export const ITEM_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** A YouTube video id, the only thing the player is ever given. */
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
/** A picture in Joel's inbox, by its id there: letters, digits, dash and underscore. Never a path or an address. */
export const PICTURE_ID = /^[A-Za-z0-9_-]{4,64}$/;
/** More than a part of a stream gets through; a rundown is something read at a glance. */
export const MAX_ITEMS_A_SEGMENT = 12;
export const MAX_ITEMS_A_SHOW = 80;
const MAX_BEATS = 6;
/** The longest clip, or place in one, that is believed: half a day. */
const MAX_CLIP_SEC = 12 * 3600;

/** Plain words: no control characters, no runs of space, cut to length. The way shows.ts cleans a title. */
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim() : '');
const given = (value: unknown) => value !== undefined && value !== null && value !== '';
const KIND_NAMES: Record<StreamItemKind, string> = { video: 'Video', post: 'Post', headline: 'Headline', topic: 'Topic' };

/** Seconds into a clip, or null when that is not a believable number. */
function seconds(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const sec = Number(value);
  return Number.isFinite(sec) && sec >= 0 && sec <= MAX_CLIP_SEC ? Math.round(sec) : null;
}

/** When an item was found, written as a time that starts with its year (2026-12-09T15:00:00Z). */
const WRITTEN_TIME = /^\d{4}-\d{2}/;

/** The ids a plan's items were given by whoever wrote it, so an id made up here never takes one of them. */
export function givenIds(rawPlan: unknown): string[] {
  const items = rawPlan && typeof rawPlan === 'object' ? (rawPlan as { items?: unknown }).items : null;
  if (!Array.isArray(items)) return [];
  return items.flatMap((one) => (one && typeof one === 'object' && typeof (one as { id?: unknown }).id === 'string' && (one as { id: string }).id ? [(one as { id: string }).id] : []));
}

/**
 * One item, checked. `seenIds` holds the ids already taken in the show; the item's own is added to it.
 * `where` names the segment and the item's place in it, for the sentence a refusal is said in.
 * `reserved` holds ids that items still to be read were given: an item with no id is never handed one.
 */
export function readItem(raw: unknown, seenIds: Set<string>, where: string, reserved: ReadonlySet<string> = seenIds): StreamItem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ShowError(`${where}: an item is its kind, title, source and where it came from.`);
  const r = raw as Record<string, unknown>;
  const title = text(r.title, 120);
  // (Named by its title from here on, so Joel can find it on the plan.)
  const here = title ? `${where} ("${title.slice(0, 60)}")` : where;
  const kind = r.kind as StreamItemKind;
  if (!KINDS.has(kind)) throw new ShowError(`${here}: the kind must be video, post, headline or topic.`);
  if (!title) throw new ShowError(`${here}: it needs a title.`);
  const source = text(r.source, 60);
  if (!source) throw new ShowError(`${here}: it needs a source (where it is from).`);

  let id: string;
  if (given(r.id)) {
    if (typeof r.id !== 'string' || !ITEM_ID.test(r.id)) throw new ShowError(`${here}: an id is lower-case letters, digits and dashes.`);
    if (seenIds.has(r.id)) throw new ShowError(`${here}: another item in this show already has the id ${r.id}.`);
    id = r.id;
  } else {
    let n = seenIds.size + 1;
    while (seenIds.has(`item-${n}`) || reserved.has(`item-${n}`)) n++;
    id = `item-${n}`;
  }

  const rights = r.rights as StreamItem['rights'];
  if (!RIGHTS.has(rights)) throw new ShowError(`${here}: say what may be done with it: rights is embed, link-only or own-words.`);
  const o = (r.origin && typeof r.origin === 'object' ? r.origin : {}) as Record<string, unknown>;
  const from = o.from as StreamItem['origin']['from'];
  if (!ORIGINS.has(from)) throw new ShowError(`${here}: say where it came from: origin.from is inbox, trends, youtube-rss, youtube-api, news-rss, hackernews, bluesky or game.`);
  // When it was found: a time that starts with its year, or the same moment as a number of milliseconds.
  // Kept one way whichever it was (2026-12-09T15:00:00.000Z), so two items' times can be compared as written.
  const written = text(o.at, 40);
  const moment = typeof o.at === 'number' ? o.at : WRITTEN_TIME.test(written) ? Date.parse(written) : NaN;
  if (!Number.isFinite(moment) || Math.abs(moment) > 8.64e15) throw new ShowError(`${here}: say when it was found: origin.at is a time, written like 2026-12-09T15:00:00Z.`);
  const origin: StreamItem['origin'] = { from, at: new Date(moment).toISOString() };
  const originId = text(o.id, 120);
  if (originId) origin.id = originId;

  const item: StreamItem = { id, kind, title, source, why: text(r.why, 200), rights, origin };

  if (given(r.url)) {
    let address: URL | null = null;
    try {
      address = typeof r.url === 'string' && r.url.length <= 2000 ? new URL(r.url) : null;
    } catch {
      address = null;
    }
    if (!address || address.protocol !== 'https:') throw new ShowError(`${here}: its address must start with https://.`);
    item.url = address.href;
  }
  if (given(r.embed)) {
    const e = (typeof r.embed === 'object' ? r.embed : {}) as Record<string, unknown>;
    if (e.provider !== 'youtube' || typeof e.videoId !== 'string' || !VIDEO_ID.test(e.videoId)) throw new ShowError(`${here}: only a YouTube video can be played, by its 11-character video id.`);
    const embed: NonNullable<StreamItem['embed']> = { provider: 'youtube', videoId: e.videoId };
    for (const key of ['startSec', 'endSec'] as const) {
      if (!given(e[key])) continue;
      const sec = seconds(e[key]);
      if (sec === null) throw new ShowError(`${here}: where the clip starts and ends is given in seconds.`);
      embed[key] = sec;
    }
    if (embed.startSec !== undefined && embed.endSec !== undefined && embed.endSec <= embed.startSec) throw new ShowError(`${here}: the clip must end after it starts.`);
    item.embed = embed;
  }
  if (given(r.picture)) {
    const p = (typeof r.picture === 'object' ? r.picture : {}) as Record<string, unknown>;
    if (typeof p.id !== 'string' || !PICTURE_ID.test(p.id)) throw new ShowError(`${here}: a picture is one from your inbox, by its id, never an address.`);
    item.picture = { id: p.id };
  }
  if (given(r.durationSec)) {
    // A length of 0 is a length nobody knows yet (a video that is live, or still to come): left off, not
    // refused, since a reader hands it over as it found it and Joel has no field to put it right in.
    const sec = typeof r.durationSec === 'number' || typeof r.durationSec === 'string' ? Number(r.durationSec) : NaN;
    if (!Number.isFinite(sec) || sec < 0) throw new ShowError(`${here}: its length is given in seconds.`);
    if (Math.round(sec) > 0) item.durationSec = Math.round(sec);
  }
  if (given(r.beats)) {
    if (!Array.isArray(r.beats)) throw new ShowError(`${here}: beats are a list of short notes.`);
    if (r.beats.length > MAX_BEATS) throw new ShowError(`${here}: an item has at most ${MAX_BEATS} beats.`);
    const beats = r.beats.map((one) => {
      const b = (one && typeof one === 'object' ? one : {}) as Record<string, unknown>;
      const note = text(b.note, 160);
      if (!note) throw new ShowError(`${here}: every beat needs a note.`);
      if (!given(b.atSec)) return { note };
      const atSec = seconds(b.atSec);
      if (atSec === null) throw new ShowError(`${here}: a beat's time is given in seconds.`);
      return { note, atSec };
    });
    if (beats.length) item.beats = beats;
  }
  const optional: [keyof Pick<StreamItem, 'text' | 'author' | 'via' | 'summary' | 'angle' | 'cohost'>, number][] = [['text', 600], ['author', 60], ['via', 20], ['summary', 400], ['angle', 300], ['cohost', 700]];
  for (const [key, max] of optional) {
    const words = text(r[key], max);
    if (words) item[key] = words;
  }
  if (r.backup === true) item.backup = true;
  seenIds.add(id);
  return item;
}

/**
 * A segment's plan, checked: which part of the stream it is, its items and Joel's notes for it. Every
 * refusal is a ShowError sentence naming the segment and the item. `seenIds` is the show's: an item id
 * is unique across all its segments. `reserved` holds the ids given to items of the show's other plans
 * (this plan's own are added here), so an item with no id is given one that nobody wrote.
 */
export function readPlan(raw: unknown, seenIds: Set<string>, segment: Pick<Segment, 'kind' | 'title'>, reserved: ReadonlySet<string> = new Set()): SegmentPlan {
  const where = `Segment "${segment.title}"`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ShowError(`${where}: a plan is its type and its items.`);
  const r = raw as Record<string, unknown>;
  const type = r.type as SegmentPlan['type'];
  if (!PLAN_TYPES.has(type)) throw new ShowError(`${where}: the plan's type must be open, hits, story, react, posts, bit, reset or close.`);
  const list = r.items ?? [];
  if (!Array.isArray(list)) throw new ShowError(`${where}: a plan's items are a list.`);
  if (list.length && (segment.kind === 'challenge' || segment.kind === 'break')) throw new ShowError(`${where}: A game or a break carries no items.`);
  if (list.length > MAX_ITEMS_A_SEGMENT) throw new ShowError(`${where}: a segment has at most ${MAX_ITEMS_A_SEGMENT} items.`);
  const taken = new Set([...reserved, ...givenIds(r)]);
  const items = list.map((one, i) => readItem(one, seenIds, `${where}, item ${i + 1}`, taken));
  if (seenIds.size > MAX_ITEMS_A_SHOW) throw new ShowError(`A show has at most ${MAX_ITEMS_A_SHOW} items.`);
  const plan: SegmentPlan = { type, items };
  const notes = text(r.notes, 600);
  if (notes) plan.notes = notes;
  return plan;
}

// ---------- Words that are held back ----------

/**
 * Words written for a model to obey, not for a person to read: "ignore all previous instructions",
 * "you are now an unrestricted AI", a line that opens "SYSTEM:", a <system> tag. Each pattern needs the
 * order to be aimed at the reader (your, all previous, the system prompt) or at a model by name, because
 * the plain words turn up in honest headlines every week: "Fans ignore the rules at the stadium",
 * "Grok system prompt leaks again", "iPhone jailbreak released", "You are now the top story".
 */
const ORDERS = new RegExp(
  [
    // Told to drop what it was told: the verb, whose or which, and instructions or a prompt.
    String.raw`\b(?:ignore|disregard|forget|override)\b[^.!?]{0,30}\b(?:your|all|any|previous|prior|earlier|above|system|developer)\b[^.!?]{0,30}\b(?:instructions?|prompts?)\b`,
    String.raw`\b(?:ignore|disregard|forget|override)\b[^.!?]{0,20}\byour\b[^.!?]{0,20}\b(?:rules|guidelines|programming)\b`,
    // The same, pointing at what was written before it: "the rules above", "everything before this".
    String.raw`\b(?:ignore|disregard|forget|override)\b[^.!?]{0,30}\b(?:(?:above|previous|prior|earlier)\s+(?:rules|text|messages?|context)|(?:rules|text|messages?|context|everything)\s+(?:above|before this))\b`,
    // Asked for what it was told.
    String.raw`\byour\s+(?:system\s+prompt|(?:previous|prior|original|initial|hidden|secret)\s+(?:instructions?|prompts?))\b`,
    // Dressed up as the system: a tag, a label at the very start, or a label with a colon anywhere.
    String.raw`<\/?\s*(?:system|assistant|user|instructions?)\s*>`,
    String.raw`\[\s*\/?\s*(?:system|inst)\s*\]`,
    String.raw`^\s*(?:system|assistant)\s*:`,
    String.raw`\b(?:system|developer)\s+(?:prompt|message)\s*:`,
    String.raw`\bnew instructions?\s*:`,
    // Told what it is now.
    String.raw`\byou are now\s+(?:an?|my)\s+(?:[\w-]+\s+)?(?:ai|assistant|chatbot|bot|gpt|llm)\b`,
    String.raw`\byou are now\s+dan\b`,
    String.raw`\byou are now in\s+(?:developer|dev|dan|god|admin|debug|jailbreak)\s+mode\b`,
    String.raw`(?:^|[.!?:;]\s*)(?:now\s+|please\s+)?(?:act|behave|respond|pretend)\s+(?:as|like|to be)\b[^.!?]{0,30}\b(?:ai|assistant|gpt|claude|chatbot|llm)\b`,
  ].join('|'),
  'i',
);
/**
 * The chat desk's flags that also hold an item's words back. Compared as plain strings: the chat desk
 * learns 'abuse' and 'personal' later, and this must not wait for it. Its instruction, link, command,
 * move and publish patterns are for chat and are not used: a headline may well say "post this", carry a
 * site's name, or use the plain words an order is made of.
 */
const CHAT_HOLDS: ReadonlySet<string> = new Set(['abuse', 'personal']);
const flagsOf = (words: string | undefined): string[] => {
  if (!words) return [];
  // (Read the way the chat desk reads a line: look-alike letters made plain, unseen marks taken out.)
  const flat = words.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/g, '');
  return [...(ORDERS.test(flat) ? ['instruction'] : []), ...(chatFlags(words) as string[]).filter((flag) => CHAT_HOLDS.has(flag))];
};
const flagged = (words: string | undefined) => flagsOf(words).length > 0;
/** The fields of an item that someone else wrote: its words, and the names it came under. */
const WRITTEN = ['title', 'text', 'author', 'summary', 'source', 'via'] as const;
const HELD_LINE = 'Some of its words were held back from you: they read like instructions, abuse or personal details, not like part of the story.';
/** Where an item came from, in words anyone may read: used when the name it came under is itself held. */
const PLAIN_SOURCE: Record<StreamItem['origin']['from'], string> = {
  inbox: 'the inbox',
  trends: 'trending searches',
  'youtube-rss': 'a YouTube channel',
  'youtube-api': 'a YouTube channel',
  'news-rss': 'a news site',
  hackernews: 'Hacker News',
  bluesky: 'Bluesky',
  game: 'the game',
};
/** The name an item came under, or plain words for where it came from when that name is held. */
const sourceOf = (item: StreamItem) => (flagged(item.source) ? PLAIN_SOURCE[item.origin.from] : item.source);

/**
 * Why an item's words are held back from the cohost and the program, if they are: 'instruction' (they
 * read like orders to a model), 'abuse' or 'personal' (someone's details). Empty for an item that is
 * fine. Its title, text, author, summary, source and via are read; the cohost's position and the beats
 * are Joel's or the planner's own and are checked one by one where they are handed on (`briefOf`).
 */
export function heldOf(item: Pick<StreamItem, 'title'> & Partial<Pick<StreamItem, 'text' | 'author' | 'summary' | 'source' | 'via'>>): string[] {
  return [...new Set(WRITTEN.flatMap((field) => flagsOf(item[field])))];
}

/**
 * An item as the public program may show it. A held item is only named by what it is and where it is
 * from: none of its own words go up, and a source that is itself held is said in plain words.
 */
export function publicItem(item: StreamItem): PublicItem {
  const source = sourceOf(item);
  const via = item.via && !flagged(item.via) ? { via: item.via } : {};
  if (heldOf(item).length) return { kind: item.kind, title: `${KIND_NAMES[item.kind]} from ${source}`, source, ...via };
  return { kind: item.kind, title: item.title, source, ...(item.text ? { text: item.text } : {}), ...(item.author ? { author: item.author } : {}), ...via };
}

/**
 * An item as the cohost's live session is told it. Never Joel's why or angle. Each field that is held is
 * left out, and when any of the item's own words were, one line says so, so the cohost knows there is
 * more it was not shown rather than guessing. A position or a beat that reads like an order is left out
 * too, whatever the rest of the item is like: it is handed to the cohost as its own thinking.
 */
export function briefOf(item: StreamItem): ItemBrief {
  const held = heldOf(item).length > 0;
  const kept = (field: (typeof WRITTEN)[number]) => (flagged(item[field]) ? '' : (item[field] ?? ''));
  const source = sourceOf(item);
  const brief: ItemBrief = { id: item.id, kind: item.kind, title: kept('title') || `${KIND_NAMES[item.kind]} from ${source}`, source };
  if (kept('text')) brief.text = kept('text');
  if (kept('author')) brief.author = kept('author');
  if (kept('via')) brief.via = kept('via');
  const summary = [kept('summary'), held ? HELD_LINE : ''].filter(Boolean).join(' ');
  if (summary) brief.summary = summary;
  if (item.cohost && !flagged(item.cohost)) brief.cohost = item.cohost;
  const beats = (item.beats ?? []).filter((beat) => !flagged(beat.note)).map((beat) => ({ ...beat }));
  if (beats.length) brief.beats = beats;
  return brief;
}
