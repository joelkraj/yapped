import { createHash } from 'node:crypto';
import type { HoldReason, OutboxItem, OutboxState, PublishedPost } from '@yapped/shared';
import type { PostingSettings, UploadIds } from '../posting.js';
import { fingerprint as hashFile } from './assets.js';
import { Outbox, TransitionRefused } from './outbox.js';
import type { Profiles } from './profiles.js';
import { backoffMs, cancelJob, lookup, type Lookup, type LookupAsk, type PlatformEvidence, type UploadOutcome } from './provider.js';

/**
 * Sending outbox items, and finding out what happened to the ones whose answer was lost.
 *
 * Before an item is claimed it is checked against the world as it is now: the destination still has the
 * account it was approved for, and the file still has the bytes that were approved. The claim writes the
 * ids the request will carry; only then is the request made. Its answer moves the item to the state the
 * answer proves, and no further.
 *
 * Nothing here retries blindly. A rate limit waits as long as the provider asked. A refused API key stops
 * all sending until someone looks, instead of trying every item in turn. A lost answer is looked up first
 * (status, history, scheduled posts); only inside the provider's idempotency window, where the same key
 * replays the original job, is the same request sent again. Past the window the item stays "outcome
 * unknown" until someone checks: it is never sent under fresh ids to get out of not knowing.
 */

const HOUR = 3_600_000;

export type UploadFn = (
  post: { platforms: string[]; captions: { caption: string; youtubeTitle: string; youtubeDescription: string }; at?: string; test?: boolean },
  file: string,
  s: PostingSettings,
  ids: UploadIds,
  doFetch: typeof fetch,
  thumbnail?: string,
  signal?: AbortSignal,
) => Promise<UploadOutcome>;

export interface DispatchDeps {
  doFetch: typeof fetch;
  apiKey?: string;
  profiles: Profiles;
  upload: UploadFn;
  /** The file behind a path kept in a plan, which is relative to the projects folder. */
  fileOf: (rel: string) => string;
  fingerprint?: (file: string) => Promise<{ sha256: string; bytes: number }>;
  uploadTimeoutMs?: number;
  readTimeoutMs?: number;
}

/** The states the reconciler asks after. */
export const CHECKABLE: OutboxState[] = ['outcome-unknown', 'processing', 'remotely-scheduled', 'cancel-requested'];

const iso = (ms: number) => new Date(ms).toISOString();

/** Whatever moved an item while we were waiting, the record wins: return it as it is now. */
async function current(outbox: Outbox, id: string, err: unknown) {
  if (err instanceof TransitionRefused) return outbox.get(id);
  throw err;
}

/** Close the attempt that was waiting for an answer. */
function finish(item: OutboxItem, at: string, kind: 'upload' | 'cancel', fields: Partial<OutboxItem['attempts'][number]>) {
  const open = [...item.attempts].reverse().find((a) => a.kind === kind && a.outcome === 'pending');
  if (open) Object.assign(open, fields, { finishedAt: at });
  if (kind === 'upload') delete item.claim;
}

function publishedFrom(item: OutboxItem, ev: Extract<PlatformEvidence, { kind: 'published' }>, at: string, evidence: PublishedPost['evidence']): PublishedPost {
  const b = item.binding;
  return {
    intentId: item.plan.id,
    platform: item.plan.platform,
    ...(b?.destinationId ? { destinationId: b.destinationId } : {}),
    ...(b?.accountId ? { accountId: b.accountId } : {}),
    ...(b?.handle ? { handle: b.handle } : {}),
    ...(ev.postId ? { platformPostId: ev.postId } : {}),
    ...(ev.url ? { url: ev.url } : {}),
    ...(ev.publishedAt ? { publishedAt: ev.publishedAt } : {}),
    observedAt: at,
    evidence,
  };
}

