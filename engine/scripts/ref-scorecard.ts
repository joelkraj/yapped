/**
 * How close a recorded game is to the Shorts it is measured against, from its live log: the numbers
 * counted in the reference Shorts, beside this game's. A table for each of the three games: the $20
 * build-off (the Makeshift Project's auctions), the mystery draft (The Last Picks' muted draft) and
 * Who Am I (the card-on-the-head Shorts of Full Squad and Barely Friends). Which one a log is, it says
 * itself. The rows and where each reference number came from are in scorecard-rows.ts.
 *
 *   npx tsx scripts/ref-scorecard.ts <live log .jsonl> [more logs ...] [--json] [--lines] [--name Joel]
 *
 * Their Shorts are edited and these games are not, so the time an item takes flatters them; the rest
 * (how a bid is said, how a thing is given up, who speaks after a sale, what share of the talk is a
 * question or a boast) the edit does not change. --name is the creator's name, for the row that
 * counts how often it is said. --json prints the same tables as one object, a list of columns for
 * each game played.
 *
 * Some rows need a judgement no script can make (a real question to him, bluff talk, crowing, regret,
 * its own life or taste, a bid weighed out loud, an answer on the point, a hunch about the category).
 * They are blank unless the small model is asked, one line at a time:
 *
 *   npx tsx --env-file=<the repo's .env> scripts/ref-scorecard.ts <logs ...> --judge [--cache <folder>] [--limit 250]
 *
 * That is a paid call a line (about forty lines a game), made once: the answers are kept beside the
 * log as <log>.judged.json, or in --cache, and a second run asks nothing. --lines prints each judged
 * line with its marks and each line that shares four words with its cue, to read the work against the game.
 *
 * The games played before any of the reference work (2026-11-25) are judged already, in
 * scripts/scorecard-baseline: the four build-offs of 2026-11-24 and 25 and the mystery draft of
 * 2026-11-21T06-18-50. Pass that folder as --cache with those logs (and --limit 0, which asks nothing
 * whatever is missing) to print their tables for nothing. That is the "before" every later game is
 * set against.
 */
import { readGame, type GameLog } from './game-log.js';
import { judgeGame, type Ask, type Judged, type Labels } from './line-judge.js';
import { MODE_NAMES, modeOf, recitedLines, score, THEIRS, type Mode, type Rows } from './scorecard-rows.js';

const args = process.argv.slice(2);
/** The word after a switch that takes one (--name Joel), or undefined. */
const option = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  return at > -1 ? args[at + 1] : undefined;
};
const TAKES_A_WORD = ['name', 'cache', 'limit'];
const files = args.filter((arg, i) => !arg.startsWith('--') && !TAKES_A_WORD.some((name) => args[i - 1] === `--${name}`));
if (!files.length) throw new Error('Which game? ref-scorecard.ts <live log .jsonl> [more logs ...] [--judge] [--lines] [--json]');
const judging = args.includes('--judge');

/**
 * The small model the engine itself judges a line with (src/game/think.ts). It is loaded at the first
 * line that has to be asked: a log whose answers are all kept needs neither the engine nor its keys.
 * (Thirty seconds, where a game gives it four: nothing waits on this, and the service now and then
 * takes fifteen over a line.)
 */
let helper: Promise<Ask> | null = null;
const smallModel: Ask = async (system, user) => {
  helper ??= import('../src/game/think.js').then(({ think }): Ask => (s, u) => think(s, u, 30_000));
  return (await helper)(system, user);
};

const MARKS: (keyof Labels)[] = ['question', 'bluff', 'agree', 'crow', 'regret', 'own', 'weighs'];
/** For reading the scorecard's work against the game: each judged line with its marks, and each line that came out of its cue. */
function printLines(game: GameLog, judged: Judged | undefined) {
  console.log(`\n${game.file}`);
  for (const line of game.lines) {
    const labels = judged?.get(line);
    if (!labels) continue;
    const marks = [...MARKS.filter((key) => labels[key] === true), ...(labels.answers === 'none' ? [] : [`answers:${labels.answers}`]), ...(labels.hunch === 'no' ? [] : [`hunch:${labels.hunch}`])];
    console.log(`${line.t.toFixed(1).padStart(7)}  ${marks.join(' ').padEnd(28)} ${line.text}`);
  }
  for (const { line, run } of recitedLines(game)) console.log(`${line.t.toFixed(1).padStart(7)}  from its cue: "${run}"`.padEnd(38) + ` ${line.text}`);
}

const games = files.map((file) => readGame(file));
const columns = new Map<Mode, Rows[]>();
const notes: string[] = [];
for (const game of games) {
  const mode = modeOf(game);
  if (!mode) {
    notes.push(`${game.file}: a game of ${game.format}, which the scorecard does not measure.`);
    continue;
  }
  let judged: Judged | undefined;
  if (judging && mode !== 'who') {
    const done = await judgeGame(game, mode, smallModel, { cacheDir: option('cache'), limit: Number(option('limit') ?? 250) });
    judged = done.judged;
    notes.push(`${game.file}: ${done.judged.size} lines judged (${done.kept} from the file kept for it, ${done.asked} calls made now${done.unanswered ? `, ${done.unanswered} lines with no answer` : ''}${done.skipped ? `, ${done.skipped} over the limit and left` : ''}).`);
  }
  if (args.includes('--lines')) printLines(game, judged);
  // (Only one creator plays here, and no log before 2026-11-25 says his name: the session can, in a 'names' event.)
  const rows = score(game, judged, option('name') ?? game.creatorName ?? 'Joel');
  // A column is headed by its voice and, where the log still has the engine's name for it, the day and time it began (UTC), so two games on one voice can be told apart.
  const began = /\d{4}-(\d{2}-\d{2})T(\d{2})-(\d{2})-\d{2}-\d{3}Z/.exec(game.file);
  columns.set(mode, [...(columns.get(mode) ?? []), { ...rows, game: `${rows.game}${began ? ` ${began[1]} ${began[2]}:${began[3]}` : ''}` }]);
}

if (args.includes('--json')) console.log(JSON.stringify(Object.fromEntries([...columns].map(([mode, rows]) => [mode, [{ game: 'the reference Shorts', ...THEIRS[mode], '$ an hour': '' }, ...rows]])), null, 1));
else {
  for (const [mode, played] of columns) {
    const rows: Rows[] = [{ game: 'the reference Shorts', ...THEIRS[mode], '$ an hour': '' }, ...played];
    // One measure a row, one game a column: there are too many measures to read across.
    const table: Record<string, Record<string, number | string>> = {};
    for (const measure of Object.keys(rows[0]!).filter((key) => key !== 'game')) table[measure] = Object.fromEntries(rows.map((row, i) => [`${i ? i + '. ' : ''}${row.game}`, row[measure] ?? '']));
    console.log(`\n${MODE_NAMES[mode]}${judging || mode === 'who' ? '' : ' (the rows that need a judgement are blank: run with --judge)'}`);
    console.table(table);
  }
  for (const note of notes) console.log(note);
}
