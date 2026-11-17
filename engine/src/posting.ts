import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { EditDecision } from '@yapped/shared';
import { getChannel, listChannels, sessionInfo, type Channel } from './channels.js';
import { projectsDir, repoRoot } from './config.js';
import { episodeDir, episodeOf, withChapters } from './episode.js';
import { env } from './env.js';
import { UserError } from './http-util.js';
import { getLlm } from './llm/llm.js';
import { addVerdict, verdictFor } from './render/moments.js';
import { PART, SESSION, renderOf } from './shorts.js';

/**
 * Posting finished Shorts, through Upload-Post (upload-post.com).
 *
 * Nothing goes out without the creator tapping Post on that Short. Each approved Short is handed to
 * Upload-Post straight away, with the next free posting time: Upload-Post holds it and publishes it then,
 * so this computer does not have to be on at that hour. Upload-Post has already been through each
 * platform's app review, which is why we do not talk to TikTok, YouTube and Instagram ourselves.
 *
 * Every Post and every Skip is also a verdict for the clip picker's taste file, so it learns what gets posted.
 */

export type Platform = 'tiktok' | 'youtube' | 'instagram' | 'facebook';
export const PLATFORMS: Platform[] = ['tiktok', 'youtube', 'instagram', 'facebook'];
/** Where a post can be kept to the creator's own eyes, for a test. */
const CAN_BE_PRIVATE: Platform[] = ['tiktok', 'youtube'];

export interface Captions {
  /** The caption on TikTok and Instagram, hashtags included. */
  caption: string;
  youtubeTitle: string;
  youtubeDescription: string;
}

export interface PlatformResult {
  ok: boolean;
  url?: string;
  error?: string;
}

/** How one post did on one platform. A number the platform did not report is left out. */
export interface Metrics {
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
}

export interface Post {
  /** `<session>/<edit>` */
  key: string;
  /** The channel it is posted on. */
  channel?: string;
  sessionId: string;
  editId: string;
  title: string;
  status: 'scheduled' | 'posting' | 'posted' | 'failed' | 'skipped';
  platforms: Platform[];
  captions?: Captions;
  /** When it goes out, ISO. Missing for "post now". */
  at?: string;
  jobId?: string;
  requestId?: string;
  results?: Partial<Record<Platform, PlatformResult>>;
  error?: string;
  /** The last time the engine asked Upload-Post how it went. */
  checkedAt?: string;
  /** When it actually went out, ISO. */
  postedAt?: string;
  metrics?: Partial<Record<Platform, Metrics>>;
  metricsAt?: string;
  /** Posted by autopilot, not by the creator's tap, and when. */
  auto?: boolean;
  autoAt?: string;
  /** A full-length episode, not a Short. */
  episode?: boolean;
  /** A private post made to check that posting works: only the creator can see it, and it teaches nothing. */
  test?: boolean;
  /** Skipped only because it repeats another Short: says nothing about the picker's taste. */
  duplicate?: boolean;
  updatedAt: string;
}

const API = 'https://api.upload-post.com/api';
const store = path.join(projectsDir, '_posting', 'posts.json');
/** Asking Upload-Post about one post more often than this is wasted. */
const CHECK_EVERY_MS = 60_000;

export interface PostingSettings {
  apiKey?: string;
  profile?: string;
  platforms: Platform[];
  /** Times of day, local, like "17:00". */
  times: string[];
  /** Who can see a TikTok. Left out, TikTok uses the account's own default. */
  tiktokPrivacy?: string;
}

export function settings(channel: Channel): PostingSettings {
  const platforms = channel.posting.platforms.filter((p): p is Platform => (PLATFORMS as string[]).includes(p));
  const times = channel.posting.times.filter((t) => /^\d{1,2}:\d{2}$/.test(t));
  return { apiKey: env('UPLOAD_POST_API_KEY'), profile: channel.posting.profile, platforms, times, tiktokPrivacy: channel.posting.tiktokPrivacy };
}

/** Why posting cannot work yet, or '' when it can. */
export function notReady(s: PostingSettings): string {
  if (!s.apiKey) return 'Add UPLOAD_POST_API_KEY to the .env file (from the API Keys page on upload-post.com).';
  if (!s.profile) return 'This channel has no Upload-Post profile. Add UPLOAD_POST_PROFILE to the .env file: the name of the profile your accounts are connected to.';
  if (!s.platforms.length) return 'This channel names no platform to post on. Use tiktok, youtube and instagram.';
  return '';
}

