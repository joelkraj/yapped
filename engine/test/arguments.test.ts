import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuctionState, Deck, RankingState } from '@yapped/shared';
import { argueAhead, argueFrom, firstNote, isThin, notesFor, parseMaterial, prepareArguments, WHAT_IF } from '../src/game/arguments.js';
import { createGame, type Set } from '../src/game/game.js';

const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;

const REPLY = `KNOWN: stocked once = runs out; takes exact change
FOR USE: holds snacks and drinks for the bunker
FOR SCENE: locked steel doors, winter outside, picking a candy bar
FOR SPARES: no cooking for a while
AGAINST LIMIT: stocked once, so it only feeds anyone until it is empty
AGAINST COST: takes up a wall and needs the right coins
AGAINST STILL: still needs real food once the stock is gone
ASK FAN: where the exact change comes from after the end
ASK HATER: the plan for when the cans run out`;

test('the writer\'s nine lines are read into notes for each side', () => {
  const m = parseMaterial(REPLY, 'Stocked once. Takes exact change.')!;
  // The scene is marked as a picture: under "true things" it was said as a fact about the game.
  assert.deepEqual(m.for, ['holds snacks and drinks for the bunker', `${WHAT_IF}locked steel doors, winter outside, picking a candy bar`, 'no cooking for a while']);
  assert.equal(m.flaw, 'stocked once, so it only feeds anyone until it is empty');
  // Against it: what it costs its owner, and what they still have to sort out. (There is no scene
  // against any more: an invented trouble came out as something happening.)
  assert.deepEqual(m.against, ['takes up a wall and needs the right coins', 'still needs real food once the stock is gone']);
  // What to press them on is a note of what to ask about, not the words to ask it in.
  assert.equal(m.askFan, 'where the exact change comes from after the end');
  // A whole question, from an older writer, is kept as its gist.
  assert.equal(parseMaterial(REPLY.replace(/ASK FAN: .*/, 'ASK FAN: Where are you finding exact change after the end?'))!.askFan, 'Where are you finding exact change after the end');
  // Bullets and bold around the labels, and a reply cut off in the middle of a line.
  const messy = parseMaterial('- **FOR USE**: keeps the lights on\n* AGAINST STILL: still has to find fuel.\nASK FAN: What do you');
  assert.deepEqual(messy, { for: ['keeps the lights on'], against: ['still has to find fuel'], flaw: null, askFan: null, askHater: null });
  // No catch in the description is fine; nothing to argue for, or nothing at all, is not.
  assert.equal(parseMaterial(REPLY.replace(/AGAINST LIMIT: .*/, 'AGAINST LIMIT: NONE'))!.flaw, null);
  assert.equal(parseMaterial('AGAINST STILL: still has to find fuel'), null);
  assert.equal(parseMaterial('Sure! Here are some thoughts about the item.'), null);
  assert.equal(parseMaterial(null), null);
});

test('a note that brings in what the description does not say is thrown away', () => {
  const lines = (extra: string) => `FOR USE: holds snacks\nAGAINST STILL: still needs real food\n${extra}`;
  // "Infinite snacks", for a machine the board says is stocked once.
  assert.deepEqual(parseMaterial(lines('FOR SCENE: always full, infinite snacks at midnight'), 'Stocked once.')!.for, ['holds snacks']);
  // The same word is fine where the description has it.
  assert.equal(parseMaterial(lines('FOR SCENE: clean water forever, even in a drought'), 'Clean water forever.')!.for.length, 2);
  // The item breaking down is a new fact too; so is a number (digits are ranks and bids here).
  assert.deepEqual(parseMaterial(lines('AGAINST COST: useless in a power cut, machine dark'))!.against, ['still needs real food']);
  assert.deepEqual(parseMaterial(lines('AGAINST SCENE: flooded tunnel, everyone wading'))!.against, ['still needs real food']); // no longer a line
  assert.deepEqual(parseMaterial(lines('FOR SPARES: saves $5 a day'))!.for, ['holds snacks']);
  assert.deepEqual(parseMaterial(lines('FOR SPARES: one of those notes that just goes on and on and on well past what anyone could say in a breath'))!.for, ['holds snacks']);
  // What to press them on has to be about something: two words are not, and nor is a price.
  const asks = parseMaterial(lines('ASK FAN: the plan?\nASK HATER: what they do with five dollars left'))!;
  assert.equal(asks.askFan, null);
  assert.equal(asks.askHater, null);
});

