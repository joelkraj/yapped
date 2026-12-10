import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ProgramEvent, ProgramSnapshot } from '@yapped/shared';
import { projectsDir, repoRoot, studioDist } from '../config.js';
import { env } from '../env.js';
import { picturePath } from '../game/pictures.js';
import { showPairOnScreen, type PairScreen } from './pair-screen.js';
import { program as engineProgram, type Program } from './program.js';

/**
 * The program's own server, for an OBS Browser Source: the program page, its pictures and art, and one
 * socket that only ever sends snapshots.
 *
 * It listens on a port of its own (the engine's plus one, 4748 by default) and not on the engine's,
 * because any page served from the engine's address can read the engine's token and do anything the
 * studio can. This one has nothing of the kind: no /api, no token, no way to send it anything. What it
 * asks for instead is the program key, a random word kept in projects/_secrets/program.json that opens
 * the program and nothing else, so it can sit in the Browser Source's address. A page that connects is
 * sent the program as it stands, and every change after that; never what came before it, so a reload
 * shows the board as it is and says nothing again.
 */

const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
const PROXY_HEADERS = ['tailscale-user-login', 'tailscale-user-name', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded'];
/** The studio's dev server, whose program page reaches this socket through its proxy. */
const STUDIO_DEV_PORT = 5173;
/** More pages than anyone points at one program (OBS, a preview, a phone through the dev server). */
const MAX_WATCHERS = 16;
/** A page that has stopped answering is let go, so a closed OBS does not hold a socket for the rest of the show. */
const PING_MS = 20_000;
/** A page this far behind is let go: it connects again and gets the program as it stands. */
const MAX_BEHIND_BYTES = 256 * 1024;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

export interface ProgramServerOptions {
  /** 0 for any free port. */
  port: number;
  /** The program key: what a page has to show to be sent the program. */
  key: string;
  program?: Program;
  /** The built studio (studio/dist). */
  dist?: string;
  /** Where a deck picture is on disk, from its `<deck>/<item>.jpg`. */
  pictureFile?: (picture: string) => string | null;
  /** Where a persona's art is on disk: a pose picture or its den. */
  artFile?: (personaId: string, name: string) => string | null;
}

export interface ProgramServer {
  port: number;
  close(): Promise<void>;
}

const defaultArt = (personaId: string, name: string) =>
  /^[a-z0-9-]{1,40}$/.test(personaId) ? path.join(repoRoot, 'personas', name === 'den' ? `${personaId}-den` : `${personaId}-avatar`, `${name}.png`) : null;

/** The page to show when the studio has not been built: OBS shows this instead of a blank. */
const NOT_BUILT = '<!doctype html><meta charset="utf-8"><title>Yapped program</title><body style="margin:0;background:#101318;color:#e8eaf0;font:32px system-ui;display:grid;place-items:center;height:100vh"><p>The program page is not built yet. Run <code>pnpm build</code> and reload.</p>';

export function startProgramServer(options: ProgramServerOptions): Promise<ProgramServer> {
  const into = options.program ?? engineProgram;
  const dist = path.resolve(options.dist ?? studioDist);
  const pictureFile = options.pictureFile ?? picturePath;
  const artFile = options.artFile ?? defaultArt;
  const wanted = Buffer.from(options.key);
  const keyOk = (given: string | null) => {
    const presented = Buffer.from(given ?? '');
    return wanted.length > 0 && presented.length === wanted.length && timingSafeEqual(presented, wanted);
  };
  // Only this computer, asked by its own name: a request through Tailscale or a proxy, or under a
  // hostile domain that resolves to 127.0.0.1, is not OBS.
  const local = (req: http.IncomingMessage) => LOCAL_HOST.test(req.headers.host ?? '') && !PROXY_HEADERS.some((name) => req.headers[name] !== undefined);
  const origins = new Set<string>();
  for (const host of ['localhost', '127.0.0.1']) origins.add(`http://${host}:${STUDIO_DEV_PORT}`);
  let port = 0;

  // A refused page is written down once a minute at most: OBS with an old key tries every few seconds.
  const toldAt = new Map<string, number>();
  const refused = (why: string) => {
    if (Date.now() - (toldAt.get(why) ?? 0) < 60_000) return;
    toldAt.set(why, Date.now());
    console.error(`[program] refused a page: ${why}`);
  };

  const plain = (res: http.ServerResponse, status: number, text: string, extra: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
    res.end(text);
  };
  const file = (req: http.IncomingMessage, res: http.ServerResponse, at: string | null, headers: Record<string, string>) => {
    if (!at || !fs.existsSync(at) || !fs.statSync(at).isFile()) return plain(res, 404, 'Not found');
    res.writeHead(200, { 'content-type': MIME[path.extname(at)] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...headers });
    if (req.method === 'HEAD') return void res.end();
    fs.createReadStream(at).on('error', () => res.destroy()).pipe(res);
  };
  /** A file of the built studio, never one outside it (or, for its assets, outside its assets). */
  const built = (rel: string, within = dist) => {
    const at = path.resolve(dist, rel);
    return at.startsWith(within + path.sep) ? at : null;
  };

  const server = http.createServer((req, res) => {
    try {
      answer(req, res);
    } catch (err) {
      // (A malformed address, say: the program server never takes the engine down with it.)
      console.error('[program] a request failed:', err instanceof Error ? err.message : err);
      if (!res.headersSent) plain(res, 400, 'Bad request');
      else res.end();
    }
  });
  const answer = (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!local(req)) return plain(res, 403, 'The program is only served to this computer.');
    // Nothing is ever sent to the program: it is read and nothing else.
    if (req.method !== 'GET' && req.method !== 'HEAD') return plain(res, 405, 'The program is read only.', { allow: 'GET, HEAD' });

    if (url.pathname === '/' || url.pathname === '/program.html') {
      const page = built('program.html');
      if (!page || !fs.existsSync(page)) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return void res.end(req.method === 'HEAD' ? undefined : NOT_BUILT);
      }
      return file(req, res, page, {
        'cache-control': 'no-store',
        // The page may talk to this server and nothing else, and may not be put in another page's frame.
        'content-security-policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      });
    }
    if (url.pathname.startsWith('/assets/')) return file(req, res, built(decodeURIComponent(url.pathname.slice(1)), path.join(dist, 'assets')), { 'cache-control': 'public, max-age=31536000, immutable' });
    // Whether the key is right: the page asks when its socket will not open, to tell a wrong link from an engine that is down.
    if (url.pathname === '/program/ping') {
      res.writeHead(keyOk(url.searchParams.get('key')) ? 204 : 403, { 'cache-control': 'no-store' });
      return void res.end();
    }
    const picture = url.pathname.match(/^\/program\/pic\/([A-Za-z0-9_-]{22})\.jpg$/);
    const art = url.pathname.match(/^\/program\/art\/((?:[a-z]+-(?:open|closed|blink))|den)\.png$/);
    if (picture || art) {
      if (!keyOk(url.searchParams.get('key'))) return plain(res, 403, 'The program key is missing or wrong.');
      // Only pictures that have been on the program: a picture's link is made when its item is revealed.
      const deckPicture = picture ? into.picture(picture[1]!) : null;
      const persona = into.personaId();
      const at = picture ? (deckPicture ? pictureFile(deckPicture) : null) : persona ? artFile(persona, art![1]!) : null;
      return file(req, res, at, { 'cache-control': 'private, max-age=3600' });
    }
    return plain(res, 404, 'Not found');
  };

  // Nothing a page sends is read: the socket is closed at the first message, and none can be large.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const watch = (ws: WebSocket) => {
    const send = (snapshot: ProgramSnapshot) => {
      if (ws.readyState !== ws.OPEN) return;
      if (ws.bufferedAmount > MAX_BEHIND_BYTES) return void ws.terminate();
      const event: ProgramEvent = { type: 'snapshot', snapshot };
      ws.send(JSON.stringify(event));
    };
    send(into.snapshot());
    const stop = into.subscribe(send);
    let alive = true;
    ws.on('pong', () => void (alive = true));
    const ping = setInterval(() => {
      if (!alive) return void ws.terminate();
      alive = false;
      ws.ping();
    }, PING_MS);
    ping.unref();
    ws.on('message', () => ws.close(1008, 'The program accepts nothing.'));
    ws.on('close', () => {
      stop();
      clearInterval(ping);
    });
    ws.on('error', () => undefined);
  };

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const origin = req.headers.origin;
    const why =
      url.pathname !== '/ws/program'
        ? 'no such socket'
        : !local(req)
          ? 'not from this computer'
          : origin !== undefined && !origins.has(origin)
            ? 'from a page that is not the program'
            : !keyOk(url.searchParams.get('key'))
              ? 'the program key is missing or wrong'
              : wss.clients.size >= MAX_WATCHERS
                ? 'too many program pages open'
                : null;
    if (why) {
      // (The key is never written down: only why the page was refused.)
      refused(why);
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, watch);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    // Local only, like the engine.
    server.listen(options.port, '127.0.0.1', () => {
      server.off('error', reject);
      server.on('error', (err) => console.error('[program] the program server had a problem:', err.message));
      port = (server.address() as AddressInfo).port;
      for (const host of ['localhost', '127.0.0.1']) origins.add(`http://${host}:${port}`);
      resolve({
        port,
        close: () =>
          new Promise<void>((done) => {
            for (const client of wss.clients) client.terminate();
            wss.close();
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

/**
 * The program key. It stays the same from one start of the engine to the next, so the address in OBS
 * keeps working; YAPPED_PROGRAM_KEY sets one by hand. It opens the program and nothing else.
 */
export function programKey(): string {
  const given = env('YAPPED_PROGRAM_KEY');
  if (given) return given;
  const file = path.join(projectsDir, '_secrets', 'program.json');
  try {
    const kept = (JSON.parse(fs.readFileSync(file, 'utf8')) as { key?: unknown }).key;
    if (typeof kept === 'string' && kept.length >= 16) return kept;
  } catch {
    // None made yet.
  }
  const key = randomBytes(18).toString('base64url');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ key }), { mode: 0o600 });
  return key;
}

/** Where the program is being served, when it is. */
let running: { port: number; key: string } | null = null;

/** The address to put in OBS's Browser Source, key and all, or null when the program is not being served. */
export function programLink(): { url: string; port: number } | null {
  return running ? { url: `http://127.0.0.1:${running.port}/?key=${encodeURIComponent(running.key)}`, port: running.port } : null;
}

/**
 * The program's port beside an engine on `enginePort`: YAPPED_PROGRAM_PORT, else the engine's plus one;
 * null with YAPPED_PROGRAM_PORT=off. The OBS scene collection is made with the same answer.
 */
export function programPortFor(enginePort: number): number | null {
  const setting = env('YAPPED_PROGRAM_PORT');
  if (setting === 'off') return null;
  return setting && /^\d{1,5}$/.test(setting) ? Number(setting) : enginePort ? enginePort + 1 : 0;
}

/**
 * Serve the program beside an engine on `enginePort` (on the next port up, YAPPED_PROGRAM_PORT, or none
 * with YAPPED_PROGRAM_PORT=off). The engine does not depend on it: if the port is taken, that is
 * written down and the studio works as it always has. Once it is serving, the pair's line is kept on it
 * (pair-screen.ts; YAPPED_PAIR_ON_SCREEN=off leaves it off). Under the test runner the record is not
 * read: a test that serves the program is not a show.
 */
export function listenForProgram(enginePort: number): { close(): Promise<void> } {
  const port = programPortFor(enginePort);
  if (port === null) return { close: async () => undefined };
  let server: ProgramServer | null = null;
  let pair: PairScreen | null = null;
  let closed = false;
  const started = (async () => {
    try {
      const key = programKey();
      const serving = await startProgramServer({ port, key });
      if (closed) return void (await serving.close());
      server = serving;
      running = { port: serving.port, key };
      if (!process.env.NODE_TEST_CONTEXT) pair = showPairOnScreen();
      console.log(`[engine] the program for OBS is at http://127.0.0.1:${serving.port}/ (its address with the key is given by /api/show/program)`);
    } catch (err) {
      console.error(`[engine] the program for OBS could not start on port ${port} (the studio works without it):`, err instanceof Error ? err.message : err);
    }
  })();
  return {
    close: async () => {
      closed = true;
      await started;
      pair?.stop();
      running = null;
      await server?.close();
    },
  };
}
