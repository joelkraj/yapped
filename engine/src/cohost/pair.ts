/**
 * The record between the creator and the cohost: who won which recorded game, what is still disputed, a
 * few game facts worth bringing up, and the words that say so to the cohost, in a caption, on a Short's
 * opening card and on the screen.
 *
 * What the show sells is the two of them, so what is said about the two of them has to be true. Every
 * fact here comes from a finished game's own last board in a recording, or is a ruling the creator made
 * himself. Nothing is written by a model, and with nothing on the record every text is the empty
 * string, never an invention.
 *
 * How a recorded game is called:
 * - a test session is not on the record, and neither is a game that never finished;
 * - a blind auction (a lineup or a draft) has no score: the cohost calls it at the end (blind-auction.ts,
 *   `verdict`). "conceded" is the creator's win. "claimed" is the cohost's own call for itself, so it
 *   counts for nobody and is kept as disputed until the creator rules on it. Left open counts for nobody;
 * - a blind ranking never has a winner;
 * - Guess the Top 10 and Who Am I played a turn at a time go by their tally, the way those games
 *   themselves say who is ahead (more found, then fewer wrong names; more cards, then fewer questions);
 * - any other game with a score for each of them goes by the score;
 * - a game whose last board says none of this counts for nobody.
 *
 * Pure: nothing is read or written here. The record is kept on disk by cohost/pair-store.ts.
 */

export type PairSide = 'creator' | 'cohost';
export type PairWinner = PairSide | 'draw' | 'none';
/** What the creator can rule a game that was left open or disputed. */
export type PairRuling = PairSide | 'draw';

/** What each is called in a text: the creator's name and the cohost's. */
export interface PairNames {
  creator: string;
  cohost: string;
}

/** One recorded game on the record. */
export interface PairRow {
  sessionId: string;
  /** When the session was recorded (ISO, from the session id). */
  at: string;
  deckId: string;
  title: string;
  format: string;
  /** 'none': it counts for nobody (left open, disputed, or a game with no winner). */
  winner: PairWinner;
  /** The cohost called it for itself and nobody agreed: disputed until the creator rules on it. */
  claim?: 'cohost';
  /** What each ended with, where the game keeps a score. */
  score?: { creator: number; cohost: number };
  /** Why it stands as it does, in plain words. */
  why: string;
  /** The creator ruled on it afterwards. */
  settledBy?: 'joel';
  /** On a game the creator ruled on: what the recording itself said, so the ruling can be taken back. */
  recorded?: { winner: PairWinner; claim?: 'cohost'; why: string };
  /** In an auction: the most each paid for one thing. */
  paid?: Partial<Record<PairSide, { item: string; price: number }>>;
}

/** What a row is made from: a session, the deck it played, and the last game line of its events. */
export interface RowInput {
  sessionId: string;
  at: string;
  deckId: string;
  title: string;
  format: string;
  /** Recorded by an automated test, not by the creator. */
  test?: boolean;
  entry: Record<string, unknown> | null | undefined;
}

export interface PairTally {
  creator: number;
  cohost: number;
  draws: number;
  /** Games the cohost called for itself that the creator has not ruled on. They count for nobody. */
  disputed: number;
  /** Games that count: the wins of each and the draws. */
  games: number;
  /** Who has won the latest games in a row, and how many. Null when the latest one was a draw, or none counts. */
  streak: { who: PairSide; n: number } | null;
  /** The latest game that counts. */
  last: PairRow | null;
}

/** A fact from a game, with the session it is from. */
export interface PairReceipt {
  text: string;
  sessionId: string;
  /** The day of that session, as its id has it (YYYY-MM-DD). */
  day: string;
}

export interface PairStake {
  text: string;
  setAt: string;
}

/** A line the creator typed, or approved from a show, to be called back to. */
export interface CanonLine {
  id: string;
  text: string;
  at: string;
  /** Where it came from when it was not typed: 'show:<id>'. */
  from?: string;
}

/** The record as everything else reads it. Rows, receipts and canon are all newest first. */
export interface PairFacts {
  rows: PairRow[];
  score: PairTally;
  receipts: PairReceipt[];
  stake: PairStake | null;
  canon: CanonLine[];
  /** Set by the store. A text asked for without names uses these. */
  names?: PairNames;
}

/** The sizes of what is said. */
export const PAIR_CHARS = { cohost: 400, caption: 400, screen: 40, stake: 30 } as const;
export const RECEIPTS_KEPT = 12;
/** A run of wins is put on the screen or a card from this many. */
const RUN_WORTH_SHOWING = 3;
/** What a sheet says when nothing has been recorded. */
export const NO_GAMES = 'No recorded games yet.';