test('the cohost is handed the side it is on, as notes and never as numbered lines', () => {
  const m = parseMaterial(REPLY, 'Stocked once. Takes exact change.')!;
  const mine = argueFrom(m, 'A vending machine', 'for');
  assert.match(mine, /True things about A vending machine/);
  assert.match(mine, /holds snacks and drinks for the bunker \| a what-if to paint once, not a fact: locked steel doors/);
  assert.match(mine, /The real catch with A vending machine: stocked once/);
  assert.match(mine, /only for an argument about A vending machine/);
  assert.match(mine, /One thing to press them on when they push back, as a question of your own: the plan for when the cans run out\./);
  assert.doesNotMatch(mine, /takes up a wall|exact change comes from/);
  assert.doesNotMatch(mine, /\d|"/);
  const theirs = argueFrom(m, 'A vending machine', 'against');
  assert.match(theirs, /True things against A vending machine.*stocked once.*\| takes up a wall and needs the right coins \| still needs real food/);
  assert.match(theirs, /What is true on their side: holds snacks/);
  assert.match(theirs, /where the exact change comes from/);
  const room = argueFrom(m, 'A vending machine', 'for', false, { letPointLand: true });
  // (Not "plainly" since 2026-11-25: the persona's word for a game it has lost came out as its own.)
  assert.match(room, /admit that exact point in a few words of your own.*whole reply.*no comeback is required/);
  assert.doesNotMatch(room, /plainly/);
  assert.doesNotMatch(room, /come straight back|handing over one point/);
  assert.match(mine, /come straight back/, 'other formats keep the competitive concession by default');
  assert.equal(argueFrom(null, 'A vending machine', 'for'), '');
  // With a message that asks for one line, just the notes: no orders about conceding or asking.
  const brief = argueFrom(m, 'A vending machine', 'for', true);
  assert.match(brief, /If they argue about A vending machine, true things in its favour.*holds snacks/);
  assert.doesNotMatch(brief, /catch|question|\?/);
  // The one note a sale cue carries: the plain fact for its side, with nothing round it.
  assert.equal(firstNote(m, 'for'), ' If they push back: holds snacks and drinks for the bunker.');
  assert.equal(firstNote(m, 'against'), ' If they push back: stocked once, so it only feeds anyone until it is empty.');
  // A scene only when there is nothing else, and still marked as a picture.
  assert.equal(firstNote({ ...m, for: [m.for[1]!, m.for[2]!] }, 'for'), ' If they push back: no cooking for a while.');
  assert.match(firstNote({ ...m, for: [m.for[1]!] }, 'for'), /If they push back: a what-if to paint once, not a fact: locked steel doors/);
  assert.equal(firstNote({ ...m, flaw: null, against: [] }, 'against'), '');
  assert.equal(firstNote(null, 'for'), '');
  // Every note for its side, for the moment they do push back in an auction: nothing to admit and come
  // back from, nothing to press them on, and none of the orders the rules already hold.
  assert.equal(notesFor(m, 'for'), ` True things in its favour, to put your own way: holds snacks and drinks for the bunker | ${WHAT_IF}locked steel doors, winter outside, picking a candy bar | no cooking for a while.`);
  assert.equal(notesFor(m, 'against'), ' True things against it, to put your own way: stocked once, so it only feeds anyone until it is empty | takes up a wall and needs the right coins | still needs real food once the stock is gone.');
  assert.doesNotMatch(notesFor(m, 'for') + notesFor(m, 'against'), /catch|admit|press|\?|only for an argument|for your eyes only/);
  assert.equal(notesFor({ ...m, flaw: null, against: [] }, 'against'), '');
  assert.equal(notesFor(null, 'for'), '');
  // Committed first, it gets what it may need whichever way they go, and only the ways still open.
  assert.match(argueAhead(m, 'A vending machine', true, false), /lower than you.*holds snacks/);
  assert.doesNotMatch(argueAhead(m, 'A vending machine', true, false), /higher/);
  assert.equal(argueAhead(m, 'A vending machine', false, false), '');
});

/** A writer that answers at once, with notes tagged by the item they are for. */
const tagged = async (_system: string, user: string) => {
  const name = /Item: (.+)/.exec(user)![1]!;
  return `FOR USE: use of ${name}\nFOR SCENE: scene for ${name}\nAGAINST LIMIT: catch of ${name}\nAGAINST STILL: gap in ${name}\nAGAINST COST: cost of ${name}\nASK FAN: the fan of ${name}\nASK HATER: the hater of ${name}`;
};
const nameOf = (item: unknown) => (typeof item === 'string' ? item : (item as { name: string }).name);
const flush = () => new Promise((resolve) => setImmediate(resolve));

function table(think?: Set['think']) {
  const cues: string[] = [];
  const asked: string[] = [];
  const set: Set = {
    announce: () => undefined,
    read: () => 0,
    sound: () => undefined,
    cue: (text, respond) => void (cues.push(text), respond && asked.push(text)),
    publish: () => undefined,
    recentLines: () => ['Ready to lose?'],
    interject: () => undefined,
    creatorTalkingFor: () => 0,
    quietFor: () => 60_000,
    pace: () => 1,
    judgeBid: async () => null,
    ...(think ? { think } : {}),
  };
  return { set, cues, asked };
}

test('notes are written three at a time, a miss is tried once more, and a game without a writer is unchanged', async () => {
  let flying = 0;
  let most = 0;
  const calls: string[] = [];
  const think = async (_system: string, user: string) => {
    flying += 1;
    most = Math.max(most, flying);
    await flush();
    flying -= 1;
    const name = /Item: (.+)/.exec(user)![1]!;
    calls.push(name);
    if (name === 'B' && calls.filter((n) => n === 'B').length === 1) return null; // the first try fails
    if (name === 'C') throw new Error('down');
    return `FOR USE: use of ${name}\nAGAINST STILL: gap in ${name}`;
  };
  const items = ['A', 'B', 'C', 'D', 'E'].map((name) => ({ id: name.toLowerCase(), name }));
  const notes = prepareArguments(table(think).set, items, 'Game: test.');
  assert.equal(notes.of(items[0]!), null, 'nothing waits for them');
  for (let i = 0; i < 40; i++) await flush();
  assert.equal(most, 3);
  assert.equal(notes.of(items[0]!)!.for[0], 'use of A');
  assert.equal(notes.of(items[1]!)!.for[0], 'use of B');
  assert.equal(notes.of(items[2]!), null);
  assert.equal(calls.filter((n) => n === 'C').length, 2);
  // No writer on the set: nothing is asked for and nothing throws.
  assert.equal(prepareArguments(table().set, items, 'Game: test.').of(items[0]!), null);
});

const ranking = { id: 'r', title: 'Blind ranking: test things', format: 'blind-ranking', topic: 'test things', slots: 3, items: ['a', 'b', 'c'].map((id) => ({ id, name: `Thing ${id.toUpperCase()}` })) } as Deck;
const auction: Deck = { id: 'a', title: 'Test bunker', format: 'blind-auction', goal: 'the best bunker', budget: 20, slots: 2, items: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: `Item ${id.toUpperCase()}` })) };

