import { createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import { projectsDir } from './config.js';

/**
 * The finished videos, for watching on the phone.
 *
 * A <video> element cannot send the engine's token or a phone's device secret, so the list (which does need
 * them) hands out links signed with the engine's token instead. A link names one file, stops working after
 * a few hours, and stops working when the engine restarts, since the token changes then.
 */

export interface ShortVideo {
  sessionId: string;
  /** The edit's id, 'episode' for the session's full-length video, or 'preview' for its raw preview. */
  id: string;
  title: string;
  kind: 'short' | 'episode' | 'preview';
  layout: string;
  bytes: number;
  /** When the file was rendered, ISO. */
  madeAt: string;
  url: string;
  /** The channel its session was recorded for. */
  channel: string;
  /** Where the picker put it among its session's Shorts (1 is best), and the score behind that. */
  rank?: number;
  score?: number;
  /** Another Short of the same session that covers mostly the same moments and is the one to look at instead. */
  copyOf?: string;
  /** The reviewer did not think it was good enough to post, and why. */
  belowBar?: boolean;
  why?: string;
  /** The whole game cut down to one Short, not a moment out of it. */
  whole?: boolean;
}

const LINK_HOURS = 6;
export const SESSION = /^[a-zA-Z0-9_-]{1,80}$/;
export const PART = /^[a-zA-Z0-9_.-]{1,120}$/;

const sign = (key: string, file: string, expires: number) => createHmac('sha256', key).update(`${file}|${expires}`).digest('base64url');

/** A link to one file inside a session's folder, good for a few hours. */
export function mediaLink(key: string, sessionId: string, rel: string, now = Date.now()): string {
  const file = `${sessionId}/${rel}`;
  const expires = Math.floor(now / 1000) + LINK_HOURS * 3600;
  return `/media/${file}?${new URLSearchParams({ e: String(expires), s: sign(key, file, expires) })}`;
}

/** The file a signed media link points to, or null if the link is bad, forged or out of date. */
export function checkMediaLink(key: string, url: URL, now = Date.now()): string | null {
  const file = decodeURIComponent(url.pathname.replace(/^\/media\//, ''));
  const parts = file.split('/');
  if (parts.length < 2 || parts.length > 4 || !SESSION.test(parts[0]!) || !parts.slice(1).every((p) => PART.test(p) && p !== '..' && p !== '.')) return null;
  if (!file.endsWith('.mp4')) return null;
  const expires = Number(url.searchParams.get('e'));
  if (!Number.isFinite(expires) || expires * 1000 < now) return null;
  const given = Buffer.from(url.searchParams.get('s') ?? '');
  const wanted = Buffer.from(sign(key, file, expires));
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
  const full = path.resolve(projectsDir, ...parts);
  return full.startsWith(path.resolve(projectsDir) + path.sep) ? full : null;
}

async function stat(file: string) {
  try {
    const s = await fsp.stat(file);
    return s.isFile() && s.size > 0 ? s : null;
  } catch {
    return null;
  }
}

interface Span {
  startSec: number;
  endSec: number;
}

const lengthOf = (cuts: Span[]) => cuts.reduce((sum, cut) => sum + Math.max(0, cut.endSec - cut.startSec), 0);
const shared = (a: Span[], b: Span[]) => a.reduce((sum, x) => sum + b.reduce((inner, y) => inner + Math.max(0, Math.min(x.endSec, y.endSec) - Math.max(x.startSec, y.startSec)), 0), 0);

/**
 * Which Shorts of one session are near-copies of a better one: most of what they show is in it too.
 * Cutting a session again makes new Shorts of the same moments, and nobody wants to judge each twice.
 * The one kept is the one the picker ranked in its latest run, best rank first, else the newest.
 */
export function copiesAmong(shorts: { id: string; cuts: Span[]; rank?: number; madeAt: string }[], share = 0.6): Map<string, string> {
  const best = [...shorts].sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999) || b.madeAt.localeCompare(a.madeAt));
  const kept: typeof best = [];
  const copies = new Map<string, string>();
  for (const short of best) {
    const length = lengthOf(short.cuts);
    const original = length > 0 ? kept.find((other) => shared(short.cuts, other.cuts) / length >= share) : undefined;
    if (original) copies.set(short.id, original.id);
    else kept.push(short);
  }
  return copies;
}

/** An edit's finished video. It is named after the layout; the newest wins if the edit was rendered in more than one. */
export async function renderOf(sessionDir: string, editId: string) {
  const renders = (
    await Promise.all(
      ['studio', 'speaker', 'vertical'].map(async (layout) => {
        const file = path.join(sessionDir, 'edits', editId, `${layout}.mp4`);
        const s = await stat(file);
        return s ? { layout, file, s } : null;
      }),
    )
  ).filter((r) => r !== null);
  return renders.sort((a, b) => b.s.mtimeMs - a.s.mtimeMs)[0] ?? null;
}

/** Every rendered Short and session preview, newest first, each with a signed link. */
export async function listShorts(key: string): Promise<ShortVideo[]> {
  const out: ShortVideo[] = [];
  let sessions: string[] = [];
  try {
    sessions = (await fsp.readdir(projectsDir)).filter((name) => SESSION.test(name) && !name.startsWith('_'));
  } catch {
    return out;
  }
  for (const sessionId of sessions) {
    const dir = path.join(projectsDir, sessionId);
    const editsDir = path.join(dir, 'edits');
    let edits: string[] = [];
    try {
      edits = (await fsp.readdir(editsDir)).filter((name) => name.endsWith('.json'));
    } catch {
      // A session with no edits yet.
    }
    let channel = 'main';
    try {
      const info = JSON.parse(await fsp.readFile(path.join(dir, 'session.json'), 'utf8')) as { channel?: string; test?: boolean };
      // What an automated test recorded is not a show: it is never offered for review.
      if (info.test) continue;
      channel = info.channel ?? 'main';
    } catch {
      // Recorded before channels existed.
    }
    // How the picker ranked this session's Shorts, if it was cut automatically.
    const ranks = new Map<string, { rank: number; score: number; belowBar?: boolean; why?: string; whole?: boolean }>();
    try {
      const made = JSON.parse(await fsp.readFile(path.join(dir, 'produce.json'), 'utf8')) as { shorts?: { id: string; rank: number; score: number; belowBar?: boolean; why?: string; whole?: boolean }[] };
      for (const short of made.shorts ?? []) ranks.set(short.id, { rank: short.rank, score: short.score, ...(short.belowBar ? { belowBar: true, why: short.why } : {}), ...(short.whole ? { whole: true } : {}) });
    } catch {
      // Cut by hand, or not cut yet.
    }
    const mine: { id: string; cuts: Span[]; rank?: number; madeAt: string }[] = [];
    for (const name of edits) {
      const id = name.slice(0, -5);
      if (!PART.test(id)) continue;
      let edit: { title?: string; layout?: string; cuts?: Span[] } = {};
      try {
        edit = JSON.parse(await fsp.readFile(path.join(editsDir, name), 'utf8')) as typeof edit;
      } catch {
        continue;
      }
      const render = await renderOf(dir, id);
      if (!render) continue;
      // The whole game shows a little of every moment and is no copy of any of them.
      if (!ranks.get(id)?.whole) mine.push({ id, cuts: Array.isArray(edit.cuts) ? edit.cuts : [], rank: ranks.get(id)?.rank, madeAt: render.s.mtime.toISOString() });
      out.push({
        sessionId,
        id,
        channel,
        title: edit.title?.trim() || id.replace(/-/g, ' '),
        kind: 'short',
        layout: render.layout,
        bytes: render.s.size,
        madeAt: render.s.mtime.toISOString(),
        url: mediaLink(key, sessionId, `edits/${id}/${render.layout}.mp4`),
        ...ranks.get(id),
      });
    }
    for (const [id, original] of copiesAmong(mine)) {
      const short = out.find((v) => v.sessionId === sessionId && v.id === id);
      if (short) short.copyOf = original;
    }
    const episode = await stat(path.join(dir, 'episode', 'episode.mp4'));
    if (episode) {
      let title = 'Full episode';
      try {
        title = (JSON.parse(await fsp.readFile(path.join(dir, 'episode', 'episode.json'), 'utf8')) as { title?: string }).title || title;
      } catch {
        // Rendered but not described: it still plays.
      }
      out.push({ sessionId, id: 'episode', channel, title, kind: 'episode', layout: 'wide', bytes: episode.size, madeAt: episode.mtime.toISOString(), url: mediaLink(key, sessionId, 'episode/episode.mp4') });
    }
    const preview = await stat(path.join(dir, 'preview.mp4'));
    if (preview) {
      out.push({
        sessionId,
        id: 'preview',
        channel,
        title: `Full session, ${sessionId.slice(0, 10)} ${sessionId.slice(11, 16).replace('-', ':')}`,
        kind: 'preview',
        layout: 'preview',
        bytes: preview.size,
        madeAt: preview.mtime.toISOString(),
        url: mediaLink(key, sessionId, 'preview.mp4'),
      });
    }
  }
  return out.sort((a, b) => b.madeAt.localeCompare(a.madeAt));
}

/** Send a video file, honouring Range requests: Safari will not play a video without them. */
export async function sendMedia(req: http.IncomingMessage, res: http.ServerResponse, file: string) {
  const s = await stat(file);
  if (!s) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    return;
  }
  const headers: http.OutgoingHttpHeaders = {
    'content-type': 'video/mp4',
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=3600',
    'x-content-type-options': 'nosniff',
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  if (range && (range[1] || range[2])) {
    let start: number;
    let end: number;
    if (range[1]) {
      start = Number(range[1]);
      end = range[2] ? Math.min(Number(range[2]), s.size - 1) : s.size - 1;
    } else {
      // "bytes=-500" is the last 500 bytes.
      start = Math.max(0, s.size - Number(range[2]));
      end = s.size - 1;
    }
    if (start > end || start >= s.size) {
      res.writeHead(416, { 'content-range': `bytes */${s.size}` }).end();
      return;
    }
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${s.size}`, 'content-length': end - start + 1 });
    if (req.method === 'HEAD') return void res.end();
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, 'content-length': s.size });
  if (req.method === 'HEAD') return void res.end();
  fs.createReadStream(file).pipe(res);
}
