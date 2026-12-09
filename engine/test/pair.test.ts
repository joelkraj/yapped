import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canBeRuledOn,
  checkPairClaims,
  factsAsOf,
  factsOf,
  NO_GAMES,
  PAIR_CHARS,
  pairBlock,
  receiptsOf,
  RECEIPTS_KEPT,
  recordLine,
  rowOf,
  ruled,
  stakeLine,
  tally,
  unruled,
  type PairFacts,
  type PairRow,
  type PairSide,
} from '../src/cohost/pair.js';
import { topTenLeader } from '../src/game/top-ten.js';
import { leader as whoLeader } from '../src/game/who-am-i-turns.js';

/**
 * The record between the creator and the cohost (cohost/pair.ts): how each kind of recorded game is
 * called, the score that follows from it, and the words built from it. Every entry here is made by hand
 * in the shape the games write to a session's events (each game's logEntry).
 */

const names = { creator: 'Joel', cohost: 'Gremlin' };

/** A session's id and time, the n-th of a made-up month, an hour apart. */
const session = (n: number) => {
  const day = String(1 + Math.floor(n / 20)).padStart(2, '0');
  const hour = String(n % 20).padStart(2, '0');
  return { sessionId: `2026-12-${day}-${hour}-00-00-${n.toString(16).padStart(6, '0')}`, at: `2026-12-${day}T${hour}:00:00Z` };
};

const AUCTION = { format: 'blind-auction', title: 'Mystery $20 draft', phase: 'finished', lineups: { creator: [{ item: 'A bottle of wine', price: 6 }, { item: 'A yacht', price: 11 }], cohost: [{ item: 'A samurai sword', price: 14 }] } };
const scored = (creator: number, cohost: number) => ({ format: 'who-am-i', style: 'together', title: 'Who Am I', phase: 'finished', score: { creator, cohost } });

/** The row of the n-th session for a game's last line, on a deck of its own unless one is named. */
function game(n: number, entry: Record<string, unknown> | null, more: { deckId?: string; title?: string; test?: boolean } = {}): PairRow | null {
  return rowOf({ ...session(n), deckId: more.deckId ?? `deck-${n}`, title: more.title ?? `Deck ${n}`, format: String(entry?.format ?? ''), test: more.test, entry });
}
const rows = (...made: (PairRow | null)[]) => made.filter((row): row is PairRow => !!row);
/** A record of games won in this order: 'c' the creator, 'h' the cohost, 'd' a draw. */
const record = (order: string) => rows(...[...order].map((who, n) => game(n, who === 'd' ? scored(2, 2) : who === 'c' ? scored(3, 1) : scored(1, 3))));

test('a test session, no game and an unfinished game give no row', () => {
  assert.equal(game(0, scored(3, 1), { test: true }), null);
  assert.equal(game(0, null), null);
  assert.equal(game(0, { ...scored(3, 1), phase: 'asking' }), null);
  assert.equal(game(0, { ...AUCTION, phase: 'sold', verdict: 'conceded' }), null);
});

test('a blind auction goes by how the cohost called it, and its own call for itself is only a claim', () => {
  const conceded = game(1, { ...AUCTION, verdict: 'conceded' })!;
  assert.equal(conceded.winner, 'creator');
  assert.equal(conceded.claim, undefined);
  assert.deepEqual(conceded.paid, { creator: { item: 'A yacht', price: 11 }, cohost: { item: 'A samurai sword', price: 14 } });

  const claimed = game(2, { ...AUCTION, verdict: 'claimed' })!;
  assert.equal(claimed.winner, 'none');
  assert.equal(claimed.claim, 'cohost');
  assert.match(claimed.why, /disputed/);

  for (const entry of [{ ...AUCTION, verdict: 'open' }, AUCTION]) {
    const open = game(3, entry)!;
    assert.equal(open.winner, 'none');
    assert.equal(open.claim, undefined);
  }
  // The row carries the deck's own title and the session it is from.
  assert.equal(claimed.title, 'Deck 2');
  assert.equal(claimed.sessionId, session(2).sessionId);
  assert.equal(game(4, { ...AUCTION, verdict: 'open' }, { title: '' })!.title, 'Mystery $20 draft', 'the game line names it when the deck does not');
});

