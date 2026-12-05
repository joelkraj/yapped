import fsp from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import type { ApprovalResult, OutboxItem, OutboxView, ProfileView, PublishPlatform, ReviewCard } from '@yapped/shared';
import { projectsDir } from '../config.js';
import { env } from '../env.js';
import type { Guard } from '../guard.js';
import { readJson, sendJson, UserError } from '../http-util.js';
import { readJsonCached } from '../json-cache.js';
import { readSkips } from '../learning/sources.js';
import { approve, skippedKeys, upload, type Platform } from '../posting.js';
import { listShorts } from '../shorts.js';
import { cancelRemote, setDispatch, stopState } from './control.js';
import { dispatchOne, keyFixed, type DispatchDeps } from './dispatch.js';
import { discover } from './discovery.js';
import { resolveProfile } from './profiles.js';
import { publishing, type Publishing } from './service.js';
import { outboxRow, profileView, reviewCard } from './views.js';

/**
 * Publishing: profiles, destinations, the review queue, approvals, the outbox, stopping and diagnostics.
 *
 * Called by the engine's server after its guard has passed the request (token, origin, phone pairing),
 * so every route here is already the studio's. Returns true when it answered the request.
 *
 * Reading never sends anything: the lists here do not look after the outbox (that is /api/posts' job), so
 * opening the Publishing tab cannot post. Only an approval sends, only a cancel asks Upload-Post to drop a
 * schedule, and only discovery reads the accounts, each on a person's tap. Stopping this computer's sending
 * and cancelling what Upload-Post holds are separate routes, because they are separate things.
 */

type Fetch = typeof fetch;

export interface RouteDeps {
  doFetch: Fetch;
  apiKey: () => string | undefined;
  now: () => number;
}

const defaults: RouteDeps = { doFetch: (...args) => fetch(...args), apiKey: () => env('UPLOAD_POST_API_KEY'), now: Date.now };

function dispatchDeps(pub: Publishing, deps: RouteDeps): DispatchDeps {
  const apiKey = deps.apiKey();
  return { doFetch: deps.doFetch, ...(apiKey ? { apiKey } : {}), profiles: pub.profiles, upload, fileOf: (rel) => path.join(projectsDir, ...rel.split('/')) };
}

export async function profileViews(pub: Publishing): Promise<ProfileView[]> {
  const [profiles, destinations] = await Promise.all([pub.profiles.list(), pub.profiles.destinations()]);
  return profiles.map((p) => profileView(p, destinations.filter((d) => d.profileId === p.id))).sort((a, b) => a.name.localeCompare(b.name));
}

export async function outboxView(pub: Publishing): Promise<OutboxView> {
  const [{ items }, summary, stop] = await Promise.all([pub.outbox.list(), pub.outbox.summary(), stopState(pub.outbox)]);
  const rows = items.map(outboxRow).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { summary, stop, rows };
}

/** Which show a session was recorded for, read strictly, the way posting reads it. */
async function showOf(sessionId: string, root: string = projectsDir): Promise<{ channel?: string; legacy: boolean }> {
  const info = await readJsonCached<{ channel?: unknown } | null>(path.join(root, sessionId, 'session.json'));
  if (info.state === 'ok') return typeof info.value?.channel === 'string' && info.value.channel ? { channel: info.value.channel, legacy: false } : { legacy: false };
  return { legacy: info.state === 'missing' };
}

/** Where the review queue reads from: the engine's projects folder unless a caller (Today, a test) names another. */
export interface ReviewFrom {
  projectsDir?: string;
  /** The Skips in the old posts file, when the caller has read them already. */
  skipped?: Set<string>;
}

/**
 * Every rendered Short with something left to decide: not skipped, and not already out or on its way
 * everywhere it could go. This is the one rule for "waiting for review": Today counts this same list.
 */
