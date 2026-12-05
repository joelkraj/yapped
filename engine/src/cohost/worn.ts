import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * What the cohost has worn out on a deck before today.
 *
 * Its tastes are meant to last from game to game, and its sentences are not. But the reason written
 * for each thing it wants was kept and handed back with the thing every game, and came out as written:
 * "Big fire, and I'm the one holding it" in three sessions on two voices, "Useless without supplies"
 * in eight lines of four sessions, nineteen such lines in fifteen sessions (study of 2026-11-25). The
 * reasons are no longer handed over as wording (cohost/character.ts). This is the other half: three
 * words in a row that it has said in two or more earlier sessions on the same deck are known when a
 * session on that deck starts, and a line of its own that leans on one is caught.
 *
 * The runs are kept here, in code, and never listed to it: a word named to it is a word it says.
 *
 * And, since the second judging of 2026-11-25, what it wears out inside one session: a sentence said
 * again a moment later (saidAgain), and an example line it was shown said back as written (recited).
 */

const SMALL = new Set(['the', 'a', 'an', 'of', 'to', 'for', 'and', 'or', 'but', 'is', 'it', 'its', "it's", 'i', "i'm", 'you', "you're", 'your', 'my', 'me', 'that', "that's", 'this', 'in', 'on', 'at', 'with', 'not', 'no', 'so', 'do', 'got', 'get', 'have', 'what', 'are', 'was', 'be', 'just']);
const wordsOf = (line: string) => line.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9' -]/g, ' ').split(/\s+/).filter(Boolean);

/**
 * The threes of words in a row in a line that could be a habit: at least two of the three are not
 * small words. (The same test the chain voice makes of its last few lines: see wornOut in
 * live/chain-voice.ts.)
 */
export function runsOfThree(line: string): Set<string> {
  const words = wordsOf(line);
  const runs = new Set<string>();
  for (let i = 0; i + 3 <= words.length; i++) {
    const three = words.slice(i, i + 3);
    if (three.filter((word) => !SMALL.has(word)).length >= 2) runs.add(three.join(' '));
  }
  return runs;
}

/**
 * A number, as it is said or written: a bid or a price, which every game on the deck is full of.
 * (Not "one", which is mostly not a number: "the one holding it", "I want that one". A bid of one is
 * caught by the words around it.)
 */
const NUMBER = /^(?:\d+|zero|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|hundred)$/;
/** The words a move is made with. A run with one in it is the game being played, not a habit. */
const MOVE_WORDS = new Set(['take', 'yours', 'pass', 'bid', 'bids', 'bidding', 'dollar', 'dollars', 'buck', 'bucks', 'sold', 'deal']);
/** And how a bid opens. */
const BID_OPENS = /\bi'll go\b/;

/**
 * Which runs are no habit on this deck: the names of its things (every game on a bunker deck says
 * "a golden retriever"), a number, and the words of a move. `named` is every text the deck names
 * its things in: its title, what is being built, each item's name, other names and blurb.
 */
export function plainOnDeck(named: string[]): (run: string) => boolean {
  const deck = new Set(named.flatMap((text) => wordsOf(text)).filter((word) => !SMALL.has(word)));
  return (run) => {
    const words = run.split(' ');
    return BID_OPENS.test(run) || words.some((word) => NUMBER.test(word) || MOVE_WORDS.has(word)) || words.filter((word) => deck.has(word)).length >= 2;
  };
}

/** The runs that come up in two or more of these sessions (each a session's lines), leaving out what `plain` says is no habit. */
export function wornIn(sessions: string[][], plain: (run: string) => boolean = () => false): Set<string> {
  const seenIn = new Map<string, number>();
  for (const lines of sessions) {
    const mine = new Set<string>();
    for (const line of lines) for (const run of runsOfThree(line)) mine.add(run);
    for (const run of mine) if (!plain(run)) seenIn.set(run, (seenIn.get(run) ?? 0) + 1);
  }
  return new Set([...seenIn].filter(([, sessions]) => sessions >= 2).map(([run]) => run));
}