test('in a ranking the notes go with the message that says both are in, on the side the cohost took', async () => {
  const { set, cues, asked } = table(tagged);
  const game = createGame(ranking, set, 'Gremlin', [], { moveFirst: true });
  await flush();
  await flush();
  game.start();
  ahead += 3000;
  game.tick();
  const state = () => game.state() as RankingState;
  const item = nameOf(state().current);
  // No notes in the reveal: it does not know its side yet.
  assert.ok(!cues.some((cue) => /True things/.test(cue)));
  // The creator has it at 1 and the cohost puts it at 3: it has the thing LOWER, so it argues against it.
  game.onAction({ kind: 'place', rank: 1 });
  const result = game.onCohostMove('place_item', { rank: 3 }) as { result?: string };
  assert.match(result.result ?? '', new RegExp(`True things against ${item}.*catch of ${item} \\| cost of ${item} \\| gap in ${item}`));
  assert.match(result.result ?? '', new RegExp(`the fan of ${item}\\.`));
  assert.doesNotMatch(result.result ?? '', /scene for/);

  // Next item: the cohost commits first, and is handed both ways they can still go.
  ahead += 20_000;
  game.tick();
  const second = nameOf(state().current);
  assert.notEqual(second, item);
  const first = game.onCohostMove('place_item', { rank: 2 }) as { result?: string };
  assert.match(first.result ?? '', new RegExp(`For when they have placed theirs.*lower than you.*use of ${second}`));
  // Then the creator ranks it by hand at 3, a place below the cohost's 2: the cohost is on the side of
  // the thing. A place apart is argued in full, like any other: in a list of five most disagreements
  // are one place, and the only real argument of a game once ran on a single note.
  asked.length = 0;
  game.onAction({ kind: 'place', rank: 3 });
  assert.match(asked.at(-1) ?? '', new RegExp(`True things about ${second}, for your eyes only.*use of ${second}`));
  assert.match(asked.at(-1) ?? '', /One thing to press them on when they push back/);
});

