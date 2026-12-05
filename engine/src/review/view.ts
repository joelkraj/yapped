import { createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Timeline } from '@yapped/shared';
import { LONG_DIR, queueOf, type QueueEntry, type ReviewQueue } from '../editing/long.js';
import type { LongIndex } from '../editing/long-index.js';
import { mediaLink, renderOf, SESSION } from '../shorts.js';
import { readClips, type ClipEvent, type ClipRecord, type RevisionState } from './clips.js';
import { producerRevision, reviewDeps, workState } from './work.js';

/**
 * What the Review tab shows: the long recordings that have a review queue, and for one of them its
 * segments, chapters and every queued clip with its revisions, the videos to play and the source footage
 * around it. Everything here only reads.
 *
 * Videos are played through signed links, as the Shorts list does (a <video> cannot send the token): a
 * Short's file through the engine's own `/media/` links, and the files `/media/` does not reach (segment
 * videos sit deeper in the project) through `/review-media/`, signed the same way under a name of its own.
 */

const r2 = (sec: number) => Math.round(sec * 100) / 100;
const LINK_HOURS = 6;
/**
 * Links are signed as of the start of the hour, not the second, so the same file gets the same link on
 * every read within the hour. The tab reads the show again every few seconds while a revision renders; a
 * link that changed each time would reload both players and throw away where Joel was in the recording.
 * (Each link still lasts at least LINK_HOURS - 1 hours from when it is handed out.)
 */
const SIGN_STEP_MS = 3600_000;
export const signedAt = (now: number) => Math.floor(now / SIGN_STEP_MS) * SIGN_STEP_MS;
const sign = (key: string, file: string, expires: number) => createHmac('sha256', key).update(`review|${file}|${expires}`).digest('base64url');

/** The only files `/review-media/` serves: a segment video, the producer's or a reviewed revision's. */
const SERVABLE = /^(production\/long\/segments\/[a-zA-Z0-9_.-]{1,120}|production\/review\/segments\/[a-z0-9-]{1,120})\/segment\.mp4$/;

export function reviewMediaLink(key: string, sessionId: string, rel: string, now = Date.now()): string {
  const file = `${sessionId}/${rel}`;
  const expires = Math.floor(now / 1000) + LINK_HOURS * 3600;
  return `/review-media/${file}?${new URLSearchParams({ e: String(expires), s: sign(key, file, expires) })}`;
}