/** Why an item may not be sent as approved, checked just before it is claimed. */
async function bindingProblem(item: OutboxItem, deps: DispatchDeps): Promise<{ reason: HoldReason; detail: string; action: string } | null> {
  const b = item.binding;
  if (!b) return { reason: 'unknown-profile', detail: 'It is not bound to any account.', action: 'Pick the profile it should go to.' };
  const destination = b.destinationId ? await deps.profiles.destination(b.destinationId) : undefined;
  if (!destination) return { reason: 'no-destination', detail: `Its destination (${b.destinationId ?? 'none'}) no longer exists.`, action: 'Set the destination up again, or approve it for another one.' };
  const changed =
    destination.uploadPostProfile !== b.uploadPostProfile ||
    (!!b.accountId && !!destination.accountId && destination.accountId !== b.accountId) ||
    (!!destination.replaced && Date.parse(destination.replaced.at) > Date.parse(b.boundAt));
  if (changed)
    return {
      reason: 'account-changed',
      detail: `A different account is now behind ${destination.platform} on this profile than when it was approved.`,
      action: 'Check the account, then approve it again for the account that is there now.',
    };
  if (destination.health.state === 'unconfigured') return { reason: 'no-destination', detail: `${destination.platform} is no longer set up on this profile.`, action: 'Set it up again, or approve it for another destination.' };
  if (destination.health.state === 'disconnected' || destination.health.state === 'reauth-required')
    return {
      reason: 'disconnected',
      detail: destination.health.state === 'reauth-required' ? `The ${destination.platform} account needs signing in again on Upload-Post.` : `Upload-Post no longer has the ${destination.platform} account connected under ${destination.uploadPostProfile}.`,
      action: 'Reconnect the account on Upload-Post, run discovery again, then try again.',
    };
  const { asset } = item.plan;
  if (asset.sha256) {
    const now = await (deps.fingerprint ?? hashFile)(deps.fileOf(asset.path!)).catch(() => null);
    if (!now) return { reason: 'media-changed', detail: 'The approved video file is gone.', action: 'Render it again and approve the new version.' };
    if (now.sha256 !== asset.sha256) return { reason: 'media-changed', detail: 'The video was rendered again after it was approved, so it is not the version that was approved.', action: 'Look at the new version and approve it.' };
  }
  return null;
}

/** A short hash that tells one key from another without keeping the key. */
export const keyTag = (apiKey: string) => createHash('sha256').update(apiKey).digest('hex').slice(0, 12);

/**
 * A refused key blocks everything until someone acts. If the key in use now is not the one that was
 * refused (the .env was fixed and the engine restarted), the block is lifted: the next request is the
 * check, and one more refusal blocks again after a single request.
 */
export async function liftIfKeyChanged(outbox: Outbox, apiKey: string | undefined): Promise<void> {
  if (!apiKey) return;
  const blocked = (await outbox.control()).authBlocked;
  if (blocked?.keyTag && blocked.keyTag !== keyTag(apiKey)) await outbox.clearAuth();
}

/** Lift a refused-key block on a person's word that the key is fixed, and let the items it held go again. */
export async function keyFixed(outbox: Outbox): Promise<OutboxItem[]> {
  await outbox.clearAuth();
  const { items } = await outbox.list();
  const released: OutboxItem[] = [];
  for (const i of items.filter((x) => x.state === 'blocked' && x.hold?.reason === 'auth'))
    released.push(await outbox.retry(i.plan.id, 'The creator said the API key is fixed.').catch((err) => current(outbox, i.plan.id, err).then((x) => x ?? i)));
  return released;
}

/**
 * Why an item may not go to Upload-Post as approved right now. Checked before the first send and before
 * any resend of a lost answer alike: a resend uploads whatever file is on disk now, under the old key.
 */
async function sendProblem(item: OutboxItem, deps: DispatchDeps, now: number): Promise<{ reason: HoldReason; detail: string; action: string } | null> {
  const problem = await bindingProblem(item, deps);
  if (problem) return problem;
  // A time that passed while it waited is not quietly turned into "now".
  if (item.plan.scheduledAt && Date.parse(item.plan.scheduledAt) < now + 60_000)
    return {
      reason: 'missed-schedule',
      detail: `Its time (${item.plan.localTime ?? item.plan.scheduledAt}) passed before it could be handed to Upload-Post.`,
      action: 'Approve it again for a new time, or post it now.',
    };
  return null;
}

async function holdReady(outbox: Outbox, id: string, reason: HoldReason, detail: string, action: string) {
  return outbox.hold(id, reason, detail, action, ['ready']).catch((err) => current(outbox, id, err));
}

