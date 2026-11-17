import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captionLines } from '../src/episode.js';
import { cohostLines, comparable, oneCaptionAtATime, repliesAsSaid, type SessionEvent, withCohostLines } from '../src/render/autoedit.js';
import type { Word } from '../src/render/words.js';

// The voice track as a transcription gives it, and the session's record of the same lines. Every word
// of the track starts as the cohost's: the reader shares it, and is told apart from the record.

const at = (sec: number) => Math.round(sec * 100) / 100;
/** Words one after another from `startSec`, a new one every `step` seconds. */
const heard = (startSec: number, text: string, speaker: Word['speaker'] = 'cohost', step = 0.3): Word[] =>
  text.split(' ').map((word, i) => ({ text: word, startSec: at(startSec + i * step), endSec: at(startSec + i * step + step - 0.05), speaker }));
const reply = (number: number, t: number, durationSec: number, text: string): SessionEvent => ({ t, type: 'cohost-reply', reply: number, durationSec, text });
const readerLine = (t: number, durationSec: number, text: string): SessionEvent => ({ t, type: 'reader-line', reply: -1, durationSec, text });
const saidBy = (words: Word[], speaker: Word['speaker']) => words.filter((word) => word.speaker === speaker).map((word) => word.text).join(' ');

test('a reply the record has as a different sentence is captioned from what was heard, and marked', () => {
  const words = heard(21.5, 'My list is the only one that makes sense.');
  const recorded = 'Putting mind reading at two is an absolute crime. My list';
  const { words: out, corrected } = cohostLines(words, [reply(26, 21.3, 2.8, recorded)]);

  // The transcription's words on the transcription's timing: the record's sentence is nowhere in it.
  assert.deepEqual(out, words);
  assert.deepEqual(corrected, [{ reply: 26, atSec: 21.3, durationSec: 2.8, recorded, heard: 'My list is the only one that makes sense.' }]);
});

test('a reply the record has right keeps the record: its spelling, and an opening the transcription missed', () => {
  // The same number of words: the record's spelling at the times the words were heard.
  const misspelt = heard(10, 'I need it to hack your Limefire app.');
  const names = cohostLines(misspelt, [reply(11, 9.9, 2.8, 'I need it to hack your LimeFire app.')]);
  assert.equal(saidBy(names.words, 'cohost'), 'I need it to hack your LimeFire app.');
  assert.deepEqual(names.words.map((word) => word.startSec), misspelt.map((word) => word.startSec));

  // A word short: the record's words, spread over the time the reply took.
  const opening = cohostLines(heard(70.6, "You're underrating basic power."), [reply(12, 69.9, 2.6, "Two. You're underrating basic power.")]);
  assert.equal(saidBy(opening.words, 'cohost'), "Two. You're underrating basic power.");
  assert.ok(opening.words[0]!.startSec >= 69.9 && opening.words.at(-1)!.endSec <= 72.5);

  assert.deepEqual([...names.corrected, ...opening.corrected], []);
});

test('a number written as a word and heard as a digit is the same word', () => {
  assert.deepEqual(comparable('Four.'), comparable('4.'));
  assert.deepEqual(comparable('Twenty-five dollars, not thirty!'), ['25', 'dollars', 'not', '30']);
  assert.deepEqual(comparable("You're on Wi-Fi?"), ['youre', 'on', 'wi', 'fi']);
  // The record's curly apostrophe and an accent are not differences either.
  assert.deepEqual(comparable('You’re so naïve, Zoë'), comparable("You're so naive, Zoe"));

  // Read as spelt, nothing heard here is in the record, and the reply would pass for another sentence.
  const { words, corrected } = cohostLines(heard(5, '5, 4, 3, 2.'), [reply(3, 4.9, 1.6, 'Five. Four. Three. Two.')]);
  assert.deepEqual(corrected, []);
  assert.equal(saidBy(words, 'cohost'), 'Five. Four. Three. Two.');
});

test('a short reply is never taken for a different sentence', () => {
  // "Nine." heard as "Nein.": one word, and nothing in common.
  const one = cohostLines(heard(3, 'Nein.'), [reply(1, 2.9, 0.6, 'Nine.')]);
  assert.equal(saidBy(one.words, 'cohost'), 'Nine.');
  // Three words heard and none of them in the record: still too little to go by.
  const three = cohostLines(heard(8, 'Aisle goes sticks.'), [reply(2, 7.9, 1.2, "I'll go six.")]);
  assert.equal(saidBy(three.words, 'cohost'), "I'll go six.");
  assert.deepEqual([...one.corrected, ...three.corrected], []);

  // Four is enough.
  const four = cohostLines(heard(8, 'Aisle goes sticks now.'), [reply(2, 7.9, 1.5, "I'll go six.")]);
  assert.equal(saidBy(four.words, 'cohost'), 'Aisle goes sticks now.');
  assert.equal(four.corrected.length, 1);
});

