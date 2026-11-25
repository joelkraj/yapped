/**
 * The rows of the scorecard (ref-scorecard.ts): what a recorded game is measured on, and the reference
 * Shorts' number for each row, one set for each of the three games.
 *
 * Their Shorts are cut and these sessions are not, so a rate per minute flatters them. The talk rows
 * are therefore shares of the lines that are not a bare bid or give-up, which the cut does not change.
 * The hand counts behind the reference numbers are one reader and one pass: a twofold gap is real, a
 * few points are noise.
 */
import { median, share, wordsIn, type Board, type GameLog, type Line } from './game-log.js';
import type { Judged } from './line-judge.js';
import { advertWords, butOrThough, hedges, isBareMove, opensOnI, saysASum, sentencesIn, sharedRun, startsOnQuestion } from './talk-measures.js';

export type Mode = 'auction' | 'mystery' | 'who';
export type Rows = Record<string, number | string>;

/** Which of the three games a log is, or null for anything else. */
export const modeOf = (game: GameLog): Mode | null =>
  game.format === 'who-am-i' ? 'who' : game.format === 'blind-auction' ? (game.boards.some((board) => board.secret === true) ? 'mystery' : 'auction') : null;

export const MODE_NAMES: Record<Mode, string> = { auction: 'the $20 build-off', mystery: 'the mystery draft', who: 'Who Am I' };

/**
 * What the reference hosts do. A number is theirs. A string is a range of theirs, or, in brackets, the
 * aim the plan of 2026-11-25 set for a thing their Shorts cannot show (nothing is fed to their hosts,
 * so there is no cue to count; nobody waits for a card). The studies named below were that night's
 * working files and are not in the repository, so the count behind each number is written beside it;
 * a "rank" is an item of the plan made from them (fifty changes, ranked).
 *
 * The build-off is the Makeshift Project's. Rows marked [scripts] were counted 2026-11-25 over fifteen
 * labelled Shorts (research/reference-scripts.md: 73 items, 156 bids, 33 give-ups, 41 sales). Rows
 * marked [auction] were hand-coded the same night over the same fifteen (757 host lines, 475 of them
 * not a bare move, 92 auctioned items) and 80 plain transcripts; the name after it is the finding in
 * the auction study. Rows marked [persona] are the persona audit's count by the same word lists as
 * scripts/talk-measures.ts (535 host lines that are not a bare move).
 */
const BUILD_OFF: Rows = {
  'words a line': 5, // [scripts]
  'lines of 3 words or fewer %': 33, // [scripts]
  'its lines that are a bare bid or give-up %': 40, // [auction] register: 40% of 757 host lines
  'bids of 3 words or fewer %': 49, // [scripts]
  'bids said "I\'ll go" %': 39, // [scripts]
  'bids that carry more than the number %': 14, // [auction] bid-riders: 36 of 256 bids, one in seven
  'give-ups that are "take it/him" %': 90, // [scripts]
  'its openers at $1 %': 44, // [scripts]
  'items it speaks on before a bid %': 12, // [scripts]
  'bids an item': 3, // [scripts]
  'items nobody bid on %': 2, // [auction] nothing-goes-unbid: 2 of 92, both settled as a bit
  price: 5, // [scripts]
  'a bid answered in ms': 1000, // [scripts], after the cut
  'turns after a sale': 2, // [scripts]
  'words after a sale': 15, // [scripts]
  'its lines after a sale': 2, // [auction] winner-speaks-first: two lines after a sale at the median, the two hosts together
  'sales with nothing said after %': 17, // [auction] winner-speaks-first: 16 of 92
  'winner speaks first after a sale %': 79, // [auction] winner-speaks-first: 60 of the 76 sales that get a word ([scripts] had 36 of 41)
  'he speaks first after his wins %': 79, // the same count, taken on the creator's wins alone (rank 3 of the plan asks for 75 or more)
  'leftovers read out by name %': 100, // [auction] handouts-one-at-a-time: 18 hand-outs in the fifteen, each read out and reacted to
  'one sentence %': 66, // [auction] register: 66% of non-bid lines ([persona] 67)
  'opens on I %': 25, // [auction] register: I, I'm, I'll or my
  'a hedge, lines in 100': 8.2, // [persona] (rank 19 aims at 6 to 10)
  'advert words, lines in 100': 1.9, // [persona] (rank 18 aims under 3)
  'but or though, lines in 100': 3, // [auction] agreeing-is-joining-in: 3% of 475 ([persona] 2.8)
  'a question of any kind %': 13, // [auction] target-rates: 62 questions in 475 lines
  'a real question to him %': '13 (10 less echoes)', // the same 62, of which 12 are the other's number or words thrown back
  'its real questions a minute': 1.5, // [auction] 2.98 a minute between the two hosts, after the cut
  'its questions a minute': 1.6, // [scripts]: every line with a question mark
  'bluff talk %': 7, // [auction] bluff-talk: 33 of 475
  'agreeing, and no but %': 6, // [auction] agreeing-is-joining-in: 28 of 475, a but in one of the 28
  'agreeing, then a but %': 0.2, // the one of the 28
  'words in an agreeing line': 5, // [auction] agreeing-is-joining-in
  'crowing %': 9, // [auction] target-rates: exults, 9.1%
  'regret %': 3.6, // [auction] stuck-at-any-price: 17 lines
  'own life or taste %': '3-8', // [auction] own-life-and-taste: its own life in 3.2% of lines, its own taste or life the subject of 8%
  'sums said in passing': '3-4', // [auction] money-out-loud: about 55 in the fifteen, 3.5 a Short
  'contested items it weighs a bid on %': 33, // [auction] talk-inside-the-bidding: one item in three
  'lines with his name': 1, // [auction] names: once a Short between the two of them, twice at most
  'his questions answered on the point %': '72 (aim: 90)', // [auction] who-is-talked-to: 72% of 47 answered in words in the very next turn, after the cut
  'its share of the talk %': '50 (44-55)', // [scripts]; the two hosts have 49 and 51 of the words, and its words within a fifth of his is 44 to 55
  'words in its verdict': 6, // [scripts]
  'words in its last line': 8, // [auction] target-rates: the last line is eight words or fewer
  'words of cue per asked line': '(aim: under 60)', // rank 6 of the plan; the real sessions ran 295 at the median
  'lines that share four words with their cue': '(aim: 0)', // rank 6
  'his last sound to its first sound, s': 1, // [scripts]: a second from one bid to the next, after the cut
};

