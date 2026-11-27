import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AuctionDeck } from '@yapped/shared';

// The table and the session folders live in a folder of the test's own (see config.ts).
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-sealed-'));
process.env.YAPPED_PROJECTS = root;
const { MemoryDesk, bearsMark, categoryMarks, decksOfRows, withoutCategory } = await import('../src/cohost/memory.js');
const { deckSeal, secretOut } = await import('../src/live/socket.js');
type Memory = import('../src/cohost/memory.js').Memory;

/**
 * The decks of the three games of 2026-11-27, as they are in their session folders: two mystery drafts
 * with the same title and different hidden categories, and the bunker auction, which hides nothing but
 * the things still to be read.
 */
const draft = (id: string, goal: string, names: string[]): AuctionDeck => ({
  id,
  title: 'Mystery $20 draft',
  format: 'blind-auction',
  goal,
  budget: 20,
  slots: 4,
  itemsPerGame: 8,
  style: 'draft',
  secret: true,
  items: names.map((name, i) => ({ id: `${id}-${i}`, name })),
});
const LIFT = draft('mystery-7c2e', 'people to be stuck in a lift with for twelve hours', ['Gordon Ramsay', 'The Rock', 'A mime', 'Shrek', 'A lift repairman', 'Snoop Dogg', 'A newborn baby', 'Bear Grylls', 'A stand-up comedian', 'Your ex', 'A pizza delivery guy', 'A bagpipe player']);
const IN_LAWS = draft('mystery-b94d', "things to bring to meet your partner's parents", ['A samurai sword', 'A bottle of wine', 'A pet tiger', 'A bunch of flowers', 'A Lamborghini', 'A homemade lasagne', 'A fog machine', 'A firm handshake', 'A megaphone', 'Your childhood teddy bear', 'A box of fireworks', 'A clean shirt']);
const BUNKER: AuctionDeck = {
  ...draft('draft-bunker', 'the bunker you would actually survive the end of the world in', ['A ten-year food supply', 'A water purifier', 'A doctor', 'A generator', 'An indoor basketball court', 'A golden retriever', 'A flamethrower', 'A home cinema', 'A hot tub', 'A guy who knows karate', 'Wi-Fi', 'A vending machine']),
  title: 'Build your doomsday bunker',
  secret: false,
};

/** Which deck each real session was a game on: its folder keeps the deck. */
const SESSIONS: Record<string, AuctionDeck | { id: string }> = {
  '2026-11-18-19-03-34-e7d04e': BUNKER,
  '2026-11-18-22-16-51-b6e509': IN_LAWS,
  '2026-11-21-01-01-34-3a4045': { id: 'who-marvel' },
  '2026-11-21-04-29-10-b52951': BUNKER,
  '2026-11-21-04-32-50-e01270': LIFT,
  '2026-11-21-06-18-50-8d258f': LIFT,
  '2026-11-25-03-20-26-d7678f': BUNKER,
  '2026-11-27-19-39-08-f9340e': LIFT,
  '2026-11-27-19-46-20-6b90ef': IN_LAWS,
};
for (const [id, deck] of Object.entries(SESSIONS)) {
  fs.mkdirSync(path.join(root, id, 'deck'), { recursive: true });
  fs.writeFileSync(path.join(root, id, 'deck', `${deck.id}.json`), JSON.stringify(deck));
}

