import { randomBytes, timingSafeEqual } from 'node:crypto';
import type http from 'node:http';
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
 */
export function createGuard(enginePort: number) {
  const token = randomBytes(24).toString('base64url');
  const origins = new Set<string>();
  for (const port of [enginePort, STUDIO_DEV_PORT]) {
    for (const host of ['localhost', '127.0.0.1']) origins.add(`http://${host}:${port}`);
  }
  for (const extra of (env('YAPPED_ALLOWED_ORIGINS') ?? '').split(',')) {
    if (extra.trim()) origins.add(extra.trim().replace(/\/$/, ''));
  }

  const recent = new Map<string, number[]>();

  return {
    token,

    /** Why this request is refused, or null if it may go ahead. `presented` is the token it came with, if it needs one. */
    refuse(req: http.IncomingMessage, presented?: { token: string | null | undefined }): string | null {
      if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? '')) return 'The engine only answers to localhost.';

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
