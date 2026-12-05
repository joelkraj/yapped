import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPackaging, ledgerFromEvents, unsupportedClaims } from '../src/editing/evidence.js';
import { captionLines, chaptersFor, checkedPackaging, plainPackaging, thumbnailWords } from '../src/episode.js';

// Cases from the editorial evaluation of 2026-12 (docs/studio/editorial-eval.md, group 4), cut down to
// the events that decide them.

const names = { creator: 'Joel', cohost: 'Gremlin' };
const karate = 'A guy who knows karate';

/** 37c146: Gremlin bids $1 on the karate guy and the lot is sold to it at 75.89 s. */
const auction = [
  { t: 58.12, seq: 1, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: 3, item: karate, lineups: { creator: [], cohost: [] }, lastResult: { item: 'A hot tub', winner: 'cohost', price: 2 } },
  { t: 61.57, seq: 2, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: 3, item: karate, highBid: { by: 'cohost', amount: 1 }, lineups: { creator: [], cohost: [] } },
  { t: 75.89, seq: 3, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 3, item: karate, lineups: { creator: [], cohost: [{ item: karate, price: 1 }] }, lastResult: { item: karate, winner: 'cohost', price: 1 } },
];
/** The Short's cuts as the edit kept them: the last one before the sale ends at 74.80 s. */
const shortCuts = [
  { startSec: 58.06, endSec: 59.99 },
  { startSec: 60.89, endSec: 65.27 },
  { startSec: 73.3, endSec: 74.8 },
];

test('a sale logged just after a kept cut ends is the sale the cut shows, and backs "wins" an item', () => {
  const ledger = ledgerFromEvents(auction);
  const ctx = { ledger, production: null, names, events: auction, within: shortCuts };
  const title = 'AI wins a karate guy for $1 and calls it free security';
  // Logged 1.09 s after the cut ends: within the 1.2 s a result may trail the board and the line.
  assert.deepEqual(unsupportedClaims(title, ctx), []);
  assert.equal(checkPackaging({ title }, 'Build your doomsday bunker: Joel vs Gremlin', ctx).title, title);
  // A sale well after the cut is not shown, and winning a thing nobody saw bought is still a claim.
  assert.ok(unsupportedClaims(title, { ...ctx, within: [{ startSec: 58, endSec: 73 }] }).length);
  // Winning a thing is buying it only for the thing bought: winning the game is still the board's to say.
  assert.ok(unsupportedClaims('AI wins the whole bunker game', ctx).length);
});

test('a round won just before the cut ends is counted when its score is logged a moment later', () => {
  const scored = [
    { t: 5, type: 'game', format: 'who-am-i', score: { creator: 0, cohost: 0 } },
    { t: 31.1, type: 'game', format: 'who-am-i', score: { creator: 1, cohost: 0 } },
  ];
  const ctx = { ledger: [], production: null, names, events: scored };
  assert.deepEqual(unsupportedClaims('Joel wins the round', { ...ctx, within: [{ startSec: 10, endSec: 30 }] }), []);
  assert.ok(unsupportedClaims('Joel wins the round', { ...ctx, within: [{ startSec: 10, endSec: 29.5 }] }).length);
});

test('"X\'s win" is X\'s, not the one who talks about it', () => {
  // e1f767: Joel wins the round at 40 s; the Short shows it.
  const scored = [
    { t: 5, type: 'game', format: 'who-am-i', score: { creator: 0, cohost: 0 } },
    { t: 40, type: 'game', format: 'who-am-i', score: { creator: 1, cohost: 0 } },
  ];
  const ctx = { ledger: [], production: null, names, events: scored, within: [{ startSec: 30, endSec: 50 }] };
  assert.deepEqual(unsupportedClaims('AI says Joel\'s win "should not even count"', ctx), []);
  assert.deepEqual(unsupportedClaims('Gremlin says Joel’s win should not even count', ctx), []);
  // Without the round in the cut it is Joel's win that is missing, and the fault names him.
  const faults = unsupportedClaims('AI says Joel\'s win "should not even count"', { ...ctx, within: [{ startSec: 0, endSec: 20 }] });
  assert.equal(faults.length, 1);
  assert.match(faults[0]!, /Joel won/);
  // The plain subject still counts.
  assert.ok(unsupportedClaims('Gremlin wins it', ctx).length);
});

