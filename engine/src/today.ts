import fsp from 'node:fs/promises';
import path from 'node:path';
import { listChannels, sessionInfo } from './channels.js';
import { projectsDir } from './config.js';
import { listDecks } from './game/decks.js';
import { autoPostsToday } from './autopilot.js';
import { allUsage, recentUsage } from './live/usage.js';
import { ideas, type Idea } from './plan.js';
import { listPosts, viewsByPlatform, type Platform, type Post } from './posting.js';
import { productionOf } from './produce.js';
import { SESSION, listShorts } from './shorts.js';

/**
 * What the creator needs to know when they sit down: what to record, what is being edited, and which
 * Shorts are waiting for a yes. One entry per channel.
 */

export interface RecordIdea {
  deckId: string;
  title: string;
  format: string;
  /** Why this one: never played, or how long since. */
  reason: string;
}

export interface TodayChannel {
  id: string;
  name: string;
  /** The cohost's persona id. */
  persona: string;
  record: RecordIdea[];
  /** Sessions being cut right now, or waiting to be. */
  editing: { sessionId: string; step: string }[];
  /** Sessions whose edit failed, newest first. */
  failed: { sessionId: string; error: string }[];
  /** Shorts rendered and not yet posted or skipped. */
  waiting: number;
  /** The best of those, in the order to look at them. */
  top: { sessionId: string; id: string; title: string; rank?: number; score?: number }[];
  scheduled: number;
  nextPostAt: string | null;
  /** Why posting cannot work yet, or ''. */
  postingProblem: string;
  /** Autopilot: whether it is on, its limit for a day, and how many it has posted in the last day. */
  autopost: { on: boolean; perDay: number; today: number };
  results: Results;
  picker: PickerScore;
}

/** How the last week's posts did. */
export interface Results {
  posts: number;
  /**
   * Known views, added up per platform and never across them: each platform counts a view by its own rule.
   * Posts whose views were never measured add nothing, and are counted in `unmeasured`.
   */
  views: Partial<Record<Platform, number>>;
  /** Posts this week with no measured views at all: not the same as posts with no views. */
  unmeasured: number;
  /** The single best showing on any one platform, named with that platform. */
  best: { title: string; platform: Platform; views: number } | null;
}

/** How often the creator agreed with the picker: of the Shorts it ranked first, and of the rest, how many were posted. */
export interface PickerScore {
  firstPicks: { posted: number; decided: number };
  otherPicks: { posted: number; decided: number };
}

export function resultsOf(posts: Post[], now = Date.now()): Results {
  const recent = posts.filter((p) => p.status === 'posted' && !p.test && now - new Date(p.postedAt ?? p.updatedAt).getTime() < 7 * 86_400_000);
  const measured = recent.flatMap((p) => {
    const views = viewsByPlatform(p);
    return views === undefined ? [] : [{ title: p.title, views }];
  });
  const views: Partial<Record<Platform, number>> = {};
  const showings = measured.flatMap((p) => Object.entries(p.views).map(([platform, n]) => ({ title: p.title, platform: platform as Platform, views: n })));
  for (const s of showings) views[s.platform] = (views[s.platform] ?? 0) + s.views;
  const best = [...showings].sort((a, b) => b.views - a.views)[0];
  return { posts: recent.length, views, unmeasured: recent.length - measured.length, best: best && best.views > 0 ? best : null };
}

/** Score the picker against Post and Skip. A Short skipped as a duplicate says nothing either way. */
export function pickerScore(posts: Post[], rankOf: (key: string) => number | undefined): PickerScore {
  const score: PickerScore = { firstPicks: { posted: 0, decided: 0 }, otherPicks: { posted: 0, decided: 0 } };
  for (const post of posts) {
    const rank = rankOf(post.key);
    // Only the creator's own taps count: a test, a duplicate or an autopilot post says nothing about agreement.
    if (!rank || post.duplicate || post.test || post.auto || post.status === 'failed') continue;
    const bucket = rank === 1 ? score.firstPicks : score.otherPicks;
    bucket.decided += 1;
    if (post.status !== 'skipped') bucket.posted += 1;
  }
  return score;
}

const daysAgo = (iso: string, now: number) => Math.floor((now - new Date(iso).getTime()) / 86_400_000);

