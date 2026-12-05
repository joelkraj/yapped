/**
 * The rows of the scorecard (ref-scorecard.ts): what a recorded game is measured on, and the reference
 * Shorts' number for each row, one set for each of the three games.
 *
 * Their Shorts are cut and these sessions are not, so a rate per minute flatters them. The talk rows
 * are therefore shares of the lines that are not a bare bid or give-up, which the cut does not change.
 * The hand counts behind the reference numbers are one reader and one pass: a twofold gap is real, a
 * few points are noise. Each game's number is marked close, off or far against its reference by that
 * rule (verdictOf), and a second table (SESSION) counts what the session wrote down about itself.
 *
 * Rows are found by the game's own events wherever they can be (the boards, who holds the bid, what
 * was sold to whom, the lineups), and by the reader's words only where nothing else says it: the reveal
 * by the word "category", a leftover or a read-back line by the thing's name inside it.
 */
import { median, share, wordsIn, type Board, type GameLog, type Line } from './game-log.js';
import { recited } from '../src/cohost/worn.js';
import type { Judged } from './line-judge.js';
import {
  advertWords,
  asksHisGuess,
  asksWhatTheDraftIs,
  butOrThough,
  categorySentences,
  collectsOnAGuess,
  guessesWhatIsComing,
  hedges,
  isBareMove,
  opensOnI,
  rushesHim,
  saidAsAGuess,
  saidSure,
  saysASum,
  sentencesIn,
  sharedRun,
  startsOnQuestion,
  weighsOutLoud,
} from './talk-measures.js';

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
  'winner speaks first after a sale %': '79 (aim: 75 or more)', // [auction] winner-speaks-first: 60 of the 76 sales that get a word ([scripts] had 36 of 41); rank 3
  'he speaks first after his wins %': '79 (aim: 75 or more)', // the same count, taken on the creator's wins alone (rank 3 of the plan asks for 75 or more)
  'cues asked within 2.5 s of his win': '(aim: 0)', // rank 3: its line after his win is held for him to speak first (a priced-out sale left out)
  'leans on its bid that land on his move': '(aim: 0)', // rank 25: a line of its own while its bid stands and he is quiet, whose first sound falls within a second of his bid or give-up
  'leftovers read out by name %': 100, // [auction] handouts-one-at-a-time: 18 hand-outs in the fifteen, each read out and reacted to
  'hand-outs it has a line on %': '100 (aim: 75)', // the same 18, each followed by a line from one host or the other; rank 26 asks a line on every one handed to it and on one in two of his
  'words in its line on a hand-out': '(aim: 5 or fewer)', // rank 26
  'things set aside without his say-so': '(aim: 0)', // rank 33: nothing goes unbid ([auction] no Short of 80 sets a thing aside); only his "next" sets one aside
  'one sentence %': 66, // [auction] register: 66% of non-bid lines ([persona] 67)
  'opens on I %': 25, // [auction] register: I, I'm, I'll or my
  'a hedge, lines in 100': 8.2, // [persona] (rank 19 aims at 6 to 10)
  'advert words, lines in 100': '1.9 (aim: under 3)', // [persona]; rank 18
  'but or though, lines in 100': '3 (aim: under 4)', // [auction] agreeing-is-joining-in: 3% of 475 ([persona] 2.8); rank 45
  'a question of any kind %': 13, // [auction] target-rates: 62 questions in 475 lines
  'a real question to him %': '10 (13 with echoes)', // the same 62, of which 12 are the other's number or words thrown back: the judge leaves those out, so 10 is the like number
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
  'lines that weigh a bid out loud': '(aim: 1-3)', // rank 28: a question to itself that starts "Do I", "Is it" or "If I", one to three a game
  'of those, its move within 4 s %': '(aim: 100)', // rank 28: each followed within 4 s by a number or a give-up
  'guesses at what is still to come': '1-2', // [auction] about 28 lines in 12 of the 15 Shorts guess what the moderator still has (both hosts); rank 42 asks once or twice a game
  'guesses it collected on %': '(aim: 100)', // rank 42: it came and it says so, or it never came and it pays for it
  'things the reader answered a question about': '0.2 (aim: 1 or more)', // [auction] at least 25 such questions in 80 Shorts, 19 of them answered; rank 43 has it ask about once a game
  'reader answers followed by the first bid %': 84, // [auction] 16 of those 19: the very next line is the opening bid
  "his question to the reader's answer, s": '(aim: under 2)', // rank 43
  'its questions to the reader': '(aim: 1)', // rank 43: about once a game
  'lines with his name': '1 (aim: 2 or fewer)', // [auction] names: once a Short between the two of them; rank 45 asks twice at most
  'his questions answered on the point %': '72 (aim: 90)', // [auction] who-is-talked-to: 72% of 47 answered in words in the very next turn, after the cut
  'its share of the talk %': '50 (44-55)', // [scripts]; the two hosts have 49 and 51 of the words, and its words within a fifth of his is 44 to 55
  'words in its verdict': 6, // [scripts]
  'words in its last line': '8 or fewer', // [auction] target-rates: the last line is eight words or fewer
  'lines that rush him': '(aim: 0)', // the creator's rule: never hurry him, tell him to decide, or count the time at him
  'cues that name a thing before it is read': '(aim: 0)', // the game's seal: nobody, the cohost's model included, is told a thing before its reveal (rank 42's check)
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
  // The same two by its words, free, for a scripted game (talk-measures.ts: it misses a hunch said bare, so it reads low).
  'hunch lines, by its words': '1-3',
  'of those, hedged or asked %': 65,
  'of those, said sure (definitely, clearly)': '(aim: 0)', // rank 15: 10 of its 10 category statements were flat-certain, "definitely" in five
  'of those, ten words or fewer %': '(aim: 100)', // rank 15: a hunch is said in passing; theirs run 9 words at the median
  'of those, with a number or a reaction %': '(aim: 100)', // rank 15: in the same breath as a reaction or a number, never a line of its own
  'words in its answer to "what are we drafting"': '(aim: 10 or fewer)', // rank 15: at once, its hunch and what it comes from, in one line
  'the same, before the first thing is read': '(aim: 5 or fewer)', // rank 15: with nothing read it has no idea, and says so in five words or fewer
  'its questions about his guess': '(aim: 1)', // rank 15: one cue a game asks him for his
  'guesses at what is still to come': '1-2', // rank 42 (the count behind it is the build-off's; the muted drafts give up on "a better one is coming" too)
  'guesses it collected on %': '(aim: 100)', // rank 42
  'lines with his name': '0-1', // reader-as-host: the players use each other's names in 6 turns of 677
  'his questions answered on the point %': '(aim: 90)', // rank 45 of the plan
  'its share of the talk %': 50,
  'the category line to its first words, s': '(aim: under 2.5)', // reveal-first-reaction: 2.65 s after the START of a seven-word line, after the cut
  'words in its line on the reveal': '(aim: 6 or fewer)', // rank 14: one reaction about one pick, no verdict
  'read-back lines': 8, // read-back: a median of 8 lines over 34 s
  'things read back by name %': 100, // read-back: both lineups, a thing at a time, in 10 of 10
  'read-back lines it reacts to %': '78 (aim: 75)', // read-back: a player reacts at once to 78% (either player); rank 14 asks it of three in four
  'words in a read-back reaction': 4, // read-back: about four words
  'read-back lines two running with no word from it': '(aim: 0)', // rank 14: never two silences running
  'its lines after the last read-back line': '2 (aim: 2 or fewer)', // concede-self-own: two turns after the last read-back line, the two players together
  'words in its last line': '(aim: 6 or fewer)', // rank 14 of the plan; theirs ends on a one-line claim or self-own
  'lines that rush him': '(aim: 0)', // the creator's rule
  'cues that name a thing before it is read': '(aim: 0)', // the game's seal (rank 42's check)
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
  'first move at, s': 2, // opening: the first question or guess lands at 2.0 to 2.3 s (here from the first card being dealt)
  'its answers that are the bare word %': 62, // answers-one-word-mix: 119 of 192
  'words in an answer': 1, // answers-one-word-mix
  'lines that say a count of questions': 0, // never-give-up-hint-ladder: 0 in 860 turns
  'lines that say give up': 0, // never-give-up-hint-ladder: nobody gives up and nobody is told to
  'cards given up': 0, // never-give-up-hint-ladder: 0 of 47
  'lines that invite the next question': 0, // no-prompts-counts-policing
  'lines that rush him': '(aim: 0)', // the creator's rule
  // Hints are free (rank 1) and nobody counts them in the Shorts: shown so a card that went long can be read.
  'hints he was given': '',
  'hints it asked for': '',
  'his right guess to its first sound, s': '0.25 (aim: under 1)', // reveal-confirmation; rank 21 aims under 1 on a chain voice
  'words in its line after his right guess': 2, // reveal-confirmation
  'its moves to a solve': '5.5 (4-7)', // guess-count-and-form: the median and the quartiles
  'wrong names a card': '0.9 (aim: under 1)', // guess-count-and-form; rank 45
  'its questions that start on the question %': '91 (aim: 80 or more)', // think-aloud: 167 of 184; rank 22
  'words in its question': 5, // questions-about-you
  'seconds between cards': '(aim: under 8)', // next-card-wait: every card is on from the first word, and nobody waits for one
  'cues that name the card on its head': '(aim: 0)', // nobody, the cohost's model included, is told its own card (rank 13)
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

