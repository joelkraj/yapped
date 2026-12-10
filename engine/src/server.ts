import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { WebSocketServer } from 'ws';
import type { CaptureReport, FinishRequest } from '@yapped/shared';
import './env.js';
import { projectsDir, repoRoot, studioDist } from './config.js';
import { createGuard } from './guard.js';
import { readJson, sendJson, UserError } from './http-util.js';
import { restreamSignedIn, restreamSignIn, restreamSignOut, restreamStatus } from './live/restream.js';
import { handleLab } from './lab/routes.js';
import { handleProduction } from './production/routes.js';
import { handlePublishing } from './publish/routes.js';
import { handleLearning } from './learning/routes.js';
import { handleShow } from './show/routes.js';
import { handleReview, sendReviewMedia } from './review/routes.js';
import { handleHq } from './hq/routes.js';
import { handlePair } from './cohost/pair-routes.js';
import { handleStreamModel, readVideoDep, sharpenDep } from './stream/model-routes.js';
import { handleStream } from './stream/routes.js';
import { handleDay } from './day-routes.js';
import { handlePitches } from './production/pitch-routes.js';
import { startDayPrep } from './day.js';
import { keeperLine, startPublishKeeper } from './publish/keeper.js';
import type { Guard } from './guard.js';
import { listenForProgram } from './show/program-server.js';
import { listDecks } from './game/decks.js';
import { writeDeck, type DeckRequest } from './game/deck-writer.js';
import { liveModels } from './live/cohost.js';
import { createSession, finishSession, getSession, openTrack } from './project.js';
import { handleLiveSocket } from './live/socket.js';
import { acceptTrackSocket } from './track-socket.js';
import { checkMediaLink, listShorts, sendMedia } from './shorts.js';
import { picturePath } from './game/pictures.js';
import { approve, approveEpisode, draftCaptions, listPosts, skip, type EpisodeRequest, type PostRequest } from './posting.js';
import { episodeOf } from './episode.js';
import { channelProblems, listChannels, saveChannel, type Channel } from './channels.js';
import { listPersonas } from './cohost/persona.js';
import { personaVersionStatus } from './cohost/revision.js';
import { makingOf, repaintLook, startArt, startMaking } from './cohost/maker.js';
import { produceLater, productionOf, resumeProductions } from './produce.js';
import { today } from './today.js';
import { notify, pushKeys, subscribe } from './push.js';
import { cancelScheduled, schedule } from './schedule.js';
import { restock, restockState, settleRestock } from './plan.js';
import { addMemory, forgetMemory, loadMemories, type MemoryKind } from './cohost/memory.js';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
};

