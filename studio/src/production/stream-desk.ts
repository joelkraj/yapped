import type { LiveCommand, PublicItem, StreamItem } from '@yapped/shared';
import { youtubeWatchUrl } from '../watch/embed';
import { blockedWhy, type WatchItem, type WatchReport } from '../watch/protocol';

/**
 * The plain rules behind the stream desk (StreamDesk.tsx; no DOM, no React, so the engine's tests read
 * this file): what the watch window is given for an item, which word about the item on now is the
 * newest, what the engine is told while a clip plays, the desk's line about the watch window, the
 * nudge to pause and talk, and a find from the desk as an item the show store takes.
 */

// ---------- What viewers see ----------

const KIND_NAMES: Record<StreamItem['kind'], string> = { video: 'Video', post: 'Post', headline: 'Headline', topic: 'Topic' };

/**
 * An item as the watch window is given it. Viewers see the watch window, so it carries only what may be
 * shown: the item's id and kind, its words as the engine named it for viewers (`publicItems`, where a
 * held item is named only by what it is and where it is from), the clip when the item may be played
 * there, and Joel's screenshot as a data address. Never the address, why it is in the show, the feed's
 * summary, Joel's angle, Gremlin's brief or the beats.
 *
 * With no public naming from the engine (an older engine), an item whose words were held is named by its
 * kind alone; one that was not is named by its own public fields.
 */
export function watchItemOf(item: StreamItem, shown: { publicItem?: PublicItem | null; held?: readonly string[] } = {}, pictureDataUrl?: string | null): WatchItem {
  const named: PublicItem = shown.publicItem ?? (shown.held?.length ? { kind: item.kind, title: KIND_NAMES[item.kind], source: '' } : { kind: item.kind, title: item.title, source: item.source, ...(item.text ? { text: item.text } : {}), ...(item.author ? { author: item.author } : {}), ...(item.via ? { via: item.via } : {}) });
  const out: WatchItem = { id: item.id, kind: item.kind, title: named.title, source: named.source };
  if (named.text) out.text = named.text;
  if (named.author) out.author = named.author;
  if (named.via) out.via = named.via;
  // Only a clip that may be shown in the player is put in it; one that is a link only is drawn as a card.
  if (item.embed && item.rights === 'embed') {
    const { videoId, startSec, endSec } = item.embed;
    out.embed = { provider: 'youtube', videoId, ...(startSec !== undefined ? { startSec } : {}), ...(endSec !== undefined ? { endSec } : {}) };
  }
  if (pictureDataUrl && pictureDataUrl.startsWith('data:image/')) out.pictureDataUrl = pictureDataUrl;
  return out;
}

/** The clip's own page on YouTube, for a clip that will not play in the watch window; null for one that is not a clip. */
export function youtubeLinkOf(item: StreamItem): string | null {
  if (item.embed) return youtubeWatchUrl(item.embed.videoId, item.embed.startSec);
  return item.url && /^https:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//.test(item.url) ? item.url : null;
}

// ---------- The item on now, from three places ----------

/**
 * Where the desk heard which item is on: the answer to one of its own presses, the panel's look at the
 * record every 4 seconds, or the live session's 'show' event. Each says the show's revision.
 */
export interface HeardItem {
  showId: string;
  revision: number;
  itemId: string | null;
  from: 'op' | 'record' | 'live';
}

/**
 * The newest word on which item is on. A higher revision always wins. At the same revision the record
 * (an answer or a look) wins over the live event, since it also carries the items. Word about another
 * show starts again from that show.
 */
export function followItem(seen: HeardItem | null, heard: HeardItem): HeardItem {
  if (!seen || seen.showId !== heard.showId) return heard;
  if (heard.revision > seen.revision) return heard;
  if (heard.revision === seen.revision && heard.from !== 'live' && seen.from === 'live') return heard;
  return seen;
}

// ---------- While a clip plays ----------

type Watching = Extract<LiveCommand, { type: 'watching' }>;

/**
 * What the engine is told for a state the watch window reported: on while a clip plays (the window says
 * so every 5 seconds, and Gremlin's silence holds only while that keeps coming, at least every 20), off
 * for paused, ended, blocked or nothing playing, with where the clip stands.
 */
