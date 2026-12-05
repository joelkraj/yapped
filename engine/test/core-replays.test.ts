/**
 * Joel's recorded games, replayed move for move through the portable core (@yapped/game-core), to the
 * same results the studio showed. The fixtures in test/fixtures/core-replays are copies of the decks and
 * game snapshots of real sessions under projects/ (made with scripts/core-replays.ts from a read-only
 * copy; no voice, words or anything personal). Each snapshot the studio published is checked against
 * the rules' boards and budgets as the moves are played (game/game-record.ts), so a pass here means
 * every board on the way agreed, not only the last.
 *
 * Where a recording does not replay, the reason is pinned here, so a change that makes it replay (or
 * makes another stop) is seen.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EventLogError, toJsonl, fromJsonl } from '@yapped/game-core';
import type { AuctionDeck, RankingDeck } from '@yapped/shared';
import { gameEventEntry, readAuctionRecord, readRankingRecord } from '../src/game/game-record.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, 'fixtures', 'core-replays');
type Fixture = { source: string; deck: AuctionDeck | RankingDeck; game: Record<string, unknown>[] };
const fixtures = fs
  .readdirSync(dir)
  .filter((file) => file.endsWith('.json'))
  .map((file) => ({ id: file.replace(/\.json$/, ''), ...(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Fixture) }));

/** The recordings that do not replay, and why. */
const DIVERGES: Record<string, { code: EventLogError['code']; why: RegExp }> = {
  // Played on 2026-11-17 before "Fix what the first two real games on spoken bids got wrong" (932a26a):
  // the creator said "I bid $1" over the cohost's $1, which no rules take, and the cohost answered "I'll
  // go two" over its own bid. The studio of the time let it; the rules, and the studio since, do not.
  '2026-11-17-16-56-36-b5596f': { code: 'bad-line', why: /21\.866 s: the cohost raised their own high bid from \$1 to \$2, and no missed bid fits between them/ },
  // Stopped on its fourth item of five: the order of the fifth was never written down, and is not made up.
  '2026-11-17-15-41-53-cae512': { code: 'incomplete', why: /named 4 of the 5 items/ },
};

/** Recordings whose board took a number over the high bidder's own as the answer to a bid the ears missed (see readAuctionRecord). */
const MISSED_BIDS: Record<string, number> = {
  '2026-11-17-23-19-24-703ecf': 1,
  '2026-11-20-20-07-01-9b32f8': 1,
  '2026-11-21-06-18-50-8d258f': 1,
};

const read = (fixture: (typeof fixtures)[number], entries: readonly unknown[]) =>
  fixture.deck.format === 'blind-auction' ? readAuctionRecord(entries, fixture.deck as AuctionDeck) : readRankingRecord(entries, fixture.deck as RankingDeck);

test('the recorded games replay through the core move for move, every published board agreeing, to the same final boards and budgets', (t) => {
  const replayed = { 'blind-auction': [] as string[], 'blind-ranking': [] as string[] };
  for (const fixture of fixtures) {
    const expected = DIVERGES[fixture.id];
    if (expected) {
      assert.throws(() => read(fixture, fixture.game), (err: unknown) => err instanceof EventLogError && err.code === expected.code && expected.why.test(err.message), fixture.id);
      continue;
    }
    const record = read(fixture, fixture.game);
    assert.equal(record.version, 0, fixture.id);
    const last = fixture.game.at(-1)!;
    const state = record.state;
    if (fixture.deck.format === 'blind-auction') {
      const auction = record as ReturnType<typeof readAuctionRecord>;
      const lineups = last.lineups as Record<'creator' | 'cohost', { item: string; price: number }[]>;
      const nameOf = (id: string) => auction.state.items.find((item) => item.id === id)!.name;
      for (const seat of ['creator', 'cohost'] as const) {
        assert.deepEqual(auction.state.players[seat]!.lineup.map((slot) => ({ item: nameOf(slot.item), price: slot.price })), lineups[seat], `${fixture.id} ${seat}`);
        assert.equal(auction.state.players[seat]!.budget, (last.budgets as Record<string, number>)[seat], `${fixture.id} ${seat}'s money`);
      }
      assert.equal(auction.missed, MISSED_BIDS[fixture.id] ?? 0, `${fixture.id}: missed bids`);
      t.diagnostic(`${fixture.id} auction ${String(last.phase)}: ${auction.events.length} events, settled ${JSON.stringify(auction.settled)}, missed bids ${auction.missed}, tries ${auction.tries}`);
    } else {
      const boards = last.boards as Record<'creator' | 'cohost', (string | null)[]>;
      const ranking = record as ReturnType<typeof readRankingRecord>;
      const nameOf = (id: string | null) => (id === null ? null : ranking.state.items.find((item) => item.id === id)!.name);
      for (const seat of ['creator', 'cohost'] as const) assert.deepEqual(ranking.state.boards[seat]!.map(nameOf), boards[seat], `${fixture.id} ${seat}`);
      t.diagnostic(`${fixture.id} ranking ${String(last.phase)}: ${ranking.events.length} events`);
    }
    if (last.phase === 'finished') assert.equal(state.phase, 'finished', fixture.id);
    // Kept as the studio keeps them now (game-event entries), they read back as version 1 to the same game.
    const kept = fromJsonl(toJsonl(record.events)).map((event) => gameEventEntry(fixture.deck.format, event));
    const again = read(fixture, kept);
    assert.equal(again.version, 1);
    assert.deepEqual(again.state, state, `${fixture.id} read back from its events`);
    replayed[fixture.deck.format as 'blind-auction' | 'blind-ranking'].push(fixture.id);
  }
  t.diagnostic(`replayed: ${replayed['blind-auction'].length} auctions and drafts, ${replayed['blind-ranking'].length} rankings; diverged as pinned: ${Object.keys(DIVERGES).length}`);
  assert.ok(replayed['blind-auction'].length >= 5, `${replayed['blind-auction'].length} auctions replayed`);
  assert.ok(replayed['blind-ranking'].length >= 3, `${replayed['blind-ranking'].length} rankings replayed`);
  for (const id of Object.keys(DIVERGES)) assert.ok(fixtures.some((fixture) => fixture.id === id), `${id} has a fixture`);
});

test('a version-0 auction that does not follow from its moves is refused with the snapshot it went wrong at, never guessed at', () => {
  const fixture = fixtures.find((entry) => entry.id === '2026-11-27-19-46-20-6b90ef')!;
  const code = (game: Record<string, unknown>[], deck: AuctionDeck | null = fixture.deck as AuctionDeck) => {
    try {
      readAuctionRecord(game, deck ?? undefined);
      return 'read';
    } catch (err) {
      assert.ok(err instanceof EventLogError, String(err));
      return `${err.code}: ${err.message}`;
    }
  };
  assert.equal(code(fixture.game), 'read');
  // A sale at another price than the bidding allows.
  const sold = fixture.game.findIndex((snap) => snap.phase === 'sold');
  const cheaper = fixture.game.map((snap, i) => (i === sold ? { ...snap, budgets: { ...(snap.budgets as object), cohost: 19 } } : snap));
  assert.match(code(cheaper), /^bad-line: The snapshot at [\d.]+ s: the rules leave \$\d+ and \$\d+, the studio showed/);
  // An item the deck does not have.
  assert.match(code(fixture.game.map((snap) => (snap.item === 'A samurai sword' ? { ...snap, item: 'A broadsword' } : snap))), /A broadsword is not in the deck/);
  // No deck, no game.
  assert.match(code(fixture.game, null), /needs the deck/);
  assert.match(code([]), /^not-a-game/);
});