/** Serve the built studio, so one localhost address is enough outside dev. */
function serveStatic(urlPath: string, res: http.ServerResponse) {
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.resolve(studioDist, rel);
  if (!file.startsWith(studioDist + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

export interface Engine {
  port: number;
  /** Emits 'finished' with a CaptureReport when a capture session completes. */
  events: EventEmitter;
  close(): Promise<void>;
}

/**
 * The day's prep hands the model's two steps to P16 as they are: sharpening the plan and reading its videos.
 * (Each still goes through the models budget, and runs only when the prep runs with the model.)
 */
const modelSteps = { sharpen: sharpenDep, readVideo: readVideoDep };

/**
 * The route handlers after the engine's own routes, in order. Each answers the paths it owns and returns
 * true, or false to pass the request on. Exported so a test can walk the mounted routes without a port.
 * Called only after the guard has passed the request (token and origin).
 */
export async function engineHandlers(req: http.IncomingMessage, res: http.ServerResponse, url: URL, guard: Guard): Promise<boolean> {
  if (await handleLab(req, res, url)) return true;
  if (await handleProduction(req, res, url, guard)) return true;
  if (await handlePublishing(req, res, url, guard)) return true;
  if (await handleLearning(req, res, url, guard)) return true;
  if (await handleShow(req, res, url, guard)) return true;
  if (await handleReview(req, res, url, guard)) return true;
  if (await handleHq(req, res, url, guard)) return true;
  // The score between the two (GET /api/pair checks the token itself: the server lets that path through for phone pairing).
  if (await handlePair(req, res, url, guard)) return true;
  // The model's part of the stream plan before the plan's own routes, which pass those two paths on.
  if (await handleStreamModel(req, res, url, guard)) return true;
  if (await handleStream(req, res, url, guard)) return true;
  if (await handlePitches(req, res, url)) return true;
  if (await handleDay(req, res, url, guard, { keeper: async () => keeperLine(), deps: modelSteps })) return true;
  return false;
}

export function startEngine(port: number): Promise<Engine> {
  const events = new EventEmitter();
  const guard = createGuard(port);
  // Large enough for a second of 1080p video, small enough that nothing can flood the engine's memory.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (url.pathname === '/api/health') return sendJson(res, 200, { ok: true });

      // Back from signing in to Restream. A browser arriving from another site carries no token, so
      // what proves the sign-in was begun here is the random word it was sent out with.
      if (req.method === 'GET' && url.pathname === '/restream/callback') {
        const page = (title: string, line: string) => {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;margin:15vh auto;max-width:28rem;padding:0 1rem"><h1 style="font-size:1.3rem">${title}</h1><p>${line}</p>`);
        };
        try {
          await restreamSignedIn(url.searchParams.get('code') ?? '', url.searchParams.get('state') ?? '');
          return page('Restream is connected', 'The cohost can hear your chat now. You can close this tab and go back to the studio.');
        } catch (err) {
          return page('Restream is not connected', (err instanceof UserError ? err.message : 'Something went wrong signing in.').replace(/[<>&]/g, ''));
        }
      }

      // Finished videos, for a <video> element: it cannot send the token, so the link is signed with it instead.
      if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/media/')) {
        const refused = guard.refuse(req);
        const file = refused ? null : checkMediaLink(guard.token, url);
        if (!file) return sendJson(res, 403, { error: refused ?? 'This video link is wrong or out of date. Reload the list.' });
        return await sendMedia(req, res, file);
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/review-media/')) return await sendReviewMedia(req, res, url, guard);

      // Only the studio may use the engine. The studio's own files are public; the token is open to its page;
      // everything else under /api also needs the token.
      const isApi = url.pathname.startsWith('/api/');
      const needsToken = isApi && url.pathname !== '/api/token' && url.pathname !== '/api/pair';
      const refused = isApi ? guard.refuse(req, needsToken ? { token: req.headers["x-yapped-token"] as string | undefined } : undefined) : null;
      if (refused) return sendJson(res, 403, { error: refused });
      // A phone has to be paired before it gets anything, the token included.
      if (isApi && guard.remote(req)) {
        if (req.method === 'POST' && url.pathname === '/api/pair') {
          if (guard.tooMany('pair', 6)) return sendJson(res, 429, { error: 'Too many tries. Wait a minute.' });
          const device = guard.pair(String((await readJson<{ code?: string }>(req)).code ?? ''));
          return device ? sendJson(res, 200, { device }) : sendJson(res, 403, { error: 'That is not the pairing code. It is printed where the engine is running.' });
        }
        if (!guard.paired(req.headers['x-yapped-device'] as string | undefined)) return sendJson(res, 401, { error: 'This device is not paired with the engine.', pair: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/token') {
        res.setHeader('cache-control', 'no-store');
        res.setHeader('x-content-type-options', 'nosniff');
        return sendJson(res, 200, { token: guard.token });
      }
      // Lab runs and voice lines are paid calls; a runaway loop should not be able to make hundreds.
      if (req.method === 'POST' && url.pathname.startsWith('/api/lab/') && guard.tooMany('lab', 30)) {
        return sendJson(res, 429, { error: 'Too many requests in the last minute. Wait a moment and try again.' });
      }
      if (req.method === 'GET' && url.pathname === '/api/games/decks') return sendJson(res, 200, await listDecks());
      // Writing a deck is a paid call to a language model.
      if (req.method === 'POST' && url.pathname === '/api/games/decks') {
        if (guard.tooMany('decks', 10)) return sendJson(res, 429, { error: 'Too many decks in the last minute. Wait a moment and try again.' });
        return sendJson(res, 200, await writeDeck(await readJson<DeckRequest>(req)));
      }
      if (req.method === 'GET' && url.pathname === '/api/live/models') return sendJson(res, 200, liveModels());
      // The chat of a stream sent out through Restream: whether it can be read, signing in, signing out.
      if (req.method === 'GET' && url.pathname === '/api/restream') return sendJson(res, 200, await restreamStatus());
      if (req.method === 'POST' && url.pathname === '/api/restream/sign-in') return sendJson(res, 200, { url: restreamSignIn() });
      if (req.method === 'POST' && url.pathname === '/api/restream/sign-out') return sendJson(res, 200, (await restreamSignOut(), await restreamStatus()));
      if (req.method === 'GET' && url.pathname === '/api/shorts') return sendJson(res, 200, await listShorts(guard.token));
      // Making a new cohost: its personality and one picture first, then (on a yes) the rest of its art.
      if (req.method === 'POST' && url.pathname === '/api/personas/make') {
        if (guard.tooMany('maker', 4)) return sendJson(res, 429, { error: 'Too many cohosts started in the last minute. Wait a moment.' });
        return sendJson(res, 200, await startMaking(String((await readJson<{ description?: string }>(req)).description ?? '')));
      }
      const maker = url.pathname.match(/^\/api\/personas\/make\/([a-z0-9-]{1,40})(?:\/(look|art))?$/);
      if (maker && req.method === 'GET' && !maker[2]) return sendJson(res, 200, (await makingOf(maker[1]!)) ?? { status: 'none' });
      if (maker && req.method === 'POST' && maker[2]) {
        // Each of these is paid calls to an image model.
        if (guard.tooMany('maker-art', 6)) return sendJson(res, 429, { error: 'Too much art asked for in the last minute. Wait a moment.' });
        return sendJson(res, 200, await (maker[2] === 'look' ? repaintLook(maker[1]!) : startArt(maker[1]!)));
      }
      // Notifications: the key a phone needs to subscribe, its address once it has, and a test.
      if (req.method === 'GET' && url.pathname === '/api/push/key') return sendJson(res, 200, { key: (await pushKeys()).publicKey });
      if (req.method === 'POST' && url.pathname === '/api/push/subscribe') {
        await subscribe((await readJson<{ endpoint?: string }>(req)).endpoint);
        // Prove it works straight away: the phone should buzz within a few seconds.
        return sendJson(res, 200, { ok: true, reached: await notify() });
      }
      if (req.method === 'GET' && url.pathname === '/api/today') return sendJson(res, 200, await today(guard.token));
      // Which persona version a live session would run for each cohost, and why v1 if the chosen one no longer fits.
      if (req.method === 'GET' && url.pathname === '/api/personas/versions') {
        const all = await listPersonas();
        return sendJson(res, 200, await Promise.all(all.map((p) => personaVersionStatus(p.id).catch(() => ({ id: p.id, chosen: 'v1', runs: 'v1', setting: null })))));
      }
      if (req.method === 'GET' && url.pathname === '/api/channels') {
        const personas = (await listPersonas()).map((p) => p.id);
        return sendJson(res, 200, (await listChannels()).map((channel) => ({ ...channel, problems: channelProblems(channel, personas) })));
      }
      if (req.method === 'POST' && url.pathname === '/api/channels') {
        const personas = (await listPersonas()).map((p) => p.id);
        const channel = await saveChannel(await readJson<Partial<Channel>>(req), personas);
        return sendJson(res, 200, { ...channel, problems: channelProblems(channel, personas) });
      }
      // Cut a session's Shorts (again). It happens by itself when a live session is saved.
      const cut = url.pathname.match(/^\/api\/sessions\/([a-zA-Z0-9_-]{1,80})\/produce$/);
      if (cut && req.method === 'GET') return sendJson(res, 200, (await productionOf(cut[1]!)) ?? { status: 'none' });
      if (cut && req.method === 'POST') {
        // Cutting a session is several paid calls to a language model.
        if (guard.tooMany('produce', 6)) return sendJson(res, 429, { error: 'Too many edits started in the last minute. Wait a moment.' });
        if (!fs.existsSync(path.join(projectsDir, cut[1]!, 'timeline.json'))) return sendJson(res, 404, { error: 'That session has no recording to edit.' });
        produceLater(cut[1]!, true);
        return sendJson(res, 202, { status: 'waiting' });
      }
      // Posting. Nothing is posted without the creator tapping Post on that Short.
      if (req.method === 'GET' && url.pathname === '/api/posts') return sendJson(res, 200, await listPosts());
      if (req.method === 'POST' && url.pathname === '/api/posts/draft') {
        // Writing captions is a paid call to a language model.
        if (guard.tooMany('captions', 20)) return sendJson(res, 429, { error: 'Too many captions in the last minute. Wait a moment.' });
        const body = await readJson<{ sessionId: string; editId: string }>(req);
        return sendJson(res, 200, await draftCaptions(String(body.sessionId), String(body.editId)));
      }
      if (req.method === 'POST' && url.pathname === '/api/posts') {
        if (guard.tooMany('posts', 10)) return sendJson(res, 429, { error: 'Too many posts in the last minute. Wait a moment.' });
        return sendJson(res, 200, await approve(await readJson<PostRequest>(req)));
      }
      // A session's full-length episode: what was written for it, and sending it to YouTube.
      const about = url.pathname.match(/^\/api\/sessions\/([a-zA-Z0-9_-]{1,80})\/episode$/);
      if (about && req.method === 'GET') return sendJson(res, 200, (await episodeOf(about[1]!)) ?? { title: '' });
      if (req.method === 'POST' && url.pathname === '/api/posts/episode') {
        if (guard.tooMany('posts', 10)) return sendJson(res, 429, { error: 'Too many posts in the last minute. Wait a moment.' });
        return sendJson(res, 200, await approveEpisode(await readJson<EpisodeRequest>(req)));
      }
      // What a cohost remembers: the table, taking a row out, putting one in by hand.
      const memory = url.pathname.match(/^\/api\/memory\/([a-z0-9-]{1,40})(?:\/(forget))?$/);
      if (memory && req.method === 'GET' && !memory[2]) return sendJson(res, 200, (await loadMemories(memory[1]!)).reverse());
      if (memory && req.method === 'POST' && memory[2] === 'forget') return sendJson(res, 200, { ok: await forgetMemory(memory[1]!, String((await readJson<{ id?: string }>(req)).id ?? '')) });
      if (memory && req.method === 'POST' && !memory[2]) {
        const body = await readJson<{ kind?: string; text?: string; who?: string }>(req);
        return sendJson(res, 200, await addMemory(memory[1]!, (body.kind ?? 'about-creator') as MemoryKind, String(body.text ?? ''), String(body.who ?? '')));
      }
      // New games to record: write a few for a channel, and how that is going.
      if (req.method === 'GET' && url.pathname === '/api/plan/restock') return sendJson(res, 200, (await restockState()) ?? { status: 'none' });
      if (req.method === 'POST' && url.pathname === '/api/plan/restock') {
        // Each game written is several paid calls.
        if (guard.tooMany('restock', 2)) return sendJson(res, 429, { error: 'New games were asked for a moment ago. Wait a minute.' });
        const body = await readJson<{ channel?: string; count?: number }>(req);
        return sendJson(res, 202, await restock(body.channel, Number(body.count) || 3));
      }
      // The schedule: what is waiting to go out, whether the posting times are good ones, and taking a post back.
      // Reading it asks Upload-Post nothing about the audience's busy hours: only the press below does.
      if (req.method === 'GET' && url.pathname === '/api/schedule') return sendJson(res, 200, await schedule());
      if (req.method === 'POST' && url.pathname === '/api/schedule/best-times') {
        if (guard.tooMany('best-times', 2)) return sendJson(res, 429, { error: 'Upload-Post was asked a moment ago. Wait a minute.' });
        return sendJson(res, 200, await schedule(fetch, { askBestTimes: true }));
      }
      if (req.method === 'POST' && url.pathname === '/api/posts/cancel') {
        const body = await readJson<{ key?: string; profileId?: string }>(req);
        await cancelScheduled(String(body.key ?? ''), fetch, typeof body.profileId === 'string' && body.profileId ? { profileId: body.profileId } : {});
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/api/posts/skip') return sendJson(res, 200, await skip(await readJson<{ sessionId: string; editId: string; why?: string; duplicate?: boolean }>(req)));
      // The picture of a game item, for the studio's cards.
      const picture = url.pathname.match(/^\/api\/pictures\/(.+)$/);
      if (req.method === 'GET' && picture) {
        const file = picturePath(decodeURIComponent(picture[1]!));
        if (!file || !fs.existsSync(file)) return sendJson(res, 404, { error: 'no such picture' });
        res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
        return void fs.createReadStream(file).pipe(res);
      }
      // A cohost's art for the studio: its pose pictures and its den. Nothing else in personas/ is served.
      const art = url.pathname.match(/^\/api\/art\/([a-z0-9-]{1,40})\/((?:[a-z]+-(?:open|closed|blink))|den|look)\.png$/);
      if (req.method === 'GET' && art) {
        const folder = art[2] === 'den' ? `${art[1]}-den` : `${art[1]}-avatar`;
        const file = path.join(repoRoot, 'personas', folder, `${art[2]}.png`);
        if (!fs.existsSync(file)) return sendJson(res, 404, { error: 'no such art' });
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
        return void fs.createReadStream(file).pipe(res);
      }

      if (req.method === 'POST' && url.pathname === '/api/sessions') {
        const session = await createSession();
        return sendJson(res, 200, { sessionId: session.id });
      }

      const finish = url.pathname.match(/^\/api\/sessions\/([^/]+)\/finish$/);
      if (req.method === 'POST' && finish) {
        const session = getSession(finish[1]!);
        if (!session) return sendJson(res, 404, { error: 'unknown session' });
        const body = await readJson<FinishRequest>(req);
        const report: CaptureReport = await finishSession(session, body);
        events.emit('finished', report);
        return sendJson(res, 200, report);
      }

      if (await engineHandlers(req, res, url, guard)) return;

      if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'not found' });
      if (req.method === 'GET') return serveStatic(url.pathname, res);
      res.writeHead(405).end();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[engine] request failed:', message);
      if (!res.headersSent) sendJson(res, err instanceof UserError ? err.status : 500, { error: message });
      else res.end();
    }
  });

  // /ws/live is a live conversation with the cohost. /ws/track is one socket per
  // recorded track: every binary message is appended to that track's file.
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const refused = guard.refuse(req, { token: url.searchParams.get('token') }) ?? (guard.remote(req) && !guard.paired(url.searchParams.get('device')) ? 'This device is not paired with the engine.' : null);
    if (refused) {
      console.error(`[engine] refused a connection to ${url.pathname}: ${refused}`);
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    if (url.pathname === '/ws/live') {
      wss.handleUpgrade(req, socket, head, (ws) => void handleLiveSocket(ws, url));
      return;
    }
    if (url.pathname !== '/ws/track') {
      socket.destroy();
      return;
    }
    const session = getSession(url.searchParams.get('session') ?? '');
    if (!session) {
      socket.destroy();
      return;
    }
    let track: ReturnType<typeof openTrack>;
    try {
      const format = url.searchParams.get('format') === 'pcm' ? 'pcm' : 'media';
      track = openTrack(session, {
        trackId: url.searchParams.get('track') ?? '',
        format,
        ext: url.searchParams.get('ext') ?? undefined,
        sampleRate: Number(url.searchParams.get('rate')) || undefined,
      });
    } catch (err) {
      console.error('[engine] track rejected:', err instanceof Error ? err.message : err);
      socket.destroy();
      return;
    }
    acceptTrackSocket(wss, req, socket, head, track);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    // Local only: the engine holds keys and writes files, so it never listens on the network.
    server.listen(port, '127.0.0.1', () => {
      // Carry on with any session that was being cut when the engine last stopped.
      void resumeProductions().catch(() => undefined);
      void settleRestock().catch(() => undefined);
      // Sends approved and autopilot posts at their times without the Publish tab open, after a read-only
      // account check it runs once itself. It decides for itself whether it may run (no key, off, tests).
      const stopKeeper = startPublishKeeper();
      // The day's prep, by itself once a day at YAPPED_PREP_AT (06:00 unless set; off turns it off).
      const stopPrep = startDayPrep(modelSteps);
      // The public program for OBS, on a port of its own (see show/program-server.ts). The engine does not wait on it.
      const programServer = listenForProgram(port);
      if (guard.phoneHost) console.log(`[engine] phone: open https://${guard.phoneHost} and pair it with the code ${guard.pairingCode()}`);
      resolve({
        port,
        events,
        close: () =>
          new Promise<void>((done) => {
            stopKeeper();
            stopPrep();
            wss.close();
            server.closeAllConnections();
            server.close(() => void programServer.close().then(done, done));
          }),
      });
    });
  });
}
