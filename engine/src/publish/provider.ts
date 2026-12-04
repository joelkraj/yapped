import type { PublishPlatform } from '@yapped/shared';

/**
 * What Upload-Post's replies prove, read one destination at a time, and the read-only calls that find
 * out what happened to a request whose answer was lost.
 *
 * The rule throughout: a reply proves only what it says. A 2xx with no job, no request id and nothing
 * about the platform proves the request arrived, not that anything was posted. A platform still queued
 * is not posted. "Skipped" is not posted. Only a platform marked successful is a published post.
 */

export const API = 'https://api.upload-post.com/api';
type Fetch = typeof fetch;

export interface PlatformReply {
  platform?: string;
  success?: boolean;
  /** Per platform: queued, processing, completed, failed, retryable, skipped. */
  status?: string;
  url?: string;
  post_url?: string | null;
  post_id?: string;
  /** The same id, as a finished upload and the history name it. */
  platform_post_id?: string | string[] | null;
  error?: string;
  error_message?: string | null;
  message?: string;
  request_id?: string;
  job_id?: string;
  external_id?: string;
  upload_timestamp?: string;
}

/** Where a post can be watched, if Upload-Post said. A private upload has no address, only a sentence saying so; YouTube's can be made from its id. */
export function linkOf(r: PlatformReply): string | undefined {
  const given = [r.post_url, r.url].find((u) => u && /^https?:/.test(u));
  if (given) return given;
  const id = postIdOf(r);
  return r.success && r.platform === 'youtube' && id && /^[\w-]{6,20}$/.test(id) ? `https://www.youtube.com/shorts/${id}` : undefined;
}

const postIdOf = (r: PlatformReply) => r.post_id ?? (typeof r.platform_post_id === 'string' ? r.platform_post_id : Array.isArray(r.platform_post_id) ? r.platform_post_id[0] : undefined);

const WORKING = ['queued', 'processing', 'retryable', 'pending', 'in_progress', 'scheduled', 'uploading'];

/** What a reply says about one platform. */
export type PlatformEvidence =
  | { kind: 'published'; url?: string; postId?: string; publishedAt?: string }
  | { kind: 'failed'; error: string; skipped: boolean }
  | { kind: 'pending' }
  | { kind: 'absent' };

/** Read one platform out of a reply's results, given as a list (status, history) or keyed by platform (upload). */
export function readPlatform(results: PlatformReply[] | Record<string, PlatformReply> | undefined, platform: PublishPlatform): PlatformEvidence {
  const list = Array.isArray(results) ? results : Object.entries(results ?? {}).map(([name, r]) => ({ ...r, platform: r?.platform ?? name }));
  const mine = list.filter((r) => r && r.platform === platform);
  // A success anywhere in the list wins: history can hold a failed try before the one that went out.
  const won = mine.find((r) => r.success === true);
  if (won) {
    const url = linkOf(won);
    const postId = postIdOf(won);
    return { kind: 'published', ...(url ? { url } : {}), ...(postId ? { postId } : {}), ...(won.upload_timestamp ? { publishedAt: won.upload_timestamp } : {}) };
  }
  const last = mine[mine.length - 1];
  if (!last) return { kind: 'absent' };
  if (WORKING.includes(last.status ?? '')) return { kind: 'pending' };
  if (last.success === false || last.status === 'failed' || last.status === 'skipped')
    return { kind: 'failed', error: last.error ?? last.error_message ?? last.message ?? (last.status === 'skipped' ? 'Upload-Post skipped it.' : 'failed'), skipped: last.status === 'skipped' };
  return { kind: 'absent' };
}

// ---------- Rate limits and backoff ----------

const HOUR = 3_600_000;

/** A delay that doubles with each try and never grows past its cap. */
export function backoffMs(tries: number, base = 30_000, cap = 30 * 60_000): number {
  return Math.min(cap, base * 2 ** Math.max(0, tries - 1));
}

/**
 * How long the provider asked us to wait, from Retry-After or the rate-limit headers, kept between a
 * second and six hours so a strange header can neither cause a storm nor stall posting for days.
 * `exhausted` means the limit is used up even though this reply was fine.
 */
