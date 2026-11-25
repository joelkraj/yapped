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

/** How many of its lines go by before it is told again that it has said one of these before. */
const TOLD_EVERY_LINES = 8;
/**
 * What it is told when a line of its own leaned on a run from earlier sessions. The run is not named:
 * it has just said it, and named back to it, it is said again.
 */
export const SAID_BEFORE = 'Part of your last line was what you said about this in earlier games, nearly word for word, and they have heard it. Keep what you think of the thing: from here, say it from another side, in words you have not used.';

/** Says which of the cohost's finished lines lean on a run it wore out in earlier sessions, and when it is to be told so. */
export function createWorn(runs: ReadonlySet<string>) {
  let since = TOLD_EVERY_LINES; // lines finished since it was last told
  return {
    /** A finished line: the worn run it leans on, when it is to be told about it now; else null. */
    said(line: string): string | null {
      since += 1;
      if (!runs.size || since < TOLD_EVERY_LINES) return null;
      const found = [...runsOfThree(line)].find((run) => runs.has(run)) ?? null;
      if (found) since = 0;
      return found;
    },
  };
}
