import type { ContentKind, MediaAsset, MetricSnapshot, MetricState, OutboxItem, OutboxState, PublishPlatform, Visibility } from '@yapped/shared';
import { latestMetrics, MEANINGS, windowOf, windowReadings, WINDOWS, type LatestMetric, type WindowName } from '../publish/metrics.js';

/**
 * Learning: what the published work did, joined to how it was made, and what Joel thought of it.
 *
 * Two kinds of evidence are kept apart on purpose. Platform outcomes are the numbers the platforms
 * report about a post. Joel's review is what he decided and said about a cut (posted, skipped, and the
 * reason he gave). Neither is allowed to stand in for the other: a cut Joel rejected for its ending is
 * not "bad" because it had few views, and a post with many views is not "good" taste.
 *
 * A number is only ever a number when it was measured. Every other reading keeps its reason (not yet
 * reported, unsupported, stale, a failed read, a window not reached yet, a window missed), all the way
 * to the answers: nothing here fills a gap with a zero, and numbers from different platforms are never
 * added up, because each platform counts a view by its own rule.
 *
 * Everything in this file is pure: it takes what was read from disk and returns the snapshot. Reading
 * is in sources.ts, the routes in routes.ts.
 */

// ---------- What one session was ----------

/** What the learning view knows about one recorded session, read from its project folder. */
export interface SessionFacts {
  sessionId: string;
  channel?: string;
  /** The cohost's persona id. */
  cohost?: string;
  /** The deck (premise) it played. When a folder holds several decks and nothing says which, `deckIds` lists them all. */
  deck?: { id: string; title?: string; format?: string; goal?: string };
  deckIds: string[];
  /** From production.json, when the session was made under a production. */
  production?: {
    preset?: string;
    performance?: string;
    participation?: string;
    knowledge?: { creator?: string; cohost?: string };
    briefId?: string;
    promise?: string;
    opening?: string;
  };
  /** How long the camera recorded, and where that was read. */
  recordedSec?: number;
  recordedFrom?: 'capture-report' | 'timeline';
  /** The Shorts the editor made from it (produce.json). */
  shorts: { id: string; title?: string; rendered: boolean; belowBar: boolean; whole: boolean; layout?: string }[];
  /** Each edit's own record: its cuts (source span) and hook. */
  edits: Record<string, { title?: string; layout?: string; cuts: { startSec: number; endSec: number }[]; hook?: string }>;
}

/** One of Joel's verdicts from a taste file. The file keeps the title, not the Short's key. */
export interface TasteVerdict {
  channel: string;
  good: boolean;
  why: string;
  title: string;
  /** Where it sits in its file, for finding it again. */
  line: number;
}

/** One Skip from the old posts file, which still keeps them. */
export interface SkipDecision {
  key: string;
  channel?: string;
  title: string;
  duplicate: boolean;
  at: string;
}

export interface BriefFact {
  id: string;
  createdAt: string;
  profileId?: string;
}

export interface LearningInputs {
  now: number;
  profiles: { id: string; name: string; channels: string[] }[];
  items: OutboxItem[];
  /** Snapshots by intent id. */
  snapshots: Record<string, MetricSnapshot[]>;
  /** Media assets by asset id. */
  assets: Record<string, MediaAsset>;
  sessions: Record<string, SessionFacts>;
  verdicts: TasteVerdict[];
  skips: SkipDecision[];
  briefs: BriefFact[];
  /** Records that could not be read, by path: named, never dropped silently. */
  unreadable: string[];
}

// ---------- One publication, joined ----------

/** A reading in one comparison window, with what it counts. */
export interface WindowCell {
  window: WindowName;
  metric: string;
  meaning: string;
  /** A number only when it was measured. */
  value: number | null;
  state: MetricState | 'not-yet' | 'missed';
  /** When it was really read, and how old the post was then: a reading taken late says so. */
  observedAt?: string;
  ageHours?: number;
}

/** A fact and where it came from, or that nobody knows. */
export interface Sourced<T> {
  value: T | null;
  source: string;
}

/** What was checked before letting a post count, for the ones that do not. */
export interface Inspection {
  receipt: { jobId?: string; requestId?: string; evidence?: string; carriedOver: boolean };
  visibility: Visibility;
  test: boolean;
  account: { binding: 'request' | 'legacy-unknown' | 'none'; accountId?: string; handle?: string };
  platformPostId?: string;
  url?: string;
  /** Each metric's latest state: a carried-over number is stale, never a verified measurement. */
  analytics: Record<string, { value: number | null; state: MetricState; source: string; observedAt: string }>;
}

