import path from 'node:path';
import { findChannel, sessionInfo } from './channels.js';
import { projectsDir } from './config.js';
import type { ContentKind } from '@yapped/shared';
import { approve, draftCaptions, listPosts, type Post } from './posting.js';
import type { ProducedShort, Production } from './produce.js';
import { accountCheckFirst } from './publish/keeper.js';
import { resolveProfile } from './publish/profiles.js';
import { publishing } from './publish/service.js';

/**
 * Autopilot: a channel that posts its own best Shorts.
 *
 * It is off unless the creator switches it on for a channel. When it is on, each session's Shorts that
 * cleared the reviewer's bar are sent to the next free posting times, best first, up to the channel's
 * limit for a day: the game kept whole first (its parts in order), then any great moment beside it. Nothing
 * below the bar is offered at all, and full episodes wait for the creator. Only the kinds the show's
 * publishing profile lets its autopilot post are taken (a profile made from a channel covers what the channel's
 * autopost.kinds says, and by default every Shorts kind that clears the bar: whole games and their parts, and
 * great moments; 2026-12-09): a kind it does not cover is left for the creator, never sent to be held.
 *
 * Before its first post it waits for the publish keeper's account check (publish/keeper.ts): with no check on
 * record it runs the read-only one itself, and if that fails it posts nothing and says why.
 *
 * These posts are the picker's choice, not the creator's, so they teach the picker nothing.
 */

const DAY_MS = 86_400_000;

/** An edit without its revision: whole-game-p1-r2 is a new revision of whole-game-p1 (see forkOf in produce.ts). */
const unrevised = (id: string) => id.replace(/-r\d+$/, '');
/** Which game a part belongs to: its candidate without the `-p<k>` (whole-game-p2 and whole-game-p1 are one game). */
const gameOf = (short: ProducedShort) => unrevised(short.candidate ?? short.id).replace(/-p\d+$/, '');
/** The publishing kind of a produced Short, as posting.ts's kindOf reads it from produce.json. */
export const kindOfShort = (short: ProducedShort): ContentKind => (short.whole ? 'whole-game' : 'moment');

/**
 * Which of a session's Shorts autopilot would post: the rendered ones that cleared the bar, by rank (so the
 * game kept whole comes first, 2026-12-07), within what is left of today's limit. A game in parts goes out
 * in order: part k only when part k - 1 is posted already (`posted`, edit ids) or taken in the same run.
 * A Short counts as posted when it or any revision of it is (a re-produce that forks a posted part 1 into
 * whole-game-p1-r2 does not post part 1 again). `covers` says which kinds the show's autopilot may post;
 * the rest are not taken, and a later part of a game whose part 1 is not taken waits with it.
 */
export function autoPicks(shorts: ProducedShort[], postedToday: number, perDay: number, posted: Set<string> = new Set(), covers: (kind: ContentKind) => boolean = () => true): string[] {
  const room = Math.max(0, perDay - postedToday);
  const taken: ProducedShort[] = [];
  const postedOnce = new Set([...posted].map(unrevised));
  const isPosted = (short: ProducedShort) => postedOnce.has(unrevised(short.id));
  const out = (short: ProducedShort) => isPosted(short) || taken.includes(short);
  for (const short of shorts.filter((s) => s.rendered && !s.belowBar && !s.held).sort((a, b) => a.rank - b.rank)) {
    if (taken.length >= room) break;
    if (isPosted(short) || !covers(kindOfShort(short))) continue;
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
export interface AutopostOptions {
  /** The gate before any unattended contact with Upload-Post. Default: the keeper's account check. */
  accountCheck?: () => Promise<{ ok: true } | { ok: false; why: string }>;
}

export async function autopost(sessionId: string, production: Production, log: (line: string) => void = () => undefined, opts: AutopostOptions = {}): Promise<Post[]> {
  // Only the session's own channel's switch counts: a session whose channel is unknown is never posted under main's.
  const channel = await findChannel(production.channel);
  if (!channel?.autopost?.on || production.status !== 'done') return [];
  // A session an automated test recorded is never posted, whatever the channel's switch says.
  if ((await sessionInfo(path.join(projectsDir, sessionId))).test) return [];
  // Nothing unattended reaches Upload-Post before an account check has passed (listing the posts already would).
  const gate = await (opts.accountCheck ?? (() => accountCheckFirst({ log })))();
  if (!gate.ok) {
    log(`Autopilot posts nothing for now: ${gate.why}`);
    return [];
  }
  const { posts } = await listPosts();
  const posted = new Set(posts.filter((post) => post.sessionId === sessionId && post.status !== 'failed' && post.status !== 'skipped').map((post) => post.editId));
  // The kinds the show's profile lets its autopilot post. (No profile: nothing is filtered, and approve holds
  // the post visibly as it always has, so the missing profile is seen.)
  const pub = await publishing();
  const resolved = await resolveProfile(pub.profiles, { channel: channel.id });
  const kinds = 'held' in resolved ? null : resolved.profile.policy.autopilot.kinds;
  const covers = (kind: ContentKind) => !kinds || kinds.includes(kind);
  const skipped = production.shorts.filter((s) => s.rendered && !s.belowBar && !s.held && !covers(kindOfShort(s)));
  if (skipped.length) log(`Autopilot leaves ${skipped.length} Short${skipped.length === 1 ? '' : 's'} for you to post: this show's autopilot covers ${kinds!.length ? kinds!.join(', ') : 'nothing'}, not ${[...new Set(skipped.map(kindOfShort))].join(', ')}`);
  const picks = autoPicks(production.shorts, autoPostsToday(posts, channel.id), channel.autopost.perDay, posted, covers);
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
