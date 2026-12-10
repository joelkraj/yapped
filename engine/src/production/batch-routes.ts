import type http from 'node:http';
import type { Deck, PreparedBatch } from '@yapped/shared';
import { getDeck } from '../game/decks.js';
import type { Guard } from '../guard.js';
import { readJson, sendJson, UserError } from '../http-util.js';
import { budgetBlock } from '../budget/budget.js';
import { getLlm } from '../llm/llm.js';
import { currentTrends, FRESH_FOR_MS, keptTrends, type Trend } from '../trends.js';
import { modelBriefWriter, type BriefWriter } from './brief.js';
import { creatorChallenge, type ChallengeView } from './prepared.js';
import { gatherResearch, weekTopics, type ResearchOptions, type WeekTopics } from './research.js';
import { acceptDraft, discardDraft, draftView, listDrafts, loadDraft, writeNeedsModel, type AcceptOptions } from './drafts.js';
import { addToBatch, challengeForBrief, dayOf, listBatches, loadBatch, makeBatch, readiness, stock, todayBatch, type Readiness, type Stock } from './showrunner.js';

/**
 * The showrunner's batches over HTTP (called from production/routes.ts after the guard):
 *
 * - GET  /api/production/batches/today: today's batch, made by the plain rules if there is none yet.
 * - POST /api/production/batches: a new batch ({ count?: 3..6, useModel?: boolean, day?: today or
 *   tomorrow }). The configured model writes the briefs' words, and this week's topics are looked up
 *   again when stale (older than a day and a half), when the producer's model is on (see
 *   showrunnerModelOn: on by default whenever a language-model key is set, YAPPED_SHOWRUNNER_MODEL=off
 *   turns it off) and the request does not say useModel:false. Otherwise the plain rules, on this week's
 *   topics as they are on file or gathered free from public feeds (weekTopics). Every batch answer
 *   carries `readiness` (each challenge ready or not, what blocks it, whether its game gives a Short made
 *   by rule) and `stock` (unplayed decks per kind).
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
  /** Why the models budget allows no call now, or null (budget.ts by default): a test's stand-in. */
  modelBudget?: () => string | null;
  /** Joel's time zone, for which day it is (this computer's by default). */
  timeZone?: string;
  /** Where an accepted deck and its name cards go, and how cards are drawn (a test's folders and fake). */
  accept?: Pick<AcceptOptions, 'decksDir' | 'picturesRoot' | 'render'> & { pictureExists?: (rel: string) => boolean };
}

export const SHOWRUNNER_SWITCH = 'YAPPED_SHOWRUNNER_MODEL';

/**
 * Whether the producer's model is on (Joel's green light of 9 December 2026: on by default). 'off' turns it
 * off and 'on' turns it on; left blank it is on whenever a language-model key is set (llm.ts getLlm: a
 * Claude key or profile, OpenRouter or fal), and off without one. Under the test runner a blank switch is
 * off, so no test can reach a paid model by finding a key on the machine. Every call still goes through
 * the models budget; a spent one leaves the plain rules, and says so.
 */
export function showrunnerModelOn(env: NodeJS.ProcessEnv = process.env, hasKey: () => boolean = () => !!getLlm()): boolean {
  const choice = env[SHOWRUNNER_SWITCH]?.trim().toLowerCase() ?? '';
  if (choice === 'off' || choice === '0' || choice === 'false') return false;
  if (choice === 'on' || choice === '1' || choice === 'true') return true;
  if (env.NODE_TEST_CONTEXT) return false;
  return hasKey();
}

/**
 * This week's topics with the producer's model on: the paid search when the looked-up topics are older
 * than a day and a half (currentTrends keeps them that long), and when it finds nothing new or cannot
 * look, the free way (weekTopics: the free feeds' topics, or the looked-up ones while under a week).
 */
export function modelTopics(refresh: ResearchOptions['trends'], opts: { projects?: string; day?: string; timeZone?: string } = {}): NonNullable<ResearchOptions['trends']> {
  return async (now) => {
    const paid = refresh ? await refresh(now).catch(() => null) : null;
    if (paid?.trends.length && now - Date.parse(paid.at) < FRESH_FOR_MS) return paid;
    return ((await weekTopics(now, opts)) as WeekTopics | null) ?? paid;
  };
}

export function defaultBatchDeps(cohost: () => Promise<string>): BatchRouteDeps {
  return {
    getDeck,
    modelOn: () => showrunnerModelOn(),
    writer: () => modelBriefWriter(),
    refreshTrends: (now) => currentTrends(now),
    cohost,
  };
}

