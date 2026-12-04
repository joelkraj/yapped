import fsp from 'node:fs/promises';
import type { ContentKind, MetricSnapshot, OutboxItem, OutboxState, PublicationPlan, PublishedPost, PublishPlatform } from '@yapped/shared';
import type { Metrics, Post } from '../posting.js';
import { type Outbox, sha256 } from './outbox.js';
import { isPlatform } from './profiles.js';
import { appendSnapshots, MEANINGS } from './metrics.js';

/**
 * Carrying the posts made before the outbox into it, without sending anything.
 *
 * Every record keeps what it had: its Upload-Post job id, its request id (whose origin, ours or the
 * provider's, was never recorded, so it is marked unknown), the Idempotency-Key it was sent with (rebuilt
 * exactly as it was made: `yapped-<key>-<at or now>`), its per-platform results and links, and its numbers
 * as a first snapshot. Each platform becomes its own item, in the state its own evidence supports:
 *
 * - a platform with a successful result is published;
 * - a platform with a failed result is failed (and, being old, is only ever retried by a person);
 * - a platform that was asked for but has no result, a post still "posting", and a failure that lost its
 *   ids are all "outcome unknown", to be reconciled through Upload-Post's records, never resent;
 * - a scheduled post with a job id is remotely scheduled: Upload-Post owns its timer.
 *
 * None of them is ever "ready", so the dispatcher never sends one. Which account each went to was never
 * written down, so their account binding stays unknown. Skipped Shorts are an editorial decision, not
 * outbox work, and stay where they are. A posts file that cannot be read stops the migration rather than
 * being taken as empty.
 */

export const legacyItemId = (key: string, platform: string) => `lg-${sha256(`${key}|${platform}`).slice(0, 24)}`;

export interface LegacyResult {
  migrated: number;
  kept: number;
  skipped: number;
}

export async function migrateLegacyPosts(outbox: Outbox, file: string, opts: { timezone: string }): Promise<LegacyResult> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { migrated: 0, kept: 0, skipped: 0 };
    throw err;
  }
  let posts: Record<string, Post>;
  try {
    posts = JSON.parse(text) as Record<string, Post>;
  } catch (err) {
    throw new Error(`The old posts file (${file}) cannot be read, so publishing is stopped until it is fixed: ${err instanceof Error ? err.message : err}`);
  }
  const digest = sha256(text).slice(0, 16);
  const control = await outbox.control();
  const marker = `legacy-posts-${digest}`;
  if (control.migrations[marker]) return { migrated: 0, kept: 0, skipped: 0 };

  // A copy of the file exactly as it was migrated, beside the records made from it.
  await outbox.store.update(`legacy/posts-${digest}.json`, (had) => (had ? undefined : posts));

  const result: LegacyResult = { migrated: 0, kept: 0, skipped: 0 };
  for (const post of Object.values(posts)) {
    if (!post?.key || post.status === 'skipped') {
      result.skipped += 1;
      continue;
    }
    for (const name of post.platforms ?? []) {
      if (!isPlatform(name)) continue;
      const item = legacyItem(post, name, opts.timezone);
      const made = await outbox.atomically(async (tx) => {
        if (await tx.get(item.plan.id)) return false;
        await tx.put(item);
        return true;
      });
      if (made) {
        result.migrated += 1;
        const metrics = post.metrics?.[name as keyof NonNullable<Post['metrics']>];
        if (post.metricsAt && post.status === 'posted') await appendSnapshots(outbox.store, item.plan.id, legacySnapshots(item, metrics, post.metricsAt));
      } else result.kept += 1;
    }
  }
  await outbox.atomically(async (tx) => {
    const now = await tx.control();
    now.migrations[marker] = { at: tx.at, detail: `${result.migrated} destinations carried over from ${Object.keys(posts).length} old posts; nothing sent.` };
    await tx.putControl(now);
  });
  return result;
}

