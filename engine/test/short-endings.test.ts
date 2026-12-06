import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captionCards, closingDip, endingContext, endingCuts, misplacedWord, planCuts, POST_ROLL_SEC, withRecordStops, type SessionEvent } from '../src/render/autoedit.js';
import type { Word } from '../src/render/words.js';

// One speaker's words, one per [text, start, end].
const said = (speaker: Word['speaker'], ...words: [string, number, number][]): Word[] => words.map(([text, startSec, endSec]) => ({ text, startSec, endSec, speaker }));
const lastEnd = (cuts: { endSec: number }[]) => cuts.at(-1)!.endSec;

test('a Short that ends inside a line someone carries straight on with ends on the complete line before it', () => {
  const words = [
    ...said('cohost', ['It', 10.0, 10.2], ['is', 10.2, 10.4], ['mine.', 10.4, 10.8]),
    // Joel starts, and goes on talking past the end of the Short for more than FINISH_LINE_SEC.
    ...said('creator', ['I', 11.5, 11.6], ['was', 11.6, 11.8], ['going', 11.8, 12.1], ['to', 12.1, 12.2], ['say', 12.2, 12.5], ['that', 12.6, 12.8], ['the', 12.9, 13.0], ['whole', 13.0, 13.4], ['thing', 13.5, 14.0], ['is', 14.1, 14.3], ['rigged.', 14.4, 15.6]),
  ];
  const { cuts, notes } = endingCuts([{ startSec: 8, endSec: 12.55 }], words, {});
  assert.ok(Math.abs(lastEnd(cuts) - 10.8) < 0.2, `ends at ${lastEnd(cuts)}`);
  assert.match(notes.join(' '), /unfinished/);
});

test('an unfinished last line its speaker ends within a couple of seconds is finished instead', () => {
  // ecd0db's "Fine, pizza." had been cut after "Fine,".
  const words = [...said('cohost', ['Ten.', 77.72, 78.08], ['Fine,', 78.58, 78.9], ['pizza.', 79.28, 79.56])];
  const { cuts, notes } = endingCuts([{ startSec: 76, endSec: 78.95 }], words, {});
  assert.ok(lastEnd(cuts) >= 79.56 && lastEnd(cuts) <= 79.75, `ends at ${lastEnd(cuts)}`);
  assert.match(notes.join(' '), /finished/);
});

test('a stop its speaker runs straight on from is taken on to the next stop when that comes soon, and kept when it does not', () => {
  // fc1d12: "...this close to esports." with "One more question away." 0.04 s after.
  const soon = said('creator', ['this', 169.9, 170.24], ['close', 170.24, 170.42], ['to', 170.43, 170.64], ['eSports.', 170.64, 171.1], ['one', 171.14, 171.36], ['more', 171.36, 171.5], ['question', 171.5, 171.82], ['away.', 171.82, 172.08]);
  assert.ok(lastEnd(endingCuts([{ startSec: 168, endSec: 171.12 }], soon, {}).cuts) >= 172.08);
  // 13dad1: "He's an entertainer." with "So as an entertainer, ..." 0.06 s after, and on for seconds.
  const late = said('creator', ["He's", 148.7, 149.06], ['an', 149.06, 149.26], ['entertainer.', 149.27, 149.94], ['So', 150.0, 150.26], ['as', 150.5, 150.8], ['an', 150.8, 151.0], ['entertainer,', 151.0, 151.6], ['he', 151.7, 151.9], ['does', 151.9, 152.2], ['his', 152.2, 152.4], ['job.', 152.4, 153.0]);
  const { cuts } = endingCuts([{ startSec: 147, endSec: 149.96 }], late, {});
  assert.equal(lastEnd(cuts), 149.96);
});

