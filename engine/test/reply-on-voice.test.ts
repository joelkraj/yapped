import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closingDip, cohostLines, oneCaptionAtATime, planCuts, splitGlued, unglue, type SessionEvent } from '../src/render/autoedit.js';
import type { Word } from '../src/render/words.js';

// What the voice track was heard saying (events/words.json), one word per [text, start, end].
const said = (speaker: Word['speaker'], ...words: [string, number, number][]): Word[] => words.map(([text, startSec, endSec]) => ({ text, startSec, endSec, speaker }));
const reply = (number: number, t: number, durationSec: number, text: string): SessionEvent => ({ t, type: 'cohost-reply', reply: number, durationSec, text });
const between = (words: Word[], from: number, to: number) =>
  words
    .filter((word) => word.speaker === 'cohost' && word.startSec >= from && word.startSec < to)
    .map((word) => word.text)
    .join(' ');

// The end of the 41a022 bunker build (25 Nov). Each reply's record is a sentence behind its sound: it
// lacks the reply's first sentence and ends on the next reply's, run on with no space.
const heard41a022 = said(
  'cohost',
  ['Sure,', 365.12, 365.42], ['Joel,', 365.42, 365.82], ['but', 366.14, 366.38], ['you', 366.38, 366.64], ['just', 366.64, 366.9], ['said', 366.9, 367.06], ["you'd", 367.06, 367.32], ['hunt', 367.32, 367.44], ['my', 367.46, 367.76], ['food,', 367.76, 368.04], ['too.', 368.52, 368.54],
  ['Okay,', 373.35, 373.72], ['the', 374.12, 374.22], ["reader's", 374.22, 374.72], ['asking,', 374.72, 375.0], ['who', 375.38, 375.48], ['built', 375.53, 375.76], ['it', 375.76, 376.06], ['better?', 376.06, 376.36],
  ['Honest', 376.74, 377.04], ['answer,', 377.04, 377.42], ['Joel.', 377.7, 377.84], ['My', 378.6, 378.76], ['food', 378.76, 378.96], ['lasts', 378.96, 379.44], ['10', 379.54, 379.84], ['years,', 379.84, 380.28], ['and', 380.6, 380.78], ['your', 380.78, 381.04], ['generator', 381.04, 381.4], ['dies', 381.4, 381.74], ['when', 381.74, 381.96], ['the', 381.96, 382.18], ['fuel', 382.18, 382.32], ['runs', 382.32, 382.6], ['out.', 382.6, 382.92],
  ['So', 383.24, 383.54], ["I'm", 383.66, 383.9], ['not', 383.9, 384.12], ['sweating', 384.12, 384.36], ['it.', 384.38, 384.68], ['Who', 384.86, 384.98], ['do', 384.98, 385.14], ['you', 385.14, 385.4], ['think', 385.4, 385.58], ['wins?', 385.58, 385.94],
  ["Doctor's", 399.3, 399.8], ['good,', 399.8, 399.98], ['Joel,', 400.1, 400.4], ["I'll", 400.5, 400.7], ['give', 400.7, 400.9], ['you', 400.9, 401.0], ['that.', 401.0, 401.3], ['But', 401.6, 401.8], ['a', 401.8, 401.9], ['doctor', 401.9, 402.3], ['with', 402.3, 402.5], ['no', 402.5, 402.7], ['food', 402.7, 403.0], ['is', 403.0, 403.1], ['just', 403.1, 403.3], ['a', 403.3, 403.4], ['guy', 403.4, 403.6], ['watching', 403.6, 404.0], ['us', 404.0, 404.2], ['starve.', 404.2, 404.7],
);
const records41a022 = [
  reply(56, 363.756, 4.88, "Sure, Joel, but you just said you'd hunt my food too.Okay, the reader's asking who built it better."),
  reply(57, 373.322, 12.96, "Honest answer, Joel: my food lasts ten years, and your generator dies when the fuel runs out. So I'm not sweating it. Who do you think wins?Doctor's good, Joel, I'll give you that."),
  reply(58, 399.165, 10.48, 'But a doctor with no food is just a guy watching us starve.'),
];

