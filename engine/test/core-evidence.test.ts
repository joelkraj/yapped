/**
 * The editing evidence from the core's events alone. The edit builds on the editorial ledger
 * (production/ledger.ts): who got what for how much or put what where (choices), what was said for or
 * against a thing (claims), and a claim the board then contradicted (reversals), each at its time on the
 * session clock; and on when each thing was put up and when it sold. Today the ledger reads the studio's
 * board snapshots. What the friends app will keep is the core's versioned events instead, so this checks
 * that those are enough: a real recorded session is replayed through the core (game/game-record.ts),
 * the board the ledger reads is rebuilt from nothing but the core's events and its public view, merged
 * with the session's spoken lines, and the ledger that comes out has to be the one the studio's own
 * snapshots give, entry for entry.
 *
 * What this shows about times, and what it does not: an old record has no times but its snapshots', so
 * the reader makes each move at the time of the snapshot that showed it. The core's events therefore
 * carry the studio's times by construction, and agreeing with them proves only that the events keep a
 * time per move the edit can cut on (each leftover handed out on its own, for one). The single time the
 * core decides itself is a sale at the bid nobody else can pay, and that is where the two differ. How a
 * live core session would time a close is not shown here: its default window is not the studio's (the
 * last test pins the difference). Label: the ledger's content is tested with real recordings (offline);
 * live timing awaits a studio game played on the core.
 *
 * Sessions: the $20 mystery draft of 2026-11-27 (projects/2026-11-27-19-46-20-6b90ef, its events and
 * deck in test/fixtures, read-only) and the blind ranking of 2026-11-19 (projects/2026-11-19-03-35-00-424877).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { auction, blindRanking, CLOSE_TIMES, EVENT_VERSION, replay, type AuctionEvent, type RankingEvent, type Stamped } from '@yapped/game-core';
import type { AuctionDeck, RankingDeck } from '@yapped/shared';
import { readAuctionRecord, readRankingRecord } from '../src/game/game-record.js';
import { CLOSE_DEFAULTS } from '../src/game/close-window.js';
import { createLedger, type LedgerEntry } from '../src/production/ledger.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const deck = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'mystery-b94d-deck.json'), 'utf8')) as AuctionDeck;
const session = fs
  .readFileSync(path.join(here, 'fixtures', 'mystery-b94d-session.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as Record<string, unknown> & { t: number; type: string });
const basketball = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'ranking-basketball-2026-11-19.json'), 'utf8')) as { deck: RankingDeck; entries: (Record<string, unknown> & { t: number; type: string })[] };

type Timed = Record<string, unknown> & { at: number };

/** The session's own entries as the ledger is fed them (a heard cohost line is `cohost-said`), with their times in ms. */
const asLogged = (entries: readonly (Record<string, unknown> & { t: number; type: string })[]): Timed[] =>
  entries.map((entry) => ({ ...(entry.type === 'cohost-reply' ? { type: 'cohost-said', text: entry.text } : entry), at: Math.round(entry.t * 1000) }));

/**
 * The board as the ledger reads it, rebuilt from the core's events: after each command's events (one
 * `seq` run with one time), the public view of the state they add up to. Only the public view: nothing
 * the edit needs is hidden from the table.
 */
function boardsFromCore(format: 'blind-auction' | 'blind-ranking', events: readonly Stamped<{ type: string }>[]): Timed[] {
  const out: Timed[] = [];
  for (let i = 1; i < events.length; i++) {
    if (events[i + 1] && events[i + 1]!.at === events[i]!.at) continue;
    const upTo = events.slice(0, i + 1);
    if (format === 'blind-auction') {
      const view = auction.publicView(replay(auction, upTo));
      const lineup = (seat: string) => view.players[seat]!.lineup.map((slot) => ({ item: slot.item.name, price: slot.price }));
      out.push({ type: 'game', format, phase: view.phase, item: view.current?.name, lineups: { creator: lineup('creator'), cohost: lineup('cohost') }, at: events[i]!.at });
    } else {
      const view = blindRanking.publicView(replay(blindRanking, upTo));
      out.push({ type: 'game', format, phase: view.phase, item: view.current?.name, placed: view.placed, at: events[i]!.at });
    }
  }
  return out;
}

/** The ledger over entries in time order (of two at the same moment, the one listed first goes first). */
function ledgerOf(entries: readonly Timed[]): LedgerEntry[] {
  const ledger = createLedger('rec');
  const sorted = entries.map((entry, i) => ({ entry, i })).sort((a, b) => a.entry.at - b.entry.at || a.i - b.i);
  sorted.forEach(({ entry }, seq) => ledger.observe({ ...entry, seq }, entry.at));
  return ledger.entries();
}

/** What an entry says, without the log positions it cites (the two logs number their lines differently). */
const said = (entries: LedgerEntry[]) => entries.map(({ refs, ...rest }) => ({ ...rest, refs: refs.length }));

/** How long the studio shows a bid nobody can beat before the board says it sold (blind-auction.ts CANNOT_BEAT_AFTER). */
const SHOWN_WITHIN_MS = 4000;

