import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WhoAmIDeck } from '@yapped/shared';
import { TABLE_WRITER, answerKnown, readTable, ruledOutBy, splitters, tableAsk, tableFor, tellers } from '../src/game/who-table.js';

const names = ['Thor', 'Hulk', 'Loki', 'Groot', 'Rocket Raccoon', 'Storm', 'Venom', 'The Wasp'];
const deck = (id: string): WhoAmIDeck => ({
  id,
  title: 'Guess your hero',
  format: 'who-am-i',
  noun: 'hero',
  openers: ['Am I a guy?', 'Do I fly?', 'Am I a villain?', 'Am I green?'],
  items: names.map((name) => ({ id: name.toLowerCase().replace(/\W+/g, '-'), name, ...(name === 'Hulk' ? { blurb: 'Green, huge, angry.', aliases: ['Bruce Banner'] } : {}) })),
});
//                      guy fly villain green
const written = ['Thor: ynnn', 'Hulk: ynny', 'Loki: ynyy', 'Groot: knnn', 'Rocket Raccoon: ynnn', 'Storm: nynn', 'Venom: ynyn', 'The Wasp: nynn'];
const byName = (theDeck: WhoAmIDeck, ...which: string[]) => theDeck.items.filter((item) => which.includes(item.name));

test('the careful model is asked once for every name against every question, and told that a kind of costs nothing', () => {
  const asked = tableAsk(deck('ask'));
  assert.match(asked, /^The cards are heros\.\nQuestions:\n1\. Am I a guy\?\n2\. Do I fly\?\n3\. Am I a villain\?\n4\. Am I green\?\nNames/);
  // What the deck says of a name goes with it, marked as not part of the name.
  assert.match(asked, /\nHulk \[Green, huge, angry\.\]\n/);
  assert.match(asked, /\nThe Wasp$/);
  assert.match(TABLE_WRITER, /a wrong y or n loses the game, and a k costs nothing/);
});

test('a reply is read a name a line: letters grouped or not, a bullet in front, an alias or a missing "the" for the name', () => {
  const theDeck = deck('read');
  const table = readTable(['Here is the table:', '- Thor: yn nn', '2. Bruce Banner [Green, huge, angry.]: Y N N Y', 'Loki: ynyy', 'Groot: knnn', 'Rocket Raccoon: ynnn', 'Storm: nynn', 'Venom: ynyn', 'Wasp: nynn'].join('\n'), theDeck)!;
  assert.deepEqual(table.questions, theDeck.openers);
  assert.equal(table.cells.size, 8);
  assert.equal(table.cells.get('thor'), 'ynnn');
  assert.equal(table.cells.get('hulk'), 'ynny');
  assert.equal(table.cells.get('the-wasp'), 'nynn');
});

test('a line whose letters do not number the questions is dropped whole, and too few names is no table', () => {
  const theDeck = deck('short');
  // One letter short, one letter that is not an answer: neither name is in the table, and neither is ever ruled out by it.
  const table = readTable([...written.slice(0, 6), 'Venom: yny', 'The Wasp: nyxn'].join('\n'), theDeck)!;
  assert.equal(table.cells.size, 6);
  assert.deepEqual(ruledOutBy(table, 'Do I fly?', 'yes', theDeck.items).map((item) => item.name), ['Thor', 'Hulk', 'Loki', 'Groot', 'Rocket Raccoon']);
  // Fewer than six names in ten, a reply that is not a table, or a deck with no questions to ask.
  assert.equal(readTable(written.slice(0, 4).join('\n'), theDeck), null);
  assert.equal(readTable('I cannot help with that.', theDeck), null);
  assert.equal(readTable(null, theDeck), null);
  assert.equal(readTable(written.join('\n'), { ...theDeck, openers: [] }), null);
});

test('an answer rules out the names that say the opposite: a kind of rules nothing out, either way', () => {
  const theDeck = deck('rule');
  const table = readTable(written.join('\n'), theDeck)!;
  const out = (question: string, answer: 'yes' | 'no' | 'kind of', left = theDeck.items) => ruledOutBy(table, question, answer, left)?.map((item) => item.name);
  assert.deepEqual(out('Am I green?', 'yes'), ['Thor', 'Groot', 'Rocket Raccoon', 'Storm', 'Venom', 'The Wasp']);
  assert.deepEqual(out('Am I green?', 'no'), ['Hulk', 'Loki']);
  // Groot is a kind of on "a guy": neither answer rules it out. A hedge from the creator rules out nobody.
  assert.deepEqual(out('Am I a guy?', 'no'), ['Thor', 'Hulk', 'Loki', 'Rocket Raccoon', 'Venom']);
  assert.deepEqual(out('Am I a guy?', 'yes'), ['Storm', 'The Wasp']);
  assert.deepEqual(out('Am I a guy?', 'kind of'), []);
  // Only of the names still possible, and the question however it was worded.
  assert.deepEqual(out('So, am I actually green?', 'no', byName(theDeck, 'Hulk', 'Thor')), ['Hulk']);
  // A question the table does not have.
  assert.equal(out('Do I have a hammer?', 'yes'), undefined);
});

