import type { GameItem, WhoAmIDeck } from '@yapped/shared';
// (who-am-i.ts plays from this file's table too: the two load each other, which is safe only while
// neither uses the other's exports at the top level, outside a function.)
import { namesCard, sameQuestion, tokens, type Answer } from './who-am-i.js';

/**
 * What every name in a deck answers to each of the deck's wide questions: written once a deck by the
 * careful model, and kept by the engine for the cohost's own card.
 *
 * With it the engine holds the names its card can still be, asks the question that splits them most
 * evenly and guesses when two are left. Before it, every move came from the fastest small model with
 * thinking off, under two orders that contradicted each other ("Guess early", "do not guess early"):
 * the cohost took 12, 12, 9 and 5 moves over four cards with 2.75 wrong names a card, six names in a
 * row once, two of them not in the deck, and it proposed names that clashed with answers it had been
 * given. In the reference Shorts a card is solved in 5.5 moves, the first guess comes after 3.5
 * questions and is right 59% of the time, and there are 0.9 wrong names a card (study of 2026-11-25).
 * The table itself is untried against a real game.
 */
export type AnswerTable = {
  /** The questions, in the order of each name's letters. */
  questions: string[];
  /** By card id: one letter a question, y, n or k (kind of, arguable or not known: it rules nothing out). */
  cells: Map<string, string>;
};

export const TABLE_WRITER = `You are preparing a game of Who Am I. One player has a card on their head with a name on it and works out which name it is by asking yes-or-no questions; a friend who can see the card answers. You are given every name in the game and the questions the guesser will ask.

For each name, give the answer that friend would give to each question, in the order the questions are numbered: y for yes, n for no, k for kind of. Write y or n only where nobody who knows the name would answer otherwise. Write k wherever people would honestly argue it, wherever it depends on the version or the film, and wherever you are not sure: a wrong y or n loses the game, and a k costs nothing.

One line for each name: the name exactly as it is given, a colon, then the letters in groups of five with a space between the groups. As many letters as there are questions. Every name, and nothing else.`;

/** What the careful model is given: the questions numbered, and each name with what the deck says of it. */
export const tableAsk = (deck: WhoAmIDeck): string =>
  `The cards are ${deck.noun}s.\nQuestions:\n${(deck.openers ?? []).map((question, i) => `${i + 1}. ${question}`).join('\n')}\nNames (what is in square brackets describes the name and is not part of it):\n${deck.items.map((item) => `${item.name}${item.blurb ? ` [${item.blurb}]` : ''}`).join('\n')}`;

/** A table has to cover this share of the names to be worth playing from. A name it leaves out is never ruled out. */
const ENOUGH_NAMES = 0.6;

/**
 * The table in a reply, or null when there is not enough of one. A line whose letters do not number
 * the questions is dropped whole: one letter out of place would shift every answer after it.
 */
export function readTable(reply: string | null, deck: WhoAmIDeck): AnswerTable | null {
  const questions = deck.openers ?? [];
  if (!reply || questions.length < 2) return null;
  const key = (name: string) => tokens(name).filter((word, i) => i !== 0 || word !== 'the').join('');
  const cells = new Map<string, string>();
  for (const line of reply.split(/\r?\n/)) {
    // (The last colon: a name may have one of its own.)
    const cut = line.lastIndexOf(':');
    if (cut < 1) continue;
    const letters = line.slice(cut + 1).replace(/[\s,|]/g, '').toLowerCase();
    if (letters.length !== questions.length || /[^ynk]/.test(letters)) continue;
    // (A bullet or a number put in front of the name is not part of it; a name that starts with a digit keeps it.)
    const name = line.slice(0, cut).replace(/^\s*(?:[-*]\s+|\d+[.)]\s+)?/, '').replace(/\s*\[.*$/, '').trim();
    const item = deck.items.find((one) => [one.name, ...(one.aliases ?? [])].some((candidate) => key(candidate) === key(name))) ?? deck.items.find((one) => namesCard(name, one));
    if (item && !cells.has(item.id)) cells.set(item.id, letters);
  }
  return cells.size >= Math.ceil(deck.items.length * ENOUGH_NAMES) ? { questions, cells } : null;
}