test("a reply's words are captioned where the voice says them, not over the time its record was logged for", () => {
  const { words, corrected } = cohostLines(heard41a022, records41a022);
  assert.deepEqual(corrected, []);
  // "So I'm not sweating it." is where it is heard, 383.24 to 384.68 s, with the record's spelling around it.
  const so = words.filter((word) => word.speaker === 'cohost' && word.startSec >= 383 && word.endSec <= 384.7);
  assert.equal(so.map((word) => word.text).join(' '), "So I'm not sweating it.");
  assert.equal(so[0]!.startSec, 383.24);
  assert.equal(between(words, 376.5, 383.2), 'Honest answer, Joel: my food lasts ten years, and your generator dies when the fuel runs out.');
  // The end of the reply before, which plays at the start of this one's time, is shown once, in its
  // record's spelling (it is that reply's record's last sentence).
  assert.equal(between(words, 373, 376.5), "Okay, the reader's asking who built it better.");
  assert.equal(between(words, 363, 370), "Sure, Joel, but you just said you'd hunt my food too.");
  // The record's last sentence was said at the start of the next reply, and is captioned there only.
  assert.equal(between(words, 384.8, 399), 'Who do you think wins?');
  assert.equal(between(words, 399, 401.5), "Doctor's good, Joel, I'll give you that.");
  // No word has two sentences in it.
  assert.ok(words.every((word) => !/[a-z][.?!][A-Z]/.test(word.text)), words.map((word) => word.text).join(' '));
});

test('a record that says more after its last heard word is captioned only while the voice goes on', () => {
  const heardWords = said('cohost', ['Ten', 10.0, 10.3], ['years', 10.3, 10.7], ['of', 10.7, 10.8], ['cans.', 10.8, 11.2]);
  const record = [reply(4, 9.9, 4, 'Ten years of cans. Beat that.')];
  // The voice stops with "cans.": the rest of the record was never said here.
  const quiet = cohostLines(heardWords, record, [{ startSec: 9.95, endSec: 11.25 }]);
  assert.equal(between(quiet.words, 0, 20), 'Ten years of cans.');
  // The voice goes on for another second the transcription did not write: the record's words go there.
  const on = cohostLines(heardWords, record, [{ startSec: 9.95, endSec: 12.3 }]);
  assert.equal(between(on.words, 0, 20), 'Ten years of cans. Beat that.');
  assert.ok(on.words.at(-1)!.endSec <= 12.4 && on.words.at(-2)!.startSec >= 11.2);
});

test('sentences run together are split: in the record, in a caption, and in a word', () => {
  assert.equal(unglue('He drops anyone before the door.One dollar?'), 'He drops anyone before the door. One dollar?');
  assert.equal(unglue('Wait.. what? 3.5 dollars, U.S. money'), 'Wait.. what? 3.5 dollars, U.S. money');
  // The d7678f karate guy (25 Nov): reply 3's record ends on reply 4's "One dollar?".
  const heardWords = said(
    'cohost',
    ['He', 17.5, 17.8], ['drops', 17.8, 18.21], ['anyone', 18.21, 18.64], ['before', 18.64, 19.02], ['the', 19.02, 19.28], ['door', 19.28, 19.7],
    ['One', 21.95, 22.31], ['dollar', 22.31, 22.8], ['you', 22.88, 23.11], ['said', 23.11, 23.27],
  );
  const { words } = cohostLines(heardWords, [reply(3, 16.826, 2.88, 'He drops anyone before the door.One dollar?'), reply(4, 21.897, 3.761, 'You said')]);
  assert.equal(between(words, 16, 20), 'He drops anyone before the door.');
  assert.equal(between(words, 21, 22.5), 'One dollar?');
  const [door, one] = splitGlued(said('cohost', ['door.One', 19.0, 20.0]));
  assert.deepEqual([door!.text, one!.text], ['door.', 'One']);
  assert.ok(Math.abs(door!.endSec - 19.625) < 1e-9 && one!.startSec === door!.endSec && one!.endSec === 20);
});