/**
 * The cohost's lines in earlier sessions on a deck, read from the session logs (one file a session,
 * named by when it began, so the latest come last). A session is on the deck when its board carries
 * the deck's title; it is this cohost's unless its log says otherwise (logs from before 2026-11-25 do
 * not say whose they are). Only the latest `most` logs are read: this runs as a session starts.
 */
export async function earlierLines(dir: string, title: string, options: { except?: string; persona?: string; most?: number } = {}): Promise<string[][]> {
  let files: string[];
  try {
    files = (await fsp.readdir(dir)).filter((file) => /^\d{4}-\d\d-\d\dT.*\.jsonl$/.test(file) && file !== options.except).sort().slice(-(options.most ?? 40));
  } catch {
    return [];
  }
  const sessions: string[][] = [];
  for (const file of files) {
    const raw = await fsp.readFile(path.join(dir, file), 'utf8').catch(() => '');
    // (Most logs are other decks: the title is looked for before a line of it is parsed.)
    if (!raw.includes(JSON.stringify(title))) continue;
    let onDeck = false;
    let whose = '';
    const lines: string[] = [];
    for (const row of raw.split('\n')) {
      const said = row.includes('"type":"cohost-said"');
      if (!said && !row.includes('"type":"game"') && !row.includes('"type":"session"')) continue;
      try {
        const entry = JSON.parse(row) as { type?: string; title?: string; text?: string; persona?: string };
        if (entry.type === 'game' && entry.title === title) onDeck = true;
        else if (entry.type === 'session' && entry.persona) whose = entry.persona;
        else if (entry.type === 'cohost-said' && entry.text?.trim()) lines.push(entry.text.trim());
      } catch {
        // A line cut short as the session ended: the rest of the log is still good.
      }
    }
    if (onDeck && lines.length && (!whose || !options.persona || whose === options.persona)) sessions.push(lines);
  }
  return sessions;
}

/**
 * The words of everyday talk. A run made only of these and small words ("I don't know", "oh come on",
 * "I feel like") is how anyone talks, and is never rested across decks: the creator decided its opinions
 * are hedged the way people hedge them (2026-11-25). A habit has a word of its own in it: "says the
 * guy", "who wants that", "saving my money".
 */
const EVERYDAY = new Set(['oh', 'come', 'yeah', 'yes', 'okay', 'ok', 'wait', 'well', 'eh', 'um', 'uh', 'hm', 'huh', 'know', "don't", 'think', 'feel', 'like', 'mean', 'guess', 'really', 'actually', 'right', 'sure', 'god', 'gonna', "i'll", "i've", "i'd", 'one', 'go', 'there', 'here', 'now', 'see', 'look', 'good', 'bad', 'nice', 'fine', 'maybe', 'all', 'how', 'why', 'want']);
const everyday = (run: string) => run.split(' ').every((word) => SMALL.has(word) || EVERYDAY.has(word));

/** How many recent sessions, on any deck, are read for what it has worn out lately (see recentLines). */
export const RECENT_SESSIONS = 12;

/**
 * Its lines in its latest sessions on any deck, newest last: up to `most` sessions that have lines of
 * its own, read from the newest log back. Who Am I is left out (its questions are built alike on
 * purpose), and so is a log that says it is another persona's. A run said in two of these is rested
 * (see wornAcross) and comes back once it has not been said for that many sessions: a signature line
 * after a rest, not every game. (Persona proposal 1 of research/gremlin-review.md, approved 2026-12-05:
 * "Says the guy who..." in 3 of 8 auctions, "Who wants that?", "I'm saving my money" in 7 sessions.)
 */