test('a question about who wins asserts no win; a statement beside it still does', () => {
  const scored = [{ t: 5, type: 'game', format: 'who-am-i', score: { creator: 0, cohost: 0 } }];
  const ctx = { ledger: [], production: null, names, events: scored, within: [{ startSec: 0, endSec: 60 }] };
  assert.deepEqual(unsupportedClaims("Can Gremlin beat Joel's Guardians of the Galaxy round?", ctx), []);
  assert.deepEqual(unsupportedClaims('Will the AI lose again?!', ctx), []);
  assert.ok(unsupportedClaims('Gremlin beats Joel. Can he come back?', ctx).length);
});

test('the episode falls back to a description that is not the title and thumbnail words that end on a whole phrase', () => {
  assert.equal(thumbnailWords('Guess the top 10'), 'Guess the top 10');
  assert.equal(thumbnailWords('Build your doomsday bunker'), 'Build your doomsday bunker');
  assert.equal(thumbnailWords('Guessing scale battle: gas station snack'), 'Guessing scale battle');
  assert.equal(thumbnailWords('Rank the best of the worst snacks ever'), 'Rank');
  assert.equal(thumbnailWords('Who wins the bunker? Nobody'), 'Who wins the bunker');
  const plain = plainPackaging('Build your doomsday bunker', names);
  assert.notEqual(plain.description, plain.title);
  assert.equal(plain.description, 'Joel and Gremlin, the AI cohost, play "Build your doomsday bunker" from start to finish.');
  assert.equal(plainPackaging('Joel vs Gremlin', names).description, 'Joel and Gremlin, the AI cohost, play one whole game from start to finish.');
  // A written field the evidence cannot back goes back to those plain words.
  const written = checkedPackaging({ title: 'Joel wins the bunker', description: 'Joel wins.', thumbnail: 'JOEL WINS' }, 'Guess the top 10', { ledger: [], production: null, names, events: [], within: [{ startSec: 0, endSec: 60 }] });
  assert.equal(written.title, 'Guess the top 10');
  assert.equal(written.thumbnail, 'Guess the top 10');
  assert.notEqual(written.description, written.title);
});

test('two sentences of a reply joined with no space are captioned with one', () => {
  const w = (startSec: number, text: string) => ({ speaker: 'cohost' as const, startSec, endSec: startSec + 0.3, text });
  const lines = captionLines([w(0, 'before'), w(0.35, 'the'), w(0.7, 'door.One'), w(1.05, 'dollar?')]);
  assert.deepEqual(
    lines.map((l) => l.text),
    ['before the door. One dollar?'],
  );
  assert.equal(captionLines([w(0, 'Joel.I’ll'), w(0.4, 'go')])[0]!.text, 'Joel. I’ll go');
  // Initials and numbers are left alone.
  assert.equal(captionLines([w(0, 'U.S.'), w(0.4, '3.5')])[0]!.text, 'U.S. 3.5');
});

test('an auction, which keeps no rounds, gets a chapter per lot named for what was up', () => {
  const lot = (t: number, n: number, item: string) => ({ t, type: 'game', phase: 'bidding', itemNumber: n, item });
  const events = [{ t: 1, type: 'game', phase: 'intro', itemNumber: 0 }, lot(17.1, 1, 'A flamethrower'), lot(20, 1, 'A flamethrower'), lot(81.8, 2, 'A vending machine'), lot(112.8, 3, 'a ten-year food supply')];
  assert.deepEqual(chaptersFor(events, 0, 300), [
    { atSec: 0, title: 'The setup' },
    { atSec: 17.1, title: 'A flamethrower' },
    { atSec: 81.8, title: 'A vending machine' },
    { atSec: 112.8, title: 'A ten-year food supply' },
  ]);
  // Rounds, where a game keeps them, still decide.
  const round = (t: number, n: number) => ({ t, type: 'game', round: n, itemNumber: 9 });
  assert.deepEqual(chaptersFor([round(12, 1), round(190, 2), round(360, 3)], 2, 500).map((c) => c.title), ['The setup', 'Round 1', 'Round 2', 'Round 3']);
});

