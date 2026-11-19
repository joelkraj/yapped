import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BEAT_MS, createColdShoulder, isDig, LONG_SILENCE_MS } from '../src/cohost/dig.js';
import { news } from '../src/game/deck-writer.js';
import { parseTrends, trendFor, trendNotes } from '../src/trends.js';

test('a shot at the cohost itself is told from talk about the game', () => {
  for (const shot of ["You're trash at this.", 'Shut up.', 'Oh shut the hell up', "You're just a program.", 'You are just an AI', 'Nobody asked you.', 'I built you, remember?', "You don't know what you're talking about", 'Bro you suck', "You're so annoying", "I'll unplug you", 'You have no taste'])
    assert.equal(isDig(shot), true, shot);
  for (const talk of ['Your lineup stinks.', 'That was a terrible pick.', 'Seven.', "I'll go five. You overpaid.", 'That movie is trash.', "You're winning, I hate it.", 'You are so lucky.', "You're trash, just kidding, love you", 'Who asked for pretzels?', 'I made a mistake', 'Next one.'])
    assert.equal(isDig(talk), false, talk);
});

test('one shot gets a beat; a second in a row gets the long silence, once', () => {
  const shoulder = createColdShoulder();
  const t = 1_000_000;
  assert.equal(shoulder.heard('Nice pick.', t), 0);
  assert.equal(shoulder.heard("You're trash.", t), BEAT_MS);
  // The same sentence heard again a moment later (as it ends, by the service) is the same shot.
  assert.equal(shoulder.heard("You're trash.", t + 900), 0);
  assert.equal(shoulder.heard('Shut up.', t + 12_000), LONG_SILENCE_MS);
  // Still piling on: back to a beat, the long silence is not a habit.
  assert.equal(shoulder.heard('You suck.', t + 30_000), BEAT_MS);
  // Much later, alone: a beat.
  assert.equal(shoulder.heard('Nobody asked you.', t + 600_000), BEAT_MS);
  assert.equal(shoulder.heard("You're just a program.", t + 610_000), LONG_SILENCE_MS);
});

test("this week's topics are read from the search model's reply, and what is not a game is dropped", () => {
  const names = ['GTA III', 'Vice City', 'San Andreas', 'GTA IV', 'GTA V', 'GTA VI'];
  const reply = `Here you go:\n${JSON.stringify({
    trends: [
      { topic: 'GTA 6 is out', what: 'Rockstar released Grand Theft Auto VI on November 19, 2026.', argued: 'Whether it beats San Andreas.', things: [...names, 'GTA V'] },
      { topic: 'Actor on trial', what: 'A famous actor was sentenced this week.', argued: 'x', things: names },
      { topic: 'Thin one', what: 'Something happened.', argued: 'x', things: ['A', 'B'] },
      { topic: 'gta 6 is out', what: 'Again.', argued: 'x', things: names },
    ],
  })}`;
  const trends = parseTrends(reply);
  assert.deepEqual(trends.map((t) => t.topic), ['GTA 6 is out']);
  assert.equal(trends[0]!.things.length, 6); // the repeated name is one name
  assert.deepEqual(parseTrends('no json here'), []);
  assert.equal(trendFor(trends, 'gta 6')?.topic, 'GTA 6 is out');
  assert.equal(trendFor(trends, 'the Oscars'), undefined);
  assert.equal(trendFor(trends, ''), undefined);
  // The deck writer is told what is new, and only when there is something to tell.
  assert.match(news(trendNotes(trends[0]!)), /GTA VI/);
  assert.equal(news(undefined), '');
});

test('the new thing a game of this week is about is always dealt, and late in a ranking', async () => {
  const { withMust } = await import('../src/game/blind-auction.js');
  const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => ({ id }));
  for (let i = 0; i < 30; i++) {
    const dealt = withMust(list, 4, ['g']);
    assert.equal(dealt.length, 4);
    assert.ok(dealt.some((item) => item.id === 'g'));
    const late = withMust(list, 5, ['a'], true).map((item) => item.id);
    assert.ok(late.indexOf('a') >= 3, late.join());
    assert.equal(new Set(late).size, 5);
  }
  assert.deepEqual(withMust(list, 3).map((item) => item.id), ['a', 'b', 'c']);
});

test('a laugh the voice writes down as a stage direction is not passed on as words', async () => {
  const { withoutDirections } = await import('../src/live/socket.js');
  const whole = (pieces: string[]) => {
    const state = { depth: 0 };
    return pieces.map((piece) => withoutDirections(piece, state)).join('').replace(/\s+/g, ' ').trim();
  };
  assert.equal(whole(['*(wheezing, breathless laugh)* …that bird would win.']), 'that bird would win.');
  assert.equal(whole(['*(short, bre', 'athy laugh)* Seven bucks ', 'for a bald spot!']), 'Seven bucks for a bald spot!');
  assert.equal(whole(['[laughing] What a steal, bro!']), 'What a steal, bro!');
  assert.equal(whole(['Five. I need that one.']), 'Five. I need that one.');
});
