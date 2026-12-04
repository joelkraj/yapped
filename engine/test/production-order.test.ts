import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { Deck, DuelState, RankingDeck } from '@yapped/shared';
import { decksDir } from '../src/game/decks.js';
import { createGame, type Set } from '../src/game/game.js';
import { firstAsked } from '../src/game/who-am-i.js';
import { commitOrder, dealOrder, diceFrom, orderOptions, orderUnits, seededOrder, wholeOrder } from '../src/production/order.js';
import { presetPolicy } from '../src/production/policy.js';

/**
 * Where a production's order comes from (brief section 4): a recorded seed that deals the same game
 * again, or a curated order committed before recording. Either way the game deals exactly that order.
 */

const realDeck = <D extends Deck = Deck>(id: string): D => JSON.parse(fs.readFileSync(path.join(decksDir, `${id}.json`), 'utf8')) as D;

test('the same seed deals the same order and the same dice; another seed deals another', () => {
  const deck = realDeck('draft-bunker');
  const a = seededOrder(deck, 'retake-1');
  assert.deepEqual(seededOrder(deck, 'retake-1'), a);
  assert.equal(a.source, 'seeded');
  assert.equal(a.seed, 'retake-1');
  // Every item is in it once, so the game has nothing left to shuffle.
  assert.deepEqual([...a.ids].sort(), deck.items.map((item) => item.id).sort());
  assert.notDeepEqual(seededOrder(deck, 'retake-2').ids, a.ids);
  const [x, y] = [diceFrom('s'), diceFrom('s')];
  const run = Array.from({ length: 5 }, () => x());
  assert.deepEqual(Array.from({ length: 5 }, () => y()), run);
  assert.ok(run.every((n) => n >= 0 && n < 1));
});

test('a deal puts the pictured items first and always deals the must-haves, late in a ranking', () => {
  const deck = realDeck<RankingDeck>('rank-gta-games-9269');
  const pictured = new Set(['grand-theft-auto-v', 'grand-theft-auto-iv', 'grand-theft-auto-iii', 'grand-theft-auto-vice-ci', 'grand-theft-auto-san-and', 'grand-theft-auto-vi']);
  const exists = (rel: string) => pictured.has(rel.split('/')[1]!.replace(/\.jpg$/, ''));
  for (const seed of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
    const ids = dealOrder(deck, diceFrom(seed), exists);
    const dealt = ids.slice(0, deck.slots ?? 5);
    assert.ok(dealt.every((id) => pictured.has(id)), `${seed}: ${dealt}`);
    // GTA VI is what the week is about: always dealt, and in the last two, where the ranks already used make it hurt.
    assert.ok(dealt.slice(-2).includes('grand-theft-auto-vi'), `${seed}: ${dealt}`);
  }
});

test('a top ten is ordered by its lists, and a curated order is made whole or refused', () => {
  const top = realDeck('top10-starter');
  const units = orderUnits(top);
  assert.equal(units.length, (top as { lists: string[] }).lists.length);
  const deck = realDeck('draft-bunker');
  const ids = deck.items.map((item) => item.id);
  const count = (deck as { itemsPerGame?: number }).itemsPerGame ?? ids.length;
  const asked = [...ids].reverse().slice(0, count);
  const whole = wholeOrder(deck, asked);
  assert.deepEqual(whole.slice(0, count), asked);
  assert.deepEqual([...whole].sort(), [...ids].sort());
  assert.throws(() => wholeOrder(deck, ['not-an-item', ...asked]), /does not have/);
  assert.throws(() => wholeOrder(deck, [asked[0], ...asked]), /names an item twice/);
  assert.throws(() => wholeOrder(deck, asked.slice(0, 1)), /deals \d+; the order names only 1/);
  assert.throws(() => wholeOrder(deck, 'a,b'), /list of item ids/);
});

test('only a curated order is committed, stamped with when; a seeded one drives the game\'s dice', () => {
  const deck = realDeck('draft-bunker');
  const ids = deck.items.map((item) => item.id);
  assert.throws(() => commitOrder(presetPolicy('blind-challenge'), deck, ids), /from a seed: there is no order to commit/);
  const at = Date.parse('2026-12-04T10:00:00Z');
  const committed = commitOrder(presetPolicy('produced-challenge'), deck, ids, at);
  assert.deepEqual(committed, { source: 'curated', ids, committedAt: '2026-12-04T10:00:00.000Z' });
  const curated = orderOptions(presetPolicy('produced-challenge'), committed);
  assert.deepEqual(curated.order, ids);
  assert.equal(curated.dice, undefined);
  assert.equal(curated.production?.order, committed);
  const seeded = orderOptions(presetPolicy('blind-challenge'), seededOrder(deck, 'x'));
  assert.equal(typeof seeded.dice, 'function');
  assert.equal(seeded.dice!(), diceFrom('x')());
  // A seeded deal not drawn yet hands the game nothing to deal by.
  assert.equal(orderOptions(presetPolicy('blind-challenge'), { source: 'seeded', ids: [] }).order, undefined);
});

/** A set for a game on its own: it records what the cohost is asked. */
function table() {
  const asked: string[] = [];
  const set: Set = {
    announce: () => undefined,
    read: () => 0,
    sound: () => undefined,
    cue: (text, respond, _delayMs, when) => {
      if (when?.stillTrue && !when.stillTrue()) return;
      if (respond) asked.push(text);
    },
    publish: () => undefined,
    recentLines: () => [],
    interject: () => undefined,
    creatorTalkingFor: () => 0,
    quietFor: () => 60_000,
    pace: () => 1,
    judgeBid: async () => null,
  };
  return { set, asked };
}

test('a Who Am I game deals the committed order instead of its own shuffle', () => {
  const deck: Deck = { id: 'who-order', title: 'Guess your hero', format: 'who-am-i', noun: 'hero', rounds: 2, items: ['Thor', 'Hulk', 'Loki', 'Groot'].map((name) => ({ id: name.toLowerCase(), name })) };
  for (const first of ['loki', 'groot', 'thor']) {
    const { set, asked } = table();
    const game = createGame(deck, set, 'Gremlin', [], { whoStyle: 'turns', order: [first, 'hulk'] });
    game.start();
    game.tick();
    const card = /It says: (\w+)\./.exec(asked.at(-1) ?? '')?.[1];
    assert.equal(card?.toLowerCase(), first);
  }
  // The pile with the asked cards on top, the rest as dealt; an unknown or repeated id is ignored.
  const pile = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  assert.deepEqual(firstAsked(pile, ['c', 'zzz', 'c', 'a']).map((card) => card.id), ['c', 'a', 'b', 'd']);
  assert.deepEqual(firstAsked(pile).map((card) => card.id), ['a', 'b', 'c', 'd']);
});

test('a duel of secrets deals the committed order too', () => {
  const deck = realDeck('scale-food');
  const ids = deck.items.map((item) => item.id);
  const order = [ids[3]!, ids[1]!, ids[0]!, ids[2]!];
  for (let i = 0; i < 3; i++) {
    const { set } = table();
    const game = createGame(deck, set, 'Gremlin', [], { order });
    game.start();
    game.onAction({ kind: 'next' }); // the creator presses Next: the first secrets are dealt
    const kept = (game.logEntry() as { secrets: { creator: string; cohost: string } }).secrets;
    const name = (id: string) => deck.items.find((item) => item.id === id)!.name;
    // The first two of the order are the first round's secrets, the same game after game.
    assert.deepEqual(kept, { creator: name(order[0]!), cohost: name(order[1]!) });
    assert.equal((game.state() as DuelState).secrets.creator?.id, order[0]);
  }
});