test('in an auction the notes go with the sale, for what the cohost bought and against what the creator did', async () => {
  const random = Math.random;
  Math.random = () => 0.99; // no jumps, no silent reactions, no extras in the cue
  try {
    const { set, cues } = table(tagged);
    const game = createGame(auction, set, 'Gremlin', [], { moveFirst: true });
    await flush();
    await flush();
    game.start();
    ahead += 3000;
    game.tick();
    const state = () => game.state() as AuctionState;
    const item = nameOf(state().current);
    assert.ok(!cues.some((cue) => /True things|If they push back/.test(cue)), 'not while it is still to be bid on');
    // The creator takes it: the cohost gives it up itself, and one note against it rides on that
    // result, the catch its own card states.
    game.onAction({ kind: 'bid', amount: 3 });
    const gave = game.onCohostMove('let_it_go', {}) as { result?: string };
    assert.match(gave.result ?? '', new RegExp(`If they push back: catch of ${item}\\.$`));
    // An ordinary bid of its own carries none.
    ahead += 20_000;
    game.tick();
    const second = nameOf(state().current);
    const bid = game.onCohostMove('place_bid', { amount: 2 }) as { result?: string };
    assert.doesNotMatch(bid.result ?? '', /True things|If they push back/);
    // The creator passes: sold to the cohost, and the sale cue has one note for it.
    cues.length = 0;
    game.onAction({ kind: 'let-go' });
    // One note, a plain fact and not the scene, and none of the orders that used to come with every
    // set of notes: those are in the rules once.
    const sale = cues.find((cue) => cue.includes(`${second} went to you`)) ?? '';
    assert.match(sale, new RegExp(`If they push back: use of ${second}\\.$`));
    assert.doesNotMatch(sale, /scene for|gap in|only for an argument|for your eyes only|One question to put to them/);
    assert.match(game.rules, /A note the producer hands you for when they push back about a thing is a fact on a card/);
  } finally {
    Math.random = random;
  }
});

test('with no notes in time the cues are what they always were', async () => {
  const never = () => new Promise<string | null>(() => undefined);
  for (const think of [never, async () => null]) {
    const { set, cues } = table(think);
    const game = createGame(auction, set, 'Gremlin', [], { moveFirst: true });
    await flush();
    game.start();
    ahead += 3000;
    game.tick();
    game.onAction({ kind: 'bid', amount: 3 });
    const gave = game.onCohostMove('let_it_go', {}) as { result?: string };
    assert.doesNotMatch(`${gave.result} ${cues.join(' ')}`, /True things|If they push back/);
  }
});

test('with the category a secret, the writer is not told it', async () => {
  const seen: string[] = [];
  const think = async (_system: string, user: string) => (seen.push(user), null);
  createGame({ ...auction, secret: true, goal: 'the worst road trip ever' } as Deck, table(think).set, 'Gremlin', [], { moveFirst: true });
  await flush();
  assert.ok(seen.length > 0);
  assert.ok(seen.every((user) => !user.includes('road trip')));
});

