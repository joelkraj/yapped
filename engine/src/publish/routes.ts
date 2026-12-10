import fsp from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import type { ApprovalResult, ContentKind, CreatorProfile, Destination, OutboxItem, OutboxView, ProfileView, PublishPlatform, ReviewCard, ReviewSection } from '@yapped/shared';
import { autopilotKinds, findChannel, setAutopostKinds } from '../channels.js';
import { projectsDir } from '../config.js';
import { LONG_DIR } from '../editing/long.js';
import { env } from '../env.js';
import type { Guard } from '../guard.js';
import { readJson, sendJson, UserError } from '../http-util.js';
import { readJsonCached } from '../json-cache.js';
import { readSkips } from '../learning/sources.js';
import { approve, approveEpisode, approveSegment, cancelScheduled, skippedKeys, storedWords, upload, type Platform, type Post } from '../posting.js';
import { segmentVideo, segmentVideos } from '../review/segments.js';
import { listShorts, PART, renderOf, SESSION } from '../shorts.js';
import { cameraOffNote, cameraOffReason, cutCameraOff, longCameraOff, lookLater } from './camera.js';
import { sessionCredits, shortCredits, withCredits } from './credits.js';
import { cancelRemote, setDispatch, stopState } from './control.js';
import { dispatchOne, keyFixed, type DispatchDeps } from './dispatch.js';
import { discover } from './discovery.js';
import { allEditorial, editorialState, readEditorial, sectionFor, setEditorial, type Rendered } from './editorial.js';
import { duplicateOf, sharedAccounts, targetOfItem, destinationName } from './identity.js';
import { keeperLine, noteAccountCheck } from './keeper.js';
import { resolveProfile } from './profiles.js';
import { bringInChannels, publishing, publishingDir, type Publishing } from './service.js';
import { outboxRow, profileView, reviewCard } from './views.js';

/**
 * Publishing: profiles, destinations, the review queue, approvals, the outbox, stopping and diagnostics.
 *
 * Called by the engine's server after its guard has passed the request (token, origin, phone pairing),
 * so every route here is already the studio's. Returns true when it answered the request.
 *
 * Reading never sends anything: the lists here do not look after the outbox (that is /api/posts' job), so
 * opening the Publishing tab cannot post. Only an approval sends, only a cancel asks Upload-Post to drop a
 * schedule, and only discovery reads the accounts, each on a person's tap (the publish keeper, keeper.ts,
 * runs that same read-only check once by itself before its first unattended contact). Stopping this computer's sending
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
  // Two profiles bound to one account are said on both, so nobody takes them for two audiences.
  const shared = sharedAccounts(destinations);
  return profiles.map((p) => profileView(p, destinations.filter((d) => d.profileId === p.id), shared)).sort((a, b) => a.name.localeCompare(b.name));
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
  /** Do not start looking at cameras not looked at yet (a one-off script reading the list). */
  noLooks?: boolean;
  /** Where deck pictures and their provenance.json are (a test's own folder); unset: games/decks/pictures. */
  picturesRoot?: string;
}

/** A session's long-show review queue, as much of it as the review sections need: its clip ids and whether it offers segments. */
async function longQueueOf(dir: string): Promise<{ ids: Set<string>; segments: boolean }> {
  const queue = await readJsonCached(path.join(dir, LONG_DIR, 'queue.json'), 'review-sections', (v) => {
    const entries = Array.isArray((v as { entries?: unknown } | null)?.entries) ? ((v as { entries: { id?: unknown; kind?: unknown; status?: unknown }[] }).entries) : [];
    return { ids: entries.map((e) => String(e.id ?? '')), segments: entries.some((e) => e.kind === 'segment' && e.status === 'proposed') };
  });
  return queue.state === 'ok' ? { ids: new Set(queue.value.ids), segments: queue.value.segments } : { ids: new Set(), segments: false };
}

/** The edits a session's editor picked (produce.json lists them), for telling them from hand-cut ones. */
async function pickedOf(dir: string): Promise<Set<string>> {
  const made = await readJsonCached(path.join(dir, 'produce.json'), 'review-picked', (v) => {
    const shorts = (v as { shorts?: unknown } | null)?.shorts;
    return Array.isArray(shorts) ? shorts.map((x) => String((x as { id?: unknown }).id ?? '')) : [];
  });
  return new Set(made.state === 'ok' ? made.value : []);
}

const relTo = (root: string, file: string) => path.relative(root, file).split(path.sep).join('/');