test('a Short that ends on the reader putting up the next item, with its result outside, ends before it', () => {
  const events: SessionEvent[] = [
    { t: 20, type: 'game', item: 'Lamp', itemNumber: 1, phase: 'bidding' } as SessionEvent,
    { t: 30, type: 'sound', name: 'sale' } as SessionEvent,
    { t: 33, type: 'reader', text: 'Next: A flamethrower.', ms: 1500 } as SessionEvent,
    { t: 33.2, type: 'game', item: 'Flamethrower', itemNumber: 2, phase: 'bidding' } as SessionEvent,
  ];
  const words = [
    ...said('creator', ['Sold', 29.0, 29.4], ['to', 29.4, 29.5], ['me.', 29.5, 29.9]),
    ...said('cohost', ['Enjoy', 31.0, 31.4], ['your', 31.4, 31.6], ['lamp.', 31.6, 32.1], ['Next:', 33.0, 33.4], ['A', 33.4, 33.5], ['flamethrower.', 33.5, 34.4]),
  ];
  const ctx = endingContext(events);
  assert.equal(ctx.readerLines![0]!.opens, true);
  const { cuts, notes } = endingCuts([{ startSec: 25, endSec: 34.6 }], words, ctx);
  assert.ok(lastEnd(cuts) >= 32.1 && lastEnd(cuts) < 32.5, `ends at ${lastEnd(cuts)}`);
  assert.match(notes.join(' '), /reader puts up what comes next/);
});

test('a reader line whose result is in the Short is left in it', () => {
  const events: SessionEvent[] = [
    { t: 33, type: 'reader', text: 'Next: A flamethrower.', ms: 1500 } as SessionEvent,
    { t: 40, type: 'sound', name: 'sale' } as SessionEvent,
  ];
  const words = [...said('cohost', ['Next:', 33.0, 33.4], ['A', 33.4, 33.5], ['flamethrower.', 33.5, 34.4]), ...said('creator', ['Mine.', 39.5, 39.9])];
  const { cuts } = endingCuts([{ startSec: 30, endSec: 40.3 }], words, endingContext(events));
  assert.equal(lastEnd(cuts), 40.3);
});

test('a last line that ends on a word no line ends on goes back to the complete line before it', () => {
  const words = [
    ...said('cohost', ['That', 5.0, 5.2], ['is', 5.2, 5.4], ['fair.', 5.4, 5.9]),
    ...said('creator', ['I', 7.0, 7.1], ['think', 7.1, 7.4], ['the', 7.4, 7.6]),
  ];
  const { cuts } = endingCuts([{ startSec: 3, endSec: 7.7 }], words, {});
  assert.ok(lastEnd(cuts) >= 5.9 && lastEnd(cuts) < 6.2, `ends at ${lastEnd(cuts)}`);
});

test('a question answered straight after takes its answer in', () => {
  const words = [
    ...said('creator', ['What', 50.0, 50.2], ['is', 50.2, 50.3], ['it?', 50.3, 50.7]),
    ...said('cohost', ["It's", 51.2, 51.4], ['a', 51.4, 51.5], ['lamp.', 51.5, 52.0]),
  ];
  const { cuts, notes } = endingCuts([{ startSec: 48, endSec: 50.8 }], words, {});
  assert.ok(lastEnd(cuts) >= 52.0, `ends at ${lastEnd(cuts)}`);
  assert.match(notes.join(' '), /answered/);
});

test('an ending is never moved back further than ENDING_BACK_MAX_SEC, nor past a result', () => {
  const words = [...said('cohost', ['Yes.', 1.0, 1.4]), ...said('creator', ['and', 20.0, 20.2], ['then', 20.2, 20.5], ['the', 20.6, 20.8])];
  const far = endingCuts([{ startSec: 0, endSec: 20.9 }], words, {});
  assert.equal(lastEnd(far.cuts), 20.9);
  assert.match(far.notes.join(' '), /left as it is/);
  const words2 = [...said('cohost', ['Yes.', 10.0, 10.4]), ...said('creator', ['and', 14.0, 14.2], ['then', 14.2, 14.5], ['the', 14.6, 14.8])];
  const result = endingCuts([{ startSec: 8, endSec: 14.9 }], words2, { results: [13] });
  assert.equal(lastEnd(result.cuts), 14.9);
  assert.match(result.notes.join(' '), /lose the result/);
});

