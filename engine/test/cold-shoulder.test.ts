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

test('a shot only the quick model saw gets a beat, and the long silence only after one there was no doubt about', () => {
  const shoulder = createColdShoulder();
  const t = 5_000_000;
  assert.equal(shoulder.shot(t, false), BEAT_MS);
  assert.equal(shoulder.shot(t + 10_000, false), BEAT_MS); // two doubtful ones in a row are not piling on
  assert.equal(shoulder.heard("You're trash.", t + 60_000), BEAT_MS);
  assert.equal(shoulder.shot(t + 70_000, false), LONG_SILENCE_MS); // after a sure one, it is
});

test('a recorded laugh is never the one before, not too often, and cut short with a fade', async () => {
  const { createLaughs, LAUGH_EVERY_MS, shortened, verdictOf } = await import('../src/cohost/laughs.js');
  const takes = [Buffer.alloc(4, 1), Buffer.alloc(4, 2), Buffer.alloc(4, 3)];
  const laughs = createLaughs(takes);
  const first = laughs.choose(1000, 0);
  assert.ok(first);
  assert.equal(laughs.choose(2800, 0), first, 'a second sentence superseded the first take before it played');
  const deliveredAt = 4100;
  laughs.played(first, deliveredAt);
  assert.equal(laughs.choose(deliveredAt + LAUGH_EVERY_MS - 1), null);
  const second = laughs.choose(deliveredAt + LAUGH_EVERY_MS, 0);
  assert.ok(second && second !== first);
  assert.equal(createLaughs([]).choose(0), null);
  assert.equal(createLaughs([]).have, false);
  // 24 kHz, 16 bit: a three-second take comes back at the longest a laugh may be, ending in silence.
  const long = Buffer.alloc(24000 * 2 * 3);
  for (let i = 0; i < long.length; i += 2) long.writeInt16LE(10000, i);
  const cut = shortened(long, 1000);
  assert.equal(cut.length, 48000);
  assert.equal(cut.readInt16LE(0), 10000);
  assert.ok(Math.abs(cut.readInt16LE(cut.length - 2)) < 100);
  assert.equal(shortened(Buffer.alloc(100), 1000).length, 100);
  assert.equal(verdictOf('FUNNY'), 'funny');
  assert.equal(verdictOf(' shot.'), 'shot');
  assert.equal(verdictOf('SHOT', 'I think I overpaid, but water is the only thing you need.'), 'no');
  assert.equal(verdictOf('SHOT', 'you already asked me that'), 'no');
  assert.equal(verdictOf('SHOT', 'you rank everything by how loud you sound'), 'shot');
  assert.equal(verdictOf('FUNNY', 'You going to rob a baby now?'), 'funny');
  assert.equal(verdictOf('No'), 'no');
  assert.equal(verdictOf(null), 'no');
});

test("the service's own notes, written down as speech, are not captions", async () => {
  const { withoutNotes } = await import('../src/live/gemini-live.js');
  const leaked = 'Oh, here it is.    \n\n       Context: The reader just read "San Andreas". My locked rank for it is 3.\n       Style Check: Fast, punchy.\n       Draft: Oh, big one.Oh, big one.';
  assert.equal(withoutNotes(leaked, true), 'Oh, here it is. Oh, big one.');
  // As it arrives: nothing after the line break gets out, and what is passed on only ever grows.
  let out = '';
  for (let n = 1; n <= leaked.length; n++) {
    const clean = withoutNotes(leaked.slice(0, n), false);
    if (clean.startsWith(out)) out = clean;
  }
  assert.equal(out.trimEnd(), 'Oh, here it is.');
  assert.equal(withoutNotes('Four. Everybody calls it the best, so no.', false), 'Four. Everybody calls it the best, so no.');
  assert.equal(withoutNotes('One.\nTwo, actually.', true), 'One.\nTwo, actually.');
});

test('a direct personal dig is still recognized', () => {
  assert.equal(isDig('shut it, clanker'), true);
});

test("a boast of the creator's is held, and not every sentence is one", async () => {
  const { createBoasts, isBoast } = await import('../src/cohost/chemistry.js');
  for (const line of ["I guarantee it's gonna be better than lasagna.", "This next one is mine.", "You're not getting him, trust me.", "I'm gonna cook you this round.", 'Easy win.  Watch this.']) assert.equal(isBoast(line), true, line);
  for (const line of ['Four dollars.', "I'm putting that at three.", 'Do you guarantee that?', 'He is the best one on the board.']) assert.equal(isBoast(line), false, line);
  const boasts = createBoasts();
  assert.match(boasts.heard("I guarantee it's better than lasagna.", 0), /better than lasagna/);
  assert.equal(boasts.heard('This one is mine.', 5000), '', 'two in a row is a tic');
  assert.notEqual(boasts.heard('This one is mine.', 60_000), '');
});

test('what was looked up goes with the items it is about', async () => {
  const { parseLookUp } = await import('../src/trends.js');
  const { withFacts, looked } = await import('../src/game/deck-writer.js');
  const found = parseLookUp('Here: {"news":"It came out on 19 November 2026.","things":[{"name":"Grand Theft Auto VI","facts":["set in Leonida","two leads, Jason and Lucia","x","y"]},{"name":"Made Up","facts":[]}]}');
  assert.ok(found);
  assert.equal(found.things[0]!.facts.length, 4);
  assert.match(looked(found), /Grand Theft Auto VI: set in Leonida/);
  const deck = withFacts({ id: 'rank-x', title: 'T', format: 'blind-ranking', topic: 't', items: [{ id: 'gta-vi', name: 'GTA VI', aliases: ['Grand Theft Auto VI'] }, { id: 'other', name: 'Other' }] }, found);
  assert.deepEqual(deck.items[0]!.facts, ['set in Leonida', 'two leads, Jason and Lucia', 'x', 'y']);
  assert.equal(deck.items[1]!.facts, undefined);
  assert.equal((deck as { news?: string }).news, 'It came out on 19 November 2026.');
  assert.equal(parseLookUp('nothing here'), null);
});

test('a number with only a groan round it is a bid, question mark and all', async () => {
  const { readSpokenMove } = await import('../src/game/spoken.js');
  for (const [line, amount] of [['Oh my god, six?', 6], ['Six?', 6], ['Ugh, fine, seven?', 7], ['Okay... eight?', 8]] as const) assert.deepEqual(readSpokenMove(line), { kind: 'bid', amount, sure: true }, line);
  // Asking about a price is still talk.
  for (const line of ['Should I take it for six?', 'Why would I pay six?', 'You went six?', 'Is it worth six?']) assert.notEqual((readSpokenMove(line) as { sure?: boolean } | null)?.sure, true, line);
  assert.deepEqual(readSpokenMove('Take it for six.'), { kind: 'let-go' });
});
