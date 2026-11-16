// Find pictures for the items in decks: `pnpm deck-pictures who-marvel rank-fast-food`, or every deck with
// no arguments. Add --retry to look again for items left without one, or --redo to replace them all.
import '../src/env.js';
import fsp from 'node:fs/promises';
import { decksDir, getDeck } from '../src/game/decks.js';
import { addPictures } from '../src/game/pictures.js';

const args = process.argv.slice(2);
const retry = args.includes('--retry');
const redo = args.includes('--redo');
let ids = args.filter((arg) => !arg.startsWith('--'));
if (!ids.length) ids = (await fsp.readdir(decksDir)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
for (const id of ids) {
  const deck = await getDeck(id);
  const found = await addPictures(deck, { retry, redo, log: console.log });
  console.log(`${id}: ${found} of ${deck.items.length} have a picture`);
}
