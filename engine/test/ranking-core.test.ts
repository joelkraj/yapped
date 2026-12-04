/**
 * The studio's blind ranking on the portable core's rules (game/ranking-table.ts), and the record it
 * keeps (game/game-record.ts). What is checked is what could go wrong in moving the rules out: the
 * studio's board and the rules' disagreeing, a rank arriving by voice, tap or the cohost's call being
 * treated differently, a refusal changing something, the luck moving so a test or a replay deals
 * another game, a hand-placed rank for the cohost going unspoken, and a recording, old or new, that can
 * no longer be read back.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { blindRanking, createRng, EventLogError, fromJsonl, replay, toJsonl, type RankingCreated } from '@yapped/game-core';
import type { ProductionPolicy, RankingDeck, RankingState } from '@yapped/shared';
import { createBlindRanking } from '../src/game/blind-ranking.js';
import { gameLogsIn, readRankingRecord } from '../src/game/game-record.js';
import type { Game, GameOptions, Set } from '../src/game/game.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASKETBALL = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'ranking-basketball-2026-11-19.json'), 'utf8')) as { deck: RankingDeck; entries: Record<string, unknown>[] };

const deckOf = (count: number, slots = 5, must?: string[]): RankingDeck => ({
  id: 'test-things',
  title: 'Blind ranking: test things',
  format: 'blind-ranking',
  topic: 'test things, best to worst',
  slots,
  ...(must ? { must } : {}),
  items: Array.from({ length: count }, (_, i) => ({ id: `thing-${i + 1}`, name: `Thing ${i + 1}`, blurb: `the ${i + 1}th thing`, aliases: [`T${i + 1}`] })),
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Its own order of the things, from best: what a writer of the cohost's wants would hand back. */
const wantsWriter = (deck: RankingDeck, seed: string): Set['think'] => {
  const rng = createRng(`wants-${seed}`);
  return async (system) => (/how much THIS player wants/.test(system) ? deck.items.map((item) => `${item.name} | ${1 + rng.int(10)} | a reason of its own`).join('\n') : null);
};

/**
 * A blind ranking on a set that keeps what the live session keeps: a snapshot each time the board is
 * published and every entry the game records, in order. Its clock and its dice are the test's.
 */
function studio(deck: RankingDeck, options: GameOptions = {}, think?: Set['think']) {
  let now = Date.UTC(2026, 11, 4, 20, 0, 0);
  const kept: Record<string, unknown>[] = [];
  const cues: { text: string; respond: boolean }[] = [];
  const said: string[] = [];
  const lines = ['Ready to lose?'];
  let game: Game | null = null;
  const set: Set = {
    announce: (text) => void said.push(text),
    read: () => 0,
    sound: () => undefined,
    cue: (text, respond) => void cues.push({ text, respond: !!respond }),
    publish: () => void kept.push({ type: 'game', ...game!.logEntry() }),
    record: (entry) => void kept.push(entry),
    recentLines: () => lines,
    interject: () => undefined,
    creatorTalkingFor: () => 0,
    quietFor: () => 60_000,
    pace: () => 1,
    judgeBid: async () => null,
    ...(think ? { think } : {}),
  };
  game = createBlindRanking(deck, set, [], { dice: createRng('dice').next, now: () => now, ...options });
  return {
    game,
    kept,
    cues,
    said,
    lines,
    now: () => now,
    wait: (ms: number) => void (now += ms),
    state: () => game!.state() as RankingState,
    events: () => kept.filter((entry) => entry.type === 'game-event').map((entry) => entry.event as { type: string; seat?: string; rank?: number; item?: string; at: number }),
  };
}
type Studio = ReturnType<typeof studio>;

/** The board the record adds up to is the board the studio shows, rank for rank, and the game counts its revisions as the rules do. */
function agree(table: Studio, why: string) {
  const record = readRankingRecord(table.kept);
  assert.equal(record.version, 1);
  const shown = table.game.logEntry() as { phase: string; itemNumber: number; placed: Record<string, number | null>; boards: Record<string, (string | null)[]> };
  const names = (seat: string) => record.state.boards[seat]!.map((id) => (id === null ? null : record.state.items.find((item) => item.id === id)!.name));
  assert.deepEqual({ creator: names('creator'), cohost: names('cohost') }, shown.boards, why);
  assert.deepEqual({ creator: record.state.placed.creator, cohost: record.state.placed.cohost }, shown.placed, why);
  assert.equal(record.state.phase, shown.phase, why);
  assert.equal(record.state.index + 1, shown.itemNumber, why);
  assert.equal(table.game.revision?.(), record.events.length - 1, why);
}