/** Rows of the cohost's table as they were written, word for word (truncated where the table truncated them). */
const game = { game: 'blind-auction', deck: 'Mystery $20 draft' };
const TABLE: Memory[] = [
  // The first game on the in-laws deck, 2026-11-18.
  { id: '2026-11-18-1h4i55', kind: 'cohost-said', text: 'You maintained that the draft was a combat draft and that the samurai sword was the right pick for it, while Joel read the category as comfort items.', at: '2026-11-18T22:24:59.960Z', sessionId: '2026-11-18-22-16-51-b6e509', uses: 0, ...game },
  { id: '2026-11-18-bf2qqf', kind: 'happened', text: 'In a bidding draft with Joel, you ended up with a samurai sword, firm handshake and Lamborghini while Joel took lasagna, wine, a tiger and flowers for meeting the in-laws; you declared yourself the winner, Joel called it debatable, and the ', at: '2026-11-18T22:24:59.960Z', sessionId: '2026-11-18-22-16-51-b6e509', uses: 0, ...game },
  { id: '2026-11-18-1zghi8', kind: 'cohost-said', text: 'You argued the samurai sword is a respectful gift for the in-laws because it honors their history, and that the tiger would ruin the meeting, since it eats thirty pounds of raw meat a day.', at: '2026-11-18T22:24:59.960Z', sessionId: '2026-11-18-22-16-51-b6e509', uses: 0, ...game },
  { id: '2026-11-18-p2wrxu', kind: 'about-creator', text: 'Joel bids on instinct and keeps asking what the draft category is, and he guessed comfort items, which you said was wrong; he stayed confident in his guess throughout.', at: '2026-11-18T22:24:59.960Z', sessionId: '2026-11-18-22-16-51-b6e509', uses: 0 },
  { id: '2026-11-18-2af5rv', kind: 'running-bit', text: "You and Joel keep teasing each other about whether his lineup makes sense, with you calling his picks a disaster and Joel saying you can't hug a sword.", at: '2026-11-18T22:24:59.960Z', sessionId: '2026-11-18-22-16-51-b6e509', uses: 0 },
  // Two games on the lift deck, 2026-11-21.
  { id: '2026-11-21-iicaxm', kind: 'happened', text: 'In a bidding draft with Joel, you ended up with a mime, Shrek, a bagpipe player and a newborn baby, while Joel got Snoop Dogg and a pizza delivery guy; Joel declared he would completely demolish you and you stood by your lineup as the bette', at: '2026-11-21T04:36:58.166Z', sessionId: '2026-11-21-04-32-50-e01270', uses: 0, ...game },
  { id: '2026-11-21-tonnwu', kind: 'cohost-said', text: 'You argued that Shrek belongs in a silent film because he is terrifying without needing any words, and you called the mime and Shrek an unbeatable duo.', at: '2026-11-21T04:36:58.166Z', sessionId: '2026-11-21-04-32-50-e01270', uses: 0, ...game },
  { id: '2026-11-21-htdl2h', kind: 'happened', text: "In a draft game about who you'd want stuck in an elevator for 12 hours, you and Joel built lineups; Joel ended with a stand-up comedian, pizza, the elevator repairman and Bear Grylls, while you ended with The Rock, Shrek, a newborn baby and", at: '2026-11-21T06:24:29.347Z', sessionId: '2026-11-21-06-18-50-8d258f', uses: 0, ...game },
  // Other games: a Marvel Who Am I, and the bunker auction.
  { id: '2026-11-21-mjczrk', kind: 'happened', text: 'In a Marvel guessing game, Joel took 11 questions and gave up on his card, which was Black Panther, then accused you of cheating because you had told him he had no superpowers.', at: '2026-11-21T01:07:06.499Z', sessionId: '2026-11-21-01-01-34-3a4045', uses: 0, game: 'who-am-i', deck: 'Guess your Marvel character' },
  { id: '2026-11-18-blqdqa', kind: 'happened', text: 'In a bidding game, you let Joel bid up an item to $11 without spending anything yourself, leaving him down to $7 and calling himself broke, and you declared you had crushed him.', at: '2026-11-18T19:05:37.943Z', sessionId: '2026-11-18-19-03-34-e7d04e', uses: 0, game: 'blind-auction', deck: 'Build your doomsday bunker' },
  { id: '2026-11-21-j8shf0', kind: 'happened', text: 'In a bunker-building auction game, Joel spent seven dollars on a water purifier, five on Wi-Fi, and ended up with Wi-Fi, water, food and vending machine snacks, while you took a karate guy, a dog and a hot tub; both of you declared yourselv', at: '2026-11-21T04:32:39.955Z', sessionId: '2026-11-21-04-29-10-b52951', uses: 0, game: 'blind-auction', deck: 'Build your doomsday bunker' },
  { id: '2026-11-25-w9rh37', kind: 'happened', text: 'You and Joel finished the bunker bidding game with neither of you having any food: Joel had clean water and a doctor with a kit, and you had a flamethrower and a golden retriever.', at: '2026-11-25T03:25:57.964Z', sessionId: '2026-11-25-03-20-26-d7678f', uses: 0, game: 'blind-auction', deck: 'Build your doomsday bunker' },
  // Written in the first game of 2026-11-27, on the lift deck. A line kept as it was said carries no session.
  { id: '2026-11-27-bw5z9c', kind: 'about-creator', text: 'Joel brought this up about their own day while you two were playing: "$14 I can\'t believe I paid that"', at: '2026-11-27T19:40:44.439Z', uses: 0, asSaid: true },
  { id: '2026-11-27-cnqwdv', kind: 'running-bit', text: "You and Joel keep calling the $14 pick 'pizza guy', and you bring it up whenever he calls your picks garbage.", at: '2026-11-27T19:45:06.522Z', sessionId: '2026-11-27-19-39-08-f9340e', uses: 0, ...game },
  // Written in the third, on the in-laws deck: its hunch at a thing, kept as said.
  { id: '2026-11-27-omj6bq', kind: 'about-creator', text: 'You asked Joel about A bottle of wine "What do you think this draft is?" and they said: "Mmm, something to bring to a party or something like that."', at: '2026-11-27T19:47:20.788Z', uses: 0, asSaid: true },
  ...Array.from({ length: 10 }, (_, i): Memory => ({ id: `filler-${i}`, kind: 'happened', text: `Joel played a game with you and the game was a close game number ${i}.`, at: '2026-11-20T12:00:00Z', uses: 0 })),
];

