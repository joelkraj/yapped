import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auction, blindRanking, replay, resumeGame, type AuctionDeck, type RankingDeck } from '../src/index.js';
import { auctionButtons, playAuction, playRanking, rankingButtons, SAMPLE_AUCTION, SAMPLE_RANKING } from '../harness/two-humans.js';
import { fixture, ok, start, testClock } from './helpers.js';

const BASKETBALL = fixture<{ deck: RankingDeck }>('ranking-basketball-2026-11-19.json').deck;
const MYSTERY = fixture<{ deck: AuctionDeck }>('mystery-draft-2026-11-27.json').deck;
const PEOPLE = { 'seat-1': 'person-a', 'seat-2': 'person-b' } as const;

test('two people play a whole blind ranking with buttons alone, no cohost and no model', () => {
  let undone = 0;
  for (const deck of [SAMPLE_RANKING, BASKETBALL]) {
    for (const sealed of [false, true]) {
      const played = playRanking(deck, `whole-${deck.id}`, { sealed });
      const end = played.session.view({ kind: 'privileged' });
      assert.equal(end.phase, 'finished');
      const dealt = end.items.map((item) => item.id).sort();
      for (const seat of ['seat-1', 'seat-2']) assert.deepEqual(end.boards[seat]!.map((item) => item!.id).sort(), dealt, `${deck.id} ${seat}`);
      // Every press came off a button the seat's own screen showed, and the rules took every one.
      assert.deepEqual(played.presses.filter((press) => !press.ok), []);
      undone += played.presses.filter((press) => press.label === 'Undo').length;
    }
  }
  assert.ok(undone > 0, 'slips were taken back along the way');
});

test('two people play a whole auction with buttons alone, open and sealed', () => {
  const labels = new Set<string>();
  for (const deck of [SAMPLE_AUCTION, MYSTERY]) {
    for (const bidding of ['open', 'sealed'] as const) {
      const played = playAuction(deck, `whole-${deck.id}`, { bidding });
      const end = played.session.view({ kind: 'public' });
      assert.equal(end.phase, 'finished', `${deck.id} ${bidding}`);
      assert.equal(end.goal, deck.goal);
      assert.deepEqual(played.presses.filter((press) => !press.ok), []);
      for (const seat of ['seat-1', 'seat-2']) {
        const player = end.players[seat]!;
        assert.equal(player.budget + player.lineup.reduce((sum, entry) => sum + entry.price, 0), deck.budget, `${seat}'s money adds up`);
        assert.ok(player.lineup.length <= deck.slots, 'nobody goes past the slots of a draft');
      }
      for (const press of played.presses) labels.add(`${press.who === 'table' ? 'table ' : ''}${press.label.replace(/\$\d+/, '$n')}`);
    }
  }
  // Between them the games went through every way a lot ends: outbid and let go, waited out by the clock, and moved on by the table.
  for (const label of ['Bid $n', 'Pass', 'table Close', 'table Next']) assert.ok(labels.has(label), `no game had a ${label}`);
});

test('the same seed plays the same game, press for press; another seed plays another', () => {
  const a = playAuction(MYSTERY, 'same');
  const b = playAuction(MYSTERY, 'same');
  assert.deepEqual(b.transcript, a.transcript);
  assert.deepEqual(b.session.events(), a.session.events());
  assert.notDeepEqual(playAuction(MYSTERY, 'other').transcript, a.transcript);
  assert.deepEqual(playRanking(BASKETBALL, 'same').session.events(), playRanking(BASKETBALL, 'same').session.events());
});

test('at every point of a played game, every button on either screen is a move the rules take', () => {
  // The screen is drawn from the seat's view alone; the rules are the authority. They must agree, or a tap does nothing.
  const ranking = playRanking(SAMPLE_RANKING, 'buttons', { sealed: true }).session.events();
  let pressed = 0;
  for (let n = 1; n <= ranking.length; n++) {
    const at = replay(blindRanking, ranking.slice(0, n));
    for (const [seat, person] of Object.entries(PEOPLE)) {
      for (const button of rankingButtons(blindRanking.seatView(at, seat), person)) {
        const copy = resumeGame(blindRanking, ranking.slice(0, n), testClock(ranking[n - 1]!.at).now);
        const outcome = copy.command(button.command);
        assert.ok(outcome.ok, `@${n - 1} ${seat} ${button.label}: ${outcome.ok ? '' : outcome.reason}`);
        pressed += 1;
      }
    }
  }
  const bidding = playAuction(SAMPLE_AUCTION, 'buttons').session.events();
  for (let n = 1; n <= bidding.length; n++) {
    const at = replay(auction, bidding.slice(0, n));
    for (const [seat, person] of Object.entries(PEOPLE)) {
      for (const button of auctionButtons(auction.seatView(at, seat), person)) {
        const copy = resumeGame(auction, bidding.slice(0, n), testClock(bidding[n - 1]!.at).now);
        const outcome = copy.command(button.command);
        assert.ok(outcome.ok, `@${n - 1} ${seat} ${button.label}: ${outcome.ok ? '' : outcome.reason}`);
        pressed += 1;
      }
    }
  }
  assert.ok(pressed > 100, `only ${pressed} buttons were tried`);
});

test('a button tapped after the board moved on is refused by the rules, not trusted', () => {
  // Both screens show "Bid $1"; whoever's tap lands second is too late.
  const { session } = start(auction, { deck: { ...SAMPLE_AUCTION, secret: false }, seats: [{ id: 'seat-1', participant: 'person-a' }, { id: 'seat-2', participant: 'person-b' }], seed: 'race' });
  ok(session.command({ type: 'next' }));
  const first = auctionButtons(session.view({ kind: 'seat', seat: 'seat-1' }), 'person-a').find((button) => button.label === 'Bid $1')!;
  const second = auctionButtons(session.view({ kind: 'seat', seat: 'seat-2' }), 'person-b').find((button) => button.label === 'Bid $1')!;
  ok(session.command(first.command));
  const late = session.command(second.command);
  assert.equal(late.ok ? 'taken' : late.code, 'too-low');
  // A double tap on a rank: the second is refused, and the board holds the first.
  const ranking = start(blindRanking, { deck: SAMPLE_RANKING, seats: [{ id: 'seat-1', participant: 'person-a' }, { id: 'seat-2', participant: 'person-b' }], seed: 'double' });
  ok(ranking.session.command({ type: 'next' }));
  const [rank2] = rankingButtons(ranking.session.view({ kind: 'seat', seat: 'seat-1' }), 'person-a').filter((button) => button.label === 'Rank 2');
  ok(ranking.session.command(rank2!.command));
  const again = ranking.session.command(rank2!.command);
  assert.equal(again.ok ? 'taken' : again.code, 'already-placed');
  assert.equal(ranking.session.view({ kind: 'public' }).placed['seat-1'], 2);
});
