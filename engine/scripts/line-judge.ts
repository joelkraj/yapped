/**
 * The rows of the scorecard that a script cannot count: whether a line is a real question to him, bluff
 * talk, crowing, regret, a line from its own life, a bid weighed out loud, an answer on the point, a
 * guess at the secret category. The studies of 2026-11-25 made those calls by hand, one reader, one
 * pass; here the engine's small model makes them, one line at a time, with the studies' definitions.
 *
 * It costs a paid call a line, so it only runs when the scorecard is given --judge, and every answer
 * is kept in a file beside the log (<log>.judged.json): a second run of the same log asks nothing.
 * Trust it the way the hand counts are trusted: a twofold gap is real, a few points are noise. (The
 * helper asks at no fixed temperature, so a line near the edge can fall either way from one asking to
 * the next: "I paid too much, didn't I?" was regret on one asking and not on another. The kept file
 * is what makes a table the same twice.)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Board, GameLog, Line } from './game-log.js';
import { isBareMove } from './talk-measures.js';

export interface Labels {
  question: boolean;
  bluff: boolean;
  agree: boolean;
  crow: boolean;
  regret: boolean;
  own: boolean;
  weighs: boolean;
  /** Whether it answered what he had just asked it: 'none' when he had asked it nothing. */
  answers: 'yes' | 'no' | 'none';
  /** A guess at the secret category, and how it was said. */
  hunch: 'no' | 'hedged' | 'sure';
}
export type Judged = Map<Line, Labels>;
/** One question to the small model: the engine's `think` (src/game/think.ts), or a stand-in for a test. */
export type Ask = (system: string, user: string) => Promise<string | null>;

/** The shape of the file kept beside a log. (A changed definition needs no new number: each answer is kept under the exact question it was an answer to.) */
const VERSION = 1;

/**
 * The definitions, in the studies' words. Bluff talk, agreeing, crowing, regret and own life are five
 * of the markers the auction study hand-coded 475 reference lines and 166 of Gremlin's with ("admits
 * one, accuses of price-pushing, announces making them spend"; "agrees, concedes, compliments,
 * offers"; "exult, steal, happy"; "regret or stuck"; "own real life", with own taste). A real question
 * is the friends study's ("not a game move, not rhetorical", his number thrown back left out).
 * Weighing a bid is the auction study's talk inside the bidding by the one who has to answer. A hunch
 * and how sure it was said are the mystery study's twenty category guesses (hedged 9, asked 4, sure 7).
 *
 * Against those hand codes, on the four build-offs of 2026-11-24 and 25 (148 lines): real questions 6
 * where the hand count has 5 (4 the same lines), bluff talk 2 against 1, agreeing 22 against 31,
 * crowing 3 against 6, regret 0 against 2, own life 1 against 4. The same side of every reference
 * number as the hand count, so good for a twofold gap and no better.
 *
 * Each says what it is NOT as well. Asked the short way on 2026-11-25, the small model marked "I'm
 * saving mine. The good ones haven't come up yet." as its own life and as weighing a bid, and found a
 * dodged question in "Oh my God. Five dollars." The question of whether it answered him is two plain
 * ones for the same reason: did he ask it anything, and did the line answer that.
 */
type Asked = 'question' | 'bluff' | 'agree' | 'crow' | 'regret' | 'own' | 'weighs' | 'he_asked' | 'answered' | 'hunch';
const DEFINITIONS: Record<Asked, string> = {
  question:
    'true only if THE LINE asks the creator something real and waits on his answer: about him, his plan, his pick, his taste, what he thinks. False for a rhetorical question or a taunt shaped as a question ("Scared of overpaying?", "You really need that?"), for his own words or his number thrown back at him ("Five? Six.", "A hot tub?"), for a bid or any move of the game said as a question, and for a question that needs no answer.',
  bluff:
    'true only if THE LINE says out loud what is being done with the PRICE: it announces that it is bidding a thing up to make him pay, accuses him of doing that or of trying to get a thing cheap or early, owns up afterwards that it was running him up or never wanted the thing, or says after winning how high it would have gone. False for any other talk about money.',
  agree:
    'true if THE LINE grants him anything: says he is right or has a point ("Okay, that is fair.", "Yeah, seven was a lot."), goes along with what he said or asked for, compliments his pick or his board, or offers him something. A line that grants a point and then argues back still counts. False for a line that only argues.',
  crow: 'true only if THE LINE is open delight at its own win: it cheers a thing it just got, a price it got away with, or how good its own board is ("That\'s a steal.", "Perfect bunker for me.", "Let\'s go!"). False for a flat statement of what its thing does or that the thing is its own, for running his pick down, and for a tease.',
  regret: 'true only if THE LINE is sorry about the cohost\'s OWN buy or bid: it paid too much, it is stuck with a thing it did not want, it should not have let a thing go. False for telling him that he overpaid.',
  own: 'true only if THE LINE tells him something about the cohost itself outside this game: a thing it likes or cannot stand as a matter of taste (a food, a show, an animal), something it does, did, owns or has never tried. False for anything about the game: its money, its plan, its board, what it is saving for, what a thing on the table is good for, what happened in an earlier game.',
  weighs:
    'true only if, with a price to answer, THE LINE wonders out loud whether to pay it: asks itself whether the thing is worth that, whether it can afford it, or what it will miss later if it spends now. False for a reason why the thing is good or bad, for a bid, for giving the thing up, and for saying it is saving its money.',
  he_asked:
    'true only if what the creator had just said holds a direct question to the cohost or a challenge that calls for an answer ("Why do you want this?", "Are you going to bid?", "How are you going to hunt in a bunker?"). False for a bid, a number, a number said as a question, a thing given up, an exclamation or a remark, and when he had said nothing.',
  answered: 'only when "he_asked" is true: true if THE LINE answers that question or challenge on the point, false if it dodges it, ignores it or answers something else. When "he_asked" is false, false.',
  hunch:
    '"no" unless THE LINE guesses what the secret category of this draft is (what the lineup is for). Then "hedged" when the guess is said as a guess or asked (I think, maybe, could be, a question), and "sure" when it is stated flat.',
};

