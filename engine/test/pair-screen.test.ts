import assert from 'node:assert/strict';
import { test } from 'node:test';
import { factsOf, type PairNames, type PairRow, type PairWinner } from '../src/cohost/pair.js';
import type { PairRecord } from '../src/cohost/pair-store.js';
import { pairOnScreen, screenLineOf, showPairOnScreen } from '../src/show/pair-screen.js';
import { createProgram } from '../src/show/program.js';

/**
 * The pair on screen: one true line from the pair record on the live program page. On unless switched
 * off; made only from the record; kept up to date as the record changes; never a guess when the record
 * cannot be read. Everything here is fixtures: no session folder, no model.
 */

const NAMES: PairNames = { creator: 'Joel', cohost: 'Gremlin' };

function row(n: number, winner: PairWinner): PairRow {
  const at = new Date(Date.UTC(2026, 11, 1, 20, n)).toISOString();
  return { sessionId: `2026-12-01-20-${String(n).padStart(2, '0')}-00-abcdef`, at, deckId: `deck-${n}`, title: `Deck ${n}`, format: 'top-ten', winner, why: 'Fixture.' };
}

function record(winners: PairWinner[], more: { persona?: string; names?: PairNames } = {}): PairRecord {
  const names = more.names ?? NAMES;
  const rows = winners.map((winner, i) => row(i + 1, winner)).reverse();
  return { ...factsOf(rows, { names }), names, persona: more.persona ?? 'gremlin', updatedAt: null, skipped: [] };
}

/** A program that only keeps its pair line, and every line it was given. */
function fakeProgram() {
  const lines: (string | null)[] = [];
  return { lines, setPairLine: (text: string | null) => void lines.push(text) };
}

/** The store's subscription, by hand. */
function fakeStore() {
  const listeners = new Set<(record: PairRecord) => void>();
  return {
    subscribe: (listener: (record: PairRecord) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    write: (one: PairRecord) => {
      for (const listener of listeners) listener(one);
    },
    count: () => listeners.size,
  };
}

test('the line is on by default, and YAPPED_PAIR_ON_SCREEN=off or YAPPED_PAIR=off takes it off', () => {
  const read = (vars: Record<string, string>) => (name: string) => vars[name];
  assert.equal(pairOnScreen(read({})), true, 'on with nothing set');
  assert.equal(pairOnScreen(read({ YAPPED_PAIR_ON_SCREEN: 'on' })), true);
  assert.equal(pairOnScreen(read({ YAPPED_PAIR_ON_SCREEN: 'off' })), false);
  assert.equal(pairOnScreen(read({ YAPPED_PAIR_ON_SCREEN: 'OFF' })), false);
  assert.equal(pairOnScreen(read({ YAPPED_PAIR_ON_SCREEN: 'false' })), false);
  assert.equal(pairOnScreen(read({ YAPPED_PAIR: 'off' })), false, 'the record kept out of everything is kept off the page too');
  assert.equal(pairOnScreen(read({ YAPPED_PAIR: 'on', YAPPED_PAIR_ON_SCREEN: '' })), true);
});

test('the line says only what the record holds, and nothing when it holds no winner or no name', () => {
  assert.equal(screenLineOf(record(['creator', 'cohost', 'creator', 'creator'])), 'Joel leads 3-1');
  assert.equal(screenLineOf(record(['cohost', 'cohost', 'cohost'])), 'Gremlin is on a 3 game run');
  assert.equal(screenLineOf(record(['creator', 'cohost'])), 'Tied 1-1');
  assert.equal(screenLineOf(record(['creator'])), 'Joel leads 1-0', 'one game with a winner is enough for the screen');
  assert.equal(screenLineOf(record([])), null, 'no game: no line');
  assert.equal(screenLineOf(record(['none', 'none'])), null, 'games nobody won: no line');
  assert.equal(screenLineOf(record(['creator', 'creator'], { names: { creator: '', cohost: 'Gremlin' } })), null, 'no name for Joel: no line');
  assert.equal(screenLineOf(null), null);
  for (const winners of [['creator'], ['cohost', 'creator', 'cohost'], ['cohost', 'cohost', 'cohost', 'cohost', 'cohost', 'cohost']] as PairWinner[][]) {
    assert.ok(screenLineOf(record(winners))!.length <= 40, 'one small line');
  }
});

test('switched on, the page gets the line at once and again whenever the record is written', async () => {
  const program = fakeProgram();
  const store = fakeStore();
  let looks = 0;
  const screen = showPairOnScreen({
    program,
    on: true,
    persona: async () => 'gremlin',
    facts: async (persona) => {
      looks += 1;
      assert.equal(persona, 'gremlin');
      return record(['creator', 'cohost', 'cohost']);
    },
    subscribe: store.subscribe,
    everyMs: 0,
  });
  await screen.ready;
  assert.deepEqual(program.lines, ['Gremlin leads 2-1']);
  assert.equal(looks, 1);
  // A game is recorded and the record written: the page follows.
  store.write(record(['creator', 'cohost', 'cohost', 'creator']));
  assert.deepEqual(program.lines.at(-1), 'Tied 2-2');
  // Another cohost's record says nothing about this one.
  store.write(record(['cohost', 'cohost', 'cohost', 'cohost'], { persona: 'other' }));
  assert.equal(program.lines.length, 2);
  // A ruling takes the only winner away: the line comes down.
  store.write(record(['none']));
  assert.equal(program.lines.at(-1), null);
  screen.stop();
  assert.equal(store.count(), 0, 'stopped: no longer listening');
  store.write(record(['creator']));
  assert.equal(program.lines.length, 3);
});

test('it looks again on its own while the engine runs, so a game recorded since shows up', async () => {
  const program = fakeProgram();
  let winners: PairWinner[] = ['creator'];
  const screen = showPairOnScreen({ program, on: true, persona: async () => 'gremlin', facts: async () => record(winners), subscribe: fakeStore().subscribe, everyMs: 10 });
  await screen.ready;
  winners = ['creator', 'creator'];
  const until = Date.now() + 2000;
  while (program.lines.at(-1) !== 'Joel leads 2-0' && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 5));
  screen.stop();
  assert.equal(program.lines.at(-1), 'Joel leads 2-0');
  assert.equal(program.lines[0], 'Joel leads 1-0');
});