/**
 * The next posting time no other post has taken, at least ten minutes from now so the upload has time
 * to land. Times are the computer's local time of day.
 */
export function nextSlot(times: string[], taken: string[], now = new Date()): Date | null {
  const busy = new Set(taken.map((iso) => Math.round(new Date(iso).getTime() / 60_000)));
  const earliest = now.getTime() + 10 * 60_000;
  const clock = times
    .map((t) => t.split(':').map(Number) as [number, number])
    .filter(([h, m]) => h < 24 && m < 60)
    .sort((a, b) => a[0] * 60 + a[1] - (b[0] * 60 + b[1]));
  if (!clock.length) return null;
  for (let day = 0; day < 60; day++) {
    for (const [h, m] of clock) {
      const at = new Date(now);
      at.setDate(now.getDate() + day);
      at.setHours(h, m, 0, 0);
      if (at.getTime() >= earliest && !busy.has(Math.round(at.getTime() / 60_000))) return at;
    }
  }
  return null;
}

async function load(): Promise<Record<string, Post>> {
  try {
    return JSON.parse(await fsp.readFile(store, 'utf8')) as Record<string, Post>;
  } catch {
    return {};
  }
}

async function save(posts: Record<string, Post>) {
  await fsp.mkdir(path.dirname(store), { recursive: true });
  const temp = `${store}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(posts, null, 2));
  await fsp.rename(temp, store);
}

/** One write at a time: two taps arriving together must not lose each other's change. */
let queue: Promise<unknown> = Promise.resolve();
function locked<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

async function readEdit(sessionId: string, editId: string) {
  if (!SESSION.test(sessionId) || sessionId.startsWith('_') || !PART.test(editId)) throw new UserError('That is not a Short.');
  const dir = path.join(projectsDir, sessionId);
  try {
    const edit = JSON.parse(await fsp.readFile(path.join(dir, 'edits', `${editId}.json`), 'utf8')) as EditDecision;
    return { edit, dir };
  } catch {
    throw new UserError('That Short is gone.', 404);
  }
}

const CAPTIONS = `You write the words that go with a short comedy video on TikTok, YouTube Shorts and Instagram Reels.
The show: a creator plays party games against Gremlin, a smug AI cohost, and they argue.
Write like a person posting their own clip, not like a brand. Plain words, lowercase is fine, no exclamation marks in a row, no emojis unless one really lands, never "hilarious", "epic", "you won't believe", "wait for it" or "POV".
The title is what makes someone stop. The shape that works on channels like this one is a provocative question about ONE thing in the clip, the pick or claim that sounds wrong, which the viewer already has an opinion on before they have watched: "Does Lord Farquaad solo???", "Is pickleball the greatest sport of all time???", "Can Thanos actually fly???". Take the question from what is really argued about in the clip. Name the thing. Do not describe the video ("AI refuses to...", "Joel beats...") and do not give the answer away.
- youtube_title: that question, under 60 characters, ending in three question marks. No hashtags.
- caption: the same question or a second angle on it, as one short line (under 100 characters), then 3 to 5 hashtags. Always include #ai and one tag for the game or topic. Never tag another channel, creator or show by name, including any named in the notes below.
- youtube_description: one or two sentences, then the same hashtags plus #shorts.
Reply with JSON only: {"caption":"...","youtube_title":"...","youtube_description":"..."}`;

/** What the research says about titles that are working now, if anyone has written it down. */
async function titleNotes(): Promise<string> {
  const notes = await fsp.readFile(path.join(repoRoot, 'research', 'themes.md'), 'utf8').catch(() => '');
  const section = notes.split(/^## Titles\s*$/m)[1]?.split(/^## /m)[0]?.trim() ?? '';
  return section ? `\n\nWhat is working on similar channels this week:\n${section.slice(0, 700)}` : '';
}

/** Words to post a Short with, written from its title and what is said in it. */
export async function draftCaptions(sessionId: string, editId: string): Promise<Captions> {
  const { edit } = await readEdit(sessionId, editId);
  const plain: Captions = { caption: `${edit.title} #ai #gaming`, youtubeTitle: edit.title.slice(0, 100), youtubeDescription: `${edit.title} #ai #shorts` };
  const llm = getLlm();
  if (!llm) return plain;
  const script = verdictFor(edit, true).script.join('\n');
  const reply = await llm.complete(env('YAPPED_CAPTION_MODEL') ?? 'anthropic/claude-sonnet-5.5', [
    { role: 'system', content: CAPTIONS + (await titleNotes()) },
    { role: 'user', content: `Working title: ${edit.title}\n\nWhat is said:\n${script}` },
  ]);
  try {
    const got = JSON.parse(reply.text.match(/\{[\s\S]*\}/)?.[0] ?? '') as { caption?: string; youtube_title?: string; youtube_description?: string };
    return {
      caption: got.caption?.trim() || plain.caption,
      youtubeTitle: (got.youtube_title?.trim() || plain.youtubeTitle).replace(/[<>]/g, '').slice(0, 100),
      youtubeDescription: got.youtube_description?.trim() || plain.youtubeDescription,
    };
  } catch {
    return plain;
  }
}