test('a blind ranking never has a winner', () => {
  const ranking = game(1, { format: 'blind-ranking', title: 'Rank the snacks', phase: 'finished', boards: { creator: ['a', 'b'], cohost: ['b', 'a'] }, score: { creator: 9, cohost: 0 } })!;
  assert.equal(ranking.winner, 'none');
  assert.equal(ranking.claim, undefined);
  assert.equal(ranking.score, undefined);
  assert.equal(canBeRuledOn(ranking), false);
});

test('a game with a score for each goes by the score, and one with neither a call nor a score counts for nobody', () => {
  assert.equal(game(1, scored(3, 1))!.winner, 'creator');
  assert.deepEqual(game(1, scored(3, 1))!.score, { creator: 3, cohost: 1 });
  assert.equal(game(2, scored(0, 2))!.winner, 'cohost');
  assert.equal(game(3, scored(2, 2))!.winner, 'draw');
  assert.equal(game(4, { format: 'secret-duel', title: 'Secret duel', phase: 'finished', score: { creator: 1, cohost: 4 } })!.winner, 'cohost');
  const nothing = game(5, { format: 'new-game', phase: 'finished' })!;
  assert.equal(nothing.winner, 'none');
  assert.equal(nothing.claim, undefined);
  assert.equal(game(6, { format: 'new-game', phase: 'finished', score: { creator: 2 } })!.winner, 'none', 'half a score is no score');
});

test('Guess the Top 10 and Who Am I a turn at a time go by their tally, as the games themselves call it', () => {
  const said = (who: PairSide | null) => who ?? 'draw';
  const topTens = [
    { creator: [{ list: 'a', found: 6, misses: 5, gaveUp: false }], cohost: [{ list: 'b', found: 4, misses: 5, gaveUp: false }] },
    { creator: [{ list: 'a', found: 5, misses: 5, gaveUp: false }], cohost: [{ list: 'b', found: 5, misses: 2, gaveUp: false }] },
    { creator: [{ list: 'a', found: 5, misses: 3, gaveUp: true }], cohost: [{ list: 'b', found: 5, misses: 3, gaveUp: false }] },
    { creator: [{ list: 'a', found: 2, misses: 5, gaveUp: false }, { list: 'c', found: 7, misses: 1, gaveUp: false }], cohost: [{ list: 'b', found: 8, misses: 0, gaveUp: false }, { list: 'd', found: 0, misses: 5, gaveUp: false }] },
  ];
  for (const [i, one] of topTens.entries()) {
    const row = game(i, { format: 'top-ten', title: 'Guess the Top 10', phase: 'finished', tally: one })!;
    assert.equal(row.winner, said(topTenLeader(one)), `top ten tally ${i}`);
  }
  assert.deepEqual(game(1, { format: 'top-ten', phase: 'finished', tally: topTens[1] })!.score, { creator: 5, cohost: 5 });
  assert.match(game(1, { format: 'top-ten', phase: 'finished', tally: topTens[1] })!.why, /fewer wrong names/);

  const whoAmIs = [
    { creator: [{ card: 'a', questions: 9, gaveUp: false }], cohost: [{ card: 'b', questions: 4, gaveUp: true }] },
    { creator: [{ card: 'a', questions: 9, gaveUp: false }], cohost: [{ card: 'b', questions: 4, gaveUp: false }] },
    { creator: [{ card: 'a', questions: 6, gaveUp: false }], cohost: [{ card: 'b', questions: 6, gaveUp: false }] },
  ];
  for (const [i, one] of whoAmIs.entries()) {
    // (The game's own score says one each in the second; the tally breaks it, as the game tells the cohost.)
    const row = game(i, { format: 'who-am-i', style: 'turns', title: 'Who Am I', phase: 'finished', tally: one, score: { creator: 1, cohost: 1 } })!;
    assert.equal(row.winner, said(whoLeader(one)), `who am i tally ${i}`);
  }
  // A tally of some other shape is not guessed at: the score decides.
  assert.equal(game(9, { format: 'who-am-i', phase: 'finished', tally: { creator: [{ rounds: 2 }], cohost: [{ rounds: 1 }] }, score: { creator: 1, cohost: 2 } })!.winner, 'cohost');
});