/** Send one ready item, if it may be sent now. */
export async function dispatchOne(outbox: Outbox, id: string, deps: DispatchDeps): Promise<OutboxItem | undefined> {
  const item = await outbox.get(id);
  if (!item || item.state !== 'ready') return item;
  const now = outbox.now();
  if (Outbox.stopped(await outbox.control(), now)) return item;
  if (item.nextAttemptAt && Date.parse(item.nextAttemptAt) > now) return item;
  if (!deps.apiKey) return holdReady(outbox, id, 'unconfigured', 'Posting is not set up: there is no Upload-Post API key.', 'Add UPLOAD_POST_API_KEY to the .env file, then try again.');
  const problem = await sendProblem(item, deps, now);
  if (problem) return holdReady(outbox, id, problem.reason, problem.detail, problem.action);
  const claimed = await outbox.claim(id);
  if (!claimed) return outbox.get(id);
  return send(outbox, claimed, deps);
}

const UNKNOWN_SEND = 'The request may have reached Upload-Post, but no answer came back. It is looked up before anything is sent again.';

/** Make the request a claimed item was claimed for, and record what its answer proves. */
async function send(outbox: Outbox, item: OutboxItem, deps: DispatchDeps): Promise<OutboxItem | undefined> {
  const { plan } = item;
  const ids = item.submission!;
  const id = plan.id;
  let reply: UploadOutcome;
  try {
    reply = await deps.upload(
      {
        platforms: [plan.platform],
        captions: { caption: plan.metadata.caption, youtubeTitle: plan.metadata.title, youtubeDescription: plan.metadata.description },
        ...(plan.scheduledAt ? { at: plan.scheduledAt } : {}),
        ...(plan.test ? { test: true } : {}),
      },
      deps.fileOf(plan.asset.path!),
      { apiKey: deps.apiKey, profile: item.binding!.uploadPostProfile, platforms: [], times: [], tiktokPrivacy: plan.metadata.extras?.tiktokPrivacy },
      { idempotencyKey: ids.idempotencyKey, clientRequestId: ids.clientRequestId, externalId: ids.externalId },
      deps.doFetch,
      plan.asset.thumbnail ? deps.fileOf(plan.asset.thumbnail) : undefined,
      AbortSignal.timeout(deps.uploadTimeoutMs ?? 15 * 60_000),
    );
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const now = outbox.now();
    return settle(outbox, id, 'outcome-unknown', UNKNOWN_SEND, (i, at) => {
      finish(i, at, 'upload', { outcome: 'transport-error', error });
      i.unknown = { since: at, detail: `${UNKNOWN_SEND} (${error})` };
      i.nextCheckAt = iso(now + 30_000);
    });
  }

  const now = outbox.now();
  if (reply.exhausted && reply.waitMs) await outbox.waitUntil(now + reply.waitMs);
  const record = (i: OutboxItem, at: string, outcome: OutboxItem['attempts'][number]['outcome']) => {
    finish(i, at, 'upload', {
      outcome,
      httpStatus: reply.httpStatus,
      receipt: reply.receipt,
      ...(reply.jobId ? { providerJobId: reply.jobId } : {}),
      ...(reply.providerRequestId ? { providerRequestId: reply.providerRequestId } : {}),
      ...(reply.error ? { error: reply.error } : {}),
    });
    if (reply.jobId || reply.providerRequestId)
      i.provider = { ...i.provider, ...(reply.jobId ? { jobId: reply.jobId } : {}), ...(reply.providerRequestId ? { requestId: reply.providerRequestId, requestIdOrigin: 'provider' as const } : {}) };
  };
  switch (reply.status) {
    case 'published':
      return settle(outbox, id, 'published', 'Upload-Post says it is published.', (i, at) => {
        record(i, at, 'published');
        i.published = publishedFrom(i, reply.evidence as Extract<PlatformEvidence, { kind: 'published' }>, at, 'upload-reply');
      });
    case 'scheduled':
      return settle(outbox, id, 'remotely-scheduled', 'Handed to Upload-Post, which now holds it for its time.', (i, at) => {
        record(i, at, 'scheduled');
        i.nextCheckAt = iso(Date.parse(plan.scheduledAt ?? at) + 5 * 60_000);
      });
    case 'processing':
      return settle(outbox, id, 'processing', 'Upload-Post accepted it and is working on it.', (i, at) => {
        record(i, at, 'accepted');
        i.checks = 0;
        i.nextCheckAt = iso(now + 60_000);
      });
    case 'failed':
      return settle(outbox, id, 'failed', `Upload-Post did not post it: ${reply.error}`, (i, at) => {
        record(i, at, 'failed');
        i.failure = { error: reply.error ?? 'failed', definite: true, at };
      });
    case 'unknown':
    case 'server-error':
      return settle(outbox, id, 'outcome-unknown', reply.error ?? UNKNOWN_SEND, (i, at) => {
        record(i, at, reply.status === 'unknown' ? 'empty' : 'server-error');
        i.unknown = { since: at, detail: `${reply.error ?? 'No answer.'} It is looked up before anything is sent again.` };
        i.nextCheckAt = iso(now + 30_000);
      });
    case 'auth':
      // One refused key stops everything: every other item would only be refused the same way.
      await outbox.blockAuth(reply.error ?? 'Upload-Post refused the API key.', keyTag(deps.apiKey!));
      return settle(outbox, id, 'blocked', 'Upload-Post refused the API key.', (i, at) => {
        record(i, at, 'auth');
        i.hold = { reason: 'auth', detail: `Upload-Post refused the API key: ${reply.error}`, action: 'Check UPLOAD_POST_API_KEY in the .env file, then let sending go again.', since: at };
      });
    case 'refused':
      return settle(outbox, id, 'blocked', `Upload-Post refused it: ${reply.error}`, (i, at) => {
        record(i, at, 'refused');
        i.hold = { reason: 'refused', detail: `Upload-Post refused it: ${reply.error}`, action: 'Fix what it says (the account or the plan), then try again.', since: at };
      });
    case 'rate-limited': {
      const tries = item.attempts.filter((a) => a.n === ids.n && a.outcome === 'rate-limited').length + 1;
      const wait = reply.waitMs ?? backoffMs(tries, 60_000, HOUR);
      await outbox.waitUntil(now + wait);
      return settle(outbox, id, 'ready', 'Upload-Post asked us to slow down; it goes again after the wait, under the same ids.', (i, at) => {
        record(i, at, 'rate-limited');
        i.nextAttemptAt = iso(now + wait);
      });
    }
  }
}