export interface PublicationRow {
  intentId: string;
  key: string;
  sessionId: string;
  editId: string;
  profileId: string;
  profileName?: string;
  destinationId?: string;
  platform: PublishPlatform;
  account: { accountId?: string; handle?: string; binding: 'request' | 'legacy-unknown' | 'none' };
  state: OutboxState;
  kind: ContentKind;
  channel?: string;
  format: Sourced<string>;
  premise: { deckId?: string; title?: string; goal?: string; promise?: string; source: string };
  cohost: Sourced<string>;
  production: { preset: string | null; performance?: string; participation?: string; knowledge?: { creator?: string; cohost?: string }; source: 'production.json' | 'none' };
  show?: { showId?: string; segmentId?: string };
  durationSec: Sourced<number>;
  /** Where in the recording the cut came from: its first and last second, and how many pieces. */
  sourceSpan: { startSec: number; endSec: number; pieces: number; source: string } | null;
  media: { assetId: string; sha256: string | null; layout?: string; renderedAt?: string; bytes?: number };
  packaging: { title: string; caption: string; metadataRevision: string; thumbnail: string | null; hook?: string };
  visibility: Visibility;
  test: boolean;
  auto: boolean;
  publishedAt: string | null;
  /** Whether that time is the platform's own, or only when this computer saw it was out. */
  publishedAtSource: 'platform' | 'observed' | 'none';
  ageHours: number | null;
  /** Whether its numbers may be learned from, and if not, every reason. */
  trains: boolean;
  excluded: string[];
  inspection?: Inspection;
  windows: WindowCell[];
  latest: Record<string, LatestMetric>;
}

const HOUR = 3_600_000;
const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** `<session>/<edit>`, or `<session>/episode`. */
export function splitKey(key: string): { sessionId: string; editId: string } {
  const at = key.indexOf('/');
  return at < 0 ? { sessionId: key, editId: '' } : { sessionId: key.slice(0, at), editId: key.slice(at + 1) };
}

/** Why a post's numbers must not teach anything, or an empty list when they may. */
export function trainingExclusions(item: OutboxItem, snapshots: MetricSnapshot[]): string[] {
  const out: string[] = [];
  if (item.state !== 'published' || !item.published) out.push(`It is not published (${item.state}), so it has no audience to learn from.`);
  if (item.plan.test) out.push('A private test post: it was made to check that posting works, and says nothing about an audience.');
  if (item.plan.visibility !== 'public') out.push(`Its visibility is ${item.plan.visibility}: only its owner could see it, so its numbers are not an audience's.`);
  if (snapshots.length && snapshots.every((s) => s.source === 'legacy:posts.json'))
    out.push('Its only numbers were carried over from the old posts file: stale, read at an unknown time, never a verified measurement.');
  if (item.binding?.origin === 'legacy-unknown' && !item.binding.accountId) out.push('Which account it went to was never recorded, and stays unknown until it is reconciled.');
  return out;
}

function inspect(item: OutboxItem, snapshots: MetricSnapshot[]): Inspection {
  const legacyAttempt = item.attempts.find((a) => (a.receipt as { source?: unknown } | undefined)?.source === 'legacy:posts.json');
  const analytics: Inspection['analytics'] = {};
  const byMetric = new Map<string, MetricSnapshot>();
  for (const s of [...snapshots].sort((a, b) => a.observedAt.localeCompare(b.observedAt))) byMetric.set(s.metric, s);
  for (const [metric, s] of byMetric) analytics[metric] = { value: s.value, state: s.state, source: s.source, observedAt: s.observedAt };
  return {
    receipt: {
      ...(item.provider?.jobId ? { jobId: item.provider.jobId } : {}),
      ...(item.provider?.requestId ? { requestId: item.provider.requestId } : {}),
      ...(item.published?.evidence ? { evidence: item.published.evidence } : {}),
      carriedOver: item.plan.origin === 'legacy' || !!legacyAttempt,
    },
    visibility: item.plan.visibility,
    test: !!item.plan.test,
    account: { binding: item.binding?.origin ?? 'none', ...(item.binding?.accountId ? { accountId: item.binding.accountId } : {}), ...(item.binding?.handle ? { handle: item.binding.handle } : {}) },
    ...(item.published?.platformPostId ? { platformPostId: item.published.platformPostId } : {}),
    ...(item.published?.url ? { url: item.published.url } : {}),
    analytics,
  };
}

function deckFor(facts: SessionFacts | undefined): PublicationRow['premise'] {
  if (!facts) return { source: 'unknown: the session folder was not found' };
  const p = facts.production;
  if (facts.deck) return { deckId: facts.deck.id, ...(facts.deck.title ? { title: facts.deck.title } : {}), ...(facts.deck.goal ? { goal: facts.deck.goal } : {}), ...(p?.promise ? { promise: p.promise } : {}), source: p?.briefId ? 'production.json' : 'deck' };
  if (facts.deckIds.length > 1) return { source: `unknown: the session holds ${facts.deckIds.length} decks and nothing says which one this cut is from` };
  return { source: 'unknown: the session kept no deck' };
}

function spanOf(edit: SessionFacts['edits'][string] | undefined, asset: MediaAsset | undefined): PublicationRow['sourceSpan'] {
  const spans = asset?.lineage.spans?.length ? asset.lineage.spans : edit?.cuts;
  if (!spans?.length) return null;
  return {
    startSec: round2(Math.min(...spans.map((s) => s.startSec))),
    endSec: round2(Math.max(...spans.map((s) => s.endSec))),
    pieces: spans.length,
    source: asset?.lineage.spans?.length ? 'asset lineage' : 'edit cuts',
  };
}