/** The day a new batch may be made for: today or tomorrow in Joel's time zone. Anything else is a sentence. */
export function batchDay(asked: unknown, now: number, timeZone?: string): string {
  const today = dayOf(now, timeZone);
  if (asked === undefined || asked === null || asked === '') return today;
  const tomorrow = dayOf(Date.parse(`${today}T12:00:00Z`) + 86_400_000, 'UTC');
  if (asked === today || asked === tomorrow) return asked;
  throw new UserError(`A batch can be made for today (${today}) or tomorrow (${tomorrow}), not ${typeof asked === 'string' ? `"${asked.slice(0, 20)}"` : 'that'}.`);
}

const full = (url: URL) => url.searchParams.get('view') === 'full';

/** A batch as this request may see it. A challenge whose deck is gone is left out of the creator's view rather than shown unchecked. */
async function shownBatch(batch: PreparedBatch, url: URL, deps: BatchRouteDeps, now: number): Promise<PreparedBatch & { view: 'full' | 'creator'; challenges: ChallengeView[]; readiness: Readiness; stock: Stock }> {
  // (Decks and past games, read from this computer: what the stock is counted from. Reads only.)
  const research = await gatherResearch({ now, ...deps.researchOptions, trends: async () => null, pair: false });
  const counted = stock(research);
  if (full(url)) {
    const challenges = batch.challenges.map((c): ChallengeView => ({ ...c, view: 'full', styleLabel: '' }));
    return { ...batch, view: 'full', challenges, readiness: readiness({ challenges }, research), stock: counted };
  }
  const challenges: ChallengeView[] = [];
  for (const challenge of batch.challenges) {
    const deck = await deps.getDeck(challenge.deckId).catch(() => null);
    if (deck) challenges.push(creatorChallenge(challenge, deck));
  }
  // (From the view Joel may see: what blocks a game is said without its items' names.)
  return { ...batch, view: 'creator', challenges, readiness: readiness({ challenges }, research), stock: counted };
}

export function batchRoutes(deps: BatchRouteDeps) {
  return async function handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, guard: Pick<Guard, 'tooMany'>): Promise<boolean> {
    const { pathname } = url;
    const now = () => deps.now?.() ?? Date.now();
    const model = () => ({ on: deps.modelOn(), switch: SHOWRUNNER_SWITCH });

    if (req.method === 'GET' && pathname === '/api/production/batches/today') {
      const batch = await todayBatch({ now: now(), cohost: await deps.cohost(), ...(deps.timeZone ? { timeZone: deps.timeZone } : {}), ...(deps.researchOptions ? { researchOptions: deps.researchOptions } : {}) });
      sendJson(res, 200, { ...(await shownBatch(batch, url, deps, now())), model: model() });
      return true;
    }
    if (req.method === 'GET' && pathname === '/api/production/batches') {
      sendJson(res, 200, (await listBatches()).map((b) => ({ id: b.id, day: b.day, createdAt: b.createdAt, challenges: b.challenges.length })));
      return true;
    }
    if (req.method === 'POST' && pathname === '/api/production/batches') {
      const body = await readJson<{ count?: number; useModel?: boolean; day?: unknown }>(req);
      if (body.count !== undefined && (typeof body.count !== 'number' || body.count < 3 || body.count > 6)) throw new UserError('A batch is three to six challenges.');
      const day = batchDay(body.day, now(), deps.timeZone);
      // A batch with the model on is several paid calls: a couple a minute is plenty.
      if (guard.tooMany('production-batches', 3)) {
        sendJson(res, 429, { error: 'A new batch was made a moment ago. Wait a minute.' });
        return true;
      }
      // With the model on but its budget spent, the plain rules make the batch and the batch says why.
      const spent = deps.modelOn() && body.useModel !== false ? (deps.modelBudget ?? (() => budgetBlock('models')))() : null;
      const useModel = deps.modelOn() && body.useModel !== false && !spent;
      const writer = useModel ? await deps.writer() : null;
      const topicsAt = { ...(deps.researchOptions?.projects ? { projects: deps.researchOptions.projects } : {}), day, ...(deps.timeZone ? { timeZone: deps.timeZone } : {}) };
      const batch = await makeBatch({
        now: now(),
        day,
        cohost: await deps.cohost(),
        ...(body.count ? { count: body.count } : {}),
        ...(deps.timeZone ? { timeZone: deps.timeZone } : {}),
        ...(spent ? { modelOff: spent } : {}),
        writer,
        // With the model: the paid search when the topics are stale, else the free ones. Without: the free way.
        researchOptions: { ...deps.researchOptions, trends: useModel ? modelTopics(deps.refreshTrends, topicsAt) : (deps.researchOptions?.trends ?? ((n: number) => weekTopics(n, topicsAt))) },
      });
      sendJson(res, 200, { ...(await shownBatch(batch, url, deps, now())), model: model() });
      return true;
    }
    const one = pathname.match(/^\/api\/production\/batches\/(\d{4}-\d\d-\d\d-[a-f0-9]{4,8})$/);
    if (req.method === 'GET' && one) {
      sendJson(res, 200, { ...(await shownBatch(await loadBatch(one[1]!), url, deps, now())), model: model() });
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