test('the tally counts only games with a result: a claimed auction is disputed, a ranking and a test session add nothing', () => {
  const base = rows(game(0, scored(3, 1)), game(1, scored(1, 3)), game(2, scored(3, 2)));
  const before = tally(base);
  assert.deepEqual([before.creator, before.cohost, before.draws, before.disputed, before.games], [2, 1, 0, 0, 3]);

  const withClaim = tally([...base, game(3, { ...AUCTION, verdict: 'claimed' })!]);
  assert.equal(withClaim.disputed, 1);
  assert.deepEqual([withClaim.creator, withClaim.cohost, withClaim.games], [2, 1, 3], 'a claim adds to neither score');

  const withRanking = tally([...base, game(4, { format: 'blind-ranking', phase: 'finished', boards: {} })!]);
  assert.deepEqual(withRanking, before);

  const withTest = tally(rows(...base, game(5, scored(0, 5), { test: true })));
  assert.deepEqual(withTest, before);

  assert.deepEqual(tally([]), { creator: 0, cohost: 0, draws: 0, disputed: 0, games: 0, streak: null, last: null });
});

test('the run of wins is counted from the latest game back, and a draw or the other one winning ends it', () => {
  assert.deepEqual(tally(record('chhh')).streak, { who: 'cohost', n: 3 });
  assert.deepEqual(tally(record('hhhc')).streak, { who: 'creator', n: 1 });
  assert.equal(tally(record('ccd')).streak, null, 'the latest game was a draw');
  assert.deepEqual(tally(record('cdcc')).streak, { who: 'creator', n: 2 });
  // A game that counts for nobody neither adds to a run nor ends it.
  const around = [...record('cc'), game(5, { ...AUCTION, verdict: 'claimed' })!, game(6, scored(4, 0))!];
  assert.deepEqual(tally(around).streak, { who: 'creator', n: 3 });
  assert.equal(tally(around).last!.sessionId, session(6).sessionId);
  // Whatever order the rows come in.
  assert.deepEqual(tally([...record('chhh')].reverse()).streak, { who: 'cohost', n: 3 });
});

test('the creator can rule on a game the recording left open, and take the ruling back', () => {
  const claimed = game(1, { ...AUCTION, verdict: 'claimed' })!;
  assert.equal(canBeRuledOn(claimed), true);
  assert.equal(canBeRuledOn(game(2, scored(3, 1))!), false, 'a game decided in the recording is not ruled on');

  const mine = ruled(claimed, 'creator');
  assert.equal(mine.winner, 'creator');
  assert.equal(mine.settledBy, 'joel');
  assert.equal(mine.claim, undefined);
  assert.deepEqual(mine.recorded, { winner: 'none', claim: 'cohost', why: claimed.why });
  assert.equal(tally([mine]).disputed, 0);
  assert.equal(tally([mine]).creator, 1);
  assert.equal(canBeRuledOn(mine), true, 'a ruling can be changed');
  assert.equal(ruled(mine, 'cohost').winner, 'cohost');
  assert.deepEqual(ruled(mine, 'cohost').recorded, mine.recorded);
  assert.deepEqual(unruled(mine), claimed);
  assert.deepEqual(unruled(claimed), claimed);
});

test('the record as of a moment holds only the games recorded by then', () => {
  const all = record('chchh');
  assert.equal(factsAsOf(all, session(2).at).score.games, 3);
  assert.deepEqual([factsAsOf(all, session(2).at).score.creator, factsAsOf(all, session(2).at).score.cohost], [2, 1]);
  assert.equal(factsAsOf(all, session(2).at, { before: true }).score.games, 2, 'only earlier games, when asked');
  assert.equal(factsAsOf(all, '2026-11-01T00:00:00Z').score.games, 0);
  assert.equal(factsAsOf(all, '2027-01-01T00:00:00Z').score.games, 5);
  assert.equal(factsAsOf(all, 'not a time').score.games, 0);
  // A later game changes nothing about an earlier moment's line.
  const then = stakeLine(factsAsOf(all.slice(0, 3), session(2).at), names);
  assert.equal(stakeLine(factsAsOf(all, session(2).at), names), then);
  assert.equal(then, 'Joel leads 2-1');
});