/** Join one outbox item to everything known about how it was made. */
export function joinPublication(item: OutboxItem, inputs: Pick<LearningInputs, 'now' | 'snapshots' | 'assets' | 'sessions' | 'profiles'>): PublicationRow {
  const snapshots = inputs.snapshots[item.plan.id] ?? [];
  const { sessionId, editId } = splitKey(item.plan.key);
  const facts = inputs.sessions[sessionId];
  const asset = inputs.assets[item.plan.asset.id];
  const edit = facts?.edits[editId];
  const shortFacts = facts?.shorts.find((s) => s.id === editId);
  const cutSec = edit?.cuts.length ? edit.cuts.reduce((sum, c) => sum + Math.max(0, c.endSec - c.startSec), 0) : null;
  const publishedAt = item.published?.publishedAt ?? item.published?.observedAt ?? null;
  const excluded = trainingExclusions(item, snapshots);
  const now = inputs.now;
  const ageNow = publishedAt ? (now - Date.parse(publishedAt)) / HOUR : 0;
  const windows: WindowCell[] = publishedAt
    ? windowReadings(snapshots, publishedAt, now).map((w) => ({
        ...w,
        // windowReadings keeps a window "not yet" until one and a half times its age, but its band closes
        // sooner (96 h for the 72 h window). Past the band with no reading, no reading can come: it was missed.
        state: w.state === 'not-yet' && ageNow >= WINDOWS[w.window] && windowOf(ageNow) !== w.window ? ('missed' as const) : w.state,
        meaning: MEANINGS[w.metric] ?? w.metric,
      }))
    : [];
  return {
    intentId: item.plan.id,
    key: item.plan.key,
    sessionId,
    editId,
    profileId: item.plan.profileId,
    ...(inputs.profiles.find((p) => p.id === item.plan.profileId) ? { profileName: inputs.profiles.find((p) => p.id === item.plan.profileId)!.name } : {}),
    ...(item.binding?.destinationId ?? item.plan.destinationId ? { destinationId: item.binding?.destinationId ?? item.plan.destinationId } : {}),
    platform: item.plan.platform,
    account: { binding: item.binding?.origin ?? 'none', ...(item.binding?.accountId ? { accountId: item.binding.accountId } : {}), ...(item.binding?.handle ? { handle: item.binding.handle } : {}) },
    state: item.state,
    kind: item.plan.asset.kind,
    ...(item.plan.channel ?? facts?.channel ? { channel: item.plan.channel ?? facts?.channel } : {}),
    format: facts?.deck?.format ? { value: facts.deck.format, source: 'deck' } : { value: null, source: facts ? 'unknown: no single deck' : 'unknown: the session folder was not found' },
    premise: deckFor(facts),
    cohost: facts?.cohost ? { value: facts.cohost, source: 'session.json' } : { value: null, source: 'unknown: session.json names no persona' },
    production: facts?.production
      ? {
          preset: facts.production.preset ?? null,
          ...(facts.production.performance ? { performance: facts.production.performance } : {}),
          ...(facts.production.participation ? { participation: facts.production.participation } : {}),
          ...(facts.production.knowledge ? { knowledge: facts.production.knowledge } : {}),
          source: 'production.json',
        }
      : // An ordinary session, made before productions or without one: it has no preset, which is not the same as a blind challenge.
        { preset: null, source: 'none' },
    ...(asset?.source.showId || asset?.source.segmentId ? { show: { ...(asset.source.showId ? { showId: asset.source.showId } : {}), ...(asset.source.segmentId ? { segmentId: asset.source.segmentId } : {}) } } : {}),
    durationSec:
      typeof asset?.durationSec === 'number'
        ? { value: asset.durationSec, source: 'asset (the rendered file, probed)' }
        : cutSec !== null
          ? { value: round2(cutSec), source: 'edit cuts (the plan, not the file)' }
          : { value: null, source: 'unknown: neither the file nor its edit says' },
    sourceSpan: spanOf(edit, asset),
    media: {
      assetId: item.plan.asset.id,
      sha256: item.plan.asset.sha256,
      ...(asset?.revision.layout ?? shortFacts?.layout ?? edit?.layout ? { layout: asset?.revision.layout ?? shortFacts?.layout ?? edit?.layout } : {}),
      ...(asset?.revision.mtime ? { renderedAt: asset.revision.mtime } : {}),
      ...(item.plan.asset.bytes ?? asset?.bytes ? { bytes: item.plan.asset.bytes ?? asset?.bytes } : {}),
    },
    packaging: {
      title: item.plan.metadata.title,
      caption: item.plan.metadata.caption,
      metadataRevision: item.plan.metadataRevision,
      thumbnail: item.plan.asset.thumbnail ?? null,
      ...(edit?.hook ? { hook: edit.hook } : {}),
    },
    visibility: item.plan.visibility,
    test: !!item.plan.test,
    auto: !!item.plan.auto,
    publishedAt,
    publishedAtSource: item.published?.publishedAt ? 'platform' : item.published?.observedAt ? 'observed' : 'none',
    ageHours: publishedAt ? round1((now - Date.parse(publishedAt)) / HOUR) : null,
    trains: excluded.length === 0,
    excluded,
    ...(excluded.length && item.published ? { inspection: inspect(item, snapshots) } : {}),
    windows,
    latest: latestMetrics(snapshots, now),
  };
}

// ---------- Question 1: what earns a response ----------