/** A desk for a game on `deck` that began at `began`, with the table as it stood then: only what was written before. */
function deskFor(persona: string, deck: AuctionDeck, began: string, sealed = true) {
  fs.mkdirSync(path.join(root, '_memory'), { recursive: true });
  fs.writeFileSync(path.join(root, '_memory', `${persona}.table.jsonl`), TABLE.filter((row) => row.at < began).map((row) => JSON.stringify(row)).join('\n') + '\n');
  const notes: string[] = [];
  const logged: Record<string, unknown>[] = [];
  const board: { phase: string; goal: string } = { phase: 'intro', goal: '' };
  const desk = new MemoryDesk(persona, { creator: 'Joel', cohost: 'Gremlin' }, (text) => notes.push(text), (entry) => logged.push(entry), Date.parse(began), true);
  const seal = deckSeal(deck)!;
  if (sealed) desk.keepDeck(seal, () => secretOut(seal, board));
  const held = () => ((logged.find((entry) => entry.type === 'memory-sealed')?.held ?? []) as { id: string; why: string }[]).map((one) => one.id);
  return { desk, notes, logged, board, held, start: Date.parse(began) };
}

test('a hidden category is known by its words, said either way, and a price is not a number of hours', () => {
  const lift = categoryMarks(LIFT.goal);
  assert.deepEqual(lift, [['lift', 'elevator'], ['12 hour']]);
  const inLaws = categoryMarks(IN_LAWS.goal);
  assert.deepEqual(inLaws, [['meet'], ['partner'], ['inlaw', 'parent']]);
  // The memories that gave them away on 2026-11-27 (19-39-08 t=21.7; 19-46-20 t=13.6 and t=327.7).
  assert.ok(bearsMark(TABLE.find((row) => row.id === '2026-11-21-htdl2h')!.text, lift));
  assert.ok(bearsMark(TABLE.find((row) => row.id === '2026-11-18-bf2qqf')!.text, inLaws));
  assert.ok(bearsMark(TABLE.find((row) => row.id === '2026-11-18-1zghi8')!.text, inLaws));
  // The cohost's own guess on the day, and the way the creator put it to it.
  assert.ok(bearsMark('Twelve hours of bagpipes in an elevator?', lift));
  assert.ok(bearsMark("How do you know it's 12 hours in an elevator?", lift));
  assert.ok(bearsMark('a gift for his girlfriend\'s parents', inLaws));
  // Not what only shares a word the category is put in, nor a price.
  assert.ok(!bearsMark('Joel kept saying the game\'s producer was stuck whenever the draft stalled.', lift));
  assert.ok(!bearsMark('Joel paid $12 for the pizza and twelve for the comedian.', lift));
  assert.ok(!bearsMark(TABLE.find((row) => row.id === '2026-11-27-cnqwdv')!.text, inLaws), '"you bring it up" is not the category');
});

