import fsp from 'node:fs/promises';
import path from 'node:path';
import type { GameFormat } from '@yapped/shared';
import { getChannel, type Channel } from './channels.js';
import { projectsDir, repoRoot } from './config.js';
import { listDecks } from './game/decks.js';
import { writeDeck } from './game/deck-writer.js';
import { UserError } from './http-util.js';
import { getLlm } from './llm/llm.js';
import { listPosts, viewsByPlatform, type Platform, type Post } from './posting.js';
import { publishing } from './publish/service.js';
import { SESSION } from './shorts.js';
import { currentTrends, trendFor, trendLines, trendNotes } from './trends.js';

/**
 * Keeping a channel supplied with games to record.
 *
 * "Record next" can only offer games that exist. Restocking writes new ones: a model picks themes that
 * suit the channel, steering by which of its games drew the most views and away from what it already
 * has, and the deck writer turns each into a playable game. It runs when asked, never by itself: every
 * game written is several paid calls.
 */

export interface Idea {
  deckId: string;
  format: string;
  theme: string;
  /** Why this game, in a few words the creator reads next to it. */
  why: string;
  madeAt: string;
}

export interface Restock {
  status: 'working' | 'done' | 'failed';
  step: string;
  channel: string;
  made: Idea[];
  error?: string;
}

/** Notes on which themes are drawing views on other channels, kept by whoever does the research. */
export const researchFile = path.join(repoRoot, 'research', 'themes.md');
const dir = path.join(projectsDir, '_plan');
const ideasFile = path.join(dir, 'ideas.json');
const restockFile = path.join(dir, 'restock.json');
export const FORMATS: GameFormat[] = ['who-am-i', 'blind-ranking', 'blind-auction', 'guess-number', 'scale-battle', 'top-ten'];
export const KINDS: Record<string, string> = {
  'who-am-i': 'Who am I: each player has a character on their head and asks yes/no questions to work out who. Theme is a kind of character or thing ("Disney villains", "NBA players").',
  'blind-ranking': 'Blind ranking: items are revealed one at a time and each player must lock it into a rank without knowing what comes next. Theme is a thing to rank ("breakfast cereals", "Marvel movies").',
  'blind-auction': 'Auction draft: both bid from a small budget to build the best lineup. Theme is what is being built ("zombie apocalypse team", "dream sandwich").',
  'top-ten': 'Guess the top 10: one player is told what a top ten list is of and names what is on it; each right one goes up at its place, each wrong one is a miss. Theme is what the lists are about ("superheroes", "video games", "countries").',
  'guess-number': 'Guess the number: each guesses a hidden number about a thing. Theme is what the number is ("price of a house", "height").',
  'scale-battle': 'Guessing scale battle: each has a secret thing and rates clues on a scale. Theme is the kind of thing ("animals", "fast food").',
};

export async function ideas(): Promise<Idea[]> {
  try {
    return JSON.parse(await fsp.readFile(ideasFile, 'utf8')) as Idea[];
  } catch {
    return [];
  }
}

export async function restockState(): Promise<Restock | null> {
  try {
    return JSON.parse(await fsp.readFile(restockFile, 'utf8')) as Restock;
  } catch {
    return null;
  }
}

async function note(state: Restock) {
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(restockFile, JSON.stringify(state, null, 2));
}

/**
 * A post's own numbers on one channel, per platform: its published accounts of that channel's profile,
 * each with its own count. The post-level numbers are the newest destination's, whichever profile that was,
 * so a Short sent to two profiles' accounts gave one profile's views to the other (the same shape as the
 * slot results fixed in 1d1bab7). An old record with no destinations is its channel's, as before.
 * `profiles` are the ids of the publishing profiles that take the channel (`channelProfiles`): a profile's id
 * need not be its channel's, so a destination is matched by its profile, never by the channel's id.
 * `null`: nothing of this post's on this channel; `undefined`: posted there, but never measured.
 */
export function channelViews(post: Post, channel: string, profiles: readonly string[] = [channel]): Partial<Record<Platform, number>> | undefined | null {
  if (post.destinations?.length) {
    const mine = post.destinations.filter((d) => profiles.includes(d.profileId) && d.state === 'published');
    if (!mine.length) return null;
    const out: Partial<Record<Platform, number>> = {};
    // Per platform: a view on one is not a view on another. Two accounts of one profile on one platform are added.
    for (const d of mine) if (typeof d.metrics?.views === 'number') out[d.platform as Platform] = (out[d.platform as Platform] ?? 0) + d.metrics.views;
    return Object.keys(out).length ? out : undefined;
  }
  if (post.status !== 'posted' || (post.channel ?? 'main') !== channel) return null;
  return viewsByPlatform(post);
}

