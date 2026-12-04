import type http from 'node:http';
import type { Guard } from '../guard.js';

/**
 * Directed production: presets, briefs, preflight and the director (filled in by the directed-production work).
 *
 * Called by the engine's server after its guard has passed the request (token, origin, phone pairing),
 * so every route here is already the studio's. Returns true when it answered the request.
 */
export async function handleProduction(_req: http.IncomingMessage, _res: http.ServerResponse, _url: URL, _guard: Guard): Promise<boolean> {
  return false;
}