type Fetch = typeof fetch;

/** Hand one Short to Upload-Post. Returns what to record about it. */
export async function upload(
  post: Pick<Post, 'key' | 'platforms' | 'captions' | 'at' | 'test'>,
  file: string,
  s: PostingSettings,
  doFetch: Fetch = fetch,
  thumbnail?: string,
): Promise<Pick<Post, 'status' | 'jobId' | 'requestId' | 'results' | 'error'>> {
  const c = post.captions!;
  const form = new FormData();
  form.append('user', s.profile!);
  for (const p of post.platforms) form.append('platform[]', p);
  form.append('video', await fs.openAsBlob(file, { type: 'video/mp4' }), 'short.mp4');
  // title is the TikTok and Instagram caption; YouTube gets its own.
  form.append('title', c.caption);
  form.append('youtube_title', c.youtubeTitle);
  form.append('youtube_description', c.youtubeDescription);
  form.append('privacyStatus', post.test ? 'private' : 'public');
  // A Facebook Page gets it as a Reel, with the same words as TikTok and Instagram.
  form.append('facebook_media_type', 'REELS');
  form.append('facebook_title', c.youtubeTitle);
  form.append('facebook_description', c.caption);
  form.append('selfDeclaredMadeForKids', 'false');
  if (thumbnail && fs.existsSync(thumbnail)) form.append('thumbnail', await fs.openAsBlob(thumbnail, { type: 'image/jpeg' }), 'thumbnail.jpg');
  if (post.test) form.append('privacy_level', 'SELF_ONLY');
  else if (s.tiktokPrivacy) form.append('privacy_level', s.tiktokPrivacy);
  // Our own id for the upload, so its results and numbers can be asked for later whatever kind of job it becomes.
  const requestId = randomUUID();
  form.append('request_id', requestId);
  form.append('external_id', post.key);
  if (post.at) form.append('scheduled_date', new Date(post.at).toISOString());
  else form.append('async_upload', 'true');

  const res = await doFetch(`${API}/upload`, {
    method: 'POST',
    // Sending the same Short twice by accident returns the first job instead of posting it again.
    headers: { Authorization: `Apikey ${s.apiKey}`, 'Idempotency-Key': `yapped-${post.key}-${post.at ?? 'now'}` },
    body: form,
  });
  const body = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    message?: string;
    error?: string;
    job_id?: string;
    request_id?: string;
    results?: Record<string, { success?: boolean; url?: string; post_url?: string; error?: string; message?: string }>;
  };
  if (!res.ok || body.success === false) return { status: 'failed', error: body.message ?? body.error ?? `Upload-Post said ${res.status}` };
  // A background upload is given a job id too; only one with a time of its own is waiting for that time.
  if (body.job_id) return { status: post.at ? 'scheduled' : 'posting', jobId: body.job_id, requestId: body.request_id ?? requestId };
  if (body.request_id) return { status: 'posting', requestId: body.request_id };
  const results = readResults(Object.entries(body.results ?? {}).map(([platform, r]) => ({ ...r, platform })));
  return { status: Object.values(results).some((r) => !r?.ok) ? 'failed' : 'posted', results, requestId };
}