export function watchingCommand(report: Pick<WatchReport, 'state' | 'itemId' | 'atSec'>, atEpochMs: number): Watching {
  return { type: 'watching', on: report.state === 'playing', ...(report.itemId ? { itemId: report.itemId } : {}), atSec: Math.max(0, Math.round(report.atSec * 10) / 10), atEpochMs };
}

/** Whether to send it: every 'on' (it is the heartbeat), and an 'off' only after an 'on', so a card that sits idle says nothing. */
export function shouldSendWatching(last: Pick<Watching, 'on'> | null, next: Pick<Watching, 'on'>): boolean {
  return next.on || last?.on === true;
}

/** Since when a clip has been playing without a pause (epoch ms), or null when it is not playing. */
export function playingSince(since: number | null, report: Pick<WatchReport, 'state'> | null, now: number): number | null {
  if (report?.state !== 'playing') return null;
  return since ?? now;
}

/** The nudge's default, in seconds: YAPPED_WATCH_NUDGE_SEC is 90 unless set. */
export const DEFAULT_NUDGE_SEC = 90;

const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** "playing 2:10 without a pause", which turns into a nudge to pause and talk once it has run `nudgeSec`. */
export function nudgeLine(since: number | null, now: number, nudgeSec = DEFAULT_NUDGE_SEC): { text: string; nudge: boolean } | null {
  if (since === null) return null;
  const sec = (now - since) / 1000;
  const nudge = sec >= nudgeSec;
  return { text: `${nudge ? 'Pause and talk: ' : ''}playing ${clock(sec)} without a pause`, nudge };
}

/** The nudge's seconds from the forecast answer when it carries them (watchNudgeSec), else the default. */
export function nudgeSecOf(answer: unknown): number {
  const given = answer && typeof answer === 'object' ? (answer as { watchNudgeSec?: unknown }).watchNudgeSec : undefined;
  return typeof given === 'number' && Number.isFinite(given) && given >= 10 && given <= 3600 ? given : DEFAULT_NUDGE_SEC;
}

// ---------- The watch window, as the desk says it ----------

export interface WatchLine {
  text: string;
  tone: 'ok' | 'warn' | 'bad';
  /** The clip refused to play: the desk offers Cannot show and Open on YouTube. */
  blocked: boolean;
}

/**
 * The desk's line about the watch window: not open, not clicked yet (its sound may not start), hidden,
 * a clip that refuses to play, an item it would not take, or how the clip stands.
 */
export function watchLine(open: boolean, report: WatchReport | null, expected: string | null): WatchLine {
  if (!open) return { text: 'Watch window: not open. Open it, and keep it uncovered: OBS takes the clip from it.', tone: 'warn', blocked: false };
  if (!report) return { text: 'Watch window: opening…', tone: 'warn', blocked: false };
  if (report.state === 'blocked' && (!expected || report.itemId === expected)) return { text: `This video refuses embedding. ${blockedWhy(report.code)}`, tone: 'bad', blocked: true };
  if (expected && report.itemId !== expected) return { text: 'Watch window: it is still showing what was up before, since this item had nothing it could draw.', tone: 'warn', blocked: false };
  if (report.hidden) return { text: 'Watch window: hidden or minimised: OBS may freeze it. Bring it back and keep it uncovered.', tone: 'warn', blocked: false };
  if (!report.armed) return { text: 'Watch window: click it once to arm sound.', tone: 'warn', blocked: false };
  const states: Record<WatchReport['state'], string> = { idle: report.itemId ? 'up' : 'nothing up', playing: `playing at ${clock(report.atSec)}`, paused: `paused at ${clock(report.atSec)}`, ended: 'the clip has ended', blocked: 'blocked' };
  return { text: `Watch window: ${states[report.state]}.`, tone: 'ok', blocked: false };
}

// ---------- A find from the desk ----------

/** A find as the engine's inbox gives it back (engine/src/stream/inbox.ts Find). */
export interface DeskFind {
  id: string;
  at: string;
  url?: string;
  text?: string;
  author?: string;
  via?: string;
  note?: string;
  pictureId?: string;
  title?: string;
  source?: string;
  videoId?: string;
  embeddable?: 'yes' | 'no' | 'unknown';
  problem?: string;
}