test('the question asked is one that splits what is left most evenly, and none is offered when none tells them apart', () => {
  const theDeck = deck('split');
  const table = readTable(written.join('\n'), theDeck)!;
  // Eight names, and every question takes two of them from the rest: any of the four will do.
  assert.deepEqual(splitters(table, theDeck.items, []), ['Am I a guy?', 'Do I fly?', 'Am I a villain?', 'Am I green?']);
  assert.deepEqual(splitters(table, theDeck.items, ['Do I fly?', 'am i a guy']), ['Am I a villain?', 'Am I green?']);
  // Three left: only the best splitter.
  assert.deepEqual(splitters(table, byName(theDeck, 'Hulk', 'Loki', 'Groot'), []), ['Am I a villain?', 'Am I green?']);
  assert.deepEqual(splitters(table, byName(theDeck, 'Hulk', 'Loki'), []), ['Am I a villain?']);
  // Thor and Rocket Raccoon answer everything alike, and a kind of splits nothing.
  assert.deepEqual(splitters(table, byName(theDeck, 'Thor', 'Rocket Raccoon'), []), []);
  assert.deepEqual(splitters(table, byName(theDeck, 'Thor', 'Groot'), []), []);
});

test('when nothing splits them, a question whose answer could still rule a name out is worth asking, and one they all answer alike is not', () => {
  const theDeck = deck('tell');
  const table = readTable(written.join('\n'), theDeck)!;
  // Thor is a guy and Groot is a kind of: a no would rule Thor out. To the other three they answer alike.
  const pair = byName(theDeck, 'Thor', 'Groot');
  assert.deepEqual(tellers(table, pair, []), ['Am I a guy?']);
  assert.deepEqual(tellers(table, pair, ['Am I a guy?']), []);
  assert.equal(answerKnown(table, 'Do I fly?', pair), true);
  assert.equal(answerKnown(table, 'Am I a guy?', pair), false);
  assert.equal(answerKnown(table, 'Am I a guy?', byName(theDeck, 'Groot')), false); // a kind of is not known
  assert.equal(answerKnown(table, 'Do I have a hammer?', pair), false); // nor is a question the table does not have
  // The more plain answers among the names left, the more a question can tell: those come first.
  const three = byName(theDeck, 'Thor', 'Rocket Raccoon', 'Groot');
  assert.deepEqual(tellers(table, three, []), ['Am I a guy?']);
  assert.deepEqual(tellers(table, theDeck.items, [])[0], 'Do I fly?');
});

test('the table is asked for once a deck and kept; one that could not be had is asked for again', async () => {
  let calls = 0;
  const good = async (system: string, user: string) => {
    calls += 1;
    assert.equal(system, TABLE_WRITER);
    assert.match(user, /^The cards are heros\./);
    return written.join('\n');
  };
  const theDeck = deck('kept');
  const [first, second] = await Promise.all([tableFor(theDeck, good), tableFor(theDeck, good)]);
  assert.equal(calls, 1);
  assert.equal(first, second);
  assert.equal((await tableFor(theDeck, good))?.cells.size, 8);
  assert.equal(calls, 1);
  // An edited deck is a new one.
  await tableFor({ ...theDeck, openers: [...theDeck.openers!.slice(0, 3), 'Am I a tree?'] }, async () => ((calls += 1), null));
  assert.equal(calls, 2);
  // No reply, a reply that is no table, or a model that throws: nothing is kept, and the next game asks again.
  const other = deck('not-kept');
  assert.equal(await tableFor(other, async () => null), null);
  assert.equal(await tableFor(other, async () => 'Sorry.'), null);
  assert.equal(
    await tableFor(other, () => {
      throw new Error('no model');
    }),
    null,
  );
  assert.equal((await tableFor(other, good))?.cells.size, 8);
  // A deck with no wide questions has no table to ask for.
  assert.equal(await tableFor({ ...other, openers: ['Am I a guy?'] }, good), null);
  assert.equal(calls, 3);
});