const SIDES: readonly PairSide[] = ['creator', 'cohost'];
const other = (side: PairSide): PairSide => (side === 'creator' ? 'cohost' : 'creator');
const when = (row: Pick<PairRow, 'at'>) => Date.parse(row.at) || 0;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The rows from the latest game back. */
export const newestFirst = (rows: readonly PairRow[]): PairRow[] => [...rows].sort((a, b) => when(b) - when(a) || b.sessionId.localeCompare(a.sessionId));

/** The most each paid for one thing in an auction's lineups. */
function mostPaid(lineups: unknown): PairRow['paid'] | undefined {
  if (!lineups || typeof lineups !== 'object') return undefined;
  const out: NonNullable<PairRow['paid']> = {};
  for (const side of SIDES) {
    const list = (lineups as Record<string, unknown>)[side];
    if (!Array.isArray(list)) continue;
    for (const slot of list as ({ item?: unknown; price?: unknown } | null)[]) {
      if (!slot || typeof slot.item !== 'string' || typeof slot.price !== 'number' || !(slot.price > 0)) continue;
      if (!out[side] || slot.price > out[side]!.price) out[side] = { item: slot.item.slice(0, 80), price: slot.price };
    }
  }
  return out.creator || out.cohost ? out : undefined;
}

type Decided = Pick<PairRow, 'winner' | 'score' | 'why'>;

/**
 * A game decided by its tally, the way the game itself says who is ahead: Guess the Top 10 by names found
 * and then fewer wrong ones (top-ten.ts topTenLeader), Who Am I a turn at a time by cards worked out and
 * then fewer questions (who-am-i-turns.ts leader). Null for a tally of neither shape.
 */
function byTally(tally: unknown): Decided | null {
  const given = tally as Partial<Record<PairSide, unknown>> | null | undefined;
  if (!given || !Array.isArray(given.creator) || !Array.isArray(given.cohost)) return null;
  const turns = { creator: given.creator as (Record<string, unknown> | null)[], cohost: given.cohost as (Record<string, unknown> | null)[] };
  const all = [...turns.creator, ...turns.cohost];
  if (!all.length || all.some((one) => !one || typeof one !== 'object')) return null;
  const sum = (side: PairSide, of: (one: Record<string, unknown>) => number) => turns[side].reduce((total, one) => total + of(one!), 0);
  let score: { creator: number; cohost: number };
  let spent: { creator: number; cohost: number };
  let things: string;
  let tiebreak: string;
  if (all.every((one) => typeof one!.found === 'number' && typeof one!.misses === 'number')) {
    score = { creator: sum('creator', (one) => one.found as number), cohost: sum('cohost', (one) => one.found as number) };
    spent = { creator: sum('creator', (one) => one.misses as number), cohost: sum('cohost', (one) => one.misses as number) };
    things = 'found';
    tiebreak = 'fewer wrong names';
  } else if (all.every((one) => typeof one!.questions === 'number' && typeof one!.gaveUp === 'boolean')) {
    score = { creator: sum('creator', (one) => (one.gaveUp ? 0 : 1)), cohost: sum('cohost', (one) => (one.gaveUp ? 0 : 1)) };
    spent = { creator: sum('creator', (one) => one.questions as number), cohost: sum('cohost', (one) => one.questions as number) };
    things = 'worked out';
    tiebreak = 'fewer questions';
  } else return null;
  if (score.creator !== score.cohost) return { winner: score.creator > score.cohost ? 'creator' : 'cohost', score, why: `Won ${Math.max(score.creator, score.cohost)} to ${Math.min(score.creator, score.cohost)}.` };
  if (spent.creator !== spent.cohost) return { winner: spent.creator < spent.cohost ? 'creator' : 'cohost', score, why: `Level on ${score.creator} ${things} each, and won on ${tiebreak}.` };
  return { winner: 'draw', score, why: `A draw, ${score.creator} each.` };
}

function byScore(score: unknown): Decided | null {
  const given = score as Partial<Record<PairSide, unknown>> | null | undefined;
  if (!given || typeof given.creator !== 'number' || typeof given.cohost !== 'number' || !Number.isFinite(given.creator) || !Number.isFinite(given.cohost)) return null;
  const kept = { creator: given.creator, cohost: given.cohost };
  if (kept.creator === kept.cohost) return { winner: 'draw', score: kept, why: `A draw, ${kept.creator} each.` };
  return { winner: kept.creator > kept.cohost ? 'creator' : 'cohost', score: kept, why: `Won ${Math.max(kept.creator, kept.cohost)} to ${Math.min(kept.creator, kept.cohost)}.` };
}