/**
 * Every rendered video with something left to decide, in its section: Shorts the editor picked (and Joel's
 * trims of them), edits cut by hand, full episodes, and reviewed long-form segment videos. Skipped ones are
 * left out, and so is one already out or on its way everywhere its show's profile could send it. This is
 * the one rule for "waiting for review": Today counts this same list, by section and by editorial state.
 */
export async function reviewQueue(pub: Publishing, deps: RouteDeps, token = '', from: ReviewFrom = {}): Promise<ReviewCard[]> {
  const root = from.projectsDir ?? projectsDir;
  const [shorts, skipped, { items }, destinations, profiles, editorial] = await Promise.all([
    listShorts(token, root),
    from.skipped ?? (root === projectsDir ? skippedKeys() : readSkips(root, []).then((list) => new Set(list.map((p) => p.key)))),
    pub.outbox.list(),
    pub.profiles.destinations(),
    pub.profiles.list(),
    allEditorial(pub.store),
  ]);
  const now = deps.now();
  const cards: ReviewCard[] = [];
  const groupOf = (p: CreatorProfile) => ({ profile: p, destinations: destinations.filter((d: Destination) => d.profileId === p.id) });
  // One session's videos share its show, profile, camera and queue: work each out once, not once per video.
  const sessions = new Map<string, Promise<{ show: { channel?: string; legacy: boolean }; resolved: Awaited<ReturnType<typeof resolveProfile>>; cameraOff?: string; long: { ids: Set<string>; segments: boolean }; picked: Set<string> }>>();
  const sessionOf = (sessionId: string) => {
    let known = sessions.get(sessionId);
    if (!known) {
      const dir = path.join(root, sessionId);
      known = (async () => {
        const show = await showOf(sessionId, root);
        const [resolved, off, long, picked] = await Promise.all([resolveProfile(pub.profiles, { ...(show.channel ? { channel: show.channel } : {}), legacySession: show.legacy }), cameraOffReason(dir), longQueueOf(dir), pickedOf(dir)]);
        return { show, resolved, ...(off ? { cameraOff: cameraOffNote(off) } : {}), long, picked };
      })();
      sessions.set(sessionId, known);
    }
    return known;
  };

  const offer = async (video: { sessionId: string; id: string; title: string; channel?: string; layout: string; bytes: number; madeAt: string; url?: string; whole?: boolean; belowBar?: boolean; why?: string; kind: 'short' | 'episode' | 'segment' }, rendered: Rendered, section: ReviewSection) => {
    const key = `${video.sessionId}/${video.id}`;
    if (skipped.has(key)) return;
    const { show, resolved, cameraOff: sessionOff } = await sessionOf(video.sessionId);
    // A Short's own stretch of the camera, as it was looked at before; one not looked at yet is looked at in
    // the background, and shows on the next look at the list.
    let cameraOff = sessionOff;
    if (!cameraOff && video.kind === 'short') {
      const dir = path.join(root, video.sessionId);
      const cut = await cutCameraOff(dir, video.id, pub.store, { look: false });
      if (cut.reason) cameraOff = cameraOffNote(cut.reason);
      else if (!cut.looked && !from.noLooks) lookLater(dir, video.id, pub.store);
    }
    // An episode's or a segment video's own stretch with no picture, as its edit found it: the card says so,
    // as autopilot holds it (posting.ts).
    if (!cameraOff && (video.kind === 'episode' || video.kind === 'segment')) {
      const reason = await longCameraOff(path.join(root, video.sessionId), video.id);
      if (reason) cameraOff = cameraOffNote(reason);
    }
    const last = items.filter((i) => i.plan.key === key).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    // The credit lines owed for CC BY / BY-SA deck pictures a video shows: they go in its description. A
    // Short's from the pictures inside its kept cuts; a full episode's or a segment's from its session's decks.
    const credits = video.kind === 'short' ? await shortCredits(path.join(root, video.sessionId), video.id, from.picturesRoot) : await sessionCredits(path.join(root, video.sessionId), from.picturesRoot);
    const own = 'held' in resolved ? undefined : resolved.profile;
    // The words the Short was last approved with; with none, the words drafted for it when it was made (or
    // since), so the card is not blank. Episodes and segments have no drafted words.
    const words = last ? { caption: last.plan.metadata.caption, youtubeTitle: last.plan.metadata.title, youtubeDescription: last.plan.metadata.description } : video.kind === 'short' ? await storedWords(path.join(root, video.sessionId), video.id) : null;
    const card = reviewCard({
      short: { ...video, ...(show.channel ? { channel: show.channel } : show.legacy ? { channel: 'main' } : { channel: undefined }) },
      section,
      editorial: editorialState(editorial.get(key), rendered),
      ...(cameraOff ? { cameraOff } : {}),
      route: own ? groupOf(own) : { held: `${(resolved as { held: { detail: string; action: string } }).held.detail} ${(resolved as { held: { detail: string; action: string } }).held.action}` },
      others: profiles.filter((p) => p.id !== own?.id).map(groupOf),
      items,
      ...(words ? { captions: last ? words : { caption: words.caption, youtubeTitle: words.youtubeTitle, youtubeDescription: withCredits(words.youtubeDescription, credits) } } : {}),
      ...(credits.length ? { credits } : {}),
      apiKey: !!deps.apiKey(),
      now,
    });
    // Settled once the show's own profile has it out or on its way everywhere it could go.
    const mineOnly = card.targets.filter((t) => !t.other);
    const settled = mineOnly.length > 0 && mineOnly.every((t) => t.existing && t.existing !== 'blocked');
    if (!settled) cards.push(card);
  };

  for (const short of shorts) {
    // The session's raw preview (camera plus both voices, uncut) plays in the phone's feed but is not an
    // edit: offered here it put every recorded session on the approval list as a public post.
    if (short.kind === 'preview') continue;
    const { long, picked: listed } = await sessionOf(short.sessionId);
    const section = short.kind === 'episode' ? 'episodes' : sectionFor(short.id, (id) => listed.has(id) || long.ids.has(id));
    const rel = short.kind === 'episode' ? `${short.sessionId}/episode/episode.mp4` : `${short.sessionId}/edits/${short.id}/${short.layout}.mp4`;
    await offer({ ...short, kind: short.kind }, { path: rel, bytes: short.bytes, mtime: short.madeAt }, section);
  }
  // Long-form segment videos the long-show review proposes, rendered, in their current revision.
  const withSegments = [...new Set(shorts.map((s) => s.sessionId))];
  const more = (await fsp.readdir(root).catch(() => [] as string[])).filter((name) => SESSION.test(name) && !name.startsWith('_') && !withSegments.includes(name));
  for (const sessionId of [...withSegments, ...more]) {
    const dir = path.join(root, sessionId);
    if (!(await longQueueOf(dir)).segments) continue;
    for (const v of await segmentVideos(dir)) {
      const stat = await fsp.stat(v.file).catch(() => null);
      if (!stat) continue;
      const rendered = { path: relTo(root, v.file), bytes: stat.size, mtime: stat.mtime.toISOString() };
      await offer({ sessionId, id: v.clipId, title: v.title, layout: 'segment', bytes: stat.size, madeAt: rendered.mtime, kind: 'segment' }, rendered, 'segments');
    }
  }
  return cards.sort((a, b) => b.rendered.madeAt.localeCompare(a.rendered.madeAt));
}

