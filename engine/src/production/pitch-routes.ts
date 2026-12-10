import type http from 'node:http';
import { budgetBlock } from '../budget/budget.js';
import { addInterest, forgetInterest, INTEREST_KINDS, loadInterests, setInterest, type InterestKind } from '../creator/interests.js';
import { localDay } from '../day.js';
import { readJson, sendJson, UserError } from '../http-util.js';
import { choosePitches, MINIMUM, pitchDay, readPitches, waitingPicks } from './pitches.js';

/**
 * The morning pitch and Joel's interest memory.
 * GET  /api/pitches            today's pitches (null when none yet)
 * POST /api/pitches            pitch today's games ({ fresh: true } pitches the open ones again)
 * POST /api/pitches/choose     { liked: [ids], passed: [ids] }: write the liked, pitch more when under four
 * GET  /api/interests          the interest memory
 * POST /api/interests          { topic, kind }: add one by hand
 * POST /api/interests/:id      { kind?, public? }
 * DELETE /api/interests/:id
 */
export async function handlePitches(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  const { pathname } = url;
  const day = url.searchParams.get('day') ?? localDay(Date.now());
  if (pathname === '/api/pitches' && req.method === 'GET') {
    sendJson(res, 200, { day, minimum: MINIMUM, pitches: await readPitches(day), waiting: await waitingPicks().catch(() => []) });
    return true;
  }
  if (pathname === '/api/pitches' && req.method === 'POST') {
    const body = await readJson<{ fresh?: boolean }>(req).catch(() => ({}) as { fresh?: boolean });
    const blocked = budgetBlock('models');
    if (blocked) throw new UserError(blocked, 429);
    sendJson(res, 200, { day, minimum: MINIMUM, pitches: await pitchDay(day, { fresh: body.fresh === true }) });
    return true;
  }
  if (pathname === '/api/pitches/choose' && req.method === 'POST') {
    const body = await readJson<{ liked?: string[]; passed?: string[] }>(req);
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    sendJson(res, 200, { day, minimum: MINIMUM, pitches: await choosePitches(day, { liked: list(body.liked), passed: list(body.passed) }) });
    return true;
  }
  if (pathname === '/api/interests' && req.method === 'GET') {
    sendJson(res, 200, await loadInterests());
    return true;
  }
  if (pathname === '/api/interests' && req.method === 'POST') {
    const body = await readJson<{ topic?: string; kind?: string }>(req);
    const row = await addInterest(String(body.topic ?? ''), (body.kind ?? 'confirmed') as InterestKind);
    if (!row) throw new UserError('Say what it is, and whether you are into it.');
    sendJson(res, 200, row);
    return true;
  }
  const one = pathname.match(/^\/api\/interests\/([\w-]+)$/);
  if (one && req.method === 'POST') {
    const body = await readJson<{ kind?: string; public?: boolean }>(req);
    const kind = INTEREST_KINDS.includes(body.kind as InterestKind) ? (body.kind as InterestKind) : undefined;
    const row = await setInterest(one[1]!, { ...(kind ? { kind } : {}), ...(typeof body.public === 'boolean' ? { public: body.public } : {}) });
    if (!row) throw new UserError('That interest is not on file.', 404);
    sendJson(res, 200, row);
    return true;
  }
  if (one && req.method === 'DELETE') {
    if (!(await forgetInterest(one[1]!))) throw new UserError('That interest is not on file.', 404);
    sendJson(res, 200, { ok: true });
    return true;
  }
  return false;
}
