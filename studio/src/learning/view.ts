/**
 * The Learning tab's and the first-use path's wording, kept apart from their markup so it can be tested
 * on its own (engine/test/learning-studio.test.ts). The shapes are the engine's (engine/src/learning),
 * trimmed to what is shown.
 *
 * The rule throughout: a number is shown only when it was measured. Anything else is shown as
 * unavailable, with why (not reported, unsupported, stale, fetch failed, not yet, missed), never as a 0.
 * A group too small to compare says so instead of being ranked.
 */

export type CellState = 'measured' | 'not-reported' | 'unsupported' | 'stale' | 'fetch-failed' | 'not-yet' | 'missed';
export type WindowName = '24h' | '72h' | '7d';

export interface WindowCell {
  window: WindowName;
  metric: string;
  meaning: string;
  value: number | null;
  state: CellState;
  observedAt?: string;
  ageHours?: number;
}

export interface Cell {
  platform: string;
  metric: string;
  meaning: string;
  window: WindowName;
  values: number[];
  median: number | null;
  missing: Partial<Record<CellState, number>>;
}

export interface GroupOutcome {
  value: string;
  posts: number;
  cells: Cell[];
  enough: boolean;
}

export interface ProfileOutcomes {
  profileId: string;
  name?: string;
  published: number;
  trains: number;
  excludedReasons: Record<string, number>;
  byFormat: GroupOutcome[];
  byPremise: GroupOutcome[];
  note: string;
}

export type ReviewFlag = 'clarity' | 'ending' | 'pace' | 'other' | 'no-reason';
export interface ReviewedCut {
  title: string;
  channel: string;
  good: boolean;
  why: string;
  flags: ReviewFlag[];
  match: 'exact-title' | 'ambiguous' | 'none';
}

export interface Experiment {
  change: 'opening' | 'length' | 'presentation' | 'ending';
  try: string;
  why: string;
  basis: 'joel-review' | 'platform-outcomes';
  evidence: { posts: number; profiles: string[]; platforms: string[]; window?: WindowName; metric?: string };
  uncertainty: 'high' | 'medium';
  caveats: string[];
}

export interface ClipYield {
  channel: string;
  sessions: number;
  sessionsWithoutLength: number;
  recordedHours: number;
  usable: number;
  belowBar: number;
  accepted: number;
  usablePerHour: number | null;
  acceptedPerHour: number | null;
  note?: string;
}

export interface TimeUse {
  measured: 'yes' | 'lower-bound' | 'no';
  minutes: number | null;
  why: string;
  counts: Record<string, number>;
}

export interface PublicationRow {
  intentId: string;
  key: string;
  profileId: string;
  profileName?: string;
  platform: string;
  state: string;
  format: { value: string | null; source: string };
  premise: { title?: string; promise?: string; source: string };
  cohost: { value: string | null; source: string };
  production: { preset: string | null };
  durationSec: { value: number | null; source: string };
  packaging: { title: string };
  publishedAt: string | null;
  publishedAtSource: 'platform' | 'observed' | 'none';
  ageHours: number | null;
  trains: boolean;
  excluded: string[];
  windows: WindowCell[];
}

export interface LearningSnapshot {
  at: string;
  states: Record<CellState, string>;
  publications: PublicationRow[];
  untrained: { intentId: string; key: string; platform: string; reasons: string[] }[];
  answers: {
    formats: ProfileOutcomes[];
    review: {
      source: string;
      posted: number;
      rejected: number;
      duplicates: number;
      skipsWithoutVerdict: number;
      flagged: Record<ReviewFlag, ReviewedCut[]>;
      rejectedCuts: ReviewedCut[];
    };
    experiments: { proposals: Experiment[]; notProposed: { change: string; why: string }[] };
    clips: ClipYield[];
    time: { preparation: TimeUse; review: TimeUse & { sittings: number; unmeasuredSittings: number }; correction: TimeUse };
  };
  unreadable: string[];
}

// ---------- Wording ----------

export const STATE_SHORT: Record<CellState, string> = {
  measured: 'measured',
  'not-reported': 'not reported',
  unsupported: 'unsupported',
  stale: 'stale',
  'fetch-failed': 'fetch failed',
  'not-yet': 'not yet',
  missed: 'missed',
};

export const WINDOW_WORD: Record<WindowName, string> = { '24h': 'about 24 h', '72h': 'about 72 h', '7d': 'about 7 days' };

