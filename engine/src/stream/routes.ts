import type http from 'node:http';
import type { PresetId } from '@yapped/shared';
import { projectsDir, repoRoot } from '../config.js';
import type { Guard } from '../guard.js';
import { sendJson, UserError } from '../http-util.js';
import { engineShows } from '../show/show-link.js';
import { ShowError, type Shows } from '../show/shows.js';
import { gather, isDay, loadSources, localDay, readTopics, type Fetcher } from './candidates.js';
import { addToInbox, dropFromInbox, listInbox, readPicture } from './inbox.js';
import { forecastOf, nudgeSec, type ShowPurpose, type StreamPlan } from './plan.js';
import { chapters, runSheet } from './sheet.js';
import { editPlan, inTurn, loadPlan, planForDay, PlanError, refreshForDay, savePlan, type DayDeps } from './store.js';

/**
 * The stream's routes: the day's topics, Joel's inbox, the plan and his edits to it, the show made from
 * it for a run-through or for tonight, the run sheet, the chapters of a played show, and the voice
 * forecast.
 *
 * Called by the engine's server after its guard has passed the request (token, origin), so every route
 * here is the studio's. Returns true when it answered. Nothing here spends: the topics come from public
 * feeds (and YouTube's free quota), the plan is plain rules, and the forecast reads the ledger. The model's
 * part (sharpening, video reads) is handleStreamModel's.
 */

export interface StreamRouteOptions extends DayDeps {
  /** The time it is, for "today" and for everything stamped. */
  clock?: () => number;
  /** How public feeds and oEmbed are reached (tests hand a stand-in). */
  fetch?: Fetcher;
  /** The shows a plan is turned into. The engine's own by default. */
  shows?: () => Shows;
}

const INBOX_ID = /^\/api\/stream\/inbox\/([a-f0-9]{12})$/;
const PICTURE = /^\/api\/stream\/inbox\/picture\/([a-f0-9]{12})$/;
/** A pasted screenshot can be 2 MB, which is about 2.7 MB written as base64. */
const BODY_MAX = 4 * 1024 * 1024;