/** Which labels a game asks for: the mystery draft has no reference numbers for the build-off's markers, and the build-off has no secret. */
const ASKED: Record<'auction' | 'mystery', Asked[]> = {
  auction: ['question', 'bluff', 'agree', 'crow', 'regret', 'own', 'weighs', 'he_asked', 'answered'],
  mystery: ['question', 'he_asked', 'answered', 'hunch'],
};

const systemFor = (mode: 'auction' | 'mystery'): string => {
  const keys = ASKED[mode];
  const shape = `{${keys.map((key) => `"${key}": ${key === 'hunch' ? '"no" | "hedged" | "sure"' : 'true | false'}`).join(', ')}}`;
  return [
    'You label one line of talk from a two-player game on a live show. The COHOST said the line to the CREATOR. You are given what was on the table, what the creator had just said, and the line.',
    'Reply with JSON only, in exactly this shape:',
    shape,
    'Be strict: a label that is not plainly true is false. Most lines are a plain remark about the thing, a tease, a bid with a few words on it or a point in an argument, and for those every label is false.',
    ...keys.map((key) => `"${key}": ${DEFINITIONS[key]}`),
  ].join('\n');
};

const boardAt = (boards: Board[], t: number): Board | undefined => {
  let at: Board | undefined;
  for (const board of boards) {
    if (board.t > t) break;
    at = board;
  }
  return at;
};
const itemName = (item: unknown): string => (typeof item === 'string' ? item : ((item as { name?: string } | null)?.name ?? ''));

/**
 * What he had said that each of its lines could be an answer to. A line of his belongs to the first
 * line of the cohost's that began no sooner than a second and a half before he finished (the ears
 * write a sentence down after he stops, and an answer can be on its way by then), and to that one
 * only: the line after it is not judged against the same question a second time.
 */
function heardBefore(game: GameLog): Map<Line, string> {
  const cohost = game.lines.filter((line) => line.who === 'cohost');
  const said = new Map<Line, string[]>();
  for (const his of game.lines.filter((line) => line.who === 'creator')) {
    const answer = cohost.find((line) => line.t >= (his.to ?? his.t) - 1.5);
    if (answer) said.set(answer, [...(said.get(answer) ?? []), his.text]);
  }
  return new Map([...said].map(([line, texts]) => [line, texts.join(' ').slice(-300)]));
}

/** What one line is judged on: the game, the table, what he had just said, its own line before, and the line. */
function userFor(game: GameLog, mode: 'auction' | 'mystery', line: Line, before: Line | undefined, his: string): string {
  const board = boardAt(game.boards, line.t);
  const title = String(board?.title ?? game.boards[0]?.title ?? 'a draft');
  const kind = mode === 'mystery' ? 'a $20 draft with a secret category: neither of them knows yet what the lineup is for' : 'a $20 auction: they bid against each other for the things that build it';
  let table = 'Nothing is on the table.';
  if (board?.phase === 'bidding' && board.item) table = `On the table: ${board.item}${board.highBid ? `, and the ${board.highBid.by} holds the bid at $${board.highBid.amount}` : ', with no bid yet'}.`;
  else if (board?.lastResult?.winner && board.phase !== 'intro') table = `Just settled: ${itemName(board.lastResult.item)} went to the ${board.lastResult.winner} for $${board.lastResult.price}.`;
  return [
    `Game: ${title} (${kind}).`,
    table,
    his ? `The creator had just said: "${his}"` : 'The creator had said nothing since the cohost last spoke.',
    before ? `The cohost's line before this one: "${before.text.slice(0, 200)}"` : '',
    `THE LINE: "${line.text}"`,
  ]
    .filter(Boolean)
    .join('\n');
}