/**
 * Record an answer for a claimed item. If the reconciler took the item over meanwhile (the request took
 * longer than the claim), the answer is still evidence, and is applied over its "outcome unknown".
 */
async function settle(outbox: Outbox, id: string, to: OutboxState, why: string, patch: (item: OutboxItem, at: string) => void) {
  try {
    return await outbox.transition(id, to, why, { from: ['submitting'], patch });
  } catch (err) {
    if (!(err instanceof TransitionRefused) || to === 'ready' || to === 'blocked') return current(outbox, id, err);
    return outbox.transition(id, to, why, { from: ['outcome-unknown'], patch }).catch((again) => current(outbox, id, again));
  }
}

function askFor(item: OutboxItem): LookupAsk {
  const unique = (values: (string | null | undefined)[]) => [...new Set(values.filter((v): v is string => !!v))];
  return {
    platform: item.plan.platform,
    ...((item.provider?.jobId ?? item.hold?.remoteJobId) ? { jobId: item.provider?.jobId ?? item.hold?.remoteJobId } : {}),
    requestIds: unique([item.submission?.clientRequestId, item.provider?.requestId]),
    externalIds: unique([item.submission?.externalId, item.plan.origin === 'legacy' ? item.plan.key : undefined]),
    ...(item.binding?.uploadPostProfile ? { uploadPostProfile: item.binding.uploadPostProfile } : {}),
    ...(item.plan.scheduledAt ? { scheduledAt: item.plan.scheduledAt } : {}),
    caption: item.plan.metadata.caption,
  };
}

/**
 * Find out what became of an item whose fate is open: a lost answer, a job still working, a schedule
 * whose time has come, a cancel not yet confirmed, or a send whose sender stopped (a crash or restart
 * while it was in flight). Waits out its own backoff unless forced.
 */
