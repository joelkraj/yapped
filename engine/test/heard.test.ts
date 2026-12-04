import test from 'node:test';
import assert from 'node:assert/strict';
import { cutOffNote, heardByShare, heardOf, ReplyWords } from '../src/live/heard.js';

/**
 * What of a cut-off reply was heard, by sentence. The replies are real ones from the bunker draft of
 * 25 November (chain-haiku), with the length of sound each sentence had there.
 */

test('cut after a short first sentence: that sentence was heard, and none of the long one the letters would have counted', () => {
  // Reply 2: "Knew it." (0.7 s of sound) then "Then let's see how you handle it." (0.9 s).
  const spans = [
    { text: 'Knew it.', atMs: 0 },
    { text: " Then let's see how you handle it.", atMs: 700 },
  ];
  const heard = heardOf(spans, 1600, 900);
  assert.equal(heard.text, 'Knew it.');
  assert.equal(heard.whole, false);
  assert.deepEqual(heard.partial, { text: "Then let's see how you handle it.", heardMs: 200, ms: 900 });
  assert.deepEqual(heard.sentences.map((s) => s.heard), ['all', 'part']);
  // The old guess, from the share of the letters, said words of the second sentence were out.
  assert.equal(heardByShare("Knew it. Then let's see how you handle it.", 900 / 1600), "Knew it. Then let's see");
});

test('cut in the breath that ends a long first sentence: all its words were out; a cut before it ends is not', () => {
  // Reply 5: "Gotta start somewhere, Joel." (1.5 s) then "Okay, I was just trying, Joel." (1.06 s).
  const spans = [
    { text: 'Gotta start somewhere, Joel.', atMs: 0 },
    { text: ' Okay, I was just trying, Joel.', atMs: 1500 },
  ];
  assert.equal(heardOf(spans, 2560, 1400).text, 'Gotta start somewhere, Joel.');
  assert.equal(heardOf(spans, 2560, 1400).partial, null);
  const early = heardOf(spans, 2560, 1000);
  assert.equal(early.text, '');
  assert.equal(early.partial?.text, 'Gotta start somewhere, Joel.');
  // (The letters said "Gotta start somewhere," was heard: a guess at words inside a sentence, which is what is not done now.)
  assert.equal(heardByShare('Gotta start somewhere, Joel. Okay, I was just trying, Joel.', 1000 / 2560), 'Gotta start somewhere,');
  // A one-word sentence has a short breath: cut half way through "Four." it was not heard.
  const counting = [
    { text: 'Thought we were having fun.', atMs: 0 },
    { text: ' Four.', atMs: 1700 },
    { text: ' Five?', atMs: 2100 },
  ];
  assert.equal(heardOf(counting, 4640, 1900).text, 'Thought we were having fun.');
  assert.equal(heardOf(counting, 4640, 2000).text, 'Thought we were having fun. Four.');
});

test('a cut at the very end, or after it, is the whole reply; nothing played is nothing heard', () => {
  const spans = [
    { text: 'Knew it.', atMs: 0 },
    { text: " Then let's see how you handle it.", atMs: 700 },
  ];
  assert.equal(heardOf(spans, 1600, 1400).whole, true);
  assert.equal(heardOf(spans, 1600, 1400).text, "Knew it. Then let's see how you handle it.");
  // The recording keeps its own, tighter rule for the very end.
  assert.equal(heardOf(spans, 1600, 1400, { wholeWithinMs: 50 }).whole, false);
  const none = heardOf(spans, 1600, 0);
  assert.equal(none.text, '');
  assert.equal(none.partial, null);
  assert.equal(none.unheard, "Knew it. Then let's see how you handle it.");
});

test('a reply still arriving: its last sentence may go on, so it is never taken as heard whole', () => {
  const spans = [
    { text: 'Knew it.', atMs: 0 },
    { text: " Then let's see how you handle it.", atMs: 700 },
  ];
  // Only 1.2 s of its sound has come, and all of that has played.
  const heard = heardOf(spans, 1200, 1200, { open: true });
  assert.equal(heard.whole, false);
  assert.equal(heard.text, 'Knew it.');
  assert.equal(heard.partial?.text, "Then let's see how you handle it.");
});

test('where the voice says when each word ended, the words of the cut sentence that were out are heard', () => {
  const spans = [
    { text: 'Knew it.', atMs: 0 },
    {
      text: " Then let's see how you handle it.",
      atMs: 700,
      words: [
        { text: 'Then', endMs: 180 },
        { text: "let's", endMs: 360 },
        { text: 'see', endMs: 480 },
        { text: 'how', endMs: 600 },
        { text: 'you', endMs: 700 },
        { text: 'handle', endMs: 820 },
        { text: 'it.', endMs: 900 },
      ],
    },
  ];
  const heard = heardOf(spans, 1600, 700 + 500);
  assert.equal(heard.text, "Knew it. Then let's see");
  assert.equal(heard.partial?.words, "Then let's see");
});

test('the reply now playing keeps each sentence against the sound that went out before it', () => {
  const words = new ReplyWords();
  words.begin();
  assert.equal(words.words('Knew it.'), 0);
  words.sound(400);
  words.sound(300);
  // Two pieces of words at the same point in the sound are one sentence (as the lane journal has them).
  assert.equal(words.words(" Then let's see"), 700);
  assert.equal(words.words(' how you handle it.'), 700);
  words.sound(900);
  assert.equal(words.soundMs, 1600);
  assert.equal(words.heard(900).text, 'Knew it.');
  assert.equal(words.heard(900).partial?.text, "Then let's see how you handle it.");
  // A new reply starts from nothing.
  words.begin();
  assert.equal(words.heard(0).text, '');
});

test('the cohost is told what was heard, and that a sentence it was cut in was cut part way', () => {
  const spans = [
    { text: 'Knew it.', atMs: 0 },
    { text: " Then let's see how you handle it.", atMs: 700 },
  ];
  assert.match(cutOffNote(heardOf(spans, 1600, 900)), /They heard all of: "Knew it\." Then they cut in part way through "Then let's see how you handle it\."/);
  assert.match(cutOffNote(heardOf(spans, 1600, 690)), /The only part of your last reply anyone heard was: "Knew it\."/);
  assert.match(cutOffNote(heardOf(spans, 1600, 300)), /part way through your first sentence, "Knew it\."/);
  assert.match(cutOffNote(heardOf(spans, 1600, 0)), /before any of your last reply was heard/);
});