/**
 * Items the rules sold at the bid itself, because nobody else could pay more. The sale is certain at
 * that moment and the core's event says so; the studio's board shows it once the cohost has said it, up
 * to SHOWN_WITHIN_MS later. Those are the only times allowed to differ.
 */
function soldAtOnce(events: readonly Stamped<AuctionEvent>[], items: readonly { id: string; name: string }[]): Set<string> {
  const out = new Set<string>();
  events.forEach((event, i) => {
    const before = events[i - 1];
    if (event.type === 'awarded' && event.how === 'bid' && before?.type === 'bid' && before.at === event.at) out.add(items.find((item) => item.id === event.item)!.name);
  });
  return out;
}

/** The two ledgers say the same, entry for entry; a time may differ only for a sale made at once, and by no more than the studio takes to show it. Returns the entries whose time differed. */
function sameLedger(core: LedgerEntry[], studio: LedgerEntry[], atOnce: Set<string>): LedgerEntry[] {
  assert.deepEqual(said(core).map(({ at: _at, ...rest }) => rest), said(studio).map(({ at: _at, ...rest }) => rest));
  const moved = core.filter((entry, i) => entry.at !== studio[i]!.at);
  for (const entry of moved) {
    const shown = studio[core.indexOf(entry)]!.at;
    assert.ok(entry.item && atOnce.has(entry.item), `${entry.kind} ${entry.observed} is timed ${entry.at} from the core and ${shown} from the studio`);
    assert.ok(shown - entry.at > 0 && shown - entry.at <= SHOWN_WITHIN_MS, `${entry.item}: shown ${shown - entry.at} ms after the bid that settled it`);
  }
  return moved;
}

test('the ledger of a real mystery draft, built with the board from the core\'s events alone, is the ledger of the studio\'s own snapshots', () => {
  const record = readAuctionRecord(session, deck);
  assert.equal(record.version, 0);
  assert.ok(record.events.every((event) => event.v === EVENT_VERSION));
  const lines = asLogged(session).filter((entry) => entry.type !== 'game');
  const studio = ledgerOf(asLogged(session));
  const core = ledgerOf([...lines, ...boardsFromCore('blind-auction', record.events)]);
  const atOnce = soldAtOnce(record.events, record.state.items);
  assert.deepEqual([...atOnce], ['A bunch of flowers'], 'the cohost bid $6 with Joel on $5: sold at the bid, shown 2.7 s later');
  const moved = sameLedger(core, studio, atOnce);
  assert.deepEqual(moved.map((entry) => [entry.kind, entry.item, studio[core.indexOf(entry)]!.at - entry.at]), [['choice', 'A bunch of flowers', 2710]]);
  // It is not an empty agreement: every sale and hand-out, and the two claims made about things on the block.
  const kinds = studio.reduce<Record<string, number>>((count, entry) => ({ ...count, [entry.kind]: (count[entry.kind] ?? 0) + 1 }), {});
  assert.deepEqual(kinds, { choice: 8, claim: 2 });
});

test('a reversal is found the same way from the core\'s events: a line against a thing, then buying it', () => {
  // A line Joel never said, put in a moment after the clean shirt came up, so that his purchase of it contradicts it.
  const shirtUp = session.find((entry) => entry.type === 'game' && entry.item === 'A clean shirt')!;
  const line = { type: 'you-text', text: 'A clean shirt is useless, I would never pay for that.', at: Math.round(shirtUp.t * 1000) + 500 };
  const record = readAuctionRecord(session, deck);
  const studio = ledgerOf([...asLogged(session), line]);
  const core = ledgerOf([...asLogged(session).filter((entry) => entry.type !== 'game'), line, ...boardsFromCore('blind-auction', record.events)]);
  sameLedger(core, studio, soldAtOnce(record.events, record.state.items));
  const reversal = core.find((entry) => entry.kind === 'reversal');
  assert.ok(reversal, 'the purchase reverses the line');
  assert.equal(reversal.item, 'A clean shirt');
  assert.equal(reversal.amount, 8);
  assert.equal(reversal.refs.length, 2, 'it rests on the line and the sale');
});

