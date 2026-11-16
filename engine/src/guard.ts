import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { projectsDir } from './config.js';
import { env } from './env.js';

/** The studio's dev server port. The built studio is served by the engine itself, on the engine's own port. */
const STUDIO_DEV_PORT = 5173;

/**
 * Who may talk to the engine.
 *
 * Listening on 127.0.0.1 keeps other machines out, but not other web pages:
 * any site open in the creator's browser can try to reach localhost, and a
 * WebSocket is not stopped by the browser's usual cross-site rules. Since the
 * engine holds API keys and starts paid sessions, every request has to show
 * it comes from the studio:
 *
 * 1. Host must be a localhost name (stops a hostile domain that resolves to 127.0.0.1).
 * 2. A browser request must come from the studio's own page (Origin / Sec-Fetch-Site).
 * 3. Everything that does anything needs the engine's token, a random value made
 *    fresh each time the engine starts. Only the studio's own page can read it.
 *
 * One exception is made on purpose: a phone. With YAPPED_PHONE_HOST set to this machine's Tailscale
 * name, the studio can also be opened at https://<that name>, which Tailscale Serve forwards to the
 * engine from the creator's own devices only. A request that arrives that way is told apart from a
 * local one by the headers Tailscale adds (and strips if a client tries to send them), and has to
 * come from a paired device as well: the phone is paired once, with a code the engine prints when
 * it starts, and after that carries a secret of its own.
 */
const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
const PROXY_HEADERS = ['tailscale-user-login', 'tailscale-user-name', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded'];
const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');
export function createGuard(enginePort: number) {
  const token = randomBytes(24).toString('base64url');
  const origins = new Set<string>();
  for (const port of [enginePort, STUDIO_DEV_PORT]) {
    for (const host of ['localhost', '127.0.0.1']) origins.add(`http://${host}:${port}`);
  }
  const phoneHost = (env('YAPPED_PHONE_HOST') ?? '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (phoneHost) origins.add(`https://${phoneHost}`);
  // Paired phones are remembered across restarts, as hashes: the file is no use to anyone who reads it.
  const devicesFile = path.join(projectsDir, '_devices.json');
  let devices: string[] = [];
  try {
    devices = JSON.parse(fs.readFileSync(devicesFile, 'utf8')) as string[];
  } catch {
    // No phone has been paired yet.
  }
  const newCode = () => randomBytes(5).toString('hex').toUpperCase().replace(/^(.{5})/, '$1-');
  let pairingCode = newCode();
  const remote = (req: http.IncomingMessage) => PROXY_HEADERS.some((name) => req.headers[name] !== undefined) || !LOCAL_HOST.test(req.headers.host ?? '');
  for (const extra of (env('YAPPED_ALLOWED_ORIGINS') ?? '').split(',')) {
    if (extra.trim()) origins.add(extra.trim().replace(/\/$/, ''));
  }

  const recent = new Map<string, number[]>();

  return {
    token,
    /** The address a phone opens, if one is allowed. */
    phoneHost,
    /** What to type on the phone to pair it. Used once, then replaced. */
    pairingCode: () => pairingCode,
    /** Whether this request came in through Tailscale rather than from this machine. */
    remote,
    /** Whether this secret belongs to a phone that has been paired. */
    paired(secret: string | null | undefined): boolean {
      return !!secret && secret.length >= 32 && devices.includes(hash(secret));
    },
    /** Pair a phone: the right code buys a secret for that phone to keep. */
    pair(code: string): string | null {
      const clean = (value: string) => value.toUpperCase().replace(/[^0-9A-F]/g, '');
      const given = Buffer.from(clean(code));
      const wanted = Buffer.from(clean(pairingCode));
      if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
      const secret = randomBytes(32).toString('base64url');
      devices = [...devices, hash(secret)].slice(-10);
      fs.mkdirSync(path.dirname(devicesFile), { recursive: true });
      fs.writeFileSync(devicesFile, JSON.stringify(devices));
      pairingCode = newCode();
      console.log(`[engine] a phone was paired. The next pairing code is ${pairingCode}`);
      return secret;
    },

    /** Why this request is refused, or null if it may go ahead. `presented` is the token it came with, if it needs one. */
    refuse(req: http.IncomingMessage, presented?: { token: string | null | undefined }): string | null {
      if (remote(req)) {
        // Through Tailscale: only if a phone is allowed at all, and only at the name it was given.
        const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
        if (!phoneHost || (!LOCAL_HOST.test(host) && host !== phoneHost)) return 'The engine only answers to localhost.';
      }

      const origin = req.headers.origin;
      const site = req.headers['sec-fetch-site'];
      if (origin !== undefined) {
        if (!origins.has(origin)) return 'This page is not the Yapped studio.';
      } else if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') {
        // A browser request from another site that did not say where it came from.
        return 'This page is not the Yapped studio.';
      }

      if (presented) {
        const given = Buffer.from(presented.token ?? '');
        const wanted = Buffer.from(token);
        if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return 'Missing or wrong engine token. Reload the studio.';
      }
      return null;
    },

    /** True when `key` has already been used `perMinute` times in the last minute. Counts this use otherwise. */
    tooMany(key: string, perMinute: number): boolean {
      const now = Date.now();
      const times = (recent.get(key) ?? []).filter((t) => now - t < 60_000);
      if (times.length >= perMinute) {
        recent.set(key, times);
        return true;
      }
      times.push(now);
      recent.set(key, times);
      return false;
    },
  };
}

export type Guard = ReturnType<typeof createGuard>;
