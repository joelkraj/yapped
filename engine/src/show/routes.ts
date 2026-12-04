import type http from 'node:http';
import type { Guard } from '../guard.js';
import { readJson, sendJson, UserError } from '../http-util.js';
import { isScene, program } from './program.js';
import { programLink } from './program-server.js';
import { ObsError } from './obs.js';
import { engineObs, OBS_SCENES, obsOn } from './obs-link.js';

/** An OBS operation that did not happen, said as it is: OBS not connected is a 503, anything else a 409. */
const obsFailed = (err: unknown) =>
  err instanceof ObsError ? new UserError(err.message, err.reason === 'not-connected' ? 503 : 409) : err;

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
    // With OBS control on, OBS moves to the matching scene, so the camera sits where the page left room
    // for it. If OBS cannot be reached the program page still changes; the answer says what OBS did.
    let obs: string | null = null;
    const control = engineObs();
    // A scene asked for by hand is the creator's: it wins over any older wish still waiting for OBS.
    if (control && scene !== null) {
      obs = await control.setScene(OBS_SCENES[scene]).then(
        () => `OBS is on ${OBS_SCENES[scene]}.`,
        (err: unknown) => (err instanceof Error ? err.message : String(err)),
      );
    }
    sendJson(res, 200, control ? { ...program.snapshot(), obs } : program.snapshot());
    return true;
  }
  // OBS control as it stands: whether it is on (YAPPED_OBS=on), what OBS is doing, and its health lines.
  if (req.method === 'GET' && url.pathname === '/api/show/obs') {
    const control = engineObs();
    sendJson(res, 200, { on: obsOn(), state: control?.state() ?? null, health: control?.health() ?? [] });
    return true;
  }
  // The OBS recording, by an explicit start or stop (never a toggle). There is no route that starts a
  // stream: that stays a deliberate action of its own.
  if (req.method === 'POST' && url.pathname === '/api/show/obs/record') {
    const { on } = await readJson<{ on?: unknown }>(req);
    if (typeof on !== 'boolean') throw new UserError('Say on: true to start the OBS recording or on: false to stop it.');
    const control = engineObs();
    if (!control) throw new UserError('OBS control is off. Set YAPPED_OBS=on and OBS_WEBSOCKET_PASSWORD to use it.', 409);
    try {
      const stopped = on ? (await control.startRecord(), null) : await control.stopRecord();
      sendJson(res, 200, { state: control.state(), outputPath: stopped?.outputPath ?? null });
    } catch (err) {
      throw obsFailed(err);
    }
    return true;
  }
  return false;
}