test('receipts are game facts only, the newest first, each with its session and day, and never more than twelve', () => {
  const made = rows(
    game(0, { ...AUCTION, verdict: 'conceded' }, { deckId: 'in-laws', title: 'Meet the in-laws' }),
    game(1, scored(1, 5), { deckId: 'movies', title: 'Movie villains' }),
    game(2, scored(3, 2), { deckId: 'movies', title: 'Movie villains' }),
    game(3, { ...AUCTION, verdict: 'claimed', lineups: { creator: [{ item: 'A canoe', price: 3 }], cohost: [{ item: 'A fog machine', price: 19 }] } }, { deckId: 'lift', title: 'Stuck in a lift' }),
  );
  const receipts = receiptsOf(made, names);
  const texts = receipts.map((one) => one.text);
  assert.ok(texts.includes('The most Joel has paid for one thing: $11 for A yacht, in Meet the in-laws.'));
  assert.ok(texts.includes('The most Gremlin has paid for one thing: $19 for A fog machine, in Stuck in a lift.'));
  assert.ok(texts.includes('The biggest win so far: Gremlin 5-1 at Movie villains.'));
  assert.ok(texts.includes('Last time on Movie villains: Joel won 3-2.'), 'the latest game on a deck, not an earlier one');
  assert.ok(texts.includes('Last time on Stuck in a lift: Gremlin called it a win and Joel has not agreed.'));
  assert.ok(texts.includes('Last time on Meet the in-laws: Joel won.'));
  for (const one of receipts) {
    assert.match(one.sessionId, /^2026-12-\d\d-\d\d-00-00-[0-9a-f]{6}$/);
    assert.equal(one.day, one.sessionId.slice(0, 10));
  }
  const order = receipts.map((one) => one.sessionId);
  assert.deepEqual(order, [...order].sort().reverse(), 'newest first');

  const many = rows(...Array.from({ length: 30 }, (_, n) => game(n, scored(n % 4, 2))));
  assert.equal(receiptsOf(many, names).length, RECEIPTS_KEPT);
  assert.deepEqual(receiptsOf([], names), []);
  // A game that counts for nobody and was claimed by nobody is no receipt.
  assert.deepEqual(receiptsOf(rows(game(0, { format: 'blind-ranking', phase: 'finished' }), game(1, { ...AUCTION, lineups: {}, verdict: 'open' })), names), []);
});

test('with nothing on the record every text is empty, never made up', () => {
  for (const facts of [factsOf([]), factsOf([], { names }), factsOf(rows(game(0, { format: 'blind-ranking', phase: 'finished' })), { names }), factsOf([], { names, stake: { text: 'Loser sings', setAt: '2026-12-01T00:00:00Z' }, canon: [{ id: 'a1b2c3d4', text: 'The canoe', at: '2026-12-01T00:00:00Z' }] })]) {
    for (const kind of ['cohost', 'caption', 'screen'] as const) assert.equal(pairBlock(facts, { for: kind, names }), '', kind);
    assert.equal(stakeLine(facts, names), '');
  }
  assert.equal(recordLine(factsOf([]), names), NO_GAMES);
  assert.equal(NO_GAMES, 'No recorded games yet.');
  // And with a record but nobody to name, nothing is said either.
  assert.equal(pairBlock(factsOf(record('ch')), { for: 'screen' }), '');
  assert.equal(stakeLine(factsOf(record('chc'))), '');
});

test('the card line needs two games that count and is never more than 30 characters', () => {
  assert.equal(stakeLine(factsOf(record('c')), names), '', 'one game is not a record');
  assert.equal(stakeLine(factsOf([...record('c'), game(5, { ...AUCTION, verdict: 'claimed' })!]), names), '', 'a disputed game does not count');
  assert.equal(stakeLine(factsOf(record('ch')), names), 'Tied 1-1');
  const four = stakeLine(factsOf(record('hchh')), names);
  assert.equal(four, 'Gremlin leads 3-1');
  assert.ok(four.length <= PAIR_CHARS.stake);
  assert.equal(stakeLine(factsOf(record('hccc')), names), 'Joel is on a 3 game run');
  assert.equal(stakeLine(factsOf(record('dd')), names), 'All square after 2 games');
  // Names are taken from the record when none are given.
  assert.equal(stakeLine(factsOf(record('hchh'), { names })), 'Gremlin leads 3-1');
  // A long name gets the shorter line, and a name too long for any line gets none: never a cut one.
  const long = { creator: 'Bartholomew the Third', cohost: 'Gremlin' };
  assert.equal(stakeLine(factsOf(record('chcc')), long), 'Bartholomew the Third 3-1');
  assert.equal(stakeLine(factsOf(record('chcc')), { creator: 'Bartholomew the Third of Somewhere', cohost: 'Gremlin' }), '');
  for (const order of ['cc', 'hh', 'chch', 'hhhhhhhhhhhh', 'cdhdc', 'ccccccccccccccccccccccc']) {
    assert.ok(stakeLine(factsOf(record(order)), names).length <= PAIR_CHARS.stake, order);
    assert.ok(stakeLine(factsOf(record(order)), names).length > 0, order);
  }
});

