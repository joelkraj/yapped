import type http from 'node:http';
import type { Guard } from '../guard.js';
import { readJson, sendJson, UserError } from '../http-util.js';
import { isScene, program } from './program.js';
import { programLink } from './program-server.js';
import { CONFIRM_STREAM, ObsError } from './obs.js';
import { engineObs, OBS_SCENES, obsOn } from './obs-link.js';
import { preflight } from './broadcast.js';
import { CHAT_MODES, chatDesk, type ChatMode } from './chat-desk.js';
import { publicItem } from './items.js';
import { destinations, engineShows, gatherHealth, platformRule } from './show-link.js';
import { budgetOf, ShowError, type ShowAnswer } from './shows.js';
import { composeLanes, lanesOf } from './lanes.js';
import fs from 'node:fs';
import path from 'node:path';
import { projectsDir } from '../config.js';
import { env } from '../env.js';
import { sessionInfo } from '../channels.js';
import { produceLater } from '../produce.js';

/** An OBS operation that did not happen, said as it is: OBS not connected is a 503, anything else a 409. */
const obsFailed = (err: unknown) =>
  err instanceof ObsError ? new UserError(err.message, err.reason === 'not-connected' ? 503 : 409) : err;

/** A show's refusal, said to the studio as it is. */
const showFailed = (err: unknown) => (err instanceof ShowError ? new UserError(err.message, err.status) : err);

/**
 * A show as the studio's panel needs it: the record, the budget of the segment on now, and a plain sentence.
 *
 * `publicItems` is each item as viewers may see it named (items.ts publicItem), by item id. The record
 * itself is Joel's and holds everything; whatever the studio puts in front of viewers (the watch window)
 * is built from this, so an item whose words are held back is never shown by its own title or text.
 */
const shown = (answer: ShowAnswer) => {
  const { show } = answer;
  const segmentId = show.state.segmentId;
  const publicItems = Object.fromEntries(show.rundown.segments.flatMap((segment) => (segment.plan?.items ?? []).map((item) => [item.id, publicItem(item)] as const)));
  return { ok: answer.ok, said: answer.said, show, budgetSec: segmentId ? budgetOf(show, segmentId) : null, connections: engineShows().connections(show.rundown.showId), publicItems };
};