export async function reviewQueue(pub: Publishing, deps: RouteDeps, token = '', from: ReviewFrom = {}): Promise<ReviewCard[]> {
  const root = from.projectsDir ?? projectsDir;
  const [shorts, skipped, { items }, destinations] = await Promise.all([listShorts(token, root), from.skipped ?? (root === projectsDir ? skippedKeys() : readSkips(root, []).then((list) => new Set(list.map((p) => p.key)))), pub.outbox.list(), pub.profiles.destinations()]);
  const now = deps.now();
  const cards: ReviewCard[] = [];
  // One session's Shorts share its show and profile: work each out once, not once per Short.
  const shows = new Map<string, Promise<{ show: { channel?: string; legacy: boolean }; resolved: Awaited<ReturnType<typeof resolveProfile>> }>>();
  const routeOf = (sessionId: string) => {
    let known = shows.get(sessionId);
    if (!known) {
      known = showOf(sessionId, root).then(async (show) => ({ show, resolved: await resolveProfile(pub.profiles, { ...(show.channel ? { channel: show.channel } : {}), legacySession: show.legacy }) }));
      shows.set(sessionId, known);
    }
    return known;
  };
  for (const short of shorts) {
    // The session's raw preview (camera plus both voices, uncut) plays in the phone's feed but is not an
    // edit: offered here it put every recorded session on the approval list as a public post.
    if (short.kind === 'preview') continue;
    const key = `${short.sessionId}/${short.id}`;
    if (skipped.has(key)) continue;
    const { show, resolved } = await routeOf(short.sessionId);
    const last = items.filter((i) => i.plan.key === key).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const card = reviewCard({
      short: { ...short, ...(show.channel ? { channel: show.channel } : show.legacy ? { channel: 'main' } : { channel: undefined }) },
      route: 'held' in resolved ? { held: `${resolved.held.detail} ${resolved.held.action}` } : { profile: resolved.profile, destinations: destinations.filter((d) => d.profileId === resolved.profile.id) },
      items,
      ...(last ? { captions: { caption: last.plan.metadata.caption, youtubeTitle: last.plan.metadata.title, youtubeDescription: last.plan.metadata.description } } : {}),
      apiKey: !!deps.apiKey(),
      now,
    });
    const settled = card.targets.length > 0 && card.targets.every((t) => t.existing && t.existing !== 'blocked');
    if (!settled) cards.push(card);
  }
  return cards.sort((a, b) => b.rendered.madeAt.localeCompare(a.rendered.madeAt));
}

export interface BatchItem {
  sessionId: string;
  editId: string;
  captions: { caption: string; youtubeTitle: string; youtubeDescription: string };
  /** The destinations chosen for it, `<profile>.<platform>`. */
  destinationIds: string[];
  now?: boolean;
}

/**
 * Approve several Shorts at once, each to the destinations chosen for it, and report each destination on
 * its own. One Short goes to one profile per approval: destinations of two profiles for one Short are
 * refused here rather than guessed between.
 */
export async function approveBatch(pub: Publishing, batch: BatchItem[], deps: RouteDeps): Promise<ApprovalResult[]> {
  const results: ApprovalResult[] = [];
  for (const entry of batch) {
    const key = `${entry.sessionId}/${entry.editId}`;
    const ids = [...new Set(entry.destinationIds ?? [])];
    const fail = (detail: string) => ids.forEach((destinationId) => results.push({ key, destinationId, ok: false, detail }));
    if (!ids.length) {
      results.push({ key, destinationId: '', ok: false, detail: 'No destination was chosen.' });
      continue;
    }
    const known = await Promise.all(ids.map((id) => pub.profiles.destination(id)));
    const missing = ids.filter((_, i) => !known[i]);
    if (missing.length) {
      fail(`No such destination: ${missing.join(', ')}. Nothing was sent for this Short.`);
      continue;
    }
    const owners = new Set(known.map((d) => d!.profileId));
    if (owners.size > 1) {
      fail('Those destinations belong to different profiles. Approve this Short for one profile at a time.');
      continue;
    }
    const profileId = [...owners][0]!;
    const platforms = known.map((d) => d!.platform as PublishPlatform);
    try {
      const post = await approve({ sessionId: entry.sessionId, editId: entry.editId, captions: entry.captions, profileId, platforms: platforms as Platform[], ...(entry.now ? { now: true } : {}) }, deps.doFetch);
      for (const d of known) {
        const mine = post.destinations?.find((x) => x.platform === d!.platform && x.profileId === profileId && x.state !== 'cancelled');
        const ok = !!mine && !['blocked', 'failed'].includes(mine.state);
        results.push({ key, destinationId: d!.id, ok, ...(mine ? { state: mine.state } : {}), detail: mine?.detail ?? (mine ? `Now ${mine.state}.` : 'Not sent.') });
      }
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  }
  return results;
}

/** Request details for one item, or the latest requests overall. Only for the diagnostics drawer. */
export async function diagnostics(pub: Publishing, id?: string) {
  const control = await pub.outbox.control();
  if (id) {
    const item = await pub.outbox.get(id);
    if (!item) throw new UserError('No such outbox item.', 404);
    return { control, item };
  }
  const { items, corrupt } = await pub.outbox.list();
  const requests = items
    .flatMap((i: OutboxItem) =>
      i.attempts.map((a) => ({
        id: i.plan.id,
        key: i.plan.key,
        profileId: i.plan.profileId,
        platform: i.plan.platform,
        uploadPostProfile: i.binding?.uploadPostProfile,
        kind: a.kind,
        n: a.n,
        startedAt: a.startedAt,
        finishedAt: a.finishedAt,
        httpStatus: a.httpStatus,
        outcome: a.outcome,
        error: a.error,
        idempotencyKey: a.idempotencyKey,
        clientRequestId: a.clientRequestId,
        providerJobId: a.providerJobId,
        providerRequestId: a.providerRequestId,
      })),
    )
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, 100);
  return { control, corrupt, requests };
}

