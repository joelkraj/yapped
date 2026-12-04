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
  const failed = (detail: string): MetricSnapshot[] =>
    Object.keys(MEANINGS).map((metric) => ({ intentId: item.plan.id, platform: item.plan.platform, metric, meaning: MEANINGS[metric]!, value: null, state: 'fetch-failed', source: 'upload-post:post-analytics', observedAt, detail }));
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
 * is then marked stale; a metric never measured keeps the reason it has none.
 */
export function latestMetrics(snapshots: MetricSnapshot[], now: number, staleAfterMs = STALE_AFTER_MS): Record<string, LatestMetric> {
  const out: Record<string, LatestMetric> = {};
  const byMetric = new Map<string, MetricSnapshot[]>();
  for (const s of snapshots) byMetric.set(s.metric, [...(byMetric.get(s.metric) ?? []), s]);
  for (const [metric, list] of byMetric) {
    const sorted = [...list].sort((a, b) => a.observedAt.localeCompare(b.observedAt));
    const last = sorted[sorted.length - 1]!;
    const measured = [...sorted].reverse().find((s) => s.state === 'measured');
    if (measured) {
      const fresh = measured === last && now - Date.parse(measured.observedAt) <= staleAfterMs;
      out[metric] = { value: measured.value, state: fresh ? 'measured' : 'stale', observedAt: measured.observedAt };
    } else out[metric] = { value: null, state: last.state, observedAt: last.observedAt };
  }
  return out;
}
