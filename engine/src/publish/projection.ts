import type { MetricSnapshot, OutboxItem, OutboxState } from '@yapped/shared';
import type { Metrics, Platform, PlatformResult, Post, PostDestination } from '../posting.js';
import { destinationKey, targetOfItem } from './identity.js';
import { latestMetrics } from './metrics.js';

/**
 * The outbox seen as the posts the studio, Today, the schedule, the planner and autopilot already know:
 * one post per Short, keyed `<session>/<edit>`, with a status and per-platform results.
 *
 * The coarse status never claims more than its items prove. A Short is "posted" only when every
 * platform it went to is published; anything still in flight, or whose outcome is unknown, keeps it
 * "posting"; a time the provider holds is "scheduled"; otherwise something failed or is held, and it is
 * "failed" with each platform's own result beside it, so "Try again" can mean only the ones that need it.
 *
 * The same video can go to two accounts on one platform (two profiles), so the newest approval speaks for
 * each destination, not for each platform. Each destination's real state, link and numbers are in
 * `destinations`, kept apart. The per-platform `results` and `metrics` the older screens read speak for one
 * destination per platform (the newest), and are never a sum of two accounts.
 */

const IN_FLIGHT: OutboxState[] = ['draft', 'ready', 'submitting', 'processing', 'outcome-unknown', 'cancel-requested'];

const remoteHeld = (i: OutboxItem) => i.state === 'blocked' && !!i.hold?.remoteJobId;