export function rateInfo(headers: Headers | undefined, now: number): { waitMs?: number; exhausted: boolean } {
  if (!headers) return { exhausted: false };
  const clamp = (ms: number) => Math.min(6 * HOUR, Math.max(1000, ms));
  const after = headers.get('retry-after');
  let waitMs: number | undefined;
  if (after) {
    const seconds = Number(after);
    const date = Date.parse(after);
    if (Number.isFinite(seconds)) waitMs = clamp(seconds * 1000);
    else if (Number.isFinite(date)) waitMs = clamp(date - now);
  }
  const reset = headers.get('x-ratelimit-reset') ?? headers.get('ratelimit-reset');
  const remaining = headers.get('x-ratelimit-remaining') ?? headers.get('ratelimit-remaining');
  const exhausted = remaining !== null && Number(remaining) <= 0;
  if (waitMs === undefined && reset !== null && Number.isFinite(Number(reset))) {
    const value = Number(reset);
    // Some send an epoch in seconds, some in milliseconds, some the seconds left.
    waitMs = clamp(value > 1e12 ? value - now : value > 1e9 ? value * 1000 - now : value * 1000);
  }
  return { ...(waitMs !== undefined ? { waitMs } : {}), exhausted };
}

// ---------- Receipts ----------

const KEEP = ['success', 'message', 'error', 'job_id', 'request_id', 'status', 'scheduled_date', 'total_platforms', 'external_id'];
const KEEP_RESULT = ['platform', 'success', 'status', 'url', 'post_url', 'post_id', 'platform_post_id', 'error', 'error_message', 'message', 'upload_timestamp'];

const pick = (value: unknown, keys: string[]) =>
  Object.fromEntries(Object.entries((value && typeof value === 'object' ? value : {}) as Record<string, unknown>).filter(([k, v]) => keys.includes(k) && v !== undefined).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 500) : v]));

/** The parts of a reply worth keeping as evidence. Nothing else a reply carries is stored. */
export function receiptOf(body: unknown): Record<string, unknown> {
  const out = pick(body, KEEP);
  const results = (body as { results?: unknown } | undefined)?.results;
  if (Array.isArray(results)) out.results = results.slice(0, 20).map((r) => pick(r, KEEP_RESULT));
  else if (results && typeof results === 'object') out.results = Object.fromEntries(Object.entries(results).slice(0, 20).map(([k, r]) => [k, pick(r, KEEP_RESULT)]));
  return out;
}

// ---------- Sending ----------

export type UploadStatus =
  /** Accepted with a time of its own: Upload-Post now owns the timer. */
  | 'scheduled'
  /** Accepted and still being worked on. */
  | 'processing'
  | 'published'
  /** The provider definitely did not post it. */
  | 'failed'
  /** Accepted, but the reply proves nothing about the post. */
  | 'unknown'
  | 'auth'
  /** Refused for this destination in a way a retry will not fix. */
  | 'refused'
  | 'rate-limited'
  /** The provider broke while handling it: it may or may not have been accepted. */
  | 'server-error';

export interface UploadOutcome {
  status: UploadStatus;
  httpStatus: number;
  jobId?: string;
  /** Upload-Post's own request id, kept apart from ours. */
  providerRequestId?: string;
  evidence: PlatformEvidence;
  error?: string;
  waitMs?: number;
  /** The limit is used up: send nothing more until waitMs has passed. */
  exhausted?: boolean;
  receipt: Record<string, unknown>;
}

interface UploadBody {
  success?: boolean;
  message?: string;
  error?: string;
  job_id?: string;
  request_id?: string;
  results?: Record<string, PlatformReply> | PlatformReply[];
}

/** What one upload reply, for one destination, proves. */
export function readUploadReply(httpStatus: number, headers: Headers | undefined, raw: unknown, platform: PublishPlatform, scheduled: boolean, now = Date.now()): UploadOutcome {
  const body = (raw && typeof raw === 'object' ? raw : {}) as UploadBody;
  const receipt = receiptOf(body);
  const rate = rateInfo(headers, now);
  const said = body.message ?? body.error;
  const base = { httpStatus, receipt, ...(rate.waitMs !== undefined ? { waitMs: rate.waitMs } : {}), ...(rate.exhausted ? { exhausted: true } : {}) };
  const none: PlatformEvidence = { kind: 'absent' };
  if (httpStatus === 401 || (httpStatus === 403 && /api.?key|unauthori[sz]ed|invalid.*key/i.test(said ?? ''))) return { ...base, status: 'auth', evidence: none, error: said ?? `Upload-Post said ${httpStatus}` };
  if (httpStatus === 429) return { ...base, status: 'rate-limited', evidence: none, error: said ?? 'Too many requests' };
  if (httpStatus >= 500) return { ...base, status: 'server-error', evidence: none, error: said ?? `Upload-Post said ${httpStatus}` };
  if (httpStatus === 403) return { ...base, status: 'refused', evidence: none, error: said ?? 'Upload-Post refused it' };
  if (httpStatus < 200 || httpStatus >= 300 || body.success === false) return { ...base, status: 'failed', evidence: none, error: said ?? `Upload-Post said ${httpStatus}` };
  const ids = { ...(body.job_id ? { jobId: body.job_id } : {}), ...(body.request_id ? { providerRequestId: body.request_id } : {}) };
  const evidence = readPlatform(body.results, platform);
  if (evidence.kind === 'published') return { ...base, ...ids, status: 'published', evidence };
  if (evidence.kind === 'failed') return { ...base, ...ids, status: 'failed', evidence, error: evidence.error };
  // A job id means the request became a job; only one with a time of its own waits for that time.
  if (body.job_id) return { ...base, ...ids, status: scheduled ? 'scheduled' : 'processing', evidence };
  if (body.request_id || evidence.kind === 'pending') return { ...base, ...ids, status: 'processing', evidence };
  // A 2xx that names no job, no request and says nothing about the platform proves nothing was posted.
  return { ...base, ...ids, status: 'unknown', evidence, error: 'Upload-Post accepted the request but said nothing about the post.' };
}