/**
 * The publishing profiles that take a channel, as posting resolves them (`resolveProfile` matches
 * `profile.channels`, not the profile's id). With none set up, the channel's own id, as old records used.
 */
export async function channelProfiles(channel: string): Promise<string[]> {
  const all = await (await publishing()).profiles.list().catch(() => []);
  const ids = all.filter((p) => p.channels.includes(channel)).map((p) => p.id);
  return ids.length ? ids : [channel];
}

/**
 * Views each game has drawn on a channel: its posted Shorts' measured views on that channel's own accounts,
 * added up by the deck their session played. A post whose views were never measured is counted apart, never
 * as a post with no views.
 */
export async function viewsByDeck(posts: Post[], channel: string, profiles: readonly string[] = [channel]): Promise<Map<string, { posts: number; views: Partial<Record<Platform, number>>; unmeasured: number }>> {
  const out = new Map<string, { posts: number; views: Partial<Record<Platform, number>>; unmeasured: number }>();
  const decks = new Map<string, string[]>();
  for (const post of posts) {
    if (post.test || !SESSION.test(post.sessionId)) continue;
    const views = channelViews(post, channel, profiles);
    if (views === null) continue;
    if (!decks.has(post.sessionId)) {
      const files = await fsp.readdir(path.join(projectsDir, post.sessionId, 'deck')).catch(() => [] as string[]);
      decks.set(post.sessionId, files.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)));
    }
    for (const deck of decks.get(post.sessionId)!) {
      const entry = out.get(deck) ?? { posts: 0, views: {}, unmeasured: 0 };
      if (views === undefined) entry.unmeasured += 1;
      else {
        entry.posts += 1;
        for (const [platform, n] of Object.entries(views) as [Platform, number][]) entry.views[platform] = (entry.views[platform] ?? 0) + n;
      }
      out.set(deck, entry);
    }
  }
  return out;
}

export const PICK = `You plan what a YouTube Shorts channel records next. On the channel a creator plays quick party games against an AI cohost who badly wants to win, and the videos work when the two of them argue.

Pick themes for new games. A good theme:
- is something millions of people already have strong, different opinions about (food, films, athletes, games, brands, cartoons), so a stranger scrolling past takes a side at once;
- has items everyone recognises by name, with a picture that exists;
- is specific enough to argue about ("90s cartoons", not "TV"; "gas station snacks", not "food");
- is not something the channel already has.
THIS WEEK'S TOPICS, when they are given, come first. A game about the thing everybody is talking about this week is found by people already looking for it, and a stranger already has a side. At least two of every three games you pick ride one of them, each a different topic, and the biggest topic may carry two different games. Put the topic into the game that suits it, the way these do:
- a series with a new entry: blind ranking of every entry ("GTA games"), so the new one has to be placed against the classics;
- a new game, film or show with a cast: an auction that builds ONE thing out of its world and its rivals ("build the GTA protagonist", "build the heist crew"), or Who am I with its characters when they are already famous;
- a casting, a nomination list, an award: blind ranking or an auction of the people in it ("every James Bond");
- anything with a number everyone is guessing at (a price, a sales figure, a score): guess the number.
Only use a topic whose names a casual fan knows: a brand-new cast nobody has met yet is played alongside the famous names around it, never by itself. Name the topic you rode in "trend", in its own words; leave "trend" out for a game that rides none. The theme still has to pass the test in the research notes: a stranger can take a side knowing nothing.

For the rest, go by evidence, in this order: what has drawn views on this channel, when there is any record of it; then the research notes on what is drawing views on other channels, when they are given; and only then your own judgement. Do not copy one theme three times: spread across different worlds so the channel learns what its audience wants.

An auction draft can be a mystery draft: the category is kept from both players, who work it out from the items as they bid. Set "secret": true for that. Use it when the theme is one where not knowing the category is the joke (absurd or everyday things), and at most once per batch.

Reply with JSON only: {"ideas":[{"format":"one of the formats offered","theme":"two to four words","trend":"the topic it rides, if any","secret":false,"why":"under 12 words, said to the creator: why this will get people arguing"}]}`;

interface Pick {
  format: GameFormat;
  theme: string;
  /** An auction draft whose category is kept from both players. */
  secret?: boolean;
  why: string;
  /** What the deck writer needs to know about the topic this rides, which is newer than it knows. */
  notes?: string;
}