const tables = new Map<string, Promise<AnswerTable | null>>();

/**
 * The table for a deck, asked for once and kept for as long as the engine runs: every game on the deck
 * after the first has it from the start. A table that could not be had is not kept, so the next game
 * asks again. (Keyed by the deck's questions and names as well as its id: an edited deck is a new one.)
 */
export function tableFor(deck: WhoAmIDeck, ask: (system: string, user: string) => Promise<string | null>): Promise<AnswerTable | null> {
  if ((deck.openers ?? []).length < 2) return Promise.resolve(null);
  const key = [deck.id, ...(deck.openers ?? []), ...deck.items.map((item) => item.name)].join('\n');
  const had = tables.get(key);
  if (had) return had;
  const asked = Promise.resolve()
    .then(() => ask(TABLE_WRITER, tableAsk(deck)))
    .then((reply) => readTable(reply, deck))
    .catch(() => null)
    .then((table) => {
      if (!table) tables.delete(key);
      return table;
    });
  tables.set(key, asked);
  return asked;
}

/** Which column of the table a question is, or -1 for one the table does not have. */
const columnOf = (table: AnswerTable, question: string) => table.questions.findIndex((one) => sameQuestion(one, question));

/**
 * The names an answer rules out, of the ones still possible. Null for a question the table does not
 * have; nothing for a hedge, which rules nothing out.
 */
export function ruledOutBy(table: AnswerTable, question: string, answer: Answer, left: GameItem[]): GameItem[] | null {
  const column = columnOf(table, question);
  if (column < 0) return null;
  if (answer === 'kind of') return [];
  const against = answer === 'yes' ? 'n' : 'y';
  return left.filter((item) => table.cells.get(item.id)?.[column] === against);
}

/**
 * The questions not yet asked that split the names still possible most evenly: the one that does it
 * best, and any within one name of it when there is that much to split (so that a card does not open
 * on the same question every game). None when no question left tells any two of them apart.
 */
export function splitters(table: AnswerTable, left: GameItem[], asked: string[]): string[] {
  let best = 0;
  const scored = table.questions.map((question, column) => {
    if (asked.some((before) => sameQuestion(before, question))) return { question, split: 0 };
    let yes = 0;
    let no = 0;
    for (const item of left) {
      const cell = table.cells.get(item.id)?.[column];
      if (cell === 'y') yes += 1;
      else if (cell === 'n') no += 1;
    }
    const split = Math.min(yes, no);
    best = Math.max(best, split);
    return { question, split };
  });
  if (!best) return [];
  return scored.filter((one) => one.split >= (best >= 3 ? best - 1 : best)).map((one) => one.question);
}

/** Whether every name left gives the same plain answer to a question: asking it would tell the guesser nothing. */
export function answerKnown(table: AnswerTable, question: string, left: GameItem[]): boolean {
  const column = columnOf(table, question);
  if (column < 0 || !left.length) return false;
  const first = table.cells.get(left[0]!.id)?.[column] ?? 'k';
  return first !== 'k' && left.every((item) => table.cells.get(item.id)?.[column] === first);
}

/**
 * When no question splits them: the questions not yet asked whose answer could still rule a name out
 * (some of the names left are a plain yes or no to it, and the rest a kind of), the ones with the most
 * plain answers first. A question every name left answers alike is never among them: its answer is
 * already known.
 */
export function tellers(table: AnswerTable, left: GameItem[], asked: string[]): string[] {
  return table.questions
    .map((question, column) => {
      const cells = left.map((item) => table.cells.get(item.id)?.[column] ?? 'k');
      const plain = cells.filter((cell) => cell !== 'k').length;
      return { question, plain, mixed: new Set(cells).size > 1 };
    })
    .filter((one) => one.mixed && !asked.some((before) => sameQuestion(before, one.question)))
    .sort((a, b) => b.plain - a.plain)
    .map((one) => one.question);
}