export async function reconcileOne(outbox: Outbox, id: string, deps: DispatchDeps, opts: { force?: boolean } = {}): Promise<OutboxItem | undefined> {
  let item = await outbox.get(id);
  if (!item) return item;
  const now = outbox.now();
  if (item.state === 'submitting') {
    if (!outbox.claimLapsed(item, now)) return item;
    item = await outbox
      .transition(id, 'outcome-unknown', 'The sender stopped before it wrote down an answer.', {
        from: ['submitting'],
        patch: (i, at) => {
          finish(i, at, 'upload', { outcome: 'transport-error', error: 'No answer was recorded: this computer stopped while sending it.' });
          i.unknown = { since: at, detail: 'This computer stopped while sending it, before it wrote down the answer. It is looked up before anything is sent again.' };
          delete i.nextCheckAt;
        },
      })
      .catch((err) => current(outbox, id, err));
    if (!item) return item;
  }
  const remoteHold = item.state === 'blocked' && !!item.hold?.remoteJobId;
  if (!CHECKABLE.includes(item.state) && !remoteHold) return item;
  if (!opts.force && item.nextCheckAt && Date.parse(item.nextCheckAt) > now) return item;
  if (!deps.apiKey) return item;
  const control = await outbox.control();
  if (control.authBlocked || (control.notBefore && Date.parse(control.notBefore) > now)) return item;
  const found = await lookup(askFor(item), deps.apiKey, deps.doFetch, { now, ...(deps.readTimeoutMs ? { timeoutMs: deps.readTimeoutMs } : {}) });
  return applyLookup(outbox, item, found, deps);
}

