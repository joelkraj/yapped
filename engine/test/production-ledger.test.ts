import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AuctionDeck, GameState } from '@yapped/shared';
import { createLedger, type LedgerEntry } from '../src/production/ledger.js';
import { forRecipient, revealedOf } from '../src/production/knowledge.js';
import { boardMoment, withRevision } from '../src/production/revision.js';
import type { Game } from '../src/game/game.js';

/**
 * The editorial ledger and the knowledge check, replayed over a real recording: the $20 mystery draft
 * of 2026-11-27 (projects/2026-11-27-19-46-20-6b90ef, its events and its deck copied into
 * test/fixtures, read-only). What the ledger finds there has to be what happened, with the events it
 * rests on, and nothing it did not see.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const deck = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'mystery-b94d-deck.json'), 'utf8')) as AuctionDeck;
const events = fs
  .readFileSync(path.join(here, 'fixtures', 'mystery-b94d-session.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as Record<string, unknown> & { t: number; type: string });

/** The recording's events as the session logged them: a heard cohost line is `cohost-said`, and each has its number. */
function replay(): LedgerEntry[] {
  const ledger = createLedger('rec');
  let seq = 0;
  for (const event of events) {
    const entry = event.type === 'cohost-reply' ? { type: 'cohost-said', text: event.text, seq: ++seq } : { ...event, seq: ++seq };
    ledger.observe(entry, Math.round(event.t * 1000));
  }
  return ledger.entries();
}