interface PlatformReply {
  platform?: string;
  success?: boolean;
  /** Per platform: queued, processing, completed, failed, retryable, skipped. */
  status?: string;
  url?: string;
  post_url?: string;
  post_id?: string;
  /** The same id, as a finished upload and the history name it. */
  platform_post_id?: string | string[] | null;
  error?: string;
  error_message?: string | null;
  message?: string;
}

/** Where a post can be watched, if Upload-Post said. A private upload has no address, only a sentence saying so; YouTube's can be made from its id. */
function linkOf(r: PlatformReply): string | undefined {
  const given = [r.post_url, r.url].find((u) => u && /^https?:/.test(u));
  if (given) return given;
  const id = r.post_id ?? (typeof r.platform_post_id === 'string' ? r.platform_post_id : undefined);
  return r.success && r.platform === 'youtube' && id && /^[\w-]{6,20}$/.test(id) ? `https://www.youtube.com/shorts/${id}` : undefined;
}

/**
 * What Upload-Post says about each platform, added to what is already known. Platforms it is still
 * working on are left alone, and a link already found is kept when a later reply leaves it out.
 */
function readResults(list: PlatformReply[], known: Partial<Record<Platform, PlatformResult>> = {}) {
  const results = { ...known };
  for (const r of list) {
    if (!r.platform || !(PLATFORMS as string[]).includes(r.platform)) continue;
    if (!r.success && ['queued', 'processing', 'retryable', 'pending'].includes(r.status ?? '')) continue;
    const platform = r.platform as Platform;
    const url = linkOf(r) ?? (r.success ? results[platform]?.url : undefined);
    results[platform] = { ok: !!r.success, ...(url ? { url } : {}), ...(r.success ? {} : { error: r.error ?? r.error_message ?? r.message ?? 'failed' }) };
  }
  return results;
}

/** Ask Upload-Post how a scheduled or running post went. */
export async function check(post: Post, s: PostingSettings, doFetch: Fetch = fetch): Promise<Partial<Post>> {
  const query = post.jobId ? `job_id=${encodeURIComponent(post.jobId)}` : post.requestId ? `request_id=${encodeURIComponent(post.requestId)}` : '';
  if (!query) return {};
  const res = await doFetch(`${API}/uploadposts/status?${query}`, { headers: { Authorization: `Apikey ${s.apiKey}` } });
  const body = (await res.json().catch(() => ({}))) as { status?: string; request_id?: string; results?: PlatformReply[] };
  const checkedAt = new Date().toISOString();
  if (!res.ok) return { checkedAt };
  // Upload-Post's own id for the upload is the one its numbers are filed under.
  const ids = body.request_id ? { requestId: body.request_id } : {};
  const results = readResults(body.results ?? [], post.results);
  if (body.status === 'completed') return { checkedAt, ...ids, results, postedAt: checkedAt, status: Object.values(results).some((r) => !r?.ok) ? 'failed' : 'posted' };
  if (body.status === 'failed') return { checkedAt, ...ids, results, status: 'failed', error: 'Upload-Post could not post it.' };
  return { checkedAt, ...ids, results };
}

const HOUR = 3_600_000;
/** How long to wait between looks at a post's numbers: often while it is new, then daily, then never. */
export function metricsDue(post: Pick<Post, 'status' | 'postedAt' | 'updatedAt' | 'metricsAt'>, now = Date.now()): boolean {
  if (post.status !== 'posted') return false;
  const age = now - new Date(post.postedAt ?? post.updatedAt).getTime();
  if (age > 30 * 24 * HOUR) return false;
  const every = age < 3 * 24 * HOUR ? 3 * HOUR : 24 * HOUR;
  return !post.metricsAt || now - new Date(post.metricsAt).getTime() > every;
}