/** A cut as it stands now: what it is, its section, and its exact render. Null when it has none. */
export async function currentCut(sessionId: string, editId: string, root: string = projectsDir): Promise<{ key: string; kind: ContentKind; section: ReviewSection; file: string; rendered: Rendered } | null> {
  if (!SESSION.test(sessionId) || sessionId.startsWith('_') || !PART.test(editId)) return null;
  const dir = path.join(root, sessionId);
  const key = `${sessionId}/${editId}`;
  const at = async (file: string) => {
    const s = await fsp.stat(file).catch(() => null);
    return s?.isFile() ? { path: relTo(root, file), bytes: s.size, mtime: s.mtime.toISOString() } : null;
  };
  if (editId === 'episode') {
    const file = path.join(dir, 'episode', 'episode.mp4');
    const rendered = await at(file);
    return rendered ? { key, kind: 'episode', section: 'episodes', file, rendered } : null;
  }
  if (editId.startsWith('segment-')) {
    const v = await segmentVideo(dir, editId);
    const rendered = v ? await at(v.file) : null;
    if (v && rendered) return { key, kind: 'segment', section: 'segments', file: v.file, rendered };
  }
  const render = await renderOf(dir, editId);
  if (!render) return null;
  const rendered = await at(render.file);
  if (!rendered) return null;
  const made = await readJsonCached<{ shorts?: { id: string; whole?: boolean }[] }>(path.join(dir, 'produce.json'));
  const shorts = made.state === 'ok' ? (made.value?.shorts ?? []) : [];
  const [long, picked] = await Promise.all([longQueueOf(dir), pickedOf(dir)]);
  const section = sectionFor(editId, (id) => picked.has(id) || long.ids.has(id));
  return { key, kind: shorts.find((s) => s.id === editId)?.whole ? 'whole-game' : 'moment', section, file: render.file, rendered };
}

