import { bounded, CONTEXT_CHARS, withoutTheCount } from './context.js';

/**
 * The story of the show so far: a compact account the cohost carries from one segment to the next, and
 * across a voice connection made again, in place of the whole transcript (brief 5.2, 11.2).
 *
 * A show runs for hours and through several live connections (a segment change, a dropped voice). The
 * voice service drops the early turns of a long conversation, and a new connection starts with none, so
 * without this the cohost meets the creator after a break as if the show had just begun: the game it
 * lost an hour ago, the bet still open and the joke of the night all gone. With the transcript instead,
 * what it is handed grows with every minute of the show.
 *
 * So the story keeps only:
 * - the result of each game (who won, what each ended with), the latest few;
 * - a few things that happened worth calling back to (a change of mind), taken from the editorial
 *   ledger's observations, never its interpretations;
 * - the running jokes and the beats between the two of them (a bet, a grudge, a concession), taken from
 *   the memory desk's own summary of the conversation;
 * - that summary itself, the latest one only.
 * Every list has a size, and the text handed over has a size (CONTEXT_CHARS.show), however long the
 * show runs. It is kept with the show (production/story-store.ts), not in the cohost's long memory: it is
 * about today. What it says about a game still being played is checked against that game's deck before
 * the cohost is given it (Direction.storyForCohost), the same check every text bound for a performer
 * passes.
 */

export interface ShowStory {
  v: 1;
  showId: string;
  updatedAt: string;
  /** Results of games finished in this show, the latest last. */
  games: { segmentId: string; title: string; result: string; at: number }[];
  /** Observed moments worth a callback, the latest last. */
  beats: { text: string; at: number }[];
  jokes: string[];
  /** Between the two of them: bets, grudges, concessions. */
  relationship: string[];
  /** The latest summary of the conversation (MemoryDesk). */
  summary: string;
}

/** How many of each are kept. */
export const STORY_SIZES = { games: 6, beats: 6, jokes: 3, relationship: 4, summary: 600 } as const;

export const emptyStory = (showId: string, at = Date.now()): ShowStory => ({ v: 1, showId, updatedAt: new Date(at).toISOString(), games: [], beats: [], jokes: [], relationship: [], summary: '' });

const JOKE = /\b(?:running (?:joke|bit|gag)|inside joke|keeps? (?:calling|saying|bringing up|joking)|the joke (?:is|remains|of))\b/i;
const BETWEEN = /\b(?:bets?|wager|owes?|promised?|promise|grudge|rivalry|rivals|conceded?|concedes|admitted|apologi[sz]ed|truce|teamed up|swore|dared?|challenged)\b/i;

const sentences = (text: string) => (text.match(/[^.!?\n]+[.!?]*/g) ?? []).map((one) => one.trim()).filter(Boolean);

/** Add to a list without repeating what is there, keeping the latest `most`. */
function pushKept(list: string[], line: string, most: number): boolean {
  const key = line.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!key || list.some((one) => one.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === key)) return false;
  list.push(line);
  if (list.length > most) list.splice(0, list.length - most);
  return true;
}

/** A story read from a file: anything malformed in it is left out rather than trusted. */
export function sanitiseStory(raw: unknown, showId: string): ShowStory {
  const story = emptyStory(showId);
  if (!raw || typeof raw !== 'object') return story;
  const given = raw as Partial<ShowStory>;
  const texts = (list: unknown, most: number) => (Array.isArray(list) ? list.filter((one): one is string => typeof one === 'string').map((one) => one.slice(0, 300)).slice(-most) : []);
  story.games = Array.isArray(given.games)
    ? given.games
        .filter((g) => g && typeof g.title === 'string' && typeof g.result === 'string')
        .map((g) => ({ segmentId: String(g.segmentId ?? ''), title: g.title.slice(0, 120), result: g.result.slice(0, 300), at: Number(g.at) || 0 }))
        .slice(-STORY_SIZES.games)
    : [];
  story.beats = Array.isArray(given.beats) ? given.beats.filter((b) => b && typeof b.text === 'string').map((b) => ({ text: b.text.slice(0, 300), at: Number(b.at) || 0 })).slice(-STORY_SIZES.beats) : [];
  story.jokes = texts(given.jokes, STORY_SIZES.jokes);
  story.relationship = texts(given.relationship, STORY_SIZES.relationship);
  story.summary = typeof given.summary === 'string' ? given.summary.slice(0, STORY_SIZES.summary) : '';
  if (typeof given.updatedAt === 'string') story.updatedAt = given.updatedAt;
  return story;
}