test('whichever way the moves come in, the record replays to the board the studio shows, at every step', async () => {
  let refused = 0;
  let undone = 0;
  let unsealed = 0;
  for (let n = 0; n < 24; n++) {
    const seed = `walk-${n}`;
    const deck = deckOf(7, 3 + (n % 4), n % 3 === 0 ? ['thing-7'] : undefined);
    const table = studio(deck, { dice: createRng(seed).next, moveFirst: n % 2 === 0 }, n % 2 ? wantsWriter(deck, seed) : undefined);
    await flush();
    await flush();
    table.game.start();
    const rng = createRng(`moves-${seed}`);
    const slots = deck.slots!;
    const rank = () => 1 + rng.int(slots + 1); // now and then one that is not on the board
    for (let step = 0; step < 90 && table.state().phase !== 'finished'; step++) {
      const before = table.events().length;
      const sealedBefore = table.state().sealed === true;
      const move = rng.int(12);
      const r = rank();
      const what = ['said', 'tapped', 'called', 'heard', 'undo', 'undo-cohost', 'tapped-cohost', 'retract', 'settle', 'next', 'wait', 'wait'][move]!;
      if (what === 'said') table.game.onCreatorSaid(['', 'Put it at ', 'Number '][rng.int(3)] + `${r}.`, table.now());
      else if (what === 'tapped') table.game.onAction({ kind: 'place', rank: r });
      else if (what === 'called') table.game.onCohostMove('place_item', { rank: r });
      else if (what === 'heard') table.game.onCohostMove('creator_placed', { rank: r });
      else if (what === 'undo') table.game.onAction({ kind: 'undo' });
      else if (what === 'undo-cohost') table.game.onAction({ kind: 'undo', by: 'cohost' });
      else if (what === 'tapped-cohost') table.game.onAction({ kind: 'place', rank: r, by: 'cohost' });
      else if (what === 'retract') table.game.retract?.();
      else if (what === 'settle') table.game.settle?.();
      else if (what === 'next') table.game.onAction({ kind: 'next' });
      else {
        table.wait(rng.int(40_000));
        table.game.tick();
      }
      const made = table.events().slice(before);
      if (made.length === 0 && /said|tapped|called|heard/.test(what)) refused += 1;
      undone += made.filter((event) => event.type === 'withdrawn').length;
      if (sealedBefore && made.some((event) => event.type === 'placed' && event.seat === 'cohost')) unsealed += 1;
      agree(table, `${seed} step ${step} (${what} ${r})`);
    }
    for (let guard = 0; guard < 40 && table.state().phase !== 'finished'; guard++) {
      table.game.onAction({ kind: 'next' });
      agree(table, `${seed} closing`);
    }
    const end = readRankingRecord(table.kept).state;
    assert.equal(end.phase, 'finished', seed);
    // Every dealt thing went somewhere on both boards, once.
    for (const seat of ['creator', 'cohost']) assert.deepEqual([...end.boards[seat]!].sort(), end.items.map((item) => item.id).sort(), `${seed} ${seat}`);
  }
  // The walk went where it was meant to: refusals, take-backs and sealed ranks opening.
  assert.ok(refused > 20, `refused ${refused}`);
  assert.ok(undone > 10, `undone ${undone}`);
  assert.ok(unsealed > 2, `unsealed ${unsealed}`);
});

test('a rank said, tapped, or heard and reported by the cohost is one and the same move', () => {
  const play = (how: 'said' | 'tapped' | 'heard') => {
    const table = studio(deckOf(6));
    table.game.start();
    table.wait(20_000);
    table.game.tick();
    if (how === 'said') table.game.onCreatorSaid('Number two.', table.now());
    else if (how === 'tapped') table.game.onAction({ kind: 'place', rank: 2 });
    else table.game.onCohostMove('creator_placed', { rank: 2 });
    return table.events();
  };
  const said = play('said');
  assert.deepEqual(said.map((event) => event.type), ['created', 'revealed', 'placed']);
  assert.deepEqual({ ...said[2], at: 0 }, { type: 'placed', seat: 'creator', rank: 2, item: said[1]!.item, v: 1, seq: 2, at: 0 });
  assert.deepEqual(play('tapped'), said);
  assert.deepEqual(play('heard'), said);
});