export const nice = (platform: string) => ({ tiktok: 'TikTok', youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook' })[platform] ?? platform;

const num = (n: number) => n.toLocaleString('en-US');

/** One post's reading in one window: the number only when measured, otherwise what is known about why there is none. */
export function windowCellText(cell: Pick<WindowCell, 'value' | 'state' | 'ageHours'>): string {
  if (cell.state === 'measured' && cell.value !== null) return `${num(cell.value)}${cell.ageHours !== undefined ? ` (read at ${Math.round(cell.ageHours)} h)` : ''}`;
  return `unavailable: ${STATE_SHORT[cell.state]}`;
}

/** Posts with no number, by why, in plain words; '' when none is missing. */
export function missingText(missing: Cell['missing']): string {
  return (Object.entries(missing) as [CellState, number][])
    .filter(([, n]) => n > 0)
    .map(([state, n]) => `${n} ${STATE_SHORT[state]}`)
    .join(', ');
}

/** A group's one platform, metric and window: the median of what was measured, and what was not. */
export function cellText(cell: Pick<Cell, 'values' | 'median' | 'missing'>): string {
  const gone = missingText(cell.missing);
  if (cell.median === null || !cell.values.length) return `unavailable${gone ? `: ${gone}` : ''}`;
  const n = cell.values.length;
  return `median ${num(cell.median)} of ${n} measured post${n === 1 ? '' : 's'}${gone ? `; no number for ${gone}` : ''}`;
}

/** What a group's size allows: shown always, compared only when there are enough posts. */
export function sampleNote(group: Pick<GroupOutcome, 'posts' | 'enough'>, least = 3): string {
  if (group.enough) return `${group.posts} posts`;
  return `Only ${group.posts} post${group.posts === 1 ? '' : 's'}: shown, too few to compare (needs ${least}).`;
}

export function uncertaintyText(e: Pick<Experiment, 'uncertainty' | 'evidence' | 'basis'>): string {
  const from = e.basis === 'joel-review' ? "Joel's own review" : 'platform numbers';
  return `${e.uncertainty === 'high' ? 'High' : 'Medium'} uncertainty: from ${from}, ${e.evidence.posts} post${e.evidence.posts === 1 ? '' : 's'}${e.evidence.platforms.length ? ` on ${e.evidence.platforms.map(nice).join(', ')}` : ''}${e.evidence.window ? ` at ${WINDOW_WORD[e.evidence.window]}` : ''}.`;
}

export function timeText(t: Pick<TimeUse, 'measured' | 'minutes'>): string {
  if (t.measured === 'no' || t.minutes === null) return 'not measured';
  return t.measured === 'lower-bound' ? `at least ${t.minutes} min` : `${t.minutes} min`;
}

export function rateText(perHour: number | null): string {
  return perHour === null ? 'no rate (no recording length known)' : `${perHour} an hour`;
}

export function publishedText(row: Pick<PublicationRow, 'publishedAt' | 'publishedAtSource' | 'ageHours'>): string {
  if (!row.publishedAt) return 'not published';
  const age = row.ageHours === null ? '' : row.ageHours < 48 ? `${Math.round(row.ageHours)} h ago` : `${Math.round(row.ageHours / 24)} days ago`;
  return `${age}${row.publishedAtSource === 'observed' ? ' (when this computer saw it, not the platform’s time)' : ''}`;
}

// ---------- First use ----------

export type StepState = 'done' | 'todo' | 'waiting' | 'yours';

export interface FirstUseStep {
  n: number;
  id: 'mappings' | 'challenge' | 'review' | 'rehearsal' | 'publishing';
  title: string;
  state: StepState;
  summary: string;
  items: { label: string; state: 'ok' | 'missing' | 'unknown'; detail: string; fix?: string }[];
  link?: { tab: 'publish' | 'live' | 'today' | 'learning'; label: string };
}

export interface FirstUse {
  at: string;
  steps: FirstUseStep[];
  challenge: {
    preset: 'produced-challenge';
    deck: { id: string; title: string; format: string; reason: string; warnings: { severity: string; code: string; message: string }[] } | null;
    checked: number;
    blocked: number;
    why?: string;
  };
  review: {
    sessionId: string;
    preset: string;
    deckTitle?: string;
    edit: string;
    completeCut: { id: string; title?: string } | null;
    bestMoment: { id: string; title?: string; belowBar: boolean } | null;
    decisions: number;
  } | null;
  unreadable: string[];
}

export const STEP_MARK: Record<StepState, string> = { done: '✓', todo: '→', waiting: '…', yours: '?' };
export const STEP_WORD: Record<StepState, string> = { done: 'Done', todo: 'To do', waiting: 'Waits for an earlier step', yours: 'Your call' };

/** The step to do now: the first one still to do. */
export function nextStep(steps: FirstUseStep[]): FirstUseStep | null {
  return steps.find((s) => s.state === 'todo') ?? null;
}

/** The video for the complete cut and the best moment, found in the engine's list of renders (/api/shorts). */
export function reviewVideos(
  review: FirstUse['review'],
  shorts: { sessionId: string; id: string; kind: string; url: string; title?: string }[],
): { complete: { url: string; title?: string } | null; best: { url: string; title?: string } | null } {
  if (!review) return { complete: null, best: null };
  const mine = shorts.filter((s) => s.sessionId === review.sessionId);
  const find = (id: string | undefined) => (id ? (mine.find((s) => s.id === id) ?? null) : null);
  const complete = find(review.completeCut?.id) ?? mine.find((s) => s.kind === 'episode') ?? null;
  const best = find(review.bestMoment?.id);
  return { complete: complete ? { url: complete.url, ...(complete.title ? { title: complete.title } : {}) } : null, best: best ? { url: best.url, ...(best.title ? { title: best.title } : {}) } : null };
}