export async function recentLines(dir: string, options: { except?: string; persona?: string; most?: number } = {}): Promise<string[][]> {
  let files: string[];
  try {
    files = (await fsp.readdir(dir)).filter((file) => /^\d{4}-\d\d-\d\dT.*\.jsonl$/.test(file) && file !== options.except).sort().reverse();
  } catch {
    return [];
  }
  const sessions: string[][] = [];
  for (const file of files) {
    if (sessions.length >= (options.most ?? RECENT_SESSIONS)) break;
    const raw = await fsp.readFile(path.join(dir, file), 'utf8').catch(() => '');
    if (!raw.includes('"type":"cohost-said"') || /"format":"who-am-i/.test(raw)) continue;
    let whose = '';
    const lines: string[] = [];
    for (const row of raw.split('\n')) {
      const said = row.includes('"type":"cohost-said"');
      if (!said && !row.includes('"type":"session"')) continue;
      try {
        const entry = JSON.parse(row) as { type?: string; text?: string; persona?: string };
        if (entry.type === 'session' && entry.persona) whose = entry.persona;
        else if (said && entry.text?.trim()) lines.push(entry.text.trim());
      } catch {
        // A line cut short as the session ended.
      }
    }
    if (lines.length && (!whose || !options.persona || whose === options.persona)) sessions.push(lines);
  }
  return sessions.reverse();
}

/** The runs said in two or more of its recent sessions on any deck, leaving out what is plain on this deck and everyday talk. */
export function wornAcross(sessions: string[][], plain: (run: string) => boolean = () => false): Set<string> {
  return wornIn(sessions, (run) => plain(run) || everyday(run));
}

/** How many of its lines go by before it is told again that it has said one of these before. */
const TOLD_EVERY_LINES = 8;
/**
 * What it is told when a line of its own leaned on a run from earlier sessions. The run is not named:
 * it has just said it, and named back to it, it is said again.
 */
export const SAID_BEFORE = 'Part of your last line was what you said about this in earlier games, nearly word for word, and they have heard it. Keep what you think of the thing: from here, say it from another side, in words you have not used.';

/** The same, for a run worn out across its recent games on other decks: not "about this", which it was not. */
export const SAID_LATELY = 'Part of your last line is something you have said in your last few games, nearly word for word, and they have heard it. Keep what you think: from here, say it in words you have not used lately.';

/**
 * Says which of the cohost's finished lines lean on a run it wore out in earlier sessions, and when it is
 * to be told so. `lately` are the runs worn out across decks only (see wornAcross): their note says so.
 */
export function createWorn(runs: ReadonlySet<string>, lately: ReadonlySet<string> = new Set()) {
  let since = TOLD_EVERY_LINES; // lines finished since it was last told
  return {
    /** A finished line: the worn run it leans on, when it is to be told about it now; else null. */
    said(line: string): string | null {
      since += 1;
      if ((!runs.size && !lately.size) || since < TOLD_EVERY_LINES) return null;
      const found = [...runsOfThree(line)].find((run) => runs.has(run) || lately.has(run)) ?? null;
      if (found) since = 0;
      return found;
    },
    /** What it is told about a run said() found. */
    note(run: string): string {
      return runs.has(run) || !lately.has(run) ? SAID_BEFORE : SAID_LATELY;
    },
  };
}

/**
 * How alike two lines are, 0 to 1, by the pairs of words they share. (The game's own test for a line
 * said again, kept in game/blind-auction.ts until 2026-11-25; here so that the session can make it of
 * every line, in every game and on every voice.)
 */
export function alike(a: string, b: string): number {
  const pairs = (line: string) => {
    const words = line.toLowerCase().replace(/[’`]/g, "'").match(/[a-z']+/g) ?? [];
    return new Set(words.length > 1 ? words.slice(0, -1).map((word, i) => `${word} ${words[i + 1]}`) : words);
  };
  const [x, y] = [pairs(a), pairs(b)];
  const shared = [...x].filter((pair) => y.has(pair)).length;
  return x.size && y.size ? shared / (x.size + y.size - shared) : 0;
}

const sentencesOf = (line: string) => line.split(/(?<=[.!?…])\s+/).map((sentence) => sentence.trim()).filter(Boolean);
/** The words a thing is given up with. */
const GIVES_UP = /\b(?:take it|have it|keep it|all yours|it'?s yours|take (?:him|her|that)|have (?:him|her|that)|you got it|i pass)\b/;
/**
 * A sentence that is only a move: four words or fewer with a number in it, a bid's opening, or the words
 * a thing is given up with. Bare moves are meant to sound alike. ("One" is not a number here, as above:
 * "I have one dollar." was said twice in 15 s in test game auction-gemini-scripted, t=141.1 and 155.8.)
 */
const onlyAMove = (sentence: string) => {
  const words = wordsOf(sentence);
  return words.length <= 4 && (/\d|\$/.test(sentence) || words.some((word) => NUMBER.test(word)) || BID_OPENS.test(words.join(' ')) || GIVES_UP.test(words.join(' ')));
};

/**
 * A sentence of this line that it said a moment ago, or near enough: 0.7 alike a sentence of one of its
 * `earlier` lines (the session keeps its last twelve). Null when there is none. Sentences under three
 * words and bare moves do not count.
 *
 * (Second judging of 2026-11-25, rank 4: "I can't. I have one dollar." twice in auction-gemini-scripted,
 * "The bid's already at four." twice 2.5 s apart in auction-gemini-replay. The game's own check rode only
 * on its sale cues, and the session's only on an exact sentence once a game was over.)
 */
export function saidAgain(line: string, earlier: string[]): string | null {
  const before = earlier.flatMap(sentencesOf).filter((sentence) => wordsOf(sentence).length >= 3);
  for (const sentence of sentencesOf(line)) {
    if (wordsOf(sentence).length < 3 || onlyAMove(sentence)) continue;
    if (before.some((one) => alike(sentence, one) >= 0.7)) return sentence;
  }
  return null;
}
/** What it is told when it has. Its sentence is not quoted back to it: a line quoted to it is a line it says. */
export const SPENT = 'You just said one of your own sentences again, or near enough, and they heard it both times. It is spent: not again, and not a version of it.';

const runsOfFive = (line: string) => {
  const words = wordsOf(line);
  return new Set(words.length >= 5 ? words.slice(0, -4).map((_, i) => words.slice(i, i + 5).join(' ')) : []);
};
/**
 * Which of the example lines this session was shown (`examples`: their spoken words, see recitable in
 * cohost/persona.ts) a finished line of its own recites: 0.7 alike the line or one of its sentences, or
 * five words of it in the same order. Null for none, and for a line that is only a move. Examples under
 * three words are left out: "Nope." is how anyone says no.
 *
 * (Second judging of 2026-11-25, rank 1: its quoted examples came out word for word where they did not
 * fit. "I hate that that was smart." when he credited Gremlin's own pick, auction-haiku-scripted t=124.0;
 * "I didn't even want it. I wanted you to pay." just after it had paid $6 itself, auction-gemini-scripted
 * t=43.2. What it was shown was only logged, and nothing compared a line with it.)
 */
export function recited(line: string, examples: string[]): string | null {
  if (wordsOf(line).length < 3 || onlyAMove(line)) return null;
  const sentences = sentencesOf(line).filter((sentence) => wordsOf(sentence).length >= 3);
  const fives = runsOfFive(line);
  for (const example of examples) {
    if (wordsOf(example).length < 3) continue;
    if (alike(line, example) >= 0.7 || sentences.some((sentence) => alike(sentence, example) >= 0.7)) return example;
    for (const run of runsOfFive(example)) if (fives.has(run)) return example;
  }
  return null;
}
/** What it is told when a line of its own was one of its examples. The example is not named: named back to it, it is said again. */
export const RECITED = 'That line was one of your examples, word for word. From now on, your own words.';
