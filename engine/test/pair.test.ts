import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canBeRuledOn,
  checkPairClaims,
  factsAsOf,
  factsBefore,
  factsOf,
  nameOf,
  NO_GAMES,
  PAIR_CHARS,
  pairBlock,
  pairDay,
  receiptsOf,
  RECEIPTS_KEPT,
  recordLine,
  resultSaid,
  rowInOrder,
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

/**
 * The last line of a build-off with its category open and a reader running it: the only auction whose
 * end the game calls (blind-auction.ts endBuildOff writes `verdict`).
 */
const AUCTION = {
  format: 'blind-auction',
  title: 'Build your doomsday bunker',
  style: 'draft',
  phase: 'finished',
  category: 'the bunker you would actually survive the end of the world in',
  secret: false,
  lineups: { creator: [{ item: 'A bottle of wine', price: 6 }, { item: 'A yacht', price: 11 }], cohost: [{ item: 'A samurai sword', price: 14 }] },
};
/** The last line of a real mystery draft: the category a secret, the ending read back, and no call written at all. */
const MYSTERY = {
  format: 'blind-auction',
  title: 'Mystery $20 draft',
  style: 'draft',
  phase: 'finished',
  category: "things to bring to meet your partner's parents",
  secret: true,
  ending: 'reading',
  lineups: { creator: [{ item: 'A bottle of wine', price: 6 }], cohost: [{ item: 'A samurai sword', price: 14 }] },
};
const scored = (creator: number, cohost: number) => ({ format: 'who-am-i', style: 'together', title: 'Who Am I', phase: 'finished', score: { creator, cohost } });

/** The row of the n-th session for a game's last line, on a deck of its own unless one is named. */
function game(n: number, entry: Record<string, unknown> | null, more: { deckId?: string; title?: string; test?: boolean; creator?: string } = {}): PairRow | null {
  return rowOf({ ...session(n), deckId: more.deckId ?? `deck-${n}`, title: more.title ?? `Deck ${n}`, format: String(entry?.format ?? ''), test: more.test, ...(more.creator === undefined ? {} : { creator: more.creator }), entry });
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
  // (The recording holds that the cohost called it. It does not hold what the creator answered.)
  assert.equal(claimed.why, 'The cohost called it for itself at the end. It counts for nobody until it is ruled on.');
  assert.doesNotMatch(`${claimed.why} ${resultSaid(claimed, names)}`, /agree/);
  assert.equal(resultSaid(claimed, names), 'Gremlin called it a win and it has not been settled');

  const open = game(3, { ...AUCTION, verdict: 'open' })!;
  assert.deepEqual([open.winner, open.claim, open.why], ['none', undefined, 'Nobody called it at the end.']);
  // The row carries the deck's own title and the session it is from.
  assert.equal(claimed.title, 'Deck 2');
  assert.equal(claimed.sessionId, session(2).sessionId);
  assert.equal(game(4, { ...AUCTION, verdict: 'open' }, { title: '' })!.title, 'Build your doomsday bunker', 'the game line names it when the deck does not');
});

