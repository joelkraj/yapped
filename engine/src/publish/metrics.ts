import type { MetricSnapshot, MetricState, OutboxItem } from '@yapped/shared';
import { API } from './provider.js';
import type { JsonStore } from './store.js';

/**
 * A published post's numbers, kept as snapshots: each read is added, none overwrites another, and each
 * says whether it is a measured number or why there is none.
 *
 * A measured zero is a zero. A number the platform did not report, a read that failed, a metric the
 * platform does not offer and a number too old to trust are not zeros, and nothing here turns them into
 * one. The numbers live apart from the post's own record, so a failed read can never touch the evidence
 * that the post is out.
 */

/** What each number counts. Platforms count views differently, so a view on one is not a view on another. */
export const MEANINGS: Record<string, string> = {
  views: "Times the post was viewed, as the platform itself counts a view (each platform's rule differs).",
  likes: 'Likes or hearts on the post.',
  comments: 'Comments on the post.',
  shares: 'Times the post was shared, where the platform reports it.',
};

const KEEP = 400;
const HOUR = 3_600_000;
/** A number older than this is shown as stale. */
export const STALE_AFTER_MS = 48 * HOUR;

const metricsPath = (intentId: string) => `metrics/${intentId}.json`;

export async function readSnapshots(store: JsonStore, intentId: string): Promise<MetricSnapshot[]> {
  return (await store.read<{ snapshots: MetricSnapshot[] }>(metricsPath(intentId)).catch(() => undefined))?.snapshots ?? [];
}

export async function appendSnapshots(store: JsonStore, intentId: string, snapshots: MetricSnapshot[]): Promise<void> {
  if (!snapshots.length) return;
  await store.update<{ snapshots: MetricSnapshot[] }>(metricsPath(intentId), (had) => ({ snapshots: [...(had?.snapshots ?? []), ...snapshots].slice(-KEEP) }));
}

/** Which comparison window a reading falls in, from how long after publication it was taken. */
export function windowOf(ageHours: number): MetricSnapshot['window'] {
  if (ageHours >= 18 && ageHours <= 36) return '24h';
  if (ageHours >= 60 && ageHours <= 96) return '72h';
  if (ageHours >= 144 && ageHours <= 216) return '7d';
  return 'other';
}

/** Read the numbers out of one post-analytics reply, for one published item. */
export function snapshotsFrom(item: OutboxItem, body: unknown, observedAt: string): MetricSnapshot[] {
  const publishedAt = Date.parse(item.published?.publishedAt ?? item.published?.observedAt ?? item.updatedAt);
  const ageHours = Math.round(((Date.parse(observedAt) - publishedAt) / HOUR) * 10) / 10;
  const platforms = ((body as { platforms?: Record<string, { post_metrics?: Record<string, unknown>; post_metrics_error?: string }> })?.platforms ?? {}) as Record<
    string,
    { post_metrics?: Record<string, unknown>; post_metrics_error?: string }
  >;
  const got = platforms[item.plan.platform];
  const unsupported = /not supported|unsupported/i.test(got?.post_metrics_error ?? '');
  return Object.keys(MEANINGS).map((metric) => {
    const value = got?.post_metrics?.[metric];
    const measured = typeof value === 'number' && Number.isFinite(value);
    const state: MetricState = measured ? 'measured' : unsupported ? 'unsupported' : 'not-reported';
    return {
      intentId: item.plan.id,
      platform: item.plan.platform,
      ...(item.binding?.destinationId ? { destinationId: item.binding.destinationId } : {}),
      ...(item.binding?.accountId ? { accountId: item.binding.accountId } : {}),
      metric,
      meaning: MEANINGS[metric]!,
      value: measured ? value : null,
      state,
      source: 'upload-post:post-analytics',
      observedAt,
      window: windowOf(ageHours),
      ageHours,
      ...(got?.post_metrics_error ? { detail: got.post_metrics_error.slice(0, 200) } : !got ? { detail: 'The platform was not in the reply.' } : {}),
    };
  });
}

/** When a published item's numbers are next worth reading: often while it is new, then daily, then never. */
export function measureDue(item: OutboxItem, lastRead: string | undefined, now: number): boolean {
  if (item.state !== 'published' || !item.published) return false;
  const age = now - Date.parse(item.published.publishedAt ?? item.published.observedAt);
  if (age > 30 * 24 * HOUR) return false;
  const every = age < 3 * 24 * HOUR ? 3 * HOUR : 24 * HOUR;
  return !lastRead || now - Date.parse(lastRead) > every;
}

/** Read a published item's numbers and add them. A failed read is recorded as a failed read. */
export async function measureItem(store: JsonStore, item: OutboxItem, apiKey: string, doFetch: typeof fetch, now = Date.now()): Promise<MetricSnapshot[]> {
  const requestId = item.provider?.requestId ?? item.submission?.clientRequestId;
  const observedAt = new Date(now).toISOString();
  const born = Date.parse(item.published?.publishedAt ?? item.published?.observedAt ?? item.updatedAt);
  const ageHours = Math.round(((now - born) / HOUR) * 10) / 10;
  const failed = (detail: string): MetricSnapshot[] =>
    Object.keys(MEANINGS).map((metric) => ({
      intentId: item.plan.id,
      platform: item.plan.platform,
      ...(item.binding?.destinationId ? { destinationId: item.binding.destinationId } : {}),
      ...(item.binding?.accountId ? { accountId: item.binding.accountId } : {}),
      metric,
      meaning: MEANINGS[metric]!,
      value: null,
      state: 'fetch-failed',
      source: 'upload-post:post-analytics',
      observedAt,
      window: windowOf(ageHours),
      ageHours,
      detail,
    }));
  let snapshots: MetricSnapshot[];
  if (!requestId) snapshots = failed('No request id is known for this post, so its numbers cannot be asked for.');
  else {
    try {
      const res = await doFetch(`${API}/uploadposts/post-analytics/${encodeURIComponent(requestId)}`, { headers: { Authorization: `Apikey ${apiKey}` }, signal: AbortSignal.timeout(20_000) });
      snapshots = res.ok ? snapshotsFrom(item, await res.json().catch(() => ({})), observedAt) : failed(`Upload-Post said ${res.status}.`);
    } catch (err) {
      snapshots = failed(err instanceof Error ? err.message : String(err));
    }
  }
  await appendSnapshots(store, item.plan.id, snapshots);
  return snapshots;
}