/** Choose what the new games should be about. */
export async function pickThemes(channel: Channel, count: number): Promise<Pick[]> {
  const llm = getLlm();
  if (!llm) throw new UserError('Planning new games needs a language-model key (FAL_KEY or OPENROUTER_API_KEY) in the .env file.');
  const [decks, posting] = await Promise.all([listDecks(), listPosts()]);
  const formats = FORMATS.filter((format) => !channel.formats?.length || channel.formats.includes(format));
  if (!formats.length) throw new UserError('This channel plays no kind of game a new one can be written for.');
  const drawn = await viewsByDeck(posting.posts, channel.id, await channelProfiles(channel.id));
  const have = decks.map((deck) => {
    const result = drawn.get(deck.id);
    const measured = result?.posts ? `${result.posts} posts, ${(Object.entries(result.views) as [string, number][]).map(([platform, n]) => `${n.toLocaleString()} ${platform} views`).join(', ')}` : '';
    const unmeasured = result?.unmeasured ? `${result.unmeasured} posted, views not measured yet` : '';
    const said = [measured, unmeasured].filter(Boolean).join('; ');
    return `- ${deck.format}: ${deck.title}${said ? ` (${said})` : ''}`;
  });
  // What other channels' numbers say, if anyone has looked. Old notes are still better than none.
  const research = await fsp.readFile(researchFile, 'utf8').then((text) => text.slice(0, 7000), () => '');
  const { trends } = await currentTrends().catch(() => ({ trends: [] }));
  const reply = await llm.complete(process.env.YAPPED_PLAN_MODEL ?? 'anthropic/claude-sonnet-5.5', [
    { role: 'system', content: PICK },
    {
      role: 'user',
      content: `Formats offered:\n${formats.map((format) => `- ${format}. ${KINDS[format]}`).join('\n')}\n\nGames the channel already has${drawn.size ? ', with what they have drawn' : ' (none has been posted yet, so there are no results to go on)'}:\n${have.join('\n') || '- none'}\n\n${trends.length ? `This week's topics (looked up, newer than you know; trust the names given):
${trendLines(trends)}

` : ''}${research ? `Research notes on other channels:
${research}

` : ''}Pick ${count} new games, each a different format where the formats offered allow.`,
    },
  ]);
  let parsed: { ideas?: (Partial<Pick> & { trend?: unknown })[] };
  try {
    parsed = JSON.parse(reply.text.match(/\{[\s\S]*\}/)?.[0] ?? '') as typeof parsed;
  } catch {
    throw new UserError('The planner did not come back with ideas. Try again.', 502);
  }
  return (parsed.ideas ?? [])
    .filter((idea): idea is Pick & { trend?: unknown } => typeof idea.theme === 'string' && !!idea.theme.trim() && formats.includes(idea.format as GameFormat))
    .slice(0, count)
    .map((idea) => {
      const trend = trendFor(trends, idea.trend);
      return { format: idea.format, theme: idea.theme.trim().slice(0, 60), ...(idea.format === 'blind-auction' && idea.secret === true ? { secret: true } : {}), why: String(idea.why ?? '').trim().slice(0, 120), ...(trend ? { notes: trendNotes(trend) } : {}) };
    });
}

let running = false;

/** Write a few new games for a channel. Returns at once; restockState() says how it is going. */
export async function restock(channelId: string | undefined, count = 3): Promise<Restock> {
  if (running) throw new UserError('New games are already being written.');
  const channel = await getChannel(channelId);
  const state: Restock = { status: 'working', step: 'Choosing what the new games are about', channel: channel.id, made: [] };
  running = true;
  await note(state);
  void (async () => {
    try {
      const picks = await pickThemes(channel, Math.min(5, Math.max(1, count)));
      if (!picks.length) throw new Error('the planner had no usable ideas');
      for (const [i, pick] of picks.entries()) {
        state.step = `Writing game ${i + 1} of ${picks.length}: ${pick.theme}`;
        await note(state);
        try {
          const deck = await writeDeck({ format: pick.format, theme: pick.theme, secret: pick.secret, notes: pick.notes });
          state.made.push({ deckId: deck.id, format: pick.format, theme: pick.theme, why: pick.why, madeAt: new Date().toISOString() });
        } catch (err) {
          console.log(`[plan] could not write "${pick.theme}": ${err instanceof Error ? err.message : err}`);
        }
      }
      if (!state.made.length) throw new Error('none of the games could be written');
      await fsp.writeFile(ideasFile, JSON.stringify([...(await ideas()), ...state.made].slice(-100), null, 2));
      state.status = 'done';
      state.step = `${state.made.length} new game${state.made.length === 1 ? '' : 's'} ready`;
    } catch (err) {
      state.status = 'failed';
      state.error = err instanceof Error ? err.message : String(err);
      state.step = 'The new games could not be written';
    } finally {
      running = false;
      await note(state).catch(() => undefined);
    }
  })();
  return state;
}

/** A restock cut off by a restart is over: say so, instead of showing "working" for ever. */
export async function settleRestock() {
  const state = await restockState();
  if (state?.status === 'working' && !running) await note({ ...state, status: state.made.length ? 'done' : 'failed', step: state.made.length ? `${state.made.length} new games ready` : 'Stopped when the engine restarted', error: state.made.length ? undefined : 'The engine restarted part way.' });
}