export async function handlePublishing(req: http.IncomingMessage, res: http.ServerResponse, url: URL, guard: Guard, deps: RouteDeps = defaults): Promise<boolean> {
  if (!url.pathname.startsWith('/api/publishing/')) return false;
  const route = url.pathname.slice('/api/publishing/'.length);
  const get = req.method === 'GET';
  const post = req.method === 'POST';
  if (post && guard.tooMany('publishing', 20)) {
    sendJson(res, 429, { error: 'Too many publishing changes in the last minute. Wait a moment.' });
    return true;
  }
  const pub = await publishing();
  const answer = (body: unknown) => {
    sendJson(res, 200, body);
    return true;
  };

  if (get && route === 'profiles') return answer(await profileViews(pub));
  if (get && route === 'destinations') return answer(await pub.profiles.destinations());
  if (get && route === 'review') return answer(await reviewQueue(pub, deps, guard.token));
  if (get && route === 'outbox') return answer(await outboxView(pub));
  if (get && route === 'diagnostics') return answer(await diagnostics(pub, url.searchParams.get('id') ?? undefined));

  if (post && route === 'approve') {
    const body = await readJson<{ items?: BatchItem[] }>(req);
    if (!Array.isArray(body.items) || !body.items.length) throw new UserError('Pick at least one Short to approve.');
    if (body.items.length > 30) throw new UserError('Approve at most 30 Shorts at once.');
    return answer({ results: await approveBatch(pub, body.items, deps), outbox: await outboxView(pub) });
  }
  if (post && route === 'dispatch') {
    const body = await readJson<{ paused?: unknown }>(req);
    if (typeof body.paused !== 'boolean') throw new UserError('Say whether sending is paused.');
    return answer(await setDispatch(pub.outbox, body.paused));
  }
  if (post && route === 'cancel-remote') {
    const body = await readJson<{ confirm?: unknown; profileId?: string; ids?: string[] }>(req);
    // Cancelling schedules is a request to Upload-Post: it is never done without the studio saying so in as many words.
    if (body.confirm !== true) throw new UserError('Cancelling what Upload-Post holds needs confirming.');
    const reports = await cancelRemote(pub.outbox, dispatchDeps(pub, deps), { ...(body.profileId ? { profileId: body.profileId } : {}), ...(Array.isArray(body.ids) ? { ids: body.ids } : {}) });
    return answer({ reports, outbox: await outboxView(pub) });
  }
  if (post && route === 'retry') {
    const body = await readJson<{ id?: string }>(req);
    if (!body.id) throw new UserError('Which item?');
    const item = await pub.outbox.retry(body.id, 'Tried again by the creator.').catch((err) => {
      throw new UserError(err instanceof Error ? err.message : String(err));
    });
    // Trying again is the creator's tap, so it is sent now rather than on the next look.
    const after = (await dispatchOne(pub.outbox, item.plan.id, dispatchDeps(pub, deps)).catch(() => undefined)) ?? item;
    return answer(outboxRow(after));
  }
  if (post && route === 'key-fixed') {
    // The creator's word that the API key is fixed: lift the block and let what it held go again, now.
    const released = await keyFixed(pub.outbox);
    const d = dispatchDeps(pub, deps);
    for (const i of released) if (i.state === 'ready') await dispatchOne(pub.outbox, i.plan.id, d).catch(() => undefined);
    return answer(await outboxView(pub));
  }
  if (post && route === 'discover') {
    const body = await readJson<{ record?: unknown }>(req);
    const apiKey = deps.apiKey();
    return answer(await discover({ profiles: pub.profiles, outbox: pub.outbox, ...(apiKey ? { apiKey } : {}), doFetch: deps.doFetch, now: deps.now }, { record: body.record === true }));
  }
  return false;
}