async function applyLookup(outbox: Outbox, item: OutboxItem, found: Lookup, deps: DispatchDeps): Promise<OutboxItem | undefined> {
  const id = item.plan.id;
  const now = outbox.now();
  const from = [item.state];
  const learn = (i: OutboxItem) => {
    if (found.jobId || found.providerRequestId)
      i.provider = { ...i.provider, ...(found.jobId ? { jobId: found.jobId } : {}), ...(found.providerRequestId ? { requestId: found.providerRequestId, requestIdOrigin: 'provider' as const } : {}) };
    i.checks += 1;
  };
  const go = (to: OutboxState, why: string, patch?: (i: OutboxItem, at: string) => void) =>
    outbox
      .transition(id, to, why, {
        from,
        patch: (i, at) => {
          learn(i);
          patch?.(i, at);
        },
      })
      .catch((err) => current(outbox, id, err));
  const later = (detail?: string, cap = 30 * 60_000, earliest = 0) =>
    outbox.touch(id, (i) => {
      learn(i);
      i.nextCheckAt = iso(Math.max(earliest, now + backoffMs(i.checks, 60_000, cap)));
      if (detail && i.unknown) i.unknown.detail = detail;
    });

  if (found.problem === 'auth') {
    await outbox.blockAuth('Upload-Post refused the API key while checking on a post.', keyTag(deps.apiKey!));
    return outbox.get(id);
  }
  if (found.problem === 'rate-limited') {
    await outbox.waitUntil(now + (found.waitMs ?? 60_000));
    return later();
  }
  const ev = found.evidence;
  if (ev.kind === 'published')
    return go('published', 'Upload-Post shows it published.', (i, at) => {
      i.published = publishedFrom(i, ev, at, found.job ? 'status' : 'history');
      delete i.unknown;
      delete i.nextCheckAt;
    });
  if (ev.kind === 'failed')
    return go('failed', `Upload-Post did not post it: ${ev.error}`, (i, at) => {
      i.failure = { error: ev.error, definite: true, at };
      delete i.unknown;
      delete i.nextCheckAt;
    });
  if (found.job === 'cancelled') return go('cancelled', 'Upload-Post shows the job cancelled.', (i) => delete i.nextCheckAt);
  const remoteHold = item.state === 'blocked';
  const dueAt = item.plan.scheduledAt ? Date.parse(item.plan.scheduledAt) + 5 * 60_000 : 0;
  if (found.inSchedule || found.job === 'scheduled') {
    if (item.state === 'remotely-scheduled' || remoteHold) return later(undefined, 6 * HOUR, dueAt);
    return go('remotely-scheduled', item.state === 'cancel-requested' ? 'The cancel did not take: Upload-Post still has it scheduled.' : 'Upload-Post has it scheduled.', (i) => {
      delete i.unknown;
      i.nextCheckAt = iso(Math.max(dueAt, now + 60_000));
    });
  }
  if (ev.kind === 'pending' || found.job === 'processing') {
    if (item.state === 'processing') return later();
    return go('processing', 'Upload-Post is working on it.', (i) => {
      delete i.unknown;
      i.nextCheckAt = iso(now + 60_000);
    });
  }
  if (found.job === 'completed') {
    // Finished, yet nothing about this platform: that is not a post.
    const detail = `Upload-Post finished the job but said nothing about ${item.plan.platform}.`;
    if (item.state === 'outcome-unknown') return later(detail, 6 * HOUR);
    return go('outcome-unknown', detail, (i, at) => {
      i.unknown = { since: at, detail };
      i.nextCheckAt = iso(now + 5 * 60_000);
    });
  }
  // Part of the lookup failed: finding nothing proves nothing.
  if (!found.complete) return later();

  // Nothing anywhere.
  switch (item.state) {
    case 'outcome-unknown': {
      if (outbox.canResend(item, now)) {
        // The same key with different bytes, a different account or a time already gone is not a replay of
        // what was approved. It stays unknown, saying why, and is never sent like that.
        const problem = await sendProblem(item, deps, now);
        if (problem) return later(`Upload-Post shows no trace of it, and it is not sent again: ${problem.detail} ${problem.action}`, 6 * HOUR);
        const again = await outbox.resend(id, 'No trace at Upload-Post inside its 24-hour window: sent again under the same key, which replays the original job if there was one.');
        return again ? send(outbox, again, deps) : outbox.get(id);
      }
      const detail =
        item.plan.origin === 'legacy'
          ? 'A post from before the outbox that Upload-Post shows no trace of. It is never sent again by itself.'
          : item.cancelAskedAt
            ? 'Its cancel was never confirmed, and Upload-Post shows no trace of it. It is never sent again by itself.'
            : 'Upload-Post shows no trace of it, and the 24-hour window in which it could safely be sent again has passed. Check the account; it stays here until someone decides.';
      return later(detail, 6 * HOUR);
    }
    case 'processing':
    case 'remotely-scheduled':
      return go('outcome-unknown', 'Upload-Post no longer shows the job, and shows no post.', (i, at) => {
        i.unknown = { since: at, detail: 'Upload-Post no longer shows the job, and shows no post. Someone may have removed it there; it is checked again later.' };
        i.nextCheckAt = iso(now + 10 * 60_000);
      });
    case 'cancel-requested':
      if (item.plan.scheduledAt && now > Date.parse(item.plan.scheduledAt) + HOUR) return go('cancelled', 'An hour past its time, Upload-Post shows neither the schedule nor a post.', (i) => delete i.nextCheckAt);
      return later(undefined, 30 * 60_000);
    default:
      return later(undefined, 6 * HOUR);
  }
}