/** One platform's one metric in one window, across a group of posts. Never across platforms. */
export interface Cell {
  platform: PublishPlatform;
  metric: string;
  meaning: string;
  window: WindowName;
  /** The measured numbers, one per post. */
  values: number[];
  median: number | null;
  /** Posts with no number in this window, by why: none of them is a zero. */
  missing: Partial<Record<WindowCell['state'], number>>;
  /** Whether this cell's median may be compared: enough measured posts on this one platform. */
  enough: boolean;
}

export interface GroupOutcome {
  /** The format or premise this group shares. */
  value: string;
  /** Distinct Shorts in the group, on any platform. */
  posts: number;
  /** Distinct Shorts in the group on each platform: the cells compare within one platform, so this is what counts. */
  perPlatform: Partial<Record<PublishPlatform, number>>;
  cells: Cell[];
  /**
   * Whether any one platform holds enough of the group's posts to compare. Three Shorts each posted to a
   * different platform are three posts, but no platform has more than one: shown, not compared.
   */
  enough: boolean;
}

export interface ProfileOutcomes {
  profileId: string;
  name?: string;
  /** Published posts it has, how many may be learned from, and why the rest may not. */
  published: number;
  trains: number;
  excludedReasons: Record<string, number>;
  /** Learnable long videos (episodes, show segments): kept out of the groups, which compare Shorts with Shorts. */
  longVideos: number;
  byFormat: GroupOutcome[];
  byPremise: GroupOutcome[];
  note: string;
}

/** Fewer posts than this in a group and it is shown, but not compared. */
export const MIN_TO_COMPARE = 3;

/**
 * The kinds that are Shorts. An episode or a show segment is a long video: its views, its length and its
 * audience are another thing, so it is never grouped or compared with Shorts.
 */
const SHORT_KINDS: ReadonlySet<ContentKind> = new Set<ContentKind>(['moment', 'whole-game', 'card']);
export const isShort = (row: Pick<PublicationRow, 'kind'>) => SHORT_KINDS.has(row.kind);

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function cellsOf(rows: PublicationRow[]): Cell[] {
  const cells = new Map<string, Cell>();
  for (const row of rows) {
    for (const w of row.windows) {
      const key = `${row.platform}|${w.metric}|${w.window}`;
      const cell = cells.get(key) ?? { platform: row.platform, metric: w.metric, meaning: w.meaning, window: w.window, values: [], median: null, missing: {}, enough: false };
      if (w.state === 'measured' && typeof w.value === 'number') cell.values.push(w.value);
      else cell.missing[w.state] = (cell.missing[w.state] ?? 0) + 1;
      cells.set(key, cell);
    }
  }
  return [...cells.values()]
    .map((c) => ({ ...c, median: median(c.values), enough: c.values.length >= MIN_TO_COMPARE }))
    .sort((a, b) => a.platform.localeCompare(b.platform) || a.metric.localeCompare(b.metric) || a.window.localeCompare(b.window));
}

function groupBy(rows: PublicationRow[], of: (r: PublicationRow) => string | null): GroupOutcome[] {
  const groups = new Map<string, PublicationRow[]>();
  for (const r of rows) {
    const value = of(r) ?? 'unknown';
    groups.set(value, [...(groups.get(value) ?? []), r]);
  }
  return [...groups.entries()]
    .map(([value, list]) => {
      const perPlatform: Partial<Record<PublishPlatform, number>> = {};
      for (const platform of new Set(list.map((r) => r.platform))) perPlatform[platform] = new Set(list.filter((r) => r.platform === platform).map((r) => r.key)).size;
      return {
        value,
        posts: new Set(list.map((r) => r.key)).size,
        perPlatform,
        cells: cellsOf(list),
        enough: Object.values(perPlatform).some((n) => n >= MIN_TO_COMPARE),
      };
    })
    .sort((a, b) => b.posts - a.posts || a.value.localeCompare(b.value));
}

export function profileOutcomes(rows: PublicationRow[], profiles: LearningInputs['profiles']): ProfileOutcomes[] {
  const ids = [...new Set([...profiles.map((p) => p.id), ...rows.map((r) => r.profileId)])].sort();
  return ids.map((profileId) => {
    const mine = rows.filter((r) => r.profileId === profileId && r.state === 'published');
    const learnable = mine.filter((r) => r.trains && isShort(r));
    const longVideos = mine.filter((r) => r.trains && !isShort(r)).length;
    const excludedReasons: Record<string, number> = {};
    for (const r of mine) for (const why of r.excluded) excludedReasons[why] = (excludedReasons[why] ?? 0) + 1;
    const name = profiles.find((p) => p.id === profileId)?.name;
    const posts = new Set(learnable.map((r) => r.key)).size;
    const most = Math.max(0, ...learnable.map((r) => new Set(learnable.filter((x) => x.platform === r.platform).map((x) => x.key)).size));
    return {
      profileId,
      ...(name ? { name } : {}),
      published: mine.length,
      trains: learnable.length,
      excludedReasons,
      longVideos,
      byFormat: groupBy(learnable, (r) => r.format.value),
      byPremise: groupBy(learnable, (r) => r.premise.deckId ?? null),
      note: !mine.length
        ? 'Nothing published on this profile yet.'
        : !posts
          ? longVideos
            ? 'Only long videos can be learned from here; they are not compared with Shorts.'
            : 'Nothing published here can be learned from yet (see why below).'
          : most < MIN_TO_COMPARE
            ? `Only ${most} learnable Short${most === 1 ? '' : 's'} on any one platform: shown, not compared.`
            : 'Each platform and metric is shown on its own; a view on one platform is not a view on another.',
    };
  });
}