// ---------- Finding out ----------

export interface LookupAsk {
  platform: PublishPlatform;
  jobId?: string;
  /** Every request id the submission may be filed under: ours, and the provider's. */
  requestIds: string[];
  /** History is searched by these. */
  externalIds: string[];
  /** For matching a schedule whose job id was never heard: the Upload-Post profile, the time and the caption. */
  uploadPostProfile?: string;
  scheduledAt?: string;
  caption?: string;
}

export interface Lookup {
  evidence: PlatformEvidence;
  /** What the job as a whole is doing, when the status call said. */
  job?: 'scheduled' | 'processing' | 'completed' | 'failed' | 'cancelled';
  jobId?: string;
  providerRequestId?: string;
  /** Whether the job is in the provider's list of scheduled posts; unset when the list could not be read. */
  inSchedule?: boolean;
  problem?: 'auth' | 'rate-limited';
  waitMs?: number;
  /** Every call answered. When false, finding nothing proves nothing. */
  complete: boolean;
  asked: string[];
}

interface StatusBody {
  status?: string;
  job_id?: string;
  request_id?: string;
  results?: PlatformReply[];
}

/**
 * Ask Upload-Post, read-only, what became of a submission: its status by job or request id, then its
 * upload history, then the list of scheduled posts. Stops at the first definite answer.
 */