const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/** Fetch a posted Short's links and numbers. The links come from the upload history, the numbers from each platform. */
export async function measure(post: Post, s: PostingSettings, doFetch: Fetch = fetch): Promise<Partial<Post>> {
  const headers = { Authorization: `Apikey ${s.apiKey}` };
  const out: Partial<Post> = { metricsAt: new Date().toISOString() };
  let requestId = post.requestId;
  const results = { ...post.results };
  // The history is filed under the id we gave the upload, and has what the status call may leave out.
  if (!requestId || post.platforms.some((p) => !results[p]?.url)) {
    const res = await doFetch(`${API}/uploadposts/history?external_id=${encodeURIComponent(post.key)}&limit=20`, { headers });
    const body = (await res.json().catch(() => ({}))) as { history?: (PlatformReply & { request_id?: string })[] };
    for (const row of body.history ?? []) requestId ??= row.request_id;
    Object.assign(results, readResults(body.history ?? [], results));
    out.results = results;
    if (requestId) out.requestId = requestId;
  }
  if (!requestId) return out;
  const res = await doFetch(`${API}/uploadposts/post-analytics/${encodeURIComponent(requestId)}`, { headers });
  if (!res.ok) return out;
  const body = (await res.json().catch(() => ({}))) as { platforms?: Record<string, { post_url?: string; post_metrics?: Record<string, unknown> }> };
  const metrics: Partial<Record<Platform, Metrics>> = { ...post.metrics };
  for (const [name, got] of Object.entries(body.platforms ?? {})) {
    if (!(PLATFORMS as string[]).includes(name) || !got.post_metrics) continue;
    const m = got.post_metrics;
    const next: Metrics = { views: count(m.views), likes: count(m.likes), comments: count(m.comments), shares: count(m.shares) };
    for (const key of Object.keys(next) as (keyof Metrics)[]) if (next[key] === undefined) delete next[key];
    if (Object.keys(next).length) metrics[name as Platform] = next;
    if (got.post_url && /^https?:/.test(got.post_url) && !results[name as Platform]?.url) {
      results[name as Platform] = { ok: true, url: got.post_url };
      out.results = results;
    }
  }
  out.metrics = metrics;
  return out;
}

/** Every view a post has had, across the places it went. */
export const viewsOf = (post: Pick<Post, 'metrics'>) => Object.values(post.metrics ?? {}).reduce((sum, m) => sum + (m?.views ?? 0), 0);

const takenBy = (posts: Record<string, Post>, channel: string) =>
  Object.values(posts)
    .filter((p) => (p.channel ?? 'main') === channel && p.status === 'scheduled' && p.at)
    .map((p) => p.at!);

/** Every post this computer has made or skipped, after asking Upload-Post about any that are due. */
export async function listPosts(doFetch: Fetch = fetch) {
  const channels = await listChannels();
  const first = settings(channels[0]!);
  const posts = await load();
  const now = Date.now();
  const due = Object.values(posts).filter(
    (p) =>
      (p.status === 'posting' || (p.status === 'scheduled' && p.at && new Date(p.at).getTime() <= now) || (p.status === 'posted' && PLATFORMS.some((pl) => p.platforms.includes(pl) && !p.results?.[pl]?.url) && now - new Date(p.updatedAt).getTime() < 86_400_000)) &&
      (!p.checkedAt || now - new Date(p.checkedAt).getTime() > CHECK_EVERY_MS),
  );
  if (due.length && first.apiKey) {
    const changes = await Promise.all(due.map((p) => check(p, first, doFetch).catch((): Partial<Post> => ({ checkedAt: new Date().toISOString() }))));
    await locked(async () => {
      const fresh = await load();
      due.forEach((p, i) => {
        if (fresh[p.key]) fresh[p.key] = { ...fresh[p.key]!, ...changes[i], updatedAt: changes[i]!.status ? new Date().toISOString() : fresh[p.key]!.updatedAt };
      });
      await save(fresh);
      Object.assign(posts, fresh);
    });
  }
  // Numbers for what is already out. A few at a time: each one is a call to every platform it went to.
  const stale = Object.values(posts)
    .filter((p) => metricsDue(p, now))
    .slice(0, 6);
  if (stale.length && first.apiKey) {
    const changes = await Promise.all(stale.map((p) => measure(p, first, doFetch).catch((): Partial<Post> => ({ metricsAt: new Date().toISOString() }))));
    await locked(async () => {
      const fresh = await load();
      stale.forEach((p, i) => {
        if (fresh[p.key]) fresh[p.key] = { ...fresh[p.key]!, ...changes[i] };
      });
      await save(fresh);
      Object.assign(posts, fresh);
    });
  }
  return {
    // The first channel's, for a studio that shows one channel.
    problem: notReady(first),
    platforms: first.platforms,
    nextSlot: nextSlot(first.times, takenBy(posts, channels[0]!.id))?.toISOString() ?? null,
    channels: channels.map((channel) => {
      const s = settings(channel);
      return { id: channel.id, name: channel.name, problem: notReady(s), platforms: s.platforms, nextSlot: nextSlot(s.times, takenBy(posts, channel.id))?.toISOString() ?? null };
    }),
    posts: Object.values(posts).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  };
}