test('the core\'s events keep a time for every reveal, sale and hand-out (read from the studio\'s board, so equal by construction except a sale the core makes at the bid)', () => {
  const record = readAuctionRecord(session, deck);
  // Every time in the log is the time of a snapshot (or the epoch, for the deal), except the sales the
  // core makes at the bid: the reader stamps moves, it does not time them.
  const snapshotTimes = new Set([0, ...session.filter((entry) => entry.type === 'game').map((entry) => Math.round(entry.t * 1000))]);
  const own = record.events.filter((event) => !snapshotTimes.has(event.at));
  assert.deepEqual(
    own.map((event) => event.type),
    [],
    'the reader makes every move at a snapshot\'s time; only a sale at the bid could differ, and it happens at the bid\'s snapshot',
  );
  const name = (id: string) => record.state.items.find((item) => item.id === id)!.name;
  const games = session.filter((entry) => entry.type === 'game') as (Record<string, unknown> & { t: number; item?: string; phase: string; lastResult: { item: string; winner: string; price: number } | null; handOut?: boolean })[];
  // Put up: the first board that shows the thing on the block.
  const revealed = (record.events.filter((event) => event.type === 'revealed' || event.type === 'offered') as Stamped<Extract<AuctionEvent, { type: 'revealed' | 'offered' }>>[]).map((event) => [name(event.item), event.at]);
  const firstShown = [...new Map(games.filter((snap) => snap.item && (snap.phase === 'bidding' || snap.phase === 'choosing')).reverse().map((snap) => [snap.item!, Math.round(snap.t * 1000)])).entries()].reverse();
  assert.deepEqual(revealed, firstShown);
  // Seven of the eight put up for bidding (the fog machine went for an opening $0 nobody answered); the eighth was handed out.
  assert.equal(revealed.length, 7);
  // Sold: the first board that shows the sale, at the price and to the seat it went to.
  const sold = (record.events.filter((event) => event.type === 'awarded' && event.how !== 'handed') as Stamped<Extract<AuctionEvent, { type: 'awarded' }>>[]).map((event) => [name(event.item), event.seat, event.price, event.at]);
  const firstSale = new Map<string, [string, string, number, number]>();
  for (const snap of games) if (snap.phase === 'sold' && !snap.handOut && snap.lastResult && snap.lastResult.item === snap.item && !firstSale.has(snap.item)) firstSale.set(snap.item, [snap.item, snap.lastResult.winner, snap.lastResult.price, Math.round(snap.t * 1000)]);
  const atOnce = soldAtOnce(record.events, record.state.items);
  const shown = [...firstSale.values()];
  assert.deepEqual(sold.map(([item, seat, price]) => [item, seat, price]), shown.map(([item, seat, price]) => [item, seat, price]));
  sold.forEach(([item, , , at], i) => {
    const gap = shown[i]![3] - (at as number);
    if (atOnce.has(item as string)) assert.ok(gap > 0 && gap <= SHOWN_WITHIN_MS, `${item}: ${gap} ms`);
    else assert.equal(gap, 0, `${item} sold at ${at}, shown at ${shown[i]![3]}`);
  });
  // Handed out at the end: each leftover is a move of its own, at the moment the studio named it.
  const handed = (record.events.filter((event) => event.type === 'awarded' && event.how === 'handed') as Stamped<Extract<AuctionEvent, { type: 'awarded' }>>[]).map((event) => [name(event.item), event.seat, event.at]);
  const handedShown = games.filter((snap) => snap.handOut && snap.lastResult).map((snap) => [snap.lastResult!.item, snap.lastResult!.winner, Math.round(snap.t * 1000)]);
  assert.deepEqual(handed, handedShown);
  assert.equal(handed.length, 1);
  // The end, with the goal that was a secret until then.
  const finished = record.events.at(-1) as Stamped<AuctionEvent>;
  assert.equal(finished.type, 'finished');
  assert.equal((finished as Extract<AuctionEvent, { type: 'finished' }>).goal, deck.goal);
});

test('a ranking\'s choices from the core\'s events are the studio\'s: who put what at which rank, and when', () => {
  const record = readRankingRecord(basketball.entries, basketball.deck);
  const studio = ledgerOf(asLogged(basketball.entries));
  const core = ledgerOf([...asLogged(basketball.entries).filter((entry) => entry.type !== 'game'), ...boardsFromCore('blind-ranking', record.events)]);
  assert.deepEqual(said(core), said(studio));
  assert.equal(studio.filter((entry) => entry.kind === 'choice').length, 10, 'five things, two boards');
  // And each placement is an event of its own, with its seat, rank and time.
  const placed = (record.events.filter((event) => event.type === 'placed') as Stamped<Extract<RankingEvent, { type: 'placed' }>>[]).map((event) => [event.seat, event.rank, event.at]);
  assert.deepEqual(placed, studio.filter((entry) => entry.kind === 'choice').map((entry) => [entry.by, entry.amount, entry.at]));
});

test("what the replays do not show about time: the core's own close window is not the studio's", () => {
  // A replay copies the studio's times, so nothing above shows when a live core session would sell. The
  // core sells a standing bid after CLOSE_TIMES.afterMs; the studio waits CLOSE_DEFAULTS.afterItsBidMs
  // for a bid of the cohost's the creator may be weighing (and holds for the ears and the referee). A
  // studio game played on the core has to hand it the studio's windows, or it will sell sooner than
  // Joel is used to. Pinned so that when either changes, this note and friends-extraction.md are read again.
  assert.equal(CLOSE_TIMES.afterMs, 5000);
  assert.equal(CLOSE_DEFAULTS.afterItsBidMs, 8000);
  assert.ok(CLOSE_TIMES.afterMs < CLOSE_DEFAULTS.afterItsBidMs);
  // In the mystery draft every sale but the one at the bid came before the core's own window ran out
  // (the reader had to put the loser down as giving up), so none of those times is the core's.
  const record = readAuctionRecord(session, deck);
  const madeUp = Object.values(record.inferred).filter((mark) => mark.kind === 'gave-up').length;
  assert.equal(madeUp, record.settled!.gaveUp);
  assert.equal(record.settled!.clock, 0, "no lot here was sold by the core's clock");
});