test('a mystery draft has no call in its recording, so it counts for nobody and says so truly until it is ruled on', () => {
  const draft = game(1, MYSTERY)!;
  assert.deepEqual([draft.winner, draft.claim], ['none', undefined]);
  assert.equal(draft.why, 'The recording does not say how this one was called at the end.');
  assert.doesNotMatch(draft.why, /Nobody called it/, 'that would be untrue: the game writes no call for a mystery draft');
  assert.deepEqual(draft.paid, { creator: { item: 'A bottle of wine', price: 6 }, cohost: { item: 'A samurai sword', price: 14 } });
  assert.equal(resultSaid(draft, names), '');
  // It adds to neither score and is not a dispute, and the creator can rule on it.
  const counted = tally([draft]);
  assert.deepEqual([counted.creator, counted.cohost, counted.disputed, counted.games], [0, 0, 0, 0]);
  assert.equal(canBeRuledOn(draft), true);
  assert.deepEqual([tally([ruled(draft, 'cohost')]).cohost, tally([ruled(draft, 'cohost')]).games], [1, 1]);
  // So does an auction the cohost read out itself, which writes no call either.
  assert.equal(game(2, AUCTION)!.why, draft.why);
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

test('a row is the same text however it was come by: made, ruled on, taken back, or read back from its file', () => {
  const text = (row: PairRow) => JSON.stringify(row);
  for (const made of [game(1, { ...AUCTION, verdict: 'claimed' }, { creator: 'Joel' })!, game(2, MYSTERY)!, game(3, scored(3, 1), { creator: 'Joel' })!]) {
    assert.equal(text(rowInOrder(JSON.parse(text(made)))), text(made));
    assert.equal(text(unruled(made)), text(made));
    if (!canBeRuledOn(made)) continue;
    const mine = ruled(made, 'creator');
    // (An auction carries what each paid, and a ruling adds to the row: the order must not depend on which came first.)
    assert.equal(text(rowInOrder(JSON.parse(text(mine)))), text(mine));
    assert.equal(text(ruled(JSON.parse(text(mine)), 'creator')), text(mine), 'ruled the same way again, from the stored row');
    assert.equal(text(ruled(unruled(mine), 'creator')), text(mine));
    assert.equal(text(unruled(mine)), text(made));
    assert.deepEqual(Object.keys(mine), ['sessionId', 'at', 'deckId', 'title', 'format', 'winner', 'why', 'settledBy', 'recorded', 'paid', ...(mine.creatorName ? ['creatorName'] : [])]);
  }
});

test('the record as of a session holds only the games before it, so a card never gives away its own game', () => {
  const all = record('chchh');
  // (A row's time is when its session began: at that moment its own game had not been played.)
  assert.equal(factsAsOf(all, session(2).at).score.games, 2);
  assert.deepEqual([factsAsOf(all, session(2).at).score.creator, factsAsOf(all, session(2).at).score.cohost], [1, 1]);
  assert.equal(factsAsOf(all, session(2).at, { including: true }).score.games, 3, 'with its own game, when asked');
  assert.equal(factsAsOf(all, '2026-11-01T00:00:00Z').score.games, 0);
  assert.equal(factsAsOf(all, '2027-01-01T00:00:00Z').score.games, 5);
  assert.equal(factsAsOf(all, 'not a time').score.games, 0);
  // A later game changes nothing about an earlier session's line.
  const then = stakeLine(factsAsOf(all.slice(0, 4), session(3).at), names);
  assert.equal(stakeLine(factsAsOf(all, session(3).at), names), then);
  assert.equal(then, 'Joel leads 2-1');
  // The call as the opening card makes it, for every session of a few records: the line is the score
  // going in, whatever that session's own game did to it.
  for (const order of ['ccc', 'chchh', 'hhhhc', 'cdhcc']) {
    const rows = record(order);
    for (const [n, row] of rows.entries()) {
      const going = factsAsOf(rows, row.at, { names });
      assert.ok(!going.rows.some((one) => one.sessionId === row.sessionId), `${order} game ${n}: its own game is not in it`);
      assert.equal(stakeLine(going), stakeLine(factsOf(rows.slice(0, n), { names })), `${order} game ${n}`);
    }
  }
  assert.equal(stakeLine(factsAsOf(record('ccc'), session(2).at, { names })), 'Joel leads 2-0', 'not the 3 game run the third game made');
  // The same by the session's id, which is what whoever makes a Short has in hand.
  for (const order of ['ccc', 'chchh', 'cdhcc']) {
    const rows = record(order);
    for (const [n, row] of rows.entries()) assert.deepEqual(factsBefore(rows, row.sessionId, { names }), factsAsOf(rows, row.at, { names }), `${order} game ${n}`);
  }
  assert.equal(stakeLine(factsBefore(record('ccc'), session(2).sessionId, { names })), 'Joel leads 2-0');
  assert.equal(factsBefore(record('ccc'), session(9).sessionId, { names }).score.games, 3, 'a session that is not on the record yet: every game before it');
  assert.equal(factsBefore(record('ccc'), 'not-a-session', { names }).score.games, 0);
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
  assert.ok(texts.includes('Last time on Stuck in a lift: Gremlin called it a win and it has not been settled.'));
  assert.ok(texts.includes('Last time on Meet the in-laws: Joel won.'));
  for (const one of receiptsOf(made, names, 'UTC')) {
    assert.match(one.sessionId, /^2026-12-\d\d-\d\d-00-00-[0-9a-f]{6}$/);
    assert.equal(one.day, one.sessionId.slice(0, 10));
  }
  // The day is the creator's own, not the UTC date in the session's id: a game at seven in the evening
  // in New York has an id dated the next day.
  const evening = rowOf({ sessionId: '2026-12-05-00-10-00-abcdef', at: '2026-12-05T00:10:00Z', deckId: 'movies', title: 'Movie villains', format: 'who-am-i', entry: scored(3, 1) })!;
  assert.deepEqual(receiptsOf([evening], names, 'America/New_York').map((one) => one.day), ['2026-12-04', '2026-12-04']);
  assert.deepEqual(factsOf([evening], { names, timeZone: 'Asia/Tokyo' }).receipts.map((one) => one.day), ['2026-12-05', '2026-12-05']);
  assert.equal(pairDay('2026-12-05T00:10:00Z', 'America/New_York'), '2026-12-04');
  assert.equal(pairDay('2026-12-05T00:10:00Z', 'UTC'), '2026-12-05');
  assert.match(pairDay('2026-12-05T00:10:00Z'), /^2026-12-0[45]$/, 'this computer\'s own zone when none is given');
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
  assert.match(told, /1 more game is still disputed: you called it yours and Joel has not ruled on it\./);
  assert.match(told, /On the line right now: Loser admits it on camera\./);
  assert.match(told, /Kept between you two: Gremlin still says the canoe was a good buy\./);
  assert.match(told, /never say a score, a win or a streak that is not in it\.$/);
  assert.doesNotMatch(told, /Gremlin has won|Gremlin leads/);
  assert.ok(told.length <= PAIR_CHARS.cohost, `${told.length} characters`);

  const caption = pairBlock(facts, { for: 'caption' });
  assert.equal(caption, 'Joel and Gremlin, from 4 recorded games: Gremlin has won 3 and Joel 1. Gremlin has won the last 2. 1 more game is disputed: Gremlin called it a win and it has not been settled.');
  assert.doesNotMatch(`${told} ${caption}`, /agree/, 'what the creator answered is not in any recording');
  assert.doesNotMatch(caption, /you|On the line|canoe/i, 'today\'s stake and kept lines are not a caption\'s facts');

  // Level, and nothing but a dispute.
  assert.match(pairBlock(factsOf(record('chd')), { for: 'cohost', names }), /you are level at 1 win each, with 1 draw\./);
  assert.match(pairBlock(factsOf(record('chd')), { for: 'caption', names }), /they are level at 1 win each, with 1 draw\./);
  assert.match(pairBlock(factsOf(record('cc')), { for: 'cohost', names }), /Joel has won 2 and you none\. Joel has won the last 2\./);
  const onlyDispute = factsOf(rows(game(0, { ...AUCTION, verdict: 'claimed' }), game(1, { ...AUCTION, verdict: 'claimed' })), { names });
  assert.match(pairBlock(onlyDispute, { for: 'cohost' }), /^No recorded game between you and Joel has a settled winner yet\. 2 games are still disputed: you called them yours and Joel has not ruled on them\./);
  assert.match(pairBlock(onlyDispute, { for: 'caption' }), /^No recorded game between Joel and Gremlin has a settled winner yet\. 2 games are disputed: Gremlin called them wins and they have not been settled\.$/);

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

test('"Me" is not a name: a session keeps only a real one', () => {
  assert.equal(nameOf('Joel'), 'Joel');
  assert.equal(nameOf("  Jo-Ann O'Neil  "), "Jo-Ann O'Neil");
  for (const not of ['Me', 'me', ' ME ', 'creator', 'You', '', '   ', undefined, null, 7]) assert.equal(nameOf(not), '', String(not));
  assert.equal(nameOf('Meredith'), 'Meredith', 'a name that only begins like the placeholder');
  assert.equal(nameOf('A name far too long to be said on any screen at all').length, 24);
  assert.equal(game(1, scored(3, 1), { creator: 'Joel' })!.creatorName, 'Joel');
  assert.equal(game(1, scored(3, 1), { creator: 'Me' })!.creatorName, undefined);
  assert.equal(game(1, scored(3, 1))!.creatorName, undefined);
});

test('with no name known for the creator nothing public is said, and the cohost is told about "them"', () => {
  const nameless = { creator: '', cohost: 'Gremlin' };
  for (const order of ['c', 'ch', 'chc', 'hhh', 'ccc', 'dd']) {
    const facts = factsOf([...record(order), game(9, { ...AUCTION, verdict: 'claimed' })!], { names: nameless });
    // The lines whoever asks would put in front of viewers are empty, so it keeps the words it had.
    assert.equal(pairBlock(facts, { for: 'screen' }), '', order);
    assert.equal(stakeLine(facts), '', order);
    assert.equal(pairBlock(facts, { for: 'caption' }), '', order);
    // Nothing anywhere calls him "Me", or by no name at all.
    const told = pairBlock(facts, { for: 'cohost' });
    const all = [told, recordLine(facts), ...facts.receipts.map((one) => one.text)].join(' | ');
    assert.doesNotMatch(all, /\bMe\b|\bundefined\b| {2}|against \.|: has| and \d|nor  /, all);
    assert.ok(told.length > 0 && told.length <= PAIR_CHARS.cohost, order);
  }
  const facts = factsOf([...record('chc'), game(9, { ...AUCTION, verdict: 'claimed' })!], { names: nameless });
  assert.equal(
    pairBlock(facts, { for: 'cohost' }),
    'Your record against them, from the recordings only: they have won 2 and you 1. 1 more game is still disputed: you called it yours and they have not ruled on it. This is the true record: never say a score, a win or a streak that is not in it.',
  );
  assert.match(pairBlock(factsOf(record('hhc'), { names: nameless }), { for: 'cohost' }), /you have won 2 and they 1\./);
  assert.match(pairBlock(factsOf(record('hcc'), { names: nameless }), { for: 'cohost' }), /They have won the last 2\./);
  assert.match(pairBlock(factsOf(record('dd'), { names: nameless }), { for: 'cohost' }), /neither of you has a win yet, with 2 draws\./);
  assert.match(pairBlock(factsOf(rows(game(0, { ...AUCTION, verdict: 'claimed' })), { names: nameless }), { for: 'cohost' }), /^No recorded game between you and them has a settled winner yet\./);
  // His own sheet still gives him the score, as "You".
  assert.equal(recordLine(facts), 'You 2, Gremlin 1, 1 disputed (from 4 recorded games).');
  // A fact that would have to name him is left out; one about the cohost alone stays.
  const texts = facts.receipts.map((one) => one.text);
  assert.ok(texts.includes('The most Gremlin has paid for one thing: $14 for A samurai sword, in Deck 9.'));
  assert.ok(texts.includes('Last time on Deck 1: Gremlin won 3-1.'));
  assert.ok(!texts.some((one) => /paid/.test(one) && !/Gremlin/.test(one)));
  assert.ok(!texts.some((one) => /^Last time on Deck [02]:/.test(one)), 'the games he won');
  // And a line that names somebody the record cannot name is not let through.
  assert.equal(checkPairClaims('Me leads 2-1', facts).length, 2);
  assert.equal(checkPairClaims('Joel 2-1', facts).length, 1);
  assert.deepEqual(checkPairClaims('Gremlin trails 1-2', facts), []);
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
  assert.deepEqual(kinds('Gremlin is winning five-nil'), ['score: five-nil', 'lead: is winning']);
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
  // A count of wins said as times.
  assert.deepEqual(kinds('Gremlin has won 5 times'), ['win: won 5']);
  assert.deepEqual(kinds('Gremlin won 5 times'), ['win: won 5']);
  assert.deepEqual(kinds('Gremlin has won five times'), ['win: won five']);
  assert.deepEqual(kinds('Gremlin has beaten Joel five times'), ['win: beaten Joel five times']);
  assert.deepEqual(kinds('Gremlin has won three of the last four'), ['win: three of the last four']);
  assert.deepEqual(kinds('Gremlin beat Joel last time'), ['win: beat Joel last time']);
  // Being ahead, said without the word.
  assert.deepEqual(kinds('Gremlin has won more than Joel'), ['lead: won more']);
  assert.deepEqual(kinds('Gremlin is winning this rivalry'), ['lead: is winning']);
  assert.deepEqual(kinds('Gremlin keeps winning'), ['lead: keeps winning']);
  assert.deepEqual(kinds('Joel keeps losing'), ['lead: keeps losing']);
  // A rematch line with no deck given means the latest game of all.
  assert.deepEqual(kinds('Rematch: Gremlin took the last one'), ['win: took the last one']);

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
  fine('Gremlin lost that game 1 to 3');
  fine('Joel has won 2 times');
  fine('Joel has beaten Gremlin twice and it shows');
  fine('Joel has beaten Gremlin two times');
  fine('Joel has won two of the last three');
  fine('Gremlin has lost two of the last three');
  fine('Joel beat Gremlin last time');
  fine('Joel has won more than Gremlin');
  fine('Joel keeps winning and Gremlin keeps losing');
  // One game is not the record: who is winning this one is not who leads.
  fine('Gremlin is winning this one and Joel knows it');
  fine('Gremlin is losing his mind over the yacht');
  // A range of numbers to pick from is not a score.
  fine('Rate these 1-10');
  fine('Rank these from 1-5');
  fine('On a scale of 1-10, how bad was that bid?');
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
  assert.deepEqual(checkPairClaims('Rematch: Gremlin took the last one', rematch, names, { deckId: 'movies' }), []);
  assert.deepEqual(checkPairClaims('Gremlin took the last one', rematch, names, { deckId: 'movies' }), []);
  assert.deepEqual(checkPairClaims('Gremlin beat Joel last time', rematch, names, { deckId: 'movies' }), []);
  assert.equal(checkPairClaims('Gremlin took the last one', rematch, names, { deckId: 'cars' }).length, 1);
  assert.equal(checkPairClaims('Gremlin took the last one', rematch).length, 1, 'with no deck given, the last one is the latest game');
  // (Saying "rematch" names no deck. Gremlin won the last game on one deck here, and not the latest game.)
  assert.equal(checkPairClaims('Rematch: Gremlin took the last one', rematch).length, 1);
  fine('Joel has won the last two', rematch);
  assert.equal(checkPairClaims('Rematch: Gremlin took the last one', factsOf(record('cc'), { names })).length, 1);
  // A score some recorded game ended on is on the record too, for the one who won that game.
  fine('Gremlin won it 3-1', rematch);
  fine('It finished 3-1', rematch);
});

test('a true score given to the wrong one of the two is caught', () => {
  const kinds = (text: string, facts = TWO_ONE) => checkPairClaims(text, facts).map((one) => `${one.kind}: ${one.text}`);
  const fine = (text: string, facts = TWO_ONE) => assert.deepEqual(checkPairClaims(text, facts), [], text);
  // Joel 2, Gremlin 1, and no single game ended 2-1: every one of these says Gremlin is the one ahead.
  for (const text of ['Gremlin 2-1', 'Gremlin up 2-1', 'Gremlin ahead 2-1', 'Gremlin beats Joel 2-1', 'Gremlin wins the series 2-1', 'Gremlin makes it 2-1', '2-1 Gremlin', '2-1 to Gremlin', "It's 2-1 to Gremlin", 'Joel lost to Gremlin 2-1', 'Gremlin vs Joel: 2-1', 'Gremlin 2 - 1 Joel']) {
    assert.deepEqual(checkPairClaims(text, TWO_ONE).map((one) => one.kind), ['score'], text);
    assert.match(checkPairClaims(text, TWO_ONE)[0]!.why, /Gremlin is not 2-1 ahead/, text);
  }
  assert.deepEqual(kinds('Gremlin is winning 2-1'), ['score: 2-1', 'lead: is winning']);
  assert.deepEqual(kinds('Gremlin leads 2-1'), ['score: 2-1', 'lead: leads']);
  assert.deepEqual(kinds('Joel trails 2-1'), ['score: 2-1', 'lead: trails']);
  assert.deepEqual(kinds('Joel is 1-2'), ['score: 1-2'], 'the first number is the one named');
  assert.deepEqual(kinds('Joel is down 2-1'), ['score: 2-1', 'lead: is down']);
  // The same score for the one who has it.
  for (const text of ['Joel 2-1', 'Joel up 2-1', 'Joel ahead 2-1', 'Joel beats Gremlin 2-1', 'Joel wins the series 2-1', '2-1 Joel', '2-1 to Joel', 'Gremlin trails 2-1', 'Gremlin is 1-2', 'Gremlin lost to Joel 2-1', 'Joel vs Gremlin: 2-1', 'Joel 2 - 1 Gremlin', 'Joel is winning 2-1']) fine(text);
  // Said of neither, it holds either way round.
  for (const text of ['It is 2-1 going into tonight', "It's 2-1", 'The series stands at 2-1', '2-1 after three games', 'Gremlin laughed, and the series is 2-1']) fine(text);

  // With a number after each name: the form the sheet itself prints.
  assert.deepEqual(kinds('Gremlin 2, Joel 1'), ['score: Gremlin 2, Joel 1']);
  assert.deepEqual(kinds('Gremlin 5, Joel 0'), ['score: Gremlin 5, Joel 0']);
  assert.deepEqual(kinds('Gremlin: 2 Joel: 1'), ['score: Gremlin: 2 Joel: 1']);
  assert.deepEqual(kinds('Joel has won 2 and Gremlin 5'), ['score: Joel has won 2 and Gremlin 5']);
  fine('Joel 2, Gremlin 1');
  fine('Gremlin 1, Joel 2');
  fine('Joel has won 2 and Gremlin 1');
  fine(recordLine(TWO_ONE));

  // A game's own score counts for the one who won that game, and for nobody else.
  const games = factsOf(rows(game(0, scored(1, 3)), game(1, scored(3, 0)), game(2, scored(4, 2))), { names });
  fine('Gremlin won it 3-1', games);
  fine('Gremlin 3, Joel 1', games);
  fine('Joel leads 2-1', games);
  assert.deepEqual(kinds('Joel won it 3-1', games), ['score: 3-1']);
  assert.deepEqual(kinds('Joel 3, Gremlin 1', games), ['score: Joel 3, Gremlin 1']);
  assert.deepEqual(kinds('Gremlin won 4-2', games), ['score: 4-2']);

  // Said of somebody the text does not name, a score or a lead cannot be checked, so it is a claim.
  assert.deepEqual(kinds('AI leads 2-1'), ['score: 2-1', 'lead: leads']);
  assert.deepEqual(kinds('AI 2-1'), ['score: 2-1']);
  assert.deepEqual(kinds('He won this one 2-1'), ['score: 2-1']);
  assert.deepEqual(kinds('Up 2-1 and it shows'), ['score: 2-1']);
  assert.deepEqual(kinds('The robot is ahead'), ['lead: is ahead']);
  assert.deepEqual(kinds('Still leading.'), ['lead: leading']);
  assert.deepEqual(kinds('He took the last one'), ['win: took the last one']);
  assert.deepEqual(kinds('AI has won 2'), ['win: won 2']);
  assert.match(checkPairClaims('AI leads 2-1', TWO_ONE)[0]!.why, /does not say which of the two/);
  assert.deepEqual(kinds('Human 2, AI 1'), ['score: Human 2, AI 1']);
  assert.deepEqual(kinds('AI 2, Human 1'), ['score: AI 2, Human 1']);
  assert.deepEqual(kinds('Joel 2, AI 1'), ['score: Joel 2, AI 1']);
  fine('Round 2, game 1');
  // The one of the two named earlier in the sentence is who a later word is about.
  fine('Joel took it, and now leads 2-1');
  assert.deepEqual(kinds('Gremlin took it, and now leads'), ['lead: leads']);

  // With no names given nobody can be told from anybody: a lead or a score for one of them is a claim.
  const unnamed = factsOf(record('chc'));
  assert.deepEqual(checkPairClaims('Gremlin leads 2-1', unnamed).map((one) => one.kind), ['score', 'lead']);
  assert.deepEqual(checkPairClaims('Joel leads 2-1', unnamed).map((one) => one.kind), ['score', 'lead']);
  assert.deepEqual(checkPairClaims('Joel 2-1', unnamed).map((one) => one.kind), ['score']);
  assert.deepEqual(checkPairClaims('It is 2-1', unnamed), []);
  assert.equal(checkPairClaims('Gremlin leads 5-0', unnamed).length, 2);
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
    // (The sheet's line with nothing counted says "0, 0" of games that are only disputed: not a score anybody holds.)
    const said = [pairBlock(facts, { for: 'caption' }), pairBlock(facts, { for: 'screen' }), stakeLine(facts), ...(facts.score.games ? [recordLine(facts)] : []), ...facts.receipts.map((one) => one.text)];
    for (const text of said) assert.deepEqual(checkPairClaims(text, facts), [], `${text} against ${recordLine(facts)}`);
    assert.ok(pairBlock(facts, { for: 'cohost' }).length <= PAIR_CHARS.cohost);
    assert.ok(pairBlock(facts, { for: 'caption' }).length <= PAIR_CHARS.caption);
    assert.ok(pairBlock(facts, { for: 'screen' }).length <= PAIR_CHARS.screen);
    assert.ok(stakeLine(facts).length <= PAIR_CHARS.stake);
    assert.ok(facts.receipts.length <= RECEIPTS_KEPT);
    if (!facts.score.games && !facts.score.disputed) assert.equal(pairBlock(facts, { for: 'cohost' }), '');
  }
});
