import fs from 'node:fs';
import path from 'node:path';
import { LONG_DIR, queueOf, type QueueEntry } from '../editing/long.js';
import { currentOf, readClip } from './clips.js';

/**
 * The long-form segment videos a recording offers for publishing: each proposed segment of its review
 * queue, with the file of its current revision (Joel's trim when he made one and it is rendered, else the
 * producer's). Only reads.
 */

export interface SegmentVideo {
  sessionId: string;
  /** The review clip, `segment-<id>`. */
  clipId: string;
  segmentId: string;
  title: string;
  /** The revision that is the clip now. */
  n: number;
  /** The file, absolute, and inside the project with forward slashes. */
  file: string;
  rel: string;
  entry: QueueEntry;
}

/** The current revision's video, or null when it has none rendered (a trim still building has no file yet). */
async function videoOf(projectDir: string, entry: QueueEntry): Promise<{ rel: string; n: number } | null> {
  const record = await readClip(projectDir, entry.id).catch(() => null);
  const now = record ? currentOf(record) : null;
  if (now && now.n !== 1) return now.state === 'ready' && now.video ? { rel: now.video, n: now.n } : null;
  const rel = `${LONG_DIR.split(path.sep).join('/')}/segments/${entry.source.segmentId}/segment.mp4`;
  return fs.existsSync(path.join(projectDir, ...rel.split('/'))) ? { rel, n: 1 } : null;
}

export async function segmentVideos(projectDir: string): Promise<SegmentVideo[]> {
  const queue = await queueOf(projectDir);
  if (!queue) return [];
  const out: SegmentVideo[] = [];
  for (const entry of queue.entries) {
    if (entry.kind !== 'segment' || entry.status !== 'proposed') continue;
    const video = await videoOf(projectDir, entry);
    if (!video) continue;
    const record = await readClip(projectDir, entry.id).catch(() => null);
    const title = (record ? currentOf(record).title : undefined) ?? entry.title;
    out.push({ sessionId: path.basename(projectDir), clipId: entry.id, segmentId: entry.source.segmentId, title, n: video.n, file: path.join(projectDir, ...video.rel.split('/')), rel: video.rel, entry });
  }
  return out;
}

/** One segment's current video, for approving it. */
export async function segmentVideo(projectDir: string, clipId: string): Promise<SegmentVideo | null> {
  return (await segmentVideos(projectDir)).find((v) => v.clipId === clipId) ?? null;
}
