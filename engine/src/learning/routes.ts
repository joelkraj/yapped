import fsp from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import { channelProblems, listChannels, tasteFileFor } from '../channels.js';
import { listPersonas } from '../cohost/persona.js';
import { projectsDir } from '../config.js';
import { deckChecks, decksDir, getDeck, redactChecks, summarise } from '../game/decks.js';
import { liveModels } from '../live/cohost.js';
import { voiceReady } from '../voice/fal-tts.js';
import type { Guard } from '../guard.js';
import { sendJson } from '../http-util.js';
import { JsonStore } from '../publish/store.js';
import { firstUse, readEdit, readProfiles, readShows, type DeckForChallenge, type FirstUse, type FirstUseInputs } from './first-use.js';
import { buildSnapshot, type LearningSnapshot } from './model.js';
import { readLearningInputs } from './sources.js';

/**
 * The learning view's routes, all under /api/learning/ and all read only.
 *
 * Called by the engine's server after its guard has passed the request, like the publishing routes.
 * Nothing here writes a record, runs the outbox, migrates the old posts file or reads a provider: the
 * numbers are the ones the publishing side already collected, so opening this view costs nothing and
 * changes nothing.
 *
 * - GET snapshot: everything (publications, the untrained posts, and the five answers).
 * - GET publications: the joined publications only, optionally `?profile=<id>`.
 * - GET answers: the five answers only.
 * - GET first-use: the first-use path (first-use.ts), for the Today screen.
 */

export interface LearningDeps {
  now: () => number;
  /** The publishing records' folder (projects/_publishing). */
  publishingDir: () => string;
  projectsDir: () => string;
  editingDir: () => string;
  /** What the first-use path reads besides the records: the shows, the voice models, the reader and the decks. */
  firstUse?: Partial<FirstUseSources>;
}

export interface FirstUseSources {
  channels: () => Promise<FirstUseInputs['channels']>;
  models: () => FirstUseInputs['models'];
  readerReady: () => boolean;
  decks: () => Promise<DeckForChallenge[]>;
}

const firstUseSources: FirstUseSources = {
  async channels() {
    const [channels, personas] = await Promise.all([listChannels(), listPersonas()]);
    const ids = personas.map((p) => p.id);
    return channels.map((c) => ({ id: c.id, name: c.name, persona: c.persona, problems: channelProblems(c, ids) }));
  },
  models: () => liveModels().map((m) => ({ id: m.id, label: m.label, ready: m.ready, ...(m.needs ? { needs: m.needs } : {}) })),
  readerReady: voiceReady,
  async decks() {
    const files = (await fsp.readdir(decksDir).catch(() => [] as string[])).filter((f) => f.endsWith('.json'));
    const out: DeckForChallenge[] = [];
    for (const f of files) {
      const deck = await getDeck(f.slice(0, -5)).catch(() => null);
      if (!deck) continue;
      const writtenAt = (await fsp.stat(path.join(decksDir, f)).catch(() => null))?.mtimeMs;
      const shown = summarise(deck);
      // The creator's view of the checks: a produced challenge gives the creator an outline, never an item.
      out.push({ id: deck.id, title: shown.title, format: deck.format, checks: redactChecks(deckChecks(deck, { writtenAt })) });
    }
    return out;
  },
};

const defaults: LearningDeps = {
  now: Date.now,
  publishingDir: () => path.join(projectsDir, '_publishing'),
  projectsDir: () => projectsDir,
  editingDir: () => path.dirname(tasteFileFor('main')),
};

/** The studio's last device check, from the query (devices=ok|fail, devicesAt=<ISO time>), or nothing when it is not a clear answer. */
export function devicesFrom(url: URL): FirstUseInputs['devices'] {
  const state = url.searchParams.get('devices');
  const at = url.searchParams.get('devicesAt') ?? '';
  if ((state !== 'ok' && state !== 'fail') || !Number.isFinite(Date.parse(at))) return undefined;
  return { ok: state === 'ok', at: new Date(at).toISOString() };
}

export async function firstUsePath(deps: LearningDeps = defaults, devices?: FirstUseInputs['devices']): Promise<FirstUse> {
  const sources = { ...firstUseSources, ...deps.firstUse };
  const store = new JsonStore(deps.publishingDir());
  const inputs = await readLearningInputs({ store, projectsDir: deps.projectsDir(), editingDir: deps.editingDir(), now: deps.now() });
  const unreadable = [...inputs.unreadable];
  const [{ profiles, destinations }, shows, channels, decks] = await Promise.all([readProfiles(store, unreadable), readShows(deps.projectsDir(), unreadable), sources.channels(), sources.decks()]);
  // Only the directed sessions need their edit looked at: they are the ones step 3 reviews.
  const sessions: FirstUseInputs['sessions'] = {};
  for (const [id, s] of Object.entries(inputs.sessions)) sessions[id] = s.production?.preset ? { ...s, edit: await readEdit(deps.projectsDir(), id) } : s;
  return firstUse({
    now: inputs.now,
    channels,
    profiles,
    destinations,
    models: sources.models(),
    readerReady: sources.readerReady(),
    decks,
    sessions,
    items: inputs.items,
    skips: inputs.skips,
    verdicts: inputs.verdicts,
    shows,
    ...(devices ? { devices } : {}),
    unreadable: [...new Set(unreadable)],
  });
}

export async function learningSnapshot(deps: LearningDeps = defaults): Promise<LearningSnapshot> {
  const inputs = await readLearningInputs({ store: new JsonStore(deps.publishingDir()), projectsDir: deps.projectsDir(), editingDir: deps.editingDir(), now: deps.now() });
  return buildSnapshot(inputs);
}

export async function handleLearning(req: http.IncomingMessage, res: http.ServerResponse, url: URL, _guard: Guard, deps: LearningDeps = defaults): Promise<boolean> {
  if (!url.pathname.startsWith('/api/learning/')) return false;
  const route = url.pathname.slice('/api/learning/'.length);
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'The learning view only reads.' });
    return true;
  }
  if (route === 'first-use') {
    sendJson(res, 200, await firstUsePath(deps, devicesFrom(url)));
    return true;
  }
  if (route !== 'snapshot' && route !== 'publications' && route !== 'answers') return false;
  const snapshot = await learningSnapshot(deps);
  if (route === 'snapshot') sendJson(res, 200, snapshot);
  else if (route === 'answers') sendJson(res, 200, { at: snapshot.at, states: snapshot.states, answers: snapshot.answers, untrained: snapshot.untrained, unreadable: snapshot.unreadable });
  else {
    const profile = url.searchParams.get('profile');
    sendJson(res, 200, { at: snapshot.at, states: snapshot.states, publications: profile ? snapshot.publications.filter((p) => p.profileId === profile) : snapshot.publications });
  }
  return true;
}