const NOTHING: Labels = { question: false, bluff: false, agree: false, crow: false, regret: false, own: false, weighs: false, answers: 'none', hunch: 'no' };

/** The model's reply as labels, or null when it is not the shape that was asked for. */
export function readLabels(reply: string | null): Labels | null {
  const found = reply ? /\{[\s\S]*\}/.exec(reply)?.[0] : null;
  if (!found) return null;
  try {
    const said = JSON.parse(found) as Record<string, unknown>;
    const yes = (key: Asked) => said[key] === true;
    return {
      ...NOTHING,
      question: yes('question'),
      bluff: yes('bluff'),
      agree: yes('agree'),
      crow: yes('crow'),
      regret: yes('regret'),
      own: yes('own'),
      weighs: yes('weighs'),
      answers: yes('he_asked') ? (yes('answered') ? 'yes' : 'no') : 'none',
      hunch: said.hunch === 'hedged' || said.hunch === 'sure' ? said.hunch : 'no',
    };
  } catch {
    return null;
  }
}

export const cacheFileFor = (logFile: string, dir?: string): string => path.join(dir ?? path.dirname(logFile), `${path.basename(logFile).replace(/\.jsonl$/i, '')}.judged.json`);

interface Kept {
  version: number;
  lines: Record<string, Labels>;
}

/**
 * Judge every line of the cohost's that is not a bare bid or give-up. What the file beside the log
 * already holds is used as it is; the rest is asked for, two at a time, and written back. A line the
 * model gave no usable answer for is asked once more (the service now and then takes fifteen seconds
 * over a line it usually answers in half of one), then left out, and not kept: the next run asks again.
 */
export async function judgeGame(
  game: GameLog,
  mode: 'auction' | 'mystery',
  ask: Ask,
  options: { cacheDir?: string; limit?: number; atOnce?: number } = {},
): Promise<{ judged: Judged; /** Calls made now. */ asked: number; /** Lines answered from the file. */ kept: number; /** Lines over the limit, not asked. */ skipped: number; /** Lines asked and not answered. */ unanswered: number }> {
  const file = cacheFileFor(game.file, options.cacheDir);
  let kept: Kept = { version: VERSION, lines: {} };
  try {
    const read = JSON.parse(fs.readFileSync(file, 'utf8')) as Kept;
    if (read.version === VERSION && read.lines) kept = read;
  } catch {
    // No file yet, or one of another shape.
  }
  const system = systemFor(mode);
  const cohost = game.lines.filter((line) => line.who === 'cohost');
  const heard = heardBefore(game);
  const judged: Judged = new Map();
  const todo: { line: Line; key: string; user: string }[] = [];
  /**
   * What the file holds when this is done: everything it held, and the new answers. (It used to keep
   * only the answers to this log's questions as asked today, so a run with --limit 0 over a log the
   * scorecard had come to read a little differently would have wiped answers from the baseline folder,
   * each a paid call. An answer to a question no longer asked is a few bytes and harms nothing.)
   */
  const current: Kept['lines'] = { ...kept.lines };
  let fromFile = 0;
  cohost.forEach((line, i) => {
    if (isBareMove(line.text)) return;
    const user = userFor(game, mode, line, cohost[i - 1], heard.get(line) ?? '');
    // Kept under the whole question, definitions and all: reword a definition and the old answers no longer match.
    const key = crypto.createHash('sha1').update(`${system}\n${user}`).digest('hex').slice(0, 20);
    const had = kept.lines[key];
    if (had) {
      judged.set(line, had);
      fromFile += 1;
    } else todo.push({ line, key, user });
  });
  // A ceiling on what one run may spend: a log far longer than a game is not judged whole by accident.
  const limit = options.limit ?? 250;
  const asking = todo.slice(0, limit);
  let asked = 0;
  const workers = Array.from({ length: Math.max(1, options.atOnce ?? 2) }, async () => {
    for (let one = asking.shift(); one; one = asking.shift()) {
      let labels: Labels | null = null;
      for (let tries = 0; tries < 2 && !labels; tries++) {
        asked += 1;
        labels = readLabels(await ask(system, one.user).catch(() => null));
      }
      if (!labels) continue;
      judged.set(one.line, labels);
      current[one.key] = labels;
    }
  });
  await Promise.all(workers);
  // Written only when something new was answered: a run that asks nothing leaves the file as it was.
  if (Object.keys(current).length > Object.keys(kept.lines).length) fs.writeFileSync(file, JSON.stringify({ version: VERSION, lines: current } satisfies Kept, null, 1));
  const skipped = Math.max(0, todo.length - limit);
  return { judged, asked, kept: fromFile, skipped, unanswered: todo.length - skipped - (judged.size - fromFile) };
}