test('the catch keeps its "never", and a non-answer is not a catch', () => {
  const lines = (limit: string) => `FOR USE: holds snacks\nAGAINST STILL: still needs real food\nAGAINST LIMIT: ${limit}`;
  // The motivating case: the description's own limit, put the way people put it.
  assert.equal(parseMaterial(lines('stocked once, so supplies never refill'), 'Stocked once. Takes exact change.')!.flaw, 'stocked once, so supplies never refill');
  for (const none of ['NONE', 'None, it works as described', 'N/A', 'no catch in the description']) assert.equal(parseMaterial(lines(none))!.flaw, null, none);
  // The writer's "=" shorthand does not reach the cohost: its gloss does, unless the gloss is the writer's own invention.
  assert.equal(parseMaterial(lines('stocked once = always empty by spring'))!.flaw, null);
  assert.equal(parseMaterial(lines('all the time = cannot turn off'), "Everyone's thoughts, all the time.")!.flaw, 'cannot turn off');
  // "every" in a note is not excused by "everyone" in the description.
  assert.deepEqual(parseMaterial('FOR USE: holds snacks\nFOR SCENE: every snack there is, at midnight\nAGAINST STILL: still needs food', 'Feeds everyone once.')!.for, ['holds snacks']);
});

test('a replay deals the recorded items in their order, once each', () => {
  const deck = { ...ranking, slots: 3, items: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, name: `Thing ${id.toUpperCase()}` })) } as Deck;
  const seen: string[] = [];
  const game = createGame(deck, table().set, 'Gremlin', [], { moveFirst: true, order: ['d', 'd', 'zzz', 'b'] });
  game.start();
  for (let i = 0; i < 3; i++) {
    ahead += 30_000;
    game.tick();
    seen.push(nameOf((game.state() as RankingState).current));
    game.onAction({ kind: 'place', rank: i + 1 });
    game.onCohostMove('place_item', { rank: i + 1 });
  }
  assert.deepEqual(seen.slice(0, 2), ['Thing D', 'Thing B']);
  assert.ok(!['Thing D', 'Thing B'].includes(seen[2]!));
});

test('when the cohost reports their rank itself, the notes for its side go back with the answer', async () => {
  const { set } = table(tagged);
  const game = createGame(ranking, set, 'Gremlin', [], { moveFirst: true });
  await flush();
  await flush();
  game.start();
  ahead += 3000;
  game.tick();
  const item = nameOf((game.state() as RankingState).current);
  game.onCohostMove('place_item', { rank: 1 });
  const noted = game.onCohostMove('creator_placed', { rank: 3 }) as { result?: string };
  assert.match(noted.result ?? '', new RegExp(`Both are in.*If they argue about ${item}, true things in its favour.*use of ${item}`));
});

test('where the creator goes first, the cohost\'s rank is locked when the item is read, sealed, and opens when theirs lands', async () => {
  const deck = { ...ranking, slots: 3, items: ['a', 'b', 'c'].map((id) => ({ id, name: `Thing ${id.toUpperCase()}` })) } as Deck;
  // Its own order, written before the game: C best, then A, then B.
  const think = async (system: string) => (/how much THIS player wants/.test(system) ? 'Thing C | 9 | does the most for me\nThing A | 6 | fine but nothing special\nThing B | 2 | no use to anyone' : null);
  const { set, cues } = table(think);
  const game = createGame(deck, set, 'Gremlin', [], { moveFirst: true, order: ['a', 'b', 'c'] });
  await flush();
  await flush();
  game.start();
  ahead += 30_000;
  game.tick();
  let shown = game.state() as RankingState;
  assert.equal(nameOf(shown.current), 'Thing A');
  // Locked, and nobody can see where: not on its board, not in what was placed.
  assert.equal(shown.sealed, true);
  assert.equal(shown.placed.cohost, null);
  assert.ok(shown.boards.cohost.every((slot) => slot === null));
  assert.match(cues.at(-1)!, /already locked, before they have said a word: 2\. It is sealed/);
  assert.match(cues.at(-1)!, /call nothing for it/);
  // With its own reason for the place, so what it says for it is in character and the same as last time.
  assert.match(cues.at(-1)!, /Why it is there: what it comes down to for you, said the plain way you would say it to a friend and not as a saying: fine but nothing special\./);
  // It cannot move it, and placing it itself changes nothing.
  const tried = game.onCohostMove('place_item', { rank: 1 }) as { ok: boolean; result: string };
  assert.match(tried.result, /already locked at 2 for you, sealed/);
  assert.equal((game.state() as RankingState).placed.cohost, null);
  // Their rank lands, at the same place as it happens: the seal opens on its own rank, not theirs.
  game.onCreatorSaid('Two.', Date.now());
  shown = game.state() as RankingState;
  assert.equal(shown.sealed, undefined);
  assert.deepEqual(shown.placed, { creator: 2, cohost: 2 });
  assert.equal(nameOf(shown.boards.cohost[1]), 'Thing A');
  assert.equal(shown.phase, 'placed');
  assert.match(cues.at(-1)!, /your sealed rank is open, and it shows Thing A at 2/);
  // They agree, and neither copied the other: it is told so, not that "they only copied you".
  assert.match(cues.at(-1)!, /Yours was sealed before they said a word.*nobody copied anybody/);
  assert.doesNotMatch(cues.at(-1)!, /they only copied you/);

  // The next one is the cohost's to place first: nothing is sealed.
  ahead += 30_000;
  game.tick();
  shown = game.state() as RankingState;
  assert.equal(nameOf(shown.current), 'Thing B');
  assert.equal(shown.sealed, undefined);
  game.onCohostMove('place_item', { rank: 3 });
  game.onAction({ kind: 'place', rank: 1 });
  // The last one has only one rank left for it: that is not a choice, and nothing is sealed either.
  ahead += 30_000;
  game.tick();
  assert.equal((game.state() as RankingState).sealed, undefined);
});