/** The post for one Short's items, or undefined when every one of them was taken back. */
export function postOf(items: OutboxItem[], snapshots: Map<string, MetricSnapshot[]>, now: number): Post | undefined {
  const live = items.filter((i) => i.state !== 'cancelled').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (!live.length) return undefined;
  // The newest approval for each destination speaks for it.
  const byDestination = new Map<string, OutboxItem>();
  for (const item of live) byDestination.set(destinationKey(targetOfItem(item)), item);
  const shown = [...byDestination.values()];
  const newest = shown[shown.length - 1]!;
  const status: Post['status'] = shown.some((i) => IN_FLIGHT.includes(i.state))
    ? 'posting'
    : shown.some((i) => i.state === 'remotely-scheduled' || remoteHeld(i))
      ? 'scheduled'
      : shown.every((i) => i.state === 'published')
        ? 'posted'
        : 'failed';

  const results: Partial<Record<Platform, PlatformResult>> = {};
  const metrics: Partial<Record<Platform, Metrics>> = {};
  const metricStates: NonNullable<Post['metricStates']> = {};
  const own = new Map<string, { metrics?: Metrics; metricStates?: Record<string, MetricSnapshot['state']> }>();
  for (const item of shown) {
    const p = item.plan.platform as Platform;
    if (item.state === 'published') {
      results[p] = { ok: true, ...(item.published?.url ? { url: item.published.url } : {}) };
      const latest = latestMetrics(snapshots.get(item.plan.id) ?? [], now);
      const numbers: Metrics = {};
      for (const name of ['views', 'likes', 'comments', 'shares'] as const) {
        const value = latest[name]?.value;
        // Only a number that was measured is a number. Nothing else becomes a zero.
        if (typeof value === 'number') numbers[name] = value;
      }
      const states = Object.fromEntries(Object.entries(latest).map(([name, m]) => [name, m.state]));
      own.set(item.plan.id, { ...(Object.keys(numbers).length ? { metrics: numbers } : {}), ...(Object.keys(states).length ? { metricStates: states } : {}) });
      if (Object.keys(numbers).length) metrics[p] = numbers;
      else delete metrics[p];
      if (Object.keys(latest).length) metricStates[p] = states;
      else delete metricStates[p];
    } else if (item.state === 'failed') results[p] = { ok: false, error: item.failure?.error ?? 'failed' };
    else if (item.state === 'blocked' && !remoteHeld(item)) results[p] = { ok: false, error: item.hold?.detail ?? 'held' };
  }
  const trouble = shown.find((i) => i.state === 'blocked' || i.state === 'failed' || i.state === 'outcome-unknown');
  const error = trouble ? (trouble.hold?.detail ?? trouble.failure?.error ?? trouble.unknown?.detail) : undefined;
  const published = shown.filter((i) => i.published).map((i) => i.published!.publishedAt ?? i.published!.observedAt);
  const destinations: PostDestination[] = shown.map((i) => ({
    id: i.plan.id,
    platform: i.plan.platform,
    profileId: i.plan.profileId,
    ...((i.binding?.destinationId ?? i.plan.destinationId) ? { destinationId: i.binding?.destinationId ?? i.plan.destinationId } : {}),
    ...(i.binding?.handle ? { handle: i.binding.handle } : {}),
    ...(i.binding?.uploadPostProfile ? { uploadPostProfile: i.binding.uploadPostProfile } : {}),
    ...(i.binding?.accountId ? { accountId: i.binding.accountId } : {}),
    ...(i.plan.scheduledAt ? { scheduledAt: i.plan.scheduledAt } : {}),
    ...(i.published?.url ? { url: i.published.url } : {}),
    ...own.get(i.plan.id),
    state: i.state,
    ...(i.state === 'blocked' && i.hold ? { reason: i.hold.reason } : {}),
    ...((i.hold?.detail ?? i.failure?.error ?? i.unknown?.detail) ? { detail: i.hold?.detail ?? i.failure?.error ?? i.unknown?.detail } : {}),
    ...(i.hold?.action ? { action: i.hold.action } : {}),
  }));
  const [sessionId, ...rest] = newest.plan.key.split('/');
  return {
    key: newest.plan.key,
    ...((newest.plan.channel ?? newest.plan.profileId) ? { channel: newest.plan.channel ?? newest.plan.profileId } : {}),
    profile: newest.plan.profileId,
    sessionId: sessionId!,
    editId: rest.join('/'),
    title: newest.plan.title,
    status,
    platforms: [...new Set(shown.map((i) => i.plan.platform as Platform))],
    captions: { caption: newest.plan.metadata.caption, youtubeTitle: newest.plan.metadata.title, youtubeDescription: newest.plan.metadata.description },
    ...(newest.plan.scheduledAt ? { at: newest.plan.scheduledAt, timezone: newest.plan.timezone, ...(newest.plan.localTime ? { localTime: newest.plan.localTime } : {}) } : {}),
    ...(newest.provider?.jobId ? { jobId: newest.provider.jobId } : {}),
    ...((newest.provider?.requestId ?? newest.submission?.clientRequestId) ? { requestId: newest.provider?.requestId ?? newest.submission!.clientRequestId! } : {}),
    results,
    ...(error && status !== 'posted' ? { error } : {}),
    ...(status === 'posted' && published.length ? { postedAt: published.sort().reverse()[0] } : {}),
    ...(Object.keys(metrics).length ? { metrics } : {}),
    ...(Object.keys(metricStates).length ? { metricStates } : {}),
    ...(newest.plan.auto ? { auto: true, autoAt: newest.plan.approval.at } : {}),
    ...(newest.plan.asset.kind === 'episode' ? { episode: true } : {}),
    ...(newest.plan.test ? { test: true } : {}),
    destinations,
    updatedAt: shown.map((i) => i.updatedAt).sort().reverse()[0]!,
  };
}

/**
 * Every Short's post: from the outbox where it has items, else the decision kept in the old posts file
 * (a Skip, or a record the outbox never took over).
 */
export function projectPosts(items: OutboxItem[], decisions: Record<string, Post>, snapshots: Map<string, MetricSnapshot[]>, now: number): Post[] {
  const byKey = new Map<string, OutboxItem[]>();
  for (const item of items) byKey.set(item.plan.key, [...(byKey.get(item.plan.key) ?? []), item]);
  const posts = new Map<string, Post>();
  for (const [key, mine] of byKey) {
    const post = postOf(mine, snapshots, now);
    if (post) posts.set(key, post);
  }
  for (const [key, decision] of Object.entries(decisions)) {
    if (posts.has(key) || !decision?.key) continue;
    // A record the outbox carried over speaks through the outbox; once all of its items are taken back, only a Skip is left to show.
    if (byKey.has(key) && decision.status !== 'skipped') continue;
    posts.set(key, decision);
  }
  return [...posts.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
