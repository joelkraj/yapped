import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck, TopTenState } from '@yapped/shared';
import { check } from '../src/game/decks.js';
import { createGame, type Set } from '../src/game/game.js';
import { assemble } from '../src/game/deck-writer.js';
import { MISSES_ALLOWED, topTenLeader } from '../src/game/top-ten.js';
import { gameBoardsFor, type SessionEvent } from '../src/render/autoedit.js';

const heroes = ['Superman', 'Spider-Man', 'Batman', 'Iron Man', 'Wonder Woman', 'The Hulk', 'Captain America', 'Wolverine', 'Thor', 'Deadpool'];
const states = ['Alaska', 'Texas', 'California', 'Montana', 'New Mexico', 'Arizona', 'Nevada', 'Colorado', 'Oregon', 'Wyoming'];
const deck: Deck = {
  id: 'top10-test',
  title: 'Guess the top 10',
  format: 'top-ten',
  lists: ['most recognizable superheroes', 'biggest states'],
  items: [...heroes.map((name) => ({ id: `h-${name}`, name, ...(name === 'The Hulk' ? { aliases: ['Hulk'] } : {}) })), ...states.map((name) => ({ id: `s-${name}`, name }))],
};

function table(think?: Set['think']) {
  const asked: string[] = [];
  const notes: string[] = [];
  const said: string[] = ['Ready to lose?'];
  const read: string[] = [];
  const sounds: string[] = [];
  const set: Set = {
    announce: () => undefined,
    read: (line) => (read.push(line), 0),
    sound: (name) => void sounds.push(name),
    cue: (text, respond) => void (respond ? asked : notes).push(text),
    publish: () => undefined,
    recentLines: () => said,
    interject: () => undefined,
    creatorTalkingFor: () => 0,
    quietFor: () => 60_000,
    pace: () => 1,
    judgeBid: async () => null,
    ...(think ? { think } : {}),
  };
  return { set, asked, notes, said, read, sounds };
}
const shown = (game: ReturnType<typeof createGame>) => game.state() as TopTenState;
// The heroes first, then the states.
const order = { order: ['h-Superman', 's-Alaska'] };
let clock = 0;
const at = () => Date.now() + (clock += 10);
const settle = () => new Promise((resolve) => setTimeout(resolve, 1100));

test('the creator guesses a list: each name on it goes up at its place, and the rest stays hidden from them', () => {
  const { set, asked, read, sounds } = table();
  const game = createGame(deck, set, 'Gremlin', [], order);
  game.start();
  game.tick();
  let state = shown(game);
  assert.equal(read.at(-1), 'Guess the top ten most recognizable superheroes.');
  assert.equal(state.guesser, 'creator');
  assert.equal(state.phase, 'guessing');
  assert.ok(state.found.every((slot) => slot === null));
  assert.equal(state.answers, null); // their own list is not sent to their screen
  assert.match(asked.at(-1)!, /first place first: 1\. Superman, 2\. Spider-Man, 3\. Batman/); // the cohost is told all of it

  const line = at();
  game.onCreatorSaid("Let's start with the obvious one. Superman.", line);
  game.onCreatorSaid("Let's start with the obvious one. Superman. And Batman, and the Hulk.", line); // the same line, grown: three names in it
  state = shown(game);
  assert.deepEqual(state.found.map((slot) => slot?.name ?? null).slice(0, 6), ['Superman', null, 'Batman', null, null, 'The Hulk']);
  assert.equal(sounds.filter((name) => name === 'lock').length, 3);
  // The cohost reporting a name: on the list, already up, and not on it.
  assert.match((game.onCohostMove('creator_named', { name: 'Thor' }) as { result: string }).result, /Thor is on the list, at number 9\. 4 of 10 found, 0 wrong/);
  assert.match((game.onCohostMove('creator_named', { name: 'Batman' }) as { result: string }).result, /already up/);
  assert.match((game.onCohostMove('creator_named', { name: 'Black Panther' }) as { result: string }).result, /Black Panther is not on the list\. That is one wrong of the five/);
  game.onCohostMove('creator_named', { name: 'black panther' }); // said again: one miss, not two
  assert.deepEqual(shown(game).misses, ['Black Panther']);
  // It is not the cohost's list: it is sent back to judging.
  assert.match((game.onCohostMove('my_next_guess', {}) as { result: string }).result, /THEIRS to guess, not yours/);
  // They give up: the list is over, all of it is shown, and the tally has it.
  game.onCreatorSaid('I give up.', at());
  state = shown(game);
  assert.equal(state.phase, 'solved');
  assert.deepEqual(state.tally.creator, [{ list: 'most recognizable superheroes', found: 4, misses: 1, gaveUp: true }]);
  assert.equal(state.answers!.length, 10);
  assert.match(asked.at(-1)!, /they gave up, with 4 of 10 found\. What they never got: 2\. Spider-Man, 4\. Iron Man/);
});

