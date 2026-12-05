import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import type { Deck, ProductionBrief, ProductionPolicy } from '@yapped/shared';
import { channelProblems, listChannels } from '../channels.js';
import { listPersonas } from '../cohost/persona.js';
import { projectsDir, repoRoot } from '../config.js';
import { decksDir, getDeck, redactChecks } from '../game/decks.js';
import type { Guard } from '../guard.js';
import { readJson, sendJson, UserError } from '../http-util.js';
import { liveModels } from '../live/cohost.js';
import { liveSessions } from '../live/open.js';
import { whyNotStudio } from '../render/layout.js';
import { voiceReady } from '../voice/fal-tts.js';
import { applyEdit, briefChecks, briefingsFor, creatorView, listBriefs, loadBrief, makeBrief, modelBriefWriter, saveBrief, type BriefEdit, type BriefWriter } from './brief.js';
import { mayKnowItems } from './knowledge.js';
import { commitOrder } from './order.js';
import { preflight, type PreflightDeps, type PreflightInput } from './preflight.js';
import { PRESET_IDS, PRESET_LABELS, PRESETS } from './policy.js';
import { batchRoutes, defaultBatchDeps, type BatchRouteDeps } from './batch-routes.js';
import { spendingPreflight } from '../budget/budget.js';

/**
 * Directed production over HTTP: presets, briefs, committing an order, and the preflight.
 *
 * Called by the engine's server after its guard has passed the request (token, origin, phone pairing),
 * so every route here is already the studio's. The studio is the creator's own screen, so a brief is
 * shown as the creator may see it (creatorView) unless `?view=full` asks for the producer's whole plan,
 * which a blind creator should not open before recording.
 */

export interface ProductionRouteDeps {
  getDeck: (id: string) => Promise<Deck>;
  deckWrittenAt: (deck: Deck) => Promise<number | undefined>;
  /** The model that writes briefs, or null when there is none (then the plain producer writes them). */
  writer: () => Promise<{ write: BriefWriter; name: string } | null>;
  /** The cohost of a profile, or of main when none is given; a UserError for a profile that does not exist. */
  cohostFor: (profileId?: string) => Promise<string>;
  preflight: PreflightDeps;
  now?: () => number;
  /** The showrunner's daily batches (batch-routes.ts); left out, those routes are not served. */
  batches?: BatchRouteDeps;
}

const MAX_LIVE = 2; // live/socket.ts MAX_SESSIONS_AT_ONCE

export function defaultRouteDeps(): ProductionRouteDeps {
  const deckWrittenAt = async (deck: Deck) => (await fsp.stat(path.join(decksDir, `${deck.id}.json`)).catch(() => null))?.mtimeMs;
  return {
    getDeck,
    deckWrittenAt,
    writer: () => modelBriefWriter(),
    batches: defaultBatchDeps(async () => (await listChannels())[0]?.persona ?? 'gremlin'),
    async cohostFor(profileId) {
      const channels = await listChannels();
      const channel = profileId ? channels.find((c) => c.id === profileId) : channels[0];
      // Never main in place of a profile that does not exist.
      if (!channel) throw new UserError(`There is no profile called "${profileId}".`);
      return channel.persona;
    },
    preflight: {
      freeBytes: async () => {
        const stats = await fs.promises.statfs(fs.existsSync(projectsDir) ? projectsDir : repoRoot);
        return Number(stats.bavail) * Number(stats.bsize);
      },
      liveOpen: () => liveSessions.open,
      maxLive: MAX_LIVE,
      channels: listChannels,
      channelProblems: async (id) => {
        const channel = (await listChannels()).find((c) => c.id === id);
        return channel ? channelProblems(channel, (await listPersonas()).map((p) => p.id)) : [];
      },
      models: liveModels,
      readerReady: voiceReady,
      loadBrief,
      getDeck,
      deckWrittenAt,
      whyNotStudio: (format, persona, hasCamera) =>
        whyNotStudio({
          formats: [format],
          hasCamera,
          hasPuppet: fs.existsSync(path.join(repoRoot, 'personas', `${persona}-puppet-avatar`)),
          hasRoom: fs.existsSync(path.join(repoRoot, 'personas', `${persona}-studio`, 'plate.png')),
          asked: process.env.YAPPED_LAYOUT,
        }),
    },
  };
}

const full = (url: URL) => url.searchParams.get('view') === 'full';

/** A brief as this request may see it. */
async function shown(brief: ProductionBrief, url: URL, deps: ProductionRouteDeps) {
  const deck = await deps.getDeck(brief.deckId);
  return full(url) ? { ...brief, view: 'full', itemCount: brief.items.length } : creatorView(brief, deck);
}