/** The file a `/review-media/` link points to, or null when the link is bad, forged, out of date or names anything else. */
export function checkReviewMediaLink(key: string, url: URL, projectsDir: string, now = Date.now()): string | null {
  const file = decodeURIComponent(url.pathname.replace(/^\/review-media\//, ''));
  const at = file.indexOf('/');
  if (at < 1) return null;
  const sessionId = file.slice(0, at);
  const rel = file.slice(at + 1);
  if (!SESSION.test(sessionId) || sessionId.startsWith('_') || !SERVABLE.test(rel) || rel.split('/').some((p) => p === '..' || p === '.')) return null;
  const expires = Number(url.searchParams.get('e'));
  if (!Number.isFinite(expires) || expires * 1000 < now) return null;
  const given = Buffer.from(url.searchParams.get('s') ?? '');
  const wanted = Buffer.from(sign(key, file, expires));
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
  const full = path.resolve(projectsDir, sessionId, ...rel.split('/'));
  return full.startsWith(path.resolve(projectsDir) + path.sep) ? full : null;
}

/** A link to a video inside a project, whichever route reaches it. */
function linkTo(key: string, sessionId: string, rel: string, at: number): string | null {
  const parts = rel.split('/');
  if (rel.endsWith('.mp4') && parts.length <= 3) return mediaLink(key, sessionId, rel, at);
  if (SERVABLE.test(rel)) return reviewMediaLink(key, sessionId, rel, at);
  return null;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export interface ShowSummary {
  sessionId: string;
  title: string;
  showId: string | null;
  durationSec: number;
  counts: ReviewQueue['counts'];
  nothing?: string;
  /** Where the producer's cut of it stands. */
  producing: { status: string; step: string } | null;
  /** Clips Joel has changed. */
  revised: number;
}

/** Every recording with a review queue, newest first. */
export async function listShows(): Promise<ShowSummary[]> {
  const root = reviewDeps().projectsDir();
  const sessions = (await fsp.readdir(root).catch(() => [] as string[])).filter((name) => SESSION.test(name) && !name.startsWith('_'));
  const out: ShowSummary[] = [];
  for (const sessionId of sessions) {
    const dir = path.join(root, sessionId);
    const queue = await queueOf(dir);
    if (!queue) continue;
    const index = await readJson<LongIndex>(path.join(dir, LONG_DIR, 'index.json'));
    const made = await readJson<{ status: string; step: string }>(path.join(dir, 'produce.json'));
    const { clips } = await readClips(dir);
    out.push({
      sessionId,
      title: index?.title ?? sessionId,
      showId: queue.showId,
      durationSec: index?.durationSec ?? 0,
      counts: queue.counts,
      ...(queue.nothing ? { nothing: queue.nothing } : {}),
      producing: made ? { status: made.status, step: made.step } : null,
      revised: [...clips.values()].filter((c) => c.revisions.length > 1).length,
    });
  }
  return out.sort((a, b) => b.sessionId.localeCompare(a.sessionId));
}

export interface RevisionView {
  n: number;
  editId: string;
  by: 'producer' | 'creator';
  at: string;
  parent?: number;
  note?: string;
  startSec: number;
  endSec: number;
  /** The stretches it is made of, on the session clock. */
  spans: { startSec: number; endSec: number }[];
  durationSec: number;
  state: RevisionState;
  error?: string;
  title?: string;
  titleWas?: string;
  kept?: { startSec: number; endSec: number }[];
  url: string | null;
  current: boolean;
}

export interface ClipView {
  entry: QueueEntry;
  current: number;
  revisions: RevisionView[];
  history: ClipEvent[];
  /**
   * What approving sends: `<session>/<edit id>` of the current revision when it is a Short that is
   * rendered, or `<session>/<clip>` for a segment video whose current revision is rendered (a segment is one
   * video whatever its revision, so an account that has one revision is not sent another).
   */
  approveKey: string | null;
  /** Why it cannot be approved from here, in plain words. */
  notApprovable?: string;
  /** The source footage around it: the window to look at, on the session clock and on the source file's own clock. */
  source: { fromSec: number; toSec: number; fileOffsetSec: number } | null;
}

export interface ShowView {
  sessionId: string;
  title: string;
  showId: string | null;
  durationSec: number;
  segments: { id: string; title: string; kind: string; startSec: number; endSec: number; status?: string; windows: number; video: string | null; offered: boolean }[];
  chapters: { atSec: number; title: string; clock: string }[];
  youtubeChapters: boolean;
  counts: ReviewQueue['counts'];
  nothing?: string;
  /** The footage to look around a clip in: the session preview (with sound), else the camera. Times on the session clock minus `offsetSec` are the file's. */
  source: { url: string; kind: 'preview' | 'camera'; offsetSec: number } | null;
  clips: ClipView[];
  producing: { status: string; step: string } | null;
  work: ReturnType<typeof workState>;
  unreadable: string[];
}

/** How much of the recording either side of a clip the source player opens with. */
export const CONTEXT_SEC = 15;

export async function showView(sessionId: string, key: string, now = Date.now()): Promise<ShowView | null> {
  const at = signedAt(now);
  if (!SESSION.test(sessionId) || sessionId.startsWith('_')) return null;
  const dir = path.join(reviewDeps().projectsDir(), sessionId);
  const queue = await queueOf(dir);
  if (!queue) return null;
  const index = await readJson<LongIndex>(path.join(dir, LONG_DIR, 'index.json'));
  const timeline = await readJson<Timeline>(path.join(dir, 'timeline.json'));
  const chapters = await readJson<{ youtube: boolean; chapters: { atSec: number; title: string; clock: string }[] }>(path.join(dir, LONG_DIR, 'chapters.json'));
  const made = await readJson<{ status: string; step: string }>(path.join(dir, 'produce.json'));
  const durationSec = timeline?.durationSec ?? index?.durationSec ?? 0;
  const { clips, unreadable } = await readClips(dir);

  let source: ShowView['source'] = null;
  if (fs.existsSync(path.join(dir, 'preview.mp4'))) source = { url: mediaLink(key, sessionId, 'preview.mp4', at), kind: 'preview', offsetSec: 0 };
  else {
    const cam = timeline?.tracks.find((t) => t.id === 'creator-cam');
    const rel = cam?.file.split(path.sep).join('/');
    if (cam && rel && rel.endsWith('.mp4') && rel.split('/').length <= 3 && fs.existsSync(path.join(dir, rel))) source = { url: mediaLink(key, sessionId, rel, at), kind: 'camera', offsetSec: cam.offsetSec };
  }

  const views: ClipView[] = [];
  for (const entry of queue.entries) {
    const record: ClipRecord | undefined = clips.get(entry.id);
    // The producer's revision is read from disk now, so a Short rendered since the record was made is playable.
    const producer = await producerRevision(dir, entry);
    // (Revision 1 is always the producer's latest: a cut made again since keeps its place in the list.)
    const revisions = record ? record.revisions.map((r) => (r.n === 1 ? { ...r, editId: producer.editId, state: producer.state, video: producer.video } : r)) : [producer];
    const current = record?.current ?? 1;
    const revisionViews: RevisionView[] = [];
    for (const r of revisions) {
      let video = r.video;
      if (entry.kind === 'moment' && r.state === 'ready') {
        // The newest render of the edit, whatever its layout.
        const render = await renderOf(dir, r.editId);
        video = render ? path.relative(dir, render.file).split(path.sep).join('/') : undefined;
      }
      revisionViews.push({
        n: r.n,
        editId: r.editId,
        by: r.by,
        at: r.at,
        ...(r.parent ? { parent: r.parent } : {}),
        ...(r.note ? { note: r.note } : {}),
        startSec: r.startSec,
        endSec: r.endSec,
        spans: r.spans,
        durationSec: r2(r.spans.reduce((sum, s) => sum + s.endSec - s.startSec, 0)),
        state: r.state === 'ready' && !video ? 'unrendered' : r.state,
        ...(r.error ? { error: r.error } : {}),
        ...(r.title ? { title: r.title } : {}),
        ...(r.titleWas ? { titleWas: r.titleWas } : {}),
        ...(r.kept ? { kept: r.kept } : {}),
        url: video && (r.state === 'ready' || r.n === 1) ? linkTo(key, sessionId, video, at) : null,
        current: r.n === current,
      });
    }
    const now = revisionViews.find((r) => r.current) ?? revisionViews[0]!;
    let notApprovable: string | undefined;
    if (entry.kind === 'segment' && entry.status !== 'proposed') notApprovable = 'This segment does not stand on its own, so it is not offered as a video of its own. It can be watched and trimmed here.';
    else if (now.state !== 'ready') notApprovable = now.state === 'failed' ? `Revision ${now.n} could not be made. Go back to an earlier one, or try it again.` : now.state === 'unrendered' ? 'It has not been rendered yet.' : `Revision ${now.n} is ${now.state === 'queued' ? 'waiting its turn (it renders only while the studio is free)' : now.state}.`;
    views.push({
      entry,
      current,
      revisions: revisionViews,
      history: record?.history ?? [],
      approveKey: notApprovable ? null : entry.kind === 'segment' ? `${sessionId}/${entry.id}` : `${sessionId}/${now.editId}`,
      ...(notApprovable ? { notApprovable } : {}),
      source: source ? { fromSec: r2(Math.max(0, now.startSec - CONTEXT_SEC)), toSec: r2(Math.min(durationSec || now.endSec + CONTEXT_SEC, now.endSec + CONTEXT_SEC)), fileOffsetSec: source.offsetSec } : null,
    });
  }

  const segmentVideos = new Map(queue.entries.filter((e) => e.kind === 'segment').map((e) => [e.source.segmentId, e]));
  return {
    sessionId,
    title: index?.title ?? sessionId,
    showId: queue.showId,
    durationSec,
    segments: (index?.segments ?? []).map((s) => {
      const entry = segmentVideos.get(s.id);
      return { id: s.id, title: s.title, kind: s.kind, startSec: s.startSec, endSec: s.endSec, ...(s.status ? { status: s.status } : {}), windows: s.windows.length, video: entry?.video && SERVABLE.test(`${entry.video}`) ? reviewMediaLink(key, sessionId, entry.video, at) : null, offered: entry?.status === 'proposed' };
    }),
    chapters: chapters?.chapters.map((c) => ({ atSec: c.atSec, title: c.title, clock: c.clock })) ?? [],
    youtubeChapters: chapters?.youtube ?? false,
    counts: queue.counts,
    ...(queue.nothing ? { nothing: queue.nothing } : {}),
    source,
    clips: views,
    producing: made ? { status: made.status, step: made.step } : null,
    work: workState(),
    unreadable,
  };
}
