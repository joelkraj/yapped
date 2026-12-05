/**
 * The decks are data the friends app takes as they are: every deck in the repository's games/decks has
 * to pass the core's checks, and a deck says (or defaults to) the version of the deck format it was
 * written for, so a later change to the format cannot silently misread it.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { auction, blindRanking, blocking, checkDeckShape, DECK_SCHEMA, startGame } from '../src/index.js';
import { repoDir, seatsOf } from './helpers.js';

const all = fs
  .readdirSync(path.join(repoDir, 'games', 'decks'))
  .filter((file) => file.endsWith('.json'))
  .map((file) => ({ file, deck: JSON.parse(fs.readFileSync(path.join(repoDir, 'games', 'decks', file), 'utf8')) as Record<string, unknown> }));

const RULES = { 'blind-ranking': blindRanking, 'blind-auction': auction } as const;
/** Formats the studio plays whose rules are not in the core yet (see docs/friends-extraction.md). */
const NOT_YET = ['guess-number', 'scale-battle', 'top-ten', 'who-am-i'];

test('every deck in games/decks passes the core: its format\'s own checks where the core has its rules, the shape every deck shares where not', () => {
  assert.ok(all.length >= 20, `only ${all.length} decks`);
  const formats = new Set<string>();
  let full = 0;
  for (const { file, deck } of all) {
    const format = String(deck.format);
    formats.add(format);
    const rules = RULES[format as keyof typeof RULES];
    if (rules) {
      assert.deepEqual(blocking(rules.checkDeck(deck)), [], file);
      // And a game can be dealt from it, for any seat count the format takes.
      for (const n of [rules.players.min, rules.players.max]) {
        const started = startGame(rules as typeof blindRanking, { deck: deck as never, seats: seatsOf(n), seed: file }, () => 0);
        assert.ok(started.ok, `${file} with ${n} seats: ${started.ok ? '' : started.reason}`);
      }
      full += 1;
    } else {
      assert.ok(NOT_YET.includes(format), `${file} is a ${format} deck: a format the core has never heard of`);
    }
    assert.deepEqual(blocking(checkDeckShape(deck)), [], file);
  }
  assert.ok(full >= 14, `${full} decks were checked by their format's rules`);
  // A new format in the studio is noticed here, and has to be put on the list or into the core.
  assert.deepEqual([...formats].filter((format) => !(format in RULES)).sort(), NOT_YET);
});

test('the deck format is versioned: a deck without a schema is version 1, one for a version the core does not know is refused', () => {
  assert.equal(DECK_SCHEMA, 1);
  assert.ok(all.every(({ deck }) => deck.schema === undefined || deck.schema === DECK_SCHEMA), 'every deck in the repository is version 1');
  const ranking = all.find(({ deck }) => deck.format === 'blind-ranking')!.deck;
  const auctionDeck = all.find(({ deck }) => deck.format === 'blind-auction')!.deck;
  const who = all.find(({ deck }) => deck.format === 'who-am-i')!.deck;
  for (const [check, deck] of [
    [blindRanking.checkDeck, ranking],
    [auction.checkDeck, auctionDeck],
    [checkDeckShape, who],
  ] as const) {
    assert.deepEqual(blocking(check({ ...deck, schema: 1 })), [], 'version 1 said out loud is the same deck');
    for (const schema of [2, 0, '1', null]) assert.deepEqual(blocking(check({ ...deck, schema })).map((issue) => issue.code), ['schema'], `schema ${String(schema)}`);
  }
  // And the refusal stops a game being dealt from it.
  const started = startGame(blindRanking, { deck: { ...ranking, schema: 2 } as never, seats: seatsOf(2), seed: 'v2' }, () => 0);
  assert.equal(started.ok ? 'dealt' : started.code, 'bad-deck');
});

test('the shared shape check refuses what would break any game: no format, no id, no title, items without ids or names, two items with one id', () => {
  const codes = (deck: unknown) => blocking(checkDeckShape(deck)).map((issue) => issue.code).sort();
  const good = { id: 'some-deck', title: 'Some deck', format: 'top-ten', items: [{ id: 'a', name: 'A' }] };
  assert.deepEqual(codes(good), []);
  assert.deepEqual(codes({ ...good, format: undefined }), ['format']);
  assert.deepEqual(codes({ ...good, id: 'Not An Id' }), ['id']);
  assert.deepEqual(codes({ ...good, title: ' ' }), ['title']);
  assert.deepEqual(codes({ ...good, items: [{ id: 'a' }] }), ['item']);
  assert.deepEqual(codes({ ...good, items: [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }] }), ['duplicate-id']);
  assert.deepEqual(codes({ ...good, items: [] }), ['too-few-items']);
  assert.deepEqual(codes('a deck'), ['format', 'not-a-deck']);
});
