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
 * - a blind auction (a lineup or a draft) has no score. When its category is open and a reader runs it,
 *   the cohost calls it at the end (blind-auction.ts endBuildOff, `verdict`). "conceded" is the creator's
 *   win. "claimed" is the cohost's own call for itself, so it counts for nobody and is kept as disputed
 *   until the creator rules on it. Left open counts for nobody;
 * - a mystery draft (the category a secret) and an auction the cohost reads out itself write no call
 *   into the recording today, so they count for nobody until the creator rules on them;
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

/**
 * What each is called in a text: the creator's name and the cohost's. The creator's is '' when no real
 * name is known (nobody typed one and YAPPED_CREATOR is not set): then no line for the screen, a Short or
 * a caption is made, and the cohost is told its record against "them".
 */
export interface PairNames {
  creator: string;
  cohost: string;
}

/** What to tell the creator when his name is not known. */
export const NAME_NEEDED = 'Your name is not set, so no score line is made for the screen, a Short or a caption. Set YAPPED_CREATOR to your name in .env.';

/**
 * A name as it was typed, or '' for what is not one. A session with no name typed carries the channel's
 * placeholder ("Me"), and "me", "creator" and "you" are not names (the rule the live session uses).
 */
export function nameOf(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[^\p{L}\p{N} '-]/gu, '')
    .trim()
    .slice(0, 24)
    .trim()
    .replace(/^(?:me|creator|you)$/i, '');
}

/** The day a moment falls on for the creator (YYYY-MM-DD): in this computer's time zone unless one is given. */
export function pairDay(atIso: string, timeZone?: string): string {
  const at = Date.parse(atIso);
  if (!Number.isFinite(at)) return atIso.slice(0, 10);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(at));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** One recorded game on the record. */
export interface PairRow {
  sessionId: string;
  /** When the session began (ISO, in UTC, from the session id). */
  at: string;
  deckId: string;
  title: string;
  format: string;
  /** 'none': it counts for nobody (left open, disputed, or a game with no winner). */
  winner: PairWinner;
  /** The cohost called it for itself at the end: disputed until the creator rules on it. */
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
  /** The creator's name as that session had it, when it had a real one. */
  creatorName?: string;
}

/**
 * A row with its fields in the one order they are always kept in. Every row goes through here (made from
 * a recording, ruled on, a ruling taken back, read from the file), so the same row is the same text when
 * it is stored and a rebuild that finds nothing new writes nothing.
 */
export function rowInOrder(row: PairRow): PairRow {
  return {
    sessionId: row.sessionId,
    at: row.at,
    deckId: row.deckId,
    title: row.title,
    format: row.format,
    winner: row.winner,
    ...(row.claim ? { claim: row.claim } : {}),
    ...(row.score ? { score: { creator: row.score.creator, cohost: row.score.cohost } } : {}),
    why: row.why,
    ...(row.settledBy && row.recorded ? { settledBy: row.settledBy, recorded: { winner: row.recorded.winner, ...(row.recorded.claim ? { claim: row.recorded.claim } : {}), why: row.recorded.why } } : {}),
    ...(row.paid?.creator || row.paid?.cohost ? { paid: { ...(row.paid.creator ? { creator: row.paid.creator } : {}), ...(row.paid.cohost ? { cohost: row.paid.cohost } : {}) } } : {}),
    ...(row.creatorName ? { creatorName: row.creatorName } : {}),
  };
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
  /** The creator's name as the session's own info has it. */
  creator?: string;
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
  /** The day of that session for the creator (YYYY-MM-DD), in his own time zone, not the id's UTC date. */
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
  const creatorName = nameOf(input.creator);
  const base = { sessionId: input.sessionId, at: input.at, deckId: input.deckId, title, format, ...(creatorName ? { creatorName } : {}) };
  if (format === 'blind-ranking') return rowInOrder({ ...base, winner: 'none', why: 'A blind ranking has no winner.' });
  if (format === 'blind-auction') {
    const paid = mostPaid(entry.lineups);
    const more = paid ? { paid } : {};
    if (entry.verdict === 'conceded') return rowInOrder({ ...base, winner: 'creator', why: 'The cohost conceded it at the end.', ...more });
    // (What the creator answered is not in the recording: all it says is that the cohost was given the line that it won.)
    if (entry.verdict === 'claimed') return rowInOrder({ ...base, winner: 'none', claim: 'cohost', why: 'The cohost called it for itself at the end. It counts for nobody until it is ruled on.', ...more });
    if (entry.verdict === 'open') return rowInOrder({ ...base, winner: 'none', why: 'Nobody called it at the end.', ...more });
    // (A mystery draft, and an auction the cohost reads out itself: the game writes no call for these.)
    return rowInOrder({ ...base, winner: 'none', why: 'The recording does not say how this one was called at the end.', ...more });
  }
  const decided = byTally(entry.tally) ?? byScore(entry.score);
  if (decided) return rowInOrder({ ...base, ...decided });
  return rowInOrder({ ...base, winner: 'none', why: 'The recording does not say who won.' });
}

/** Whether the creator can rule on this game: only one the recording itself left with no winner, and never a blind ranking. */
export const canBeRuledOn = (row: PairRow): boolean => row.format !== 'blind-ranking' && (row.recorded ?? row).winner === 'none';

/** A game as the creator ruled it. What the recording said is kept beside the ruling. */
export function ruled(row: PairRow, ruling: PairRuling): PairRow {
  const said = unruled(row);
  const { claim: _claim, ...rest } = said;
  return rowInOrder({ ...rest, winner: ruling, why: 'Ruled on afterwards.', settledBy: 'joel', recorded: { winner: said.winner, ...(said.claim ? { claim: said.claim } : {}), why: said.why } });
}

/** A game as the recording left it, with any ruling taken back. */
export function unruled(row: PairRow): PairRow {
  if (!row.recorded) return rowInOrder(row);
  const { settledBy: _by, recorded, claim: _claim, ...rest } = row;
  return rowInOrder({ ...rest, winner: recorded.winner, ...(recorded.claim ? { claim: recorded.claim } : {}), why: recorded.why });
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

/**
 * How a game ended, in a few words, or '' for one with nothing to say (left open, or no winner by its
 * nature). A claim is said as what the recording holds: the cohost called it, and nobody has ruled on it.
 */
export function resultSaid(row: PairRow, names: PairNames): string {
  if (row.winner === 'none') return row.claim ? `${names.cohost} called it a win and it has not been settled` : '';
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
 * from the rows alone (one row is one session), so no model writes a receipt. A fact that would have to
 * name the creator is left out while his name is not known. Each has the day of its session for the
 * creator: in this computer's time zone unless one is given.
 */
export function receiptsOf(rows: readonly PairRow[], names: PairNames, timeZone?: string): PairReceipt[] {
  const latest = newestFirst(rows);
  const found: { row: PairRow; text: string }[] = [];
  const named = (side: PairSide) => !!names[side];
  for (const side of SIDES) {
    if (!named(side)) continue;
    let most: { row: PairRow; item: string; price: number } | null = null;
    for (const row of latest) {
      const paid = row.paid?.[side];
      if (paid && (!most || paid.price > most.price)) most = { row, ...paid };
    }
    if (most) found.push({ row: most.row, text: `The most ${names[side]} has paid for one thing: $${most.price} for ${most.item}, in ${most.row.title}.` });
  }
  let widest: { row: PairRow; by: number } | null = null;
  for (const row of latest) {
    if (!row.score || (row.winner !== 'creator' && row.winner !== 'cohost') || !named(row.winner)) continue;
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
    if ((row.winner === 'creator' || row.winner === 'cohost') && !named(row.winner)) continue;
    const said = resultSaid(row, names);
    if (said) found.push({ row, text: `Last time on ${row.title}: ${said}.` });
  }
  return found
    .sort((a, b) => when(b.row) - when(a.row) || b.row.sessionId.localeCompare(a.row.sessionId))
    .slice(0, RECEIPTS_KEPT)
    .map(({ row, text }) => ({ text, sessionId: row.sessionId, day: pairDay(row.at, timeZone) }));
}

/** The record as everything reads it, from its rows and what the creator keeps beside them. */
export function factsOf(rows: readonly PairRow[], more: { stake?: PairStake | null; canon?: readonly CanonLine[]; names?: PairNames; timeZone?: string } = {}): PairFacts {
  const latest = newestFirst(rows);
  return {
    rows: latest,
    score: tally(latest),
    receipts: more.names ? receiptsOf(latest, more.names, more.timeZone) : [],
    stake: more.stake ?? null,
    canon: [...(more.canon ?? [])],
    ...(more.names ? { names: more.names } : {}),
  };
}

/**
 * The record as it stood at a moment: only the games of sessions that began before it. A row's time is
 * when its session began, and at that moment its own game had not been played, so the session that began
 * at the moment asked about is not in it. A Short's opening card is made from this, as of its own
 * session: it says the score going into the game the viewer is about to watch, never the result of that
 * game, and it never changes when later games are played. (`including` counts the session that began at
 * that very moment too: the score once its game was over.) The stake and the kept lines are today's and
 * are left out.
 */
export function factsAsOf(rows: readonly PairRow[], atIso: string, opts: { including?: boolean; names?: PairNames; timeZone?: string } = {}): PairFacts {
  const at = Date.parse(atIso);
  const then = Number.isFinite(at) ? rows.filter((row) => (opts.including ? when(row) <= at : when(row) < at)) : [];
  return factsOf(then, { ...(opts.names ? { names: opts.names } : {}), ...(opts.timeZone ? { timeZone: opts.timeZone } : {}) });
}

/**
 * The record going into one session, by its id: the games of the sessions that began before it, and
 * never its own. This is what a Short's opening card and caption are made from. A session id that is
 * not one gives an empty record, so nothing is said.
 */
export function factsBefore(rows: readonly PairRow[], sessionId: string, opts: { names?: PairNames; timeZone?: string } = {}): PairFacts {
  const id = /^(\d{4})-(\d\d)-(\d\d)-(\d\d)-(\d\d)-(\d\d)-/.exec(sessionId);
  const at = id ? `${id[1]}-${id[2]}-${id[3]}T${id[4]}:${id[5]}:${id[6]}Z` : '';
  return factsAsOf(rows.filter((row) => row.sessionId !== sessionId), at, opts);
}

/**
 * The score in one clause: "Gremlin has won 4 and Joel 2, with 1 draw". With `you`, said to the cohost,
 * and a creator whose name is not known is "they".
 */
function scoreSaid(score: PairTally, names: PairNames, you: boolean): string {
  const draws = score.draws ? `, with ${count(score.draws, 'draw')}` : '';
  const lead = leaderOf(score);
  if (!lead) {
    if (score.creator === 0) return `${you ? (names.creator ? `neither you nor ${names.creator}` : 'neither of you') : 'neither'} has a win yet${draws}`;
    return `${you ? 'you are' : 'they are'} level at ${count(score.creator, 'win')} each${draws}`;
  }
  const said = (side: PairSide) => (you && side === 'cohost' ? 'you' : names[side] || 'they');
  const many = (side: PairSide) => (you && side === 'cohost') || !names[side];
  const behind = score[other(lead)];
  return `${said(lead)} ${many(lead) ? 'have' : 'has'} won ${score[lead]} and ${said(other(lead))} ${behind === 0 ? 'none' : behind}${draws}`;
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

/** The record as the cohost is told it. With no name known for the creator it is told about "them", as the games' own cues do. */
function cohostBlock(facts: PairFacts, names: PairNames): string {
  const { score } = facts;
  const parts: { text: string; rank: number }[] = [];
  const them = names.creator || 'them';
  const theyHave = names.creator ? `${names.creator} has` : 'they have';
  parts.push({ rank: 0, text: score.games ? `Your record against ${them}, from the recordings only: ${scoreSaid(score, names, true)}.` : `No recorded game between you and ${them} has a settled winner yet.` });
  if (score.streak && score.streak.n >= 2) parts.push({ rank: 3, text: `${score.streak.who === 'cohost' ? 'You have' : names.creator ? `${names.creator} has` : 'They have'} won the last ${score.streak.n}.` });
  if (score.disputed) {
    const one = score.disputed === 1;
    parts.push({ rank: 2, text: `${count(score.disputed, score.games ? 'more game' : 'game')} ${one ? 'is' : 'are'} still disputed: you called ${one ? 'it' : 'them'} yours and ${theyHave} not ruled on ${one ? 'it' : 'them'}.` });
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
    parts.push({ rank: 2, text: `${count(score.disputed, score.games ? 'more game' : 'game')} ${one ? 'is' : 'are'} disputed: ${names.cohost} called ${one ? 'it a win and it has' : 'them wins and they have'} not been settled.` });
  }
  return fitted(parts, PAIR_CHARS.caption);
}

/** One short true line, or '' when fewer games count than asked for, a name is missing, or nothing fits the size. */
function shortLine(facts: PairFacts, names: PairNames | undefined, most: number, atLeast: number): string {
  const { score } = facts;
  if (!names?.creator || !names.cohost || score.games < Math.max(1, atLeast)) return '';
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
 * While the creator's name is not known the caption and the screen line are '' too, so whoever asked
 * keeps the words it had; the cohost is still told its record, against "them".
 */
export function pairBlock(facts: PairFacts, opts: { for: 'cohost' | 'caption' | 'screen'; names?: PairNames }): string {
  const names = opts.names ?? facts.names;
  if (!names || (facts.score.games === 0 && facts.score.disputed === 0)) return '';
  if (opts.for === 'screen') return shortLine(facts, names, PAIR_CHARS.screen, 1);
  if (opts.for === 'cohost') return cohostBlock(facts, names);
  return names.creator && names.cohost ? captionBlock(facts, names) : '';
}

/** The line for a Short's opening card, at most 30 characters. '' when fewer than two games count, or the creator's name is not known. */
export function stakeLine(facts: PairFacts, names: PairNames | undefined = facts.names): string {
  return shortLine(facts, names, PAIR_CHARS.stake, 2);
}

/**
 * The record in one plain line for the creator's own sheet: the score, or that nothing has been recorded.
 * It is his to read, so while his name is not known he is "You".
 */
export function recordLine(facts: PairFacts, names: PairNames | undefined = facts.names): string {
  if (!facts.rows.length) return NO_GAMES;
  const { score } = facts;
  const from = `from ${count(facts.rows.length, 'recorded game')}`;
  if (!score.games && !score.disputed) return `No game with a winner yet (${from}).`;
  const called = { creator: names ? names.creator || 'You' : 'The creator', cohost: names?.cohost || 'The cohost' };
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

const WORDS: Record<string, number> = { zero: 0, nil: 0, nothing: 0, none: 0, no: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const N = '\\d{1,2}|zero|nil|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve';
const numberOf = (said: string): number => (/^\d+$/.test(said) ? Number(said) : (WORDS[said.toLowerCase()] ?? NaN));

/** A number that is a length of time, an amount or a count of something else: not a score. */
const UNIT = /^\s?(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|yrs?|am|pm|times|percent|dollars?|bucks|feet|ft|inch(?:es)?|lbs?|kg|km|miles?|mph|guesses|questions|items|picks|people|players)\b/i;
/** After "won 5": what makes it five of something else. ("Won 5 times" is five wins, so times is not here.) */
const NOT_WINS = /^\s?(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|yrs?|am|pm|percent|dollars?|bucks|quid|pounds?|feet|ft|inch(?:es)?|lbs?|kg|km|miles?|mph|guesses|questions|items|things|picks|bids|points?|votes?|people|players|prizes?|awards?|medals?|trophies)\b/i;
/** Two numbers with a dash that are a saying, not a score. */
const SAYINGS = new Set(['50-50', '24-7', '9-5']);
/** In front of two numbers with a dash: they are a range to pick from ("rate these 1-10", "from 1-5"), not a score. */
const A_RANGE = /\b(?:rate[sd]?|rating|rank(?:s|ed|ing)?|from|top|scale|between|out of)(?:\s+[\p{L}\p{N}']+){0,3}\s*$/iu;

const AUX = 'has|have|had|is|are|was|were|still|now|already|currently|just|really|actually|finally|only|also|officially|somehow|easily|comfortably|narrowly|not|never|on|a|an|the';
/** A run of words that may stand between a name and what is said of it: `whole` is such a run, `tail` finds one at the end of a text. */
const run = (words: string) => ({ whole: new RegExp(`^(?:\\s+(?:${words}))*\\s*$`, 'i'), tail: new RegExp(`(?:\\s+(?:${words}))*\\s*$`, 'i') });
/** What may stand between a name and what is said of it for the name to be the one it is said of. */
const BETWEEN = run(AUX);
/** The same for a run of games, where a verb may stand between too: "Joel has lost 3 in a row" is about Joel. */
const BETWEEN_OR_VERB = run(`${AUX}|won|lost|taken|took|dropped|got`);

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Where the two are named in a text, in the order they come. A name counts whole, in any case, with or without "'s". */
function namedIn(text: string, names: PairNames | undefined): { side: PairSide; start: number; end: number }[] {
  const found: { side: PairSide; start: number; end: number }[] = [];
  for (const side of SIDES) {
    const name = names?.[side]?.trim();
    if (!name) continue;
    for (const match of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escaped(name)}(?:'s)?(?![\\p{L}\\p{N}])`, 'giu'))) found.push({ side, start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }
  return found.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Which of the two a claim at `before` is about: the name right in front of it, or null when that cannot be told. */
function sideNamed(text: string, before: number, names: PairNames | undefined, between = BETWEEN): PairSide | null {
  const head = text.slice(0, before);
  const last = namedIn(head, names).sort((a, b) => a.end - b.end).at(-1);
  return last && between.whole.test(head.slice(last.end)) ? last.side : null;
}

const ASKING = /^(?:who|whoever|whichever|which|whether|if)$/i;
const NOT_A_SUBJECT = /^(?:with|after|before|at|on|for|and|but|or|so|then|to|of|from|in|by|that|this|these|those|each|both|their|his|her|its|the|a|an|just|only|plus|than|as|when|while|because|since|until|though|yes|no|ok|okay|well)$/i;

/**
 * Who a claim that starts with its verb is about: one of the two; 'someone' when another word stands
 * where the name would ("AI leads", "he took the last one"), so it cannot be checked against either;
 * 'asked' for a question ("who leads?"); null when nothing stands there at all.
 */
type Subject = PairSide | 'someone' | 'asked' | null;
function subjectOf(text: string, before: number, names: PairNames | undefined, between = BETWEEN): Subject {
  const side = sideNamed(text, before, names, between);
  if (side) return side;
  const head = ` ${text.slice(0, before)}`.replace(between.tail, '');
  const word = /([\p{L}\p{N}][\p{L}\p{N}'-]*)$/u.exec(head)?.[1]?.replace(/'(?:s|re|ve|d|ll)$/i, '');
  if (!word) return null;
  if (ASKING.test(word)) return 'asked';
  return NOT_A_SUBJECT.test(word) ? null : 'someone';
}
const sideOnly = (subject: Subject): PairSide | null => (subject === 'creator' || subject === 'cohost' ? subject : null);

/** The sentence a claim at `before` is in, up to the claim. */
const sentenceTo = (text: string, before: number) => text.slice(0, before).split(/[.!?\n]/).pop() ?? '';

/** The one of the two named so far in the sentence, when only one is. */
function onlyNamed(text: string, before: number, names: PairNames | undefined): PairSide | null {
  const sides = new Set(namedIn(sentenceTo(text, before), names).map((one) => one.side));
  return sides.size === 1 ? [...sides][0]! : null;
}

// What stands between a name and a score, and what it says about who has the bigger number.
const WIN_WORD = /^(?:leads?|leading|up|ahead|winning|wins?|won|beats?|beating|beaten|takes?|took|taken|edges?|edged|tops?|topped|over)$/i;
const LOSE_WORD = /^(?:down|trails?|trailing|behind|lost|loses?|losing|dropped|drops|fell|falls)$/i;
const FILL_WORD = /^(?:has|have|had|is|are|was|were|be|been|s|re|still|now|already|currently|just|really|actually|finally|only|also|officially|somehow|easily|comfortably|narrowly|not|never|on|a|an|the|it|this|that|one|game|match|round|series|rivalry|record|score|lead|by|at|to|of|with|in|front|out|so|far|overall|goes|went|go|going|moves?|moved|makes?|made|sits?|stands?|stood|ends?|ended|finish(?:es|ed)?|final|and|vs|v|versus|against|we|they|both|all|its)$/i;
/** Something a score can be said of that is neither of the two: "it is 2-1", "the series stands at 2-1". */
const NEUTRAL_SUBJECT = /^(?:it|its|series|rivalry|record|score|we|they|both|all|that|this|game|match|round|one)$/i;
const wordsIn = (text: string) => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const wayOf = (words: string[]): 'win' | 'lose' | null => {
  for (let i = words.length - 1; i >= 0; i--) {
    if (WIN_WORD.test(words[i]!)) return 'win';
    if (LOSE_WORD.test(words[i]!)) return 'lose';
  }
  return null;
};
const tight = (words: string[]) => words.length <= 6 && words.every((word) => FILL_WORD.test(word) || WIN_WORD.test(word) || LOSE_WORD.test(word));

/**
 * Which of the two a score in a text says has the bigger number. `a` and `b` are the numbers as written,
 * from `start` to `end`.
 *
 * A side: the name in front of it ("Gremlin leads 2-1", "Gremlin 2-1", and the other one for "Gremlin
 * trails 2-1" and "Gremlin is 1-2"), the one doing the beating in "Gremlin beats Joel 2-1", or the name
 * right after it ("2-1 to Gremlin"). 'nobody': it is said of neither ("it is 2-1", "2-1 going into
 * tonight"). 'unclear': it is said of somebody the text does not name ("AI leads 2-1", "up 2-1", "he won
 * 3-1"), which cannot be checked.
 */
function creditOf(said: string, start: number, end: number, a: number, b: number, names: PairNames | undefined): PairSide | 'nobody' | 'unclear' {
  const sentence = sentenceTo(said, start);
  const found = namedIn(sentence, names);
  const last = found.at(-1);
  if (last) {
    const between = wordsIn(sentence.slice(last.end));
    if (tight(between)) {
      const how = wayOf(between);
      const first = found.at(-2);
      if (first && first.side !== last.side) {
        const joined = wordsIn(sentence.slice(first.end, last.start));
        if (tight(joined)) {
          const way = wayOf(joined);
          if (way) return way === 'win' ? first.side : last.side;
          // ("Joel vs Gremlin 2-1": each has the number in its own place.)
          if (!how) return a >= b ? first.side : last.side;
        }
      }
      if (how) return how === 'win' ? last.side : other(last.side);
      // ("Gremlin 2-1" and "Gremlin is 1-2": the first number is the one named.)
      return a >= b ? last.side : other(last.side);
    }
  }
  const after = said.slice(end);
  for (const side of SIDES) {
    const name = names?.[side]?.trim();
    if (name && new RegExp(`^\\s*(?:,\\s*)?(?:(?:to|for|in favou?r of)\\s+)?${escaped(name)}(?![\\p{L}\\p{N}])`, 'iu').test(after)) return side;
  }
  // No name it can be tied to. Reading back from the score: a word of winning or losing, or any other
  // word standing where a name would, means it is said of somebody; nothing but small words is nobody.
  const clause = wordsIn(sentence.split(/[,:;()"“”—–]/).pop() ?? '');
  let neutral = false;
  for (let i = clause.length - 1; i >= 0; i--) {
    const word = clause[i]!;
    if (WIN_WORD.test(word) || LOSE_WORD.test(word)) return 'unclear';
    if (!FILL_WORD.test(word)) return neutral ? 'nobody' : 'unclear';
    if (NEUTRAL_SUBJECT.test(word)) neutral = true;
  }
  return 'nobody';
}

const SCORE_CUE = '(?:leads?|leading|up|ahead|won|wins?|winning|beats?|beating|down|trails?|trailing|behind|at|is|now|record|score|series)';
const SCORE = new RegExp(`(?:\\b(?<cue>${SCORE_CUE})\\s+(?:it\\s+)?)?(?<![\\p{L}\\p{N}$£€#.,:/-])(?<a>${N})(?<sep>\\s?[-–—]\\s?|\\s+to\\s+)(?<b>${N}|nothing)(?![\\p{L}\\p{N}%:/-]|[.,]\\d)`, 'giu');
/** (Talk of one game, "is winning this one", is not a claim about the record.) */
const THIS_GAME = '(?!\\s+(?:this|that|the|it|his|her|their|its)\\b(?!\\s+(?:series|rivalry|record|whole)\\b))';
const LEADS = new RegExp(
  `\\b(?:leads?|leading|(?:in|takes?|took|has|have|holds?|keeps?) the lead|(?:is|are|'s|stays?|still|pulls?|pulled|goes|went|moves?|moved) ahead|(?:is|are|'s) up(?= (?:\\d|by\\b))|out in front` +
    `|(?:is|are|'s|keeps?|kept|still) (?:winning|beating)${THIS_GAME}|(?:won|wins) more|more wins)\\b(?!\\s+(?:to|into|the way|with|off|on|up to|singer|role|actor|vocals)\\b)`,
  'giu',
);
const TRAILS = new RegExp(`\\b(?:trails?|trailing|(?:is|are|'s|falls?|fell|still) behind|(?:is|are|'s) down(?= (?:\\d|by\\b))|(?:is|are|'s|keeps?|kept|still) losing${THIS_GAME}|(?:won|wins) fewer|fewer wins)\\b`, 'giu');
const TIED = /(?<![\p{L}-])(?:tied|all square|level at|dead level|all level|dead even|even at|all even|neck and neck|deadlocked)(?![\p{L}-])(?!\s+(?:up|to|down|in)\b)/giu;
const IN_A_ROW = new RegExp(
  `(?<![\\p{L}\\p{N}$£€#.,:/-])(?<n>${N})(?:-|\\s+)(?:(?:wins?|games?|victories|losses|defeats)\\s+)?(?:in a row|straight|on the bounce|on the trot)\\b` +
    `|(?<![\\p{L}\\p{N}$£€#.,:/-])(?<m>${N})[- ]game\\s+(?:(?:win(?:ning)?|unbeaten|losing)\\s+)?(?:run|streak|tear)\\b` +
    `|\\bback[- ]to[- ]back\\b|\\b(?:win(?:ning)?|unbeaten|hot|losing) (?:streak|run)\\b`,
  'giu',
);
const LAST = new RegExp(`\\b(?<verb>won|wins|win|taken|took|takes|take|claimed|got|lost|loses|lose|dropped)\\s+(?:the\\s+|his\\s+|her\\s+|their\\s+|its\\s+)?(?:last|past|previous)\\s+(?<n>${N}|game|time|round|match|meeting)\\b`, 'giu');
/** "Beat Joel last time": who won the latest game. */
const BEAT_LAST = /\b(?:beat|beats|beaten)\s+(?:[\p{L}'-]+\s+){0,2}?(?:in\s+)?(?:the\s+)?last\s+(?:time|game|one|round|match|meeting|week|night)\b/giu;
/** "Three of the last four": how many of the latest games one of them won. */
const OF_LAST = new RegExp(`(?<![\\p{L}\\p{N}$£€#.,:/-])(?<n>${N})\\s+(?:of|out of)\\s+(?:the\\s+|his\\s+|her\\s+|their\\s+|its\\s+)?(?:last|past|previous)\\s+(?<m>${N})\\b`, 'giu');
const WINS = new RegExp(
  `(?<![\\p{L}\\p{N}$£€#.,:/-])(?<n>${N}|no)\\s+(?:wins?|victor(?:y|ies))\\b(?!\\s+(?:in a row|straight|on the))` +
    `|\\b(?:won|wins)\\s+(?<m>${N})\\b(?!\\s?[-–—]|\\s+(?:to|of|out of|in a row|straight|on the|back|games? in a row|games? straight)\\b)`,
  'giu',
);
/** "Beaten Joel five times": a count of wins for the one doing the beating. */
const BEATEN_TIMES = new RegExp(`\\b(?:beat|beats|beaten)\\s+(?:[\\p{L}'-]+\\s+){0,2}?(?<n>${N})\\s+times\\b`, 'giu');
const NEVER_LOST = /\b(?:undefeated|unbeaten|(?:has|have)(?:n't| not| never) lost|never loses|never lost|perfect record|clean sweep|flawless record)\b/giu;
const NEVER_WON = /\b(?:winless|(?:has|have)(?:n't| not| never) (?:won|beaten)|never wins|never won|never beats|never beaten|(?:still )?can(?:'t|not) beat|yet to (?:win|beat))\b/giu;
/** (These say what somebody is, not what somebody did: the word in front of them need not be who.) */
const SAID_OF_ONE = /^(?:undefeated|unbeaten|winless|perfect|clean|flawless)/i;
const LOSING = /\b(?:lost|loses|losing|dropped|drops|losses|defeats)\b/i;
/** A number after each of two words: "Human 2, AI 1". */
const EACH_A_NUMBER = /(?<![\p{L}\p{N}])(?<first>[\p{L}][\p{L}.'-]*?)(?:'s)?(?:\s*:\s*|\s+)(?<a>\d{1,2})\s*(?:[,;]|[-–—]|\band\b|\bto\b|\bvs?\b\.?)?\s*(?<second>[\p{L}][\p{L}.'-]*?)(?:'s)?(?:\s*:\s*|\s+)(?<b>\d{1,2})(?![\p{L}\p{N}%:/-]|[.,]\d)/giu;
/** A word that stands for one of the two without being its name. */
const STAND_IN = /^(?:humans?|man|me|us|them|creator|host|a\.?i\.?|robot|bot|machine|computer|co-?host)$/i;

/**
 * What a text claims about the record that the record does not hold: a score, a win, a lead or a streak.
 * Used on anything a model wrote before it is shown (a caption, a title, a card line), and on a line
 * built elsewhere from the record. An empty answer means nothing false was found. It leans toward
 * finding: whoever uses it should fall back to its plain words on any claim.
 *
 * It reads for the usual ways such a thing is said, and checks who it is said of:
 * - a score holds only for the one it is given to: the name in front of it or right after it has to be
 *   ahead by it between the two of them, or have won a recorded game by it. "Joel 2, Gremlin 1" has to be
 *   exactly the score between them, or one a game ended on. A score said of neither ("it is 2-1") holds
 *   when it is on the record either way round;
 * - a lead, or being behind, holds only for the one who is. Said of someone the text does not name ("AI
 *   leads", "up 2-1", "he won 3-1"), or with no names given to check against, it is a claim: nobody can
 *   say it is true. A question ("who leads?") is not one;
 * - a count of wins, the last game and a run of wins hold for the one named, and with nobody named, when
 *   they hold for either;
 * - "took the last one" holds when that one won the latest game that counts. A line about a rematch
 *   means the last game on its own deck: give the deck (`deckId`) and that game counts as the last one
 *   too. With no deck given only the latest game of all does.
 * Two numbers that are plainly not a score ("9-5", "3 to 5 minutes", "rate these 1-10") are left alone.
 */
export function checkPairClaims(text: string, facts: PairFacts, names: PairNames | undefined = facts.names, opts: { deckId?: string } = {}): PairClaim[] {
  const said = text.replace(/[’‘]/g, "'");
  const score = facts.score;
  const out: PairClaim[] = [];
  const called = (side: PairSide) => names?.[side] || (side === 'creator' ? 'the creator' : 'the cohost');
  const record = score.games ? `the record is ${called('creator')} ${score.creator}, ${called('cohost')} ${score.cohost}` : 'no game on the record counts yet';
  const claim = (kind: PairClaim['kind'], words: string, why: string) => {
    const clean = words.trim();
    if (!out.some((one) => one.kind === kind && one.text === clean)) out.push({ kind, text: clean, why });
  };
  const lead = leaderOf(score);
  const tied = score.games > 0 && !lead;
  const whoever = `It does not say which of the two, so it cannot be checked: ${record}.`;

  // A score: the one between them, or one a recorded game ended on, and for the one it is given to.
  const boards = [...(score.games ? [{ creator: score.creator, cohost: score.cohost }] : []), ...facts.rows.flatMap((row) => (row.score ? [row.score] : []))];
  for (const match of said.matchAll(SCORE)) {
    const { cue, a, sep, b } = match.groups as { cue?: string; a: string; sep: string; b: string };
    const dash = !/to/i.test(sep);
    const digits = /^\d/.test(a) && /^\d/.test(b);
    const toNil = /^(?:nil|zero|nothing)$/i.test(b);
    // (Two numbers in words, or with "to" between them, are a score only after a word that makes them one.)
    if (!cue && !(dash && (digits || toNil))) continue;
    const words = `${a}${sep}${b}`;
    const end = (match.index ?? 0) + match[0].length;
    const start = end - words.length;
    if (UNIT.test(said.slice(end))) continue;
    const x = numberOf(a);
    const y = numberOf(b);
    if (dash && digits && SAYINGS.has(`${x}-${y}`)) continue;
    if (!cue && dash && A_RANGE.test(said.slice(0, start))) continue;
    const hi = Math.max(x, y);
    const lo = Math.min(x, y);
    if (!boards.some((one) => Math.max(one.creator, one.cohost) === hi && Math.min(one.creator, one.cohost) === lo)) {
      claim('score', words, `No score of ${x}-${y} is on the record: ${record}.`);
      continue;
    }
    if (x === y) continue;
    const credit = creditOf(said, start, end, x, y, names);
    if (credit === 'unclear') claim('score', words, `It does not say which of the two is ${hi}-${lo} ahead, so it cannot be checked: ${record}.`);
    else if (credit !== 'nobody' && !boards.some((one) => one[credit] === hi && one[other(credit)] === lo)) claim('score', words, `${called(credit)} is not ${hi}-${lo} ahead and won no game by that score: ${record}.`);
  }
  // The score with a number after each name: "Joel 2, Gremlin 1".
  const creator = names?.creator.trim();
  const cohost = names?.cohost.trim();
  if (creator && cohost && creator.toLowerCase() !== cohost.toLowerCase()) {
    const either = `(?:${escaped(creator)}|${escaped(cohost)})`;
    const has = `(?:'s)?(?:\\s*:\\s*|\\s+(?:(?:has|have|had|is|with|on|at|now)\\s+)?(?:won\\s+)?)`;
    const each = new RegExp(`(?<![\\p{L}\\p{N}])(?<first>${either})${has}(?<a>${N}|none|nothing)(?:\\s+(?:wins?|games?))?\\s*(?:[,;]|[-–—]|\\band\\b|\\bto\\b|\\bvs?\\b\\.?)?\\s*(?<second>${either})${has}(?<b>${N}|none|nothing)(?![\\p{L}\\p{N}%:/-]|[.,]\\d)`, 'giu');
    const sideOf = (name: string): PairSide => (name.toLowerCase() === creator.toLowerCase() ? 'creator' : 'cohost');
    for (const match of said.matchAll(each)) {
      const { first, a, second, b } = match.groups as { first: string; a: string; second: string; b: string };
      if (sideOf(first) === sideOf(second) || UNIT.test(said.slice((match.index ?? 0) + match[0].length))) continue;
      const given: Record<PairSide, number> = { creator: 0, cohost: 0 };
      given[sideOf(first)] = numberOf(a);
      given[sideOf(second)] = numberOf(b);
      if (!boards.some((one) => one.creator === given.creator && one.cohost === given.cohost)) claim('score', match[0], `The record does not hold ${called('creator')} ${given.creator}, ${called('cohost')} ${given.cohost}: ${record}.`);
    }
  }
  // The same with a stand-in for one of them ("Human 2, AI 1", "Joel 2, AI 1"): which is which cannot be checked.
  for (const match of said.matchAll(EACH_A_NUMBER)) {
    const { first, second } = match.groups as { first: string; second: string };
    if (![first, second].some((word) => STAND_IN.test(word)) || UNIT.test(said.slice((match.index ?? 0) + match[0].length))) continue;
    claim('score', match[0], `It does not say which of the two has which number, so it cannot be checked: ${record}.`);
  }

  // A lead, being behind, and being level.
  const leadSaid = lead ? `${called(lead)} leads ${score[lead]}-${score[other(lead)]}` : tied ? `it is level at ${score.creator}-${score.cohost}` : 'no game on the record counts yet';
  /** Who a lead is said of: the name in front of it, or the only one of the two named so far in its sentence. */
  const leader = (at: number): Subject => {
    const subject = subjectOf(said, at, names);
    return subject === null ? onlyNamed(said, at, names) : subject;
  };
  for (const match of said.matchAll(LEADS)) {
    const who = leader(match.index ?? 0);
    if (!lead) claim('lead', match[0], `Nobody leads: ${leadSaid}.`);
    else if (who === 'asked') continue;
    else if (who === null || who === 'someone') claim('lead', match[0], `It does not say which of the two leads, so it cannot be checked: ${leadSaid}.`);
    else if (who !== lead) claim('lead', match[0], `${called(who)} does not lead: ${leadSaid}.`);
  }
  for (const match of said.matchAll(TRAILS)) {
    const who = leader(match.index ?? 0);
    if (!lead) claim('lead', match[0], `Nobody is behind: ${leadSaid}.`);
    else if (who === 'asked') continue;
    else if (who === null || who === 'someone') claim('lead', match[0], `It does not say which of the two is behind, so it cannot be checked: ${leadSaid}.`);
    else if (who === lead) claim('lead', match[0], `${called(who)} is not behind: ${leadSaid}.`);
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
  const lastOnTheDeck = opts.deckId ? winners.find((row) => row.deckId === opts.deckId)?.winner : undefined;
  const wonTheLast = (who: PairSide) => winners[0]?.winner === who || lastOnTheDeck === who;
  const notTheLast = (who: PairSide) => `${called(who)} did not win the last game${opts.deckId ? ', or the last one on that deck' : ''}.`;
  for (const match of said.matchAll(LAST)) {
    const at = match.index ?? 0;
    const { verb, n } = match.groups as { verb: string; n: string };
    if (/^\d|^(?:zero|nil|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)$/i.test(n) && UNIT.test(said.slice(at + match[0].length))) continue;
    const need = Number.isFinite(numberOf(n)) ? numberOf(n) : 1;
    const subject = subjectOf(said, at, names);
    const named = sideOnly(subject);
    const who = named ? (/^(?:lost|loses|lose|dropped)$/i.test(verb) ? other(named) : named) : null;
    if (subject === 'someone') claim(need <= 1 ? 'win' : 'streak', match[0], whoever);
    else if (need <= 1) {
      const holds = who ? wonTheLast(who) : winners.some((row) => row.winner !== 'draw');
      if (!holds) claim('win', match[0], who ? notTheLast(who) : 'No recorded game has a winner yet.');
    } else if (!streak || streak.n < need || (who && streak.who !== who)) claim('streak', match[0], `The record does not hold that: ${streakSaid}.`);
  }
  for (const match of said.matchAll(BEAT_LAST)) {
    const subject = subjectOf(said, match.index ?? 0, names);
    const beaten = namedIn(match[0], names).at(-1)?.side;
    const who = sideOnly(subject) ?? (beaten ? other(beaten) : null);
    if (subject === 'someone') claim('win', match[0], whoever);
    else if (!(who ? wonTheLast(who) : winners.some((row) => row.winner !== 'draw'))) claim('win', match[0], who ? notTheLast(who) : 'No recorded game has a winner yet.');
  }
  for (const match of said.matchAll(OF_LAST)) {
    const at = match.index ?? 0;
    const { n, m } = match.groups as { n: string; m: string };
    if (UNIT.test(said.slice(at + match[0].length))) continue;
    const subject = subjectOf(said, at, names, BETWEEN_OR_VERB);
    const named = sideOnly(subject);
    const who = named ? (LOSING.test(said.slice(Math.max(0, at - 40), at)) ? other(named) : named) : null;
    const latest = winners.slice(0, numberOf(m));
    const wonBy = (side: PairSide) => latest.filter((row) => row.winner === side).length;
    const holds = subject !== 'someone' && latest.length === numberOf(m) && (who ? wonBy(who) === numberOf(n) : wonBy('creator') === numberOf(n) || wonBy('cohost') === numberOf(n));
    if (!holds) claim('win', match[0], subject === 'someone' ? whoever : `The record does not hold that: of the last ${latest.length}, ${called('creator')} won ${wonBy('creator')} and ${called('cohost')} ${wonBy('cohost')}.`);
  }

  // How many each has won.
  for (const match of said.matchAll(WINS)) {
    const at = match.index ?? 0;
    const given = match.groups?.n ?? match.groups?.m ?? '';
    // ("No one wins" is not a count of wins.)
    if (match.groups?.n && /^one$/i.test(given) && /wins$/i.test(match[0])) continue;
    // ("Won 5 bucks" is not five wins. "Won 5 times" is.)
    if (match.groups?.m && NOT_WINS.test(said.slice(at + match[0].length))) continue;
    const wins = numberOf(given);
    // (After "won", the word in front is who won. "3 wins" can follow anything.)
    const subject = match.groups?.m ? subjectOf(said, at, names) : sideNamed(said, at, names);
    const who = sideOnly(subject);
    if (subject === 'someone') claim('win', match[0], whoever);
    else if (!(who ? score[who] === wins : score.creator === wins || score.cohost === wins)) claim('win', match[0], `Not ${count(wins, 'win')}: ${record}.`);
  }
  for (const match of said.matchAll(BEATEN_TIMES)) {
    const wins = numberOf(match.groups?.n ?? '');
    const subject = subjectOf(said, match.index ?? 0, names);
    const beaten = namedIn(match[0], names).at(-1)?.side;
    const who = sideOnly(subject) ?? (beaten ? other(beaten) : null);
    if (subject === 'someone') claim('win', match[0], whoever);
    else if (!(who ? score[who] === wins : score.creator === wins || score.cohost === wins)) claim('win', match[0], `Not ${count(wins, 'win')}: ${record}.`);
  }
  for (const match of said.matchAll(NEVER_LOST)) {
    const subject = SAID_OF_ONE.test(match[0]) ? sideNamed(said, match.index ?? 0, names) : subjectOf(said, match.index ?? 0, names);
    const who = sideOnly(subject);
    const holds = subject !== 'someone' && (who ? score[who] > 0 && score[other(who)] === 0 : score.games > 0 && (score.creator === 0) !== (score.cohost === 0));
    if (!holds) claim('win', match[0], subject === 'someone' ? whoever : `Nobody is unbeaten: ${record}.`);
  }
  for (const match of said.matchAll(NEVER_WON)) {
    const subject = SAID_OF_ONE.test(match[0]) ? sideNamed(said, match.index ?? 0, names) : subjectOf(said, match.index ?? 0, names);
    const who = sideOnly(subject);
    const holds = subject !== 'someone' && score.games > 0 && (who ? score[who] === 0 : score.creator === 0 || score.cohost === 0);
    if (!holds) claim('win', match[0], subject === 'someone' ? whoever : who && score[who] > 0 ? `${called(who)} has won ${score[who]}: ${record}.` : `The record does not hold that: ${record}.`);
  }
  return out;
}