function legacyItem(post: Post, platform: PublishPlatform, timezone: string): OutboxItem {
  const at = post.updatedAt ?? new Date(0).toISOString();
  const result = post.results?.[platform as keyof NonNullable<Post['results']>];
  const metadata = { title: post.captions?.youtubeTitle ?? post.title, caption: post.captions?.caption ?? post.title, description: post.captions?.youtubeDescription ?? '' };
  const metadataRevision = `md-${sha256(JSON.stringify(metadata)).slice(0, 16)}`;
  const id = legacyItemId(post.key, platform);
  const plan: PublicationPlan = {
    v: 1,
    id,
    key: post.key,
    title: post.title,
    ...(post.channel ? { channel: post.channel } : {}),
    // Old posts were made for a channel; the profile migrated from that channel carries its id.
    profileId: post.channel ?? 'main',
    platform,
    asset: { id: 'legacy', sha256: null, kind: (post.episode ? 'episode' : 'moment') as ContentKind },
    metadata,
    metadataRevision,
    visibility: post.test ? 'private' : 'public',
    ...(post.at ? { scheduledAt: post.at } : {}),
    timezone,
    approval: { by: post.auto ? 'rule' : 'legacy', ...(post.auto ? { ruleId: 'autopilot' } : {}), at: post.autoAt ?? at, assetSha256: null, metadataRevision },
    repeat: 0,
    ...(post.test ? { test: true } : {}),
    ...(post.auto ? { auto: true } : {}),
    origin: 'legacy',
    createdAt: at,
  };
  let state: OutboxState;
  let published: PublishedPost | undefined;
  let failure: OutboxItem['failure'];
  let unknown: OutboxItem['unknown'];
  if (result?.ok) {
    state = 'published';
    // The old record kept when it was seen to be out, not when the platform published it.
    published = { intentId: id, platform, ...(result.url ? { url: result.url } : {}), observedAt: post.postedAt ?? post.checkedAt ?? at, evidence: 'legacy' };
  } else if (result && !result.ok) {
    state = 'failed';
    failure = { error: result.error ?? post.error ?? 'failed', definite: true, at };
  } else if (post.status === 'scheduled' && post.jobId) {
    state = 'remotely-scheduled';
  } else {
    state = 'outcome-unknown';
    unknown = {
      since: at,
      detail:
        post.status === 'failed'
          ? 'An old post recorded as failed with no result for this platform: its ids may have been lost, so it is looked up, never resent.'
          : 'An old post whose result for this platform was never recorded: it is looked up, never resent.',
    };
  }
  return {
    v: 1,
    plan,
    binding: { profileId: plan.profileId, platform, origin: 'legacy-unknown', boundAt: at },
    submission: { n: 1, idempotencyKey: `yapped-${post.key}-${post.at ?? 'now'}`, clientRequestId: null, externalId: post.key, ...(post.updatedAt ? { firstSentAt: post.updatedAt } : {}), writtenAt: at },
    state,
    rev: 1,
    ...(post.jobId || post.requestId
      ? { provider: { ...(post.jobId ? { jobId: post.jobId } : {}), ...(post.requestId ? { requestId: post.requestId, requestIdOrigin: 'unknown' as const } : {}) } }
      : {}),
    attempts: [],
    ...(published ? { published } : {}),
    ...(failure ? { failure } : {}),
    ...(unknown ? { unknown } : {}),
    checks: 0,
    history: [{ at, from: null, to: state, why: `Carried over from the old posts file (it said "${post.status}").` }],
    createdAt: at,
    updatedAt: at,
  };
}

/** The old record's numbers, as they stood when it last looked. A number it did not keep is "not reported", never zero. */
function legacySnapshots(item: OutboxItem, metrics: Metrics | undefined, observedAt: string): MetricSnapshot[] {
  return Object.keys(MEANINGS).map((metric) => {
    const value: unknown = metrics?.[metric as keyof Metrics];
    const measured = typeof value === 'number' && Number.isFinite(value);
    return {
      intentId: item.plan.id,
      platform: item.plan.platform,
      metric,
      meaning: MEANINGS[metric]!,
      value: measured ? value : null,
      state: measured ? 'measured' : 'not-reported',
      source: 'legacy:posts.json',
      observedAt,
      ...(measured ? {} : { detail: 'The old record did not keep this number; why (not reported, or the read failed) was not recorded.' }),
    };
  });
}