test('a record that could not have been said in the time its audio took gives way to what was heard', () => {
  const recorded = "Thoughts aren't just background noise you can ignore, they're continuous.";
  // Sixty letters in two and a half seconds, and the transcription has a word the record does not.
  const quick = heard(179.22, "It's background noise you ignore, they're continuous.", 'cohost', 0.36);
  const fast = cohostLines(quick, [reply(22, 179.2, 2.84, recorded)]);
  assert.deepEqual(fast.words, quick);
  assert.deepEqual(fast.corrected.map((line) => [line.reply, line.heard]), [[22, "It's background noise you ignore, they're continuous."]]);

  // The same words with time to have said the record: the record stands.
  const slow = cohostLines(heard(179.22, "It's background noise you ignore, they're continuous.", 'cohost', 0.6), [reply(22, 179.2, 4.4, recorded)]);
  assert.equal(saidBy(slow.words, 'cohost'), recorded);
  // Cut off, or with the reader over it, part of the reply is missing from one side: the record stands.
  const cut = cohostLines(quick, [{ ...reply(22, 179.2, 2.84, recorded), cut: true }]);
  const under = cohostLines(quick, [reply(22, 179.2, 2.84, recorded), readerLine(181.5, 1, 'Next: Flying.')]);
  assert.equal(saidBy(cut.words, 'cohost'), recorded);
  assert.equal(saidBy(under.words, 'cohost'), recorded);
  assert.deepEqual([...slow.corrected, ...cut.corrected, ...under.corrected], []);
});

test('a reply with sound and nothing written down is captioned from what was heard', () => {
  const words = heard(302.8, 'Talking, no.');
  const unwritten: SessionEvent = { t: 302.68, type: 'cohost-reply', reply: 35, durationSec: 0.94, text: '' };
  const { words: out, corrected } = cohostLines(words, [unwritten]);
  assert.deepEqual(out, words);
  assert.deepEqual(corrected, [{ reply: 35, atSec: 302.68, durationSec: 0.94, recorded: '', heard: 'Talking, no.' }]);

  // Nothing written and nothing heard: nothing to caption, and nothing to mark.
  assert.deepEqual(cohostLines([], [unwritten]), { words: [], corrected: [] });
});

test('a word heard between two replies is shown once', () => {
  // "Fine." starts inside both replies' time. The second has it on record, so the first leaves it alone.
  const words = [...heard(10.1, 'Hmm, okay.'), ...heard(11.25, 'Fine. You win this one.')];
  const { words: out, corrected } = cohostLines(words, [reply(7, 10, 1, ''), reply(8, 11.2, 1.6, 'Fine. You win this one.')]);
  assert.equal(saidBy(out, 'cohost'), 'Hmm, okay. Fine. You win this one.');
  assert.deepEqual(corrected.map((line) => line.heard), ['Hmm, okay.']);
});

test('the reader is captioned with its own line, and the cohost keeps its words while the reader talks over them', () => {
  // Both voices at once, and the transcription heard only the cohost.
  const words = heard(12.73, 'Waiting on you to name something.', 'cohost', 0.25);
  const events: SessionEvent[] = [
    { t: 12.6, type: 'reader', text: 'First up: Time travel.', ms: 1251 },
    reply(3, 12.63, 1.99, 'Waiting on you to name something.'),
    readerLine(12.68, 1.25, 'First up: Time travel.'),
  ];
  const out = withCohostLines(words, events);
  assert.equal(saidBy(out, 'cohost'), 'Waiting on you to name something.');
  assert.equal(saidBy(out, 'producer'), 'First up: Time travel.');
  // The reader's words are laid over the time its line played.
  const reader = out.filter((word) => word.speaker === 'producer');
  assert.ok(reader[0]!.startSec >= 12.68 && reader.at(-1)!.endSec <= 12.68 + 1.25);
});