test('a line with no session goes with the session that had begun, and one kept in a sealed game carries its deck', async () => {
  const decks = await decksOfRows(TABLE);
  assert.deepEqual(decks.get('2026-11-27-omj6bq'), ['mystery-b94d'], 'said 60 s into the in-laws game of 19-46-20');
  assert.deepEqual(decks.get('2026-11-27-bw5z9c'), ['mystery-7c2e'], 'said 96 s into the lift game of 19-39-08');
  assert.deepEqual(decks.get('2026-11-18-1h4i55'), ['mystery-b94d']);
  assert.deepEqual(decks.get('2026-11-21-mjczrk'), ['who-marvel']);
  // A row from no session at all, or from a session whose folder is gone, is not placed.
  const loose = await decksOfRows([{ id: 'by-hand', kind: 'about-creator', text: 'Joel likes pizza.', at: '2026-11-10T12:00:00Z', uses: 0 }, { id: 'gone', kind: 'happened', text: 'x', at: '2026-11-10T12:00:00Z', sessionId: '2026-11-09-10-00-00-abcdef', uses: 0 }]);
  assert.equal(loose.size, 0);
  const { desk } = deskFor('kept-said', IN_LAWS, '2026-11-28T12:00:00Z');
  await desk.opening(IN_LAWS.title, Date.parse('2026-11-28T12:00:00Z'), IN_LAWS.title);
  const kept = desk.answered('What do you think this draft is?', 'Something to bring to a party or something like that.', Date.parse('2026-11-28T12:01:00Z'), 'A bottle of wine');
  assert.equal(kept?.deckId, 'mystery-b94d');
});

test('the lift deck played again: no memory of it, nor one that names its category, reaches the cohost until the reveal', async () => {
  // As on 2026-11-27T19-39-08, with the table as it stood then. Without the seal, the first item brought the category (t=21.7).
  const day = deskFor('lift-open', LIFT, '2026-11-27T19:39:08Z', false);
  await day.desk.opening(LIFT.title, day.start, LIFT.title);
  day.desk.onTable(['A stand-up comedian'], day.start + 20_000);
  assert.match(day.notes[0] ?? '', /stuck in an elevator for 12 hours/);

  const { desk, notes, logged, board, held, start } = deskFor('lift', LIFT, '2026-11-27T19:39:08Z');
  const opening = await desk.opening(LIFT.title, start, LIFT.title);
  assert.doesNotMatch(opening, /elevator|12 hours|mime|Shrek|pizza|bagpipe/);
  for (const id of ['2026-11-21-htdl2h', '2026-11-21-iicaxm', '2026-11-21-tonnwu']) assert.ok(held().includes(id), `${id} is held back`);
  // What is from another deck still comes: the title is the same for every mystery draft, the deck is not.
  assert.match(opening, /combat draft/);
  board.phase = 'bidding';
  // On the day these whispered the elevator and the things still to come (t=21.7 and t=53.5).
  desk.onTable(['A stand-up comedian'], start + 20_000);
  desk.onTable(['A pizza delivery guy'], start + 50_000);
  // Asked outright, an answer from the same deck does not come either...
  desk.creatorSaid('do you remember who I had last time in the elevator?', start + 80_000);
  assert.deepEqual(notes.filter((note) => /elevator|12 hours|mime|bagpipe/.test(note)), []);
  const lift = ['2026-11-21-htdl2h', '2026-11-21-iicaxm', '2026-11-21-tonnwu'];
  assert.deepEqual(logged.filter((entry) => entry.type === 'memory' && lift.includes(String(entry.id))), []);
  // (The pizza delivery guy brings a memory of a bunker game instead, by "guy": another game, nothing of this one.)
  assert.match(String(logged.find((entry) => entry.type === 'memory')?.for), /A pizza delivery guy/);
  // ...but one from another game does.
  desk.creatorSaid('do you remember when I gave up on Black Panther?', start + 120_000);
  assert.match(notes.at(-1)!, /Black Panther/);
  // A board can be over before its category is read (a cohost that reads it itself); the seal holds until it is read.
  board.phase = 'finished';
  desk.creatorSaid('remember the elevator last time?', start + 160_000);
  assert.doesNotMatch(notes.at(-1)!, /elevator/);
  // The reader has said it: from now on it is the conversation, and so is the last game on it.
  board.goal = LIFT.goal;
  desk.creatorSaid('remember the elevator last time?', start + 200_000);
  assert.match(notes.at(-1)!, /stuck in an elevator for 12 hours/);
});