test('with no order of its own to go by, the cohost places after the creator as it always did', () => {
  const deck = { ...ranking, slots: 3, items: ['a', 'b', 'c'].map((id) => ({ id, name: `Thing ${id.toUpperCase()}` })) } as Deck;
  const game = createGame(deck, table().set, 'Gremlin', [], { moveFirst: true, order: ['a', 'b', 'c'] });
  game.start();
  ahead += 30_000;
  game.tick();
  assert.equal((game.state() as RankingState).sealed, undefined);
  game.onCreatorSaid('Two.', Date.now());
  assert.deepEqual((game.state() as RankingState).placed, { creator: 2, cohost: null });
  game.onCohostMove('place_item', { rank: 1 });
  assert.deepEqual((game.state() as RankingState).placed, { creator: 2, cohost: 1 });
});

test('a sealed rank that opens and is not said out loud is asked for, once', async () => {
  const deck = { ...ranking, slots: 3, items: ['a', 'b', 'c'].map((id) => ({ id, name: `Thing ${id.toUpperCase()}` })) } as Deck;
  const think = async (system: string) => (/how much THIS player wants/.test(system) ? 'Thing C | 9 | does the most for me\nThing A | 6 | fine but nothing special\nThing B | 2 | no use to anyone' : null);
  const play = async (linesAfter: string[]) => {
    const { set, asked } = table(think);
    const said = ['Ready to lose?'];
    set.recentLines = () => said;
    set.quietFor = () => 700;
    const game = createGame(deck, set, 'Gremlin', [], { moveFirst: true, order: ['a', 'b', 'c'] });
    await flush();
    await flush();
    game.start();
    ahead += 30_000;
    game.tick();
    game.onCreatorSaid('One.', Date.now());
    asked.length = 0;
    game.tick(); // nothing said yet: nothing to chase
    for (const line of linesAfter) {
      said.push(line);
      game.tick();
    }
    game.tick();
    return asked.filter((cue) => /have not said it out loud/.test(cue));
  };
  // It answers with its rank: nothing is asked.
  assert.equal((await play(['Two. You wasted your one.'])).length, 0);
  assert.equal((await play(['Second, and it is not close.'])).length, 0);
  // It talks about theirs and never says its own ("One? No, I am saving one."): asked, once.
  const chased = await play(['One? No, I am saving one.', 'You always do this.']);
  assert.equal(chased.length, 1);
  assert.match(chased[0]!, /open on the board at 2.*as your first word \("two"\)/);
});

