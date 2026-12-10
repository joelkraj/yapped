import type { PreparedBatch, PreparedChallenge, PresetId, Segment, StreamItem } from '@yapped/shared';
import { recordLine, stakeLine, type PairFacts } from '../cohost/pair.js';
import { hasRuleBuiltShort } from '../render/whole-game.js';
import type { Candidate, Embeddable, Lane, SourceReport, TopicGroup, TopicsFile } from './candidates.js';
import { forecast, voiceLeftNow, voiceRate, showCeiling, type Forecast, type ForecastInput } from './forecast.js';
import { asCandidate, type Find } from './inbox.js';
import { DEFAULT_OFF_LIMITS, isMusic, leftOutReason, type LeftOutWhy, type OffLimits } from './offlimits.js';
import { scaleTo, minutesOf, type PartKey, type PartShape } from './template.js';

/**
 * Tonight's stream, planned by plain rules from the day's free material: which parts it has, what each
 * reacts to, why each thing is in, Joel's angle on it and Gremlin's own position, with backups, what was
 * left out and why, the reaction rules and what the live voice will cost. No model is asked and nothing
 * is spent: sharpening the words with a model is a separate, priced press (P16).
 *
 * The plan is a draft Joel adjusts (store.ts keeps it and his edits) and then turns into a show, one for
 * a run-through and one for tonight (routes.ts). Its segments are show segments as the show store reads
 * them (shows.ts readSegments); the planner keeps flags of its own on its copy of each item (touched,
 * pinned, fresh, stale, addedAt, embeddable, publishedAt, lane, note), which the show store leaves out.
 *
 * What Gremlin is told about a thing is only what the feed said: it has not seen or read it, and is told
 * so, and asked to take a side as a friend would, never to interview Joel about it.
 */

/** An item as the planner keeps it: a show item with the planner's own flags beside it. */
export interface PlanItem extends StreamItem {
  /** Joel moved, edited, pinned, restored or added it: a refresh keeps it and its place. */
  touched?: boolean;
  pinned?: boolean;
  /** Arrived with a refresh: "new since this morning". */
  fresh?: boolean;
  /** Why it has aged out, when it has. It is marked, never removed. */
  stale?: string;
  /** When it was added to the plan (ISO). */
  addedAt?: string;
  embeddable?: Embeddable;
  /** When its source published it (ISO). */
  publishedAt?: string;
  lane?: Lane;
  /** What Joel wrote beside his own find. Private. */
  note?: string;
}

/** A segment as the planner keeps it: a show segment, its part and length, and what is wrong with it. */
export interface PlanSegment extends Segment {
  part: PartKey;
  minutes: number;
  plan: { type: NonNullable<Segment['plan']>['type']; items: PlanItem[]; notes?: string };
  /** Said when the part could not be filled ("Top story: nothing found"): never filled with filler. */
  problem?: string;
  /** For the game: the production preset its challenge was prepared with. */
  preset?: PresetId;
  /** For the game: the prepared challenge it plays, as Today shows it. */
  game?: { challengeId: string; title: string; format: string; hooks: string[] };
  /** Joel wrote the notes himself: a refresh leaves them. */
  notesTouched?: boolean;
}

export interface LeftOut {
  candidate: Candidate;
  why: LeftOutWhy;
}

export type ShowPurpose = 'run-through' | 'tonight';

export interface StreamPlan {
  v: 1;
  day: string;
  /** Bumped by every change to what is planned. A show is remade when the plan changed before it began. */
  rev: number;
  minutes: number;
  madeAt: string;
  refreshedAt?: string;
  madeBy: 'rules' | 'rules+model';
  title: string;
  segments: PlanSegment[];
  leftOut: LeftOut[];
  /** Things Joel dropped: a refresh never brings them back. */
  dropped: string[];
  /** Every candidate the plan has looked at, used or not: a refresh offers only what is new since. */
  seen: string[];
  sources: Pick<SourceReport, 'name' | 'state' | 'detail'>[];
  problems: string[];
  rules: string[];
  /** The show made from this plan for each purpose, by id, and the plan's rev when it was made. */
  shows: Partial<Record<ShowPurpose, string>>;
  showRevs?: Partial<Record<ShowPurpose, number>>;
  forecast: Forecast;
}

export interface PlanInput {
  day: string;
  minutes?: number;
  topicsFile: TopicsFile | null;
  inbox: Find[];
  batch: PreparedBatch | null;
  pair: PairFacts | null;
  now: number;
  offLimits?: OffLimits;
  /** For the forecast. Left out, the measured rate, the budget as it stands and the voice Gemini Live. */
  voice?: Partial<Omit<ForecastInput, 'segments'>>;
  /** How long a clip may play before Joel pauses and talks (YAPPED_WATCH_NUDGE_SEC, 90). */
  nudgeSec?: number;
}