/**
 * The mystery draft is The Last Picks' muted $20 draft: ten Shorts labelled turn by turn 2026-11-25
 * (the mystery study: 856 turns, 677 of them the players', 64 auctioned items, 174 bids, 55 give-ups,
 * 61 sales, 20 guesses at the category). The name after a number is the finding there. [persona] as above
 * (544 player lines that are not a bare move); [table] is that study's table of the items and their prices.
 */
const MYSTERY: Rows = {
  'words a line': 4, // line-length-and-noise
  'lines of 3 words or fewer %': 44, // line-length-and-noise
  'its lines that are a bare bid or give-up %': 20, // [persona]
  'bids of 3 words or fewer %': 70, // bid-form
  'bids said "I\'ll go" %': 30, // bid-form: the "I'll go" and "I'll start at" family
  'bids that carry more than the number %': 21, // bid-form: six words or more, a belief or a doubt riding on it
  'give-ups that are "you got it" %': 56, // giveup-phrase: 31 of 55
  'its openers at $0 %': 28, // zero-bids: 18 of 64
  'its openers at $1 %': 23, // zero-bids
  'items it speaks on before a bid %': 59, // prebid-take-under-belief: 36 of 61, leaving out lip-reading
  'bids an item': 2, // bid-form
  'items sold on a single bid %': 47, // bid-form: 30 of 64
  'items nobody bid on %': 0, // zero-bids: a thing nobody wants goes for a bid of zero
  price: 3, // [table], the 64 auctioned items
  'highest price': '10 or more (7 Shorts in 10)', // overpay-arc
  'a bid answered in ms': 1000, // bid-form, after the cut
  'turns after a sale': 2, // after-sale-not-knowing
  'words after a sale': 12, // after-sale-not-knowing
  'sales with nothing said after %': 20, // after-sale-not-knowing: 12 of 61
  'winner speaks first after a sale %': 69, // after-sale-not-knowing: 34 of 49
  'he speaks first after his wins %': 69, // the same count, on the creator's wins alone
  'leftovers read out by name %': 100, // handout-named: each leftover named as it is handed over (9 Shorts of 10)
  'one sentence %': 61, // [persona]
  'opens on I %': 13, // [persona]
  'a hedge, lines in 100': 9.6, // [persona]
  'advert words, lines in 100': 1.5, // [persona]
  'but or though, lines in 100': 2.2, // [persona]
  'a question of any kind %': 28, // [persona], lip-reading included
  'a real question to him %': 12, // asked-for-theory: 83 of 677 player turns, neither lip-reading nor a bid
  'its real questions a minute': 1.6, // the same 83 over 26.6 minutes, halved for one player, after the cut
  'hunch lines': '1-3', // theory-as-aside: 20 guesses in ten Shorts, one to three a Short
  'hunches hedged or asked %': 65, // theory-as-aside: 9 hedged and 4 asked of the 20
  'lines with his name': '0-1', // reader-as-host: the players use each other's names in 6 turns of 677
  'his questions answered on the point %': '(aim: 90)', // rank 45 of the plan
  'its share of the talk %': 50,
  'the category line to its first words, s': '(aim: under 2.5)', // reveal-first-reaction: 2.65 s after the START of a seven-word line, after the cut
  'its lines after the last read-back line': 2, // concede-self-own: two turns after the last read-back line, the two players together
  'words in its last line': '(aim: 6 or fewer)', // rank 14 of the plan; theirs ends on a one-line claim or self-own
  'words of cue per asked line': '(aim: under 60)', // rank 6
  'lines that share four words with their cue': '(aim: 0)', // rank 6
  'his last sound to its first sound, s': 1, // bid-form: a second between bids, after the cut
};