/** What Joel typed in the desk's Add a find form. */
export interface FindForm {
  url: string;
  text: string;
  author: string;
  via: string;
  note: string;
  pictureDataUrl: string | null;
}

export const blankFind = (): FindForm => ({ url: '', text: '', author: '', via: '', note: '', pictureDataUrl: null });

/** The inbox request for the form, or the sentence that says what is missing. */
export function findRequest(form: FindForm): { body: Record<string, string> } | { error: string } {
  const body: Record<string, string> = {};
  for (const key of ['url', 'text', 'author', 'via', 'note'] as const) if (form[key].trim()) body[key] = form[key].trim();
  if (form.pictureDataUrl) body.pictureDataUrl = form.pictureDataUrl;
  if (!body.url && !body.text && !body.pictureDataUrl) return { error: 'Paste a link, the words of a post, or add a screenshot.' };
  return { body };
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'a link';
  }
};

/**
 * A find as a new item for the show (the store's item-add checks it again). A YouTube address is a clip,
 * words or a screenshot are a post, and a bare link is a headline: the way the planner reads Joel's finds
 * (engine/src/stream/inbox.ts asCandidate). Joel's note to himself is his angle, never shown.
 */
export function findToItem(find: DeskFind): Record<string, unknown> {
  const origin = { from: 'inbox', at: find.at, id: find.id };
  const shared = { id: `find-${find.id}`, why: 'Added from the desk during the show.', ...(find.url ? { url: find.url } : {}), ...(find.note ? { angle: find.note.slice(0, 300) } : {}), origin };
  if (find.videoId) {
    const embeddable = find.embeddable ?? 'unknown';
    return { ...shared, kind: 'video', title: find.title ?? 'A YouTube video', source: find.source ?? 'YouTube', embed: { provider: 'youtube', videoId: find.videoId }, rights: embeddable === 'no' ? 'link-only' : 'embed' };
  }
  if (find.text || find.pictureId) {
    const where = find.via ?? '';
    const who = find.author ?? (where ? 'A post' : 'A note');
    return {
      ...shared,
      kind: 'post',
      title: `${who}${where ? ` on ${where}` : ''}`.slice(0, 120),
      source: (where || 'Own note').slice(0, 60),
      ...(find.text ? { text: find.text } : {}),
      ...(find.author ? { author: find.author } : {}),
      ...(where ? { via: where } : {}),
      ...(find.pictureId ? { picture: { id: find.pictureId } } : {}),
      rights: 'own-words',
    };
  }
  const host = find.url ? hostOf(find.url) : 'a link';
  return { ...shared, kind: 'headline', title: find.title ?? `A link to ${host}`, source: host.slice(0, 60), rights: 'link-only' };
}

// ---------- Callbacks and the forecast ----------

/** What a kept callback is: a few words, at most 200 characters, or the sentence that says what is wrong. */
export function callbackText(typed: string | null): { text: string } | { error: string } | null {
  if (typed === null) return null;
  const text = typed.replace(/\s+/g, ' ').trim();
  if (!text) return { error: 'A callback needs a few words.' };
  if (text.length > 200) return { error: 'Keep a callback to a few words (200 characters at most).' };
  return { text };
}

/** The mark sent with a kept callback, through the session's ordinary mark path, so the edit can find the moment. */
export const callbackMark = (text: string, atEpochMs: number): LiveCommand => ({ type: 'mark', kind: 'mark', atEpochMs, note: `callback: ${text}`.slice(0, 200) });

/** The forecast's lines, from GET /api/stream/forecast, or the sentence that says why there are none. */
export function forecastLines(answer: unknown): { lines: string[]; fits: boolean | null } {
  const forecast = answer && typeof answer === 'object' ? (answer as { forecast?: unknown }).forecast : null;
  if (!forecast || typeof forecast !== 'object') return { lines: [], fits: null };
  const { lines, fits } = forecast as { lines?: unknown; fits?: unknown };
  return { lines: Array.isArray(lines) ? lines.filter((line): line is string => typeof line === 'string') : [], fits: typeof fits === 'boolean' ? fits : null };
}