/** Take back an item: locally if it was never handed over, else by asking Upload-Post to drop the schedule, and then believing only what it says. */
export async function cancelOne(outbox: Outbox, id: string, deps: DispatchDeps): Promise<OutboxItem | undefined> {
  const item = await outbox.get(id);
  if (!item) return item;
  const remoteJob = item.provider?.jobId ?? item.hold?.remoteJobId;
  if (item.state === 'ready' || item.state === 'draft' || item.state === 'failed' || (item.state === 'blocked' && !item.hold?.remoteJobId))
    return outbox.transition(id, 'cancelled', 'Taken back before Upload-Post had it.', { from: [item.state] }).catch((err) => current(outbox, id, err));
  if ((item.state !== 'remotely-scheduled' && item.state !== 'blocked') || !remoteJob || !deps.apiKey) return item;
  // The cancel is written down before it is asked for, so a crash in between still says a cancel was asked.
  await outbox.transition(id, 'cancel-requested', 'Cancel asked for.', {
    from: [item.state],
    patch: (i, at) => {
      i.cancelAskedAt ??= at;
      i.attempts.push({ n: i.submission?.n ?? 0, kind: 'cancel', idempotencyKey: i.submission?.idempotencyKey ?? '', clientRequestId: i.submission?.clientRequestId ?? null, startedAt: at, providerJobId: remoteJob, outcome: 'pending' });
    },
  });
  const got = await cancelJob(remoteJob, deps.apiKey, deps.doFetch, deps.readTimeoutMs);
  const note = (outcome: OutboxItem['attempts'][number]['outcome']) => (i: OutboxItem, at: string) =>
    finish(i, at, 'cancel', { outcome, ...(got.httpStatus ? { httpStatus: got.httpStatus } : {}), ...(got.receipt ? { receipt: got.receipt } : {}), ...(got.error ? { error: got.error } : {}) });
  switch (got.status) {
    case 'cancelled':
      return outbox.transition(id, 'cancelled', 'Upload-Post cancelled it.', { from: ['cancel-requested'], patch: note('cancelled') }).catch((err) => current(outbox, id, err));
    case 'gone':
      // It no longer has it: that is either a cancel or a post that already went out. Look before saying which.
      await outbox.touch(id, note('not-found'));
      return reconcileOne(outbox, id, deps, { force: true });
    case 'refused':
      return outbox.transition(id, 'remotely-scheduled', `Upload-Post would not cancel it: ${got.error}`, { from: ['cancel-requested'], patch: note('refused') }).catch((err) => current(outbox, id, err));
    case 'auth':
      await outbox.blockAuth(got.error ?? 'Upload-Post refused the API key.', keyTag(deps.apiKey));
      return outbox.touch(id, note('auth'));
    case 'unreachable': {
      const now = outbox.now();
      return outbox.touch(id, (i, at) => {
        note('transport-error')(i, at);
        i.nextCheckAt = iso(now + 60_000);
      });
    }
  }
}

/** Hold the work bound to a destination whose account was replaced. A schedule Upload-Post already holds is shown as still live there. */
export async function holdForAccount(outbox: Outbox, destinationId: string): Promise<OutboxItem[]> {
  const { items } = await outbox.list();
  const held: OutboxItem[] = [];
  for (const item of items.filter((i) => i.binding?.destinationId === destinationId)) {
    const detail = 'A different account is now behind this destination than when it was approved.';
    if (item.state === 'ready' || item.state === 'draft')
      held.push((await outbox.hold(item.plan.id, 'account-changed', detail, 'Check the account, then approve it again for the account that is there now.', [item.state]).catch((err) => current(outbox, item.plan.id, err)))!);
    else if (item.state === 'remotely-scheduled')
      held.push(
        (await outbox
          .hold(item.plan.id, 'account-changed', `${detail} Upload-Post still holds its schedule and would post it to whatever account is connected then.`, 'Cancel the schedule, or confirm the new account.', ['remotely-scheduled'], item.provider?.jobId)
          .catch((err) => current(outbox, item.plan.id, err)))!,
      );
  }
  return held;
}

/** One round of the outbox's background work: look after open items, then send what is ready. Bounded, one request at a time. */
export async function tick(outbox: Outbox, deps: DispatchDeps, limit = 10): Promise<void> {
  await liftIfKeyChanged(outbox, deps.apiKey);
  const { items } = await outbox.list();
  const now = outbox.now();
  const open = items
    .filter(
      (i) =>
        (i.state === 'submitting' && outbox.claimLapsed(i, now)) ||
        ((CHECKABLE.includes(i.state) || (i.state === 'blocked' && i.hold?.remoteJobId)) && (!i.nextCheckAt || Date.parse(i.nextCheckAt) <= now)),
    )
    .sort((a, b) => (a.nextCheckAt ?? '').localeCompare(b.nextCheckAt ?? ''))
    .slice(0, limit);
  for (const item of open) await reconcileOne(outbox, item.plan.id, deps).catch(() => undefined);
  const ready = items.filter((i) => i.state === 'ready' && (!i.nextAttemptAt || Date.parse(i.nextAttemptAt) <= now)).slice(0, limit);
  for (const item of ready) await dispatchOne(outbox, item.plan.id, deps).catch(() => undefined);
}
