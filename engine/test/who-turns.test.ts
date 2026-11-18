import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck, WhoAmIState } from '@yapped/shared';
import { createGame, type Set } from '../src/game/game.js';
import { givesUp, leader } from '../src/game/who-am-i-turns.js';

const deck: Deck = {
  id: 'who-test',
  title: 'Guess your hero',
  format: 'who-am-i',
  noun: 'hero',
  rounds: 2,
  openers: ['Am I a guy?', 'Do I fly?', 'Am I from space?', 'Do I wear a mask?', 'Am I a villain?', 'Am I rich?', 'Am I strong?', 'Am I fast?', 'Am I green?', 'Am I old?', 'Do I have a hammer?', 'Am I funny?', 'Am I a god?', 'Am I a team?'],
  items: ['Thor', 'Hulk', 'Loki', 'Groot'].map((name) => ({ id: name.toLowerCase(), name })),
};

function table() {
  const cues: string[] = [];
  const asked: string[] = [];
  const said: string[] = ['Ready to lose?'];
  const read: string[] = [];
  const set: Set = {
    announce: () => undefined,
    read: (line) => (read.push(line), 0),
    sound: () => undefined,
    cue: (text, respond) => void (cues.push(text), respond && asked.push(text)),
    publish: () => undefined,
    recentLines: () => said,
    interject: () => undefined,
    creatorTalkingFor: () => 0,
    quietFor: () => 60_000,
    pace: () => 1,
    judgeBid: async () => null,
  };
  return { set, cues, asked, said, read };
}
const shown = (game: ReturnType<typeof createGame>) => game.state() as WhoAmIState;
let clock = 0;
const at = () => Date.now() + (clock += 10);

test('the creator guesses first: every question is counted once, and naming the card settles it', () => {
  const { set, asked, read } = table();
  const game = createGame(deck, set, 'Gremlin');
  game.start();
  game.tick(); // the first card goes on
  let state = shown(game);
  assert.equal(read.at(-1), 'Guess your hero.');
  assert.equal(state.guesser, 'creator');
  assert.equal(state.phase, 'asking');
  // Their own card is not shown to them while they are guessing it, and the cohost has none this turn.
  assert.deepEqual(state.cards, { creator: null, cohost: null });
  const card = /It says: (\w+)\./.exec(asked.at(-1)!)![1]!;
  assert.match(asked.at(-1)!, /You have no card this turn/);

  const first = at();
  game.onCreatorSaid('Am I', first);
  game.onCreatorSaid('Am I a guy?', first); // the same sentence, heard again as it grows: one question
  game.onCreatorSaid('Do I fly?', at());
  game.onCreatorSaid('Okay. That is interesting.', at()); // talk is not a question
  game.onCreatorSaid('Can I get a hint?', at()); // a hint costs one
  assert.equal(shown(game).questions.creator, 3);
  // On its side, the cohost has nothing to ask: it is sent back to answering.
  assert.match((game.onCohostMove('my_next_question', { their_answer: 'none' }) as { result: string }).result, /THEIR turn to guess, not yours/);
  // A wrong name costs a question and gets a no.
  const wrong = deck.items.find((item) => item.name !== card)!.name;
  game.onCreatorSaid(`Am I ${wrong}?`, at());
  assert.match((game.onCohostMove('creator_guessed', { name: wrong }) as { result: string }).result, /answer is no/);
  assert.equal(shown(game).phase, 'asking');
  // The right one settles the card.
  game.onCreatorSaid(`Am I ${card}?`, at());
  state = shown(game);
  assert.equal(state.phase, 'solved');
  assert.deepEqual(state.tally!.creator, [{ card, questions: 5, gaveUp: false }]);
  assert.equal(state.cards.creator?.name, card); // shown now
  assert.equal(state.lastResult?.winner, 'creator');
  assert.equal(state.score.creator, 1);
});