/**
 * One session's game as a row of the record, from the last game line of its events. Null when there is
 * nothing to put on the record: a test session, no game, or a game that never finished.
 */
export function rowOf(input: RowInput): PairRow | null {
  const { entry } = input;
  if (input.test || !entry || typeof entry !== 'object' || entry.phase !== 'finished') return null;
  const format = typeof entry.format === 'string' && entry.format ? entry.format : input.format;
  const title = (input.title || (typeof entry.title === 'string' ? entry.title : '') || input.deckId || format || 'A game').slice(0, 120);
  const base = { sessionId: input.sessionId, at: input.at, deckId: input.deckId, title, format };
  if (format === 'blind-ranking') return { ...base, winner: 'none', why: 'A blind ranking has no winner.' };
  if (format === 'blind-auction') {
    const paid = mostPaid(entry.lineups);
    const more = paid ? { paid } : {};
    if (entry.verdict === 'conceded') return { ...base, winner: 'creator', why: 'The cohost conceded it at the end.', ...more };
    if (entry.verdict === 'claimed') return { ...base, winner: 'none', claim: 'cohost', why: 'The cohost called it for itself at the end and nobody agreed, so it is disputed.', ...more };
    return { ...base, winner: 'none', why: 'Nobody called it at the end.', ...more };
  }
  const decided = byTally(entry.tally) ?? byScore(entry.score);
  if (decided) return { ...base, ...decided };
  return { ...base, winner: 'none', why: 'The recording does not say who won.' };
}

/** Whether the creator can rule on this game: only one the recording itself left with no winner, and never a blind ranking. */
export const canBeRuledOn = (row: PairRow): boolean => row.format !== 'blind-ranking' && (row.recorded ?? row).winner === 'none';

/** A game as the creator ruled it. What the recording said is kept beside the ruling. */
export function ruled(row: PairRow, ruling: PairRuling): PairRow {
  const said = unruled(row);
  const { claim: _claim, ...rest } = said;
  return { ...rest, winner: ruling, why: 'Ruled on afterwards.', settledBy: 'joel', recorded: { winner: said.winner, ...(said.claim ? { claim: said.claim } : {}), why: said.why } };
}

/** A game as the recording left it, with any ruling taken back. */
export function unruled(row: PairRow): PairRow {
  if (!row.recorded) return row;
  const { settledBy: _by, recorded, claim: _claim, ...rest } = row;
  return { ...rest, winner: recorded.winner, ...(recorded.claim ? { claim: recorded.claim } : {}), why: recorded.why };
}

/** The score between them. Only games with a result count; a disputed one is counted apart. */
export function tally(rows: readonly PairRow[]): PairTally {
  const out: PairTally = { creator: 0, cohost: 0, draws: 0, disputed: 0, games: 0, streak: null, last: null };
  let running = true;
  for (const row of newestFirst(rows)) {
    if (row.winner === 'none') {
      if (row.claim) out.disputed += 1;
      continue;
    }
    out.games += 1;
    out.last ??= row;
    if (row.winner === 'draw') {
      out.draws += 1;
      running = false;
      continue;
    }
    out[row.winner] += 1;
    if (!running) continue;
    if (!out.streak) out.streak = { who: row.winner, n: 1 };
    else if (out.streak.who === row.winner) out.streak.n += 1;
    else running = false;
  }
  return out;
}

const leaderOf = (score: PairTally): PairSide | null => (score.creator === score.cohost ? null : score.creator > score.cohost ? 'creator' : 'cohost');

/** How a game ended, in a few words, or '' for one with nothing to say (left open, or no winner by its nature). */
export function resultSaid(row: PairRow, names: PairNames): string {
  if (row.winner === 'none') return row.claim ? `${names.cohost} called it a win and ${names.creator} has not agreed` : '';
  const score = row.score;
  if (row.winner === 'draw') return score ? `a draw, ${score.creator}-${score.cohost}` : 'a draw';
  const name = names[row.winner];
  if (row.settledBy) return `${name} won, ruled on afterwards`;
  if (!score) return `${name} won`;
  return score.creator === score.cohost ? `${name} won on the tiebreak after ${score.creator}-${score.cohost}` : `${name} won ${Math.max(score.creator, score.cohost)}-${Math.min(score.creator, score.cohost)}`;
}

/**
 * Facts worth bringing up, the newest first, each with the session it is from: the most each has paid
 * for one thing, the widest margin a game was won by, and how it went the last time on each deck. Made
 * from the rows alone (one row is one session), so no model writes a receipt.
 */