test('where the transcription heard the reader over the cohost, each gets its own words back', () => {
  const words = [...heard(11.1, 'You built me to outperform -', 'cohost', 0.25), ...heard(12.6, 'First up, a water purifier.')];
  const { words: out, corrected } = cohostLines(words, [reply(2, 11.08, 2.45, 'You built me to outperform you, buddy.'), readerLine(12.44, 1.69, 'First up: A water purifier.')]);
  assert.equal(saidBy(out, 'cohost'), 'You built me to outperform you, buddy.');
  assert.equal(saidBy(out, 'producer'), 'First up: A water purifier.');
  // The reader's words were heard, so they keep the times they were heard at.
  assert.deepEqual(out.filter((word) => word.speaker === 'producer').map((word) => word.startSec), [12.6, 12.9, 13.2, 13.5, 13.8]);
  // Losing "you, buddy" to the reader's voice does not make the reply a different sentence.
  assert.deepEqual(corrected, []);
});

test('what the transcription made of the reader gives way to the line it was given to read', () => {
  const out = withCohostLines(heard(63.19, '2.'), [readerLine(62.53, 1.05, 'Next: Super strength.')]);
  assert.deepEqual(out.map((word) => [word.speaker, word.text]), [['producer', 'Next:'], ['producer', 'Super'], ['producer', 'strength.']]);
  // A reader line the transcription missed altogether is still captioned.
  assert.equal(saidBy(withCohostLines([], [readerLine(116.38, 1.2, 'Next: Reading minds.')]), 'producer'), 'Next: Reading minds.');
});

test('in a Short, a reader line the cohost talks over gives its caption up to the cohost', () => {
  const words = [
    ...heard(12.73, 'Waiting on you to name something.', 'cohost', 0.25),
    ...heard(12.75, 'First up: Time travel.', 'producer', 0.28),
    ...heard(15.6, 'Okay.', 'creator'),
    // The cohost stops as the reader starts: a tenth of a second together is not talking over.
    ...heard(38.5, 'Hurry up already.', 'cohost', 0.25),
    ...heard(39.1, 'Next: Talking to fish.', 'producer'),
  ].sort((a, b) => a.startSec - b.startSec);
  const shown = oneCaptionAtATime(words);
  assert.equal(saidBy(shown, 'producer'), 'Next: Talking to fish.');
  assert.equal(saidBy(shown, 'cohost'), 'Waiting on you to name something. Hurry up already.');
  assert.equal(saidBy(shown, 'creator'), 'Okay.');
});

test('the full episode shows a reader line and the cohost line under it as two whole lines', () => {
  const words = withCohostLines(
    [...heard(12.73, 'Waiting on you to name something.', 'cohost', 0.25), ...heard(15.61, 'Okay.', 'creator')],
    [readerLine(12.4, 1.25, 'First up: Time travel.'), reply(3, 12.63, 1.99, 'Waiting on you to name something.')],
  );
  const lines = captionLines(words);
  assert.deepEqual(lines.map((line) => [line.speaker, line.text]), [
    ['producer', 'First up: Time travel.'],
    ['cohost', 'Waiting on you to name something.'],
    ['creator', 'Okay.'],
  ]);
  // Neither takes the other down: the reader's is still up when the cohost's starts, and both give way to the creator.
  assert.ok(lines[0]!.endSec > lines[1]!.startSec + 1);
  assert.ok(lines[0]!.endSec <= lines[2]!.startSec && lines[1]!.endSec <= lines[2]!.startSec);
});

test('a session read back afterwards has each reply as it was said', () => {
  const words = [...heard(1.6, 'Your taste is about to be exposed.'), ...heard(21.5, 'My list is the only one that makes sense.'), ...heard(30.1, 'Talking, no.')];
  const events = [
    reply(1, 1.5, 3, 'Your taste is about to be exposed.'),
    reply(26, 21.3, 2.8, 'Putting mind reading at two is an absolute crime. My list'),
    reply(27, 30, 0.94, ''),
    reply(28, 40, 1, 'Nobody transcribed this one.'),
  ];
  assert.deepEqual([...repliesAsSaid(words, events)], [
    [1.5, 'Your taste is about to be exposed.'],
    [21.3, 'My list is the only one that makes sense.'],
    [30, 'Talking, no.'],
    [40, 'Nobody transcribed this one.'],
  ]);
  // Before the session is transcribed, the record is all there is.
  assert.deepEqual([...repliesAsSaid([], events).values()], ['Your taste is about to be exposed.', 'Putting mind reading at two is an absolute crime. My list', 'Nobody transcribed this one.']);
});