test('the producer says so when they talk about the thing on the table and no move of theirs is taken', async () => {
  // Ranking: they argue about the item, on their go, and no rank is in.
  {
    const deck = { ...ranking, slots: 3, items: ['a', 'b', 'c'].map((id) => ({ id, name: `Thing ${id.toUpperCase()}` })) } as Deck;
    const { set, asked } = table();
    const shown: string[] = [];
    set.announce = (text) => void shown.push(text);
    let quiet = 0;
    set.quietFor = () => quiet;
    const game = createGame(deck, set, 'Gremlin', [], { moveFirst: true, order: ['a', 'b', 'c'] });
    game.start();
    quiet = 60_000;
    ahead += 30_000;
    game.tick(); // the first item is read: their go
    quiet = 0;
    asked.length = 0;
    game.onCreatorSaid('I am pretty sure you can turn that off.', Date.now());
    game.onCreatorSaid('I am pretty sure you can turn that off.', Date.now()); // heard again as it settles: one thing said
    ahead += 5000;
    game.onCreatorSaid('You are making up rules for things you know nothing about.', Date.now());
    ahead += 2000;
    quiet = 2000;
    game.tick();
    assert.deepEqual(shown, []); // not yet: it has not been long
    ahead += 2000;
    quiet = 0;
    game.tick();
    assert.deepEqual(shown, []); // and not while they are mid-sentence
    quiet = 1500;
    game.tick();
    assert.deepEqual(shown, ['Say your rank for Thing A, or tap it.']);
    assert.equal(asked.filter((cue) => /have not ranked it.*Ask them where it goes/.test(cue)).length, 1);
    // Once an item.
    ahead += 20_000;
    game.onCreatorSaid('And another thing about that power.', Date.now());
    game.tick();
    assert.equal(shown.length, 1);
    // A rank said plainly never gets this far.
    game.onCreatorSaid('Two.', Date.now());
    assert.equal((game.state() as RankingState).placed.creator, 2);
  }
  // Auction: the cohost holds the bid, and what they say is not read as a bid or a pass.
  {
    const random = Math.random;
    Math.random = () => 0.99;
    try {
      const { set } = table();
      const shown: string[] = [];
      set.announce = (text) => void shown.push(text);
      let quiet = 60_000;
      set.quietFor = () => quiet;
      const game = createGame(auction, set, 'Gremlin', [], { moveFirst: true });
      game.start();
      ahead += 3000;
      game.tick();
      const item = nameOf((game.state() as AuctionState).current);
      game.onCohostMove('place_bid', { amount: 5 });
      quiet = 0;
      game.onCreatorSaid('That is nuts, nobody needs that in a bunker.', Date.now());
      ahead += 5000;
      game.onCreatorSaid('What are you even going to do with it?', Date.now());
      ahead += 4000;
      quiet = 1500;
      game.tick();
      // (Where it stands, and nothing telling them to decide: 2026-11-25.)
      assert.deepEqual(shown, [`Gremlin holds ${item} at $5.`]);
      game.tick();
      assert.equal(shown.length, 1); // once for that bid
    } finally {
      Math.random = random;
    }
  }
});