test('the screen line is one short true line', () => {
  assert.equal(pairBlock(factsOf(record('hhchhh').slice(0, 6)), { for: 'screen', names }), 'Gremlin is on a 3 game run');
  assert.equal(pairBlock(factsOf(record('hchhhc')), { for: 'screen', names }), 'Gremlin leads 4-2');
  assert.equal(pairBlock(factsOf(record('chchch')), { for: 'screen', names }), 'Tied 3-3');
  assert.equal(pairBlock(factsOf(record('c')), { for: 'screen', names }), 'Joel leads 1-0');
  assert.equal(pairBlock(factsOf(rows(game(0, { ...AUCTION, verdict: 'claimed' }))), { for: 'screen', names }), '', 'a dispute alone is no score to show');
  for (const order of ['c', 'hh', 'chch', 'hhhhhhhhhhhhh', 'cdhdc']) assert.ok(pairBlock(factsOf(record(order)), { for: 'screen', names }).length <= PAIR_CHARS.screen, order);
});

test('the cohost is told its record as "you", and a caption is told it by name, each within its size', () => {
  const stake = { text: 'Loser admits it on camera', setAt: '2026-12-08T00:00:00Z' };
  const canon = [{ id: 'a1b2c3d4', text: 'Gremlin still says the canoe was a good buy', at: '2026-12-08T00:00:00Z', from: 'show:friday' }];
  const facts = factsOf([...record('hchh'), game(9, { ...AUCTION, verdict: 'claimed' })!], { names, stake, canon });

  const told = pairBlock(facts, { for: 'cohost' });
  assert.match(told, /^Your record against Joel, from the recordings only: you have won 3 and Joel 1\./);
  assert.match(told, /You have won the last 2\./);
  assert.match(told, /1 more game is still disputed: you called it yours and Joel has not agreed\./);
  assert.match(told, /On the line right now: Loser admits it on camera\./);
  assert.match(told, /Kept between you two: Gremlin still says the canoe was a good buy\./);
  assert.match(told, /never say a score, a win or a streak that is not in it\.$/);
  assert.doesNotMatch(told, /Gremlin has won|Gremlin leads/);
  assert.ok(told.length <= PAIR_CHARS.cohost, `${told.length} characters`);

  const caption = pairBlock(facts, { for: 'caption' });
  assert.equal(caption, 'Joel and Gremlin, from 4 recorded games: Gremlin has won 3 and Joel 1. Gremlin has won the last 2. 1 more game is disputed: Gremlin called it a win and Joel has not agreed.');
  assert.doesNotMatch(caption, /you|On the line|canoe/i, 'today\'s stake and kept lines are not a caption\'s facts');

  // Level, and nothing but a dispute.
  assert.match(pairBlock(factsOf(record('chd')), { for: 'cohost', names }), /you are level at 1 win each, with 1 draw\./);
  assert.match(pairBlock(factsOf(record('chd')), { for: 'caption', names }), /they are level at 1 win each, with 1 draw\./);
  assert.match(pairBlock(factsOf(record('cc')), { for: 'cohost', names }), /Joel has won 2 and you none\. Joel has won the last 2\./);
  const onlyDispute = factsOf(rows(game(0, { ...AUCTION, verdict: 'claimed' }), game(1, { ...AUCTION, verdict: 'claimed' })), { names });
  assert.match(pairBlock(onlyDispute, { for: 'cohost' }), /^No recorded game between you and Joel has a settled winner yet\. 2 games are still disputed: you called them yours/);
  assert.match(pairBlock(onlyDispute, { for: 'caption' }), /^No recorded game between Joel and Gremlin has a settled winner yet\. 2 games are disputed/);

  // However long what the creator typed, the block stays its size and loses whole sentences, the least needed first.
  const wordy = factsOf([...record('hchh'), game(9, { ...AUCTION, verdict: 'claimed' })!], { names, stake: { text: 'x'.repeat(120), setAt: stake.setAt }, canon: [{ ...canon[0]!, text: 'y'.repeat(200) }] });
  const bounded = pairBlock(wordy, { for: 'cohost' });
  assert.ok(bounded.length <= PAIR_CHARS.cohost, `${bounded.length} characters`);
  assert.match(bounded, /^Your record against Joel/);
  assert.match(bounded, /never say a score/);
  assert.doesNotMatch(bounded, /yyyy/);
  assert.match(bounded, /[.!?]$/);
});