test('the ledger of a real mystery draft holds its purchases and its claims, with the events they rest on', () => {
  const entries = replay();
  const choices = entries.filter((e) => e.kind === 'choice');
  // Every sale the board recorded, once each, at its price.
  assert.deepEqual(
    choices.map((e) => [e.by, e.item, e.amount]),
    [
      ['cohost', 'A samurai sword', 2],
      ['creator', 'A bottle of wine', 7],
      ['creator', 'A clean shirt', 8],
      ['creator', 'A fog machine', 0],
      ['cohost', 'Your childhood teddy bear', 2],
      ['cohost', 'A bunch of flowers', 6],
      ['creator', 'A Lamborghini', 5],
      ['cohost', 'A pet tiger', 0],
    ],
  );
  // Joel waving the sword away, said twice as the transcript grew, is one claim against it.
  const sword = entries.filter((e) => e.kind === 'claim' && e.item === 'A samurai sword');
  assert.equal(sword.length, 1);
  assert.equal(sword[0]!.by, 'creator');
  assert.equal(sword[0]!.stance, 'against');
  assert.match(sword[0]!.observed, /I don't want a samurai sword/);
  assert.match(sword[0]!.refs[0]!, /^rec#\d+$/);
  const cited = events[Number(sword[0]!.refs[0]!.split('#')[1]) - 1]!;
  assert.equal(cited.type, 'you-text', 'the ref points at the line itself');
  // Gremlin on the wine, after Joel bought it.
  assert.ok(entries.some((e) => e.kind === 'claim' && e.by === 'cohost' && e.item === 'A bottle of wine' && e.stance === 'against'));
  // Nobody bought what they had said they did not want, so there is no reversal: nothing is made up.
  assert.equal(entries.filter((e) => e.kind === 'reversal').length, 0);
  for (const entry of entries) assert.ok(!entry.interpretation || entry.kind === 'reversal', 'only a reversal carries an interpretation, and it is labelled as one');
  // The same log gives the same ledger.
  assert.deepEqual(replay(), entries);
});

test('a purchase that contradicts an earlier claim is a reversal, labelled as interpretation, resting on both events', () => {
  const ledger = createLedger('rec');
  ledger.observe({ type: 'game', format: 'blind-auction', phase: 'bidding', item: 'A fog machine', lineups: { creator: [], cohost: [] }, seq: 1 }, 1000);
  ledger.observe({ type: 'you-text', text: 'A fog machine is useless, I would never pay for that.', seq: 2 }, 2000);
  const added = ledger.observe({ type: 'game', format: 'blind-auction', phase: 'sold', lineups: { creator: [{ item: 'A fog machine', price: 6 }], cohost: [] }, seq: 3 }, 3000);
  assert.deepEqual(added.map((e) => e.kind), ['choice', 'reversal']);
  const reversal = added[1]!;
  assert.deepEqual(reversal.refs, ['rec#2', 'rec#3']);
  assert.match(reversal.observed, /said they did not want A fog machine, then got it for \$6/);
  assert.match(reversal.interpretation!, /callback/i);
});

test('a ranking choice is the rank given, and a boast is resolved only by the game ending', () => {
  const ledger = createLedger('rec');
  ledger.observe({ type: 'you-text', text: "I'm going to win this easily.", seq: 1 }, 1000);
  ledger.observe({ type: 'game', format: 'blind-ranking', phase: 'placing', item: 'GTA V', placed: { creator: null, cohost: null }, seq: 2 }, 2000);
  const placed = ledger.observe({ type: 'game', format: 'blind-ranking', phase: 'placing', item: 'GTA V', placed: { creator: 1, cohost: null }, seq: 3 }, 3000);
  assert.deepEqual(placed.map((e) => [e.kind, e.by, e.amount]), [['choice', 'creator', 1]]);
  const end = ledger.observe({ type: 'game', format: 'blind-ranking', phase: 'finished', placed: { creator: null, cohost: null }, seq: 4 }, 4000);
  assert.deepEqual(end.map((e) => e.kind), ['resolved']);
  assert.doesNotMatch(end[0]!.observed, /won|lost/, 'the ledger does not say how a boast went: the board does');
});

test('a memory of an earlier game on this deck loses the sentence that names a thing still to come, and keeps it once it is out', () => {
  const opening = events.find((e) => e.type === 'memory-opening') as unknown as { texts: string[] };
  const memory = opening.texts.join(' ');
  // Before the first reveal (the real session handed this over at 11.9 s; the sword came up at 13.6 s).
  const before = forRecipient(memory, deck, 'blind', revealedOf(null, deck));
  assert.equal(before.ok, false);
  assert.doesNotMatch(before.kept, /samurai|sword/i);
  assert.match(before.kept, /pizza guy/);
  // Once the sword is on the block it is no secret.
  const board = { format: 'blind-auction', secret: true, goal: '', phase: 'bidding', current: deck.items[0], players: { creator: { lineup: [] }, cohost: { lineup: [] } }, unsold: [], lastResult: null } as unknown as GameState;
  assert.equal(deck.items[0]!.name, 'A samurai sword');
  assert.equal(forRecipient(memory, deck, 'blind', revealedOf(board, deck)).ok, true);
  // The hidden category stays hidden until the goal is out, even with every item revealed.
  const category = 'Think about what you would bring to meet your partner\'s parents.';
  assert.equal(forRecipient(category, deck, 'blind', revealedOf(board, deck)).ok, false);
  assert.equal(forRecipient(category, deck, 'blind', revealedOf({ ...board, phase: 'finished', goal: deck.goal } as GameState, deck)).ok, true);
  // A coached cohost may be told anything.
  assert.equal(forRecipient(memory, deck, 'coached').ok, true);
});

test('the revision moves on a reveal, a sale and the end, and not on a bid', () => {
  const finished = events.filter((e) => e.type === 'game');
  let board: Record<string, unknown> = {};
  const game = withRevision({ state: () => board as unknown as GameState } as unknown as Game);
  const toState = (e: Record<string, unknown>) => {
    const lineups = e.lineups as Record<string, unknown[]>;
    return { format: 'blind-auction', phase: e.phase, itemNumber: e.itemNumber, players: { creator: { lineup: lineups.creator }, cohost: { lineup: lineups.cohost } }, unsold: [] };
  };
  const seen: number[] = [];
  let bids = 0;
  let moments = 0;
  let last = '';
  for (const e of finished) {
    board = toState(e);
    const moment = boardMoment(board as unknown as GameState);
    if (last && moment === last) bids += 1;
    else if (last) moments += 1;
    last = moment;
    seen.push(game.revision!());
  }
  assert.ok(bids > 10, 'the recording has many bids');
  assert.equal(seen.at(-1), moments, 'one step for each reveal, sale and the end, none for a bid');
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i]! >= seen[i - 1]!, 'it never goes back');
});
