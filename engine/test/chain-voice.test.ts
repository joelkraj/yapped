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

test('a pass that names the thing, or opens on "alright", is a pass', async () => {
  const { readSpokenMove } = await import('../src/game/spoken.js');
  assert.deepEqual(readSpokenMove('Alright, I pass. You can have ten years of food.'), { kind: 'let-go' });
  assert.deepEqual(readSpokenMove('Alright, I pass.'), { kind: 'let-go' });
  assert.deepEqual(readSpokenMove('You can have the generator.'), { kind: 'let-go' });
  assert.equal(readSpokenMove('Can you have a look at this?'), null);
});

test('its habits are caught from its own last lines', async () => {
  const { habits, looksFinished } = await import('../src/live/chain-voice.js');
  // Haiku's first real game: the name in nearly every line, and one phrase ten times.
  const said = ['Five. Food is food, Joel.', 'Ten years of food, Joel. That is the whole bunker.', "Five? Six, Joel. You are not getting ten years of food for five.", "Eight. Ten years of food, you can't eat a vending machine.", 'Ten years, Joel. Nobody is living that long on cans.'];
  const told = habits(said);
  assert.match(told, /You have said "Joel" in most of your last few lines/);
  assert.match(told, /You keep saying "ten years of"/);
  assert.equal(habits(['Three. I need the lights.', 'Take it. Enjoy your little lights.', 'Ugh. I wanted that one.']), '');
  // A sentence that looks over is said without waiting for the next to begin.
  assert.equal(looksFinished('Take it.'), true);
  assert.equal(looksFinished('Take it. And'), false);
  assert.equal(looksFinished('[laughs]'), false);
});

test('a writer with a free hand gives an item up by naming it', () => {
  for (const line of ['You can have the tub.', "I'm out on the tub.", 'Keep the cinema.', 'Enjoy your movies.', "Fine, it's yours.", "He's all yours."]) assert.equal(cohostGivesUp(line), true, line);
  for (const line of ['Five? For Wi-Fi?', 'You can have the tub when I am done with it, maybe?', 'I want the tub.']) assert.equal(cohostGivesUp(line), false, line);
});