test('a move the rules refuse is announced with the reason the studio has always given, and nothing is recorded', () => {
  const table = studio(deckOf(6));
  table.game.start();
  table.wait(20_000);
  table.game.tick();
  table.game.onAction({ kind: 'place', rank: 2 });
  table.game.onCohostMove('place_item', { rank: 4 });
  const first = table.state().current!.name;
  table.wait(30_000);
  table.game.tick();
  assert.equal(table.state().phase, 'placing');
  const count = table.events().length;
  table.game.onAction({ kind: 'place', rank: 2 });
  assert.equal(table.said.at(-1), `Rank 2 already has ${first} in it. Open ranks: 1, 3, 4, 5.`);
  table.game.onAction({ kind: 'place', rank: 9 });
  assert.equal(table.said.at(-1), 'A rank is a whole number from 1 to 5.');
  const called = table.game.onCohostMove('place_item', { rank: 4 }) as { ok: boolean; reason?: string };
  assert.deepEqual(called, { ok: false, reason: `Rank 4 already has ${first} in it. Open ranks: 1, 2, 3, 5.` });
  assert.equal(table.events().length, count);
  agree(table, 'after the refusals');
});

test('handed a dice and a clock, the studio deals and plays the same game again; its own shuffle is recorded as one', () => {
  const run = (seed: string) => {
    const table = studio(deckOf(9, 5, ['thing-9']), { dice: createRng(seed).next });
    table.game.start();
    for (let i = 0; i < 5; i++) {
      table.wait(20_000);
      table.game.tick();
      table.game.onAction({ kind: 'place', rank: 5 - i });
      table.game.onCohostMove('place_item', { rank: i + 1 });
    }
    table.wait(30_000);
    table.game.tick();
    return table;
  };
  const a = run('same');
  const b = run('same');
  assert.equal(toJsonl(a.events() as never), toJsonl(b.events() as never));
  assert.equal(readRankingRecord(a.kept).state.phase, 'finished');
  const created = a.events()[0] as unknown as RankingCreated;
  assert.equal(created.order.source, 'shuffle');
  assert.deepEqual(created.order.ids, created.items.map((item) => item.id));
  // The must-have came late, as it always has.
  assert.ok(created.order.ids.indexOf('thing-9') >= 3);
  const orders = new Set(Array.from({ length: 12 }, (_, i) => (run(`seed-${i}`).events()[0] as unknown as RankingCreated).order.ids.join()));
  assert.ok(orders.size >= 8, `12 dice dealt ${orders.size} orders`);
});

test('a replayed order is recorded as a replay, and one committed by a producer as curated, with when', () => {
  const order = ['thing-4', 'thing-2', 'thing-6', 'thing-1', 'thing-3'];
  const replayed = studio(deckOf(6), { order });
  replayed.game.start();
  const deal = replayed.events()[0] as unknown as RankingCreated;
  assert.deepEqual(deal.order, { source: 'replay', ids: order, seed: deal.seed });
  const policy: ProductionPolicy = { v: 1, preset: 'produced-challenge', knowledge: { creator: 'blind', cohost: 'blind' }, reveal: 'curated', performance: 'improvised', cues: { on: true, minIntervalMs: 45_000, expireMs: 15_000 }, participation: 'active' };
  const curated = studio(deckOf(6), { order, production: { policy, order: { source: 'curated', ids: order, committedAt: '2026-12-04T19:00:00.000Z' } } });
  curated.game.start();
  const created = curated.events()[0] as unknown as RankingCreated;
  assert.equal(created.order.source, 'curated');
  assert.equal(created.order.committedAt, '2026-12-04T19:00:00.000Z');
  assert.deepEqual(created.items.map((item) => item.id), order);
  // Said to be curated with no order handed over, the deal is the studio's shuffle, and the record says so.
  const claimed = studio(deckOf(6), { production: { policy, order: { source: 'curated', ids: order } } });
  claimed.game.start();
  assert.equal((claimed.events()[0] as unknown as RankingCreated).order.source, 'shuffle');
});