export interface PostRequest {
  sessionId: string;
  editId: string;
  captions: Captions;
  platforms?: Platform[];
  /** Post straight away instead of at the next free time. */
  now?: boolean;
  /** A private test: straight away, only where a post can be kept to the creator's own eyes. */
  test?: boolean;
  /** Autopilot is posting it. It is the picker's choice, so it is not recorded as the creator's taste. */
  auto?: boolean;
}

/** The creator approved a Short: send it to be posted, and remember that they wanted it. */
export async function approve(req: PostRequest, doFetch: Fetch = fetch): Promise<Post> {
  const { edit, dir } = await readEdit(req.sessionId, req.editId);
  const channel = await getChannel((await sessionInfo(dir)).channel);
  const s = settings(channel);
  const problem = notReady(s);
  if (problem) throw new UserError(problem);
  const render = await renderOf(dir, req.editId);
  if (!render) throw new UserError('That Short has not been rendered yet.');
  const c = req.captions;
  if (!c?.caption?.trim() || !c.youtubeTitle?.trim()) throw new UserError('A Short needs a caption and a YouTube title.');
  const platforms = (req.platforms?.length ? req.platforms : s.platforms).filter((p) => s.platforms.includes(p) && (!req.test || CAN_BE_PRIVATE.includes(p)));
  if (!platforms.length) throw new UserError(req.test ? 'A private test needs TikTok or YouTube.' : 'Pick at least one place to post it.');
  const key = `${req.sessionId}/${req.editId}`;

  // Claim the Short and its time before the upload, so a second tap cannot post it twice.
  const claimed = await locked(async () => {
    const posts = await load();
    const was = posts[key];
    if (was && was.status !== 'failed' && was.status !== 'skipped') throw new UserError(was.status === 'posted' ? 'That Short is already posted.' : 'That Short is already on its way.');
    const at = req.now || req.test ? undefined : nextSlot(s.times, takenBy(posts, channel.id))?.toISOString();
    const post: Post = {
      key,
      channel: channel.id,
      sessionId: req.sessionId,
      editId: req.editId,
      title: edit.title,
      status: 'posting',
      platforms,
      ...(req.test ? { test: true } : {}),
      ...(req.auto ? { auto: true, autoAt: new Date().toISOString() } : {}),
      captions: { caption: c.caption.trim(), youtubeTitle: c.youtubeTitle.trim().slice(0, 100), youtubeDescription: (c.youtubeDescription ?? '').trim() },
      ...(at ? { at } : {}),
      updatedAt: new Date().toISOString(),
    };
    posts[key] = post;
    await save(posts);
    return { post, firstTime: !was };
  });

  let outcome: Awaited<ReturnType<typeof upload>>;
  try {
    outcome = await upload(claimed.post, render.file, s, doFetch);
  } catch (err) {
    outcome = { status: 'failed', error: err instanceof Error ? err.message : String(err) };
  }
  const done = await locked(async () => {
    const posts = await load();
    const post: Post = { ...claimed.post, ...outcome, ...(outcome.status === 'posted' ? { postedAt: new Date().toISOString() } : {}), updatedAt: new Date().toISOString() };
    posts[key] = post;
    await save(posts);
    return post;
  });
  if (claimed.firstTime && !req.test && !req.auto) await addVerdict(verdictFor(edit, true), channel.id).catch(() => undefined);
  return done;
}

export interface EpisodeRequest {
  sessionId: string;
  title: string;
  description: string;
  now?: boolean;
  /** Upload it private, to look at before it is public. */
  test?: boolean;
}