export interface LatestMetric {
  /** The last measured number, if there ever was one. */
  value: number | null;
  state: MetricState;
  observedAt: string;
}

/**
 * The latest word on each metric. A measured number stays the number even if a later read failed, but it
 * is then marked stale, as is a number carried over already stale; a metric never measured keeps the
 * reason it has none.
 */
export function latestMetrics(snapshots: MetricSnapshot[], now: number, staleAfterMs = STALE_AFTER_MS): Record<string, LatestMetric> {
  const out: Record<string, LatestMetric> = {};
  const byMetric = new Map<string, MetricSnapshot[]>();
  for (const s of snapshots) byMetric.set(s.metric, [...(byMetric.get(s.metric) ?? []), s]);
  for (const [metric, list] of byMetric) {
    const sorted = [...list].sort((a, b) => a.observedAt.localeCompare(b.observedAt));
    const last = sorted[sorted.length - 1]!;
    const known = [...sorted].reverse().find((s) => typeof s.value === 'number' && (s.state === 'measured' || s.state === 'stale'));
    if (known) {
      const fresh = known === last && known.state === 'measured' && now - Date.parse(known.observedAt) <= staleAfterMs;
      out[metric] = { value: known.value, state: fresh ? 'measured' : 'stale', observedAt: known.observedAt };
    } else out[metric] = { value: null, state: last.state, observedAt: last.observedAt };
  }
  return out;
}

// ---------- Comparison windows ----------

/** The ages, in hours after publication, that posts are compared at. */
export const WINDOWS = { '24h': 24, '72h': 72, '7d': 168 } as const;
export type WindowName = keyof typeof WINDOWS;

export interface WindowReading {
  window: WindowName;
  metric: string;
  /** The reading nearest the window's age, within its band, if one was taken. */
  value: number | null;
  state: MetricState | 'not-yet' | 'missed';
  /** When that reading was actually taken, and how old the post was then: a window read late says so. */
  observedAt?: string;
  ageHours?: number;
}

/**
 * Each metric at about 24 hours, 72 hours and 7 days after publication: the reading closest to each, with
 * the time it was really taken. A window the post has not reached is "not yet"; one it passed with no
 * reading in its band (the computer was off, or the read failed) is "missed", never filled in from another.
 */
export function windowReadings(snapshots: MetricSnapshot[], publishedAt: string, now: number): WindowReading[] {
  const born = Date.parse(publishedAt);
  const ageNow = (now - born) / HOUR;
  const metrics = [...new Set([...Object.keys(MEANINGS), ...snapshots.map((s) => s.metric)])];
  const out: WindowReading[] = [];
  for (const metric of metrics) {
    for (const [window, hours] of Object.entries(WINDOWS) as [WindowName, number][]) {
      const band = snapshots
        .filter((s) => s.metric === metric && s.source !== 'legacy:posts.json')
        .map((s) => ({ s, age: (Date.parse(s.observedAt) - born) / HOUR }))
        .filter(({ s, age }) => windowOf(age) === window || s.window === window)
        .sort((a, b) => Math.abs(a.age - hours) - Math.abs(b.age - hours) || (a.s.state === 'measured' ? -1 : 1));
      const best = band.find(({ s }) => s.state === 'measured') ?? band[0];
      if (best) out.push({ window, metric, value: best.s.state === 'measured' ? best.s.value : null, state: best.s.state, observedAt: best.s.observedAt, ageHours: Math.round(best.age * 10) / 10 });
      else out.push({ window, metric, value: null, state: ageNow < hours * 1.5 ? 'not-yet' : 'missed' });
    }
  }
  return out;
}

// ---------- Adding up ----------

export interface MetricTotal {
  platform: string;
  metric: string;
  meaning: string;
  /** The sum of the posts whose number is known. */
  value: number;
  /** How many posts that is. */
  counted: number;
  /** Posts with no number at all: not zeros, and not in the sum. */
  missing: number;
}

/**
 * Add a metric up across posts, one total per platform and metric. Numbers of different platforms or
 * different meanings are never added together: a TikTok view and a YouTube view are counted differently.
 */
export function totals(readings: { platform: string; metric: string; value: number | null }[]): MetricTotal[] {
  const out = new Map<string, MetricTotal>();
  for (const r of readings) {
    const key = `${r.platform}|${r.metric}`;
    const t = out.get(key) ?? { platform: r.platform, metric: r.metric, meaning: MEANINGS[r.metric] ?? r.metric, value: 0, counted: 0, missing: 0 };
    if (typeof r.value === 'number' && Number.isFinite(r.value)) {
      t.value += r.value;
      t.counted += 1;
    } else t.missing += 1;
    out.set(key, t);
  }
  return [...out.values()].sort((a, b) => a.platform.localeCompare(b.platform) || a.metric.localeCompare(b.metric));
}
