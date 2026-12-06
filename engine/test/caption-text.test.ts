import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { captionWord, cleanCaption } from '../src/render/speaker.js';
import { tidyWords, wordText } from '../src/render/word-text.js';
import { sessionWords, type Word } from '../src/render/words.js';

const w = (text: string, startSec: number, speaker: Word['speaker'] = 'creator', endSec = startSec + 0.2): Word => ({ text, startSec, endSec, speaker });

test('separators and symbols nobody said are taken out of caption words, and the words said are kept as they are', () => {
  for (const stray of ['•', '·', '●', '▪', '◦', '‣', '∙', '→', '★', '※', '§', '-', '—', '…', '🙂', '不客气。']) assert.equal(wordText(stray), '', stray);
  assert.equal(wordText('•Missed'), 'Missed');
  assert.equal(wordText('west.•'), 'west.');
  // Words as they were said, with their own punctuation, numbers, money and the censored ones.
  for (const said of ["Ryan's", 'Spider-Man!', '$3?', '3.', '20x', '1.5x', 'd***', '"Yes,"', 'well…', 'C++', '90°', '50%', '£5', 'café']) assert.equal(wordText(said), said, said);
  assert.equal(captionWord('•'), '');
  // (5718f1 list-1, 5 Dec: a Gremlin caption in the edit began with the reply's separator.)
  assert.deepEqual(cleanCaption({ startSec: 1, endSec: 2, speaker: 'cohost', text: '• Missed Montana at', words: [w('•', 1, 'cohost'), w('Missed', 1.2, 'cohost')] }), { startSec: 1, endSec: 2, speaker: 'cohost', text: 'Missed Montana at', words: [w('Missed', 1.2, 'cohost')] });
});

const auction = [
  { t: 2.38, type: 'game', format: 'blind-auction', phase: 'intro' },
  { t: 12.36, type: 'game', format: 'blind-auction', phase: 'bidding', item: 'A water purifier' },
  { t: 33.96, type: 'game', format: 'blind-auction', phase: 'sold', item: 'A water purifier' },
];

test('a bid the auction was taking, heard as "a bit 3", is captioned "I bid 3" (b5596f)', () => {
  const words = [w('Your', 20, 'cohost'), w('a', 24.27, 'creator', 24.45), w('bit', 24.45, 'creator', 24.75), w('3', 24.91, 'creator'), w("I'll", 27, 'cohost'), w('a', 28.3, 'creator', 28.5), w('bed', 28.5, 'creator', 28.8), w('$5.', 29.14, 'creator')];
  const out = tidyWords(words, auction);
  assert.deepEqual(out.filter((x) => x.speaker === 'creator').map((x) => x.text), ['I', 'bid', '3', 'I', 'bid', '$5.']);
  // The words given are not changed in place.
  assert.equal(words[2]!.text, 'bit');
});

test('"a bit" is left as said outside an auction taking bids, before a word that is not a number, or from the cohost', () => {
  const said = [w('a', 154.41), w('bit', 154.59), w('more', 154.69)];
  assert.deepEqual(tidyWords(said, auction).map((x) => x.text), ['a', 'bit', 'more']);
  // A number, but the lot is sold: no bid was being made.
  assert.deepEqual(tidyWords([w('a', 40), w('bit', 40.2), w('3', 40.5)], auction).map((x) => x.text), ['a', 'bit', '3']);
  // No game record at all.
  assert.deepEqual(tidyWords([w('a', 20), w('bit', 20.2), w('3', 20.5)]).map((x) => x.text), ['a', 'bit', '3']);
  // Another game.
  assert.deepEqual(tidyWords([w('a', 20), w('bit', 20.2), w('3', 20.5)], [{ t: 1, type: 'game', format: 'top-ten', phase: 'bidding' }]).map((x) => x.text), ['a', 'bit', '3']);
  // The cohost's words.
  assert.deepEqual(tidyWords([w('a', 20, 'cohost'), w('bit', 20.2, 'cohost'), w('3', 20.5, 'cohost')], auction).map((x) => x.text), ['a', 'bit', '3']);
  // A lone number is a number said: it is kept.
  assert.deepEqual(tidyWords([w('3', 51.7), w('5', 59.42)], auction).map((x) => x.text), ['3', '5']);
});

test('the session words come back tidied, and the kept transcript is left as it was heard', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-words-'));
  fs.mkdirSync(path.join(dir, 'events'));
  const heard = [w('a', 24.27, 'creator', 24.45), w('bit', 24.45, 'creator', 24.75), w('3', 24.91), w('•', 25, 'cohost'), w('Next', 25.2, 'cohost')];
  fs.writeFileSync(path.join(dir, 'events', 'words.json'), JSON.stringify(heard));
  fs.writeFileSync(path.join(dir, 'events', 'session.jsonl'), `${auction.map((e) => JSON.stringify(e)).join('\n')}\n{"t": 40, "type": "ga`);
  const words = await sessionWords(dir, { durationSec: 60, tracks: [] } as never);
  assert.deepEqual(words.map((x) => x.text), ['I', 'bid', '3', 'Next']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'events', 'words.json'), 'utf8')), heard);
});

test('"a bet" is left as said, and so is "bit 3" with no "a" before it, even while bids are taken', () => {
  assert.deepEqual(tidyWords([w('I', 20), w('bet', 20.2), w('5', 20.5), w('he', 20.8)], auction).map((x) => x.text), ['I', 'bet', '5', 'he']);
  assert.deepEqual(tidyWords([w('a', 20), w('bet', 20.2), w('2', 20.5)], auction).map((x) => x.text), ['a', 'bet', '2']);
  assert.deepEqual(tidyWords([w('the', 20), w('bit', 20.2), w('3', 20.5)], auction).map((x) => x.text), ['the', 'bit', '3']);
});

test('accents written as a separate mark and the modifier apostrophe stay in the word', () => {
  assert.equal(wordText('cafe\u0301'), 'caf\u00e9');
  assert.equal(wordText('don\u02bct'), 'don\u02bct');
  assert.equal(wordText('\u0301'), '');
});

test('an edit or episode made before captions were tidied is made again', async () => {
  const { STAGE_VERSIONS } = await import('../src/produce.js');
  // (edit 3 and episode 4 carried "a bit 3" and the reply's "•" into b5596f's and 5718f1's captions.)
  assert.ok(Number(STAGE_VERSIONS.edit) >= 4);
  assert.ok(Number(STAGE_VERSIONS.episode) >= 5);
});