test('a miss is counted by the producer from what the creator said, and the fifth one ends the list', async () => {
  // A small model reads each settled line for names put forward as guesses.
  const judged: string[] = [];
  const think = async (_system: string, user: string) => {
    judged.push(user);
    return /Flash/.test(user) ? 'The Flash' : /Strange and Ant/.test(user) ? 'Doctor Strange\nAnt-Man' : /Aquaman/.test(user) ? 'Aquaman' : /Robin/.test(user) ? 'Robin' : 'NONE';
  };
  const { set, asked, notes } = table(think);
  const game = createGame(deck, set, 'Gremlin', [], order);
  game.start();
  game.tick();
  game.onCreatorSaid("I'm going to come back to Black Panther.", at()); // talk, not a guess
  await settle();
  assert.deepEqual(shown(game).misses, []);
  game.onCreatorSaid('Maybe the Flash.', at());
  await settle();
  assert.deepEqual(shown(game).misses, ['The Flash']);
  assert.match(notes.at(-1)!, /The Flash is not on the list\. That is one wrong of the five/);
  game.onCreatorSaid('Doctor Strange and Ant-Man.', at());
  game.onCreatorSaid('Aquaman?', at());
  await settle();
  assert.equal(shown(game).misses.length, 4);
  assert.equal(shown(game).phase, 'guessing');
  game.onCreatorSaid('Robin.', at());
  await settle();
  const state = shown(game);
  assert.equal(state.phase, 'solved');
  assert.deepEqual(state.tally.creator, [{ list: 'most recognizable superheroes', found: 0, misses: MISSES_ALLOWED, gaveUp: false }]);
  assert.match(asked.at(-1)!, /Their turn is over: that was wrong name number five, which is all they get, with 0 of 10 found/);
  assert.ok(judged.length >= 5);
});

test('then the cohost guesses a list it is never told, from a hand of names: most of the list, and some that only sound right', async () => {
  const random = Math.random;
  Math.random = () => 0.99; // nine of the ten come to it, the best known first
  try {
    // With a model to ask, some near misses are dealt in among them.
    const think = async (system: string) => (/NOT among the ten/.test(system) ? '1. Florida\n- Ohio\nNew York\nWashington\nUtah\nTexas\nIdaho' : 'NONE');
    const { set, asked, read, sounds } = table(think);
    const game = createGame(deck, set, 'Gremlin', [], order);
    game.start();
    game.tick();
    for (const name of heroes.slice(0, 7)) game.onCreatorSaid(`${name}.`, at());
    game.onAction({ kind: 'give-up' });
    game.onAction({ kind: 'next' });
    await new Promise((resolve) => setImmediate(resolve));
    let state = shown(game);
    assert.equal(read.at(-1), 'Guess the top ten biggest states.');
    assert.equal(state.guesser, 'cohost');
    assert.equal(state.answers!.length, 10); // the creator is shown all of it
    assert.doesNotMatch(asked.at(-1)!, /Alaska|Texas|Wyoming/); // the cohost is told none of it
    assert.match(asked.at(-1)!, /call my_next_guess first, without a word/);

    // Each guess is handed to it with the verdict.
    const first = game.onCohostMove('my_next_guess', {}) as { result: string; mustSay: string[] };
    assert.match(first.result, /Your guess is Alaska, and it is ON THE LIST, at number 1\. That is 1 of 10, with 0 wrong/);
    assert.deepEqual(first.mustSay, ['alaska']);
    assert.match((game.onCohostMove('creator_named', { name: 'Ohio' }) as { result: string }).result, /YOURS to guess/);
    const said: string[] = [];
    let last = '';
    while (shown(game).phase === 'guessing') {
      last = (game.onCohostMove('my_next_guess', {}) as { result: string }).result;
      said.push(/Your guess is (.+?), and it is (ON|NOT)/.exec(last)!.slice(1, 3).join(' '));
    }
    // A near miss from its third guess on, another soon after, and more when what it knows has run out.
    assert.deepEqual(said, ['Texas ON', 'California ON', 'Florida NOT', 'Montana ON', 'Ohio NOT', 'New Mexico ON', 'Arizona ON', 'Nevada ON', 'Colorado ON', 'Oregon ON', 'New York NOT', 'Washington NOT', 'Utah NOT']);
    state = shown(game);
    assert.equal(state.phase, 'finished');
    assert.equal(sounds.at(-1), 'reveal');
    assert.deepEqual(state.tally.cohost, [{ list: 'biggest states', found: 9, misses: 5, gaveUp: false }]);
    assert.match(last, /Your turn is over: that was wrong name number five, which is all you get, with 9 of 10 found\. What you never got: 10\. Wyoming/);
    assert.match(last, /That was the last list\. The tally\..*On the tally you won/);
    assert.equal(topTenLeader(state.tally), 'cohost');

    // With no model to ask, it has what it knows and nothing else: when that runs out, it gives up.
    const plain = table();
    const bare = createGame(deck, plain.set, 'Gremlin', [], order);
    bare.start();
    bare.tick();
    bare.onAction({ kind: 'give-up' });
    bare.onAction({ kind: 'next' });
    let out = '';
    while (shown(bare).phase === 'guessing') out = (bare.onCohostMove('my_next_guess', {}) as { result: string }).result;
    assert.deepEqual(shown(bare).tally.cohost, [{ list: 'biggest states', found: 9, misses: 0, gaveUp: true }]);
    assert.match(out, /nothing more is coming to you, so you give up, out loud, with 9 of 10 found/);
  } finally {
    Math.random = random;
  }
  // Between equals on what was found, fewer wrong names wins.
  const one = (found: number, misses: number) => ({ list: 'x', found, misses, gaveUp: false });
  assert.equal(topTenLeader({ creator: [one(7, 1)], cohost: [one(7, 4)] }), 'creator');
  assert.equal(topTenLeader({ creator: [one(7, 1)], cohost: [one(7, 1)] }), null);
});