const PROJECT_ID = /^[a-zA-Z0-9_-]{1,80}$/;
const SHOW_OP = /^\/api\/show\/shows\/([a-z0-9-]{3,64})(?:\/([a-z-]+))?$/;
const CHAT_OP = /^\/api\/show\/chat\/([A-Za-z0-9_-]{4,20})\/(approve|dismiss)$/;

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
  // A show's recording, once its capture has finished: every connection's lane put together onto the
  // timeline (see lanes.ts), then cut the way a finished ordinary session is. Safe to ask again.
  if (req.method === 'POST' && url.pathname === '/api/show/compose') {
    const { project } = await readJson<{ project?: unknown }>(req);
    if (typeof project !== 'string' || !PROJECT_ID.test(project)) throw new UserError('Say which recording (its session id).');
    const dir = path.join(projectsDir, project);
    if (!fs.existsSync(dir) || !lanesOf(dir).length) throw new UserError('That recording has no show connections to put together.', 404);
    const saved = await composeLanes(dir);
    // A test session is not cut unless asked for, as with an ordinary one (socket.ts cutsItself).
    if (saved?.onTimeline && (!(await sessionInfo(dir)).test || env('YAPPED_PRODUCE_TESTS') === '1')) produceLater(project);
    sendJson(res, 200, saved);
    return true;
  }
  // Shows: the list, a new one, one of them, and what happened in it. A new show is its title and segments
  // (a stream segment may carry a plan with its items), and may say rehearsal: false, the day it is for
  // and its purpose ('run-through' or 'tonight'); the store checks every one of them.
  if (url.pathname === '/api/show/shows') {
    if (req.method === 'GET') {
      sendJson(res, 200, await engineShows().list());
      return true;
    }
    if (req.method === 'POST') {
      try {
        const show = engineShows().create(await readJson(req));
        sendJson(res, 200, shown({ ok: true, said: 'Made.', show }));
      } catch (err) {
        throw showFailed(err);
      }
      return true;
    }
  }
  const op = SHOW_OP.exec(url.pathname);
  if (op) {
    const [, showId, action] = op as unknown as [string, string, string | undefined];
    const shows = engineShows();
    try {
      if (req.method === 'GET' && !action) {
        sendJson(res, 200, shown({ ok: true, said: '', show: shows.get(showId) }));
        return true;
      }
      if (req.method === 'GET' && action === 'log') {
        shows.get(showId);
        sendJson(res, 200, await shows.history(showId));
        return true;
      }
      if (req.method !== 'POST' || !action) return false;
      const body = await readJson<Record<string, unknown>>(req);
      const id = typeof body.segmentId === 'string' ? body.segmentId : '';
      const on = body.on === true;
      if (['rehearsal', 'auto-advance'].includes(action) && typeof body.on !== 'boolean') throw new UserError('Say on: true or on: false.');
      const done: Record<string, () => ShowAnswer> = {
        begin: () => shows.begin(showId),
        advance: () => shows.advance(showId, 'creator', typeof body.to === 'string' ? body.to : undefined),
        'cancel-advance': () => shows.cancelAdvance(showId),
        skip: () => shows.skip(showId, id),
        extend: () => shows.extend(showId, id, Number(body.seconds)),
        reorder: () => shows.reorder(showId, body.order),
        'take-control': () => shows.takeControl(showId),
        release: () => shows.release(showId),
        scene: () => shows.scene(showId, body.scene),
        participation: () => shows.participation(showId, body.participation),
        mute: () => {
          if (body.what !== 'direction' && body.what !== 'cohost') throw new UserError('Mute direction or the cohost.');
          if (typeof body.muted !== 'boolean') throw new UserError('Say muted: true or muted: false.');
          return shows.mute(showId, body.what, body.muted);
        },
        rehearsal: () => shows.rehearsal(showId, on),
        'auto-advance': () => shows.autoAdvance(showId, on),
        // What a stream segment reacts to: put one on ({ itemId } or { step: 1 | -1 }), mark one, add one.
        item: () => shows.item(showId, { itemId: body.itemId, step: body.step }),
        'item-status': () => shows.itemStatus(showId, body.itemId, body.status),
        'item-add': () => shows.itemAdd(showId, id, body.item),
        // Put away a show that will not be played. Refused while a session is open on it.
        abandon: () => shows.abandon(showId),
      };
      const run = done[action];
      if (!run) return false;
      sendJson(res, 200, shown(run()));
    } catch (err) {
      throw showFailed(err);
    }
    return true;
  }

  // Every health line. The studio says which recording is its own, so that one can be looked at.
  if (req.method === 'GET' && url.pathname === '/api/show/health') {
    res.setHeader('cache-control', 'no-store');
    sendJson(res, 200, await gatherHealth(url.searchParams.get('recording')));
    return true;
  }
  // The broadcast preflight for a show: what has to be true before a stream, and where it would go.
  if (req.method === 'GET' && url.pathname === '/api/show/preflight') {
    res.setHeader('cache-control', 'no-store');
    sendJson(res, 200, await check(url.searchParams.get('show'), url.searchParams.get('recording')));
    return true;
  }
  // Start the broadcast. Only from the studio's Start broadcast button, after its deliberate confirm, with
  // the preflight passing at this moment. Nothing else in Yapped calls this; no test or script does.
  if (req.method === 'POST' && url.pathname === '/api/show/broadcast/start') {
    const body = await readJson<{ show?: unknown; confirm?: unknown; recording?: unknown }>(req);
    if (body.confirm !== CONFIRM_STREAM) throw new UserError('A broadcast is only started by a deliberate, confirmed action.', 400);
    const report = await check(typeof body.show === 'string' ? body.show : null, typeof body.recording === 'string' ? body.recording : null);
    if (!report.canStart) throw new UserError(`Not starting: ${report.blockers.join(' ')}`, 409);
    const control = engineObs()!;
    try {
      await control.startStream(CONFIRM_STREAM);
    } catch (err) {
      throw obsFailed(err);
    }
    sendJson(res, 200, { state: control.state() });
    return true;
  }

  // Whether chat is open, paused or in raid mode (paused for ten minutes, then open by itself), and
  // whether the Twitch rule applies now. Paused: Gremlin is given no chat and nothing is offered for the
  // program. POST { mode, forMs? } sets it.
  if (url.pathname === '/api/show/chat/mode' && (req.method === 'GET' || req.method === 'POST')) {
    if (req.method === 'POST') {
      const { mode, forMs } = await readJson<{ mode?: unknown; forMs?: unknown }>(req);
      if (typeof mode !== 'string' || !CHAT_MODES.includes(mode as ChatMode)) throw new UserError('Say mode: open, paused or raid.');
      if (forMs !== undefined && typeof forMs !== 'number') throw new UserError('forMs is a number of milliseconds.');
      try {
        chatDesk.setMode(mode as ChatMode, forMs);
      } catch (err) {
        throw new UserError(err instanceof Error ? err.message : String(err));
      }
    }
    res.setHeader('cache-control', 'no-store');
    sendJson(res, 200, { ...chatDesk.mode(), said: chatDesk.modeSaid(), rule: platformRule() });
    return true;
  }
  // Chat lines on offer for the program. Nothing from the chat reaches the program unless approved here.
  if (req.method === 'GET' && url.pathname === '/api/show/chat') {
    sendJson(res, 200, chatDesk.candidates());
    return true;
  }
  const chatOp = CHAT_OP.exec(url.pathname);
  if (req.method === 'POST' && chatOp) {
    const [, id, action] = chatOp as unknown as [string, string, 'approve' | 'dismiss'];
    if (action === 'dismiss') {
      chatDesk.dismiss(id);
      sendJson(res, 200, chatDesk.candidates());
      return true;
    }
    const { forMs } = await readJson<{ forMs?: unknown }>(req);
    let line;
    // (Refused with 409: gone, or holding a link, abuse or someone's personal details.)
    try {
      line = chatDesk.approve(id);
    } catch (err) {
      throw new UserError(err instanceof Error ? err.message : String(err), 409);
    }
    program.setChat({ who: line.who, text: line.text }, typeof forMs === 'number' ? forMs : undefined);
    sendJson(res, 200, program.snapshot());
    return true;
  }
  return false;
}

/** The preflight as it stands now: OBS, its stream settings, the show, the recording, and Restream's list. */
async function check(showId: string | null, recording: string | null) {
  let show = null;
  if (showId) {
    try {
      show = engineShows().get(showId);
    } catch (err) {
      throw showFailed(err);
    }
  }
  const control = engineObs();
  const [health, stream, list] = await Promise.all([
    gatherHealth(recording),
    control && control.state().status === 'ready' ? control.streamService().catch(() => null) : Promise.resolve(null),
    destinations().catch(() => null),
  ]);
  return preflight({ at: Date.now(), show, health, obs: control ? control.state() : null, stream, program: programLink(), destinations: list });
}
