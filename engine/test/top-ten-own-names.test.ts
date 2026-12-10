import assert from 'node:assert/strict';
import test from 'node:test';
import type { GameItem } from '@yapped/shared';
import { ownNames, sharedStart } from '../src/game/top-ten.js';
import { namesCard } from '../src/game/who-am-i.js';

// The Star Wars list of 2026-12-10: "Star Wars" said alone found A New Hope while the cohost said "not on
// the list", and "Star Wars: The Last Jedi" also found Return of the Jedi through its alias "Jedi".
const list: GameItem[] = [
  { id: 'tfa', name: 'Star Wars: The Force Awakens', aliases: ['The Force Awakens', 'Star Wars 7'] },
  { id: 'tlj', name: 'Star Wars: The Last Jedi', aliases: ['The Last Jedi', 'Last Jedi'] },
  { id: 'tros', name: 'Star Wars: The Rise of Skywalker', aliases: ['Rise of Skywalker'] },
  { id: 'anh', name: 'A New Hope', aliases: ['Star Wars', 'Episode 4'] },
  { id: 'rotj', name: 'Return of the Jedi', aliases: ['Jedi', 'Episode 6'] },
] as GameItem[];

test('a name inside another answer says nothing on its own; each card keeps its own names', () => {
  const own = ownNames(list);
  const found = (said: string) => own.filter((item) => namesCard(said, item)).map((item) => item.id);
  assert.deepEqual(found('Star Wars'), []);
  assert.deepEqual(found('I was going to say Star Wars: The Last Jedi'), ['tlj']);
  assert.deepEqual(found('Return of the Jedi'), ['rotj']);
  assert.deepEqual(found('Episode 4'), ['anh']);
  assert.deepEqual(found('A New Hope'), ['anh']);
  assert.deepEqual(found('Force Awakens'), ['tfa']);
  assert.deepEqual(found('The Force Awakens'), ['tfa']);
});

test('the start three names share is found, so the cohost waits for the rest', () => {
  assert.equal(sharedStart(list), 'Star Wars');
  assert.equal(sharedStart(list.slice(3)), '');
});

test('a clue never says the name: words, then first letters, then the first word, past the shared start', async () => {
  const { clueFor } = await import('../src/game/top-ten.js');
  const tros = list[2]!;
  assert.equal(clueFor(tros, 3, 1, 'Star Wars'), '#3: 4 words, starts with "T" (after "Star Wars")');
  assert.equal(clueFor(tros, 3, 2, 'Star Wars'), '#3: T__ R___ O_ S________');
  assert.equal(clueFor(tros, 3, 3, 'Star Wars'), '#3: T__ Rise O_ S________');
  const anh = list[3]!;
  assert.equal(clueFor(anh, 7, 1, 'Star Wars'), '#7: 3 words, starts with "A"');
  for (let level = 1; level <= 3; level++) assert.ok(!/Skywalker/i.test(clueFor(tros, 3, level, 'Star Wars')));
});