test('a game it plainly lost ends on one line that says so, not on a biased verdict', () => {
  // (Until 2026-11-25 it was told "they won, and you do not accept it" and asked for a biased verdict.
  // The creator's decision: when it is over and it plainly lost, it says so in one line and means it.)
  const { set, asked } = table();
  const game = createGame(deck, set, 'Gremlin', [], order);
  game.start();
  game.tick();
  for (const name of heroes) game.onCreatorSaid(`${name}.`, at());
  assert.equal(shown(game).phase, 'solved');
  game.onAction({ kind: 'next' });
  game.onAction({ kind: 'give-up' });
  assert.equal(shown(game).phase, 'finished');
  assert.equal(topTenLeader(shown(game).tally), 'creator');
  const last = asked.at(-1)!;
  assert.match(last, /On the tally they won\. It is over and you plainly lost: after your reaction, say so in one line, eight words or fewer, and mean it\. No excuse, no summary, no thanks, no sign-off\./);
  assert.doesNotMatch(last, /do not accept|biased verdict/);
  // Nor the blow-up the losing has built up. (Review of 2026-11-25.)
  assert.doesNotMatch(last, /furious|getting to you|losing it/);
});

test('a top ten deck is checked, written from the writer\'s reply, and drawn in the cut video', () => {
  assert.throws(() => check({ ...deck, lists: ['only one'] } as Deck, 'x.json'), /at least two lists/);
  assert.throws(() => check({ ...deck, items: deck.items.slice(0, 15) } as Deck, 'x.json'), /10 entries for each of its lists/);
  const list = (of: string, names: string[]) => ({ of, items: names.map((name) => ({ name, aliases: [`${name} alias`] })) });
  const written = assemble({ format: 'top-ten', theme: 'heroes' }, JSON.stringify({ title: 'Guess the top 10: heroes', lists: [list('most recognizable superheroes', heroes), list('biggest states', states), list('a short one', heroes.slice(0, 6))] }), 'top10-heroes-ab12');
  assert.equal(written.format, 'top-ten');
  if (written.format !== 'top-ten') return;
  assert.deepEqual(written.lists, ['most recognizable superheroes', 'biggest states']); // the short list is not kept
  assert.equal(written.items.length, 20);
  assert.equal(new Set(written.items.map((entry) => entry.id)).size, 20);
  assert.equal(written.items[10]!.name, 'Alaska');

  // The board in the Short: each side is that player's own list, filling in as they find it.
  const event = (entry: Omit<SessionEvent, 'type'>): SessionEvent => ({ type: 'game', ...entry });
  const board = (found: string[], all: string[]) => all.map((name) => (found.includes(name) ? name : null));
  const frames = gameBoardsFor(
    [
      event({ t: 1, format: 'top-ten', phase: 'guessing', guesser: 'creator', list: 'most recognizable superheroes', size: 10, misses: [], boards: { creator: board([], heroes), cohost: [] } }),
      event({ t: 5, format: 'top-ten', phase: 'guessing', guesser: 'creator', list: 'most recognizable superheroes', size: 10, misses: ['The Flash'], boards: { creator: board(['Superman', 'Batman'], heroes), cohost: [] } }),
    ],
    [],
    { creator: 'Joel', cohost: 'Gremlin' },
    9,
  );
  assert.equal(frames.length, 2);
  assert.equal(frames[1]!.title, 'GUESS THE TOP 10');
  assert.equal(frames[1]!.center?.label, 'most recognizable superheroes');
  assert.equal(frames[1]!.center?.meta, 'NOT ON IT: The Flash');
  assert.equal(frames[1]!.sides.creator.stat, '2 / 10 • 1 WRONG');
  assert.deepEqual(frames[1]!.sides.creator.slots.slice(0, 3).map((slot) => `${slot.meta} ${slot.label}`), ['#1 Superman', '#2 OPEN', '#3 Batman']);
  assert.equal(frames[1]!.sides.cohost.stat, 'UP NEXT');
});