test('a printed sheet gets the record in one line', () => {
  assert.equal(recordLine(factsOf([...record('hchhd'), game(9, { ...AUCTION, verdict: 'claimed' })!]), names), 'Gremlin 3, Joel 1, 1 draw, 1 disputed (from 6 recorded games).');
  assert.equal(recordLine(factsOf(record('c'), { names })), 'Joel 1, Gremlin 0 (from 1 recorded game).');
  assert.equal(recordLine(factsOf(rows(game(0, { format: 'blind-ranking', phase: 'finished' }))), names), 'No game with a winner yet (from 1 recorded game).');
});

/** The record of the acceptance case: Joel 2, Gremlin 1. */
const TWO_ONE: PairFacts = factsOf(record('chc'), { names });

test('a score, a lead, a win or a streak the record does not hold is caught', () => {
  const kinds = (text: string, facts = TWO_ONE) => checkPairClaims(text, facts).map((one) => `${one.kind}: ${one.text}`);
  assert.deepEqual(kinds('Gremlin leads 5-0'), ['score: 5-0', 'lead: leads']);
  assert.deepEqual(kinds('Gremlin goes 5-0???'), ['score: 5-0']);
  assert.deepEqual(kinds('Gremlin 5-0'), ['score: 5-0']);
  assert.deepEqual(kinds('Gremlin leads'), ['lead: leads']);
  assert.deepEqual(kinds('Gremlin is ahead and Joel hates it'), ['lead: is ahead']);
  assert.deepEqual(kinds("Gremlin's still in the lead"), ['lead: in the lead']);
  assert.deepEqual(kinds('Joel trails again'), ['lead: trails']);
  assert.deepEqual(kinds('They are tied going into this one'), ['lead: tied']);
  assert.deepEqual(kinds('Up four to nothing and it shows'), ['score: four to nothing']);
  assert.deepEqual(kinds('Gremlin is winning five-nil'), ['score: five-nil']);
  assert.deepEqual(kinds('Gremlin has 3 wins'), ['win: 3 wins']);
  assert.deepEqual(kinds('Joel has won 5'), ['win: won 5']);
  assert.deepEqual(kinds('Gremlin is undefeated'), ['win: undefeated']);
  assert.deepEqual(kinds('Joel still cannot beat Gremlin'), ['win: still cannot beat']);
  assert.deepEqual(kinds('Joel has never won'), ['win: has never won']);
  assert.deepEqual(kinds('Gremlin took the last one'), ['win: took the last one']);
  assert.deepEqual(kinds('Joel lost the last game'), ['win: lost the last game']);
  assert.deepEqual(kinds('Gremlin has won 3 in a row'), ['streak: 3 in a row']);
  assert.deepEqual(kinds('Joel is on a 4 game winning streak'), ['streak: 4 game winning streak']);
  assert.deepEqual(kinds('Gremlin goes back to back'), ['streak: back to back']);
  assert.deepEqual(kinds('Gremlin has won the last two'), ['streak: won the last two']);
  for (const one of checkPairClaims('Gremlin leads 5-0', TWO_ONE)) assert.match(one.why, /Joel/, 'each says what the record holds instead');

  // With nothing on the record, any such claim is false.
  const empty = factsOf([], { names });
  assert.deepEqual(kinds('Gremlin leads 1-0', empty), ['score: 1-0', 'lead: leads']);
  assert.deepEqual(kinds('Tied 0-0', empty), ['score: 0-0', 'lead: Tied']);
  // And a level record has no leader.
  assert.deepEqual(kinds('Joel leads', factsOf(record('ch'), { names })), ['lead: leads']);
});

