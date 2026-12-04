import { createHash } from 'node:crypto';

/**
 * A stand-in for Upload-Post, for tests: nothing here leaves the machine.
 *
 * It keeps jobs the way the real service is documented to: an upload becomes a job with a job id and
 * a request id; one with a scheduled_date waits for that time, the rest finish on the next look; an
 * Idempotency-Key seen in the last 24 hours replays the first reply instead of making a second job.
 * Replies are shaped like the ones the engine has had from the real service (see posting.test.ts and
 * results.test.ts). Each test can script what the next upload or cancel does.
 */

export type UploadScript =
  | 'accept'
  /** The job is made, then the answer is lost (a local timeout after the provider accepted). */
  | 'accept-then-lose-answer'
  /** The request never gets there. */
  | 'unreachable'
  | 'empty-200'
  | 'skipped'
  /** Accepted, and the platform then fails it. */
  | 'platform-fails'
  | 'reject-400'
  | 'auth-401'
  | 'forbidden-403'
  | 'rate-429'
  /** The provider breaks after making the job. */
  | 'server-500-after-accept';

export type CancelScript = 'ok' | 'lose-answer' | 'refuse';

export interface Job {
  jobId: string;
  requestId: string;
  ourRequestId?: string;
  externalId: string;
  user: string;
  platform: string;
  title: string;
  videoSha: string;
  scheduledAt?: string;
  state: 'scheduled' | 'processing' | 'published' | 'failed' | 'cancelled';
  error?: string;
  url?: string;
}

export interface Sent {
  method: string;
  url: string;
  headers: Record<string, string>;
  fields: Record<string, string[]>;
  videoSha?: string;
}

const sha = (bytes: ArrayBuffer) => createHash('sha256').update(Buffer.from(bytes)).digest('hex');
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

export class FakeUploadPost {
  sent: Sent[] = [];
  jobs: Job[] = [];
  uploadScript: UploadScript[] = [];
  cancelScript: CancelScript[] = [];
  analytics: Record<string, unknown> | 'fail' = {};
  /** The Upload-Post profiles and the accounts connected under each, for read-only discovery. */
  users: { username: string; social_accounts: Record<string, unknown> }[] = [];
  private keys = new Map<string, { at: number; status: number; body: unknown }>();
  private n = 0;

  constructor(public now: () => number = Date.now) {}

  get uploads() {
    return this.sent.filter((s) => s.method === 'POST' && s.url.endsWith('/api/upload'));
  }

  /** The provider's own timer: scheduled jobs whose time has come go out. */
  publishDue() {
    for (const job of this.jobs) if (job.state === 'scheduled' && Date.parse(job.scheduledAt!) <= this.now()) this.finish(job);
  }

  private finish(job: Job) {
    job.state = 'published';
    job.url = job.platform === 'youtube' ? undefined : `https://www.${job.platform}.com/@${job.user}/video/${job.jobId}`;
  }

  fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>));
    const fields: Record<string, string[]> = {};
    let videoSha: string | undefined;
    if (init.body instanceof FormData) {
      for (const [k, v] of init.body.entries()) {
        if (typeof v === 'string') (fields[k] ??= []).push(v);
        else if (k === 'video') videoSha = sha(await v.arrayBuffer());
      }
    }
    this.sent.push({ method, url, headers, fields, ...(videoSha ? { videoSha } : {}) });
    const path = new URL(url).pathname;
    const query = new URL(url).searchParams;

    if (method === 'POST' && path === '/api/upload') return this.upload(headers, fields, videoSha ?? '');
    if (method === 'GET' && path === '/api/uploadposts/status') {
      this.publishDue();
      const job = this.jobs.find((j) => (query.get('job_id') && j.jobId === query.get('job_id')) || (query.get('request_id') && (j.requestId === query.get('request_id') || j.ourRequestId === query.get('request_id'))));
      if (!job) return json({ success: false, message: 'Job not found' }, 404);
      if (job.state === 'processing') this.finish(job);
      return json({ request_id: job.requestId, job_id: job.jobId, status: this.statusOf(job), results: this.resultsOf(job) });
    }
    if (method === 'GET' && path === '/api/uploadposts/history') {
      this.publishDue();
      const rows = this.jobs
        .filter((j) => j.externalId === query.get('external_id') && (j.state === 'published' || j.state === 'failed'))
        .map((j) => ({ platform: j.platform, success: j.state === 'published', post_url: j.url ?? null, request_id: j.requestId, external_id: j.externalId, ...(j.error ? { error_message: j.error } : {}) }));
      return json({ history: rows });
    }
    if (method === 'GET' && path === '/api/uploadposts/schedule') {
      this.publishDue();
      return json(this.jobs.filter((j) => j.state === 'scheduled').map((j) => ({ job_id: j.jobId, scheduled_date: j.scheduledAt, profile_username: j.user, title: j.title, platforms: [j.platform] })));
    }
    const cancel = path.match(/^\/api\/uploadposts\/schedule\/(.+)$/);
    if (method === 'DELETE' && cancel) {
      this.publishDue();
      const job = this.jobs.find((j) => j.jobId === decodeURIComponent(cancel[1]!));
      const script = this.cancelScript.shift() ?? 'ok';
      if (script === 'refuse') return json({ success: false, message: 'Too late to cancel' }, 409);
      if (!job || job.state !== 'scheduled') return json({ success: false, message: 'Not found' }, 404);
      job.state = 'cancelled';
      if (script === 'lose-answer') throw new TypeError('fetch failed');
      return json({ success: true });
    }
    if (method === 'GET' && path === '/api/uploadposts/users') return json({ success: true, profiles: this.users });
    const stats = path.match(/^\/api\/uploadposts\/post-analytics\/(.+)$/);
    if (method === 'GET' && stats) {
      if (this.analytics === 'fail') return json({ error: 'upstream' }, 502);
      return json(this.analytics);
    }
    return json({ message: 'not found' }, 404);
  }) as typeof fetch;

  private statusOf(job: Job) {
    return job.state === 'published' || job.state === 'failed' ? 'completed' : job.state === 'scheduled' ? 'scheduled' : job.state === 'cancelled' ? 'cancelled' : 'processing';
  }

  private resultsOf(job: Job) {
    if (job.state === 'published') return [{ platform: job.platform, success: true, status: 'completed', post_url: job.url ?? null, ...(job.platform === 'youtube' ? { post_id: `yt${job.jobId}`.slice(0, 11).padEnd(11, 'x') } : {}) }];
    if (job.state === 'failed') return [{ platform: job.platform, success: false, status: 'failed', error_message: job.error }];
    if (job.state === 'cancelled') return [];
    return [{ platform: job.platform, success: false, status: job.state === 'scheduled' ? 'scheduled' : 'processing' }];
  }

  private upload(headers: Record<string, string>, fields: Record<string, string[]>, videoSha: string): Response {
    const key = headers['Idempotency-Key'];
    const seen = key ? this.keys.get(key) : undefined;
    if (seen && this.now() - seen.at < 24 * 3_600_000) return json(seen.body, seen.status);
    const script = this.uploadScript.shift() ?? 'accept';
    const platform = fields['platform[]']?.[0] ?? '?';
    if (script === 'unreachable') throw new TypeError('fetch failed');
    if (script === 'reject-400') return json({ success: false, message: 'Invalid caption' }, 400);
    if (script === 'auth-401') return json({ success: false, message: 'Invalid API key' }, 401);
    if (script === 'forbidden-403') return json({ success: false, message: 'TikTok needs a paid plan' }, 403);
    if (script === 'rate-429') return json({ success: false, message: 'Rate limit exceeded' }, 429, { 'retry-after': '120', 'x-ratelimit-remaining': '0' });
    if (script === 'empty-200') return json({ success: true, results: {} });
    if (script === 'skipped') return json({ success: true, results: { [platform]: { success: false, status: 'skipped', message: 'Platform not connected for this profile' } } });
    this.n += 1;
    const job: Job = {
      jobId: `job-${this.n}`,
      requestId: `prov-${this.n}`,
      ...(fields.request_id?.[0] ? { ourRequestId: fields.request_id[0] } : {}),
      externalId: fields.external_id?.[0] ?? '',
      user: fields.user?.[0] ?? '',
      platform,
      title: fields.title?.[0] ?? '',
      videoSha,
      ...(fields.scheduled_date?.[0] ? { scheduledAt: fields.scheduled_date[0] } : {}),
      state: fields.scheduled_date?.[0] ? 'scheduled' : 'processing',
      ...(script === 'platform-fails' ? { error: 'quota exceeded' } : {}),
    };
    if (script === 'platform-fails') job.state = 'failed';
    this.jobs.push(job);
    const body = { success: true, job_id: job.jobId, request_id: job.requestId, ...(job.scheduledAt ? { scheduled_date: job.scheduledAt } : { message: 'Upload initiated in background' }) };
    if (key) this.keys.set(key, { at: this.now(), status: 202, body });
    if (script === 'accept-then-lose-answer') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    if (script === 'server-500-after-accept') return json({ success: false, message: 'Internal Server Error' }, 500);
    return json(body, 202);
  }
}

/** Make any real network call in a test fail loudly. */
export function forbidNetwork() {
  globalThis.fetch = (async (input: unknown) => {
    throw new Error(`A test tried to reach the network: ${String(input)}`);
  }) as typeof fetch;
}
