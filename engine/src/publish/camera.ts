import path from 'node:path';
import { readJsonCached } from '../json-cache.js';

/**
 * Whether a cut shows the "camera off" picture for most of it, read from what the edit already wrote down.
 *
 * Making the full episode looks at the camera (episode.ts cameraWasOff) and, when it saw nothing but the
 * still card for the whole session, writes a warning into episode/episode.json and into produce.json's
 * episode. That is a fact about the whole recording, so it holds for every Short cut from it too.
 *
 * Such a cut is never approved or sent by a rule (autopilot), and the review says why. A person can still
 * look at it and decide. A session whose episode was never made has no such record, and is not guessed at.
 */

const OFF = /camera was off/i;

const warningsOf = (value: unknown): string[] => {
  const w = (value as { warnings?: unknown } | null)?.warnings;
  return Array.isArray(w) ? w.filter((x): x is string => typeof x === 'string') : [];
};

/** The reason a session's camera counts as off, or undefined when nothing says so. */
export async function cameraOffReason(projectDir: string): Promise<string | undefined> {
  const episode = await readJsonCached(path.join(projectDir, 'episode', 'episode.json'), 'episode-warnings', warningsOf);
  const fromEpisode = episode.state === 'ok' ? episode.value.find((w) => OFF.test(w)) : undefined;
  if (fromEpisode) return fromEpisode;
  const made = await readJsonCached(path.join(projectDir, 'produce.json'), 'produce-episode-warnings', (v) => warningsOf((v as { episode?: unknown } | null)?.episode));
  return made.state === 'ok' ? made.value.find((w) => OFF.test(w)) : undefined;
}

/** The plain words a card and a hold show for it. */
export function cameraOffNote(reason: string): string {
  return `Camera off: ${reason.trim().replace(/\.?$/, '.')} A rule never approves or sends it; watch it before deciding.`;
}