// ---------- Question 2: Joel's review ----------

export type ReviewFlag = 'clarity' | 'ending' | 'pace' | 'other' | 'no-reason';

// Read from Joel's own words only. A reason that names none of these is "other", and kept as he wrote it.
const FLAG_WORDS: [Exclude<ReviewFlag, 'other' | 'no-reason'>, RegExp][] = [
  ['clarity', /\b(confus\w*|unclear|not clear|clarity|can'?t (follow|tell)|hard to follow|lost|makes no sense|doesn'?t make sense|no context|what is (going on|happening)|setup|set up)\b/i],
  ['ending', /\b(end|ends|ending|ended|endings|finish\w*|payoff|pay off|limp|cuts? off|no punch\w*|fizzl\w*|last line)\b/i],
  ['pace', /\b(slow|drags?|dragg\w*|long|boring|pace|pacing|too much)\b/i],
];

export function flagsOf(why: string): ReviewFlag[] {
  if (!why.trim()) return ['no-reason'];
  const flags = FLAG_WORDS.filter(([, re]) => re.test(why)).map(([flag]) => flag);
  return flags.length ? flags : ['other'];
}

export interface ReviewedCut {
  title: string;
  channel: string;
  good: boolean;
  why: string;
  flags: ReviewFlag[];
  /** The Short it was, when exactly one cut on that show has that title. */
  key?: string;
  match: 'exact-title' | 'ambiguous' | 'none';
}

export interface JoelReview {
  /** Always Joel's own decisions and words; never a platform number, and never the picker's notes. */
  source: string;
  posted: number;
  rejected: number;
  /** Skips that only removed a repeat: they say nothing about the cut. */
  duplicates: number;
  /** Skips with no recorded reason (the old posts file keeps the decision, the taste file the reason). */
  skipsWithoutVerdict: number;
  flagged: Record<ReviewFlag, ReviewedCut[]>;
  rejectedCuts: ReviewedCut[];
}

export function joelReview(verdicts: TasteVerdict[], skips: SkipDecision[], sessions: Record<string, SessionFacts>): JoelReview {
  // A taste file keeps a title, not a key: find the cut by title on the same show, and say when it cannot be told apart.
  const titled = new Map<string, string[]>();
  for (const s of Object.values(sessions))
    for (const [editId, edit] of Object.entries(s.edits)) {
      const title = (edit.title ?? s.shorts.find((x) => x.id === editId)?.title)?.trim().toLowerCase();
      if (!title) continue;
      const k = `${s.channel ?? 'main'}|${title}`;
      titled.set(k, [...(titled.get(k) ?? []), `${s.sessionId}/${editId}`]);
    }
  const cuts: ReviewedCut[] = verdicts.map((v) => {
    const keys = titled.get(`${v.channel}|${v.title.trim().toLowerCase()}`) ?? [];
    return {
      title: v.title,
      channel: v.channel,
      good: v.good,
      why: v.why,
      flags: v.good ? [] : flagsOf(v.why),
      ...(keys.length === 1 ? { key: keys[0] } : {}),
      match: keys.length === 1 ? 'exact-title' : keys.length > 1 ? 'ambiguous' : 'none',
    };
  });
  const rejectedCuts = cuts.filter((c) => !c.good);
  const flagged: Record<ReviewFlag, ReviewedCut[]> = { clarity: [], ending: [], pace: [], other: [], 'no-reason': [] };
  for (const c of rejectedCuts) for (const f of c.flags) flagged[f].push(c);
  const reviewedTitles = new Set(verdicts.map((v) => `${v.channel}|${v.title.trim().toLowerCase()}`));
  const realSkips = skips.filter((s) => !s.duplicate);
  return {
    source: "Joel's taste files (his Post and Skip verdicts, and the reason he gave) and his Skips in the old posts file.",
    posted: cuts.filter((c) => c.good).length,
    rejected: rejectedCuts.length,
    duplicates: skips.length - realSkips.length,
    skipsWithoutVerdict: realSkips.filter((s) => !reviewedTitles.has(`${s.channel ?? 'main'}|${s.title.trim().toLowerCase()}`)).length,
    flagged,
    rejectedCuts,
  };
}

// ---------- Question 3: what to try next ----------

export interface Experiment {
  change: 'opening' | 'length' | 'presentation' | 'ending';
  try: string;
  why: string;
  basis: 'joel-review' | 'platform-outcomes';
  evidence: { posts: number; profiles: string[]; platforms: PublishPlatform[]; window?: WindowName; metric?: string };
  uncertainty: 'high' | 'medium';
  caveats: string[];
}

export interface Experiments {
  proposals: Experiment[];
  /** What was looked at and not proposed, and why: one post is never a strategy. */
  notProposed: { change: Experiment['change']; why: string }[];
}