test("Joel's words take his record's stops, where the transcript has none", () => {
  const words = said('creator', ['I', 169.56, 169.62], ['was', 169.62, 169.9], ['this', 169.9, 170.24], ['close', 170.24, 170.42], ['to', 170.43, 170.64], ['eSports', 170.64, 171.1], ['one', 171.14, 171.36], ['more', 171.36, 171.5], ['question', 171.5, 171.82], ['away,', 171.82, 172.08], ['you', 172.2, 172.56]);
  const events = [{ t: 173, type: 'you-text', text: 'I was this close to esports. One more question away. You' }];
  const stopped = withRecordStops(words, events);
  assert.deepEqual(stopped.map((word) => word.text), ['I', 'was', 'this', 'close', 'to', 'eSports.', 'One', 'more', 'question', 'away.', 'You']);
  // Untouched with no record.
  assert.equal(withRecordStops(words, []), words);
});

test('captions break at a stop or a pause, a few words to a card, the longer cards last', () => {
  const words = said('creator', ['I', 0, 0.1], ['just', 0.1, 0.3], ['need', 0.3, 0.5], ['one', 0.5, 0.7], ['more', 0.7, 0.9], ['big', 0.9, 1.1], ['hitter.', 1.1, 1.5], ['Buddy.', 3.0, 3.4]);
  const cards = captionCards(words).map((card) => card.map((word) => word.text).join(' '));
  assert.deepEqual(cards, ['I just need', 'one more big hitter.', 'Buddy.']);
});

test("a Short's closing cut that ends inside its last word goes on to the quiet after it", () => {
  // 13dad1 (5 Dec, arm C) ended at 149.91 s inside "entertainer." (to 149.94 s), with "So" at 150.00 s.
  const words = said('creator', ['an', 149.06, 149.26], ['entertainer.', 149.27, 149.94], ['So', 150.0, 150.26]);
  for (const at of [149.91, 149.96]) {
    const dip = closingDip(words, at)!;
    assert.ok(dip[0] >= 149.94 - 1e-9 && dip[1] <= 150.0 + 1e-9, `${at}: ${dip}`);
  }
});

test("the game's last item, played out and stopped before its result, is its Short's ending, not a lead-in", () => {
  // cae512's "Glowing in the dark" (ranked, never logged placed) and 37c146's home cinema (bid on, never sold).
  const events: SessionEvent[] = [
    { t: 20, type: 'game', item: 'Lamp', itemNumber: 1, phase: 'bidding' } as SessionEvent,
    { t: 30, type: 'sound', name: 'sale' } as SessionEvent,
    { t: 33, type: 'reader', text: 'Next: A home cinema.', ms: 1500 } as SessionEvent,
    { t: 33.2, type: 'game', item: 'A home cinema', itemNumber: 2, phase: 'bidding' } as SessionEvent,
    { t: 36.2, type: 'game', item: 'A home cinema', itemNumber: 2, phase: 'bidding', highBid: { by: 'creator', amount: 1 } } as unknown as SessionEvent,
  ];
  const words = [
    ...said('cohost', ['Enjoy', 31.0, 31.4], ['your', 31.4, 31.6], ['lamp.', 31.6, 32.1], ['Next:', 33.0, 33.4], ['A', 33.4, 33.5], ['home', 33.5, 33.8], ['cinema.', 33.8, 34.4]),
    ...said('creator', ['I', 35.5, 35.6], ['bid', 35.6, 35.9], ['one.', 35.9, 36.2]),
    ...said('cohost', ['Two.', 37.0, 37.4]),
  ];
  const ctx = endingContext(events);
  assert.deepEqual(ctx.readerLines![0]!.unresolvedMoves, [36.2]);
  const played = endingCuts([{ startSec: 25, endSec: 37.7 }], words, ctx);
  assert.equal(lastEnd(played.cuts), 37.7, played.notes.join(' '));
  // With none of its moves in the Short, the line is still a lead-in.
  const leadIn = endingCuts([{ startSec: 25, endSec: 34.6 }], words, ctx);
  assert.ok(lastEnd(leadIn.cuts) < 32.5, `ends at ${lastEnd(leadIn.cuts)}`);
});