test('an order dealt from a seed by the production is recorded as seeded, with its seed', () => {
  const order = ['thing-3', 'thing-1', 'thing-5', 'thing-2', 'thing-4'];
  const policy: ProductionPolicy = { v: 1, preset: 'produced-challenge', knowledge: { creator: 'blind', cohost: 'blind' }, reveal: 'seeded', performance: 'improvised', cues: { on: true, minIntervalMs: 45_000, expireMs: 15_000 }, participation: 'active' };
  const seeded = studio(deckOf(6), { order, production: { policy, order: { source: 'seeded', ids: order, seed: 'deck@seed-7' } } });
  seeded.game.start();
  const created = seeded.events()[0] as unknown as RankingCreated;
  assert.equal(created.order.source, 'seeded');
  assert.equal(created.order.seed, 'deck@seed-7');
});

test('with no dice handed in, the deal draws from Math.random exactly where it always did', () => {
  // The dealing that was in blind-ranking.ts and blind-auction.ts until 2026-12-04, word for word.
  const oldShuffle = <T,>(items: T[]): T[] => {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };
  const oldDealt = <T extends { id: string }>(items: T[], order?: string[]): T[] => {
    const first = (order ?? []).filter((id, at, all) => all.indexOf(id) === at).map((id) => items.find((item) => item.id === id)).filter((item): item is T => !!item);
    return [...first, ...oldShuffle(items.filter((item) => !first.includes(item)))];
  };
  const oldWithMust = <T extends { id: string }>(list: T[], count: number, must: string[] = [], late = false): T[] => {
    const head = list.slice(0, count);
    for (const id of must) {
      const item = list.find((entry) => entry.id === id);
      if (!item) continue;
      const at = head.indexOf(item);
      const free = head.map((entry, i) => (must.includes(entry.id) ? -1 : i)).filter((i) => i >= 0 && (!late || i >= count - 2));
      if (at >= 0 && (!late || at >= count - 2)) continue;
      if (!free.length) continue;
      const spot = free[Math.floor(Math.random() * free.length)]!;
      if (at >= 0) [head[at], head[spot]] = [head[spot]!, head[at]!];
      else head[spot] = item;
    }
    return head;
  };
  const real = Math.random;
  const realNow = Date.now;
  try {
    for (let n = 0; n < 30; n++) {
      const deck = deckOf(10, 5, n % 2 ? ['thing-10', 'thing-1'] : undefined);
      const rolls = createRng(`rolls-${n}`);
      let drawn = 0;
      Math.random = () => (drawn++, rolls.next());
      const expected = oldWithMust(oldDealt(deck.items), 5, deck.must, true).map((item) => item.id);
      const oldDraws = drawn;
      const again = createRng(`rolls-${n}`);
      drawn = 0;
      Math.random = () => (drawn++, again.next());
      Date.now = () => Date.UTC(2026, 11, 4, 21, 0, 0);
      const kept: Record<string, unknown>[] = [];
      const game = createBlindRanking(deck, { announce: () => undefined, read: () => 0, sound: () => undefined, cue: () => undefined, publish: () => undefined, record: (entry) => void kept.push(entry), recentLines: () => [], interject: () => undefined, creatorTalkingFor: () => 0, quietFor: () => 0, pace: () => 1, judgeBid: async () => null });
      assert.equal(drawn, oldDraws, `deck ${n}: the deal drew ${drawn} times where it drew ${oldDraws}`);
      game.start();
      // The opening line's subject and shape: two more, as before.
      assert.equal(drawn, oldDraws + 2);
      const created = (kept[0] as { event: RankingCreated }).event;
      assert.deepEqual(created.order.ids, expected, `deck ${n}`);
      // And the clock it was not handed is the machine's.
      assert.equal(created.at, Date.UTC(2026, 11, 4, 21, 0, 0));
    }
  } finally {
    Math.random = real;
    Date.now = realNow;
  }
});

