import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const studio = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'studio', 'src');
const read = (rel: string) => fs.readFileSync(path.join(studio, rel), 'utf8');

test("the producer's notes stay up on Live while a game records, and Today draws them from the same block", () => {
  const panel = read('production/PrepPanel.tsx');
  // (It once returned nothing as soon as Start was pressed, so the notes went just when they were needed.)
  assert.doesNotMatch(panel, /if \(!idle \|\| !deckId\) return null/);
  // (2026-12-10: the notes sat in the setup panel, above the board Joel watches while a game records, and he
  // never saw them. They sit right above the board now, on the computer and the phone.)
  assert.match(read('Live.tsx'), /status !== 'idle' && <PhoneNotes deckId=\{deckId\} live wide \/>/);
  assert.match(read('Phone.tsx'), /<PhoneNotes deckId=\{p\.deckId\} live=\{busy\} \/>/);
  assert.match(read('today/Today.tsx'), /import \{ HintsBlock \} from '\.\.\/production\/HintsBlock'/);
  const card = read('production/HintsBlock.tsx');
  assert.match(card, /if \(!hints\.open\) return null/, 'a copy that may name what Joel is dealt blind is never shown');
});