test("a cut ends clean after a line another voice's word starts a few hundredths before the end of", () => {
  // 0130bf iron-man: Joel's sign-off ends at 338.18 s, Gremlin's cut-off "You really think a" starts at 338.13 s.
  const words = [
    ...said('cohost', ['Five', 324.8, 325.1], ['seconds?', 325.1, 325.48]),
    ...said('creator', ["We'll", 336.5, 336.8], ['see', 336.8, 337.0], ['you', 337.0, 337.2], ['next', 337.2, 337.6], ['time.', 337.6, 338.18]),
    ...said('cohost', ['You', 338.13, 338.3], ['really', 338.3, 338.6], ['think', 338.6, 338.85], ['a', 338.85, 338.95]),
  ];
  const { cuts, notes } = endingCuts([{ startSec: 320, endSec: 339.1 }], words, {});
  assert.ok(lastEnd(cuts) >= 338.18 && lastEnd(cuts) < 338.3, `ends at ${lastEnd(cuts)}: ${notes.join(' ')}`);
});

test('an ending moved back in more than one step is never moved back more than ENDING_BACK_MAX_SEC in all', () => {
  const words = [
    ...said('cohost', ['Fine.', 7.5, 8.0]),
    ...said('creator', ['All', 18.5, 18.7], ['right,', 18.7, 18.9], ["let's", 19.0, 19.2], ['see', 19.2, 19.4], ['what', 19.4, 19.6], ['you', 19.6, 19.8], ['have.', 19.8, 20.0]),
    ...said('creator', ['and', 29.6, 29.8], ['then', 29.8, 30.0], ['the', 30.0, 30.2]),
  ];
  const { cuts, notes } = endingCuts([{ startSec: 0, endSec: 30.3 }], words, {});
  assert.ok(lastEnd(cuts) >= 20.0 && lastEnd(cuts) < 20.5, `ends at ${lastEnd(cuts)}: ${notes.join(' ')}`);
  assert.match(notes.join(' '), /left as it is/);
});

test("a beat that runs on past its last word into the room is ended at the last word plus the post-roll", () => {
  // 37c146's "I dare you.", 2.56 s of quiet after it in the 5 Dec renders. (A pin of the outcome: the beat's quiet
  // end is taken out with the silences already, so this holds with or without the post-roll cap in planCuts.)
  const words = said('creator', ['I', 10.2, 10.4], ['dare', 10.4, 10.8], ['you.', 10.8, 11.5]);
  const cuts = planCuts([{ startSec: 10, endSec: 14.06 }], { creator: [{ startSec: 10.2, endSec: 11.5 }], cohost: [] }, [], 60, { words });
  assert.ok(Math.abs(lastEnd(cuts) - (11.5 + POST_ROLL_SEC)) < 0.05, `ends at ${lastEnd(cuts)}`);
});

test("a word with no length is left out of the captions only when it ends a line Joel's record logged before it", () => {
  const events = [{ t: 82.1, type: 'you-text', text: "All right, no one's sleeping here, buddy." }];
  const words = [
    ...said('creator', ['sleeping', 80.4, 80.52], ['here,', 80.52, 80.72], ['buddy', 88.65, 88.65], ['mmm,', 89.15, 89.51]),
    // cae512's "Yes, sir." twice, no record of them: heard where they are.
    ...said('creator', ['Yes,', 91.31, 91.65], ['sir.', 92.23, 92.23], ['Five.', 92.88, 93.19]),
    // Beside its speaker's words.
    ...said('creator', ['Am', 100.0, 100.0], ['I', 100.02, 100.2], ['Wolverine?', 100.2, 100.8]),
  ];
  const stray = misplacedWord(words, events);
  assert.deepEqual(words.filter(stray).map((word) => word.text), ['buddy']);
});
