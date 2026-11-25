import assert from 'node:assert/strict';
import { test } from 'node:test';
import { takeSentences, withoutTags } from '../src/live/chain-voice.js';
import { cohostGivesUp } from '../src/game/spoken.js';

test('a line is handed to the voice a sentence at a time, as soon as each one is whole', () => {
  assert.deepEqual(takeSentences('Seven. And do', false), { sentences: ['Seven.'], rest: 'And do' });
  // The last sentence is not known to be over until more comes, or the line ends.
  assert.deepEqual(takeSentences('Take it.', false), { sentences: [], rest: 'Take it.' });
  assert.deepEqual(takeSentences('Take it.', true), { sentences: ['Take it.'], rest: '' });
  assert.deepEqual(takeSentences('Wi-Fi?! In a bunker? Bruh.', true).sentences, ['Wi-Fi?!', 'In a bunker?', 'Bruh.']);
  // A price is not the end of a sentence, and a direction to the voice goes with the words after it.
  assert.deepEqual(takeSentences('That is 3.5 at best. No.', true).sentences, ['That is 3.5 at best.', 'No.']);
  assert.deepEqual(takeSentences('[laughs] Joel. Who are you going to text?', true).sentences, ['[laughs] Joel.', 'Who are you going to text?']);
});

test('what is captioned and read by the game has no directions to the voice in it', () => {
  assert.equal(withoutTags('[annoyed] Ugh. I wanted that one.'), 'Ugh. I wanted that one.');
  assert.equal(withoutTags('Wait, you took Wi-Fi? [laughs] Joel.'), 'Wait, you took Wi-Fi? Joel.');
  assert.equal(withoutTags('*scoffs* Three for that?'), 'Three for that?');
  assert.equal(withoutTags('[sighs]'), '');
});

test('"you take it" gives an item up', () => {
  // (Claude's wording, in the first game on the chain: the vending machine sat on the creator's bid for seven seconds.)
  assert.equal(cohostGivesUp('Nah, you take it.'), true);
  assert.equal(cohostGivesUp('You take it.'), true);
  assert.equal(cohostGivesUp('You take it or leave it.'), false);
  assert.equal(cohostGivesUp('Would you take it?'), false);
});

test('the creator giving an item up is read from one unbroken breath of it', async () => {
  const { readSpokenMove } = await import('../src/game/spoken.js');
  // As the ears wrote it in the first game on the chain (2026-11-24).
  assert.deepEqual(readSpokenMove('Let it pass I let it go you just take it'), { kind: 'let-go' });
  assert.deepEqual(readSpokenMove('I let it go.'), { kind: 'let-go' });
  assert.deepEqual(readSpokenMove('You just take it.'), { kind: 'let-go' });
  assert.equal(readSpokenMove('Should I let it go?'), null);
  assert.equal(readSpokenMove('I was just trying to bid you up.'), null);
});