// Review of 5df1664: the purchase rule and the question rule each let a false win through.

test('winning a lot is a purchase only in an auction, and only for a word that names the thing', () => {
  // Gremlin buys "A board game" at 20 s inside the cut; Joel wins the game at 200 s, outside it.
  const events = [
    { t: 1, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: 1, item: 'A board game', score: { creator: 0, cohost: 0 } },
    { t: 20, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 1, item: 'A board game', lineups: { creator: [], cohost: [{ item: 'A board game', price: 4 }] }, lastResult: { item: 'A board game', winner: 'cohost', price: 4 } },
    { t: 200, type: 'game', format: 'blind-auction', phase: 'finished', score: { creator: 1, cohost: 0 } },
  ];
  const ctx = { ledger: ledgerFromEvents(events), production: null, names, events, within: [{ startSec: 5, endSec: 25 }] };
  assert.ok(ctx.ledger.some((entry) => entry.kind === 'choice' && entry.item === 'A board game'));
  assert.ok(unsupportedClaims('Gremlin wins the game', ctx).length);
  assert.ok(unsupportedClaims('Gremlin wins the whole game', ctx).length);
  // The thing itself, named, is still the purchase.
  assert.deepEqual(unsupportedClaims('Gremlin wins a board game for $4', ctx), []);

  // In a blind ranking a choice is a place on the list, not a purchase.
  const ranking = [
    { t: 1, type: 'game', format: 'blind-ranking', item: 'Pizza', placed: { creator: null, cohost: null }, score: { creator: 0, cohost: 0 } },
    { t: 10, type: 'game', format: 'blind-ranking', item: 'Pizza', placed: { creator: null, cohost: 3 } },
  ];
  const ranked = { ledger: ledgerFromEvents(ranking), production: null, names, events: ranking, within: [{ startSec: 0, endSec: 30 }] };
  assert.ok(ranked.ledger.some((entry) => entry.kind === 'choice' && entry.item === 'Pizza'));
  assert.ok(unsupportedClaims('Gremlin wins the pizza argument', ranked).length);
});

test('only the asking part of a sentence is a question', () => {
  const scored = [{ t: 5, type: 'game', format: 'who-am-i', score: { creator: 0, cohost: 0 } }];
  const ctx = { ledger: [], production: null, names, events: scored, within: [{ startSec: 0, endSec: 60 }] };
  for (const title of ['Gremlin wins, can Joel come back?', 'Gremlin beats Joel (somehow?)', 'Gremlin wins?! No way', 'Did Gremlin really win? Yes he did']) {
    assert.ok(unsupportedClaims(title, ctx).some((fault) => /Gremlin won/.test(fault)), title);
  }
  for (const title of ['Can Gremlin beat Joel, or will he choke?', 'Who wins: Joel or Gremlin?', 'Did Gremlin win? Nobody knows', 'So who won?!']) {
    assert.deepEqual(unsupportedClaims(title, ctx), [], title);
  }
});

test('the one who reports a win is not the winner', () => {
  const scored = [
    { t: 5, type: 'game', format: 'who-am-i', score: { creator: 0, cohost: 0 } },
    { t: 40, type: 'game', format: 'who-am-i', score: { creator: 0, cohost: 1 } },
  ];
  const ctx = { ledger: [], production: null, names, events: scored, within: [{ startSec: 30, endSec: 50 }] };
  assert.deepEqual(unsupportedClaims('Joel says Gremlin won', ctx), []);
  const missed = unsupportedClaims('Joel says Gremlin won', { ...ctx, within: [{ startSec: 0, endSec: 20 }] });
  assert.equal(missed.length, 1);
  assert.match(missed[0]!, /Gremlin won/);
  // With no name after the reporting verb, the reporter is the subject.
  assert.ok(unsupportedClaims('Joel swears he won', ctx).some((fault) => /Joel won/.test(fault)));
});
