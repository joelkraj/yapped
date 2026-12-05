import type http from 'node:http';
import type { Guard } from '../guard.js';
import { readJson, sendJson, UserError } from '../http-util.js';
import { sendMedia } from '../shorts.js';
import { checkReviewMediaLink, listShows, showView } from './view.js';
import { adjustClip, resumeReview, retryRevision, reviewDeps, revertClip } from './work.js';

/**
 * The long-show review: its routes, all under /api/review/, and the signed segment videos under
 * /review-media/.
 *
 * Called by the engine's server after its guard has passed the request (the /api routes) or, for the
 * videos, where the server serves its other signed videos. Reading changes nothing. The changes are only
 * Joel's: new boundaries for a clip (a new revision, built and rendered behind the studio's lease), going
 * back to an earlier revision, and trying a failed one again. Approving goes through the Publishing
 * routes, exactly as the Publishing tab approves; nothing here posts or calls a model.
 *
 * - GET  shows                  the recordings with a review queue
 * - GET  show?session=<id>      one of them: segments, chapters, clips, revisions, videos, source footage
 * - POST adjust {sessionId, clipId, startSec, endSec, from?, note?}
 * - POST revert {sessionId, clipId, n}
 * - POST retry  {sessionId, clipId, n}
 */

/** The segment videos, by signed link: a <video> cannot send the token. */
export async function sendReviewMedia(req: http.IncomingMessage, res: http.ServerResponse, url: URL, guard: Guard): Promise<void> {
  const refused = guard.refuse(req);
  const file = refused ? null : checkReviewMediaLink(guard.token, url, reviewDeps().projectsDir());
  if (!file) return sendJson(res, 403, { error: refused ?? 'This video link is wrong or out of date. Reload the review.' });
  return sendMedia(req, res, file);
}

export async function handleReview(req: http.IncomingMessage, res: http.ServerResponse, url: URL, guard: Guard): Promise<boolean> {
  if (!url.pathname.startsWith('/api/review/')) return false;
  // Anything queued before the engine last stopped carries on (once; it waits for the studio like the rest).
  void resumeReview().catch(() => undefined);
  const route = url.pathname.slice('/api/review/'.length);
  const answer = (body: unknown) => {
    sendJson(res, 200, body);
    return true;
  };
  if (req.method === 'GET') {
    if (route === 'shows') return answer(await listShows());
    if (route === 'show') {
      const view = await showView(url.searchParams.get('session') ?? '', guard.token);
      if (!view) throw new UserError('That recording has no review queue.', 404);
      return answer(view);
    }
    return false;
  }
  if (req.method !== 'POST') return false;
  if (guard.tooMany('review', 30)) {
    sendJson(res, 429, { error: 'Too many review changes in the last minute. Wait a moment.' });
    return true;
  }
  const body = await readJson<{ sessionId?: string; clipId?: string; startSec?: number; endSec?: number; from?: number; note?: string; n?: number }>(req);
  const sessionId = String(body.sessionId ?? '');
  const clipId = String(body.clipId ?? '');
  if (route === 'adjust') return answer(await adjustClip({ sessionId, clipId, startSec: Number(body.startSec), endSec: Number(body.endSec), ...(body.from !== undefined ? { from: Number(body.from) } : {}), ...(body.note ? { note: String(body.note) } : {}) }));
  if (route === 'revert') return answer(await revertClip({ sessionId, clipId, n: Number(body.n) }));
  if (route === 'retry') return answer(await retryRevision({ sessionId, clipId, n: Number(body.n) }));
  return false;
}