/** A request's JSON body, an object, of at most `max` bytes. */
async function body(req: http.IncomingMessage, max = 1_000_000): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).byteLength;
    if (size > max) throw new UserError('That is too big to send. A screenshot can be at most 2 MB.', 413);
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text || '{}');
  } catch {
    throw new UserError('That request could not be read.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new UserError('That request could not be read.');
  return parsed as Record<string, unknown>;
}

/** The day asked for, or today. A day that is not one is refused. */
function dayAsked(value: unknown, now: number): string {
  if (value === undefined || value === null || value === '') return localDay(now);
  if (!isDay(value)) throw new UserError('A day is written like 2026-12-09.');
  return value;
}

const PURPOSES = new Set<ShowPurpose>(['run-through', 'tonight']);

/** A plan's segments as the show store takes them. Its own flags ride along and are left out by the store. */
function showInput(plan: StreamPlan, purpose: ShowPurpose) {
  const presets: Record<string, PresetId> = {};
  for (const s of plan.segments) if (s.kind === 'challenge' && s.deckId && s.preset) presets[s.id] = s.preset;
  return {
    title: purpose === 'run-through' ? `${plan.title} (run-through)` : plan.title,
    segments: plan.segments.map((s) => ({
      id: s.id,
      kind: s.kind,
      title: s.title,
      ...(s.deckId ? { deckId: s.deckId } : {}),
      ...(s.briefId ? { briefId: s.briefId } : {}),
      budgetSec: s.minutes * 60,
      participation: s.participation,
      scene: s.scene,
      plan: { type: s.plan.type, items: s.plan.items, ...(s.plan.notes ? { notes: s.plan.notes } : {}) },
    })),
    presets,
    day: plan.day,
    purpose,
    rehearsal: purpose === 'run-through',
  };
}

/**
 * The show for a plan and a purpose. The one already made is given back while it is not over and has
 * either begun or was made from the plan as it is now. One that was not begun and was made before the
 * plan changed is put away (the show store's abandon) and made again; one that is over is followed by a
 * new one. A run-through is in rehearsal; tonight's is not.
 */
export async function showForPlan(plan: StreamPlan, purpose: ShowPurpose, shows: Shows): Promise<{ plan: StreamPlan; showId: string; made: boolean; said: string }> {
  const had = plan.shows[purpose];
  if (had) {
    let record = null;
    try {
      record = shows.get(had);
    } catch {
      record = null;
    }
    if (record && record.endedAt === null) {
      if (record.begunAt !== null || plan.showRevs?.[purpose] === plan.rev) return { plan, showId: had, made: false, said: record.begunAt !== null ? 'That show is already on.' : 'That show is ready.' };
      try {
        shows.abandon(had);
      } catch (err) {
        if (err instanceof ShowError) throw new UserError(`The plan changed, but its old show cannot be put away: ${err.message}`, err.status);
        throw err;
      }
    }
  }
  let made;
  try {
    made = shows.create(showInput(plan, purpose));
  } catch (err) {
    if (err instanceof ShowError) throw new UserError(`The plan could not be made into a show: ${err.message}`, 400);
    throw err;
  }
  plan.shows = { ...plan.shows, [purpose]: made.rundown.showId };
  plan.showRevs = { ...(plan.showRevs ?? {}), [purpose]: plan.rev };
  return { plan, showId: made.rundown.showId, made: true, said: had ? 'The plan changed, so the show was made again.' : 'Made.' };
}

export async function handleStream(req: http.IncomingMessage, res: http.ServerResponse, url: URL, guard: Guard, opts: StreamRouteOptions = {}): Promise<boolean> {
  const { pathname } = url;
  if (!pathname.startsWith('/api/stream/')) return false;
  // (The model's own routes are handleStreamModel's, mounted before this one.)
  if (pathname === '/api/stream/plan/sharpen' || pathname === '/api/stream/plan/read-video') return false;
  const now = () => (opts.clock ?? Date.now)();
  const projects = opts.projects ?? projectsDir;
  const repo = opts.repo ?? repoRoot;
  const deps: DayDeps = { ...opts, projects, repo };
  const shows = () => (opts.shows ?? engineShows)();
  const voice = () => (url.searchParams.get('voice') ? { voiceModel: url.searchParams.get('voice')! } : {});
  const planned = (plan: StreamPlan | null) => ({ plan, forecast: plan ? forecastOf(plan, voice(), now()) : null });
  const failed = (err: unknown) => (err instanceof ShowError ? new UserError(err.message, err.status) : err);
  const tooMany = (key: string, perMinute: number) => typeof guard?.tooMany === 'function' && guard.tooMany(key, perMinute);

  // ---- Topics ----
  if (pathname === '/api/stream/topics' && req.method === 'GET') {
    const day = dayAsked(url.searchParams.get('day'), now());
    sendJson(res, 200, { day, file: await readTopics(day, projects) });
    return true;
  }
  if (pathname === '/api/stream/topics/refresh' && req.method === 'POST') {
    const asked = await body(req);
    if (tooMany('stream-topics', 4)) {
      sendJson(res, 429, { error: 'The topics were gathered a moment ago. Wait a minute.' });
      return true;
    }
    const day = dayAsked(asked.day, now());
    const file = await gather(await loadSources(repo), { projects, day, now: now(), ...(opts.fetch ? { fetch: opts.fetch } : {}) });
    sendJson(res, 200, { day, file });
    return true;
  }

  // ---- Joel's inbox ----
  if (pathname === '/api/stream/inbox') {
    if (req.method === 'GET') {
      sendJson(res, 200, { finds: await listInbox({ projects }) });
      return true;
    }
    if (req.method === 'POST') {
      const input = await body(req, BODY_MAX);
      const find = await addToInbox({ url: input.url, text: input.text, author: input.author, via: input.via, note: input.note, pictureDataUrl: input.pictureDataUrl }, { projects, now: now(), ...(opts.fetch ? { fetch: opts.fetch } : {}) });
      sendJson(res, 200, { find });
      return true;
    }
    return false;
  }
  const picture = PICTURE.exec(pathname);
  if (picture && req.method === 'GET') {
    const found = await readPicture(picture[1]!, { projects });
    if (!found) throw new UserError('There is no such picture.', 404);
    res.writeHead(200, { 'content-type': found.mime, 'content-length': found.bytes.byteLength, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' });
    res.end(found.bytes);
    return true;
  }
  const inboxId = INBOX_ID.exec(pathname);
  if (inboxId && req.method === 'DELETE') {
    if (!(await dropFromInbox(inboxId[1]!, { projects }))) throw new UserError('That find is not in the inbox.', 404);
    sendJson(res, 200, { finds: await listInbox({ projects }) });
    return true;
  }

  // ---- The plan ----
  if (pathname === '/api/stream/plan') {
    if (req.method === 'GET') {
      const day = dayAsked(url.searchParams.get('day'), now());
      res.setHeader('cache-control', 'no-store');
      sendJson(res, 200, { day, ...planned(await loadPlan(day, projects)) });
      return true;
    }
    if (req.method === 'POST') {
      const asked = await body(req);
      const day = dayAsked(asked.day, now());
      if (asked.minutes !== undefined && (typeof asked.minutes !== 'number' || asked.minutes < 60 || asked.minutes > 300)) throw new UserError('A stream is planned at 60 to 300 minutes.');
      if ((await loadPlan(day, projects)) && asked.replace !== true) throw new UserError(`There is already a plan for ${day}. Refresh it (your edits are kept), or send replace: true to plan it again from the start.`, 409);
      const plan = await planForDay(day, { ...deps, now: now(), ...(typeof asked.minutes === 'number' ? { minutes: asked.minutes } : {}) });
      sendJson(res, 200, { day, ...planned(plan) });
      return true;
    }
    return false;
  }
  if (pathname === '/api/stream/plan/edit' && req.method === 'POST') {
    const asked = await body(req, BODY_MAX);
    const day = dayAsked(asked.day, now());
    const plan = await editPlan(day, asked, { projects, now: now() });
    sendJson(res, 200, { day, ...planned(plan) });
    return true;
  }
  if (pathname === '/api/stream/plan/refresh' && req.method === 'POST') {
    const asked = await body(req);
    const day = dayAsked(asked.day, now());
    const plan = await refreshForDay(day, { ...deps, now: now() });
    sendJson(res, 200, { day, ...planned(plan) });
    return true;
  }
  if (pathname === '/api/stream/plan/show' && req.method === 'POST') {
    const asked = await body(req);
    const day = dayAsked(asked.day, now());
    const purpose = asked.purpose as ShowPurpose;
    if (!PURPOSES.has(purpose)) throw new UserError("Say which show: purpose is 'run-through' or 'tonight'.");
    const answer = await inTurn(day, projects, async () => {
      const plan = await loadPlan(day, projects);
      if (!plan) throw new PlanError(`There is no plan for ${day} yet. Make one first.`, 404);
      const made = await showForPlan(plan, purpose, shows());
      if (made.made) await savePlan(made.plan, projects);
      return made;
    }).catch((err: unknown) => Promise.reject(failed(err)));
    const record = shows().get(answer.showId);
    sendJson(res, 200, { ok: true, said: answer.said, made: answer.made, show: record, plan: answer.plan });
    return true;
  }
  if (pathname === '/api/stream/plan/sheet' && req.method === 'GET') {
    const day = dayAsked(url.searchParams.get('day'), now());
    const plan = await loadPlan(day, projects);
    if (!plan) throw new UserError(`There is no plan for ${day} yet.`, 404);
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(runSheet(plan, forecastOf(plan, voice(), now())));
    return true;
  }
  if (pathname === '/api/stream/forecast' && req.method === 'GET') {
    const day = dayAsked(url.searchParams.get('day'), now());
    const plan = await loadPlan(day, projects);
    if (!plan) throw new UserError(`There is no plan for ${day} yet.`, 404);
    // The desk's pause-and-talk nudge comes with it (YAPPED_WATCH_NUDGE_SEC, 90 by default).
    sendJson(res, 200, { day, forecast: forecastOf(plan, voice(), now()), watchNudgeSec: nudgeSec() });
    return true;
  }

  // ---- After the show ----
  if (pathname === '/api/stream/chapters' && req.method === 'GET') {
    const showId = url.searchParams.get('show') ?? '';
    const offset = Number(url.searchParams.get('offsetSec') ?? 0);
    if (!Number.isFinite(offset) || offset < 0 || offset > 6 * 3600) throw new UserError('offsetSec is the seconds between Start Streaming and Begin.');
    try {
      const record = shows().get(showId);
      const said = chapters(record, await shows().history(showId), offset);
      sendJson(res, 200, { ...said, text: said.lines.join('\n') });
    } catch (err) {
      throw failed(err);
    }
    return true;
  }
  return false;
}
