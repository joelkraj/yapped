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
  const announced: string[] = [];
  const set: Set = {
    announce: (line) => void announced.push(line),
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
  return { set, cues, asked, said, read, announced };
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
  game.onCreatorSaid('Do I fly?', at()); // repeating it later does not pad the tally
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
  game.onCreatorSaid(`Am I ${wrong}?`, at());
  assert.equal(shown(game).questions.creator, 4); // the same wrong name is still only one attempt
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
  said.push(question); // a second delivery of the same question is not a second tally mark
  game.tick();
  assert.equal(shown(game).questions.cohost, 1);
  game.onCreatorSaid('Yes.', at());
  // The creator's moves are not on this turn.
  assert.match((game.onCohostMove('creator_gave_up', {}) as { result: string }).result, /YOUR turn to guess/);
  // A wrong name counts once. Even a mistaken "yes" from the human cannot award the card.
  const wrong = deck.items.find((item) => item.name !== card)!.name;
  game.onCohostMove('guess_my_card', { name: wrong });
  said.push(`Am I ${wrong}?`);
  game.tick();
  const wrongRuling = at() + 1000;
  game.onCreatorSaid('Yes.', wrongRuling);
  game.onCreatorSaid('No.', wrongRuling); // a contradictory transcript revision cannot settle it twice
  assert.equal(shown(game).phase, 'asking');
  assert.equal(shown(game).questions.cohost, 2);
  assert.match(read.at(-1)!, /Referee correction.*not correct/i);
  assert.match((game.onCohostMove('guess_my_card', { name: wrong }) as { result: string }).result, /already tried.*Do not say or answer that guess again/i);
  said.push(`Still, am I ${wrong}?`);
  game.tick();
  assert.equal(shown(game).questions.cohost, 2);
  assert.equal((game.logEntry() as { learned: string[] }).learned.filter((fact) => fact.includes(wrong)).length, 1);
  // The right name gets the cohost's credit even if the human mistakenly rejects it.
  game.onCohostMove('guess_my_card', { name: card });
  said.push(`Am I ${card}?`);
  game.tick();
  game.onCreatorSaid('No.', at() + 1000);
  state = shown(game);
  assert.equal(state.phase, 'solved');
  assert.deepEqual(state.tally!.cohost, [{ card, questions: 3, gaveUp: false }]);
  assert.match(read.at(-1)!, new RegExp(`Referee correction.*${card}`, 'i'));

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
  assert.match(out, /That was the last card\. The tally\..*they won overall/);
  assert.doesNotMatch(out, /end the game with ONE biased verdict/i);
});

test('a queued guess cannot be ruled on until that name is spoken, and silence is not a ruling', () => {
  const { set, announced, read, said } = table();
  const game = createGame(deck, set, 'Gremlin');
  game.start();
  game.tick();
  game.onCreatorSaid('I give up.', at());
  game.onAction({ kind: 'next' });
  const card = shown(game).cards.cohost!.name;

  game.onCohostMove('guess_my_card', { name: card }); // prepared, but not yet said
  said.push('Do I wear green?'); // the replay race: a different question came out first
  game.tick();
  game.onCreatorSaid('Yes.', at() + 1000); // this rules on green, not on the queued name
  assert.equal(shown(game).phase, 'asking');
  assert.equal(shown(game).questions.cohost, 1);
  assert.deepEqual(shown(game).tally!.cohost, []);
  const duplicate = game.onCohostMove('guess_my_card', { name: card }) as { result: string };
  assert.match(duplicate.result, /already queued but has not been heard yet/);
  const pickerRetry = () => game.onCohostMove('my_next_question', {}) as { result: string; quiet?: boolean };
  assert.match(pickerRetry().result, /already queued but has not been heard yet/);

  said.push(`Am I ${card}?`);
  assert.equal(pickerRetry().quiet, true);
  game.tick(); // table() reports long silence; that may remind, but must not reveal or settle
  assert.equal(shown(game).phase, 'asking');
  assert.equal(shown(game).questions.cohost, 2);
  assert.match(announced.at(-1)!, /answer Gremlin's guess yes or no/i);
  const reminders = announced.length;
  game.tick();
  assert.equal(announced.length, reminders); // one reminder only
  assert.equal(shown(game).phase, 'asking');
  game.onCreatorSaid('Kind of.', at() + 1000); // a hedge is not a rejection of the named guess
  assert.equal(shown(game).phase, 'asking');

  game.onCreatorSaid('No.', at() + 1000);
  assert.equal(shown(game).phase, 'solved');
  assert.deepEqual(shown(game).tally!.cohost, [{ card, questions: 2, gaveUp: false }]);
  assert.match(read.at(-1)!, new RegExp(`Referee correction.*${card}`, 'i'));
  assert.deepEqual((game.logEntry() as { learned: string[] }).learned, ['Do I wear green? yes']);
});

test('a between-card tool call cannot claim a move or consume the confirmation owed to the creator', () => {
  const { set, said, read, cues } = table();
  const game = createGame(deck, set, 'Gremlin');
  game.start();
  game.tick();
  const card = (game.logEntry().cards as { creator: string }).creator;
  game.onCreatorSaid(`Am I ${card}?`, at());
  assert.equal(shown(game).phase, 'solved');
  const blocked = game.onCohostMove('my_next_question', {}) as { ok: boolean; reason: string };
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason, /No card is in play/i);
  const report = (name: string) => game.onCohostMove('creator_guessed', { name }) as { ok: boolean; quiet?: boolean };
  assert.equal(report(`Red ${card}`).ok, false);
  assert.equal((game.onCohostMove('creator_gave_up', {}) as { ok: boolean }).ok, false);
  const confirmed = game.onCohostMove('creator_guessed', { name: card }) as { result: string };
  assert.match(confirmed.result, /They got it/);
  assert.doesNotMatch(confirmed.result, /sore line|your excuse/i);
  assert.equal(report(card).quiet, true);
  assert.deepEqual(shown(game).tally!.creator, [{ card, questions: 1, gaveUp: false }]);

  said.push('Ha, cheat? I play fair. Let\'s see: Am I human?');
  game.onCohostSaid!(said.at(-1)!);
  assert.match(cues.at(-1)!, /No card is in play/);
  game.onCreatorSaid("It isn't your turn. Did I do good?", at());
  assert.equal(shown(game).phase, 'solved');
  game.onCreatorSaid("All right, man. Let's see if you do better and don't cheat this time.", at());
  assert.equal(read.at(-1), "Gremlin's turn.");
  assert.equal(shown(game).guesser, 'cohost');
  game.tick();
  assert.equal(shown(game).questions.cohost, 0); // the line before the deal stays on that side of it
  const opening = game.onCohostMove('my_next_question', {}) as { result: string };
  assert.match(opening.result, /Your next question/);
});

