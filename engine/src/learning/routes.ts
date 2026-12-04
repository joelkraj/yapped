import type http from 'node:http';
import path from 'node:path';
import { tasteFileFor } from '../channels.js';
import { projectsDir } from '../config.js';
import type { Guard } from '../guard.js';
import { sendJson } from '../http-util.js';
import { JsonStore } from '../publish/store.js';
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
 */

export interface LearningDeps {
  now: () => number;
  /** The publishing records' folder (projects/_publishing). */
  publishingDir: () => string;
  projectsDir: () => string;
  editingDir: () => string;
}

const defaults: LearningDeps = {
  now: Date.now,
  publishingDir: () => path.join(projectsDir, '_publishing'),
  projectsDir: () => projectsDir,
  editingDir: () => path.dirname(tasteFileFor('main')),
};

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