/** Two reviews or more before a pattern; two posts on each side, four in all, before a comparison. */
const MIN_REVIEWS = 2;
const MIN_SIDE = 2;

/** Compare two halves of a profile's posts on one platform, one metric, one window. */
function compareHalves(
  rows: PublicationRow[],
  split: (r: PublicationRow) => 'a' | 'b' | null,
  window: WindowName,
  metric: string,
): { profileId: string; platform: PublishPlatform; a: number[]; b: number[] }[] {
  const out = new Map<string, { profileId: string; platform: PublishPlatform; a: number[]; b: number[] }>();
  for (const r of rows) {
    // Shorts against Shorts only: an episode's views and length would tip either side.
    if (!r.trains || !isShort(r)) continue;
    const side = split(r);
    const w = r.windows.find((x) => x.window === window && x.metric === metric);
    if (!side || !w || w.state !== 'measured' || typeof w.value !== 'number') continue;
    const k = `${r.profileId}|${r.platform}`;
    const g = out.get(k) ?? { profileId: r.profileId, platform: r.platform, a: [], b: [] };
    g[side].push(w.value);
    out.set(k, g);
  }
  return [...out.values()];
}

export function proposeExperiments(rows: PublicationRow[], review: JoelReview): Experiments {
  const proposals: Experiment[] = [];
  const notProposed: Experiments['notProposed'] = [];
  const channels = (list: ReviewedCut[]) => [...new Set(list.map((c) => c.channel))];

  // From Joel's review: his own reasons, counted by cut, never by platform numbers.
  const endings = review.flagged.ending;
  if (endings.length >= MIN_REVIEWS)
    proposals.push({
      change: 'ending',
      try: 'End the next cuts on the decisive line (the reveal, the verdict or the comeback) instead of the talk after it.',
      why: `Joel rejected ${endings.length} cuts and named the ending: ${endings
        .slice(0, 3)
        .map((c) => `"${c.why.slice(0, 80)}"`)
        .join('; ')}.`,
      basis: 'joel-review',
      evidence: { posts: endings.length, profiles: channels(endings), platforms: [] },
      uncertainty: endings.length >= 5 ? 'medium' : 'high',
      caveats: ['Read from the words of his reasons; a reason can mention an ending without blaming it.', 'Says what Joel wants to see, not what an audience does.'],
    });
  else if (endings.length) notProposed.push({ change: 'ending', why: `Only ${endings.length} rejection names the ending: one review is not a pattern.` });

  const clarity = review.flagged.clarity;
  if (clarity.length >= MIN_REVIEWS)
    proposals.push({
      change: 'opening',
      try: "Open with the game's one rule and the stake in the first line, so a cold viewer can follow it.",
      why: `Joel rejected ${clarity.length} cuts as hard to follow: ${clarity
        .slice(0, 3)
        .map((c) => `"${c.why.slice(0, 80)}"`)
        .join('; ')}.`,
      basis: 'joel-review',
      evidence: { posts: clarity.length, profiles: channels(clarity), platforms: [] },
      uncertainty: clarity.length >= 5 ? 'medium' : 'high',
      caveats: ['Read from the words of his reasons.', 'Clarity and character pull against each other: keep the cohost\'s voice, add the setup.'],
    });
  else if (clarity.length) notProposed.push({ change: 'opening', why: `Only ${clarity.length} rejection says the cut was hard to follow: one review is not a pattern.` });

  // From platform outcomes: like with like only (one profile, one platform, one window, one metric).
  const window: WindowName = '72h';
  const metric = 'views';
  const durations = rows.filter((r) => r.trains && isShort(r) && typeof r.durationSec.value === 'number').map((r) => r.durationSec.value!);
  const cut = median(durations);
  const lengthGroups = cut === null ? [] : compareHalves(rows, (r) => (r.durationSec.value === null ? null : r.durationSec.value <= cut ? 'a' : 'b'), window, metric);
  const lengthReady = lengthGroups.filter((g) => g.a.length >= MIN_SIDE && g.b.length >= MIN_SIDE);
  if (lengthReady.length) {
    for (const g of lengthReady) {
      const short = median(g.a)!;
      const long = median(g.b)!;
      if (short === long) {
        notProposed.push({ change: 'length', why: `On ${g.profileId} ${g.platform}, shorter and longer cuts did the same at ${window}.` });
        continue;
      }
      const shorterWon = short > long;
      proposals.push({
        change: 'length',
        try: shorterWon ? `On ${g.profileId} (${g.platform}), try a few cuts at or under ${Math.round(cut!)} s.` : `On ${g.profileId} (${g.platform}), try a few cuts longer than ${Math.round(cut!)} s.`,
        why: `At about ${window}, cuts of ${Math.round(cut!)} s or less had a median of ${short} ${metric} (${g.a.length} posts) against ${long} for longer ones (${g.b.length} posts), as ${g.platform} counts them.`,
        basis: 'platform-outcomes',
        evidence: { posts: g.a.length + g.b.length, profiles: [g.profileId], platforms: [g.platform], window, metric },
        uncertainty: g.a.length + g.b.length >= 12 ? 'medium' : 'high',
        caveats: ['Length went with other differences (premise, day, opening); this is a hunch to test, not a finding.', 'Views are one platform\'s own count and say nothing about Joel\'s taste.'],
      });
    }
  } else
    notProposed.push({
      change: 'length',
      why: `Not enough measured ${metric} at about ${window} to compare lengths: it takes ${MIN_SIDE} learnable posts on each side, on one profile and one platform.`,
    });

  const layouts = [...new Set(rows.filter((r) => r.trains && isShort(r) && r.media.layout).map((r) => r.media.layout!))].sort();
  if (layouts.length >= 2) {
    const [first, second] = layouts as [string, string];
    const groups = compareHalves(rows, (r) => (r.media.layout === first ? 'a' : r.media.layout === second ? 'b' : null), window, metric).filter((g) => g.a.length >= MIN_SIDE && g.b.length >= MIN_SIDE);
    for (const g of groups) {
      const a = median(g.a)!;
      const b = median(g.b)!;
      if (a === b) continue;
      const better = a > b ? first : second;
      proposals.push({
        change: 'presentation',
        try: `On ${g.profileId} (${g.platform}), make the next few in the "${better}" layout.`,
        why: `At about ${window}, "${first}" had a median of ${a} ${metric} (${g.a.length} posts) and "${second}" ${b} (${g.b.length} posts), as ${g.platform} counts them.`,
        basis: 'platform-outcomes',
        evidence: { posts: g.a.length + g.b.length, profiles: [g.profileId], platforms: [g.platform], window, metric },
        uncertainty: g.a.length + g.b.length >= 12 ? 'medium' : 'high',
        caveats: ['Layout went with other differences; test it, do not adopt it.'],
      });
    }
    if (!groups.length) notProposed.push({ change: 'presentation', why: `Not enough learnable posts in each layout on one profile and platform to compare at about ${window}.` });
  } else notProposed.push({ change: 'presentation', why: 'Every learnable post so far used the same layout (or none is known): nothing to compare.' });

  return { proposals, notProposed };
}