test('switched off, the line comes down and the record is never read', async () => {
  const program = fakeProgram();
  const store = fakeStore();
  let looks = 0;
  const screen = showPairOnScreen({
    program,
    on: false,
    persona: async () => 'gremlin',
    facts: async () => {
      looks += 1;
      return record(['creator']);
    },
    subscribe: store.subscribe,
  });
  await screen.ready;
  assert.deepEqual(program.lines, [null]);
  assert.equal(looks, 0);
  assert.equal(store.count(), 0);
  store.write(record(['creator', 'creator']));
  assert.deepEqual(program.lines, [null]);
  screen.stop();
});

test('a record that cannot be read leaves the last true line up and says so once, until a look works again', async () => {
  const program = fakeProgram();
  const warned: string[] = [];
  let broken = false;
  const screen = showPairOnScreen({
    program,
    on: true,
    persona: async () => 'gremlin',
    facts: async () => {
      if (broken) throw new Error('the pair file is not readable');
      return record(['cohost']);
    },
    subscribe: fakeStore().subscribe,
    everyMs: 5,
    warn: (line) => void warned.push(line),
  });
  await screen.ready;
  broken = true;
  const until = Date.now() + 2000;
  while (warned.length === 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(program.lines, ['Gremlin leads 1-0'], 'nothing new was put up, and nothing taken down');
  assert.equal(warned.length, 1, 'written down once, not every look');
  assert.match(warned[0]!, /could not be read/);
  broken = false;
  const back = Date.now() + 2000;
  while (program.lines.length < 2 && Date.now() < back) await new Promise((resolve) => setTimeout(resolve, 5));
  screen.stop();
  assert.equal(program.lines.at(-1), 'Gremlin leads 1-0');
});

test('no cohost to read a record for: no line, and the engine carries on', async () => {
  const program = fakeProgram();
  const warned: string[] = [];
  const screen = showPairOnScreen({
    program,
    on: true,
    persona: async () => {
      throw new Error("There is no cohost called 'gremlin'.");
    },
    subscribe: fakeStore().subscribe,
    everyMs: 0,
    warn: (line) => void warned.push(line),
  });
  await screen.ready;
  screen.stop();
  assert.deepEqual(program.lines, []);
  assert.equal(warned.length, 1);
});

test('the real program carries the line to the page, and takes it down again', async () => {
  const program = createProgram();
  const store = fakeStore();
  const screen = showPairOnScreen({ program, on: true, persona: async () => 'gremlin', facts: async () => record(['cohost', 'cohost', 'creator']), subscribe: store.subscribe, everyMs: 0 });
  await screen.ready;
  assert.equal(program.snapshot().pairLine, 'Gremlin leads 2-1');
  store.write(record([]));
  assert.equal(program.snapshot().pairLine, null);
  screen.stop();
});