test('then the cohost guesses: its questions are handed to it, a right guess is the creator\'s to confirm, and it gives up when it is out', () => {
  const { set, asked, said, read } = table();
  const game = createGame(deck, set, 'Gremlin');
  game.start();
  game.tick();
  game.onCreatorSaid('I give up.', at()); // the creator gives up on the first card without a question
  let state = shown(game);
  assert.deepEqual(state.tally!.creator.map((one) => [one.questions, one.gaveUp]), [[0, true]]);
  assert.equal(state.lastResult?.winner, null);
  // The cohost heard them. If its next line does not tell them what the card was, it is told to.
  const before = asked.length;
  said.push('Already? That was nothing.');
  game.tick();
  assert.equal(asked.length, before + 1);
  assert.match(asked.at(-1)!, /The producer heard them\. They gave up/);

  game.onAction({ kind: 'next' }); // the next card, on the cohost's head
  state = shown(game);
  assert.equal(read.at(-1), "Gremlin's turn.");
  assert.equal(state.guesser, 'cohost');
  const card = state.cards.cohost!.name; // the creator can see it
  assert.doesNotMatch(asked.at(-1)!, new RegExp(card)); // and the cohost is never told
  assert.match(asked.at(-1)!, /call my_next_question now/);

  // Its questions come from the picker; each one it says is counted.
  const first = game.onCohostMove('my_next_question', { their_answer: 'none' }) as { result: string };
  const question = /"([^"]+\?)"/.exec(first.result)![1]!;
  assert.ok(deck.openers!.includes(question));
  said.push(`Alright. ${question}`);
  game.tick();
  assert.equal(shown(game).questions.cohost, 1);
  game.onCreatorSaid('Yes.', at());
  // The creator's moves are not on this turn.
  assert.match((game.onCohostMove('creator_gave_up', {}) as { result: string }).result, /YOUR turn to guess/);
  // A wrong name: it counts, and the creator's "no" settles it.
  const wrong = deck.items.find((item) => item.name !== card)!.name;
  game.onCohostMove('guess_my_card', { name: wrong });
  said.push(`Am I ${wrong}?`);
  game.tick();
  game.onCreatorSaid('No.', at() + 1000);
  assert.equal(shown(game).phase, 'asking');
  assert.equal(shown(game).questions.cohost, 2);
  // The right name, and they say yes: settled, with the count.
  game.onCohostMove('guess_my_card', { name: card });
  said.push(`Am I ${card}?`);
  game.tick();
  game.onCreatorSaid('Yes, finally.', at() + 1000);
  state = shown(game);
  assert.equal(state.phase, 'solved');
  assert.deepEqual(state.tally!.cohost, [{ card, questions: 3, gaveUp: false }]);

  // Second round: the creator gets theirs by hand, then the cohost runs out of questions and gives up.
  game.onAction({ kind: 'next' });
  assert.equal(shown(game).guesser, 'creator');
  assert.equal(read.at(-1), 'Your turn.');
  game.onCreatorSaid('Am I strong?', at());
  game.onAction({ kind: 'got-it', by: 'cohost' }); // not the one guessing: nothing happens
  assert.equal(shown(game).phase, 'asking');
  game.onAction({ kind: 'got-it', by: 'creator' });
  assert.equal(shown(game).phase, 'solved');
  game.onAction({ kind: 'next' });
  assert.equal(shown(game).guesser, 'cohost');
  let out = '';
  for (let i = 0; i < 14 && shown(game).phase === 'asking'; i++) {
    const move = game.onCohostMove('my_next_question', { their_answer: i ? 'no' : 'none' }) as { result: string };
    if (shown(game).phase !== 'asking') {
      out = move.result;
      break;
    }
    const next = /"([^"]+\?)"/.exec(move.result)![1]!;
    said.push(next);
    game.tick();
    game.onCreatorSaid('No.', at());
  }
  state = shown(game);
  assert.match(out, /You are out: twelve questions and you could not get it\. Give up out loud/);
  assert.equal(state.phase, 'finished');
  assert.deepEqual(state.tally!.cohost.map((one) => [one.questions, one.gaveUp]), [[3, false], [12, true]]);
  // The verdict goes by the tally: one card each, and the creator's took fewer questions.
  assert.match(out, /That was the last card\. The tally\..*On the tally they won/);
});

test('who is ahead on the tally, and what counts as giving up', () => {
  const one = (questions: number, gaveUp = false) => ({ card: 'X', questions, gaveUp });
  assert.equal(leader({ creator: [one(5)], cohost: [one(9)] }), 'creator');
  assert.equal(leader({ creator: [one(5), one(3, true)], cohost: [one(9), one(12)] }), 'cohost'); // more cards worked out beats fewer questions
  assert.equal(leader({ creator: [one(4)], cohost: [one(4)] }), null);
  for (const line of ['I give up.', 'Okay I give up, what is it?', 'Just tell me who I am.', "I'm out."]) assert.ok(givesUp(line), line);
  for (const line of ['Do I give up easily?', 'Am I someone who quits?', 'I have no idea, am I a guy?', 'What am I supposed to ask?']) assert.ok(!givesUp(line), line);
});
