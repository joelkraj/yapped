import type http from 'node:http';
import type { Deck, PreparedBatch } from '@yapped/shared';
import { getDeck } from '../game/decks.js';
import type { Guard } from '../guard.js';
import { readJson, sendJson, UserError } from '../http-util.js';
import { currentTrends, keptTrends, type Trend } from '../trends.js';
import { modelBriefWriter, type BriefWriter } from './brief.js';
import { creatorChallenge, type ChallengeView } from './prepared.js';
import type { ResearchOptions } from './research.js';
import { acceptDraft, discardDraft, draftView, listDrafts, loadDraft, writeNeedsModel, type AcceptOptions } from './drafts.js';
import { addToBatch, challengeForBrief, listBatches, loadBatch, makeBatch, todayBatch } from './showrunner.js';

/**
 * The showrunner's batches over HTTP (called from production/routes.ts after the guard):
 *
 * - GET  /api/production/batches/today: today's batch, made by the plain rules if there is none yet.
 * - POST /api/production/batches: a new batch ({ count?: 3..6, useModel?: boolean }). The configured
 *   model writes the briefs' words, and this week's topics are looked up again when stale, only when
 *   YAPPED_SHOWRUNNER_MODEL=on and the request does not say useModel:false. Otherwise the plain rules.
 * - GET  /api/production/batches: the kept batches, a line each.
 * - GET  /api/production/batches/<id>, and GET /api/production/prepared/<briefId> (the challenge a
 *   saved brief was prepared as, for the Live screen's Production panel).
 * - GET  /api/production/drafts: the new decks waiting on Joel (reads only), and GET .../drafts/<id>.
 * - POST /api/production/drafts/<id>/accept ({ batchId? }): the deck goes into games/decks, gets its name
 *   cards, and a challenge for it is added to the batch. POST .../drafts/<id>/discard: set aside.
 * - POST /api/production/drafts/<id>/write: Joel's "Write it" on a 'needs-model' item. Only with
 *   YAPPED_SHOWRUNNER_MODEL=on: the model writes that one deck from its topic on file (one call, two if
 *   the first reply is the wrong shape; topics are never looked up again here). Refused when off.
 *
 * The studio is Joel's own screen, so every challenge is shown as he may see it at its style's knowledge
 * level (creatorChallenge) unless `?view=full` asks for the producer's whole plan.
 */

export interface BatchRouteDeps {
  getDeck: (id: string) => Promise<Deck>;
  /** Whether Joel has turned the producer's model on. */
  modelOn: () => boolean;
  writer: () => Promise<{ write: BriefWriter; name: string } | null>;
  /** This week's topics, looked up again if stale (a paid search): used only with the model on. */
  refreshTrends: ResearchOptions['trends'];
  /** This week's topics as they are on file, never looked up (projects/_plan/trends.json by default). */
  keptTrends?: (now: number) => Promise<Trend[]>;
  cohost: () => Promise<string>;
  researchOptions?: ResearchOptions;
  now?: () => number;
  /** Where an accepted deck and its name cards go, and how cards are drawn (a test's folders and fake). */
  accept?: Pick<AcceptOptions, 'decksDir' | 'picturesRoot' | 'render'> & { pictureExists?: (rel: string) => boolean };
}

export const SHOWRUNNER_SWITCH = 'YAPPED_SHOWRUNNER_MODEL';

export function defaultBatchDeps(cohost: () => Promise<string>): BatchRouteDeps {
  return {
    getDeck,
    modelOn: () => process.env[SHOWRUNNER_SWITCH]?.trim().toLowerCase() === 'on',
    writer: () => modelBriefWriter(),
    refreshTrends: (now) => currentTrends(now),
    cohost,
  };
}

const full = (url: URL) => url.searchParams.get('view') === 'full';

/** A batch as this request may see it. A challenge whose deck is gone is left out of the creator's view rather than shown unchecked. */
async function shownBatch(batch: PreparedBatch, url: URL, deps: BatchRouteDeps): Promise<PreparedBatch & { view: 'full' | 'creator'; challenges: ChallengeView[] }> {
  if (full(url)) return { ...batch, view: 'full', challenges: batch.challenges.map((c) => ({ ...c, view: 'full', styleLabel: '' })) };
  const challenges: ChallengeView[] = [];
  for (const challenge of batch.challenges) {
    const deck = await deps.getDeck(challenge.deckId).catch(() => null);
    if (deck) challenges.push(creatorChallenge(challenge, deck));
  }
  return { ...batch, view: 'creator', challenges };
}