/** The routes, over the given parts: the engine's real ones by default, stand-ins in a test. */
export function productionRoutes(deps: ProductionRouteDeps) {
  const batches = deps.batches ? batchRoutes(deps.batches) : null;
  return async function handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, guard: Pick<Guard, 'tooMany'>): Promise<boolean> {
    const { pathname } = url;
    if (!pathname.startsWith('/api/production/')) return false;
    if (batches && (await batches(req, res, url, guard))) return true;
    const now = () => deps.now?.() ?? Date.now();

    if (req.method === 'GET' && pathname === '/api/production/presets') {
      sendJson(res, 200, PRESET_IDS.map((id) => ({ id, ...PRESET_LABELS[id], policy: PRESETS[id] })));
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/production/briefs') {
      sendJson(res, 200, await listBriefs());
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/production/briefs') {
      const body = await readJson<{ deckId?: string; preset?: string; policy?: ProductionPolicy; profileId?: string; cohost?: string; audience?: string; useModel?: boolean }>(req);
      if (!body.deckId || !body.preset) throw new UserError('A brief needs a game and a preset.');
      const deck = await deps.getDeck(body.deckId);
      // (Looked up even when a cohost is given: an unknown profile is refused, never taken to be main.)
      const profileCohost = await deps.cohostFor(body.profileId);
      const cohost = body.cohost?.trim() || profileCohost;
      const useModel = body.useModel !== false;
      // A model brief costs a call: a few a minute is plenty for preparing a recording.
      if (useModel && guard.tooMany('production-briefs', 10)) {
        sendJson(res, 429, { error: 'Too many briefs in the last minute. Wait a moment.' });
        return true;
      }
      const writer = useModel ? await deps.writer() : null;
      const layout = deps.preflight.whyNotStudio(deck.format, cohost, true);
      const brief = await makeBrief(
        {
          deck,
          preset: body.preset,
          ...(body.policy ? { policy: body.policy } : {}),
          cohost,
          ...(body.profileId ? { profileId: body.profileId } : {}),
          ...(body.audience ? { audience: body.audience } : {}),
          layout: layout ? `speaker: ${layout}` : 'studio',
          writtenAt: await deps.deckWrittenAt(deck),
          pictureExists: deps.preflight.pictureExists,
          now: now(),
        },
        writer,
      );
      await saveBrief(brief);
      sendJson(res, 200, await shown(brief, url, deps));
      return true;
    }

    const one = pathname.match(/^\/api\/production\/briefs\/([a-z0-9][a-z0-9-]{0,90})(\/order)?$/);
    if (one) {
      const brief = await loadBrief(one[1]!);
      if (!one[2] && req.method === 'GET') {
        sendJson(res, 200, await shown(brief, url, deps));
        return true;
      }
      if (!one[2] && (req.method === 'PATCH' || req.method === 'PUT')) {
        const deck = await deps.getDeck(brief.deckId);
        const edited = applyEdit(brief, await readJson<BriefEdit>(req), deck, { writtenAt: await deps.deckWrittenAt(deck), pictureExists: deps.preflight.pictureExists, now: now(), view: full(url) ? 'full' : 'creator' });
        await saveBrief(edited);
        sendJson(res, 200, await shown(edited, url, deps));
        return true;
      }
      if (one[2] && req.method === 'POST') {
        // Commit the order: the producer's planned one, or one given (only from the full view, by someone who may see it).
        const deck = await deps.getDeck(brief.deckId);
        const body = await readJson<{ ids?: string[] }>(req);
        const order = commitOrder(brief.policy, deck, body.ids ?? brief.order.ids, now());
        const checks = briefChecks(deck, order, { writtenAt: await deps.deckWrittenAt(deck), pictureExists: deps.preflight.pictureExists, now: now() });
        const blocks = checks.filter((c) => c.severity === 'block');
        if (blocks.length) {
          const reasons = mayKnowItems(brief.policy.knowledge.creator) || full(url) ? blocks : redactChecks(blocks);
          throw new UserError(`That order cannot be committed: ${[...new Set(reasons.map((c) => c.message))].join(' ')}`);
        }
        const next: ProductionBrief = { ...brief, order, checks };
        // A coached creator's briefing lists the lineup, so a different order is briefed again.
        if (order.ids.join() !== brief.order.ids.join()) next.briefing = briefingsFor(next, deck);
        await saveBrief(next);
        sendJson(res, 200, await shown(next, url, deps));
        return true;
      }
      return false;
    }

    if (req.method === 'POST' && pathname === '/api/production/preflight') {
      const input = await readJson<PreflightInput>(req);
      const report = await preflight(input, { ...deps.preflight, now });
      sendJson(res, 200, { ...report, items: [...report.items, spendingPreflight(input.model)] }); // budgets (budget/budget.ts)
      return true;
    }

    const checks = pathname.match(/^\/api\/production\/decks\/([a-z0-9][a-z0-9-]{0,40})\/checks$/);
    if (req.method === 'GET' && checks) {
      const deck = await deps.getDeck(checks[1]!);
      // As a brief will check it (no order yet): the premise weighed as the brief says it, so the note
      // shown before a brief is made is the one the brief keeps.
      const found = briefChecks(deck, { source: 'seeded', ids: [] }, { writtenAt: await deps.deckWrittenAt(deck), pictureExists: deps.preflight.pictureExists, now: now() });
      sendJson(res, 200, full(url) ? found : redactChecks(found));
      return true;
    }

    return false;
  };
}

let routes: ReturnType<typeof productionRoutes> | null = null;

/**
 * Directed production: presets, briefs, preflight and the director.
 *
 * Called by the engine's server after its guard has passed the request (token, origin, phone pairing),
 * so every route here is already the studio's. Returns true when it answered the request.
 */
export async function handleProduction(req: http.IncomingMessage, res: http.ServerResponse, url: URL, guard: Guard): Promise<boolean> {
  if (!url.pathname.startsWith('/api/production/')) return false;
  routes ??= productionRoutes(defaultRouteDeps());
  return routes(req, res, url, guard);
}