// ---------- Question 4: clips per recording hour ----------

export interface ClipYield {
  channel: string;
  sessions: number;
  /** Sessions whose recording length is unknown: left out of the hours, and counted here. */
  sessionsWithoutLength: number;
  recordedHours: number;
  /** Shorts the editor finished rendering and offered (not below the bar). Rendered is not the same as checked by eye. */
  usable: number;
  /** Shorts put below the bar: held since 2026-12-07 (never rendered), or rendered below it before. Not in `usable`. */
  belowBar: number;
  /** Shorts Joel approved for posting, by his own tap (tests and autopilot left out). */
  accepted: number;
  usablePerHour: number | null;
  acceptedPerHour: number | null;
  note?: string;
}

/** Whether Joel himself said yes to an outbox item: a test, a rule (autopilot) or nobody does not count. */
export function acceptedByJoel(item: OutboxItem): boolean {
  if (item.plan.test || item.plan.auto) return false;
  if (item.plan.approval.by === 'creator' || item.plan.approval.by === 'batch') return true;
  // A carried-over record was approved by hand before the outbox, unless it was autopilot's.
  return item.plan.approval.by === 'legacy';
}

export function clipYield(sessions: Record<string, SessionFacts>, items: OutboxItem[]): ClipYield[] {
  const acceptedKeys = new Set(items.filter(acceptedByJoel).map((i) => i.plan.key));
  const byChannel = new Map<string, SessionFacts[]>();
  for (const s of Object.values(sessions)) {
    if (!s.shorts.length) continue;
    const ch = s.channel ?? 'main';
    byChannel.set(ch, [...(byChannel.get(ch) ?? []), s]);
  }
  const one = (channel: string, list: SessionFacts[]): ClipYield => {
    const timed = list.filter((s) => typeof s.recordedSec === 'number' && s.recordedSec > 0);
    const hours = timed.reduce((sum, s) => sum + s.recordedSec!, 0) / 3600;
    // The game kept whole (the whole game, its parts, a whole round) is the session's first Short since
    // 2026-12-07, so it counts as usable; the episode does not. A Short held below the bar is never rendered
    // or offered: it counts as below the bar, not usable.
    const shorts = timed.flatMap((s) => s.shorts.filter((x) => (x.rendered || x.belowBar) && x.id !== 'episode').map((x) => ({ s, x })));
    const rendered = shorts.filter(({ x }) => x.rendered);
    const usable = rendered.filter(({ x }) => !x.belowBar).length;
    const accepted = rendered.filter(({ s, x }) => acceptedKeys.has(`${s.sessionId}/${x.id}`)).length;
    return {
      channel,
      sessions: list.length,
      sessionsWithoutLength: list.length - timed.length,
      recordedHours: round2(hours),
      usable,
      belowBar: shorts.filter(({ x }) => x.belowBar).length,
      accepted,
      usablePerHour: hours > 0 ? round2(usable / hours) : null,
      acceptedPerHour: hours > 0 ? round2(accepted / hours) : null,
      ...(hours > 0 ? {} : { note: 'No session here has a known recording length, so no rate is given.' }),
    };
  };
  const out = [...byChannel.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([ch, list]) => one(ch, list));
  if (out.length > 1) out.push(one('all', [...byChannel.values()].flat()));
  return out;
}