test("the Short's last cut stops at a sentence's end inside a word that runs two sentences together", () => {
  // "...when the fuel runs out.So I'm not sweating it." in one breath, the stop and the next word written as one.
  const words = said('cohost', ['the', 381.96, 382.18], ['fuel', 382.18, 382.32], ['runs', 382.32, 382.6], ['out.So', 382.6, 383.6], ["I'm", 383.66, 383.9], ['not', 383.9, 384.12], ['sweating', 384.12, 384.36], ['it.', 384.38, 384.68]);
  const spoke = { creator: [], cohost: [{ startSec: 381.9, endSec: 384.7 }] };
  const cuts = planCuts([{ startSec: 381.9, endSec: 382.8 }], spoke, [], 400, { words });
  // "out." ends two thirds of the way into the word by its letters (four of six), at 383.27 s, and "So"
  // starts right there: the Short cannot end between them (the next word would be under its end), so it
  // takes in the short line that follows and ends after "it." at 384.68 s, in the pause (5 Dec, 41a022).
  const end = cuts.at(-1)!.endSec;
  assert.ok(end >= 384.68 && end <= 384.68 + 0.85, `ends at ${end}`);
});

test("the reader's line that names the item keeps its caption over the cohost talking at the same moment", () => {
  // The 731f3d whole game (17 Nov) opens on both at once, and the transcription heard only Gremlin.
  const reader = said('producer', ['First', 12.73, 12.95], ['up:', 12.95, 13.2], ['Time', 13.2, 13.5], ['travel.', 13.5, 13.88]);
  const gremlin = said('cohost', ['Waiting', 12.73, 12.99], ['on', 12.99, 13.23], ['you', 13.23, 13.37], ['to', 13.37, 13.53], ['name', 13.53, 13.73], ['something.', 13.73, 14.21]);
  const joel = said('creator', ['Time', 16.13, 16.21], ['travel.', 16.21, 16.55]);
  const words = [...reader, ...gremlin, ...joel].sort((a, b) => a.startSec - b.startSec);
  const shown = oneCaptionAtATime(words, ['Time travel', 'Reading minds']);
  assert.equal(shown.filter((word) => word.speaker === 'producer').map((word) => word.text).join(' '), 'First up: Time travel.');
  assert.deepEqual(shown.filter((word) => word.speaker === 'cohost'), []);
  // A line of the reader's that names nothing still gives way to the cohost, as before.
  const other = oneCaptionAtATime([...said('producer', ['The', 12.73, 13.0], ['rest', 13.0, 13.3], ['go.', 13.3, 13.6]), ...gremlin].sort((a, b) => a.startSec - b.startSec), ['Time travel']);
  assert.deepEqual(other.filter((word) => word.speaker === 'producer'), []);
  assert.equal(other.length, gremlin.length);
});

// The d7678f karate guy (25 Nov) at the bid: reply 6's record ends on "I'll go seven.", which is heard
// from 33.17 s, the moment reply 6's time ends; reply 7's record, "He's guarding my door.", is heard 4 s
// after its own time, in reply 8's.
const heardKarate = said(
  'cohost',
  ['huh?', 30.53, 30.87], ["That's", 31.09, 31.33], ['not', 31.33, 31.49], ['even', 31.49, 31.67], ['a', 31.67, 31.89], ['real', 31.89, 32.13], ['number', 32.13, 32.59], ['Joel.', 32.59, 32.91],
  ["I'll", 33.17, 33.53], ['go', 33.53, 33.83], ['Seven', 34.17, 34.67],
  ["he's", 37.44, 37.72], ['guarding', 37.72, 37.94], ['my', 37.94, 38.24], ['door.', 38.3, 38.6],
);
const recordsKarate = [
  reply(6, 29.095, 4.08, "Huh? That's not even a real number, Joel.I'll go seven."),
  reply(7, 33.178, 1.68, "He's guarding my door."),
  reply(8, 37.355, 3.04, "Nobody's getting past.I paid too much, didn't I?"),
];

