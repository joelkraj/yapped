// Bring a folder of JSON decks in as drafts, for Joel to accept or discard on Today:
//
//   npx tsx scripts/import-decks.ts <folder>           check every *.json in it and say what would happen; writes nothing
//   npx tsx scripts/import-decks.ts <folder> --apply   keep each good one as a draft in projects/_production/drafts
//
// Every hidden category and answer has to come through exactly, or that file is refused (and said why).
// Nothing goes into games/decks until it is accepted on Today. Free: nothing leaves the computer.
// See engine/src/production/import-decks.ts.
import '../src/env.js';
import path from 'node:path';
import { importFolder } from '../src/production/import-decks.js';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const folder = args.find((arg) => !arg.startsWith('--'));
if (!folder) {
  console.log('Usage: npx tsx scripts/import-decks.ts <folder of JSON decks> [--apply]');
  process.exit(1);
}

const results = await importFolder(path.resolve(folder), { apply });
const word = { imported: 'imported as a draft', 'would-import': 'would import', 'already-imported': 'already imported', 'already-a-deck': 'already in games/decks', refused: 'REFUSED' } as const;
for (const r of results) {
  const what = [r.format, r.items !== undefined ? `${r.items} items` : '', r.deckId ? `id ${r.deckId}${r.originalId && r.originalId !== r.deckId ? ` (was ${r.originalId})` : ''}` : ''].filter(Boolean).join(', ');
  console.log(`${path.basename(r.file)}: ${word[r.outcome]}${what ? ` - ${what}` : ''}${r.draftId ? ` - draft ${r.draftId}` : ''}`);
  for (const p of r.problems) console.log(`    ${p}`);
  if (r.lost.length) console.log(`    lost (count only, so nothing is spoiled): ${r.lost.length}`);
  if (r.dropped.length) console.log(`    read under the deck format's own names: ${r.dropped.join(', ')}`);
}
const count = (o: string) => results.filter((r) => r.outcome === o).length;
console.log(`\n${results.length} files: ${count(apply ? 'imported' : 'would-import')} ${apply ? 'imported' : 'would import'}, ${count('already-imported') + count('already-a-deck')} already here, ${count('refused')} refused.${apply ? ' Accept or discard them on Today.' : ' Add --apply to keep them as drafts.'}`);
process.exit(count('refused') ? 2 : 0);