test('the in-laws deck played again: its old guess does not open the game, no item brings its category, and other games still do', async () => {
  // As on 2026-11-27T19-46-20: it opened with "the draft was a combat draft" from 2026-11-18, and its first line was "Is this a combat draft?".
  const { desk, notes, board, held, start } = deskFor('in-laws', IN_LAWS, '2026-11-27T19:46:20Z');
  const opening = await desk.opening(IN_LAWS.title, start, IN_LAWS.title);
  assert.doesNotMatch(opening, /combat draft|comfort items|in-laws|hug a sword|samurai/);
  for (const id of ['2026-11-18-1h4i55', '2026-11-18-bf2qqf', '2026-11-18-1zghi8', '2026-11-18-p2wrxu', '2026-11-18-2af5rv']) assert.ok(held().includes(id), `${id} is held back`);
  // The lift game an hour before is another deck: what was said in it is not this one's secret.
  assert.ok(!held().includes('2026-11-27-bw5z9c'));
  board.phase = 'bidding';
  desk.onTable(['A samurai sword'], start + 13_000); // on the day: "... flowers for meeting the in-laws" (t=13.6)
  assert.deepEqual(notes, []);
  // A memory of another game that the thing on the table calls up still comes, as it did on the day.
  desk.onTable(['A clean shirt'], start + 90_000);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /bunker bidding game/);
  // On the day the pet tiger brought "a respectful gift for the in-laws" (t=327.7), seventeen seconds before the reveal.
  desk.onTable(['A pet tiger'], start + 327_000);
  assert.deepEqual(notes.filter((note) => /in-laws/.test(note)), []);
  board.phase = 'finished';
  board.goal = IN_LAWS.goal;
  desk.creatorSaid('do you remember the in-laws last time?', start + 360_000);
  assert.match(notes.at(-1)!, /in-laws/);
});

test('a deck that hides only its things: an old game on it waits until what it names is on the table, and without the seal it did not', async () => {
  const items = ['A water purifier', 'A ten-year food supply', 'A vending machine'];
  // Without the seal, as before: the game opened with a memory naming the water purifier and the karate guy, still to come.
  const open = deskFor('bunker-open', BUNKER, '2026-11-26T12:00:00Z', false);
  assert.match(await open.desk.opening(BUNKER.title, open.start, BUNKER.title), /water purifier.*karate guy/);

  const { desk, notes, board, start } = deskFor('bunker', BUNKER, '2026-11-26T12:00:00Z');
  const opening = await desk.opening(BUNKER.title, start, BUNKER.title);
  assert.doesNotMatch(opening, /water purifier|karate|golden retriever|flamethrower/);
  board.phase = 'bidding';
  items.forEach((item, i) => desk.onTable([item], start + 20_000 + i * 30_000));
  assert.deepEqual(notes, [], 'each still names the karate guy, the doctor or the flamethrower');
  // Everything it names is on the table now.
  desk.onTable(['A guy who knows karate'], start + 120_000);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /water purifier/);
  // And when the game is over, all of it may come.
  board.phase = 'finished';
  desk.creatorSaid('do you remember the flamethrower and the golden retriever?', start + 200_000);
  assert.match(notes.at(-1)!, /golden retriever/);
});

