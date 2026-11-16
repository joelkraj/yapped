/**
 * Make a session's full-length episode: the whole game as one wide video, with a title, chapters and a thumbnail.
 *
 *   pnpm make-episode <session id>
 */
import '../src/env.js';
import { episodeDir, makeEpisode, withChapters } from '../src/episode.js';

const sessionId = process.argv[2];
if (!sessionId) {
  console.error('usage: make-episode <session id>');
  process.exit(1);
}
const began = Date.now();
const episode = await makeEpisode(sessionId, (line) => console.log(line));
console.log(`\n${episode.title}\n${withChapters(episode.description, episode.chapters)}\n\nThumbnail words: ${episode.thumbnailText}`);
console.log(`${episodeDir(sessionId)} in ${Math.round((Date.now() - began) / 1000)} s`);