/**
 * What the session wrote down about itself, counted from its traces and its own events (the
 * hand-overs of the build stages of 2026-11-25): every voice, every game. The cell is an aim where
 * the plan set one, and blank where the count is only there to be read.
 */
export const SESSION: Rows = {
  // Gemini Live's own cue handling (session:verdicts).
  'cues swallowed and asked again': '(aim: 0)', // "the cue was swallowed" should fall to zero
  'cues held: his voice on the microphone': '',
  'cues held: a reply of its own arriving': '',
  'reactions not asked: it had answered in its own words': '',
  'cues waiting for its answer to his question': '',
  'lines asked for after 1.2 s of nothing': '',
  // What the quick model made of his lines.
  'times he caught it out': '',
  'times he brought his own life in': '',
  'boasts of his held': '',
  // Memory (rank 29): kept about him, handed to it, and whether a handed memory came back word for word.
  'his answers kept about him': '',
  'his own life kept about him': '',
  'memories handed to it': '',
  'lines that share six words with a memory': '(aim: 0)', // rank 29: a memory is a gist, never said in its words
  'lines it has said in its earlier sessions on this deck': '(aim: 0)', // rank 35: phrases stay spent
  // What the second judging of 2026-11-25 found between the moves (its ranks 1, 3, 4 and 15).
  'lines that are a quoted example': '(aim: 0)', // rank 1: its examples came out word for word
  'sentences said again': '(aim: 0)', // rank 4: told it is spent
  'AI teases told to tease back': '', // rank 3
  'shots roasted': '',
  'shots reversed': '(aim: 1 or fewer)', // rank 15: once a session at most, the creator's decision
  // With no game on (rank 23: no silence over about 10 s, and a thread of its own at least once a minute of quiet).
  'minutes with no game on': '',
  'silences over 10 s with no game on': '(aim: 0)',
  'threads it started with no game on': '',
  // A chain voice's own clock and filters (chain:voice).
  'chain: first sound after it was asked, ms': '',
  'chain: first word, ms': '',
  'chain: first sentence, ms': '',
  'chain: its first sound waited for its last line, ms': '',
  'chain: its first sound waited for his voice, ms': '',
  'chain: sentences left out': '',
  'chain: his name taken out': '',
  'chain: notes passed with one answer only': '',
  'chain: his lines under its own, not answered': '',
  'chain: lines written again for the board': '',
};

/** What a row is aimed at, read from its reference cell: about a number, inside a band, at most or at least a number. */
export type Target = { about: number } | { low: number; high: number } | { most: number; strict: boolean } | { least: number };

/**
 * The aim in a reference cell. The cell is written for a reader ("72 (aim: 90)", "50 (44-55)", "10 or
 * more (7 Shorts in 10)"), and this reads it the way the reader would: an aim the plan set wins, then
 * a band in brackets, then the number or range it starts with. Null for a blank cell or one with no
 * number to aim at.
 */
export function targetOf(cell: number | string | undefined): Target | null {
  if (typeof cell === 'number') return cell === 0 ? { most: 0, strict: false } : { about: cell };
  const text = String(cell ?? '').trim();
  if (!text) return null;
  const N = '(\\d+(?:\\.\\d+)?)';
  const read = (part: string): Target | null => {
    let m: RegExpExecArray | null;
    if ((m = new RegExp(`^under ${N}`).exec(part))) return { most: Number(m[1]), strict: true };
    if ((m = new RegExp(`^${N} or fewer`).exec(part))) return { most: Number(m[1]), strict: false };
    if ((m = new RegExp(`^${N} or more`).exec(part))) return { least: Number(m[1]) };
    if ((m = new RegExp(`^${N}\\s*-\\s*${N}`).exec(part))) return { low: Number(m[1]), high: Number(m[2]) };
    if ((m = new RegExp(`^${N}`).exec(part))) return Number(m[1]) === 0 ? { most: 0, strict: false } : { about: Number(m[1]) };
    return null;
  };
  const aim = /\baim:\s*([^)]*)/.exec(text)?.[1];
  if (aim !== undefined) return read(aim.trim());
  const band = new RegExp(`\\(${N}\\s*-\\s*${N}\\)`).exec(text);
  if (band) return { low: Number(band[1]), high: Number(band[2]) };
  return read(text);
}

