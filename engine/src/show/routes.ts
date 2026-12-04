import type http from 'node:http';
import type { Guard } from '../guard.js';
import { readJson, sendJson, UserError } from '../http-util.js';
import { isScene, program } from './program.js';
import { programLink } from './program-server.js';

/**
 * Shows: rundowns, the public program, OBS and health.
 *
 * Called by the engine's server after its guard has passed the request (token, origin, phone pairing),
 * so every route here is already the studio's. Returns true when it answered the request.
 *
 * The program's own server (program-server.ts) can only be read. What goes on it is decided here, by
 * the studio: the address to put in OBS, a chat line the creator approved, and the scene.
 */
export async function handleShow(req: http.IncomingMessage, res: http.ServerResponse, url: URL, _guard: Guard): Promise<boolean> {
  // The program as it stands, and the address (with its key) to put in OBS's Browser Source.
  if (req.method === 'GET' && url.pathname === '/api/show/program') {
    res.setHeader('cache-control', 'no-store');
    sendJson(res, 200, { link: programLink(), snapshot: program.snapshot() });
    return true;
  }
  // A chat line the creator approved for the program, or { clear: true } to take it down. Chat is never
  // put on the program by itself: this is the only way a line gets there.
  if (req.method === 'POST' && url.pathname === '/api/show/program/chat') {
    const body = await readJson<{ who?: unknown; text?: unknown; clear?: unknown; forMs?: unknown }>(req);
    if (body.clear === true) program.setChat(null);
    else {
      if (typeof body.who !== 'string' || typeof body.text !== 'string' || !body.who.trim() || !body.text.trim()) throw new UserError('A chat line needs who said it and what they said.');
      program.setChat({ who: body.who, text: body.text }, typeof body.forMs === 'number' ? body.forMs : undefined);
    }
    sendJson(res, 200, program.snapshot());
    return true;
  }
  // The program's scene by hand, or null to follow the session again.
  if (req.method === 'POST' && url.pathname === '/api/show/program/scene') {
    const { scene } = await readJson<{ scene?: unknown }>(req);
    if (scene !== null && !isScene(scene)) throw new UserError('That is not one of the program scenes.');
    program.setScene(scene);
    sendJson(res, 200, program.snapshot());
    return true;
  }
  return false;
}
