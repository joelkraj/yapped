import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { emptyStory, sanitiseStory, type ShowStory } from '../cohost/story.js';
import { projectsDir } from '../config.js';

/**
 * Where a show's story so far is kept between its live connections: projects/_shows/<showId>/story.json,
 * beside the show's own record. Written whole, through a temporary file, so a crash mid-write leaves the
 * last good story rather than half of one.
 */

const SHOW_ID = /^[a-z0-9][a-z0-9-]{0,80}$/i;

/** Whether this is a show id a file may be named by. */
export const validShowId = (showId: string) => SHOW_ID.test(showId);

export const storyFile = (showId: string, root = projectsDir) => path.join(root, '_shows', showId, 'story.json');

/** The show's story, or an empty one for a show that has none yet. Null for an id no file may have. */
export async function loadShowStory(showId: string, root = projectsDir): Promise<ShowStory | null> {
  if (!validShowId(showId)) return null;
  const raw = await fsp.readFile(storyFile(showId, root), 'utf8').catch(() => null);
  if (raw === null) return emptyStory(showId);
  try {
    return sanitiseStory(JSON.parse(raw), showId);
  } catch {
    return emptyStory(showId);
  }
}

export async function saveShowStory(story: ShowStory, root = projectsDir): Promise<void> {
  if (!validShowId(story.showId)) return;
  const file = storyFile(story.showId, root);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const part = `${file}.${randomBytes(3).toString('hex')}.part`;
  await fsp.writeFile(part, JSON.stringify(story, null, 2));
  await fsp.rename(part, file);
}