/** How many of each part are wanted. */
const WANT = { news: { least: 6, most: 8 }, posts: { least: 6, most: 8 }, story: 4, drama: 4, reactBackups: 2 } as const;
/** A show segment holds at most this many items (items.ts MAX_ITEMS_A_SEGMENT). */
export const ITEMS_A_PART = 12;
/** A show holds at most this many items (items.ts MAX_ITEMS_A_SHOW). */
const ITEMS_A_SHOW = 80;
/** A clip is talked over: its airtime is about this many times its length. */
export const AIRTIME_FACTOR = 2.5;
/** An untouched item whose source is older than this is marked stale by a refresh. */
export const STALE_AFTER_MS = 18 * 3_600_000;

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);
const ended = (text: string) => (/[.!?…"]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const nudgeSec = (): number => {
  const value = Number(process.env.YAPPED_WATCH_NUDGE_SEC);
  return Number.isFinite(value) && value >= 10 ? Math.round(value) : 90;
};

/** The reaction rules, in words, for the plan, the run sheet and the desk. */
export function reactionRules(nudge = nudgeSec()): string[] {
  return [
    'No music videos are planned, and none should be played.',
    `While a clip plays, pause and talk at least every ${nudge} seconds.`,
    'The camera and Gremlin stay on screen whenever anything is shown.',
    "Each clip's rights are your call: no platform exempts reaction content.",
    'Wear headphones for clips, so their sound does not reach your mic.',
  ];
}

// ---------- One thing, as an item ----------

/** Hours since a moment, rounded, or null when the moment is not one. */
function hoursSince(iso: string | undefined, now: number): number | null {
  const at = Date.parse(iso ?? '');
  return Number.isFinite(at) ? Math.max(0, Math.round((now - at) / 3_600_000)) : null;
}

const LANE_WORDS: Record<Lane, string> = { drama: 'creator drama', internet: 'the internet', news: 'the news' };
const FROM_WORDS: Record<Candidate['origin']['from'], string> = {
  inbox: 'your inbox',
  trends: 'trending searches',
  'youtube-rss': 'a channel you follow',
  'youtube-api': "YouTube's most watched",
  'news-rss': 'a feed you follow',
  hackernews: 'Hacker News',
  bluesky: 'Bluesky',
};

/** What a group of the day's file adds to an item: its topic and how many sources carry it. */
export interface GroupFacts {
  topic: string;
  what: string;
  sources: number;
}

/** Why a thing is in today's show, from its source's own facts. */
function whyOf(c: Candidate, now: number, group?: GroupFacts | null, kept?: LeftOutWhy | null): string {
  const ago = hoursSince(c.publishedAt, now);
  const when = ago === null ? '' : ago < 1 ? ', within the hour' : `, ${plural(ago, 'hour')} ago`;
  let said: string;
  if (c.origin.from === 'inbox') said = `Your own find, pasted${when}.`;
  else if (c.origin.from === 'trends' && c.kind === 'topic') said = `People are searching for it today${when}.`;
  else said = `From ${c.source || FROM_WORDS[c.origin.from]} (${c.lane ? LANE_WORDS[c.lane] : FROM_WORDS[c.origin.from]})${when}.`;
  if (group && group.sources >= 2) said += ` ${group.sources} sources carry "${group.topic}".`;
  if (kept && c.origin.from === 'inbox') said += ` It touches ${kept.label}: kept because you added it.`;
  return clip(said, 200);
}

/** Joel's angle, by rule: what happened, and what people are split on, honestly when nobody says. */
function angleOf(c: Candidate, group?: GroupFacts | null): string {
  if (c.kind === 'video') {
    const what = c.summary ? clip(ended(c.summary.split(/(?<=[.!?])\s/)[0] ?? c.summary), 160) : 'The feed does not say what is in it: watch it once before the show.';
    return clip(`What happens in it: ${what} Stop it where you disagree and say why.`, 300);
  }
  if (c.kind === 'post') return clip(`What it says: "${clip(c.text ?? c.title, 150)}" Read it out, then say whether you would have posted it.`, 300);
  const what = group?.what && group.what !== c.title ? `${ended(c.title)} ${ended(group.what)}` : ended(c.title);
  return clip(`What happened: ${what} What people are split on: the feeds do not say, so ask chat which side they are on, then give yours.`, 300);
}

/** Gremlin's own position: it has not seen the thing, takes a side with a hedge, doubts one thing, and calls what Joel will get wrong. */
function cohostOf(c: Candidate, creator: string): string {
  const what = c.kind === 'post' ? `a post by ${c.author ?? 'someone'}${c.via ? ` on ${c.via}` : ''}${c.text ? ` that says "${clip(c.text, 220)}"` : ''}` : c.title;
  const head = `You have not seen or read this yourself; you know only this: ${ended(`${what}, from ${c.source || 'the web'}`)}`;
  const tail = ` Take a side on it in your own words and say you could be wrong. Name one thing in it you doubt. Call what ${creator} is about to get wrong about it. Never ask him to describe it and never say you watched or read it.`;
  const room = 700 - head.length - tail.length - 1;
  const summary = c.summary && room > 40 ? ` ${ended(clip(c.summary, room))}` : '';
  return clip(`${head}${summary}${tail}`, 700);
}

/** A candidate as an item of the plan. */
export function candidateItem(c: Candidate, opts: { now: number; group?: GroupFacts | null; backup?: boolean; creator?: string; kept?: LeftOutWhy | null; touched?: boolean; fresh?: boolean }): PlanItem {
  const playable = c.kind === 'video' && c.embed && c.embeddable !== 'no';
  const item: PlanItem = {
    id: c.id,
    kind: c.kind,
    title: clip(c.title || 'Untitled', 120),
    source: clip(c.source || FROM_WORDS[c.origin.from], 60),
    why: whyOf(c, opts.now, opts.group, opts.kept),
    angle: angleOf(c, opts.group),
    cohost: cohostOf(c, opts.creator || 'Joel'),
    rights: c.kind === 'video' && c.embeddable === 'no' ? 'link-only' : c.rights,
    origin: { from: c.origin.from, at: c.origin.at, ...(c.origin.id ? { id: c.origin.id } : {}) },
    embeddable: c.embeddable,
    publishedAt: c.publishedAt,
    addedAt: new Date(opts.now).toISOString(),
  };
  if (c.url) item.url = c.url;
  if (playable) item.embed = { provider: 'youtube', videoId: c.embed!.videoId };
  if (c.text) item.text = c.text;
  if (c.author) item.author = c.author;
  if (c.via) item.via = c.via;
  if (c.pictureId) item.picture = { id: c.pictureId };
  if (c.summary) item.summary = c.summary;
  if (c.durationSec) item.durationSec = c.durationSec;
  if (c.lane) item.lane = c.lane;
  if (c.note) item.note = c.note;
  // Beats are untimed: only a real read of the video (P16) may give them a second.
  if (c.kind === 'video') item.beats = [{ note: 'Pause at the first claim worth arguing about and both take a side.' }, { note: 'Before the end, each guess how it finishes.' }];
  if (opts.backup) item.backup = true;
  if (opts.touched) item.touched = true;
  if (opts.fresh) item.fresh = true;
  return item;
}

// ---------- What belongs where ----------

/** Whether a candidate can be the react clip: a YouTube video that may be played here, and not music. */
const playable = (c: Candidate, list: OffLimits) => c.kind === 'video' && !!c.embed && c.embeddable !== 'no' && !isMusic(c, list);
/** Whether a post can be read on stream: its own words or a screenshot, and an author Joel listed. */
const readable = (c: Candidate) => c.kind === 'post' && c.vetted && (!!c.text || !!c.pictureId);

/** The seconds of airtime a clip takes, or null when its length is not known. */
const airtime = (c: Pick<Candidate, 'durationSec'>) => (c.durationSec ? c.durationSec * AIRTIME_FACTOR : null);

/** Videos for a slot: those whose airtime is closest to it first, then those of unknown length by heat. */
export function byFit<T extends Pick<Candidate, 'durationSec' | 'heat'>>(videos: T[], slotSec: number): T[] {
  return [...videos].sort((a, b) => {
    const x = airtime(a);
    const y = airtime(b);
    if (x !== null && y !== null) return Math.abs(x - slotSec) - Math.abs(y - slotSec) || b.heat - a.heat;
    if (x !== null) return -1;
    if (y !== null) return 1;
    return b.heat - a.heat;
  });
}

interface Day {
  groups: (TopicGroup & GroupFacts)[];
  groupOf: Map<string, number>;
  pool: Candidate[];
  leftOut: LeftOut[];
  inbox: { c: Candidate; kept: LeftOutWhy | null }[];
}

/** A group with the number of different sources among its members that may be planned. */
function groupsOf(file: TopicsFile | null, byId: Map<string, Candidate>): (TopicGroup & GroupFacts)[] {
  return (file?.groups ?? []).map((g) => {
    const members = (g.ids ?? []).map((id) => byId.get(id)).filter((c): c is Candidate => !!c && c.kind !== 'topic');
    return { ...g, sources: new Set(members.map((c) => c.source)).size };
  });
}

/** Whether a thing read back from the day's file is a candidate the planner can use. */
function usable(raw: unknown): raw is Candidate {
  const c = raw as Candidate | null;
  return !!c && typeof c === 'object' && typeof c.id === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(c.id) && ['video', 'post', 'headline', 'topic'].includes(c.kind) && typeof c.title === 'string' && !!c.origin && typeof c.origin.from === 'string' && typeof c.heat === 'number';
}

/** The day's material sorted out: what may be planned, what is left out and why, and Joel's own finds. */
function sortOut(file: TopicsFile | null, finds: Find[], day: string, now: number, list: OffLimits): Day {
  const inbox = finds
    .filter((find) => !find.used || find.used === day)
    .map((find) => {
      // (Named by the find's own id, which is what the inbox marks as used.)
      const c = { ...asCandidate(find, now), id: find.id };
      return { c, kept: leftOutReason(c, list) };
    });
  const mine = new Set(inbox.map((one) => one.c.id));
  const pool: Candidate[] = [];
  const leftOut: LeftOut[] = [];
  for (const c of (file?.candidates ?? []).filter(usable)) {
    if (mine.has(c.id) || c.origin.from === ('inbox' as string)) continue;
    const why = leftOutReason(c, list);
    if (why) leftOut.push({ candidate: c, why });
    else pool.push(c);
  }
  const byId = new Map(pool.map((c) => [c.id, c]));
  const groups = groupsOf(file, byId);
  const groupOf = new Map<string, number>();
  groups.forEach((g, i) => {
    for (const id of g.ids) if (!groupOf.has(id)) groupOf.set(id, i);
  });
  pool.sort((a, b) => b.heat - a.heat || a.id.localeCompare(b.id));
  return { groups, groupOf, pool, leftOut, inbox };
}

/** The part a thing would go in by itself, when it is not the top story. */
export function partFor(c: Candidate, list: OffLimits = DEFAULT_OFF_LIMITS): PartKey | null {
  if (c.kind === 'video') return playable(c, list) ? 'react' : 'news';
  if (c.kind === 'post') return readable(c) || c.origin.from === 'inbox' ? 'posts' : null;
  if (c.lane === 'drama') return 'drama';
  return 'news';
}

/** A drama group: more of what may be planned in it comes from Joel's drama feeds than from anywhere else. */
function dramaGroup(g: TopicGroup, byId: Map<string, Candidate>): boolean {
  const members = g.ids.map((id) => byId.get(id)).filter((c): c is Candidate => !!c && c.kind !== 'topic');
  const drama = members.filter((c) => c.lane === 'drama').length;
  return drama > 0 && drama >= members.length - drama;
}

// ---------- The plan ----------

/** The challenge the game part plays: the first one of the day's batch that is ready and gives a Short by rule. */
export function gameFor(batch: PreparedBatch | null): PreparedChallenge | null {
  return batch?.challenges.find((c) => !c.blocked.length && hasRuleBuiltShort(c.format)) ?? null;
}

/** The producer's hints for the game, as the part's notes: the hook, the heat, the needle, a callback and the clip bets. */
function gameNotes(c: PreparedChallenge, pair: PairFacts | null): string {
  const lines = [
    `${c.title} (about ${c.minutes} minutes).`,
    c.hooks[0] ? `Hook for the first two seconds: ${ended(c.hooks[0])}` : '',
    c.plan.conflicts[0] ? `Bring the heat on: ${ended(c.plan.conflicts[0])}` : '',
    c.plan.talkingPoints[0] ? `Gremlin will needle you about: ${ended(c.plan.talkingPoints[0])}` : '',
    c.plan.callbacks[0] ? `Callback: ${ended(c.plan.callbacks[0])}` : '',
    c.plan.clipBets.length ? `Likely clips: ${ended(c.plan.clipBets.slice(0, 2).join('; '))}` : '',
    pair ? pairNow(pair) : '',
  ];
  return clip(lines.filter(Boolean).join(' '), 600);
}

/** The record going into today, in one line, with the stake when there is one. '' with nothing recorded. */
function pairNow(pair: PairFacts): string {
  if (!pair.rows.length) return '';
  const line = stakeLine(pair) || recordLine(pair);
  return [`The record: ${ended(line)}`, pair.stake ? `On the line: ${ended(pair.stake.text)}` : ''].filter(Boolean).join(' ');
}

function openNotes(pair: PairFacts | null, tease: string[]): string {
  const lines = [
    'Say hello, catch chat up on your day and on what is coming.',
    pair && pair.rows.length ? `Catch-up: ${ended(recordLine(pair))}` : '',
    pair?.stake ? `On the line: ${ended(pair.stake.text)}` : '',
    pair?.receipts[0] ? `Last game: ${ended(pair.receipts[0].text)}` : '',
    tease.length ? `Tease: ${ended(tease.join('; '))}` : '',
  ];
  return clip(lines.filter(Boolean).join(' '), 600);
}

function closeNotes(pair: PairFacts | null): string {
  const callback = pair?.canon[0] ? `Close on the callback you kept: "${pair.canon[0].text}"` : pair?.receipts[0] ? `Close on the last game: ${ended(pair.receipts[0].text)}` : 'No callback is kept yet: keep one on Today and the close uses it.';
  return clip(`${ended(callback)} Then thank chat and sign off.`, 600);
}

const CHAT_NOTES = 'Read chat and answer it. Pick the lines worth putting up on the desk: nothing goes on screen unless you pick it.';

/** Whatever was left out, as the problem lines say it. */
const nothingFound: Record<string, string> = {
  news: 'News and trends: nothing found. Refresh the topics, or paste links into the inbox.',
  story: 'Top story: nothing found (no story is carried by two sources today).',
  drama: 'Creator and internet drama: nothing found. Add the creators you follow to config/stream-sources.json, or paste finds into the inbox.',
  react: 'React, clips: nothing found that can be played here. Paste YouTube links into the inbox, or add channels to config/stream-sources.json.',
  posts: 'React, posts: nothing found. Paste posts (their words and who wrote them, or a screenshot) into the inbox.',
};

/** A plan of the template with nothing in it yet: every part at its length. */
function emptySegments(minutes: number): PlanSegment[] {
  return scaleTo(minutes).map((shape: PartShape & { minutes: number }) => ({
    id: shape.key,
    part: shape.key,
    kind: shape.kind,
    title: shape.title,
    scene: shape.scene,
    participation: shape.participation,
    budgetSec: shape.minutes * 60,
    minutes: shape.minutes,
    plan: { type: shape.type, items: [] },
  }));
}

export const segmentOf = (plan: Pick<StreamPlan, 'segments'>, part: PartKey) => plan.segments.find((s) => s.part === part);
export const itemsOf = (plan: Pick<StreamPlan, 'segments'>) => plan.segments.flatMap((s) => s.plan.items);

/** The forecast for a plan's segments. */
export function forecastOf(plan: Pick<StreamPlan, 'segments'>, voice: Partial<Omit<ForecastInput, 'segments'>> = {}, now = Date.now()): Forecast {
  return forecast({
    segments: plan.segments.map((s) => ({ kind: s.kind, minutes: s.minutes })),
    ratePerHour: voice.ratePerHour ?? voiceRate(),
    voiceLeft: voice.voiceLeft ?? voiceLeftNow(now),
    showCeilingUsd: voice.showCeilingUsd ?? showCeiling(),
    ...(voice.voiceModel ? { voiceModel: voice.voiceModel } : {}),
  });
}

/** The problem lines of a plan, from its parts and its sources. */
function problemsOf(plan: Pick<StreamPlan, 'segments'>, file: TopicsFile | null, day: string, extra: string[] = []): string[] {
  const out: string[] = [];
  if (!file) out.push(`No topics were gathered for ${day}: refresh the topics (free) and then the plan.`);
  for (const s of plan.segments) if (s.problem) out.push(s.problem);
  return [...out, ...extra];
}

/**
 * Plan a day's stream. Pure: everything is handed to it (store.ts reads the files). The steps, in order:
 * off-limits and never-lists first (each thing left out is listed with why); Joel's own finds first in
 * their parts; the top story is the hottest topic two sources carry; the drama part the hottest topic
 * Joel's drama feeds carry; the react clip the playable video whose airtime best fits the slot, with two
 * backups; the posts six to eight readable posts by authors Joel listed; the news six to eight more, one
 * per topic; the game the day's first ready challenge that gives a Short by rule. A part with nothing
 * says so in a problem line and is left empty.
 */
export function planStream(input: PlanInput): StreamPlan {
  const { day, now } = input;
  const minutes = minutesOf(input.minutes);
  const list = input.offLimits ?? DEFAULT_OFF_LIMITS;
  const creator = input.pair?.names?.creator || 'Joel';
  const sorted = sortOut(input.topicsFile, input.inbox, day, now, list);
  const { groups, groupOf, pool, leftOut } = sorted;
  const byId = new Map(pool.map((c) => [c.id, c]));
  const segments = emptySegments(minutes);
  const part = (key: PartKey) => segments.find((s) => s.part === key)!;
  const used = new Set<string>();
  const groupFacts = (c: Candidate): GroupFacts | null => {
    const at = groupOf.get(c.id);
    return at === undefined ? null : groups[at]!;
  };
  const put = (key: PartKey, c: Candidate, extra: { backup?: boolean; kept?: LeftOutWhy | null } = {}) => {
    part(key).plan.items.push(candidateItem(c, { now, group: groupFacts(c), creator, ...extra }));
    used.add(c.id);
  };
  const free = (c: Candidate) => !used.has(c.id);

  // Joel's own finds first, in the part each belongs in.
  for (const { c, kept } of sorted.inbox) {
    const key = partFor(c, list) ?? 'posts';
    // (His own music video is his call: it goes in, as an item to play, with why it would not have been planned.)
    put(key === 'news' && c.kind === 'video' ? 'react' : key, c, { kept });
  }

  // The top story: the hottest topic two different sources carry that is not creator drama.
  const story = part('story');
  const storyGroup = groups.findIndex((g) => g.sources >= 2 && !dramaGroup(g, byId) && g.ids.some((id) => byId.has(id) && free(byId.get(id)!)));
  if (storyGroup >= 0) {
    const members = groups[storyGroup]!.ids.map((id) => byId.get(id)).filter((c): c is Candidate => !!c && free(c) && c.kind !== 'topic' && c.kind !== 'post');
    members.sort((a, b) => Number(b.kind === 'headline') - Number(a.kind === 'headline') || b.heat - a.heat);
    for (const c of members.slice(0, WANT.story)) put('story', c);
  }
  if (!story.plan.items.length) story.problem = nothingFound.story!;

  // Creator and internet drama: the hottest topic the drama feeds carry, else their hottest headlines, one a topic.
  const drama = part('drama');
  const dramaAt = groups.findIndex((g, i) => i !== storyGroup && dramaGroup(g, byId) && g.ids.some((id) => byId.has(id) && free(byId.get(id)!)));
  const takenGroups = new Set<number>([storyGroup, dramaAt].filter((i) => i >= 0));
  if (dramaAt >= 0) {
    const members = groups[dramaAt]!.ids.map((id) => byId.get(id)).filter((c): c is Candidate => !!c && free(c) && (c.kind === 'headline' || c.kind === 'video') && !playable(c, list));
    for (const c of members.slice(0, WANT.drama)) put('drama', c);
  }
  const groupsInDrama = new Set<number>(drama.plan.items.map((i) => groupOf.get(i.id)).filter((g): g is number => g !== undefined));
  for (const c of pool) {
    if (drama.plan.items.length >= WANT.drama) break;
    if (!free(c) || c.lane !== 'drama' || c.kind !== 'headline') continue;
    const g = groupOf.get(c.id);
    if (g !== undefined && (groupsInDrama.has(g) || takenGroups.has(g))) continue;
    if (g !== undefined) groupsInDrama.add(g);
    put('drama', c);
  }
  for (const g of groupsInDrama) takenGroups.add(g);
  if (!drama.plan.items.length) drama.problem = nothingFound.drama!;

  // The react clip: the playable video whose airtime fits the slot, with two backups.
  const react = part('react');
  const videos = byFit(pool.filter((c) => free(c) && playable(c, list)), react.minutes * 60);
  const mine = react.plan.items.length;
  const wanted = mine ? WANT.reactBackups : 1 + WANT.reactBackups;
  videos.slice(0, wanted).forEach((c, i) => put('react', c, { backup: mine > 0 || i > 0 }));
  if (!react.plan.items.length) react.problem = nothingFound.react!;
  else {
    const lead = react.plan.items.find((item) => !item.backup);
    if (lead && !lead.durationSec) lead.why = clip(`${lead.why} Its length is not known.`, 200);
    if (lead && lead.embeddable === 'unknown') lead.why = clip(`${lead.why} Whether it plays outside YouTube is not known: try it before the show.`, 200);
  }

  // Posts: readable posts by authors Joel listed, the hottest first.
  const posts = part('posts');
  for (const c of pool) {
    if (posts.plan.items.length >= WANT.posts.most) break;
    if (free(c) && readable(c)) put('posts', c);
  }
  const postCount = posts.plan.items.length;
  if (!postCount) posts.problem = nothingFound.posts!;
  else if (postCount < WANT.posts.least) posts.problem = `React, posts: only ${plural(postCount, 'post')} found (six to eight are planned). Paste more into the inbox.`;

  // News and trends: the next by heat, one a topic, headlines before bare searches.
  const news = part('news');
  const seenGroups = new Set<number>(takenGroups);
  const order = [...pool].sort((a, b) => Number(b.kind === 'headline') - Number(a.kind === 'headline') || b.heat - a.heat);
  for (const c of order) {
    if (news.plan.items.length >= WANT.news.most) break;
    if (!free(c) || (c.kind !== 'headline' && c.kind !== 'topic')) continue;
    const g = groupOf.get(c.id);
    if (g !== undefined && seenGroups.has(g)) continue;
    if (g !== undefined) seenGroups.add(g);
    put('news', c);
  }
  const newsCount = news.plan.items.length;
  if (!newsCount) news.problem = nothingFound.news!;
  else if (newsCount < WANT.news.least) news.problem = `News and trends: only ${plural(newsCount, 'story', 'stories')} found (six to eight are planned).`;

  // The game.
  const bit = part('bit');
  const game = gameFor(input.batch);
  if (game) {
    bit.deckId = game.deckId;
    bit.briefId = game.briefId;
    bit.preset = game.preset;
    bit.game = { challengeId: game.id, title: game.title, format: game.format, hooks: game.hooks.slice(0, 3) };
    bit.title = clip(`Challenge game with Gremlin: ${game.title}`, 120);
    bit.plan.notes = gameNotes(game, input.pair);
  } else {
    bit.problem = input.batch ? "Challenge game: none of today's prepared challenges is ready and gives a Short by rule. Prepare today again, or pick one on Today." : 'Challenge game: no games are prepared for today yet. Prepare today first.';
    const record = input.pair ? clip(pairNow(input.pair), 600) : '';
    if (record) bit.plan.notes = record;
  }

  // The talking parts' notes.
  const tease = [story.plan.items[0]?.title, react.plan.items.find((i) => !i.backup)?.title, game ? `the game, ${game.title}` : undefined].filter((t): t is string => !!t);
  part('open').plan.notes = openNotes(input.pair, tease);
  part('chat').plan.notes = CHAT_NOTES;
  part('close').plan.notes = closeNotes(input.pair);
  part('reset').plan.notes = 'A short break. Nothing is streamed from Gremlin and no voice is paid for.';

  const sources = (input.topicsFile?.sources ?? []).map((s) => ({ name: s.name, state: s.state, detail: s.detail }));
  const extra = [...(list.problem ? [list.problem] : [])];
  const plan: StreamPlan = {
    v: 1,
    day,
    rev: 1,
    minutes,
    madeAt: new Date(now).toISOString(),
    madeBy: 'rules',
    title: `Stream ${day}`,
    segments,
    leftOut,
    dropped: [],
    seen: [...sorted.inbox.map((one) => one.c.id), ...pool.map((c) => c.id), ...leftOut.map((one) => one.candidate.id)],
    sources,
    problems: [],
    rules: reactionRules(input.nudgeSec ?? nudgeSec()),
    shows: {},
    forecast: forecastOf({ segments }, input.voice, now),
  };
  plan.problems = problemsOf(plan, input.topicsFile, day, extra);
  return plan;
}

// ---------- A refresh that keeps Joel's edits ----------

export interface RefreshOptions {
  offLimits?: OffLimits;
  batch?: PreparedBatch | null;
  pair?: PairFacts | null;
  voice?: Partial<Omit<ForecastInput, 'segments'>>;
}

const contentOf = (plan: StreamPlan) => JSON.stringify([plan.segments, plan.leftOut.map((one) => one.candidate.id)]);


/**
 * The plan brought up to date with the day's material now, keeping everything Joel did. Every item he
 * touched stays where he put it, and so does the order of the rest. New things are added to their part
 * as backups, marked fresh ("new since this morning"); new finds of his own go in as items. An untouched
 * item whose source is older than 18 hours, or that YouTube now says cannot be played here, is marked
 * stale with the reason, never removed. Nothing he dropped comes back. The rev goes up only when
 * something changed.
 */
export function refreshPlan(plan: StreamPlan, topicsFile: TopicsFile | null, inbox: Find[], now: number, opts: RefreshOptions = {}): StreamPlan {
  const next: StreamPlan = JSON.parse(JSON.stringify(plan)) as StreamPlan;
  const before = contentOf(next);
  const list = opts.offLimits ?? DEFAULT_OFF_LIMITS;
  const creator = opts.pair?.names?.creator || 'Joel';
  const sorted = sortOut(topicsFile, inbox, plan.day, now, list);
  const byId = new Map(sorted.pool.map((c) => [c.id, c]));
  const inPlan = new Set(itemsOf(next).map((item) => item.id));
  const known = new Set([...inPlan, ...next.dropped, ...next.leftOut.map((one) => one.candidate.id), ...(next.seen ?? [])]);
  let count = inPlan.size;
  const room = (s: PlanSegment) => s.plan.items.length < ITEMS_A_PART && count < ITEMS_A_SHOW;

  // What has aged out, marked and kept.
  for (const s of next.segments) {
    for (const item of s.plan.items) {
      if (item.touched || item.stale || item.origin.from === 'inbox') continue;
      const age = Date.parse(item.publishedAt ?? '');
      const today = byId.get(item.id);
      if (item.kind === 'video' && today && today.embeddable === 'no') item.stale = 'YouTube now says it cannot be played outside YouTube.';
      else if (Number.isFinite(age) && now - age > STALE_AFTER_MS) item.stale = `Its source is ${plural(Math.round((now - age) / 3_600_000), 'hour')} old.`;
    }
  }

  // Joel's new finds, as items (his), after anything he has placed and before the backups.
  for (const { c, kept } of sorted.inbox) {
    if (known.has(c.id)) continue;
    const key = partFor(c, list) ?? 'posts';
    const s = segmentOf(next, key === 'news' && c.kind === 'video' ? 'react' : key);
    if (!s || !room(s)) continue;
    const item = candidateItem(c, { now, creator, kept, fresh: true });
    const firstBackup = s.plan.items.findIndex((one) => one.backup);
    s.plan.items.splice(firstBackup >= 0 ? firstBackup : s.plan.items.length, 0, item);
    known.add(c.id);
    count++;
    delete s.problem;
  }

  // New things from the feeds, as fresh backups in their parts.
  const groupFacts = (c: Candidate): GroupFacts | null => {
    const at = sorted.groupOf.get(c.id);
    return at === undefined ? null : sorted.groups[at]!;
  };
  const storyIds = new Set(segmentOf(next, 'story')?.plan.items.map((i) => i.id) ?? []);
  const storyGroups = new Set([...storyIds].map((id) => sorted.groupOf.get(id)).filter((g): g is number => g !== undefined));
  for (const c of sorted.pool) {
    if (known.has(c.id)) continue;
    const g = sorted.groupOf.get(c.id);
    const key = g !== undefined && storyGroups.has(g) && c.kind === 'headline' ? 'story' : partFor(c, list);
    if (!key) continue;
    const s = segmentOf(next, key);
    if (!s || !room(s)) continue;
    s.plan.items.push(candidateItem(c, { now, group: groupFacts(c), creator, backup: true, fresh: true }));
    known.add(c.id);
    count++;
  }
  // What is left out today that was not before.
  for (const one of sorted.leftOut) if (!known.has(one.candidate.id)) next.leftOut.push(one);
  next.seen = [...new Set([...(next.seen ?? []), ...sorted.inbox.map((one) => one.c.id), ...sorted.pool.map((c) => c.id), ...sorted.leftOut.map((one) => one.candidate.id)])];

  // A game that was not ready this morning, and the pair's lines where Joel did not write the notes.
  const bit = segmentOf(next, 'bit');
  if (bit && !bit.deckId && opts.batch !== undefined) {
    const game = gameFor(opts.batch);
    if (game) {
      Object.assign(bit, { deckId: game.deckId, briefId: game.briefId, preset: game.preset, game: { challengeId: game.id, title: game.title, format: game.format, hooks: game.hooks.slice(0, 3) }, title: clip(`Challenge game with Gremlin: ${game.title}`, 120) });
      if (!bit.notesTouched) bit.plan.notes = gameNotes(game, opts.pair ?? null);
      delete bit.problem;
    }
  }
  if (opts.pair !== undefined) {
    const close = segmentOf(next, 'close');
    if (close && !close.notesTouched) close.plan.notes = closeNotes(opts.pair);
  }

  if (contentOf(next) !== before) {
    next.rev += 1;
    for (const s of next.segments) if (s.plan.items.length && s.problem && /nothing found/.test(s.problem)) delete s.problem;
  }
  next.refreshedAt = new Date(now).toISOString();
  if (topicsFile) next.sources = topicsFile.sources.map((s) => ({ name: s.name, state: s.state, detail: s.detail }));
  next.problems = problemsOf(next, topicsFile, next.day, list.problem ? [list.problem] : []);
  next.forecast = forecastOf(next, opts.voice, now);
  return next;
}