test('the end of a game waits for the last word', async () => {
  // Ranking: what they said last, unanswered, is answered before the verdict.
  {
    const deck = { ...ranking, slots: 2, items: ['a', 'b'].map((id) => ({ id, name: `Thing ${id.toUpperCase()}` })) } as Deck;
    const { set, asked } = table();
    const game = createGame(deck, set, 'Gremlin', [], { moveFirst: true, order: ['a', 'b'] });
    game.start();
    ahead += 30_000;
    game.tick();
    game.onAction({ kind: 'place', rank: 1 });
    game.onCohostMove('place_item', { rank: 2 });
    ahead += 30_000;
    game.tick(); // the last one: one rank left each
    game.onCohostMove('place_item', { rank: 1 });
    game.onAction({ kind: 'place', rank: 2 });
    game.onCreatorSaid('What am I going to do with that? I already have the other one.', Date.now());
    asked.length = 0;
    ahead += 5000; // a moment later: what they said is still what was last said
    game.tick();
    assert.equal((game.state() as RankingState).phase, 'finished');
    assert.match(asked.at(-1)!, /^Just before the reader spoke they said: "What am I going to do with that\? I already have the other one\."\. You have not answered it: do that first/);
    assert.match(asked.at(-1)!, /Then: That was the last one/);
  }
  // Auction: the reader's closing line is read in a pause, not over an answer that is on its way.
  {
    const random = Math.random;
    Math.random = () => 0.99;
    try {
      const { set } = table();
      const read: string[] = [];
      set.read = (line) => (read.push(line), 1500);
      let quiet = 60_000;
      set.quietFor = () => quiet;
      const game = createGame(auction, set, 'Gremlin', [], { moveFirst: true });
      game.start();
      // The creator spends everything on the first thing: the other three are handed out, one at a
      // time and by name, and the game ends.
      ahead += 20_000;
      game.tick();
      game.onAction({ kind: 'bid', amount: 20 });
      game.onCohostMove('let_it_go', {});
      const handed = () => read.filter((line) => / goes to /.test(line)).length;
      for (let i = 0; i < 8 && handed() < 3; i++) {
        ahead += 20_000;
        game.tick();
      }
      assert.equal(handed(), 3);
      assert.equal((game.state() as AuctionState).phase, 'sold', 'not over until the reader has said so');
      const last = read.at(-1);
      // The last hand-out line is over, but the cohost is answering what they just said.
      ahead += 2500;
      quiet = 0;
      game.tick();
      assert.equal(read.at(-1), last);
      // A breath is not the end of it: the two of them get to go quiet about the last thing handed out.
      quiet = 800;
      game.tick();
      assert.equal(read.at(-1), last);
      // A pause: now.
      quiet = 2600;
      game.tick();
      assert.equal(read.at(-1), "That's the auction.");
      assert.equal((game.state() as AuctionState).phase, 'finished');
      const count = read.length;
      game.tick();
      assert.equal(read.length, count); // once
    } finally {
      Math.random = random;
    }
  }
});

test('a side with one note on it is asked for again, and the fuller answer is kept', async () => {
  let calls = 0;
  const think = async (_system: string, user: string) => {
    if (/how much THIS player wants/.test(_system)) return null;
    calls += 1;
    const name = /Item: (.+)/.exec(user)![1]!;
    // The first answer has one thing in its favour; the second has two.
    return calls === 1 ? `FOR USE: use of ${name}\nAGAINST LIMIT: catch of ${name}\nAGAINST STILL: gap in ${name}` : `FOR USE: use of ${name}\nFOR SPARES: spares of ${name}\nAGAINST LIMIT: catch of ${name}\nAGAINST STILL: gap in ${name}`;
  };
  const items = [{ id: 'a', name: 'Thing A' }];
  const notes = prepareArguments(table(think).set, items, 'Game: test.');
  for (let i = 0; i < 6; i++) await flush();
  assert.equal(calls, 2);
  assert.deepEqual(notes.of(items[0]!)!.for, ['use of Thing A', 'spares of Thing A']);
  assert.ok(!isThin(notes.of(items[0]!)!));
  // Two on each side the first time: nothing more is asked.
  calls = 5;
  const full = prepareArguments(table(think).set, [{ id: 'b', name: 'Thing B' }], 'Game: test.');
  for (let i = 0; i < 6; i++) await flush();
  assert.equal(calls, 6);
  assert.equal(full.of({ id: 'b', name: 'Thing B' })!.for.length, 2);
});

test('a place apart is argued in full: something to give them and something to press them on', async () => {
  const deck = { ...ranking, slots: 3, items: ['a', 'b', 'c'].map((id) => ({ id, name: `Thing ${id.toUpperCase()}` })) } as Deck;
  const { set } = table(tagged);
  const game = createGame(deck, set, 'Gremlin', [], { moveFirst: true, order: ['a', 'b', 'c'] });
  await flush();
  await flush();
  game.start();
  ahead += 30_000;
  game.tick();
  game.onAction({ kind: 'place', rank: 2 });
  const result = game.onCohostMove('place_item', { rank: 1 }) as { result?: string };
  assert.match(result.result ?? '', /You are a place apart, and a place is worth fighting for/);
  assert.match(result.result ?? '', /True things about Thing A.*use of Thing A/);
  assert.match(result.result ?? '', /The real catch with Thing A: catch of Thing A\. When they bring that up, admit it in a word/);
  assert.match(result.result ?? '', /One thing to press them on when they push back, as a question of your own: the hater of Thing A\./);
});