/** The decks to play next: ones never played first, then the ones played longest ago. */
export function recordIdeas(decks: { id: string; title: string; format: string }[], lastPlayed: Map<string, string>, now = Date.now(), count = 3, planned: Idea[] = []): RecordIdea[] {
  const whyOf = new Map(planned.map((idea) => [idea.deckId, idea]));
  return decks
    .map((deck) => ({ deck, last: lastPlayed.get(deck.id) }))
    // Never played first, and among those the newest ideas first; then the ones played longest ago.
    .sort((a, b) => (a.last ?? '').localeCompare(b.last ?? '') || (whyOf.get(b.deck.id)?.madeAt ?? '').localeCompare(whyOf.get(a.deck.id)?.madeAt ?? ''))
    // One of each kind of game before a second of any, so the list is not three of the same thing.
    .map((entry, i, all) => ({ entry, repeat: all.slice(0, i).filter((e) => e.deck.format === entry.deck.format).length }))
    .sort((a, b) => a.repeat - b.repeat)
    .map(({ entry }) => entry)
    .slice(0, count)
    .map(({ deck, last }) => {
      const days = last ? daysAgo(last, now) : -1;
      const why = whyOf.get(deck.id)?.why;
      return { deckId: deck.id, title: deck.title, format: deck.format, reason: !last ? (why ? `New: ${why}` : 'Never played') : days === 0 ? 'Played today' : days === 1 ? 'Played yesterday' : `Played ${days} days ago` };
    });
}

export async function today(key: string): Promise<{ channels: TodayChannel[]; live: ReturnType<typeof recentUsage> }> {
  const [channels, decks, posting, shorts, planned] = await Promise.all([listChannels(), listDecks(), listPosts(), listShorts(key), ideas()]);
  const sessions = (await fsp.readdir(projectsDir).catch(() => [])).filter((name) => SESSION.test(name) && !name.startsWith('_')).sort();

  // What each session was: its channel, the deck it played, and how its edit is going.
  const about = await Promise.all(
    sessions.map(async (sessionId) => {
      const dir = path.join(projectsDir, sessionId);
      const [info, production, deckFiles, recorded] = await Promise.all([
        sessionInfo(dir),
        productionOf(sessionId),
        fsp.readdir(path.join(dir, 'deck')).catch(() => [] as string[]),
        fsp.stat(path.join(dir, 'timeline.json')).then(() => true, () => false),
      ]);
      const day = `${sessionId.slice(0, 10)}T${sessionId.slice(11, 19).replace(/-/g, ':')}Z`;
      return { sessionId, channel: info.channel, production, decks: recorded ? deckFiles.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : [], day };
    }),
  );
  const channelOf = new Map(about.map((s) => [s.sessionId, s.channel]));
  const decided = new Set(posting.posts.map((p) => p.key));
  const ranks = new Map<string, number>();
  for (const s of about) for (const short of s.production?.shorts ?? []) ranks.set(`${s.sessionId}/${short.id}`, short.rank);

  return {
    // The cohost's live voice over the last week: the largest cost there is, measured.
    live: recentUsage(await allUsage()),
    channels: channels.map((channel) => {
      const mine = about.filter((s) => s.channel === channel.id);
      const lastPlayed = new Map<string, string>();
      for (const s of mine) for (const deck of s.decks) lastPlayed.set(deck, s.day);
      const waiting = shorts
        .filter((v) => v.kind !== 'preview' && !v.copyOf && channelOf.get(v.sessionId) === channel.id && !decided.has(`${v.sessionId}/${v.id}`))
        // Newest session first; inside a session, the picker's order; unranked ones last.
        .sort((a, b) => b.sessionId.localeCompare(a.sessionId) || (a.rank ?? 99) - (b.rank ?? 99));
      const scheduled = posting.posts.filter((p) => (p.channel ?? 'main') === channel.id && p.status === 'scheduled' && p.at).sort((a, b) => a.at!.localeCompare(b.at!));
      return {
        id: channel.id,
        name: channel.name,
        persona: channel.persona,
        record: recordIdeas(channel.formats?.length ? decks.filter((d) => channel.formats!.includes(d.format)) : decks, lastPlayed, Date.now(), 3, planned),
        editing: mine.filter((s) => s.production && (s.production.status === 'working' || s.production.status === 'waiting')).map((s) => ({ sessionId: s.sessionId, step: s.production!.step })),
        failed: mine
          .filter((s) => s.production?.status === 'failed')
          .reverse()
          .slice(0, 3)
          .map((s) => ({ sessionId: s.sessionId, error: s.production!.error ?? 'It failed.' })),
        waiting: waiting.length,
        top: waiting.slice(0, 5).map((v) => ({ sessionId: v.sessionId, id: v.id, title: v.title, rank: v.rank, score: v.score })),
        scheduled: scheduled.length,
        nextPostAt: scheduled[0]?.at ?? null,
        postingProblem: posting.channels.find((c) => c.id === channel.id)?.problem ?? '',
        autopost: { on: !!channel.autopost?.on, perDay: channel.autopost?.perDay ?? 3, today: autoPostsToday(posting.posts, channel.id) },
        results: resultsOf(posting.posts.filter((p) => (p.channel ?? 'main') === channel.id)),
        picker: pickerScore(posting.posts.filter((p) => (p.channel ?? 'main') === channel.id), (key) => ranks.get(key)),
      };
    }),
  };
}