test("a record's last sentence heard just after its reply's time is captioned where it is heard: the bid stays", () => {
  const { words } = cohostLines(heardKarate, recordsKarate, [{ startSec: 30.5, endSec: 34.7 }, { startSec: 37.4, endSec: 38.6 }]);
  assert.equal(between(words, 33, 35), "I'll go seven.");
  assert.equal(words.find((word) => word.text === 'seven.')!.startSec, 34.17);
  assert.equal(between(words, 35, 39), "He's guarding my door.");
  assert.equal(words.find((word) => word.text === "He's")!.startSec, 37.44);
  // A lone common word in the next reply's time is not taken for the record's: "my" here is the next one's.
  const lone = cohostLines(said('cohost', ['Ten', 10.0, 10.3], ['cans.', 10.3, 10.7], ['Wait', 12.2, 12.4], ['my', 12.4, 12.6], ['turn.', 12.6, 12.9]), [reply(1, 9.9, 1.0, 'Ten cans. Beat my'), reply(2, 12.1, 1.0, 'Wait my turn.')]);
  assert.equal(between(lone.words, 12, 13), 'Wait my turn.');
  // Words the next reply's own record has, in its own time, stay its own: 41a022 reply 44's record ends
  // "...is just a dead signal" and reply 45 says "I'm not bidding on a dead signal." (25 Nov).
  const signal = cohostLines(
    said('cohost', ['Wi-Fi', 276.7, 277.1], ['with', 277.1, 277.3], ['nobody', 277.3, 277.7], ['online?', 277.7, 278.1], ["I'm", 280.1, 280.3], ['not', 280.3, 280.6], ['bidding', 280.6, 280.8], ['on', 280.8, 281.0], ['a', 281.0, 281.2], ['dead', 281.2, 281.5], ['signal.', 281.5, 281.9]),
    [reply(44, 275.171, 2.908, 'Okay. Wi-Fi with nobody online is just a dead signal'), reply(45, 278.188, 4.08, "I'm not bidding on a dead signal.")],
  );
  assert.equal(between(signal.words, 280, 283), "I'm not bidding on a dead signal.");
  // The rest of the breath the record's words are heard in comes with them, misheard or not (14 Nov 7506d8).
  const bow = cohostLines(said('cohost', ['watch', 7.7, 8.2], ['me.', 8.2, 8.7], ["Bo's", 10.6, 10.9], ['a', 10.9, 11.0], ['hobby.', 11.0, 11.5], ['Five,', 11.9, 12.2], ['Joel.', 12.2, 12.5]), [reply(1, 6.456, 1.9, "Watch me.Bow's a hobby."), reply(2, 10.4, 2.0, 'Five, Joel.')]);
  assert.equal(between(bow.words, 6, 13), "Watch me. Bow's a hobby. Five, Joel.");
  assert.equal(bow.words.find((word) => word.text === "Bow's")!.startSec, 10.6);
});

test('with no voice track to check, the rest of a record and an opening the transcription missed are still captioned', () => {
  // e1f767 (16 Nov): "Next round." heard only as "Next", the reader saying "Round two." over its end.
  const next = cohostLines(said('cohost', ['Next', 62.1, 62.45]), [reply(10, 61.9, 1.1, 'Next round.')]);
  assert.equal(between(next.words, 60, 64), 'Next round.');
  const round = next.words.find((word) => word.text === 'round.')!;
  assert.ok(round.startSec >= 62.4 && round.endSec <= 63.1, JSON.stringify(round));
  // 37c146 (17 Nov): heard from "free", 0.07 s after the reply was logged.
  const gave = cohostLines(said('cohost', ['free', 82.87, 83.1], ['security.', 83.1, 83.6]), [reply(5, 82.8, 1.2, 'You gave away free security.')]);
  assert.equal(between(gave.words, 80, 85), 'You gave away free security.');
  assert.ok(gave.words.every((word, i, all) => i === 0 || word.startSec >= all[i - 1]!.startSec));
});

test("a Short's closing cut that ends where the next word is written ends in the quiet before it", () => {
  // 41a022: "...runs out." ends at 382.92 s, and the cut was held to 383.22 s, 0.02 s before "So" as written.
  const words = said('cohost', ['runs', 382.32, 382.6], ['out.', 382.6, 382.92], ['So', 383.24, 383.54]);
  assert.deepEqual(closingDip(words, 383.22), [382.92, 383.24]);
  // A cut that ends clear of the next word is left where it is.
  assert.equal(closingDip(words, 382.95), null);
  // A last word that runs straight on into the next is looked at just around the end, as before, but no
  // further into the next word than 0.01 s (b5596f's "now. I" was cut 0.04 s into "I").
  const dip = closingDip(said('creator', ['food.', 10.0, 10.5], ['Are', 10.5, 10.7]), 10.5);
  assert.ok(Math.abs(dip![0] - 10.42) < 1e-9 && Math.abs(dip![1] - 10.51) < 1e-9);
  const late = closingDip(said('cohost', ['now.', 349.5, 350.05], ['I', 350.05, 350.3]), 350.09);
  assert.ok(late![1] <= 350.06 + 1e-9);
});
