import type http from 'node:http';
import { budgetBlock } from './budget/budget.js';
import { projectsDir, repoRoot } from './config.js';
import { callbacks, estimate, localDay, modelByDefault, paidSteps, prepareDay, prepStatus, videoReadsOn, type EstimateWhat, type PrepareDeps, type PrepareInput, type PrepResult } from './day.js';
import type { Guard } from './guard.js';
import { readJson, sendJson, UserError } from './http-util.js';
import type { Stock } from './production/showrunner.js';

/**
 * The day over HTTP (mounted by P14 after handleStream):
 *
 * - GET  /api/day?day=YYYY-MM-DD: { day, status (prepared, preparing, or why not), paid (the steps that
 *   cost money), stock (unplayed decks per kind), keeper? }. File reads only: opening Today costs nothing.
 * - GET  /api/day/estimate?what=games|sharpen|read|day: { lines, budget, blocked } before a priced press.
 * - POST /api/day/prepare { day?, model?, readVideos?, minutes? }: prepare the day (today or tomorrow).
 *   model false is the one free press; true asks for the paid steps and answers 409 with the budget's
 *   sentence when the models budget is spent; left out, the producer's model decides (on when a key is
 *   set), and a spent budget falls back to the plain rules and says so. A couple of presses a minute.
 * - GET  /api/day/callbacks?day=: the lines born on the latest show that ended that day or the day
 *   before, less those the pair record already keeps.
 */

export interface DayRouteOptions {
  projects?: string;
  repo?: string;
  now?: () => number;
  timeZone?: string;
  /** Handed to prepareDay: P16's sharpen and readVideo, and a test's fakes. */
  deps?: PrepareDeps;
  /** prepareDay itself (a test's stand-in). */
  prepare?: (input: PrepareInput, deps: PrepareDeps) => Promise<PrepResult>;
  /** Why the models budget allows no call now (budget.ts by default). */
  modelBudget?: () => string | null;
  /** Whether the producer's model is on by default (a key is set and YAPPED_SHOWRUNNER_MODEL is not off). */
  modelOn?: () => Promise<boolean> | boolean;
  /** Unplayed decks per kind (file reads). */
  stock?: () => Promise<Stock | null>;
  /** The publish keeper's state (P17), when it has one. */
  keeper?: () => Promise<unknown>;
  /** Whether a language-model key / a Gemini key is set, for the paid steps list (never a value). */
  hasLlm?: () => boolean;
  hasGemini?: () => boolean;
  canon?: () => Promise<string[]>;
}

const ESTIMATES: readonly EstimateWhat[] = ['games', 'sharpen', 'read', 'day'];

function dayOfAsk(asked: unknown, now: number, timeZone: string | undefined, onlyNear: boolean): string {
  const today = localDay(now, timeZone);
  if (asked === undefined || asked === null || asked === '') return today;
  const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const at = typeof asked === 'string' && /^\d{4}-\d\d-\d\d$/.test(asked) ? Date.parse(`${asked}T12:00:00Z`) : NaN;
  // (A day the calendar has: "2026-13-45" is shaped like one and is not.)
  if (typeof asked !== 'string' || !Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== asked) throw new UserError('A day is written like 2026-12-09.');
  if (onlyNear && asked !== today && asked !== tomorrow) throw new UserError(`A day can be prepared for today (${today}) or tomorrow (${tomorrow}).`);
  return asked;
}

async function stockNow(projects: string, repo: string, now: number): Promise<Stock | null> {
  const { gatherResearch } = await import('./production/research.js');
  const { stock } = await import('./production/showrunner.js');
  return stock(await gatherResearch({ now, projects, repo, trends: async () => null, pair: false }));
}

export async function handleDay(req: http.IncomingMessage, res: http.ServerResponse, url: URL, guard: Pick<Guard, 'tooMany'> | undefined, opts: DayRouteOptions = {}): Promise<boolean> {
  const { pathname } = url;
  if (pathname !== '/api/day' && !pathname.startsWith('/api/day/')) return false;
  const now = () => opts.now?.() ?? Date.now();
  const projects = opts.projects ?? projectsDir;
  const repo = opts.repo ?? repoRoot;
  const timeZone = opts.timeZone;

  if (pathname === '/api/day' && req.method === 'GET') {
    const day = dayOfAsk(url.searchParams.get('day'), now(), timeZone, false);
    const [status, stock, keeper] = await Promise.all([
      prepStatus(day, { projects, now: now(), ...(timeZone ? { timeZone } : {}) }),
      (opts.stock ?? (() => stockNow(projects, repo, now())))().catch(() => null),
      opts.keeper ? opts.keeper().catch(() => null) : Promise.resolve(undefined),
    ]);
    sendJson(res, 200, { day, status, paid: paidSteps({ ...(opts.hasLlm ? { hasLlm: opts.hasLlm } : {}), ...(opts.hasGemini ? { hasGemini: opts.hasGemini } : {}) }), stock, ...(keeper !== undefined ? { keeper } : {}) });
    return true;
  }

  if (pathname === '/api/day/estimate' && req.method === 'GET') {
    const what = (url.searchParams.get('what') ?? 'day') as EstimateWhat;
    if (!ESTIMATES.includes(what)) throw new UserError('Say what to estimate: games, sharpen, read or day.');
    sendJson(res, 200, estimate({ what, now: now() }));
    return true;
  }

  if (pathname === '/api/day/prepare' && req.method === 'POST') {
    const body = await readJson<{ day?: unknown; model?: unknown; readVideos?: unknown; minutes?: unknown }>(req).catch(() => {
      throw new UserError('Send { day?, model?, readVideos? } as JSON.');
    });
    if (body.model !== undefined && typeof body.model !== 'boolean') throw new UserError('model is true or false.');
    if (body.readVideos !== undefined && typeof body.readVideos !== 'boolean') throw new UserError('readVideos is true or false.');
    if (body.minutes !== undefined && (typeof body.minutes !== 'number' || !Number.isFinite(body.minutes) || body.minutes < 60 || body.minutes > 300)) throw new UserError('Say how many minutes, 60 to 300.');
    const day = dayOfAsk(body.day, now(), timeZone, true);
    if (typeof guard?.tooMany === 'function' && guard.tooMany('day-prepare', 2)) {
      sendJson(res, 429, { error: 'The day was prepared a moment ago. Wait a minute.' });
      return true;
    }
    // The model asked for by hand with its budget spent: said, and nothing run.
    if (body.model === true) {
      const spent = (opts.modelBudget ?? (() => budgetBlock('models')))();
      if (spent) {
        sendJson(res, 409, { error: spent });
        return true;
      }
    }
    const model = typeof body.model === 'boolean' ? body.model : await (opts.modelOn ?? modelByDefault)();
    const readVideos = model && (typeof body.readVideos === 'boolean' ? body.readVideos : videoReadsOn());
    const deps: PrepareDeps = { projects, repo, ...(timeZone ? { timeZone } : {}), ...(opts.modelBudget ? { modelBudget: opts.modelBudget } : {}), ...opts.deps };
    const result = await (opts.prepare ?? prepareDay)({ day, model, readVideos, by: 'button', now: now(), ...(typeof body.minutes === 'number' ? { minutes: Math.round(body.minutes) } : {}) }, deps);
    sendJson(res, 200, result);
    return true;
  }

  if (pathname === '/api/day/callbacks' && req.method === 'GET') {
    const day = dayOfAsk(url.searchParams.get('day'), now(), timeZone, false);
    sendJson(res, 200, await callbacks({ day, projects, ...(opts.canon ? { canon: opts.canon } : {}) }));
    return true;
  }

  return false;
}
