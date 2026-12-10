import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ItemBrief, SegmentPlan } from '@yapped/shared';
import { factsOf, type PairRow } from '../src/cohost/pair.js';
import { pauseCue, segmentSetup, STREAM_RULES } from '../src/cohost/stream-setup.js';

/**
 * What the cohost is told a part of a stream is. It is a friend with its own hedged side, never an
 * assistant or an interviewer; it has not seen or read anything and never says it has; it never asks the
 * creator to describe what is on; and a sign-off ends on a callback when the record has one.
 */

const TYPES: SegmentPlan['type'][] = ['open', 'hits', 'story', 'react', 'posts', 'bit', 'reset', 'close'];
const names = { creator: 'Joel', cohost: 'Gremlin' };
const item: ItemBrief = {
  id: 'clip',
  kind: 'video',
  title: 'A streamer builds a house in a day',
  source: 'Some Channel',
  summary: 'A build video that claims a whole house went up in 24 hours.',
  cohost: 'You doubt the 24 hours.',
  beats: [{ note: 'the roof goes on', atSec: 30 }, { note: 'the reveal', atSec: 90 }],
};
const row = (n: number, winner: 'creator' | 'cohost'): PairRow =>
  ({ sessionId: `2026-12-0${n}-10-00-00-abcdef`, at: `2026-12-0${n}T10:00:00.000Z`, deckId: `d${n}`, title: `Game ${n}`, format: 'blind-auction', winner, why: 'score' }) as PairRow;
const pair = { ...factsOf([row(1, 'cohost'), row(2, 'cohost'), row(3, 'creator')], { names, stake: { text: 'The loser eats a raw onion', setAt: '2026-12-08T10:00:00.000Z' } }), names };

const every = () => [
  segmentSetup({ segment: null }),
  segmentSetup({ segment: { title: 'Just talking' } }),
  ...TYPES.flatMap((type) => [
    segmentSetup({ segment: { title: `Part ${type}`, type } }),
    segmentSetup({ segment: { title: `Part ${type}`, type }, item }),
    segmentSetup({ segment: { title: `Part ${type}`, type }, item, pair, names }),
  ]),
];

test('no setup offers help, claims to have watched or read anything, or has it ask Joel what he saw', () => {
  for (const setup of every()) {
    assert.equal(/how can i help/i.test(setup), false, setup);
    assert.equal(/\b(?:you|i)(?:'ve| have)? (?:watched|seen|read|heard)\b/i.test(setup), false, `claims to have seen it: ${setup}`);
    assert.equal(/\b(?:I|you) (?:just )?(?:watched|saw)\b/i.test(setup), false, setup);
    assert.equal(/\bask (?:him|them|joel)\b[^.]{0,40}\b(?:saw|seen|watched|describe|what (?:it|happens))/i.test(setup), false, `has it ask what he saw: ${setup}`);
    assert.equal(/marvel/i.test(setup), false);
    // The rules of its character are in every one.
    for (const rule of STREAM_RULES) assert.ok(setup.includes(rule));
  }
});

test("every setup with an item contains 'You have not seen' and the item, with the cohost's position and no times", () => {
  for (const type of TYPES) {
    const setup = segmentSetup({ segment: { title: 'The part', type }, item });
    assert.ok(setup.includes('You have not seen'), type);
    assert.ok(setup.includes('A streamer builds a house in a day'));
    assert.ok(setup.includes('You doubt the 24 hours.'));
    assert.ok(setup.includes('WHAT IS ON NOW'));
  }
  assert.ok(segmentSetup({ segment: null, item }).includes('You have not seen'));
});

test("each part says which part it is and the segment's title; no plan is plain talk", () => {
  assert.match(segmentSetup({ segment: { title: 'Drama hour', type: 'story' } }), /"Drama hour"[\s\S]*one story taken slowly/);
  assert.match(segmentSetup({ segment: { title: 'Clips', type: 'react' } }), /reacting to clips/);
  assert.match(segmentSetup({ segment: { title: 'Posts', type: 'posts' } }), /reading posts/);
  assert.match(segmentSetup({ segment: { title: 'Hi', type: 'open' } }), /opening of the stream/);
  assert.match(segmentSetup({ segment: { title: 'News', type: 'hits' } }), /news and trends/);
  assert.match(segmentSetup({ segment: { title: 'Just talking' } }), /two of you talking/);
  assert.match(segmentSetup({ segment: null }), /two of you talking/);
});

test('the sign-off ends on a callback: the open stake, else the newest kept line; nothing invented without a record', () => {
  const close = segmentSetup({ segment: { title: 'Goodnight', type: 'close' }, pair, names });
  assert.match(close, /This is the sign-off: end on one callback from between you two\./);
  assert.match(close, /The stake still open between you: The loser eats a raw onion\. Call back to it\./);
  assert.match(close, /BETWEEN YOU TWO:\nYour record against Joel/);

  const kept = { ...factsOf([], { names, canon: [{ id: 'abcd', text: 'Gremlin still owes Joel a rematch', at: '2026-12-08T10:00:00.000Z' }] }), names };
  assert.match(segmentSetup({ segment: { title: 'Goodnight', type: 'close' }, pair: kept, names }), /A line kept between you two: Gremlin still owes Joel a rematch\. Call back to it\./);

  const none = segmentSetup({ segment: { title: 'Goodnight', type: 'close' }, pair: { ...factsOf([], { names }), names }, names });
  assert.equal(/Call back to it|BETWEEN YOU TWO|Your record/.test(none), false, none);
  assert.equal(/Call back to it/.test(segmentSetup({ segment: { title: 'Goodnight', type: 'close' } })), false);
});

test('the pause cue: a recap, the nearest timed beat, the held chat line, and the whole item when it was never told', () => {
  const cue = pauseCue(item, { atSec: 95, chat: { who: 'sam', text: 'that roof is fake' } });
  assert.match(cue, /^You two are on: "A streamer builds a house in a day", from Some Channel\./);
  assert.match(cue, /Where it stopped: the reveal\./);
  assert.match(cue, /sam says: "that roof is fake"/);
  assert.match(cue, /Come in now with your own take/);
  assert.equal(cue.includes('A build video that claims'), false, 'told already: the summary is not repeated');

  assert.match(pauseCue(item, { atSec: 45 }), /Where it stopped: the roof goes on\./);
  assert.match(pauseCue(item, { atSec: 5 }), /Where it stopped: the roof goes on\./, 'before the first beat: the first');
  assert.equal(/Where it stopped/.test(pauseCue({ ...item, beats: [{ note: 'untimed' }] }, { atSec: 45 })), false, 'untimed beats name no place');

  const untold = pauseCue(item, { untold: true });
  assert.match(untold, /^You were not told about this yet\./);
  assert.ok(untold.includes('A build video that claims a whole house went up in 24 hours.'));
  assert.ok(untold.includes('You doubt the 24 hours.'));
});