// ---------- Question 5: the creator's time ----------

export interface TimeUse {
  measured: 'yes' | 'lower-bound' | 'no';
  minutes: number | null;
  why: string;
  counts: Record<string, number>;
}

export interface CreatorTime {
  preparation: TimeUse;
  review: TimeUse & { sittings: number; unmeasuredSittings: number };
  correction: TimeUse;
}

/** Decisions further apart than this are separate sittings. */
export const SITTING_GAP_MS = 15 * 60_000;

export function creatorTime(items: OutboxItem[], skips: SkipDecision[], briefs: BriefFact[], assets: Record<string, MediaAsset>): CreatorTime {
  // Each of Joel's review decisions, once: a batch approval of one Short to three places is one decision.
  const decisions = new Map<string, number>();
  for (const i of items) {
    if (i.plan.approval.by !== 'creator' && i.plan.approval.by !== 'batch') continue;
    decisions.set(`approve|${i.plan.key}|${i.plan.approval.at}`, Date.parse(i.plan.approval.at));
  }
  for (const s of skips) decisions.set(`skip|${s.key}`, Date.parse(s.at));
  const times = [...decisions.values()].filter(Number.isFinite).sort((a, b) => a - b);
  const sittings: number[][] = [];
  for (const t of times) {
    const last = sittings[sittings.length - 1];
    if (last && t - last[last.length - 1]! <= SITTING_GAP_MS) last.push(t);
    else sittings.push([t]);
  }
  const spanned = sittings.filter((s) => s.length >= 2);
  const minutes = spanned.reduce((sum, s) => sum + (s[s.length - 1]! - s[0]!) / 60_000, 0);
  const replaced = Object.values(assets).filter((a) => a.lineage.previous).length;
  return {
    preparation: {
      measured: 'no',
      minutes: null,
      why: 'A brief records when it was made, not when work on it began or how long the deck took to choose and check: there is nothing to time it from.',
      counts: { briefs: briefs.length },
    },
    review: {
      measured: spanned.length ? 'lower-bound' : 'no',
      minutes: spanned.length ? round1(minutes) : null,
      why: spanned.length
        ? `From the times of Joel's approvals and Skips, grouped into sittings (decisions less than ${SITTING_GAP_MS / 60_000} minutes apart): the time from the first decision to the last in each. Watching before the first decision is not logged, so the real time is longer.`
        : 'Fewer than two review decisions close together were logged, and one decision has no length.',
      counts: { decisions: times.length },
      sittings: sittings.length,
      unmeasuredSittings: sittings.length - spanned.length,
    },
    correction: {
      measured: 'no',
      minutes: null,
      why: 'Re-cuts and re-renders are not logged with who asked for them or how long the fix took. Only the replaced renders can be counted.',
      counts: { replacedRenders: replaced },
    },
  };
}

// ---------- The snapshot ----------

export interface LearningSnapshot {
  v: 1;
  at: string;
  /** What each label means, for the view to show beside the numbers. */
  states: Record<WindowCell['state'], string>;
  windows: Record<WindowName, number>;
  publications: PublicationRow[];
  /** The posts that must not teach anything, with what was checked. */
  untrained: { intentId: string; key: string; platform: PublishPlatform; reasons: string[]; inspection?: Inspection }[];
  answers: {
    formats: ProfileOutcomes[];
    review: JoelReview;
    experiments: Experiments;
    clips: ClipYield[];
    time: CreatorTime;
  };
  unreadable: string[];
}

export const STATE_WORDS: LearningSnapshot['states'] = {
  measured: 'Measured: the platform reported this number (a zero here is a real zero).',
  'not-reported': 'Not reported: the platform left this number out of its answer.',
  unsupported: 'Unsupported: this platform does not offer this number.',
  stale: 'Stale: an old number, kept but not trusted as current.',
  'fetch-failed': 'Fetch failed: the read did not work, so nothing is known.',
  'not-yet': 'Not yet: the post is not that old, or that window is still open and its reading has not been taken.',
  missed: 'Missed: the post passed that age with no reading taken (a number carried over from the old posts file has no real time, so it never fills a window).',
};

export function buildSnapshot(inputs: LearningInputs): LearningSnapshot {
  const publications = inputs.items.map((item) => joinPublication(item, inputs)).sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '') || a.intentId.localeCompare(b.intentId));
  const review = joelReview(inputs.verdicts, inputs.skips, inputs.sessions);
  return {
    v: 1,
    at: new Date(inputs.now).toISOString(),
    states: STATE_WORDS,
    windows: { '24h': 24, '72h': 72, '7d': 168 },
    publications,
    untrained: publications
      .filter((p) => !p.trains && p.state === 'published')
      .map((p) => ({ intentId: p.intentId, key: p.key, platform: p.platform, reasons: p.excluded, ...(p.inspection ? { inspection: p.inspection } : {}) })),
    answers: {
      formats: profileOutcomes(publications, inputs.profiles),
      review,
      experiments: proposeExperiments(publications, review),
      clips: clipYield(inputs.sessions, inputs.items),
      time: creatorTime(inputs.items, inputs.skips, inputs.briefs, inputs.assets),
    },
    unreadable: inputs.unreadable,
  };
}
