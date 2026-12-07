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
 * limit for a day: the game kept whole first (its parts in order), then any great moment beside it. Nothing
 * below the bar is offered at all, and full episodes wait for the creator.
 *
 * These posts are the picker's choice, not the creator's, so they teach the picker nothing.
 */

const DAY_MS = 86_400_000;

/** Which game a part belongs to: its candidate without the `-p<k>` (whole-game-p2 and whole-game-p1 are one game). */
const gameOf = (short: ProducedShort) => (short.candidate ?? short.id).replace(/-r\d+$/, '').replace(/-p\d+$/, '');

/**
 * Which of a session's Shorts autopilot would post: the rendered ones that cleared the bar, by rank (so the
 * game kept whole comes first, 2026-12-07), within what is left of today's limit. A game in parts goes out
 * in order: part k only when part k - 1 is posted already (`posted`, edit ids) or taken in the same run.
 */
export function autoPicks(shorts: ProducedShort[], postedToday: number, perDay: number, posted: Set<string> = new Set()): string[] {
  const room = Math.max(0, perDay - postedToday);
  const taken: ProducedShort[] = [];
  const out = (short: ProducedShort) => posted.has(short.id) || taken.includes(short);
  for (const short of shorts.filter((s) => s.rendered && !s.belowBar && !s.held).sort((a, b) => a.rank - b.rank)) {
    if (taken.length >= room) break;
    if (posted.has(short.id)) continue;
    if (short.part && short.part > 1) {
      const before = shorts.find((s) => s !== short && gameOf(s) === gameOf(short) && s.part === short.part! - 1);
      if (!before || !out(before)) continue;
    }
    taken.push(short);
  }
  return taken.map((short) => short.id);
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
  const posted = new Set(posts.filter((post) => post.sessionId === sessionId && post.status !== 'failed' && post.status !== 'skipped').map((post) => post.editId));
  const picks = autoPicks(production.shorts, autoPostsToday(posts, channel.id), channel.autopost.perDay, posted);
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