export function receiptsOf(rows: readonly PairRow[], names: PairNames): PairReceipt[] {
  const latest = newestFirst(rows);
  const found: { row: PairRow; text: string }[] = [];
  for (const side of SIDES) {
    let most: { row: PairRow; item: string; price: number } | null = null;
    for (const row of latest) {
      const paid = row.paid?.[side];
      if (paid && (!most || paid.price > most.price)) most = { row, ...paid };
    }
    if (most) found.push({ row: most.row, text: `The most ${names[side]} has paid for one thing: $${most.price} for ${most.item}, in ${most.row.title}.` });
  }
  let widest: { row: PairRow; by: number } | null = null;
  for (const row of latest) {
    if (!row.score || (row.winner !== 'creator' && row.winner !== 'cohost')) continue;
    const by = Math.abs(row.score.creator - row.score.cohost);
    if (by > 0 && (!widest || by > widest.by)) widest = { row, by };
  }
  if (widest) {
    const { row } = widest;
    found.push({ row, text: `The biggest win so far: ${names[row.winner as PairSide]} ${Math.max(row.score!.creator, row.score!.cohost)}-${Math.min(row.score!.creator, row.score!.cohost)} at ${row.title}.` });
  }
  const decks = new Set<string>();
  for (const row of latest) {
    if (!row.deckId || decks.has(row.deckId)) continue;
    decks.add(row.deckId);
    const said = resultSaid(row, names);
    if (said) found.push({ row, text: `Last time on ${row.title}: ${said}.` });
  }
  return found
    .sort((a, b) => when(b.row) - when(a.row) || b.row.sessionId.localeCompare(a.row.sessionId))
    .slice(0, RECEIPTS_KEPT)
    .map(({ row, text }) => ({ text, sessionId: row.sessionId, day: row.sessionId.slice(0, 10) }));
}

/** The record as everything reads it, from its rows and what the creator keeps beside them. */
export function factsOf(rows: readonly PairRow[], more: { stake?: PairStake | null; canon?: readonly CanonLine[]; names?: PairNames } = {}): PairFacts {
  const latest = newestFirst(rows);
  return {
    rows: latest,
    score: tally(latest),
    receipts: more.names ? receiptsOf(latest, more.names) : [],
    stake: more.stake ?? null,
    canon: [...(more.canon ?? [])],
    ...(more.names ? { names: more.names } : {}),
  };
}

/**
 * The record as it stood at a moment: only games recorded at or before it (with `before`, only earlier
 * ones). A Short's opening card is made from this, as of its own session, so what it says never changes
 * when later games are played. The stake and the kept lines are today's and are left out.
 */
export function factsAsOf(rows: readonly PairRow[], atIso: string, opts: { before?: boolean; names?: PairNames } = {}): PairFacts {
  const at = Date.parse(atIso);
  const then = Number.isFinite(at) ? rows.filter((row) => (opts.before ? when(row) < at : when(row) <= at)) : [];
  return factsOf(then, opts.names ? { names: opts.names } : {});
}

/** The score in one clause: "Gremlin has won 4 and Joel 2, with 1 draw". With `you`, said to the cohost. */
function scoreSaid(score: PairTally, names: PairNames, you: boolean): string {
  const draws = score.draws ? `, with ${count(score.draws, 'draw')}` : '';
  const lead = leaderOf(score);
  if (!lead) {
    if (score.creator === 0) return `${you ? `neither you nor ${names.creator}` : 'neither'} has a win yet${draws}`;
    return `${you ? 'you are' : 'they are'} level at ${count(score.creator, 'win')} each${draws}`;
  }
  const said = (side: PairSide) => (you && side === 'cohost' ? 'you' : names[side]);
  const behind = score[other(lead)];
  return `${said(lead)} ${you && lead === 'cohost' ? 'have' : 'has'} won ${score[lead]} and ${said(other(lead))} ${behind === 0 ? 'none' : behind}${draws}`;
}

/** The sentences that fit the size, in the order given. When they do not all fit, the lowest rank is kept first. */
function fitted(parts: { text: string; rank: number }[], most: number): string {
  const kept = new Set<number>();
  let size = 0;
  for (const i of parts.map((_, index) => index).sort((a, b) => parts[a]!.rank - parts[b]!.rank)) {
    const add = parts[i]!.text.length + (kept.size ? 1 : 0);
    if (size + add > most) continue;
    kept.add(i);
    size += add;
  }
  return parts
    .filter((_, i) => kept.has(i))
    .map((part) => part.text)
    .join(' ');
}

const ended = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