test('what it wants in a mystery draft is not decided from what it argued knowing the category', async () => {
  const argued = TABLE.filter((row) => row.kind === 'cohost-said');
  const inLaws = (await withoutCategory(argued, deckSeal(IN_LAWS))).map((row) => row.id);
  assert.ok(!inLaws.includes('2026-11-18-1zghi8'), '"a respectful gift for the in-laws"');
  assert.ok(!inLaws.includes('2026-11-18-1h4i55'), 'argued in a game on this deck');
  assert.ok(inLaws.includes('2026-11-21-tonnwu'), 'another deck, and nothing of this one');
  // A deck with no hidden category keeps them all; a deck that hides nothing has no seal.
  assert.equal((await withoutCategory(argued, deckSeal(BUNKER))).length, argued.length);
  assert.equal(deckSeal({ id: 'x', title: 'x', format: 'top-ten', lists: [], items: [] } as never)?.category, '');
});

test('the secret is out when the reader says the category, or for a deck with none, when the game is over', () => {
  const lift = deckSeal(LIFT)!;
  assert.equal(lift.category, LIFT.goal);
  assert.equal(secretOut(lift, { phase: 'bidding', goal: '' }), false);
  // (The board is not sent the category before the reveal: AuctionState.goal.)
  assert.equal(secretOut(lift, { phase: 'finished', goal: '' }), false);
  assert.equal(secretOut(lift, { phase: 'finished', goal: LIFT.goal }), true);
  const bunker = deckSeal(BUNKER)!;
  assert.equal(secretOut(bunker, { phase: 'sold' }), false);
  assert.equal(secretOut(bunker, { phase: 'finished' }), true);
});

test('a regular first met in a game on the deck is still greeted in it: a row about a person in the chat is about them, not the deck; one held for now waits for the reveal', async () => {
  const began = '2026-11-27T19:39:08Z';
  const start = Date.parse(began);
  // Written at the end of a lift game, as every row of a session is, with its session (2026-11-21).
  const sam: Memory = { id: 'sam-1', kind: 'about-person', who: 'Sam', text: 'Sam is a nurse who works nights and always roots for Joel.', at: '2026-11-21T06:24:29.347Z', sessionId: '2026-11-21-06-18-50-8d258f', uses: 0 };
  const kim: Memory = { id: 'kim-1', kind: 'about-person', who: 'Kim', text: 'Kim says she would rather be stuck in an elevator with Joel than with Gremlin.', at: '2026-11-21T06:24:29.347Z', sessionId: '2026-11-21-06-18-50-8d258f', uses: 0 };
  assert.equal((await decksOfRows([sam, kim])).size, 0);
  fs.mkdirSync(path.join(root, '_memory'), { recursive: true });
  fs.writeFileSync(path.join(root, '_memory', 'regulars.table.jsonl'),[sam, kim].map((row) => JSON.stringify(row)).join('\n') + '\n');
  const greetings: string[] = [];
  const board = { phase: 'bidding', goal: '' };
  const desk = new MemoryDesk('regulars', { creator: 'Joel', cohost: 'Gremlin' }, () => undefined, () => undefined, start, true, (text) => greetings.push(text));
  const seal = deckSeal(LIFT)!;
  desk.keepDeck(seal, () => secretOut(seal, board));
  await desk.opening(LIFT.title, start, LIFT.title);
  desk.personSpoke('Sam', 'go Joel!', start + 60_000, '$5');
  assert.match(greetings[0] ?? '', /^Sam is back in the chat/);
  // Kim's one row names the category: nothing to greet her with until the reveal, and then she is.
  desk.personSpoke('Kim', 'lol', start + 120_000, '$2');
  assert.equal(greetings.length, 1);
  board.goal = LIFT.goal;
  desk.personSpoke('Kim', 'called it', start + 200_000, '$2');
  assert.match(greetings[1] ?? '', /^Kim is back in the chat/);
});