test('a correct report after a spoken confirmation is quiet, including a card alias', () => {
  const { set, said } = table();
  const items = deck.items.map((item, i) => ({ ...item, aliases: [`Nickname ${i}`] }));
  const game = createGame({ ...deck, items }, set, 'Gremlin');
  game.start();
  game.tick();
  const card = (game.logEntry().cards as { creator: string }).creator;
  const alias = items.find((item) => item.name === card)!.aliases[0]!;
  game.onCreatorSaid(`Am I ${card}?`, at());
  said.push('Yes.');
  game.tick();
  const report = () => game.onCohostMove('creator_guessed', { name: alias }) as { ok: boolean; quiet?: boolean };
  assert.equal(report().ok, true);
  assert.equal(report().quiet, true);
  game.onAction({ kind: 'next' });
  assert.equal(report().quiet, true);
  assert.equal(shown(game).questions.cohost, 0);
  assert.deepEqual(shown(game).tally!.creator, [{ card, questions: 1, gaveUp: false }]);
});

test('reported names cost one guess even when the creator transcript arrives later', () => {
  const { set } = table();
  const game = createGame(deck, set, 'Gremlin');
  game.start();
  game.tick();
  const card = (game.logEntry().cards as { creator: string }).creator;
  const wrong = deck.items.find((item) => item.name !== card)!.name;
  for (const name of [wrong, card]) {
    game.onCohostMove('creator_guessed', { name });
    game.onCreatorSaid(`Am I ${name}?`, at());
  }
  assert.deepEqual(shown(game).tally!.creator, [{ card, questions: 2, gaveUp: false }]);
});

test('picker retries keep an unspoken clue, go quiet once heard and consume a human answer once', () => {
  const { set, said } = table();
  const game = createGame(deck, set, 'Gremlin');
  game.start();
  game.tick();
  game.onCreatorSaid('I give up.', at());
  game.onAction({ kind: 'next' });
  const pick = (answer: string) => game.onCohostMove('my_next_question', { their_answer: answer }) as { result: string; quiet?: boolean };
  const opener = pick('none');
  assert.deepEqual(pick('none'), opener);
  const first = /"([^"]+\?)"/.exec(opener.result)![1]!;
  said.push(first); // the tool call can precede tick()
  assert.equal(pick('none').quiet, true);
  game.tick();
  game.onCreatorSaid('No.', at());
  const second = /"([^"]+\?)"/.exec(pick('no').result)![1]!;
  assert.notEqual(second, first);
  said.push(second);
  game.tick();
  assert.equal(pick('no').quiet, true); // old tool reply with the same arguments
  game.onCreatorSaid('No.', at());
  const third = pick('no'); // an actual second no is fresh
  assert.match(third.result, /Your next question/);
  assert.deepEqual(game.logEntry().learned, [`${first} no`, `${second} no`]);
  assert.equal(shown(game).questions.cohost, 2);
  const thirdQuestion = /"([^"]+\?)"/.exec(third.result)![1]!;
  said.push(thirdQuestion);
  game.onCreatorSaid('No.', at()); // fast answer before tick(), with the same words as the last one
  assert.match(pick('no').result, /Your next question/);
  assert.equal(shown(game).questions.cohost, 3);
});

