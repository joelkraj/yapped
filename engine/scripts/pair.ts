/**
 * The record between the creator and the cohost, printed: the score, each recorded game and how it was
 * called, the receipts, the stake, and the lines kept to call back to. All of it comes from the recorded
 * sessions and from what the creator typed or approved himself; nothing here is written by a model and
 * nothing is sent anywhere.
 *
 *   pnpm --filter @yapped/engine pair [persona]             # the record as it stands
 *   pnpm --filter @yapped/engine pair --rebuild [persona]   # read every recording again first
 *
 * With no recordings it prints 'No recorded games yet.' A cohost id nobody has is refused, not answered
 * as a cohost with no games.
 */
import '../src/env.js';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectsDir } from '../src/config.js';
import { canBeRuledOn, NAME_NEEDED, NO_GAMES, pairDay, recordLine, resultSaid, type PairRow } from '../src/cohost/pair.js';
import { PairError, pairFacts, pairFile, rebuild, type PairOptions } from '../src/cohost/pair-store.js';

export interface PairPrintDeps {
  log: (line: string) => void;
  error: (line: string) => void;
  /** Where the record is read from, for a test. The engine's own by default. */
  opts?: PairOptions;
}

/** Print the record. Returns the exit code: 0, or 1 for something it was asked that it cannot do. */
export async function main(args: string[], deps: PairPrintDeps): Promise<number> {
  const again = args.includes('--rebuild');
  const unknown = args.find((arg) => arg.startsWith('--') && arg !== '--rebuild');
  const persona = args.find((arg) => !arg.startsWith('--'));
  if (unknown) {
    deps.error(`'${unknown}' is not something this command knows.\nusage: pair [--rebuild] [persona]`);
    return 1;
  }
  const opts = deps.opts ?? {};
  try {
    const record = again ? await rebuild(persona, opts) : await pairFacts(persona, opts);
    // (This sheet is the creator's own to read: while his name is not known he is "You" on it.)
    const names = { creator: record.names.creator || 'You', cohost: record.names.cohost };
    /** One game in a line: its day for the creator, the deck, and how it ended in the recording or by his ruling. */
    const line = (row: PairRow) => {
      const how = resultSaid(row, names) || `no winner. ${row.why}`;
      const rule = row.winner === 'none' && canBeRuledOn(row) ? `  (to rule on it: ${row.sessionId})` : '';
      return `  ${pairDay(row.at, opts.timeZone)}  ${row.title} (${row.format}): ${how.replace(/\.$/, '')}.${rule}`;
    };

    if (!record.rows.length) deps.log(NO_GAMES);
    else {
      deps.log(`${names.creator} and ${names.cohost}: ${recordLine(record)}`);
      if (!record.names.creator) deps.log(NAME_NEEDED);
      deps.log('\nGames, newest first:');
      for (const row of record.rows) deps.log(line(row));
    }
    if (record.receipts.length) {
      deps.log('\nReceipts:');
      for (const one of record.receipts) deps.log(`  ${one.text}`);
    }
    if (record.rows.length || record.stake) deps.log(`\nStake: ${record.stake ? record.stake.text : 'none set.'}`);
    if (record.canon.length) {
      deps.log('\nKept to call back to:');
      for (const one of record.canon) deps.log(`  ${one.text}${one.from ? `  (from ${one.from})` : ''}`);
    }
    if (record.skipped.length) {
      deps.log('\nNot counted as they are:');
      for (const one of record.skipped) deps.log(`  ${one.sessionId}: ${one.why}`);
    }
    if (record.updatedAt) deps.log(`\nKept in ${pairFile(record.persona, opts.projects ?? projectsDir)}`);
    return 0;
  } catch (err) {
    deps.error(err instanceof PairError ? err.message : `The record could not be read: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(await main(process.argv.slice(2), { log: (line) => console.log(line), error: (line) => console.error(line) }));
}