test('a rank tapped in for the cohost goes on its board and it is asked to say it; a sealed one cannot be overruled; a tap takes either back', async () => {
  const deck = deckOf(5, 5);
  const table = studio(deck, { order: deck.items.map((item) => item.id) });
  table.game.start();
  table.wait(20_000);
  table.game.tick();
  const item = table.state().current!.name;
  table.game.onAction({ kind: 'place', rank: 3, by: 'cohost' });
  assert.deepEqual(table.state().placed, { creator: null, cohost: 3 });
  assert.equal(table.cues.at(-1)!.respond, true);
  assert.match(table.cues.at(-1)!.text, new RegExp(`You locked ${item} in at 3 but did not say so`));
  // There is no line of its own behind it, so no lost line can take it back.
  assert.equal(table.game.retract?.(), null);
  assert.equal(table.state().placed.cohost, 3);
  // Taken back by a tap: off its board, and it is told.
  table.game.onAction({ kind: 'undo', by: 'cohost' });
  assert.deepEqual(table.state().placed, { creator: null, cohost: null });
  assert.ok(table.state().boards.cohost.every((slot) => slot === null));
  assert.match(table.cues.at(-1)!.text, new RegExp(`Correction: your rank for ${item} is off your board`));
  assert.deepEqual(table.events().slice(-2).map((event) => [event.type, event.seat, event.rank]), [['placed', 'cohost', 3], ['withdrawn', 'cohost', 3]]);
  agree(table, 'after the cohost tap and its undo');

  // With its own order written, its rank for an item the creator commits first is sealed when the item is read.
  const sealedDeck = deckOf(3, 3);
  const think: Set['think'] = async (system) => (/how much THIS player wants/.test(system) ? 'Thing 3 | 9 | the best\nThing 1 | 6 | fine\nThing 2 | 2 | no use' : null);
  const sealed = studio(sealedDeck, { order: ['thing-1', 'thing-2', 'thing-3'] }, think);
  await flush();
  await flush();
  sealed.game.start();
  sealed.wait(20_000);
  sealed.game.tick();
  assert.equal(sealed.state().sealed, true);
  const count = sealed.events().length;
  sealed.game.onAction({ kind: 'place', rank: 1, by: 'cohost' });
  assert.match(sealed.said.at(-1)!, /The cohost's rank for Thing 1 is in already, sealed/);
  assert.equal(sealed.events().length, count);
  // The creator's tap opens the seal: both ranks go in, the creator's first.
  sealed.game.onAction({ kind: 'place', rank: 3 });
  assert.deepEqual(sealed.events().slice(count).map((event) => [event.type, event.seat, event.rank]), [['placed', 'creator', 3], ['placed', 'cohost', 2]]);
  agree(sealed, 'after the seal opened');
});

test('nothing is recorded before the game starts; then the deal comes first, and the record replays outside the studio', () => {
  const table = studio(deckOf(6, 4));
  assert.deepEqual(table.kept, []);
  table.game.start();
  assert.deepEqual(table.kept.map((entry) => entry.type), ['game-event', 'game']);
  for (let i = 0; i < 4; i++) {
    table.wait(20_000);
    table.game.tick();
    table.game.onCreatorSaid(`Number ${i + 1}.`, table.now());
    table.game.onCohostMove('place_item', { rank: 4 - i });
  }
  table.wait(30_000);
  table.game.tick();
  // Written out the way events/session.jsonl has them (a time on the session clock and the connection's count around each), and read back.
  const lines = table.kept.map((entry, i) => JSON.stringify({ t: i / 10, ...entry, seq: i + 1 })).join('\n');
  const read = lines.split('\n').map((line) => JSON.parse(line) as unknown);
  const [log] = gameLogsIn(read);
  assert.equal(log!.format, 'blind-ranking');
  // The rules' own reader takes the events as they are: versioned, numbered from 0, and nothing of the studio in them.
  const rebuilt = replay(blindRanking, fromJsonl(toJsonl(log!.events)) as never);
  assert.equal(rebuilt.phase, 'finished');
  const names = (seat: string) => rebuilt.boards[seat]!.map((id) => rebuilt.items.find((item) => item.id === id)!.name);
  const shown = table.game.logEntry() as { boards: Record<string, string[]> };
  assert.deepEqual({ creator: names('creator'), cohost: names('cohost') }, shown.boards);
});

test('the recorded basketball ranking (2026-11-19, snapshots only) is read as version 0, and the same moves today read the same as version 1', () => {
  const epoch = Date.UTC(2026, 10, 19, 3, 35, 0);
  const old = readRankingRecord(BASKETBALL.entries, BASKETBALL.deck, epoch);
  assert.equal(old.version, 0);
  const snapshots = BASKETBALL.entries.filter((entry) => entry.type === 'game') as { t: number; itemNumber: number; item?: string; placed: Record<'creator' | 'cohost', number | null>; boards: Record<string, (string | null)[]> }[];
  const last = snapshots.at(-1)!;
  const names = (state: typeof old.state, seat: string) => state.boards[seat]!.map((id) => (id === null ? null : state.items.find((item) => item.id === id)!.name));
  assert.deepEqual({ creator: names(old.state, 'creator'), cohost: names(old.state, 'cohost') }, last.boards);
  assert.equal(old.state.order.source, 'replay');

  // The same game played on today's studio, move for move at the recorded times: the cohost's calls by
  // its tool, the creator's ranks by voice, the next item when it was read.
  const idOf = (name: string) => BASKETBALL.deck.items.find((item) => item.name === name)!.id;
  const order = [...new Set(snapshots.flatMap((snap) => (snap.item ? [idOf(snap.item)] : [])))];
  const today = studio(BASKETBALL.deck, { order });
  today.wait(epoch - today.now());
  today.game.start();
  let previous = snapshots[0]!;
  for (const snap of snapshots.slice(1)) {
    today.wait(epoch + snap.t * 1000 - today.now());
    if (snap.itemNumber !== previous.itemNumber) today.game.onAction({ kind: 'next' });
    if (snap.placed.creator !== null && today.state().placed.creator === null) today.game.onCreatorSaid(`Number ${snap.placed.creator}.`, today.now());
    if (snap.placed.cohost !== null && today.state().placed.cohost === null) today.game.onCohostMove('place_item', { rank: snap.placed.cohost });
    previous = snap;
  }
  const now = readRankingRecord(today.kept);
  assert.equal(now.version, 1);
  const moves = (events: typeof old.events) => events.slice(1).map((event) => ({ ...event, v: 1 }));
  assert.deepEqual(moves(now.events), moves(old.events));
  assert.deepEqual({ creator: names(now.state, 'creator'), cohost: names(now.state, 'cohost') }, last.boards);
});

test('a record is read exactly or refused with the reason: a newer version, a game cut short of its deal, a board that does not follow', () => {
  const code = (fn: () => unknown) => {
    try {
      fn();
      return 'read';
    } catch (err) {
      assert.ok(err instanceof EventLogError, String(err));
      return err.code;
    }
  };
  const table = studio(deckOf(6, 4));
  table.game.start();
  table.wait(20_000);
  table.game.tick();
  table.game.onAction({ kind: 'place', rank: 2 });
  assert.equal(code(() => readRankingRecord(table.kept)), 'read');
  // A version this code does not know.
  const newer = table.kept.map((entry) => (entry.type === 'game-event' && (entry.event as { seq: number }).seq === 2 ? { ...entry, event: { ...(entry.event as object), v: 2 } } : entry));
  assert.equal(code(() => readRankingRecord(newer)), 'unsupported-version');
  // A lost line in the middle.
  const gap = table.kept.filter((entry) => !(entry.type === 'game-event' && (entry.event as { seq: number }).seq === 1));
  assert.equal(code(() => readRankingRecord(gap)), 'out-of-order');
  // No game in it at all, and a version-0 record with no deck to read it by.
  assert.equal(code(() => readRankingRecord([{ type: 'reader', text: 'First up: Thing 1.' }])), 'not-a-game');
  assert.equal(code(() => readRankingRecord(BASKETBALL.entries)), 'not-a-game');
  // A version-0 game stopped before its last item was named: the rest of its order was never written down.
  const cut = BASKETBALL.entries.filter((entry) => !(entry.type === 'game' && (entry.itemNumber as number) >= 4));
  assert.equal(code(() => readRankingRecord(cut, BASKETBALL.deck)), 'incomplete');
  // A snapshot whose board the moves before it cannot make.
  const forged = BASKETBALL.entries.map((entry) => (entry.type === 'game' && entry.t === 39.96 ? { ...entry, boards: { ...(entry.boards as object), cohost: ['Michael Jordan', 'LeBron James', null, null, 'Allen Iverson'] } } : entry));
  assert.equal(code(() => readRankingRecord(forged, BASKETBALL.deck)), 'bad-line');
});