/**
 * The story as the cohost is told it, addressed to it, within CONTEXT_CHARS.show. What matters most
 * comes first, so a long story loses its oldest moments, never the results or the bet still open.
 */
export function storyText(story: ShowStory): string {
  const parts: string[] = [];
  const games = story.games.slice(-3);
  if (games.length) parts.push(`Earlier in this show: ${games.map((g) => `${g.title}: ${g.result}`).join(' ')}`);
  if (story.relationship.length) parts.push(`Between you two: ${story.relationship.join(' ')}`);
  if (story.jokes.length) parts.push(`Running jokes: ${story.jokes.join(' ')}`);
  if (story.summary) parts.push(`Lately: ${story.summary}`);
  for (const beat of [...story.beats].reverse()) parts.push(beat.text);
  return bounded(withoutTheCount(parts.map((part) => (/[.!?]$/.test(part) ? part : `${part}.`)).join(' ')), CONTEXT_CHARS.show);
}

export interface StoryKeeper {
  /** A log entry of this connection went in (and the ledger entries it gave rise to). True when the story changed. */
  observe(entry: Record<string, unknown>, ledger?: { kind: string; observed: string }[]): boolean;
  story(): ShowStory;
}

type Lineup = { item: string; price?: number }[];

/** The result of a finished game, addressed to the cohost, from the game's own log entry. */
export function gameResult(entry: Record<string, unknown>, names: { creator: string; cohost: string }): string {
  const parts: string[] = [];
  const score = entry.score as Partial<Record<'creator' | 'cohost', number>> | undefined;
  if (score && typeof score.creator === 'number' && typeof score.cohost === 'number') {
    parts.push(score.creator === score.cohost ? `a draw, ${score.creator} each` : score.cohost > score.creator ? `you won ${score.cohost} to ${score.creator}` : `${names.creator} won ${score.creator} to ${score.cohost}`);
  }
  const lineups = entry.lineups as Partial<Record<'creator' | 'cohost', Lineup>> | undefined;
  if (lineups) {
    const list = (l?: Lineup) => (l ?? []).map((one) => one.item).slice(0, 6).join(', ');
    if (lineups.cohost?.length) parts.push(`you ended with ${list(lineups.cohost)}`);
    if (lineups.creator?.length) parts.push(`${names.creator} with ${list(lineups.creator)}`);
  }
  if (typeof entry.category === 'string' && entry.category.trim()) parts.push(`the category was ${entry.category.trim()}`);
  return parts.length ? parts.join('; ') : 'finished';
}

export function createStoryKeeper(story: ShowStory, opts: { segmentId: string; names: { creator: string; cohost: string }; now?: () => number }): StoryKeeper {
  const now = opts.now ?? Date.now;
  let finished = false;
  // (The ledger says "the creator" and "the cohost"; the story speaks to the cohost.)
  const address = (text: string) => text.replace(/\bThe cohost\b/g, 'You').replace(/\bthe cohost\b/g, 'you').replace(/\b[Tt]he creator\b/g, opts.names.creator);
  const touched = () => {
    story.updatedAt = new Date(now()).toISOString();
    return true;
  };
  return {
    observe(entry, ledger = []) {
      let changed = false;
      if (entry.type === 'memory-summary' && typeof entry.text === 'string') {
        const text = withoutTheCount(entry.text);
        story.summary = bounded(text, STORY_SIZES.summary);
        for (const one of sentences(text)) {
          if (JOKE.test(one)) pushKept(story.jokes, one, STORY_SIZES.jokes);
          else if (BETWEEN.test(one)) pushKept(story.relationship, one, STORY_SIZES.relationship);
        }
        changed = true;
      }
      if (entry.type === 'game' && entry.phase === 'finished' && !finished) {
        finished = true;
        story.games.push({ segmentId: opts.segmentId, title: String(entry.title ?? entry.format ?? 'A game').slice(0, 120), result: gameResult(entry, opts.names), at: now() });
        if (story.games.length > STORY_SIZES.games) story.games.splice(0, story.games.length - STORY_SIZES.games);
        changed = true;
      }
      for (const one of ledger) {
        // Only what was seen to happen, and worth a callback: a change of mind.
        if (one.kind !== 'reversal') continue;
        story.beats.push({ text: address(one.observed), at: now() });
        if (story.beats.length > STORY_SIZES.beats) story.beats.splice(0, story.beats.length - STORY_SIZES.beats);
        changed = true;
      }
      return changed && touched();
    },
    story: () => story,
  };
}