export function batchRoutes(deps: BatchRouteDeps) {
  return async function handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, guard: Pick<Guard, 'tooMany'>): Promise<boolean> {
    const { pathname } = url;
    const now = () => deps.now?.() ?? Date.now();
    const model = () => ({ on: deps.modelOn(), switch: SHOWRUNNER_SWITCH });

    if (req.method === 'GET' && pathname === '/api/production/batches/today') {
      const batch = await todayBatch({ now: now(), cohost: await deps.cohost(), ...(deps.researchOptions ? { researchOptions: deps.researchOptions } : {}) });
      sendJson(res, 200, { ...(await shownBatch(batch, url, deps)), model: model() });
      return true;
    }
    if (req.method === 'GET' && pathname === '/api/production/batches') {
      sendJson(res, 200, (await listBatches()).map((b) => ({ id: b.id, day: b.day, createdAt: b.createdAt, challenges: b.challenges.length })));
      return true;
    }
    if (req.method === 'POST' && pathname === '/api/production/batches') {
      const body = await readJson<{ count?: number; useModel?: boolean }>(req);
      if (body.count !== undefined && (typeof body.count !== 'number' || body.count < 3 || body.count > 6)) throw new UserError('A batch is three to six challenges.');
      // A batch with the model on is several paid calls: a couple a minute is plenty.
      if (guard.tooMany('production-batches', 3)) {
        sendJson(res, 429, { error: 'A new batch was made a moment ago. Wait a minute.' });
        return true;
      }
      const useModel = deps.modelOn() && body.useModel !== false;
      const writer = useModel ? await deps.writer() : null;
      const batch = await makeBatch({
        now: now(),
        cohost: await deps.cohost(),
        ...(body.count ? { count: body.count } : {}),
        writer,
        researchOptions: { ...deps.researchOptions, ...(useModel ? { trends: deps.refreshTrends } : {}) },
      });
      sendJson(res, 200, { ...(await shownBatch(batch, url, deps)), model: model() });
      return true;
    }
    const one = pathname.match(/^\/api\/production\/batches\/(\d{4}-\d\d-\d\d-[a-f0-9]{4,8})$/);
    if (req.method === 'GET' && one) {
      sendJson(res, 200, { ...(await shownBatch(await loadBatch(one[1]!), url, deps)), model: model() });
      return true;
    }
    if (req.method === 'GET' && pathname === '/api/production/drafts') {
      const drafts = await listDrafts();
      sendJson(res, 200, { drafts: drafts.map((d) => draftView(d, full(url) ? 'full' : 'creator')), model: model() });
      return true;
    }
    const draft = pathname.match(/^\/api\/production\/drafts\/(dd-\d{4}-\d\d-\d\d-[a-f0-9]{4,8})(?:\/(accept|discard|write))?$/);
    if (draft && req.method === 'GET' && !draft[2]) {
      sendJson(res, 200, draftView(await loadDraft(draft[1]!), full(url) ? 'full' : 'creator'));
      return true;
    }
    if (draft && req.method === 'POST' && draft[2] === 'discard') {
      sendJson(res, 200, draftView(await discardDraft(draft[1]!, now())));
      return true;
    }
    if (draft && req.method === 'POST' && draft[2] === 'write') {
      if (!deps.modelOn()) throw new UserError(`The producer's model is off. Set ${SHOWRUNNER_SWITCH}=on to have it write this deck.`, 409);
      // One paid call or two: a few presses a minute is plenty.
      if (guard.tooMany('production-draft-write', 3)) {
        sendJson(res, 429, { error: 'A deck was written a moment ago. Wait a minute.' });
        return true;
      }
      const writer = await deps.writer();
      if (!writer) throw new UserError('No model is set up on this computer to write it.', 409);
      const trends = deps.keptTrends ? await deps.keptTrends(now()) : await keptTrends(now());
      const written = await writeNeedsModel(draft[1]!, writer, trends, { now: now(), ...(deps.accept?.pictureExists ? { exists: deps.accept.pictureExists } : {}) });
      sendJson(res, 200, draftView(written));
      return true;
    }
    if (draft && req.method === 'POST' && draft[2] === 'accept') {
      const body = await readJson<{ batchId?: unknown }>(req).catch(() => ({}) as { batchId?: unknown });
      const batchId = typeof body.batchId === 'string' && /^\d{4}-\d\d-\d\d-[a-f0-9]{4,8}$/.test(body.batchId) ? body.batchId : undefined;
      const cohost = await deps.cohost();
      const { pictureExists, ...where } = deps.accept ?? {};
      const done = await acceptDraft(draft[1]!, {
        now: now(),
        ...where,
        prepare: (deck) => addToBatch(deck, { now: now(), cohost, ...(batchId ? { batchId } : {}), ...(pictureExists ? { pictureExists } : {}) }),
      });
      sendJson(res, 200, { draft: draftView(done.draft), cards: done.cards, linked: done.linked, ...(done.problem ? { problem: done.problem } : {}) });
      return true;
    }
    const prepared = pathname.match(/^\/api\/production\/prepared\/([a-z0-9][a-z0-9-]{0,90})$/);
    if (req.method === 'GET' && prepared) {
      const challenge = await challengeForBrief(prepared[1]!);
      if (!challenge) throw new UserError('That brief was not prepared in a batch.', 404);
      const deck = await deps.getDeck(challenge.deckId);
      sendJson(res, 200, full(url) ? { ...challenge, view: 'full' } : creatorChallenge(challenge, deck));
      return true;
    }
    return false;
  };
}