/** Joel's editorial approval of a cut's current render, or taking it back. Sends nothing. */
export async function setCutEditorial(pub: Publishing, body: { sessionId?: string; editId?: string; approved?: unknown; note?: string }) {
  if (typeof body.approved !== 'boolean') throw new UserError('Say whether the cut is approved.');
  const cut = await currentCut(String(body.sessionId ?? ''), String(body.editId ?? ''));
  if (!cut) throw new UserError('That cut has no rendered video to approve.', 404);
  return setEditorial(pub.store, { key: cut.key, sessionId: String(body.sessionId), editId: String(body.editId), section: cut.section, revision: cut.rendered, approved: body.approved, ...(body.note ? { note: String(body.note) } : {}) });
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
 * Publication authorization: send several cuts, each to the destinations chosen for it, and report each
 * destination on its own. Only a cut whose current render Joel has approved editorially is sent; the rest
 * are refused, and nothing goes out for them. Destinations of several profiles are sent profile by
 * profile, so the same cut can reach two accounts on one platform; an account that already has it, through
 * any profile, is not sent it again.
 */
export async function approveBatch(pub: Publishing, batch: BatchItem[], deps: RouteDeps): Promise<ApprovalResult[]> {
  const results: ApprovalResult[] = [];
  for (const entry of batch) {
    const key = `${entry.sessionId}/${entry.editId}`;
    const ids = [...new Set(entry.destinationIds ?? [])];
    const fail = (detail: string, which = ids) => which.forEach((destinationId) => results.push({ key, destinationId, ok: false, detail }));
    if (!ids.length) {
      results.push({ key, destinationId: '', ok: false, detail: 'No destination was chosen.' });
      continue;
    }
    const known = await Promise.all(ids.map((id) => pub.profiles.destination(id)));
    const missing = ids.filter((_, i) => !known[i]);
    if (missing.length) {
      fail(`No such destination: ${missing.join(', ')}. Nothing was sent for this one.`);
      continue;
    }
    const cut = await currentCut(entry.sessionId, entry.editId);
    if (!cut) {
      fail('It has no rendered video to send.');
      continue;
    }
    const verdict = editorialState(await readEditorial(pub.store, key), cut.rendered);
    if (verdict.state !== 'approved') {
      fail(verdict.state === 'stale' ? 'It was rendered again after you approved the cut: approve the new cut first. Nothing was sent.' : 'Approve the cut first: choosing destinations comes after the editorial approval. Nothing was sent.');
      continue;
    }
    const byProfile = new Map<string, Destination[]>();
    for (const d of known) byProfile.set(d!.profileId, [...(byProfile.get(d!.profileId) ?? []), d!]);
    for (const [profileId, mine] of byProfile) {
      const platforms = mine.map((d) => d.platform as PublishPlatform);
      try {
        const words = { title: entry.captions?.youtubeTitle ?? '', description: entry.captions?.youtubeDescription ?? '' };
        const post: Post =
          cut.kind === 'episode'
            ? await approveEpisode({ sessionId: entry.sessionId, ...words, profileId, ...(entry.now ? { now: true } : {}) }, deps.doFetch)
            : cut.kind === 'segment'
              ? await approveSegment({ sessionId: entry.sessionId, clipId: entry.editId, ...words, profileId, platforms, ...(entry.now ? { now: true } : {}) }, deps.doFetch)
              : await approve({ sessionId: entry.sessionId, editId: entry.editId, captions: entry.captions, profileId, platforms: platforms as Platform[], ...(entry.now ? { now: true } : {}) }, deps.doFetch);
        for (const d of mine) {
          const note = post.notes?.find((n) => n.destinationId === d.id);
          const dest = post.destinations?.find((x) => (x.destinationId ?? `${x.profileId}.${x.platform}`) === d.id && x.state !== 'cancelled');
          const sent = note?.outcome === 'sent';
          const ok = sent && !!dest && !['blocked', 'failed'].includes(dest.state);
          results.push({ key, destinationId: d.id, ok, ...(dest ? { state: dest.state } : {}), detail: sent ? (dest?.detail ?? `Now ${dest?.state ?? 'sent'}.`) : (note?.detail ?? 'Not sent.') });
        }
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err), mine.map((d) => d.id));
      }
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
  if (post && route === 'editorial') {
    // Editorial approval only: the cut is good. Nothing is put in the outbox or sent by this.
    return answer(await setCutEditorial(pub, await readJson<{ sessionId?: string; editId?: string; approved?: unknown; note?: string }>(req)));
  }
  if (post && route === 'cancel') {
    // Take back one destination's post: another account's post of the same video is left alone.
    const body = await readJson<{ id?: string }>(req);
    const item = body.id ? await pub.outbox.get(body.id) : undefined;
    if (!item) throw new UserError('No such outbox item.', 404);
    await cancelScheduled(item.plan.key, deps.doFetch, { id: item.plan.id });
    return answer(outboxRow((await pub.outbox.get(item.plan.id)) ?? item));
  }
  if (post && route === 'long-times') {
    // A profile's own times for long videos (episodes, segment videos), kept apart from its Shorts times.
    const body = await readJson<{ profileId?: string; longTimes?: unknown }>(req);
    const profile = body.profileId ? await pub.profiles.get(body.profileId) : undefined;
    if (!profile) throw new UserError('No such profile.', 404);
    if (!Array.isArray(body.longTimes) || body.longTimes.some((t) => typeof t !== 'string')) throw new UserError('Give the long-video times as a list, like ["18:00"].');
    const saved = await pub.profiles.save({ id: profile.id, name: profile.name, policy: { ...profile.policy, longTimes: (body.longTimes as string[]).map((t) => t.trim()).filter(Boolean), longOwn: true } });
    return answer({ id: saved.id, longTimes: saved.policy.longTimes, shortTimes: saved.policy.shortTimes, timezone: saved.timezone });
  }
  if (post && route === 'retry') {
    const body = await readJson<{ id?: string }>(req);
    if (!body.id) throw new UserError('Which item?');
    // Never a second copy on one account: if the same account already has this video (or is getting it), through any profile, it is not tried again.
    const was = await pub.outbox.get(body.id);
    const twin = was ? duplicateOf(was, (await pub.outbox.list()).items) : undefined;
    if (twin) {
      const names = new Map((await pub.profiles.list()).map((p) => [p.id, p.name]));
      throw new UserError(`The same account already ${twin.state === 'published' ? 'has this video' : 'is getting this video'} through ${destinationName(targetOfItem(twin), names)}, so this one is not tried again.`);
    }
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
    const report = await discover({ profiles: pub.profiles, outbox: pub.outbox, ...(apiKey ? { apiKey } : {}), doFetch: deps.doFetch, now: deps.now }, { record: body.record === true });
    // A recorded check is the keeper's say-so too: a pass lets it send, a failure stops it until the next pass.
    if (body.record === true && apiKey) noteAccountCheck(report, 'account-check', publishingDir());
    return answer(report);
  }
  if (get && route === 'keeper') return answer(keeperLine(undefined, publishingDir()));
  if (get && route === 'autopilot-kinds') {
    const profiles = await pub.profiles.list();
    return answer({ keeper: keeperLine(undefined, publishingDir()), profiles: profiles.map((p) => ({ id: p.id, on: p.policy.autopilot.on, perDay: p.policy.autopilot.perDay, kinds: p.policy.autopilot.kinds })) });
  }
  if (post && route === 'autopilot-kinds') {
    // Which kinds a profile's autopilot may post: whole games (and their parts) and great moments. Episodes
    // always wait for the creator. This never switches autopilot on or off.
    const body = await readJson<{ profileId?: string; kinds?: unknown }>(req);
    const profile = body.profileId ? await pub.profiles.get(body.profileId) : undefined;
    if (!profile) throw new UserError('No such profile.', 404);
    const kinds = autopilotKinds(body.kinds);
    if (!kinds) throw new UserError('Give the kinds as a list, like ["whole-game", "moment"].');
    const channel = profile.migratedFrom?.channel && (await findChannel(profile.migratedFrom.channel)) ? profile.migratedFrom.channel : undefined;
    let saved: CreatorProfile;
    if (channel) {
      // A profile made from a channel follows that channel's file, so the kinds are kept there, or the next
      // sync would put them back.
      await setAutopostKinds(channel, kinds);
      await bringInChannels(pub);
      saved = (await pub.profiles.get(profile.id)) ?? profile;
    } else {
      saved = await pub.profiles.save({ id: profile.id, name: profile.name, policy: { ...profile.policy, autopilot: { ...profile.policy.autopilot, kinds } } });
    }
    return answer({ id: saved.id, on: saved.policy.autopilot.on, perDay: saved.policy.autopilot.perDay, kinds: saved.policy.autopilot.kinds });
  }
  return false;
}
