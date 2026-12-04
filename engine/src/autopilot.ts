import path from 'node:path';
import { findChannel, sessionInfo } from './channels.js';
import { projectsDir } from './config.js';
import { approve, draftCaptions, listPosts, type Post } from './posting.js';
import type { ProducedShort, Production } from './produce.js';

/**
 * Autopilot: a channel that posts its own best Shorts.
 *
 * It is off unless the creator switches it on for a channel. When it is on, each session's Shorts that
 * cleared the reviewer's bar are sent to the next free posting times, best first, up to the channel's
 * limit for a day. Anything the reviewer doubted waits for the creator, as do full episodes.
 *
 * These posts are the picker's choice, not the creator's, so they teach the picker nothing.
 */

const DAY_MS = 86_400_000;

/** Which of a session's Shorts autopilot would post: the ones that cleared the bar, best first, within what is left of today's limit. */
export function autoPicks(shorts: ProducedShort[], postedToday: number, perDay: number): string[] {
  const room = Math.max(0, perDay - postedToday);
  return shorts
    .filter((short) => short.rendered && !short.belowBar && !short.whole)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, room)
    .map((short) => short.id);
}

/** How many posts autopilot has made for a channel in the last day. */
export const autoPostsToday = (posts: Post[], channel: string, now = Date.now()) =>
  posts.filter((post) => post.auto && (post.channel ?? 'main') === channel && post.status !== 'failed' && now - new Date(post.autoAt ?? post.updatedAt).getTime() < DAY_MS).length;

/** After a session is cut: post what autopilot may, if the session's channel has it switched on. */
export async function autopost(sessionId: string, production: Production, log: (line: string) => void = () => undefined): Promise<Post[]> {
  // Only the session's own channel's switch counts: a session whose channel is unknown is never posted under main's.
  const channel = await findChannel(production.channel);
  if (!channel?.autopost?.on || production.status !== 'done') return [];
  // A session an automated test recorded is never posted, whatever the channel's switch says.
  if ((await sessionInfo(path.join(projectsDir, sessionId))).test) return [];
  const { posts } = await listPosts();
  const picks = autoPicks(production.shorts, autoPostsToday(posts, channel.id), channel.autopost.perDay);
  const sent: Post[] = [];
  for (const editId of picks) {
    try {
      const post = await approve({ sessionId, editId, captions: await draftCaptions(sessionId, editId), auto: true });
      sent.push(post);
      log(post.status === 'failed' ? `Autopilot could not post "${post.title}": ${post.error}` : `Autopilot posted "${post.title}"${post.at ? ` for ${post.at}` : ''}`);
    } catch (err) {
      log(`Autopilot could not post ${editId}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return sent;
}