/** The creator approved a session's full episode: send it to YouTube, with its chapters and thumbnail. */
export async function approveEpisode(req: EpisodeRequest, doFetch: Fetch = fetch): Promise<Post> {
  if (!SESSION.test(req.sessionId) || req.sessionId.startsWith('_')) throw new UserError('That is not a session.');
  const episode = await episodeOf(req.sessionId);
  if (!episode) throw new UserError('That session has no full episode yet.', 404);
  const channel = await getChannel((await sessionInfo(path.join(projectsDir, req.sessionId))).channel);
  const s = settings(channel);
  const problem = notReady(s);
  if (problem) throw new UserError(problem);
  if (!s.platforms.includes('youtube')) throw new UserError('Full episodes go to YouTube, and this channel does not post there.');
  const title = (req.title ?? '').trim().slice(0, 100);
  if (!title) throw new UserError('An episode needs a title.');
  const key = `${req.sessionId}/episode`;
  const claimed = await locked(async () => {
    const posts = await load();
    const was = posts[key];
    if (was && was.status !== 'failed' && !was.test) throw new UserError(was.status === 'posted' ? 'That episode is already posted.' : 'That episode is already on its way.');
    const at = req.now || req.test ? undefined : nextSlot(s.times, takenBy(posts, channel.id))?.toISOString();
    const post: Post = {
      key,
      channel: channel.id,
      sessionId: req.sessionId,
      editId: 'episode',
      title,
      status: 'posting',
      platforms: ['youtube'],
      episode: true,
      ...(req.test ? { test: true } : {}),
      captions: { caption: title, youtubeTitle: title, youtubeDescription: withChapters((req.description ?? '').trim(), episode.chapters) },
      ...(at ? { at } : {}),
      updatedAt: new Date().toISOString(),
    };
    posts[key] = post;
    await save(posts);
    return post;
  });
  let outcome: Awaited<ReturnType<typeof upload>>;
  try {
    outcome = await upload(claimed, path.join(episodeDir(req.sessionId), 'episode.mp4'), s, doFetch, path.join(episodeDir(req.sessionId), 'thumb.jpg'));
  } catch (err) {
    outcome = { status: 'failed', error: err instanceof Error ? err.message : String(err) };
  }
  return locked(async () => {
    const posts = await load();
    const post: Post = { ...claimed, ...outcome, ...(outcome.status === 'posted' ? { postedAt: new Date().toISOString() } : {}), updatedAt: new Date().toISOString() };
    posts[key] = post;
    await save(posts);
    return post;
  });
}

/**
 * Take a scheduled post back before it goes out. Upload-Post drops the job and the Short returns to
 * the review queue, as if it had not been approved. A post that has already started cannot be stopped.
 */
export async function cancelScheduled(key: string, doFetch: Fetch = fetch): Promise<void> {
  const posts = await load();
  const post = posts[key];
  if (!post) throw new UserError('That post is not on the schedule.', 404);
  if (post.status !== 'scheduled' || !post.jobId) throw new UserError(post.status === 'posted' ? 'That one has already gone out.' : 'That one is not waiting to go out.');
  const res = await doFetch(`${API}/uploadposts/schedule/${encodeURIComponent(post.jobId)}`, { method: 'DELETE', headers: { Authorization: `Apikey ${env('UPLOAD_POST_API_KEY')}` } });
  // 404 means Upload-Post no longer has it: check whether that is because it went out.
  if (!res.ok && res.status !== 404) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new UserError(body.error ?? body.message ?? `Upload-Post would not cancel it (${res.status}).`, 502);
  }
  if (res.status === 404 && post.at && new Date(post.at).getTime() <= Date.now() + 60_000) throw new UserError('Too late: it is going out now.');
  await locked(async () => {
    const fresh = await load();
    delete fresh[key];
    await save(fresh);
  });
}

/** The creator passed on a Short. A reason other than "duplicate" teaches the picker. */
export async function skip(req: { sessionId: string; editId: string; why?: string; duplicate?: boolean }): Promise<Post> {
  const { edit, dir } = await readEdit(req.sessionId, req.editId);
  const channel = (await sessionInfo(dir)).channel;
  const key = `${req.sessionId}/${req.editId}`;
  const post = await locked(async () => {
    const posts = await load();
    const was = posts[key];
    if (was && was.status !== 'failed' && was.status !== 'skipped') throw new UserError('That Short is already sent to be posted.');
    const next: Post = { key, channel, sessionId: req.sessionId, editId: req.editId, title: edit.title, status: 'skipped', platforms: [], ...(req.duplicate ? { duplicate: true } : {}), updatedAt: new Date().toISOString() };
    posts[key] = next;
    await save(posts);
    return { next, firstTime: !was };
  });
  if (post.firstTime && !req.duplicate) await addVerdict(verdictFor(edit, false, (req.why ?? '').slice(0, 300)), channel).catch(() => undefined);
  return post.next;
}