test('what the record does hold is let through, and so is talk that is not about the record', () => {
  const fine = (text: string, facts = TWO_ONE) => assert.deepEqual(checkPairClaims(text, facts), [], text);
  fine('Joel leads 2-1');
  fine('Joel leads Gremlin two to one');
  fine("Joel's ahead, 2 to 1, and Gremlin is behind");
  fine('Gremlin trails 1-2');
  fine('Joel has 2 wins and Gremlin has one win');
  fine('Joel has won 2');
  fine('Joel took the last one');
  fine('Gremlin lost the last game');
  fine('Who leads after this?');
  fine('He won this one 3-1', TWO_ONE);
  fine('Gremlin lost that game 1 to 3');
  // Not about the record at all.
  fine('Is a hot dog a sandwich?');
  fine('Joel paid $14 for a samurai sword');
  fine('It was 50-50 until the yacht came up');
  fine('Open 24-7, like a 9-5 nobody wanted');
  fine('That took 3 to 5 minutes');
  fine('Which leads to the worst pick of the night');
  fine('Gremlin got the last word');
  fine('Joel won 5 bucks on that one');
  fine('No one wins when the fog machine comes out');
  fine('The lead singer of the band was on the list');
  fine('Gremlin tied up the bidding');
  // A rematch line means the last game on that deck, wherever it stands in the whole record.
  const rematch = factsOf(rows(game(0, scored(1, 3), { deckId: 'movies' }), game(1, scored(3, 1), { deckId: 'cars' }), game(2, scored(3, 1), { deckId: 'songs' })), { names });
  fine('Rematch: Gremlin took the last one', rematch);
  assert.deepEqual(checkPairClaims('Gremlin took the last one', rematch, names, { deckId: 'movies' }), []);
  assert.equal(checkPairClaims('Gremlin took the last one', rematch, names, { deckId: 'cars' }).length, 1);
  assert.equal(checkPairClaims('Gremlin took the last one', rematch).length, 1, 'with no deck and no word of a rematch, the last one is the latest game');
  fine('Joel has won the last two', rematch);
  assert.equal(checkPairClaims('Rematch: Gremlin took the last one', factsOf(record('cc'), { names })).length, 1);
  // A score some recorded game ended on is on the record too.
  fine('Gremlin won it 3-1', rematch);
  // Without names nobody can be told from anybody, so only what holds for neither is caught.
  assert.deepEqual(checkPairClaims('Gremlin leads 2-1', factsOf(record('chc'))), []);
  assert.equal(checkPairClaims('Gremlin leads 5-0', factsOf(record('chc'))).length, 1);
});

test('everything built from a record passes the check against that record', () => {
  // A few hundred made-up records: wins either way, draws, claims and rankings, on a handful of decks.
  let seed = 7;
  const next = (below: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % below;
  };
  for (let round = 0; round < 300; round++) {
    const made: PairRow[] = [];
    const length = next(14);
    for (let n = 0; n < length; n++) {
      const deck = { deckId: `deck-${next(4)}`, title: ['Movie villains', 'Stuck in a lift', 'Fast food', 'Road trip'][next(4)]! };
      const kind = next(10);
      const entry =
        kind < 5 ? scored(next(5), next(5))
        : kind === 5 ? { ...AUCTION, verdict: 'claimed' }
        : kind === 6 ? { ...AUCTION, verdict: 'conceded' }
        : kind === 7 ? { format: 'blind-ranking', phase: 'finished' }
        : kind === 8 ? { format: 'top-ten', phase: 'finished', tally: { creator: [{ list: 'a', found: next(11), misses: next(6), gaveUp: false }], cohost: [{ list: 'b', found: next(11), misses: next(6), gaveUp: false }] } }
        : { ...AUCTION, verdict: 'open' };
      const row = game(n, entry, deck);
      if (row) made.push(next(6) === 0 && canBeRuledOn(row) ? ruled(row, (['creator', 'cohost', 'draw'] as const)[next(3)]!) : row);
    }
    const facts = factsOf(made, { names });
    const said = [pairBlock(facts, { for: 'caption' }), pairBlock(facts, { for: 'screen' }), stakeLine(facts), ...facts.receipts.map((one) => one.text)];
    for (const text of said) assert.deepEqual(checkPairClaims(text, facts), [], `${text} against ${recordLine(facts)}`);
    assert.ok(pairBlock(facts, { for: 'cohost' }).length <= PAIR_CHARS.cohost);
    assert.ok(pairBlock(facts, { for: 'caption' }).length <= PAIR_CHARS.caption);
    assert.ok(pairBlock(facts, { for: 'screen' }).length <= PAIR_CHARS.screen);
    assert.ok(stakeLine(facts).length <= PAIR_CHARS.stake);
    assert.ok(facts.receipts.length <= RECEIPTS_KEPT);
    if (!facts.score.games && !facts.score.disputed) assert.equal(pairBlock(facts, { for: 'cohost' }), '');
  }
});
