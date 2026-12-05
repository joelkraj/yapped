import type http from 'node:http';
import path from 'node:path';
import { tasteFileFor } from '../channels.js';
import { projectsDir } from '../config.js';
import { env } from '../env.js';
import type { Guard } from '../guard.js';
import { sendJson } from '../http-util.js';
import { defaultTimezone } from '../publish/profiles.js';
import { buildHeadquarters, type Headquarters } from './headquarters.js';
import { hqSources, readHqInputs, type HqSources } from './sources.js';

/**
 * The Today headquarters' one route: GET /api/hq. It only reads (see sources.ts), so opening Today, or
 * leaving it open while it refreshes, writes nothing, posts nothing and asks no provider anything.
 * Called by the engine's server after its guard has passed the request, like the other route modules.
 */

export interface HqDeps {
  now: () => number;
  timezone: () => string;
  projectsDir: () => string;
  publishingDir: () => string;
  editingDir: () => string;
  sources?: Partial<HqSources>;
}

const defaults: HqDeps = {
  now: Date.now,
  timezone: () => defaultTimezone(env('YAPPED_TIMEZONE')),
  projectsDir: () => projectsDir,
  publishingDir: () => path.join(projectsDir, '_publishing'),
  editingDir: () => path.dirname(tasteFileFor('main')),
};

export async function headquarters(deps: HqDeps = defaults): Promise<Headquarters> {
  const inputs = await readHqInputs(
    { now: deps.now(), timezone: deps.timezone(), projectsDir: deps.projectsDir(), publishingDir: deps.publishingDir(), editingDir: deps.editingDir() },
    { ...hqSources, ...deps.sources },
  );
  return buildHeadquarters(inputs);
}

export async function handleHq(req: http.IncomingMessage, res: http.ServerResponse, url: URL, _guard: Guard, deps: HqDeps = defaults): Promise<boolean> {
  if (url.pathname !== '/api/hq') return false;
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Today only reads.' });
    return true;
  }
  sendJson(res, 200, await headquarters(deps));
  return true;
}
