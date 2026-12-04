import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGame, type GameTypes, type Outcome, type Rules, type Seat, type Session, type Setup } from '../src/index.js';

export const coreDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const repoDir = path.resolve(coreDir, '..');

export const TWO: Seat[] = [
  { id: 'creator', participant: 'joel', name: 'Joel' },
  { id: 'cohost', participant: 'gremlin', name: 'Gremlin' },
];

export const seatsOf = (n: number): Seat[] => Array.from({ length: n }, (_, i) => ({ id: `seat-${i + 1}`, participant: `person-${i + 1}` }));

/** A clock that only moves when a test moves it. */
export function testClock(start = Date.UTC(2026, 11, 4, 18, 0, 0)) {
  let now = start;
  return { now: () => now, wait: (ms: number) => (now += ms), at: (t: number) => (now = t) };
}

export function start<T extends GameTypes>(rules: Rules<T>, setup: Setup<T['deck'], T['options']>, clock = testClock()): { session: Session<T>; clock: ReturnType<typeof testClock> } {
  const started = startGame(rules, setup, clock.now);
  assert.ok(started.ok, started.ok ? '' : `${started.code}: ${started.reason}`);
  return { session: started.session, clock };
}

/** The command was taken; its events. */
export function ok<E extends { type: string }>(outcome: Outcome<E>): E[] {
  assert.ok(outcome.ok, outcome.ok ? '' : `refused ${outcome.code}: ${outcome.reason}`);
  return outcome.events;
}

/** The command was refused with this code, and nothing changed. */
export function refused<T extends GameTypes>(session: Session<T>, command: T['command'], code: string): string {
  const before = session.revision();
  const outcome = session.command(command);
  assert.equal(outcome.ok, false, `expected ${code}, but it was taken`);
  if (outcome.ok) return '';
  assert.equal(outcome.code, code, outcome.reason);
  assert.equal(session.revision(), before, 'a refusal changed the log');
  return outcome.reason;
}

export const fixture = <T>(name: string): T => JSON.parse(fs.readFileSync(path.join(coreDir, 'test', 'fixtures', name), 'utf8')) as T;

/** Every deck file in the repository's games/decks of a format. */
export function repoDecks(format: string): { file: string; deck: unknown }[] {
  const dir = path.join(repoDir, 'games', 'decks');
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => ({ file, deck: JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as { format?: string } }))
    .filter(({ deck }) => deck.format === format);
}
