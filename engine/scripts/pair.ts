/**
 * The record between the creator and the cohost, printed: the score, each recorded game and how it was
 * called, the receipts, the stake, and the lines kept to call back to. All of it comes from the recorded
 * sessions and from what the creator typed or approved himself; nothing here is written by a model and
 * nothing is sent anywhere.
 *
 *   pnpm --filter @yapped/engine pair [persona]             # the record as it stands
 *   pnpm --filter @yapped/engine pair --rebuild [persona]   # read every recording again first
 *
 * With no recordings it prints 'No recorded games yet.'
 */
import '../src/env.js';
import { projectsDir } from '../src/config.js';
import { NO_GAMES, recordLine, resultSaid, type PairRow } from '../src/cohost/pair.js';
import { PairError, pairFacts, pairFile, rebuild } from '../src/cohost/pair-store.js';

const args = process.argv.slice(2);
const again = args.includes('--rebuild');
const unknown = args.find((arg) => arg.startsWith('--') && arg !== '--rebuild');
const persona = args.find((arg) => !arg.startsWith('--'));
if (unknown) {
  console.error(`'${unknown}' is not something this command knows.\nusage: pair [--rebuild] [persona]`);
  process.exit(1);
}

try {
  const record = again ? await rebuild(persona) : await pairFacts(persona);
  const { names } = record;
  /** One game in a line: the day, the deck, and how it ended in the recording or by the creator's ruling. */
  const line = (row: PairRow) => {
    const how = resultSaid(row, names) || `no winner. ${row.why}`;
    const rule = row.winner === 'none' && row.claim ? `  (to settle it: ${row.sessionId})` : '';
    return `  ${row.sessionId.slice(0, 10)}  ${row.title} (${row.format}): ${how.replace(/\.$/, '')}.${rule}`;
  };

  if (!record.rows.length) console.log(NO_GAMES);
  else {
    console.log(`${names.creator} and ${names.cohost}: ${recordLine(record)}`);
    console.log('\nGames, newest first:');
    for (const row of record.rows) console.log(line(row));
  }
  if (record.receipts.length) {
    console.log('\nReceipts:');
    for (const one of record.receipts) console.log(`  ${one.text}`);
  }
  if (record.rows.length || record.stake) console.log(`\nStake: ${record.stake ? record.stake.text : 'none set.'}`);
  if (record.canon.length) {
    console.log('\nKept to call back to:');
    for (const one of record.canon) console.log(`  ${one.text}${one.from ? `  (from ${one.from})` : ''}`);
  }
  if (record.skipped.length) {
    console.log('\nLeft out, because they could not be counted:');
    for (const one of record.skipped) console.log(`  ${one.sessionId}: ${one.why}`);
  }
  if (record.updatedAt) console.log(`\nKept in ${pairFile(record.persona, projectsDir)}`);
} catch (err) {
  console.error(err instanceof PairError ? err.message : `The record could not be read: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