export async function lookup(ask: LookupAsk, apiKey: string, doFetch: Fetch, opts: { now?: number; timeoutMs?: number } = {}): Promise<Lookup> {
  const now = opts.now ?? Date.now();
  const headers = { Authorization: `Apikey ${apiKey}` };
  const out: Lookup = { evidence: { kind: 'absent' }, complete: true, asked: [] };
  const get = async (url: string): Promise<{ status: number; body: unknown; headers?: Headers } | null> => {
    out.asked.push(url.replace(API, ''));
    try {
      const res = await doFetch(url, { headers, signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000) });
      return { status: res.status, body: await res.json().catch(() => ({})), headers: res.headers };
    } catch {
      out.complete = false;
      return null;
    }
  };
  /** True when the answer stops the lookup: the key was refused or we were told to slow down. */
  const stopper = (res: { status: number; headers?: Headers }) => {
    if (res.status === 401) out.problem = 'auth';
    else if (res.status === 429) {
      out.problem = 'rate-limited';
      const wait = rateInfo(res.headers, now).waitMs;
      if (wait !== undefined) out.waitMs = wait;
    } else if (res.status >= 500) out.complete = false;
    return out.problem !== undefined;
  };

  // 1. The status of the job, or of the request.
  const queries = [...(ask.jobId ? [`job_id=${encodeURIComponent(ask.jobId)}`] : []), ...ask.requestIds.map((id) => `request_id=${encodeURIComponent(id)}`)];
  for (const query of queries) {
    const res = await get(`${API}/uploadposts/status?${query}`);
    if (!res) continue;
    if (stopper(res)) return out;
    if (res.status < 200 || res.status >= 300) continue;
    const body = res.body as StatusBody;
    if (body.job_id) out.jobId = body.job_id;
    if (body.request_id) out.providerRequestId = body.request_id;
    const job = body.status?.toLowerCase();
    if (job === 'completed' || job === 'failed' || job === 'cancelled' || job === 'canceled') out.job = job === 'canceled' ? 'cancelled' : (job as Lookup['job']);
    else if (job === 'scheduled') out.job = 'scheduled';
    else if (job && WORKING.includes(job)) out.job = 'processing';
    out.evidence = readPlatform(body.results, ask.platform);
    if (out.evidence.kind === 'published' || out.evidence.kind === 'failed') return out;
    // A failed job that says nothing about this platform failed it too.
    if (out.job === 'failed') {
      out.evidence = { kind: 'failed', error: 'Upload-Post could not post it.', skipped: false };
      return out;
    }
    if (out.job) break;
  }

  // 2. The upload history, filed under the external id.
  for (const externalId of ask.externalIds) {
    const res = await get(`${API}/uploadposts/history?external_id=${encodeURIComponent(externalId)}&limit=20`);
    if (!res) continue;
    if (stopper(res)) return out;
    if (res.status < 200 || res.status >= 300) continue;
    const rows = ((res.body as { history?: PlatformReply[] }).history ?? []).filter((row) => !row.external_id || ask.externalIds.includes(row.external_id));
    const seen = readPlatform(rows, ask.platform);
    for (const row of rows) if (row.platform === ask.platform && row.request_id) out.providerRequestId ??= row.request_id;
    if (seen.kind === 'published' || seen.kind === 'failed') {
      out.evidence = seen;
      return out;
    }
    if (seen.kind === 'pending' && out.evidence.kind === 'absent') out.evidence = seen;
  }

  // 3. The scheduled posts the provider still holds.
  const res = await get(`${API}/uploadposts/schedule`);
  if (res && stopper(res)) return out;
  if (res && res.status >= 200 && res.status < 300) {
    const body = res.body as unknown;
    const rows = (Array.isArray(body) ? body : ((body as { scheduled_posts?: unknown[]; posts?: unknown[] })?.scheduled_posts ?? (body as { posts?: unknown[] })?.posts ?? [])) as {
      job_id?: string;
      request_id?: string;
      external_id?: string;
      scheduled_date?: string;
      profile_username?: string;
      title?: string;
      platforms?: string[];
      platform?: string | string[];
    }[];
    const minute = (iso?: string) => (iso ? Math.round(Date.parse(iso) / 60_000) : NaN);
    const match = rows.find(
      (row) =>
        (ask.jobId && row.job_id === ask.jobId) ||
        (row.request_id && ask.requestIds.includes(row.request_id)) ||
        (row.external_id && ask.externalIds.includes(row.external_id)) ||
        (!ask.jobId &&
          ask.uploadPostProfile &&
          row.profile_username === ask.uploadPostProfile &&
          minute(row.scheduled_date) === minute(ask.scheduledAt) &&
          row.title === ask.caption &&
          [row.platforms, row.platform].flat().includes(ask.platform)),
    );
    out.inSchedule = !!match;
    if (match?.job_id) out.jobId ??= match.job_id;
  } else if (res) out.complete = res.status === 404 ? out.complete : false;
  return out;
}

export type CancelOutcome = { status: 'cancelled' | 'gone' | 'auth' | 'refused' | 'unreachable'; httpStatus?: number; error?: string; receipt?: Record<string, unknown> };

/** Ask Upload-Post to drop a scheduled job. "gone" means it no longer has it: that alone does not say whether it went out. */
export async function cancelJob(jobId: string, apiKey: string, doFetch: Fetch, timeoutMs = 20_000): Promise<CancelOutcome> {
  let res: Response;
  try {
    res = await doFetch(`${API}/uploadposts/schedule/${encodeURIComponent(jobId)}`, { method: 'DELETE', headers: { Authorization: `Apikey ${apiKey}` }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    return { status: 'unreachable', error: err instanceof Error ? err.message : String(err) };
  }
  const body = await res.json().catch(() => ({}));
  const receipt = receiptOf(body);
  const said = (body as { error?: string; message?: string }).error ?? (body as { message?: string }).message;
  if (res.ok) return { status: 'cancelled', httpStatus: res.status, receipt };
  if (res.status === 404) return { status: 'gone', httpStatus: 404, receipt };
  if (res.status === 401) return { status: 'auth', httpStatus: 401, error: said ?? 'Upload-Post refused the API key', receipt };
  if (res.status >= 500) return { status: 'unreachable', httpStatus: res.status, error: said ?? `Upload-Post said ${res.status}`, receipt };
  return { status: 'refused', httpStatus: res.status, error: said ?? `Upload-Post would not cancel it (${res.status}).`, receipt };
}