function cohostBlock(facts: PairFacts, names: PairNames): string {
  const { score } = facts;
  const parts: { text: string; rank: number }[] = [];
  parts.push({ rank: 0, text: score.games ? `Your record against ${names.creator}, from the recordings only: ${scoreSaid(score, names, true)}.` : `No recorded game between you and ${names.creator} has a settled winner yet.` });
  if (score.streak && score.streak.n >= 2) parts.push({ rank: 3, text: `${score.streak.who === 'cohost' ? 'You have' : `${names.creator} has`} won the last ${score.streak.n}.` });
  if (score.disputed) {
    const one = score.disputed === 1;
    parts.push({ rank: 2, text: `${count(score.disputed, score.games ? 'more game' : 'game')} ${one ? 'is' : 'are'} still disputed: you called ${one ? 'it' : 'them'} yours and ${names.creator} has not agreed.` });
  }
  if (facts.stake) parts.push({ rank: 4, text: ended(`On the line right now: ${facts.stake.text}`) });
  if (facts.canon[0]) parts.push({ rank: 5, text: ended(`Kept between you two: ${facts.canon[0].text}`) });
  parts.push({ rank: 1, text: 'This is the true record: never say a score, a win or a streak that is not in it.' });
  return fitted(parts, PAIR_CHARS.cohost);
}

function captionBlock(facts: PairFacts, names: PairNames): string {
  const { score } = facts;
  const parts: { text: string; rank: number }[] = [];
  if (score.games) {
    const said = scoreSaid(score, names, false);
    parts.push({ rank: 0, text: `${names.creator} and ${names.cohost}, from ${count(score.games, 'recorded game')}: ${said}.` });
  } else parts.push({ rank: 0, text: `No recorded game between ${names.creator} and ${names.cohost} has a settled winner yet.` });
  if (score.streak && score.streak.n >= 2) parts.push({ rank: 1, text: `${names[score.streak.who]} has won the last ${score.streak.n}.` });
  if (score.disputed) {
    const one = score.disputed === 1;
    parts.push({ rank: 2, text: `${count(score.disputed, score.games ? 'more game' : 'game')} ${one ? 'is' : 'are'} disputed: ${names.cohost} called ${one ? 'it' : 'them'} a win and ${names.creator} has not agreed.` });
  }
  return fitted(parts, PAIR_CHARS.caption);
}

/** One short true line, or '' when fewer games count than asked for or nothing fits the size. */
function shortLine(facts: PairFacts, names: PairNames | undefined, most: number, atLeast: number): string {
  const { score } = facts;
  if (!names || score.games < Math.max(1, atLeast)) return '';
  const tries: string[] = [];
  if (score.streak && score.streak.n >= RUN_WORTH_SHOWING) tries.push(`${names[score.streak.who]} is on a ${score.streak.n} game run`);
  const lead = leaderOf(score);
  if (lead) {
    const said = `${score[lead]}-${score[other(lead)]}`;
    tries.push(`${names[lead]} leads ${said}`, `${names[lead]} ${said}`);
  } else if (score.creator === 0) tries.push(`All square after ${count(score.games, 'game')}`);
  else tries.push(`Tied ${score.creator}-${score.cohost}`);
  return tries.find((one) => one.length <= most) ?? '';
}

/**
 * The record in words: for the cohost (said to it as "you", at most 400 characters), for a caption (at
 * most 400), or for the screen (one line of at most 40: "Gremlin leads 4-2", "Tied 3-3", "Joel is on a 3
 * game run"). '' when no game counts and none is disputed, and when there are no names to say it with.
 */
export function pairBlock(facts: PairFacts, opts: { for: 'cohost' | 'caption' | 'screen'; names?: PairNames }): string {
  const names = opts.names ?? facts.names;
  if (!names || (facts.score.games === 0 && facts.score.disputed === 0)) return '';
  if (opts.for === 'screen') return shortLine(facts, names, PAIR_CHARS.screen, 1);
  return opts.for === 'cohost' ? cohostBlock(facts, names) : captionBlock(facts, names);
}

/** The line for a Short's opening card, at most 30 characters. '' when fewer than two games count. */
export function stakeLine(facts: PairFacts, names: PairNames | undefined = facts.names): string {
  return shortLine(facts, names, PAIR_CHARS.stake, 2);
}

/** The record in one plain line for a printed sheet: the score, or that nothing has been recorded. */
export function recordLine(facts: PairFacts, names: PairNames | undefined = facts.names): string {
  if (!facts.rows.length) return NO_GAMES;
  const { score } = facts;
  const from = `from ${count(facts.rows.length, 'recorded game')}`;
  if (!score.games && !score.disputed) return `No game with a winner yet (${from}).`;
  const called = names ?? { creator: 'The creator', cohost: 'The cohost' };
  const first: PairSide = score.creator >= score.cohost ? 'creator' : 'cohost';
  const parts = [`${called[first]} ${score[first]}`, `${called[other(first)]} ${score[other(first)]}`];
  if (score.draws) parts.push(count(score.draws, 'draw'));
  if (score.disputed) parts.push(`${score.disputed} disputed`);
  return `${parts.join(', ')} (${from}).`;
}

