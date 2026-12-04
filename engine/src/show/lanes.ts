import fs from 'node:fs';
import path from 'node:path';
import { compose } from '../live/compose.js';
import type { SavedRecording } from '../live/recording.js';
import { SHOW_ID } from './shows.js';

/**
 * A show's part of the recording: one capture, many live connections.
 *
 * A show changes connection at every segment (and when one drops) while the camera keeps recording. Each
 * connection writes a lane of its own under `lanes/<connection>/`, timed on the same session clock and
 * tagged with its segment (live/lane.ts), without waiting for the camera's timeline. When the capture has
 * finished, the lanes are put together into the project's one `tracks/cohost-voice.wav` and one sorted
 * `events/session.jsonl` and added to the timeline (live/compose.ts). Putting them together again gives
 * the same files.
 */

const SEGMENT_ID = /^[a-z0-9-]{1,64}$/;

/** Whether a live session is one of a show's connections (opened with a show and a segment). */
export const showConnection = (params: URLSearchParams) => SHOW_ID.test(params.get('show') ?? '') && SEGMENT_ID.test(params.get('segment') ?? '');

/** The lanes in a project. */
export function lanesOf(projectDir: string): string[] {
  try {
    return fs
      .readdirSync(path.join(projectDir, 'lanes'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** Put a project's lanes together and onto its timeline, waiting up to `waitMs` for the camera's timeline. */
export async function composeLanes(projectDir: string, options: { waitMs?: number } = {}): Promise<SavedRecording | null> {
  if (!lanesOf(projectDir).length) return null;
  const { cohostVoiceSec, eventCount, onTimeline, preview } = await compose(projectDir, { waitForTimelineMs: options.waitMs ?? 45_000 });
  return { projectDir, cohostVoiceSec, eventCount, onTimeline, preview };
}