test('clipped starts and reworded powers clues leave room for a distinct follow-up', () => {
  const { set, said } = table();
  const game = createGame(deck, set, 'Gremlin');
  game.start();
  game.tick();
  const started = at();
  game.onCreatorSaid('Perfect. Am I', started);
  assert.equal(shown(game).questions.creator, 0);
  game.onCreatorSaid('Perfect. Am I old?', started);
  assert.equal(shown(game).questions.creator, 1);
  game.onCreatorSaid('I give up.', at());
  const card = (game.logEntry().cards as { creator: string }).creator;
  assert.equal((game.onCohostMove('creator_guessed', { name: card }) as { ok: boolean }).ok, false);
  const giveUp = () => game.onCohostMove('creator_gave_up', {}) as { ok: boolean; quiet?: boolean };
  assert.equal(giveUp().ok, true);
  assert.equal(giveUp().quiet, true);
  game.onAction({ kind: 'next' });
  for (const [line, count] of [
    ['Perfect. Am I', 0], ['Well, am I a?', 0], ['Do I have superpowers?', 1],
    ['Do I have powers?', 1], ['Do I have any super powers?', 1],
    ['Do I have fire powers?', 2], ['Do I have ice powers?', 3], ['Am I old?', 4],
  ] as const) {
    said.push(line);
    game.tick();
    assert.equal(shown(game).questions.cohost, count, line);
  }
  const learned = game.logEntry().learned as string[];
  assert.ok(learned.every((fact) => !fact.includes('Perfect') && !fact.includes('Well')));
});

test('a quick ruling over the tail of the spoken guess is kept when it cannot belong to a prior question', () => {
  const { set, said } = table();
  const game = createGame(deck, set, 'Gremlin');
  game.start();
  game.tick();
  game.onCreatorSaid('I give up.', at());
  game.onAction({ kind: 'next' });
  const card = shown(game).cards.cohost!.name;

  game.onCohostMove('guess_my_card', { name: card });
  const justBeforeTick = Date.now();
  game.onCreatorSaid('Yes.', justBeforeTick); // starts over the audio tail, before recentLines updates
  assert.equal(shown(game).phase, 'asking');
  said.push(`Am I ${card}?`);
  game.tick();
  assert.equal(shown(game).phase, 'solved');
  assert.deepEqual(shown(game).tally!.cohost, [{ card, questions: 1, gaveUp: false }]);
});

test('an answer attached to a different queued name asks for a repeat without revealing the result', () => {
  const { set, announced, read, said } = table();
  const game = createGame(deck, set, 'Gremlin');
  game.start();
  game.tick();
  game.onCreatorSaid('I give up.', at());
  game.onAction({ kind: 'next' });
  const card = shown(game).cards.cohost!.name;
  const spoken = deck.items.find((item) => item.name !== card)!.name;
  const readerBefore = read.length;

  game.onCohostMove('guess_my_card', { name: card });
  game.onCreatorSaid('Yes.', Date.now()); // overlaps the queued name, but the cohost says another one
  said.push(`Am I ${spoken}?`);
  game.tick();
  assert.equal(shown(game).phase, 'asking');
  assert.equal(read.length, readerBefore); // no referee result leaked
  assert.match(announced.at(-1)!, /repeat yes or no/i);

  game.onCreatorSaid('No.', at() + 1000);
  assert.equal(shown(game).phase, 'asking');
  assert.deepEqual(shown(game).tally!.cohost, []);
  assert.deepEqual((game.logEntry() as { learned: string[] }).learned, [`Am I ${spoken}? no`]);
});

test('who is ahead on the tally, and what counts as giving up', () => {
  const one = (questions: number, gaveUp = false) => ({ card: 'X', questions, gaveUp });
  assert.equal(leader({ creator: [one(5)], cohost: [one(9)] }), 'creator');
  assert.equal(leader({ creator: [one(5), one(3, true)], cohost: [one(9), one(12)] }), 'cohost'); // more cards worked out beats fewer questions
  assert.equal(leader({ creator: [one(4)], cohost: [one(4)] }), null);
  for (const line of ['I give up.', 'Okay I give up, what is it?', 'Just tell me who I am.', "I'm out."]) assert.ok(givesUp(line), line);
  for (const line of ['Do I give up easily?', 'Am I someone who quits?', 'I have no idea, am I a guy?', 'What am I supposed to ask?']) assert.ok(!givesUp(line), line);
});