/**
 * Who Am I is the card-on-the-head game of Full Squad and Barely Friends: eleven Shorts where every
 * player wears a card, labelled 2026-11-25 (the Who Am I study: 695 turns, 44 cards, 184 questions,
 * 192 answers, 73 guesses). The name after a number is the finding there. [persona] as above (841 lines).
 */
const WHO_AM_I: Rows = {
  'words a line': 4, // [persona]
  'lines of 3 words or fewer %': 43, // pace: 302 of 695 turns
  'first move at, s': 2, // opening: the first question or guess lands at 2.0 to 2.3 s
  'its answers that are the bare word %': 62, // answers-one-word-mix: 119 of 192
  'words in an answer': 1, // answers-one-word-mix
  'lines that say a count of questions': 0, // never-give-up-hint-ladder: 0 in 860 turns
  'lines that say give up': 0, // never-give-up-hint-ladder: nobody gives up and nobody is told to
  'cards given up': 0, // never-give-up-hint-ladder: 0 of 47
  'lines that invite the next question': 0, // no-prompts-counts-policing
  'his right guess to its first sound, s': 0.25, // reveal-confirmation (rank 21 aims under 1 on a chain voice)
  'words in its line after his right guess': 2, // reveal-confirmation
  'its moves to a solve': 5.5, // guess-count-and-form: quartiles 4 and 7
  'wrong names a card': 0.9, // guess-count-and-form
  'its questions that start on the question %': 91, // think-aloud: 167 of 184 (rank 22 aims at 80)
  'words in its question': 5, // questions-about-you
  'seconds between cards': '(aim: under 8)', // next-card-wait: every card is on from the first word, and nobody waits for one
  'one sentence %': 82, // [persona]
  'opens on I %': 7, // [persona]
  'a hedge, lines in 100': 3.7, // [persona]
  'advert words, lines in 100': 1.5, // [persona]
  'but or though, lines in 100': 1.3, // [persona]
  'its share of the talk %': '', // three to five players: no like number for two
  'words of cue per asked line': '(aim: under 60)', // rank 6
  'lines that share four words with their cue': '(aim: 0)', // rank 6
  'his last sound to its first sound, s': 0.24, // answers-one-word-mix: 73 question and answer pairs by Whisper's word times, after the cut
};

export const THEIRS: Record<Mode, Rows> = { auction: BUILD_OFF, mystery: MYSTERY, who: WHO_AM_I };