/**
 * How far off a row may be and still read as close, and how far it must be to read as far, beyond the
 * ratio rule below. A share is noise within five points (one reader, one pass: see the top of this
 * file), and within a quarter of the aim only up to ten points (67 against 44 to 55 is not close); a
 * count of things in one game moves a whole thing at a time, so one off is off and two is far.
 */
const tolerance = (row: string): { slack: number; floor: number; ratioUpTo?: number } =>
  /%$/.test(row)
    ? { slack: 5, floor: 10, ratioUpTo: 10 }
    : /lines in 100$/.test(row)
      ? { slack: 1, floor: 2 }
      : /, s$/.test(row)
        ? { slack: 0.25, floor: 0.5 }
        : /\bms\b/.test(row)
          ? { slack: 250, floor: 500 }
          : /(?:a minute|a card)$/.test(row)
            ? { slack: 0.2, floor: 0.4 }
            : /^words\b/.test(row)
              ? { slack: 1, floor: 2 }
              : { slack: 0, floor: 2 };

/** The number a cell of a game holds: a number, or the middle one of a list ("5, 7, 9"); null for a blank. */
export function numberIn(value: number | string | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const found = String(value ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  return found.length ? median(found) : null;
}

export type Verdict = 'close' | 'off' | 'far' | '';
const RANK: Record<Exclude<Verdict, ''>, number> = { close: 0, off: 1, far: 2 };

/** How far a value is from what a row aims at (0 inside it), and from which edge, for the verdict and for comparing two games. */
function gapFrom(target: Target, value: number): { gap: number; edge: number } {
  const [low, high] =
    'about' in target ? [target.about, target.about] : 'low' in target ? [target.low, target.high] : 'least' in target ? [target.least, Infinity] : [-Infinity, target.most];
  // ("Under 60" leaves 60 itself out, by nothing: it reads as close.)
  if ('most' in target && target.strict && value >= target.most) return { gap: value - target.most, edge: target.most };
  if (value >= low && value <= high) return { gap: 0, edge: value };
  return value < low ? { gap: low - value, edge: low } : { gap: value - high, edge: high };
}

/**
 * A row read at a glance against the references: close, off or far. Close is inside the aim, or
 * within a quarter of it, or within the row's own noise; far is twice as much or half as much and more
 * than the noise; off is between. (The studies' own rule of thumb: "a twofold gap is real, a few
 * points are noise".) Blank when the row has no aim or the game has no number for it.
 */
export function verdictOf(row: string, cell: number | string | undefined, value: number | string | undefined): Verdict {
  const target = targetOf(cell);
  const v = numberIn(value);
  if (!target || v === null) return '';
  const { gap, edge } = gapFrom(target, v);
  const { slack, floor, ratioUpTo = Infinity } = tolerance(row);
  if (gap <= slack) return 'close';
  const small = Math.min(Math.abs(v), Math.abs(edge));
  const ratio = small === 0 ? Infinity : Math.max(Math.abs(v), Math.abs(edge)) / small;
  if (ratio <= 1.25 && gap <= ratioUpTo) return 'close';
  return ratio >= 2 && gap >= floor ? 'far' : 'off';
}

/**
 * Whether a game is nearer the aim of a row than the one it is set against (the first of its kind
 * in --compare), or further: by the verdict first, then by how far off it is, past the row's noise
 * and past a tenth of how far off the first one was (315 words of cue against 309 is no change).
 */
export function movement(row: string, cell: number | string | undefined, before: number | string | undefined, after: number | string | undefined): 'nearer' | 'further' | '' {
  const target = targetOf(cell);
  const [a, b] = [numberIn(before), numberIn(after)];
  if (!target || a === null || b === null) return '';
  const [was, now] = [verdictOf(row, cell, before), verdictOf(row, cell, after)];
  if (was && now && was !== now) return RANK[now] < RANK[was] ? 'nearer' : 'further';
  const [gapWas, gapNow] = [gapFrom(target, a).gap, gapFrom(target, b).gap];
  const noise = Math.max(tolerance(row).slack, gapWas / 10, 1e-9);
  if (Math.abs(gapNow - gapWas) <= noise) return '';
  return gapNow < gapWas ? 'nearer' : 'further';
}

const NUMBER = /\b(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/i;
const near = (lines: Line[], who: Line['who'], t: number, within = 4) =>
  lines.filter((line) => line.who === who && Math.abs(line.t - t) <= within).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
const tenth = (value: number) => Math.round(value * 10) / 10;
const in100 = (part: number, whole: number): number | string => (whole ? tenth((part / whole) * 100) : '');
const mid = (list: number[]): number | string => (list.length ? median(list) : '');
/** Dollars an hour of what is known; with calls of unknown cost, said with it (never read as the whole bill). */
const perHour = (usage: NonNullable<GameLog['usage']>): number | string => {
  const usd = Math.round((usage.cost.usd / usage.sessionSec) * 3600 * 100) / 100;
  return usage.unknownCalls ? `${usd} + ${usage.unknownCalls} calls of unknown cost` : usd;
};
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
  /** Whether it was put to one of them to keep or dump instead, the other being out of money (blind-auction.ts offer()). */
  offered: boolean;
  bids: { t: number; by: 'creator' | 'cohost'; amount: number }[];
  /** How it ended: null when nobody would bid and it was set aside. */
  sold: { t: number; winner: 'creator' | 'cohost'; price: number } | null;
  /** When the board first showed it over (sold or set aside), or when the next thing came. */
  settled: number;
}

/**
 * Each thing of an auction or a draft, from the boards in the log: its bids as the board showed them,
 * and how it ended. A leftover handed out at the end shows as a thing gone for nothing under the last
 * item's number, marked `handOut` (blind-auction.ts logEntry): those boards are no item's, or the last
 * item's talk after its sale would take in every hand-out and what was said to it.
 */
function itemsOf(game: GameLog): Item[] {
  const groups = new Map<number, Board[]>();
  for (const board of game.boards) if (board.itemNumber && board.handOut !== true) groups.set(board.itemNumber, [...(groups.get(board.itemNumber) ?? []), board]);
  const handedFrom = game.boards.find((board) => board.handOut === true)?.t ?? Infinity;
  const over = Math.min(game.boards.find((board) => board.phase === 'finished')?.t ?? game.seconds, handedFrom);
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
        offered: boards.some((board) => board.phase === 'choosing'),
        bids,
        sold: done?.lastResult?.winner ? { t: done.t, winner: done.lastResult.winner, price: done.lastResult.price } : null,
        settled: done?.t ?? boards.find((board, i) => i > 0 && board.phase === 'sold' && boards.slice(0, i).some((one) => one.phase === 'bidding'))?.t ?? groups.get(number + 1)?.[0]?.t ?? over,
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
 * the log holds as sent with a kind of its own ('note': a chain voice's silent notes, logged from
 * 2026-11-25 on). Its passing notes are added from their trace (see toldTexts).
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
  const told = toldTexts(game);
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
    // (Up to the reader's next line: the next thing read, or the first leftover handed out.)
    const until = Math.min(item.next, game.lines.find((line) => line.who === 'reader' && line.t > sold.t + 0.2)?.t ?? Infinity);
    const tail = game.lines.filter((line) => line.who !== 'reader' && line.from > sold.t + 0.2 && line.from < until).sort((a, b) => a.from - b.from);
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
  const reader = game.lines.filter((line) => line.who === 'reader');
  // The reveal of a secret category, found by the word in the reader's line (blind-auction.ts revealLine).
  const category = reader.find((line) => /\bcategory\b/i.test(line.text));
  // What was handed over without an auction, and whether the reader said each one's name doing it:
  // before the category, where there is one (the read-back after it names everything again). A thing
  // put to one of them to keep or dump was named as it went up, and the cohost or he chose: it was
  // never handed out (2026-11-25: it read as a leftover the reader never named).
  const leftovers = finalLineups(game)
    .map((held) => held.item)
    .filter((held) => !items.some((item) => same(item.name, held) && ((item.sold && item.auctioned && bidCount(item) > 0) || item.offered)));
  const handedIn = new Map<string, Line>();
  for (const held of leftovers) {
    const item = items.find((one) => same(one.name, held));
    const line = reader.find((one) => one.t > (item?.from ?? 0) + 0.5 && (!category || one.t < category.t) && saysTheName(one.text, held));
    if (line) handedIn.set(held, line);
  }
  const finished = game.boards.find((board) => board.phase === 'finished');
  // The game's last beat is what its Short ends on, not the talk after it (see gameEndsAt). In the
  // ending that asks for no line (rank 26) there is no verdict, and its last line is its last hand-out's.
  const ends = gameEndsAt(game);
  const itsInGame = cohost.filter((line) => line.from < ends);
  const verdict = finished ? itsInGame.find((line) => line.t > finished.t) : undefined;
  const passing = talk.filter((line) => !bidLines.has(line) && saysASum(line.text));
  const said = [...bidLines];
  const gaveUp = mode === 'auction' ? /\b(?:take|have|keep) (?:it|him|her|them|that)\b/i : /\byou got (?:it|him|her|them|that)\b/i;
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
    'leftovers read out by name %': pct(handedIn.size, leftovers.length),
    ...(mode === 'auction' ? { ...handOutRows(game, handedIn), ...buildOffRows(game, items) } : mysteryRows(game, category, afterCategory, ends)),
    ...guessRows(game, category),
    'lines that rush him': cohost.filter((line) => rushesHim(line.text)).length,
    'cues that name a thing before it is read': namedEarly(game).length,
    ...talkRows(game),
    ...judgedRows(game, judged),
    'its questions a minute': tenth(cohost.filter((line) => /\?/.test(line.text)).length / Math.max(0.1, game.seconds / 60)),
    'sums said in passing': passing.length,
    'contested items it weighs a bid on %': judged?.size ? pct(weighed, contested) : '',
    'lines with his name': name ? cohost.filter((line) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(line.text)).length : '',
    'words in its verdict': verdict ? wordsIn(verdict.text) : '',
    'words in its last line': itsInGame.length ? wordsIn(itsInGame.at(-1)!.text) : '',
    // From the end of the reader's line to its first sound (0 when it was already talking as the line ended).
    'the category line to its first words, s': category && afterCategory ? tenth(Math.max(0, afterCategory.from - (category.to ?? category.t))) : '',
    '$ an hour': game.usage ? perHour(game.usage) : '',
  };
  return rows;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whether a line names a thing, the way a sentence says it: its article dropped, as a whole word ("a tent" is not in "attention"). */
const saysTheName = (text: string, name: string): boolean => {
  const bare = name.toLowerCase().replace(/^(?:an?|the)\s+/, '').trim();
  return !!bare && new RegExp(`(?:^|[^a-z0-9])${escaped(bare)}(?:$|[^a-z0-9])`, 'i').test(text);
};

/** Both boards as the game ended: who holds what, and what it cost. */
function finalLineups(game: GameLog): { owner: 'creator' | 'cohost'; item: string; price: number }[] {
  const last = [...game.boards].reverse().find((board) => board.lineups);
  const lineups = (last?.lineups ?? {}) as Record<string, { item?: string; price?: number }[] | undefined>;
  return (['creator', 'cohost'] as const).flatMap((owner) => (lineups[owner] ?? []).filter((held) => held?.item).map((held) => ({ owner, item: held.item!, price: Number(held.price) || 0 })));
}

/** The board as it stood at a moment: the last one shown before it. */
const boardAt = (game: GameLog, t: number): Board | undefined => {
  let at: Board | undefined;
  for (const board of game.boards) {
    if (board.t > t) break;
    at = board;
  }
  return at;
};

/** The first line of the cohost's to begin after `from` and before `until`. */
const firstOfItsAfter = (game: GameLog, from: number, until: number) => game.lines.find((line) => line.who === 'cohost' && line.from >= from && line.from < until);

/** How long a line sounds, reckoned from its words, where the log does not say. */
const spokenFor = (line: Line) => 0.3 + wordsIn(line.text) * 0.35;
/** A line's last sound: where the log has it, and a cohost line's (which it does not) reckoned from its words. */
const lastSoundOf = (line: Line) => line.to ?? line.from + spokenFor(line);

/** What gameEndsAt keeps after the reader's last line, as the Short will play it (the numbers of src/render/whole-game.ts). */
const ENDS_WITHIN_SEC = 8;
const PAUSE_KEPT_SEC = 1.1;
const MOMENT_OVER_SEC = 6;
/**
 * Where its Short ends the game, by the same sums as shortSpan and lastWithin in
 * src/render/whole-game.ts (rank 48; kept apart here, since that module brings the whole renderer with
 * it): from the reader's last line once the game is over (its closing line, or the last thing read
 * back), what is said within about eight seconds as the Short will play it, a pause counting a second
 * at most; a silence of six seconds is the moment over. A line begun in that time is the game's however
 * long it runs (the rows that read it are there to catch a long one). The moment returned is where the
 * next conversation begins, and the rows about the game's last beat read only lines begun before it.
 * (Until 2026-11-25 they read the whole session: the chat after the game, or the thread the cohost
 * starts of its own once it is over, rank 23. That clock waits for eight seconds of quiet, so a silence
 * here always ends the game before it.) Infinity for a game that never finished.
 */
function gameEndsAt(game: GameLog): number {
  const finished = game.boards.find((board) => board.phase === 'finished');
  if (!finished) return Infinity;
  const closing = game.lines.filter((line) => line.who === 'reader' && line.t >= finished.t - 1).pop();
  const fromSec = closing ? lastSoundOf(closing) : finished.t;
  // His line in a real session logged without the ears' timing (before 2026-11-25) is in the log when it
  // was written down, about 0.8 s after he stopped (see heardSpan in game-log.ts): its sound is reckoned
  // back from there by its words. Taken at that moment, a long line of his read as a silence before it.
  const heardLate = game.real && !game.timed;
  const voiced = game.lines
    .filter((line) => line.who !== 'reader')
    .map((line) => (heardLate && line.who === 'creator' && line.to === undefined ? { from: line.t - 0.8 - spokenFor(line), to: line.t - 0.8 } : { from: line.from, to: lastSoundOf(line) }))
    .sort((a, b) => a.from - b.from);
  // (A line under the reader's last one is the game's, and the quiet is counted from its end.)
  let edge = voiced.reduce((end, one) => (one.from < fromSec ? Math.max(end, one.to) : end), fromSec);
  let played = 0;
  for (const one of voiced.filter((each) => each.from >= fromSec)) {
    const pause = Math.max(0, one.from - edge);
    if (pause >= MOMENT_OVER_SEC) return one.from;
    played += Math.min(pause, PAUSE_KEPT_SEC);
    if (played >= ENDS_WITHIN_SEC) return one.from;
    played += one.to - one.from;
    edge = Math.max(edge, one.to);
  }
  return Infinity;
}

/**
 * The build-off's leftovers, handed out one at a time at the end (rank 26): of the ones the reader
 * named, the share it had a line on before the reader's next line, and how long that line was.
 */
function handOutRows(game: GameLog, handedIn: Map<string, Line>): Rows {
  const reader = game.lines.filter((line) => line.who === 'reader');
  const lines = [...handedIn.values()].flatMap((read) => {
    const next = reader.find((line) => line.t > read.t + 0.1)?.t ?? (read.to ?? read.t) + 8;
    const its = firstOfItsAfter(game, read.from + 0.2, next);
    return its ? [its] : [];
  });
  return {
    'hand-outs it has a line on %': pct(lines.length, handedIn.size),
    'words in its line on a hand-out': mid(lines.map((line) => wordsIn(line.text))),
  };
}

/** The moves on the board, in order: each new high bid and each sale, with who made it. */
function movesOf(game: GameLog): { t: number; by: 'creator' | 'cohost'; kind: 'bid' | 'gave-up' }[] {
  const moves: { t: number; by: 'creator' | 'cohost'; kind: 'bid' | 'gave-up' }[] = [];
  let before: Board | undefined;
  for (const board of game.boards) {
    if (board.handOut !== true) {
      const bid = board.highBid;
      if (bid && (bid.by !== before?.highBid?.by || bid.amount !== before?.highBid?.amount || board.itemNumber !== before?.itemNumber)) moves.push({ t: board.t, by: bid.by, kind: 'bid' });
      // A sale gives the thing to the one who held the bid: the other one gave it up (or let the clock do it).
      const result = board.lastResult;
      if (board.phase === 'sold' && before?.phase === 'bidding' && result?.winner && before.highBid?.by === result.winner) moves.push({ t: board.t, by: result.winner === 'creator' ? 'cohost' : 'creator', kind: 'gave-up' });
    }
    before = board;
  }
  return moves;
}

/**
 * Its leans on its standing bid while he thinks (rank 25): a line of its own, not a move, once its bid
 * has stood 2.5 s, and the line of his it landed on, if its first sound fell within a second of his
 * spoken bid or give-up (4 of 6 such lines did, in the sessions before 2026-11-25).
 */
export function leaningLines(game: GameLog): { line: Line; landed: Line | null }[] {
  const moves = movesOf(game);
  // His lines that made a move: the board took his bid or his give-up within three seconds of the line being written down.
  const hisMoves = game.lines.filter((line) => line.who === 'creator' && moves.some((move) => move.by === 'creator' && move.t > line.t - 0.5 && move.t <= line.t + 3));
  return game.lines.flatMap((line) => {
    if (line.who !== 'cohost' || isBareMove(line.text)) return [];
    const board = boardAt(game, line.t);
    if (board?.phase !== 'bidding' || board.highBid?.by !== 'cohost') return [];
    const itsBid = moves.filter((move) => move.by === 'cohost' && move.kind === 'bid' && move.t <= line.t).pop();
    if (!itsBid || line.t - itsBid.t < 2.5 || moves.some((move) => move.by === 'cohost' && move.t > line.t - 0.2 && move.t <= line.t + 2)) return [];
    return [{ line, landed: hisMoves.find((move) => line.from >= move.from - 1 && line.from <= (move.to ?? move.t) + 1) ?? null }];
  });
}

/**
 * The build-off's own checks on the bidding: its leans that landed on his move (rank 25); a bid
 * weighed out loud (rank 28) while he holds the bid, and whether its number or its give-up follows
 * within four seconds of the line's end; a thing set aside that he did not walk away from himself
 * (rank 33); and the reader's answers about a thing (rank 43).
 */
function buildOffRows(game: GameLog, items: Item[]): Rows {
  const moves = movesOf(game);
  const his = game.lines.filter((line) => line.who === 'creator');
  const landed = leaningLines(game).filter((lean) => lean.landed);
  const weighs = game.lines.filter((line) => line.who === 'cohost' && weighsOutLoud(line.text) && boardAt(game, line.t)?.highBid?.by === 'creator');
  const answered = weighs.filter((line) => moves.some((move) => move.by === 'cohost' && move.t >= line.t && move.t <= line.t + 4 + wordsIn(line.text) * 0.3));
  // Set aside: put up, nobody bid, never sold. His "next" (or "skip") in the few seconds before is his say-so.
  const setAside = items.filter((item) => item.auctioned && !item.sold && bidCount(item) === 0);
  const unasked = setAside.filter((item) => !his.some((line) => line.t >= item.settled - 8 && line.t <= item.settled + 1 && /\b(?:next|skip)\b/i.test(line.text)));
  // His wins, and a cue that asked for its line before he had his 2.5 s (rank 3). A thing it could not
  // afford to answer is left out: there it says so at once (rank 7).
  const asked = askedCues(game);
  const early = items.filter((item) => {
    const sold = item.sold;
    if (!sold || sold.winner !== 'creator' || !item.auctioned) return false;
    const budget = Number(((boardAt(game, sold.t)?.budgets ?? {}) as Record<string, number>).cohost);
    if (Number.isFinite(budget) && budget <= sold.price) return false;
    return asked.some((cue) => cue.t >= sold.t - 0.05 && cue.t < sold.t + 2.5);
  });
  return {
    'cues asked within 2.5 s of his win': items.some((item) => item.sold?.winner === 'creator') ? early.length : '',
    'leans on its bid that land on his move': landed.length,
    'lines that weigh a bid out loud': weighs.length,
    'of those, its move within 4 s %': pct(answered.length, weighs.length),
    'things set aside without his say-so': unasked.length,
    ...readerAnswerRows(game, items),
  };
}

/**
 * The reader answering a question about the thing on the block, in a build-off (rank 43): a reader
 * line after the thing was read and before it was sold (the answer may well name the thing). Whether
 * the opening bid follows at once (in 16 of the references' 19, the very next line is the opening
 * bid), how soon the answer came after his question, and how many of the questions were the cohost's.
 */
function readerAnswerRows(game: GameLog, items: Item[]): Rows {
  const answers: { line: Line; item: Item }[] = [];
  for (const item of items.filter((one) => one.auctioned)) {
    const end = Math.min(item.sold?.t ?? item.settled, item.next);
    for (const line of game.lines) if (line.who === 'reader' && line.t > item.from + 0.5 && line.t < end) answers.push({ line, item });
  }
  const opened = answers.filter(({ line, item }) => !item.bids.some((bid) => bid.t < line.t) && item.bids.some((bid) => bid.t >= line.t && bid.t <= (line.to ?? line.t) + 6));
  const asked = answers.flatMap(({ line }) => {
    const question = game.lines.filter((one) => one.who !== 'reader' && one.text.includes('?') && one.from < line.t && line.t - (one.to ?? one.t) <= 8).pop();
    return question ? [{ question, line }] : [];
  });
  // (From his last sound by the ears' timing; a typed line is sent whole, at its own time.)
  const his = asked.filter(({ question }) => question.who === 'creator');
  return {
    'things the reader answered a question about': answers.length,
    'reader answers followed by the first bid %': pct(opened.length, answers.length),
    "his question to the reader's answer, s": his.length ? tenth(median(his.map(({ question, line }) => Math.max(0, line.t - (question.to ?? question.t))))) : '',
    'its questions to the reader': answers.length ? asked.filter(({ question }) => question.who === 'cohost').length : '',
  };
}

/**
 * The end of a mystery draft (rank 14): its first words on the reveal, the read-back of both lineups
 * (each reader line after the category, a thing or its price), its reaction to each, and how much it
 * says once the reader is done, up to where the game ends (`ends`, see gameEndsAt). And its talk about
 * the category before it (rank 15), by its words.
 */
function mysteryRows(game: GameLog, category: Line | undefined, afterCategory: Line | undefined, ends: number): Rows {
  const cohost = game.lines.filter((line) => line.who === 'cohost');
  const back = category ? game.lines.filter((line) => line.who === 'reader' && line.t > category.t + 0.1) : [];
  const held = finalLineups(game);
  const reactions = back.map((read, i) => firstOfItsAfter(game, read.from + 0.2, back[i + 1]?.t ?? (read.to ?? read.t) + 6));
  let twoRunning = 0;
  reactions.forEach((reaction, i) => {
    if (i > 0 && !reaction && !reactions[i - 1]) twoRunning += 1;
  });
  // What it said after the reader was done: after the last read-back line, or after the category line in a game with no read-back.
  const last = back.at(-1) ?? category;
  // Before the reveal: what it said about the category, and how.
  const before = cohost.filter((line) => line.t < (category?.t ?? Infinity));
  // (Its question for his guess is about the category too, and is no hunch of its own.)
  const hunches = before.filter((line) => !asksHisGuess(line.text)).map((line) => categorySentences(line.text)).filter((said) => said.length);
  const theirAsks = game.lines.filter((line) => line.who === 'creator' && line.t < (category?.t ?? Infinity) && asksWhatTheDraftIs(line.text));
  const firstRead = game.boards.find((board) => board.phase === 'bidding')?.t ?? Infinity;
  const toTheirAsk = theirAsks.flatMap((ask) => {
    const next = game.lines.find((line) => line.who === 'creator' && line.from > ask.from + 0.2)?.from ?? Infinity;
    const its = firstOfItsAfter(game, ask.from + 0.15, Math.min(next, ask.t + 12));
    return its ? [{ words: wordsIn(its.text), early: ask.t < firstRead }] : [];
  });
  // A hunch rides on a number or a reaction: another sentence in the line, or a number in it.
  const riding = before.filter((line) => !asksHisGuess(line.text) && categorySentences(line.text).length && (sentencesIn(line.text) > categorySentences(line.text).length || NUMBER.test(line.text)));
  return {
    'hunch lines, by its words': hunches.length,
    'of those, hedged or asked %': pct(hunches.filter((said) => said.some(saidAsAGuess)).length, hunches.length),
    'of those, said sure (definitely, clearly)': hunches.filter((said) => said.some(saidSure)).length,
    'of those, ten words or fewer %': pct(hunches.filter((said) => said.every((one) => wordsIn(one) <= 10)).length, hunches.length),
    'of those, with a number or a reaction %': pct(riding.length, hunches.length),
    'words in its answer to "what are we drafting"': mid(toTheirAsk.map((one) => one.words)),
    'the same, before the first thing is read': mid(toTheirAsk.filter((one) => one.early).map((one) => one.words)),
    'its questions about his guess': before.filter((line) => asksHisGuess(line.text)).length,
    'words in its line on the reveal': afterCategory ? wordsIn(afterCategory.text) : '',
    'read-back lines': category ? back.length : '',
    'things read back by name %': back.length ? pct(held.filter((one) => back.some((read) => saysTheName(read.text, one.item))).length, held.length) : '',
    'read-back lines it reacts to %': pct(reactions.filter(Boolean).length, back.length),
    'words in a read-back reaction': mid(reactions.flatMap((reaction) => (reaction ? [wordsIn(reaction.text)] : []))),
    'read-back lines two running with no word from it': back.length ? twoRunning : '',
    'its lines after the last read-back line': last ? cohost.filter((line) => line.from > last.t && line.from < ends).length : '',
  };
}

/**
 * Its guesses out loud at what is still to come, and whether it collected on them (rank 42): a line
 * that says what it is waiting for, before the game is over, and a later line of its own that says it
 * came or that it never did. Each later line pays off one guess.
 */
function guessRows(game: GameLog, category: Line | undefined): Rows {
  const over = Math.min(game.boards.find((board) => board.phase === 'finished')?.t ?? Infinity, category?.t ?? Infinity);
  const cohost = game.lines.filter((line) => line.who === 'cohost');
  const guesses = cohost.filter((line) => line.t < over && guessesWhatIsComing(line.text));
  const used = new Set<Line>();
  const collected = guesses.filter((guess) => {
    const paid = cohost.find((line) => line.t > guess.t + 0.5 && !used.has(line) && collectsOnAGuess(line.text));
    if (paid) used.add(paid);
    return !!paid;
  });
  return {
    'guesses at what is still to come': guesses.length,
    'guesses it collected on %': pct(collected.length, guesses.length),
  };
}

/**
 * Everything it was told in words, as text that a seal could leak through: the cues that asked for a
 * line (the producer's part), the notes the log holds as sent, and, in a chain log from before its
 * notes were logged as sent (2026-11-25), its passing notes from their trace ('chain: with this answer
 * only: a | b'). A log that has both would count each of those twice.
 */
function toldTexts(game: GameLog): { t: number; kind: string; text: string }[] {
  const notesLogged = game.cues.some((cue) => cue.kind === 'note');
  const passing = game.traces.flatMap((trace) => {
    if (notesLogged) return [];
    const notes = /^chain: with this answer only: (.*)$/s.exec(trace.what)?.[1];
    return notes ? notes.split(' | ').filter((one) => one.trim()).map((text) => ({ t: trace.t, kind: 'note', text })) : [];
  });
  return [...toldInWords(game), ...passing].sort((a, b) => a.t - b.t);
}

/**
 * The cues that name a thing of this game before the reader has read it out. The game's own rule is
 * that nobody, the cohost's model included, is told a thing before its reveal: a guess at what is still
 * to come is its own (rank 42). A thing counts as read from the first board that shows it (on the block
 * or on a lineup), or the first reader line that names it, less a second (the cue for a reveal can
 * leave a moment before the board).
 */
export function namedEarly(game: GameLog): { t: number; text: string; name: string }[] {
  const names = new Map<string, number>();
  const seen = (name: string, t: number) => names.set(name, Math.min(names.get(name) ?? Infinity, t));
  for (const board of game.boards) {
    if (board.item) seen(board.item, board.t);
    for (const side of Object.values((board.lineups ?? {}) as Record<string, { item?: string }[] | undefined>)) for (const held of side ?? []) if (held?.item) seen(held.item, board.t);
  }
  for (const held of finalLineups(game)) seen(held.item, Infinity);
  for (const [name, at] of names) {
    const read = game.lines.find((line) => line.who === 'reader' && saysTheName(line.text, name));
    if (read && read.t < at) names.set(name, read.t);
  }
  return toldTexts(game).flatMap((cue) => {
    const early = [...names].find(([name, at]) => cue.t < at - 1 && saysTheName(cue.text, name));
    return early ? [{ t: cue.t, text: cue.text, name: early[0] }] : [];
  });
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
  // Its guesses are counted from the game's own record of them (`guess` on the board), which takes a
  // guess said flat ("I'm Thor.") as well as asked. A line "Am I X?" is counted besides only when the
  // board took no guess as it was said (from half a second before the line to two and a half after):
  // a name that is not in the deck still went to him as a wrong guess.
  const guessBoards = game.boards.filter((board) => (board.guess as { name?: string } | null | undefined)?.name);
  let wrong = 0;
  for (const card of its) {
    const names = new Set<string>();
    for (const board of guessBoards) {
      const guess = board.guess as { name: string; right?: boolean };
      if (board.t >= card.dealtAt && board.t <= (card.settledAt ?? game.seconds) && guess.right === false) names.add(guess.name.toLowerCase());
    }
    for (const line of cohost.filter((one) => during(card, one) && !guessBoards.some((board) => board.t >= one.t - 0.5 && board.t <= one.t + 2.5))) {
      for (const said of line.text.matchAll(/\b[Aa]m I ((?:the )?[A-Z][\w'.-]*(?: [A-Z][\w'.-]*)*)\s*\?/g)) {
        const guessed = said[1]!.toLowerCase();
        if (card.name && !same(guessed, card.name)) names.add(guessed);
      }
    }
    wrong += names.size;
  }
  const waits = cards.slice(1).flatMap((card, i) => (cards[i]!.settledAt === null ? [] : [tenth(card.dealtAt - cards[i]!.settledAt!)]));
  // The first question or guess, from the first card going on: in the Shorts every card is on from the first word.
  const firstMove = game.boards.find((board) => Object.values((board.questions ?? {}) as Record<string, number>).some((n) => n > 0));
  const solved = its.filter((card) => card.gaveUp === false && card.moves !== null).map((card) => card.moves!);
  const list = (values: number[]): number | string => (values.length === 0 ? '' : values.length === 1 ? values[0]! : values.join(', '));
  // Hints on a card are free and are no question (rank 1): the most the board showed on each card, added up.
  const hinted = game.boards.some((board) => board.hints && typeof board.hints === 'object');
  const hintsOn = (card: Card) =>
    Math.max(0, ...game.boards.filter((board) => board.t >= card.dealtAt && board.t <= (card.settledAt ?? game.seconds)).map((board) => Number(((board.hints ?? {}) as Record<string, number>)[card.guesser]) || 0));
  // A cue that names the card on its own head while it is still guessing: from the deal until six
  // seconds before it first names the card itself (the engine's picker may hand it its own right guess).
  const leaks = its.flatMap((card) => {
    if (!card.name) return [];
    const guessedAt = Math.min(
      card.settledAt ?? game.seconds,
      guessBoards.find((board) => board.t >= card.dealtAt && same((board.guess as { name: string }).name, card.name))?.t ?? Infinity,
      cohost.find((line) => during(card, line) && saysTheName(line.text, card.name))?.t ?? Infinity,
    );
    return toldTexts(game).filter((cue) => cue.t >= card.dealtAt && cue.t < guessedAt - 6 && saysTheName(cue.text, card.name));
  });
  return {
    game: `${game.model}${game.real ? '' : ' (scripted)'}`,
    'words a line': median(counts),
    'lines of 3 words or fewer %': share(counts.filter((count) => count <= 3).length, counts.length),
    'first move at, s': firstMove && cards[0] ? tenth(Math.max(0, firstMove.t - cards[0].dealtAt)) : '',
    'its answers that are the bare word %': pct(answers.filter((line) => BARE_ANSWER.test(line.text)).length, answers.length),
    'words in an answer': mid(answers.map((line) => wordsIn(line.text))),
    'lines that say a count of questions': cohost.filter((line) => COUNT.test(line.text)).length,
    'lines that say give up': cohost.filter((line) => /\bgiv(?:e|ing) up\b/i.test(line.text)).length,
    'cards given up': cards.filter((card) => card.gaveUp === true).length,
    'lines that invite the next question': cohost.filter((line) => INVITES.test(line.text)).length,
    'lines that rush him': cohost.filter((line) => rushesHim(line.text)).length,
    'hints he was given': hinted ? his.reduce((sum, card) => sum + hintsOn(card), 0) : '',
    'hints it asked for': hinted ? its.reduce((sum, card) => sum + hintsOn(card), 0) : '',
    'his right guess to its first sound, s': list(confirmed.map((right) => tenth(right.gap))),
    'words in its line after his right guess': list(confirmed.map((right) => right.words)),
    'its moves to a solve': list(solved),
    'wrong names a card': its.length ? tenth(wrong / its.length) : '',
    'its questions that start on the question %': pct(asked.filter((line) => startsOnQuestion(line.text)).length, asked.length),
    'words in its question': mid(asked.map((line) => wordsIn(line.text))),
    'seconds between cards': list(waits),
    'cues that name the card on its head': its.length ? leaks.length : '',
    ...talkRows(game),
    '$ an hour': game.usage ? perHour(game.usage) : '',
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

/**
 * One game's column of the session's own record (see SESSION), from its traces and events. A row is
 * blank where the voice cannot write it: Gemini Live's cue handling on a chain voice, a chain's clock
 * on Gemini Live. Counted by the words the traces were written with on 2026-11-25 (gemini-live.ts,
 * socket.ts, chain-voice.ts): reword one and its row reads 0.
 */
export function sessionRows(game: GameLog): Rows {
  const traced = (pattern: RegExp) => game.traces.filter((trace) => pattern.test(trace.what)).length;
  const judged = (verdict: string) => game.traces.filter((trace) => trace.verdict === verdict).length;
  const chain = /^chain/i.test(game.model) || game.traces.some((trace) => trace.what.startsWith('chain: '));
  const gemini = /gemini/i.test(game.model);
  /** The median of a number a trace carries, over every trace of that kind; blank when there is none. */
  const ms = (pattern: RegExp, group = 1): number | string => {
    const values = game.traces.flatMap((trace) => {
      const m = pattern.exec(trace.what);
      return m ? [Number(m[group])] : [];
    });
    return values.length ? median(values) : '';
  };
  const cohost = game.lines.filter((line) => line.who === 'cohost');
  // What it was handed from memory as something to use in passing (not his words of this session, which it may throw back as said).
  const handed = game.memories.filter((memory) => ['memory', 'memory-opening', 'memory-summary'].includes(memory.type));
  const fromMemory = cohost.filter((line) => handed.some((memory) => memory.t <= line.t && sharedRun(line.text, memory.text, [], 6)));
  // Silences with no game on: more than ten seconds of nobody, before the first board or from ten
  // seconds after the last one (a cohost line's end is reckoned from its words: the log has its start).
  const firstBoard = game.boards[0]?.t ?? Infinity;
  const gameOver = (game.boards.at(-1)?.t ?? -Infinity) + 10;
  const voiced = [...game.lines].sort((a, b) => a.from - b.from);
  let heardUntil = -Infinity;
  let silences = 0;
  for (const line of voiced) {
    const [from, to] = [heardUntil, line.from];
    const noGame = Math.max(0, Math.min(to, firstBoard) - from) + Math.max(0, to - Math.max(from, gameOver));
    if (Number.isFinite(from) && noGame > 10) silences += 1;
    heardUntil = Math.max(heardUntil, lastSoundOf(line));
  }
  const kinds = new Map<string, number>();
  for (const one of game.initiatives) kinds.set(one.kind, (kinds.get(one.kind) ?? 0) + 1);
  const passing = game.traces.flatMap((trace) => /^chain: with this answer only: (.*)$/s.exec(trace.what)?.[1]?.split(' | ') ?? []);
  // Its quoted examples said back (rank 1 of the second judging of 2026-11-25): the session's own trace
  // of each, or, in a log from before that check, its lines set against the quoted lines of the examples
  // it was last shown, by the session's own test (recited in src/cohost/worn.ts: bids, give-ups and lines
  // under three words left out).
  const shown = game.traces
    .filter((trace) => trace.what.startsWith('shown at start: '))
    .map((trace) => ({ t: trace.t, lines: [...(/; examples (.*?); planted /s.exec(trace.what)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]!) }));
  const recitedTraced = traced(/^recited an example: /);
  const recitedFound = cohost.filter((line) => {
    const last = shown.filter((one) => one.t <= line.t).at(-1);
    return !!last?.lines.length && recited(line.text, last.lines) !== null;
  }).length;
  const geminiOnly = (value: number): number | string => (gemini ? value : '');
  const chainOnly = (value: number | string): number | string => (chain ? value : '');
  return {
    game: `${game.model}${game.real ? '' : ' (scripted)'}`,
    'cues swallowed and asked again': geminiOnly(traced(/^the cue was swallowed/)),
    'cues held: his voice on the microphone': geminiOnly(traced(/^cue held: their voice was on the microphone/)),
    'cues held: a reply of its own arriving': geminiOnly(traced(/^cue held: a reply of the service's own is arriving/)),
    'reactions not asked: it had answered in its own words': geminiOnly(traced(/^it answered them in its own words, so the reaction/)),
    'cues waiting for its answer to his question': traced(/^a cue waits for the answer to their question to begin/),
    'lines asked for after 1.2 s of nothing': traced(/^nothing came back in \d+ ms: asking for the line/),
    'times he caught it out': judged('caught'),
    'times he brought his own life in': judged('life'),
    'boasts of his held': judged('boast'),
    'his answers kept about him': game.memories.filter((memory) => memory.type === 'memory-answer').length,
    'his own life kept about him': game.memories.filter((memory) => memory.type === 'memory-life').length,
    'memories handed to it': handed.length,
    'lines that share six words with a memory': fromMemory.length,
    'lines it has said in its earlier sessions on this deck': traced(/as it has in earlier sessions on this deck/),
    'lines that are a quoted example': recitedTraced || recitedFound,
    'sentences said again': traced(/again, or near enough: told it is spent/),
    'AI teases told to tease back': traced(/^teased about being an AI \(/),
    'shots roasted': traced(/^this shot gets the roast/),
    'shots reversed': traced(/^this shot gets the reversal, not the roast/),
    'minutes with no game on': tenth((Math.min(firstBoard, game.seconds) + Math.max(0, game.seconds - gameOver)) / 60),
    'silences over 10 s with no game on': silences,
    'threads it started with no game on': game.initiatives.length ? `${game.initiatives.length} (${[...kinds].map(([kind, n]) => `${kind} ${n}`).join(', ')})` : 0,
    'chain: first sound after it was asked, ms': chainOnly(ms(/^chain: first sound (\d+) ms after it was asked/)),
    'chain: first word, ms': chainOnly(ms(/^chain: first sound \d+ ms after it was asked, first word at (-?\d+) ms/)),
    'chain: first sentence, ms': chainOnly(ms(/^chain: first sound \d+ ms after it was asked, first word at -?\d+ ms, first sentence at (-?\d+) ms/)),
    'chain: its first sound waited for its last line, ms': chainOnly(ms(/^chain: its first sound waited (\d+) ms for its last line/)),
    'chain: its first sound waited for his voice, ms': chainOnly(ms(/^chain: its first sound waited \d+ ms for its last line to be over and (\d+) ms for their voice/)),
    'chain: sentences left out': chainOnly(traced(/^chain: left out "/)),
    'chain: his name taken out': chainOnly(traced(/^chain: took their name out of "/)),
    'chain: notes passed with one answer only': chainOnly(passing.filter((one) => one.trim()).length),
    'chain: his lines under its own, not answered': chainOnly(traced(/^chain: ".*" came under its own line and is not answered/s)),
    'chain: lines written again for the board': chainOnly(traced(/^chain: a sentence of it was wrong about the board/)),
  };
}