// ---------- Checking what a text says about the two of them ----------

/** Something a text says about the record that the record does not hold. */
export interface PairClaim {
  kind: 'score' | 'win' | 'lead' | 'streak';
  /** The words that say it. */
  text: string;
  /** What the record says instead. */
  why: string;
}

const WORDS: Record<string, number> = { zero: 0, nil: 0, nothing: 0, no: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const N = '\\d{1,2}|zero|nil|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve';
const numberOf = (said: string): number => (/^\d+$/.test(said) ? Number(said) : (WORDS[said.toLowerCase()] ?? NaN));

/** A number that is a length of time, an amount or a count of something else: not a score. */
const UNIT = /^\s?(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|yrs?|am|pm|times|percent|dollars?|bucks|feet|ft|inch(?:es)?|lbs?|kg|km|miles?|mph|guesses|questions|items|picks|people|players)\b/i;
/** Two numbers with a dash that are a saying, not a score. */
const SAYINGS = new Set(['50-50', '24-7', '9-5']);

/** What may stand between a name and what is said of it for the name to be the one it is said of. */
const BETWEEN = /^(?:\s+(?:has|have|had|is|are|was|were|still|now|already|currently|just|really|actually|finally|only|also|officially|somehow|easily|comfortably|narrowly|not|never|on|a|an|the))*\s*$/i;
/** The same for a run of games, where a verb may stand between too: "Joel has lost 3 in a row" is about Joel. */
const BETWEEN_OR_VERB = /^(?:\s+(?:has|have|had|is|are|was|were|still|now|already|currently|just|really|actually|finally|only|also|officially|somehow|easily|comfortably|narrowly|not|never|on|a|an|the|won|lost|taken|took|dropped|got))*\s*$/i;

/** Which of the two a claim at `before` is about: the name right in front of it, or null when that cannot be told. */
function sideNamed(text: string, before: number, names: PairNames | undefined, between = BETWEEN): PairSide | null {
  if (!names) return null;
  const head = text.slice(0, before);
  let found: { side: PairSide; end: number } | null = null;
  for (const side of SIDES) {
    const name = names[side].trim();
    if (!name) continue;
    const named = new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:'s)?(?![\\p{L}\\p{N}])`, 'giu');
    for (const match of head.matchAll(named)) {
      const end = (match.index ?? 0) + match[0].length;
      if (!found || end > found.end) found = { side, end };
    }
  }
  return found && between.test(head.slice(found.end)) ? found.side : null;
}

const SCORE_CUE = '(?:leads?|leading|up|ahead|won|wins?|winning|beats?|beating|down|trails?|trailing|behind|at|is|now|record|score|series)';
const SCORE = new RegExp(`(?:\\b(?<cue>${SCORE_CUE})\\s+(?:it\\s+)?)?(?<![\\p{L}\\p{N}$£€#.,:/-])(?<a>${N})(?<sep>\\s?[-–—]\\s?|\\s+to\\s+)(?<b>${N}|nothing)(?![\\p{L}\\p{N}%:/-]|[.,]\\d)`, 'giu');
const LEADS = /\b(?:leads?|leading|(?:in|takes?|took|has|have|holds?|keeps?) the lead|(?:is|are|'s|stays?|still|pulls?|pulled|goes|went|moves?|moved) ahead|(?:is|are|'s) up(?= (?:\d|by\b))|out in front)\b(?!\s+(?:to|into|the way|with|off|on|up to|singer|role|actor|vocals)\b)/giu;
const TRAILS = /\b(?:trails?|trailing|(?:is|are|'s|falls?|fell|still) behind|(?:is|are|'s) down(?= (?:\d|by\b)))\b/giu;
const TIED = /(?<![\p{L}-])(?:tied|all square|level at|dead level|all level|dead even|even at|all even|neck and neck|deadlocked)(?![\p{L}-])(?!\s+(?:up|to|down|in)\b)/giu;
const IN_A_ROW = new RegExp(
  `(?<![\\p{L}\\p{N}$£€#.,:/-])(?<n>${N})(?:-|\\s+)(?:(?:wins?|games?|victories|losses|defeats)\\s+)?(?:in a row|straight|on the bounce|on the trot)\\b` +
    `|(?<![\\p{L}\\p{N}$£€#.,:/-])(?<m>${N})[- ]game\\s+(?:(?:win(?:ning)?|unbeaten|losing)\\s+)?(?:run|streak|tear)\\b` +
    `|\\bback[- ]to[- ]back\\b|\\b(?:win(?:ning)?|unbeaten|hot|losing) (?:streak|run)\\b`,
  'giu',
);
const LAST = new RegExp(`\\b(?<verb>won|wins|win|taken|took|takes|take|claimed|got|lost|loses|lose|dropped)\\s+(?:the\\s+|his\\s+|her\\s+|their\\s+|its\\s+)?(?:last|past|previous)\\s+(?<n>${N}|game|time|round|match|meeting)\\b`, 'giu');
const WINS = new RegExp(
  `(?<![\\p{L}\\p{N}$£€#.,:/-])(?<n>${N}|no)\\s+(?:wins?|victor(?:y|ies))\\b(?!\\s+(?:in a row|straight|on the))` +
    `|\\b(?:won|wins)\\s+(?<m>${N})\\b(?!\\s?[-–—]|\\s+(?:to|of|out of|in a row|straight|on the|back|games? in a row|games? straight)\\b)`,
  'giu',
);
const NEVER_LOST = /\b(?:undefeated|unbeaten|(?:has|have)(?:n't| not| never) lost|never loses|never lost|perfect record|clean sweep|flawless record)\b/giu;
const NEVER_WON = /\b(?:winless|(?:has|have)(?:n't| not| never) (?:won|beaten)|never wins|never won|never beats|never beaten|(?:still )?can(?:'t|not) beat|yet to (?:win|beat))\b/giu;
const LOSING = /\b(?:lost|loses|losing|dropped|drops|losses|defeats)\b/i;

/**
 * What a text claims about the record that the record does not hold: a score, a win, a lead or a streak.
 * Used on anything a model wrote before it is shown (a caption, a title, a card line), and on a line
 * built elsewhere from the record. An empty answer means nothing false was found.
 *
 * It reads for the usual ways such a thing is said and gives the text the benefit of the doubt where it
 * cannot tell who is meant: "leads" with no name in front of it holds as long as somebody leads. A score
 * holds when it is the score between them or the score some recorded game ended on. "Took the last one"
 * holds when that one won the latest game that counts. A line about a rematch means the last game on its
 * own deck: give the deck (`deckId`) and that game counts as the last one too; a line that says
 * "rematch" without a deck given holds when that one won the latest game on some deck. Two numbers that
 * are plainly not a score ("9-5", "3 to 5 minutes") are left alone.
 */
export function checkPairClaims(text: string, facts: PairFacts, names: PairNames | undefined = facts.names, opts: { deckId?: string } = {}): PairClaim[] {
  const said = text.replace(/[’‘]/g, "'");
  const score = facts.score;
  const out: PairClaim[] = [];
  const called = (side: PairSide) => names?.[side] ?? (side === 'creator' ? 'the creator' : 'the cohost');
  const record = score.games ? `the record is ${called('creator')} ${score.creator}, ${called('cohost')} ${score.cohost}` : 'no game on the record counts yet';
  const claim = (kind: PairClaim['kind'], words: string, why: string) => {
    const clean = words.trim();
    if (!out.some((one) => one.kind === kind && one.text === clean)) out.push({ kind, text: clean, why });
  };
  const lead = leaderOf(score);
  const tied = score.games > 0 && !lead;

  // A score: the one between them, or one a recorded game ended on.
  const pairKey = (a: number, b: number) => `${Math.max(a, b)}-${Math.min(a, b)}`;
  const held = new Set<string>();
  if (score.games) held.add(pairKey(score.creator, score.cohost));
  for (const row of facts.rows) if (row.score) held.add(pairKey(row.score.creator, row.score.cohost));
  for (const match of said.matchAll(SCORE)) {
    const { cue, a, sep, b } = match.groups as { cue?: string; a: string; sep: string; b: string };
    const dash = !/to/i.test(sep);
    const digits = /^\d/.test(a) && /^\d/.test(b);
    const toNil = /^(?:nil|zero|nothing)$/i.test(b);
    // (Two numbers in words, or with "to" between them, are a score only after a word that makes them one.)
    if (!cue && !(dash && (digits || toNil))) continue;
    if (UNIT.test(said.slice((match.index ?? 0) + match[0].length))) continue;
    const x = numberOf(a);
    const y = numberOf(b);
    if (dash && digits && SAYINGS.has(`${x}-${y}`)) continue;
    if (held.has(pairKey(x, y))) continue;
    claim('score', `${a}${sep}${b}`, `No score of ${x}-${y} is on the record: ${record}.`);
  }

  // A lead, being behind, and being level.
  const leadSaid = lead ? `${called(lead)} leads ${score[lead]}-${score[other(lead)]}` : tied ? `it is level at ${score.creator}-${score.cohost}` : 'no game on the record counts yet';
  for (const match of said.matchAll(LEADS)) {
    const who = sideNamed(said, match.index ?? 0, names);
    if (!lead) claim('lead', match[0], `Nobody leads: ${leadSaid}.`);
    else if (who && who !== lead) claim('lead', match[0], `${called(who)} does not lead: ${leadSaid}.`);
  }
  for (const match of said.matchAll(TRAILS)) {
    const who = sideNamed(said, match.index ?? 0, names);
    if (!lead) claim('lead', match[0], `Nobody is behind: ${leadSaid}.`);
    else if (who && who === lead) claim('lead', match[0], `${called(who)} is not behind: ${leadSaid}.`);
  }
  for (const match of said.matchAll(TIED)) if (!tied) claim('lead', match[0], `It is not level: ${leadSaid}.`);

  // Wins in a row.
  const streak = score.streak;
  const streakSaid = streak ? `${called(streak.who)} has won the last ${streak.n}` : 'nobody is on a run of wins';
  for (const match of said.matchAll(IN_A_ROW)) {
    const at = match.index ?? 0;
    const given = match.groups?.n ?? match.groups?.m;
    const need = given ? numberOf(given) : 2;
    const named = sideNamed(said, at, names, BETWEEN_OR_VERB);
    const losing = LOSING.test(`${said.slice(Math.max(0, at - 40), at)} ${match[0]}`);
    const who = named ? (losing ? other(named) : named) : null;
    if (!streak || streak.n < need || (who && streak.who !== who)) claim('streak', match[0], `The record does not hold that: ${streakSaid}.`);
  }

  // The last game, or the last few.
  const winners = newestFirst(facts.rows).filter((row) => row.winner !== 'none');
  const lastOnADeck = new Map<string, PairWinner>();
  for (const row of winners) if (row.deckId && !lastOnADeck.has(row.deckId)) lastOnADeck.set(row.deckId, row.winner);
  const wonTheLast = (who: PairSide) => {
    if (winners[0]?.winner === who) return true;
    if (opts.deckId) return lastOnADeck.get(opts.deckId) === who;
    return /\brematch\b/i.test(said) && [...lastOnADeck.values()].includes(who);
  };
  for (const match of said.matchAll(LAST)) {
    const at = match.index ?? 0;
    const { verb, n } = match.groups as { verb: string; n: string };
    if (/^\d|^(?:zero|nil|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)$/i.test(n) && UNIT.test(said.slice(at + match[0].length))) continue;
    const need = Number.isFinite(numberOf(n)) ? numberOf(n) : 1;
    const named = sideNamed(said, at, names);
    const who = named ? (/^(?:lost|loses|lose|dropped)$/i.test(verb) ? other(named) : named) : null;
    if (need <= 1) {
      const holds = who ? wonTheLast(who) : winners.some((row) => row.winner !== 'draw');
      if (!holds) claim('win', match[0], who ? `${called(who)} did not win the last game${opts.deckId ? ', or the last one on that deck' : ''}.` : 'No recorded game has a winner yet.');
    } else if (!streak || streak.n < need || (who && streak.who !== who)) claim('streak', match[0], `The record does not hold that: ${streakSaid}.`);
  }

  // How many each has won.
  for (const match of said.matchAll(WINS)) {
    const given = match.groups?.n ?? match.groups?.m ?? '';
    // ("No one wins" is not a count of wins.)
    if (match.groups?.n && /^one$/i.test(given) && /wins$/i.test(match[0])) continue;
    // ("Won 5 bucks" is not five wins.)
    if (match.groups?.m && UNIT.test(said.slice((match.index ?? 0) + match[0].length))) continue;
    const wins = numberOf(given);
    const who = sideNamed(said, match.index ?? 0, names);
    const holds = who ? score[who] === wins : score.creator === wins || score.cohost === wins;
    if (!holds) claim('win', match[0], `Not ${count(wins, 'win')}: ${record}.`);
  }
  for (const match of said.matchAll(NEVER_LOST)) {
    const who = sideNamed(said, match.index ?? 0, names);
    const holds = who ? score[who] > 0 && score[other(who)] === 0 : score.games > 0 && (score.creator === 0) !== (score.cohost === 0);
    if (!holds) claim('win', match[0], `Nobody is unbeaten: ${record}.`);
  }
  for (const match of said.matchAll(NEVER_WON)) {
    const who = sideNamed(said, match.index ?? 0, names);
    const holds = score.games > 0 && (who ? score[who] === 0 : score.creator === 0 || score.cohost === 0);
    if (!holds) claim('win', match[0], who && score[who] > 0 ? `${called(who)} has won ${score[who]}: ${record}.` : `The record does not hold that: ${record}.`);
  }
  return out;
}