const NUMBER = /\b(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/i;
const near = (lines: Line[], who: Line['who'], t: number, within = 4) =>
  lines.filter((line) => line.who === who && Math.abs(line.t - t) <= within).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
const tenth = (value: number) => Math.round(value * 10) / 10;
const in100 = (part: number, whole: number): number | string => (whole ? tenth((part / whole) * 100) : '');
const mid = (list: number[]): number | string => (list.length ? median(list) : '');
const pct = (part: number, whole: number): number | string => (whole ? share(part, whole) : '');
const nameOf = (item: unknown): string => (typeof item === 'string' ? item : ((item as { name?: string } | null)?.name ?? ''));
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

interface Item {
  number: number;
  name: string;
  /** When it was read out, and when the next thing was (or the game was over). */
  from: number;
  next: number;
  /** Whether it was put up for bidding at all (the last things of a game can go straight to one of them). */
  auctioned: boolean;
  bids: { t: number; by: 'creator' | 'cohost'; amount: number }[];
  /** How it ended: null when nobody would bid and it was set aside. */
  sold: { t: number; winner: 'creator' | 'cohost'; price: number } | null;
}

/** Each thing of an auction or a draft, from the boards in the log: its bids as the board showed them, and how it ended. */
function itemsOf(game: GameLog): Item[] {
  const groups = new Map<number, Board[]>();
  for (const board of game.boards) if (board.itemNumber) groups.set(board.itemNumber, [...(groups.get(board.itemNumber) ?? []), board]);
  const over = game.boards.find((board) => board.phase === 'finished')?.t ?? game.seconds;
  return [...groups.keys()]
    .sort((a, b) => a - b)
    .map((number) => {
      const boards = groups.get(number)!;
      const name = boards.find((board) => board.item)?.item ?? '';
      const bids: Item['bids'] = [];
      let last = '';
      for (const board of boards) {
        const bid = board.highBid ? `${board.highBid.by}${board.highBid.amount}` : '';
        if (bid && bid !== last) bids.push({ t: board.t, by: board.highBid!.by, amount: board.highBid!.amount });
        if (bid) last = bid;
      }
      // (A 'sold' board with no result is a thing set aside; the result of the item before can still be showing while this one is bid on.)
      const done = boards.find((board) => board.phase === 'sold' && board.lastResult?.winner && (!name || !nameOf(board.lastResult.item) || same(nameOf(board.lastResult.item), name)));
      return {
        number,
        name,
        from: boards[0]!.t,
        next: groups.get(number + 1)?.[0]?.t ?? Math.max(over, boards[0]!.t),
        auctioned: boards.some((board) => board.phase === 'bidding'),
        bids,
        sold: done?.lastResult?.winner ? { t: done.t, winner: done.lastResult.winner, price: done.lastResult.price } : null,
      };
    });
}

/** How many bids a thing drew. (A bid that ended it at once, because the other could not answer, is on the board only as the sale.) */
const bidCount = (item: Item) => Math.max(item.bids.length, item.sold && item.sold.price > 0 ? 1 : 0);

/**
 * How long he waited for it, each time it answered him: from his last sound to its first, in seconds.
 * His turn is one or more written-down lines with under a second between them and none of its voice
 * in between; the answer is its first sound after his turn began. A turn the reader got to first, one
 * he followed with more before it spoke, and one it talked into are left out. (The sums the timing
 * study of 2026-11-25 made: Gemini Live 2.08 s at the median over three sessions, chain-sonnet 3.59
 * over one, and this gives 3.59 for that one.)
 */
export function answerGaps(game: GameLog): number[] {
  if (!game.timed) return [];
  const its = game.lines.filter((line) => line.who === 'cohost').sort((a, b) => a.from - b.from);
  const reader = game.lines.filter((line) => line.who === 'reader');
  const turns: { from: number; to: number }[] = [];
  for (const line of game.lines.filter((one) => one.who === 'creator' && one.to !== undefined).sort((a, b) => a.from - b.from)) {
    const last = turns.at(-1);
    if (last && line.from - last.to < 1 && !its.some((reply) => reply.from > last.to - 0.05 && reply.from < line.from)) last.to = Math.max(last.to, line.to!);
    else turns.push({ from: line.from, to: line.to! });
  }
  const gaps: number[] = [];
  turns.forEach((turn, i) => {
    const again = turns[i + 1]?.from ?? Infinity;
    const answer = its.find((reply) => reply.from >= turn.from + 0.15);
    if (!answer || answer.from - turn.to > 12) return;
    const read = reader.find((line) => line.t >= turn.to - 0.2);
    if (read && read.t < answer.from && read.t < again) return;
    if (again < answer.from - 0.1) return;
    const gap = answer.from - turn.to;
    if (gap >= -0.15) gaps.push(gap);
  });
  return gaps;
}

/** The cue part of something sent as text: from the producer's first word on (on a chain voice his own sentences are sent too, and they are not cues). */
const cueOf = (text: string): string => {
  const at = text.search(/^PRODUCER\b/m);
  return at < 0 ? '' : text.slice(at);
};

/** The cues that asked for a line, in order. */
const askedCues = (game: GameLog) => game.cues.filter((cue) => cue.kind === 'asked').map((cue) => ({ t: cue.t, text: cueOf(cue.text) })).filter((cue) => cue.text);
/**
 * Everything it was told in words that it could say back: the cues that asked for a line, and any note
 * the log holds as sent with a kind of its own ('note'). No log has one yet: a chain voice's silent
 * notes reach its writer without a 'sent' event, so a recited note shows here only once they have one.
 */
const toldInWords = (game: GameLog) =>
  game.cues
    .filter((cue) => cue.kind === 'asked' || cue.kind === 'note')
    .map((cue) => ({ t: cue.t, kind: cue.kind, text: cue.kind === 'note' ? cue.text : cueOf(cue.text) }))
    .filter((cue) => cue.text);

/** Everything a board names that a line may say without having recited anything: the things on the table, the cards. */
function namedThings(game: GameLog): string[] {
  const names = new Set<string>();
  for (const board of game.boards) {
    if (board.item) names.add(board.item);
    for (const side of Object.values((board.lineups ?? {}) as Record<string, { item?: string }[]>)) for (const held of side ?? []) if (held?.item) names.add(held.item);
    for (const card of Object.values((board.cards ?? {}) as Record<string, string | null>)) if (card) names.add(card);
  }
  return [...names];
}

/**
 * The lines that share four words in a row with the cue before them, and the words. A line is set
 * against the last cue sent before it began, for as long as forty seconds after. The name of a thing
 * on the table is the line's to say, and so are his own words where the cue quoted them.
 */
export function recitedLines(game: GameLog): { line: Line; run: string }[] {
  const told = toldInWords(game);
  const creator = game.lines.filter((line) => line.who === 'creator');
  const things = namedThings(game);
  return game.lines.flatMap((line) => {
    if (line.who !== 'cohost') return [];
    const asked = told.filter((one) => one.kind !== 'note' && one.t <= line.t + 0.05 && line.t - one.t <= 40).pop();
    // The cue before it, and every note that reached it since that cue.
    const before = [...(asked ? [asked] : []), ...told.filter((one) => one.kind === 'note' && one.t <= line.t + 0.05 && one.t >= (asked?.t ?? line.t - 40) && line.t - one.t <= 40)];
    for (const cue of before) {
      const his = creator.filter((one) => one.t <= cue.t + 0.5 && cue.t - one.t <= 30).map((one) => one.text);
      const run = sharedRun(line.text, cue.text, [...things, ...his]);
      if (run) return [{ line, run }];
    }
    return [];
  });
}

/** The rows any game has: how its lines are built, how long its cues are and whether they came back, how long he waited. */
function talkRows(game: GameLog): Rows {
  const cohost = game.lines.filter((line) => line.who === 'cohost');
  const creator = game.lines.filter((line) => line.who === 'creator');
  const talk = cohost.filter((line) => !isBareMove(line.text));
  const asked = askedCues(game);
  const recited = recitedLines(game);
  const gaps = answerGaps(game);
  const theirWords = creator.reduce((sum, line) => sum + wordsIn(line.text), 0);
  const itsWords = cohost.reduce((sum, line) => sum + wordsIn(line.text), 0);
  return {
    'its lines that are a bare bid or give-up %': pct(cohost.length - talk.length, cohost.length),
    'one sentence %': pct(talk.filter((line) => sentencesIn(line.text) === 1).length, talk.length),
    'opens on I %': pct(talk.filter((line) => opensOnI(line.text)).length, talk.length),
    'a hedge, lines in 100': in100(talk.filter((line) => hedges(line.text)).length, talk.length),
    'advert words, lines in 100': in100(talk.filter((line) => advertWords(line.text)).length, talk.length),
    'but or though, lines in 100': in100(talk.filter((line) => butOrThough(line.text)).length, talk.length),
    'a question of any kind %': pct(talk.filter((line) => line.text.includes('?')).length, talk.length),
    'its share of the talk %': pct(itsWords, itsWords + theirWords),
    'words of cue per asked line': mid(asked.map((cue) => wordsIn(cue.text))),
    'lines that share four words with their cue': asked.length ? recited.length : '',
    'his last sound to its first sound, s': gaps.length ? Math.round(median(gaps) * 100) / 100 : '',
  };
}

/** The rows that wait on a judgement of each line (scripts/line-judge.ts): blank until the scorecard is run with --judge. */
function judgedRows(game: GameLog, judged: Judged | undefined): Rows {
  const lines = game.lines.filter((line) => line.who === 'cohost' && judged?.has(line));
  const marked = (key: 'question' | 'bluff' | 'agree' | 'crow' | 'regret' | 'own') => lines.filter((line) => judged!.get(line)![key]);
  const agreed = marked('agree');
  const asked = lines.filter((line) => judged!.get(line)!.answers !== 'none');
  const hunches = lines.filter((line) => judged!.get(line)!.hunch !== 'no');
  const n = lines.length;
  return {
    'a real question to him %': pct(marked('question').length, n),
    'its real questions a minute': n ? Math.round((marked('question').length / Math.max(0.1, game.seconds / 60)) * 100) / 100 : '',
    'bluff talk %': in100(marked('bluff').length, n),
    'agreeing, and no but %': in100(agreed.filter((line) => !butOrThough(line.text)).length, n),
    'agreeing, then a but %': in100(agreed.filter((line) => butOrThough(line.text)).length, n),
    'words in an agreeing line': mid(agreed.map((line) => wordsIn(line.text))),
    'crowing %': in100(marked('crow').length, n),
    'regret %': in100(marked('regret').length, n),
    'own life or taste %': in100(marked('own').length, n),
    'his questions answered on the point %': pct(asked.filter((line) => judged!.get(line)!.answers === 'yes').length, asked.length),
    'hunch lines': n ? hunches.length : '',
    'hunches hedged or asked %': pct(hunches.filter((line) => judged!.get(line)!.hunch === 'hedged').length, hunches.length),
  };
}

/** The build-off and the mystery draft: one walk over the items, and the rows each of the two is measured on. */
function scoreDraft(game: GameLog, mode: 'auction' | 'mystery', judged: Judged | undefined, name: string): Rows {
  const cohost = game.lines.filter((line) => line.who === 'cohost');
  const talk = cohost.filter((line) => !isBareMove(line.text));
  const counts = cohost.map((line) => wordsIn(line.text));
  const items = itemsOf(game);
  const bidLines = new Set<Line>();
  const giveUps: Line[] = [];
  const openers: number[] = [];
  const bidsAnItem: number[] = [];
  const prices: number[] = [];
  const answers: number[] = [];
  let spokeBefore = 0;
  let couldSpeakBefore = 0;
  const afterTurns: number[] = [];
  const afterWords: number[] = [];
  const itsAfter: number[] = [];
  let silentSales = 0;
  let winnerFirst = 0;
  let heFirst = 0;
  let salesHeard = 0;
  let hisWinsHeard = 0;
  let contested = 0;
  let weighed = 0;
  for (const item of items) {
    let theirs: number | null = null;
    item.bids.forEach((bid, i) => {
      if (bid.by === 'cohost') {
        const said = near(game.lines, 'cohost', bid.t);
        if (said && NUMBER.test(said.text)) bidLines.add(said);
        if (i === 0) openers.push(bid.amount);
        if (theirs !== null) answers.push(Math.round((bid.t - theirs) * 1000));
        theirs = null;
      } else theirs = bid.t;
    });
    const first = item.bids[0];
    if (mode === 'auction') {
      // The build-off: of the things he opened, the ones it had a word on first (one in eight, in the Shorts).
      if (first?.by === 'creator') {
        couldSpeakBefore += 1;
        if (cohost.some((line) => line.t >= item.from && line.t < first.t - 0.3)) spokeBefore += 1;
      }
    } else if (first) {
      // The mystery draft: a line about the thing before the first bid, or riding in on its own opening bid (six items in ten).
      couldSpeakBefore += 1;
      if (talk.some((line) => line.t >= item.from && line.t < first.t)) spokeBefore += 1;
    }
    if (bidCount(item) >= 2) {
      contested += 1;
      if (cohost.some((line) => line.t >= item.from && line.t < (item.sold?.t ?? item.next) && judged?.get(line)?.weighs)) weighed += 1;
    }
    const sold = item.sold;
    if (!sold || !item.auctioned) continue;
    bidsAnItem.push(Math.max(1, item.bids.length));
    prices.push(sold.price);
    // It gave the thing up: the line it said as the item went to the creator.
    if (sold.winner === 'creator') {
      const said = cohost.filter((line) => line.t >= sold.t - 5 && line.t <= sold.t + 1.5).pop();
      if (said && !NUMBER.test(said.text.replace(/\bone\b/i, ''))) giveUps.push(said);
    }
    // What is said between the sale and the next thing being read: the lines that BEGIN after it, in
    // the order their first sounds came. (His line is written down when he has finished it, and the
    // line he gave the thing up with is often written down after the sale it made. By the order of
    // written lines the cohost spoke first after 11 of his 13 wins; one study of 2026-11-25 counted
    // that, and another, by the log's 'you-start', counted the opposite, which on Gemini Live is his
    // words arriving and so counted his give-up lines as the first voice after the sale.)
    const tail = game.lines.filter((line) => line.who !== 'reader' && line.from > sold.t + 0.2 && line.from < item.next).sort((a, b) => a.from - b.from);
    const turns = tail.filter((line, i) => i === 0 || tail[i - 1]!.who !== line.who);
    afterTurns.push(turns.length);
    afterWords.push(tail.reduce((sum, line) => sum + wordsIn(line.text), 0));
    itsAfter.push(tail.filter((line) => line.who === 'cohost').length);
    if (!tail.length) {
      silentSales += 1;
      continue;
    }
    salesHeard += 1;
    if (tail[0]!.who === sold.winner) winnerFirst += 1;
    if (sold.winner === 'creator') {
      hisWinsHeard += 1;
      if (tail[0]!.who === 'creator') heFirst += 1;
    }
  }
  const auctioned = items.filter((item) => item.auctioned);
  // What was handed over without an auction, and whether the reader said each one's name doing it.
  const lineups = (game.boards.at(-1)?.lineups ?? {}) as Record<string, { item?: string }[]>;
  const leftovers = Object.values(lineups)
    .flatMap((side) => side ?? [])
    .map((held) => held?.item ?? '')
    .filter((held) => held && !items.some((item) => same(item.name, held) && item.sold && item.auctioned && bidCount(item) > 0));
  const readOut = leftovers.filter((held) => {
    const item = items.find((one) => same(one.name, held));
    const bare = held.toLowerCase().replace(/^(?:an?|the)\s+/, '');
    return game.lines.some((line) => line.who === 'reader' && line.t > (item?.from ?? 0) + 0.5 && line.text.toLowerCase().includes(bare));
  });
  const finished = game.boards.find((board) => board.phase === 'finished');
  const verdict = finished ? cohost.find((line) => line.t > finished.t) : undefined;
  const passing = talk.filter((line) => !bidLines.has(line) && saysASum(line.text));
  const said = [...bidLines];
  const gaveUp = mode === 'auction' ? /\b(?:take|have|keep) (?:it|him|her|them|that)\b/i : /\byou got (?:it|him|her|them|that)\b/i;
  const reader = game.lines.filter((line) => line.who === 'reader');
  const category = reader.find((line) => /\bcategory\b/i.test(line.text));
  const afterCategory = category ? cohost.find((line) => line.from > category.t) : undefined;
  const rows: Rows = {
    game: `${game.model}${game.real ? '' : ' (scripted)'}`,
    'words a line': median(counts),
    'lines of 3 words or fewer %': share(counts.filter((count) => count <= 3).length, counts.length),
    'bids of 3 words or fewer %': share(said.filter((line) => wordsIn(line.text) <= 3).length, said.length),
    'bids said "I\'ll go" %': share(said.filter((line) => /\bi'?ll (?:go|bid|start)\b/i.test(line.text)).length, said.length),
    'bids that carry more than the number %': pct(said.filter((line) => !isBareMove(line.text)).length, said.length),
    [mode === 'auction' ? 'give-ups that are "take it/him" %' : 'give-ups that are "you got it" %']: share(giveUps.filter((line) => gaveUp.test(line.text)).length, giveUps.length),
    'its openers at $0 %': share(openers.filter((amount) => amount === 0).length, openers.length),
    'its openers at $1 %': share(openers.filter((amount) => amount === 1).length, openers.length),
    'items it speaks on before a bid %': share(spokeBefore, couldSpeakBefore),
    'bids an item': median(bidsAnItem),
    'items sold on a single bid %': pct(auctioned.filter((item) => item.sold && bidCount(item) === 1).length, auctioned.filter((item) => item.sold).length),
    'items nobody bid on %': pct(auctioned.filter((item) => bidCount(item) === 0).length, auctioned.length),
    price: median(prices),
    'highest price': prices.length ? Math.max(...prices) : '',
    'a bid answered in ms': median(answers),
    'turns after a sale': median(afterTurns),
    'words after a sale': median(afterWords),
    'its lines after a sale': mid(itsAfter),
    'sales with nothing said after %': pct(silentSales, afterTurns.length),
    'winner speaks first after a sale %': share(winnerFirst, salesHeard),
    'he speaks first after his wins %': pct(heFirst, hisWinsHeard),
    'leftovers read out by name %': pct(readOut.length, leftovers.length),
    ...talkRows(game),
    ...judgedRows(game, judged),
    'its questions a minute': tenth(cohost.filter((line) => /\?/.test(line.text)).length / Math.max(0.1, game.seconds / 60)),
    'sums said in passing': passing.length,
    'contested items it weighs a bid on %': judged?.size ? pct(weighed, contested) : '',
    'lines with his name': name ? cohost.filter((line) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(line.text)).length : '',
    'words in its verdict': verdict ? wordsIn(verdict.text) : '',
    'words in its last line': cohost.length ? wordsIn(cohost.at(-1)!.text) : '',
    // From the end of the reader's line to its first sound (0 when it was already talking as the line ended).
    'the category line to its first words, s': category && afterCategory ? tenth(Math.max(0, afterCategory.from - (category.to ?? category.t))) : '',
    'its lines after the last read-back line': category && reader.length ? cohost.filter((line) => line.from > reader.at(-1)!.t).length : '',
    '$ an hour': game.usage ? Math.round((game.usage.cost.usd / game.usage.sessionSec) * 3600 * 100) / 100 : '',
  };
  return rows;
}

interface Card {
  guesser: 'creator' | 'cohost';
  name: string;
  dealtAt: number;
  settledAt: number | null;
  gaveUp: boolean | null;
  moves: number | null;
}

/** Each card of a Who Am I played a turn at a time: whose head it was on, when it was dealt and settled, and how it went. */
function cardsOf(game: GameLog): Card[] {
  const cards: Card[] = [];
  let open: Card | null = null;
  for (const board of game.boards) {
    const guesser = board.guesser as Card['guesser'] | null | undefined;
    if (board.phase === 'asking' && guesser && !open) {
      open = { guesser, name: ((board.cards ?? {}) as Record<string, string | null>)[guesser] ?? '', dealtAt: board.t, settledAt: null, gaveUp: null, moves: null };
      cards.push(open);
    } else if (open && (board.phase === 'solved' || board.phase === 'finished')) {
      const tallied = ((board.tally ?? {}) as Record<string, { questions?: number; gaveUp?: boolean }[]>)[open.guesser]?.at(-1);
      open.settledAt = board.t;
      open.gaveUp = tallied?.gaveUp ?? null;
      open.moves = tallied?.questions ?? ((board.questions ?? {}) as Record<string, number>)[open.guesser] ?? null;
      open = null;
    }
  }
  return cards;
}

const YES_NO = '(?:yes|yeah|yep|yup|no|nope|nah)';
/** An answer to a yes-or-no question: a line that opens on the word. And the word alone, which is six answers in ten in the Shorts. */
const ANSWER = new RegExp(`^\\W*(?:(?:ha|oh|still)\\W+)?${YES_NO}\\b`, 'i');
const BARE_ANSWER = new RegExp(`^\\W*(?:(?:oh|still)\\W+)?${YES_NO}(?:\\W+${YES_NO})*\\W*$`, 'i');
/** A count of questions said out loud, or a question charged for: nobody in the Shorts does either. */
const COUNT = /\b(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+(?:questions?|guesses)\b|\bcost you\b|\b(?:got|did|solved|had) (?:it|that|you) in (?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i;
const INVITES = /\b(?:next question|what'?s next|what'?s your (?:first|next)|ask away|go on,? ask|fire away|first question|keep going|go ahead|ask (?:me|your|another))\b/i;

/** Who Am I, a turn at a time. Every row of it is counted: none waits on a judgement. */
function scoreWho(game: GameLog): Rows {
  const cohost = game.lines.filter((line) => line.who === 'cohost');
  const counts = cohost.map((line) => wordsIn(line.text));
  const cards = cardsOf(game);
  const during = (card: Card, line: Line) => line.t >= card.dealtAt && line.t <= (card.settledAt ?? game.seconds);
  const his = cards.filter((card) => card.guesser === 'creator');
  const its = cards.filter((card) => card.guesser === 'cohost');
  // With the card on him, it answers.
  const answers = cohost.filter((line) => his.some((card) => during(card, line)) && ANSWER.test(line.text));
  // His right guess, and how soon and in how many words it said so.
  const confirmed: { gap: number; words: number }[] = [];
  for (const card of his) {
    if (card.settledAt === null || card.gaveUp !== false) continue;
    const guess = game.lines.filter((line) => line.who === 'creator' && line.from <= card.settledAt! + 0.3 && line.t >= card.dealtAt).pop();
    const reply = guess ? cohost.find((line) => line.from >= guess.from + 0.15) : undefined;
    if (guess && reply) confirmed.push({ gap: Math.max(0, reply.from - (guess.to ?? guess.t)), words: wordsIn(reply.text) });
  }
  // With the card on it, it asks and guesses.
  const asked = cohost.filter((line) => its.some((card) => during(card, line)) && line.text.includes('?'));
  let wrong = 0;
  for (const card of its) {
    const names = new Set<string>();
    for (const board of game.boards) {
      const guess = board.guess as { name?: string; right?: boolean } | null | undefined;
      if (board.t >= card.dealtAt && board.t <= (card.settledAt ?? game.seconds) && guess?.name && guess.right === false) names.add(guess.name.toLowerCase());
    }
    // A name it said that never reached the board (one that is not in the deck) was still a wrong guess to him.
    for (const line of cohost.filter((one) => during(card, one))) {
      for (const said of line.text.matchAll(/\b[Aa]m I ((?:the )?[A-Z][\w'.-]*(?: [A-Z][\w'.-]*)*)\s*\?/g)) {
        const guessed = said[1]!.toLowerCase();
        if (card.name && !same(guessed, card.name)) names.add(guessed);
      }
    }
    wrong += names.size;
  }
  const waits = cards.slice(1).flatMap((card, i) => (cards[i]!.settledAt === null ? [] : [tenth(card.dealtAt - cards[i]!.settledAt!)]));
  const firstMove = game.boards.find((board) => Object.values((board.questions ?? {}) as Record<string, number>).some((n) => n > 0));
  const solved = its.filter((card) => card.gaveUp === false && card.moves !== null).map((card) => card.moves!);
  const list = (values: number[]): number | string => (values.length === 0 ? '' : values.length === 1 ? values[0]! : values.join(', '));
  return {
    game: `${game.model}${game.real ? '' : ' (scripted)'}`,
    'words a line': median(counts),
    'lines of 3 words or fewer %': share(counts.filter((count) => count <= 3).length, counts.length),
    'first move at, s': firstMove ? firstMove.t : '',
    'its answers that are the bare word %': pct(answers.filter((line) => BARE_ANSWER.test(line.text)).length, answers.length),
    'words in an answer': mid(answers.map((line) => wordsIn(line.text))),
    'lines that say a count of questions': cohost.filter((line) => COUNT.test(line.text)).length,
    'lines that say give up': cohost.filter((line) => /\bgiv(?:e|ing) up\b/i.test(line.text)).length,
    'cards given up': cards.filter((card) => card.gaveUp === true).length,
    'lines that invite the next question': cohost.filter((line) => INVITES.test(line.text)).length,
    'his right guess to its first sound, s': list(confirmed.map((right) => tenth(right.gap))),
    'words in its line after his right guess': list(confirmed.map((right) => right.words)),
    'its moves to a solve': list(solved),
    'wrong names a card': its.length ? tenth(wrong / its.length) : '',
    'its questions that start on the question %': pct(asked.filter((line) => startsOnQuestion(line.text)).length, asked.length),
    'words in its question': mid(asked.map((line) => wordsIn(line.text))),
    'seconds between cards': list(waits),
    ...talkRows(game),
    '$ an hour': game.usage ? Math.round((game.usage.cost.usd / game.usage.sessionSec) * 3600 * 100) / 100 : '',
  };
}

/**
 * One game's column of the scorecard: the rows of its kind of game, in the order of the reference
 * table, then what it cost. `judged` is the judgement of its lines, if there is one; `name` is the
 * creator's name, for the row that counts it.
 */
export function score(game: GameLog, judged?: Judged, name = ''): Rows {
  const mode = modeOf(game);
  if (!mode) throw new Error(`${game.file} is a game of ${game.format}: the scorecard measures the auction, the mystery draft and Who Am I.`);
  const all = mode === 'who' ? scoreWho(game) : scoreDraft(game, mode, judged, name);
  const rows: Rows = { game: all.game! };
  for (const key of Object.keys(THEIRS[mode])) rows[key] = all[key] ?? '';
  rows['$ an hour'] = all['$ an hour'] ?? '';
  return rows;
}
