import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck, WhoAmIDeck, WhoAmIState } from '@yapped/shared';
import { createGame, type Set } from '../src/game/game.js';
import { answerAnywhere, createWhoAmITurns, givesUp, leader, wantsHint, type WhoTurnsOptions } from '../src/game/who-am-i-turns.js';
import { ANSWER_NOTES, guessedIn, watchLines } from '../src/game/who-am-i.js';

const deck: Deck = {
  id: 'who-test',
  title: 'Guess your hero',
  format: 'who-am-i',
  noun: 'hero',
  rounds: 2,
  openers: ['Am I a guy?', 'Do I fly?', 'Am I from space?', 'Do I wear a mask?', 'Am I a villain?', 'Am I rich?', 'Am I strong?', 'Am I fast?', 'Am I green?', 'Am I old?', 'Do I have a hammer?', 'Am I funny?', 'Am I a god?', 'Am I a team?'],
  items: ['Thor', 'Hulk', 'Loki', 'Groot'].map((name) => ({ id: name.toLowerCase(), name })),
};

// The game reads the clock, so the tests own it: time only moves when a test says so.
const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;
const wait = (ms: number) => void (ahead += ms);

function table(extra: Partial<Set> = {}) {
  const cues: string[] = [];
  const asked: string[] = [];
  const said: string[] = ['Ready to lose?'];
  const read: string[] = [];
  const announced: string[] = [];
  const sounds: string[] = [];
  /** How long nobody has been talking: a test sets it. */
  const quiet = { ms: 60_000 };
  const set: Set = {
    announce: (line) => void announced.push(line),
    read: (line) => (read.push(line), 0),
    sound: (name) => void sounds.push(name),
    // (A cue that is no longer true by the time it would leave is dropped unsent, as on the real set.)
    cue: (text, respond, _delayMs, when) => {
      if (when?.stillTrue && !when.stillTrue()) return;
      cues.push(text);
      if (respond) asked.push(text);
    },
    publish: () => undefined,
    recentLines: () => said,
    interject: () => undefined,
    creatorTalkingFor: () => 0,
    quietFor: () => quiet.ms,
    pace: () => 1,
    judgeBid: async () => null,
    ...extra,
  };
  return { set, cues, asked, said, read, announced, sounds, quiet };
}
/** A set whose cohost is a chain voice: it can be handed words, and a note with the creator's sentence. */
function chainTable(extra: Partial<Set> = {}) {
  const spoken: { line: string; then?: string }[] = [];
  const asides: string[] = [];
  const can = { say: true };
  const made = table({
    say: (line, then) => (can.say ? (spoken.push({ line, then }), true) : false),
    aside: (text, name) => void (text && !name && asides.push(text)),
    ...extra,
  });
  return { ...made, spoken, asides, can };
}
/** The turn game with the dice in the test's hands. */
const turns = (set: Set, options: WhoTurnsOptions = {}, remembered: string[] = [], theDeck: Deck = deck) => createWhoAmITurns(theDeck as WhoAmIDeck, set, 'Gremlin', remembered, options);
/** Lets the small model's answers (which arrive a moment later) land. */
const settled = () => new Promise((resolve) => setImmediate(resolve));
/** Anything that would have the cohost say how many questions it has been, or press them. */
const COUNTS = /\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen) questions?\b|(?<!\bthe )\bone question\b|\bquestions? (?:in|so far)\b|dare them|guess or give up|cost (?:them|you)/i;
const shown = (game: ReturnType<typeof createGame>) => game.state() as WhoAmIState;
let clock = 0;
const at = () => Date.now() + (clock += 10);

test('the creator guesses first: every question is counted once, and naming the card settles it', () => {
  const { set, asked, read, cues } = table();
  const game = createGame(deck, set, 'Gremlin');
  game.start();
  // Nothing is asked of the cohost before the first card: no line of trash talk, and nothing for the reader to say.
  assert.deepEqual(asked, []);
  assert.deepEqual(game.lines, []);
  game.tick(); // the first card goes on
  let state = shown(game);
  assert.deepEqual(read, []);
  assert.equal(state.guesser, 'creator');
  assert.equal(state.phase, 'asking');
  // Their own card is not shown to them while they are guessing it, and the cohost has none this turn.
  assert.deepEqual(state.cards, { creator: null, cohost: null });
  const card = /It says: (\w+)\./.exec(asked.at(-1)!)![1]!;
  assert.match(asked.at(-1)!, /You have no card this turn/);
  // The cue that carries the card asks for the name of the game and the stake, and nothing else.
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /exactly: "Guess your hero\. Fewest questions wins\." Then stop\./);
  assert.doesNotMatch(asked[0]!, /trash talk|Invite their first question|in a word or two/);

  const first = at();
  game.onCreatorSaid('Am I', first);
  game.onCreatorSaid('Am I a guy?', first); // the same sentence, heard again as it grows: one question
  game.onCreatorSaid('Do I fly?', at());
  game.onCreatorSaid('Do I fly?', at()); // repeating it later does not pad the tally
  game.onCreatorSaid('Okay. That is interesting.', at()); // talk is not a question
  const before = cues.length;
  game.onCreatorSaid('Can I get a hint?', at()); // a hint is free
  assert.equal(shown(game).questions.creator, 2);
  assert.match(cues.at(-1)!, /They asked for a hint\. Give it at once.*it costs them nothing/);
  assert.equal(cues.length, before + 1);
  assert.equal((game.logEntry() as { hints: { creator: number } }).hints.creator, 1);
  // On its side, the cohost has nothing to ask: it is sent back to answering.
  assert.match((game.onCohostMove('my_next_question', { their_answer: 'none' }) as { result: string }).result, /THEIR turn to guess, not yours.*one word, as the rules say/);
  // A wrong name costs a question and gets a no.
  const wrong = deck.items.find((item) => item.name !== card)!.name;
  game.onCreatorSaid(`Am I ${wrong}?`, at());
  assert.equal((game.onCohostMove('creator_guessed', { name: wrong }) as { result: string }).result, 'The answer is no. Say the one word and nothing else.');
  assert.equal(shown(game).phase, 'asking');
  game.onCreatorSaid(`Am I ${wrong}?`, at());
  assert.equal(shown(game).questions.creator, 3); // the same wrong name is still only one attempt
  // The right one settles the card.
  game.onCreatorSaid(`Am I ${card}?`, at());
  state = shown(game);
  assert.equal(state.phase, 'solved');
  assert.deepEqual(state.tally!.creator, [{ card, questions: 4, gaveUp: false }]);
  assert.equal(state.cards.creator?.name, card); // shown now
  assert.equal(state.lastResult?.winner, 'creator');
  assert.equal(state.score.creator, 1);
});

test('then the cohost guesses: its questions are handed to it, a right guess is the creator\'s to confirm, and stuck it asks for a hint before it ever asks to be told', () => {
  const { set, asked, said, read, announced, cues } = table();
  // (The dice are the test's: about one card in eight the cohost opens on a name and not a question.)
  const game = turns(set, { dice: () => 0.9 });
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
  assert.match(asked.at(-1)!, /The producer heard them\. They gave up\. Their card was \w+: say the name/);

  game.onAction({ kind: 'next' }); // the next card, on the cohost's head
  state = shown(game);
  assert.deepEqual(read, []); // no "Gremlin's turn.": a card just goes on, and the screen says whose
  assert.match(announced.at(-1)!, /Gremlin's turn to guess/);
  assert.equal(state.guesser, 'cohost');
  const card = state.cards.cohost!.name; // the creator can see it
  assert.doesNotMatch(asked.at(-1)!, new RegExp(card)); // and the cohost is never told
  assert.match(asked.at(-1)!, /A card is on YOUR head now\..*call my_next_question and ask what it gives you/);

  // Its questions come from the picker; each one it says is counted.
  const first = game.onCohostMove('my_next_question', { their_answer: 'none' }) as { result: string };
  const question = /"([^"]+\?)"/.exec(first.result)![1]!;
  // (A message on every assert.ok in this file. On 2026-11-25 a bare one that failed hung the whole run under tsx,
  // with no result printed: most likely where node reads the source back to quote the expression.)
  assert.ok(deck.openers!.includes(question), 'its first question is one of the deck\'s openers');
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
  // Their mistaken yes is put right on the screen, and nothing is read out over them.
  assert.match(announced.at(-1)!, /That guess is not correct: Gremlin is not/);
  assert.deepEqual(read, []);
  assert.match((game.onCohostMove('guess_my_card', { name: wrong }) as { result: string }).result, /already tried.*Do not say or answer that guess again/i);
  said.push(`Still, am I ${wrong}?`);
  game.tick();
  assert.equal(shown(game).questions.cohost, 2);
  assert.equal((game.logEntry() as { learned: string[] }).learned.filter((fact) => fact.includes(wrong)).length, 1);
  // The right name gets the cohost's credit even if the human rejects it. Their no is held a moment in
  // case it is a joke; when no yes comes to take it back, the board says who was right.
  const guessed = game.onCohostMove('guess_my_card', { name: card }) as { result: string };
  // (Getting its own card is a loud moment, and how it got there waits to be asked: 2026-11-25.)
  assert.match(guessed.result, /If they say you are right: one or two loud words, and stop; how you got there only if they ask\. No number\./);
  said.push(`Am I ${card}?`);
  game.tick();
  game.onCreatorSaid('No.', at() + 1000);
  game.tick();
  assert.equal(shown(game).phase, 'asking');
  assert.match((game.onCohostMove('my_next_question', { their_answer: 'no' }) as { result: string }).result, /Hold on/);
  wait(3100);
  game.tick();
  state = shown(game);
  assert.equal(state.phase, 'solved');
  assert.deepEqual(state.tally!.cohost, [{ card, questions: 3, gaveUp: false }]);
  assert.equal(announced.at(-1), `Gremlin was right: ${card}.`);
  assert.match(asked.at(-1)!, new RegExp(`The board says you were right: you are ${card}\\. They told you no\\. One line: you knew it, and they lied to your face\\.`));
  assert.deepEqual(read, []);

  // Second round: the creator gets theirs by hand, then the cohost gets stuck.
  game.onAction({ kind: 'next' });
  assert.equal(shown(game).guesser, 'creator');
  assert.match(announced.at(-1)!, /Your turn to guess.*Stuck\? Ask for a hint\./);
  // (Where the card is, and nothing that hands them the turn or tells them to ask: 2026-11-25.)
  assert.match(asked.at(-1)!, /A new card, on THEIR head this time.*say that this one is on their head\. Then stop\./);
  assert.doesNotMatch(asked.at(-1)!, /hand it over|they ask/);
  game.onCreatorSaid('Am I strong?', at());
  game.onAction({ kind: 'got-it', by: 'cohost' }); // not the one guessing: nothing happens
  assert.equal(shown(game).phase, 'asking');
  game.onAction({ kind: 'got-it', by: 'creator' });
  assert.equal(shown(game).phase, 'solved');
  game.onAction({ kind: 'next' });
  assert.equal(shown(game).guesser, 'cohost');
  // It never gives up by itself: at seven questions it asks for a hint, three questions later for
  // another, and only after two hints and fourteen questions does it ask to be told.
  let out = '';
  const hintsAt: number[] = [];
  for (let i = 0; i < 20 && shown(game).phase === 'asking'; i++) {
    const move = game.onCohostMove('my_next_question', { their_answer: i ? 'no' : 'none' }) as { result: string; mustSay?: string[] };
    if (shown(game).phase !== 'asking') {
      out = move.result;
      break;
    }
    if (/ask them for a hint/.test(move.result)) {
      hintsAt.push(shown(game).questions.cohost);
      assert.deepEqual(move.mustSay, ['hint', 'clue', 'help']);
      // Asked twice before it has said it, it is handed the same thing; once said, it waits for them.
      assert.deepEqual(game.onCohostMove('my_next_question', { their_answer: 'no' }), move);
      said.push(hintsAt.length === 1 ? 'Can I get a hint?' : 'Okay, help me out here.');
      game.tick();
      assert.equal((game.onCohostMove('my_next_question', { their_answer: 'no' }) as { quiet?: boolean }).quiet, true);
      assert.equal(shown(game).questions.cohost, hintsAt.at(-1)); // asking for a hint is not a question
      const hint = at();
      game.onCreatorSaid('You are', hint);
      game.onCreatorSaid(hintsAt.length === 1 ? 'You are very, very angry.' : 'You are green all over.', hint);
      continue;
    }
    const next = /"([^"]+\?)"/.exec(move.result)![1]!;
    said.push(next);
    game.tick();
    game.onCreatorSaid('No.', at());
  }
  state = shown(game);
  assert.deepEqual(hintsAt, [7, 10]);
  assert.deepEqual((game.logEntry() as { learned: string[] }).learned.filter((fact) => fact.startsWith('A hint they gave you')), ['A hint they gave you You are very, very angry.', 'A hint they gave you You are green all over.']);
  assert.match(out, /Two hints and you still do not have it\. Ask them, fed up with yourself, to just tell you\./);
  assert.equal(state.phase, 'finished');
  assert.deepEqual(state.tally!.cohost.map((one) => [one.questions, one.gaveUp]), [[3, false], [14, true]]);
  // One card each, and the creator's took fewer questions: they won, and it says so in one line and
  // means it (the creator's decision of 2026-11-25), with no number.
  assert.match(out, /That was the last card, and they won the game: after your reaction, one line that they beat you, and you mean it\./);
  // Nothing it was told in the whole game had a number of questions in it, or a dare.
  for (const told of [...cues, out]) assert.doesNotMatch(told, COUNTS, told);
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
  assert.equal(announced.at(-1)!, `Gremlin guessed ${card}.`);
  const reminders = announced.length;
  game.tick();
  assert.equal(announced.length, reminders); // one reminder only
  assert.equal(shown(game).phase, 'asking');
  // The guess is right, and anything they say to it but a plain no is a yes: a hedge, a groan, credit.
  game.onCreatorSaid('Kind of.', at() + 1000);
  assert.equal(shown(game).phase, 'solved');
  assert.deepEqual(shown(game).tally!.cohost, [{ card, questions: 2, gaveUp: false }]);
  assert.equal(announced.length, reminders); // nothing corrects them
  assert.deepEqual(read, []);
  assert.deepEqual((game.logEntry() as { learned: string[] }).learned, ['Do I wear green? yes']);
});

test('a between-card tool call cannot claim a move or consume the confirmation owed to the creator', () => {
  const { set, said, announced, cues } = table();
  const game = turns(set, { dice: () => 0.9 });
  game.start();
  game.tick();
  const card = (game.logEntry().cards as { creator: string }).creator;
  game.onCreatorSaid(`Am I ${card}?`, at());
  assert.equal(shown(game).phase, 'solved');
  // Its own card is next, but the yes to theirs comes first: it is not refused, it is told what it owes.
  const blocked = game.onCohostMove('my_next_question', {}) as { ok: boolean; result: string; quiet?: boolean };
  assert.equal(blocked.ok, true);
  assert.match(blocked.result, /Not yet\. Answer what they just said about their card first\./);
  assert.equal(shown(game).guesser, 'creator');
  assert.equal(shown(game).phase, 'solved');
  const report = (name: string) => game.onCohostMove('creator_guessed', { name }) as { ok: boolean; quiet?: boolean };
  assert.equal(report(`Red ${card}`).ok, false);
  assert.equal((game.onCohostMove('creator_gave_up', {}) as { ok: boolean }).ok, false);
  const confirmed = game.onCohostMove('creator_guessed', { name: card }) as { result: string };
  // What it is told opens on the loud word, and has no count and no excuse in it.
  assert.match(confirmed.result, /^The producer heard it too\. One loud word first, the instant they finish: yes or yeah\. They got it: they are \w+\./);
  assert.doesNotMatch(confirmed.result, /sore line|your excuse/i);
  assert.doesNotMatch(confirmed.result, COUNTS);
  assert.equal(report(card).quiet, true);
  assert.deepEqual(shown(game).tally!.creator, [{ card, questions: 1, gaveUp: false }]);

  said.push('Ha, cheat? I play fair. Let\'s see: Am I human?');
  game.onCohostSaid!(said.at(-1)!);
  assert.match(cues.at(-1)!, /No card is in play/);
  game.onCreatorSaid("It isn't your turn. Did I do good?", at());
  game.tick();
  assert.equal(shown(game).phase, 'solved');
  // Handing the game over is enough to get the next card: at the first quiet, with nothing read out.
  game.onCreatorSaid("All right, man. Let's see if you do better and don't cheat this time.", at());
  assert.equal(shown(game).guesser, 'creator'); // not into their sentence
  game.tick();
  assert.match(announced.at(-1)!, /Gremlin's turn to guess/);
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
  const game = turns(set, { dice: () => 0.9 });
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
  assert.ok(learned.every((fact) => !fact.includes('Perfect') && !fact.includes('Well')), 'a lead-in is not part of the clue');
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
  assert.equal(read.length, readerBefore); // nothing is read out
  assert.deepEqual(announced.filter((line) => /was right|not correct/.test(line)), []); // and the sealed result did not leak on the screen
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
  // Asking for a hint, and only saying they have no idea.
  for (const line of ['Can I get a hint?', 'Give me a clue.', 'Hint, please.', 'Any hints?']) assert.ok(wantsHint(line), line);
  for (const line of ['I have no clue.', "I don't have a clue, am I a guy?", 'Not a clue.', 'Am I a guy?', 'No hints, I want to get this myself.', "Don't give me a hint."]) assert.ok(!wantsHint(line), line);
});

test('a hint is theirs to turn down: told they want none, it hands none over until they ask', () => {
  const { set, asked, cues, said, quiet } = table();
  const game = turns(set, { dice: () => 0.9 });
  game.start();
  game.tick();
  quiet.ms = 2600;
  const ask = (i: number) => {
    game.onCreatorSaid(deck.openers![i]!, at());
    said.push(i % 2 ? 'No.' : 'Yeah.');
    game.tick();
  };
  for (let i = 0; i < 3; i++) ask(i);
  game.onCreatorSaid('No hints, by the way. I want to get this one myself.', at());
  said.push('Fine by me.');
  game.tick();
  for (let i = 3; i < 12; i++) ask(i);
  wait(120_000);
  ask(12);
  assert.equal(asked.length, 1, 'stuck by every measure, and left to it');
  // "I have no clue" is them being stuck, not them turning help down; and asking brings the hints back.
  game.onCreatorSaid('Okay, I have no clue. Give me a hint.', at());
  assert.match(cues.at(-1)!, /^They asked for a hint\. Give it at once/);
  said.push('You are from a comic.');
  game.tick();
  for (let i = 0; i < 3; i++) {
    game.onCreatorSaid(`Am I taller than ${i} feet?`, at());
    said.push(`Yeah, ${i}.`);
    game.tick();
  }
  assert.match(asked.at(-1)!, /^Still stuck\. A bigger hint/);
});

test('the rules: the word at once, a free hint, and no count; nothing about a reader, a wait or giving up', () => {
  const game = createGame(deck, table().set, 'Gremlin');
  const own = game.rules.split('HOW YOU PLAY')[0]!; // what this game adds to how the cohost plays any game
  assert.match(own, /Your answer is the word, said at once: yes, yeah or no\. Six times in ten that is the whole line\./);
  assert.match(own, /When they ask for a hint, give one at once and for free\./);
  assert.match(own, /You never say a number of questions or who is ahead/);
  assert.match(own, /When my_next_question tells you to ask them for a hint, ask/);
  assert.doesNotMatch(own, /tally|cost them a question|beg a little|has to be yes or no|Wait for the reader|out of questions|with relish/i);
  assert.match(game.rules, /Between cards you can talk as friends\. If you settle a disagreement, leave it there\./);
  // On their card (2026-11-25): talk in the middle of it is talked about and the card left to them ("I'm
  // here. Ask me when you're ready." came back from "they ask when they are ready"); an open question
  // gets one true thing, not a run of facts; a challenge it was right about is held in one line, not
  // explained ("you're just not asking the right thing yet", then "Fine, I'll shut up.").
  assert.match(own, /When they talk about something else in the middle of their card, talk about it with them: the card waits by itself, and going back to it is theirs to do, never yours\./);
  assert.match(own, /An open question about their card \(what kind, which team, what colour\) gets one true thing in a word or two/);
  assert.match(own, /If your answer was right, say it stands, in one short line, and leave it there\./);
  assert.doesNotMatch(own, /when they are ready|explain a genuinely disputed fact/);
});

test('a chain voice is handed the name of the game, the loud yes, and a dealt answer with each question', () => {
  const { set, asked, cues, spoken, asides, said } = chainTable();
  const game = turns(set, { chain: true, dice: () => 0 });
  game.start();
  game.tick();
  // The name of the game goes straight to the voice, and the card to its writer in silence, ahead of their first question.
  assert.deepEqual(spoken, [{ line: 'Guess your hero. Fewest questions wins.', then: undefined }]);
  assert.deepEqual(asked, []);
  assert.match(cues[0]!, /It says: \w+\..*You have no card this turn\. Their first question comes next, and your answer to it is one word/);
  const card = (game.logEntry().cards as { creator: string }).creator;
  const wrong = deck.items.find((item) => item.name !== card)!.name;

  // Each question takes a dealt answer with it, once however many times the sentence is heard: a pack
  // of ten, six of them the bare word.
  const pack = deck.openers!.slice(0, 10);
  pack.forEach((question, i) => {
    const started = at();
    game.onCreatorSaid(question.slice(0, -3), started);
    game.onCreatorSaid(question, started);
    assert.equal(asides.length, i + 1, question);
    said.push(i % 2 ? 'No.' : 'Yeah.');
    game.tick();
  });
  const dealt = (note: RegExp) => asides.filter((one) => note.test(one)).length;
  assert.equal(dealt(/^Answer with the one word and nothing else\.$/), 6);
  assert.equal(dealt(/^The word, then the fact said back in three or four words\.$/), 2);
  assert.equal(dealt(/^Hedge honestly if the checked answers say kind of; otherwise the one word\.$/), 1);
  // (Two short sentences: on a chain voice a line is cut to one unless its cue asks for two, and the word comes second.)
  assert.equal(dealt(/^If this question is funny against their card, enjoy it first and then give the word, in two short sentences; otherwise the one word\.$/), 1);
  // A second question before it has answered the first changes nothing about the answer it owes.
  game.onCreatorSaid(deck.openers![10]!, at());
  game.onCreatorSaid(deck.openers![11]!, at());
  assert.equal(asides.length, 11);
  said.push('No. And no.');
  game.tick();

  // A wrong name takes its reply with it, and the right one is answered at once in fixed words: the
  // line after the yes is the writer's.
  game.onCreatorSaid(`Am I ${wrong}?`, at());
  assert.equal(asides.at(-1), 'The answer is no. Say the one word and nothing else.');
  const before = asked.length;
  game.onCreatorSaid(`Am I ${card}?`, at());
  assert.equal(shown(game).phase, 'solved');
  assert.equal(spoken.length, 2);
  assert.equal(spoken[1]!.line, 'Yes!');
  assert.match(spoken[1]!.then!, new RegExp(`^They got it: they are ${card}, and your yes is out\\. Now one short line: `));
  assert.doesNotMatch(spoken[1]!.then!, COUNTS);
  // Nothing more is owed: whatever it says next, it is not asked for the yes again.
  said.push('How did you get that?');
  game.tick();
  assert.equal(asked.length, before);
});

test('a chain voice that cannot be handed the words is asked for them, with what it needs in front of it', () => {
  const { set, asked, asides, spoken, can, said } = chainTable();
  can.say = false; // in the middle of a line of its own
  const game = turns(set, { chain: true, dice: () => 0 });
  game.start();
  game.tick();
  assert.deepEqual(spoken, []);
  assert.match(asked.at(-1)!, /^Now say the name of the game and what is at stake in one breath, exactly: "Guess your hero\. Fewest questions wins\."/);
  const card = (game.logEntry().cards as { creator: string }).creator;
  game.onCreatorSaid(`Am I ${card}?`, at());
  // The yes rides with their sentence, and is checked for once its answer has been said.
  assert.match(asides.at(-1)!, /^One loud word first, the instant they finish: yes or yeah\./);
  const before = asked.length;
  said.push('Yeah! How?');
  game.tick();
  assert.equal(asked.length, before);
  // Giving up goes with their sentence too.
  const second = turns(set, { chain: true, dice: () => 0 });
  second.start();
  second.tick();
  second.onCreatorSaid('I give up.', at());
  assert.match(asides.at(-1)!, /^They gave up\. Their card was \w+: say the name/);
});

test('a hint is help: handed over at a pause after its own answer once they are stuck, bigger each time, never a count or a hurry', () => {
  const dropped: (() => boolean)[] = [];
  const hold = { cues: false };
  const made = table();
  const { asked, cues, said, quiet } = made;
  const send = made.set.cue;
  // A set whose cue can be made to wait, as one does that arrives in the creator's sentence.
  const set: Set = { ...made.set, cue: (text, respond, delay, when) => (hold.cues && when?.stillTrue ? void dropped.push(when.stillTrue) : send(text, respond, delay, when)) };
  const game = turns(set, { dice: () => 0.9 });
  game.start();
  game.tick();
  quiet.ms = 2600; // a pause, and short of the wait after which an unanswered line is chased
  const hints = () => (game.logEntry() as { hints: { creator: number } }).hints.creator;
  let n = 0;
  const ask = (answer = n % 2 ? 'No.' : 'Yeah.') => {
    game.onCreatorSaid(deck.openers![n++]!, at());
    game.tick(); // nothing is handed over while their question is unanswered
    said.push(answer);
    game.tick();
  };
  // Thinking time is theirs: a long silence two questions in gets nothing at all.
  ask();
  ask();
  const before = cues.length;
  wait(60_000);
  game.tick();
  assert.equal(cues.length, before);
  // Eight questions in, at the pause after its answer to the eighth, it is asked for a hint.
  for (let i = 0; i < 5; i++) ask();
  assert.equal(cues.length, before);
  game.onCreatorSaid(deck.openers![n++]!, at());
  game.tick();
  assert.equal(cues.length, before, 'not into their question');
  said.push('Nope.');
  game.tick();
  assert.equal(asked.length, 2); // the card, and now the hint
  // (One thing, blurted, and said so that they can tell it is a hint: 2026-11-25.)
  assert.match(asked.at(-1)!, /^They are stuck on this card and have not asked for help\. Hand them one hint now, blurted: one thing only, five words or fewer, in plain words of your own, started so that they can tell it is a hint\./);
  assert.equal(hints(), 1);
  assert.equal(shown(game).questions.creator, 8); // a hint is not a question
  game.tick();
  assert.equal(asked.length, 2); // one hint at a pause, not one a tick
  said.push('You are not from here.');
  game.tick();
  // Three more questions, and the next one is bigger.
  ask();
  ask();
  assert.equal(asked.length, 2);
  ask();
  assert.match(asked.at(-1)!, /^Still stuck\. A bigger hint, blurted: one thing only, five words or fewer\./);
  said.push('You hit things.');
  game.tick();
  // A hint that would land in their next sentence is put back, and comes at the next pause after an answer.
  wait(31_000);
  hold.cues = true;
  game.tick();
  assert.equal(dropped.length, 1);
  assert.equal(hints(), 3);
  game.onCreatorSaid('Hmm, okay, so who hits things.', at());
  assert.equal(dropped[0]!(), false);
  assert.equal(hints(), 2);
  hold.cues = false;
  said.push('Take your time.');
  game.tick();
  assert.equal(asked.length, 3, 'their line was not a question about the card, so no hint follows the answer to it');
  ask();
  // The third all but gives it away, loud, and is never "everything" (a list came back for that word, 2026-11-25).
  assert.match(asked.at(-1)!, /^Still stuck\. The biggest hint, said loud for fun, in a few words: the one thing everybody knows it for\./);
  assert.equal(hints(), 3);
  // Three at most, however long it goes on; and one they ask for is given at once.
  said.push('You are huge and you smash.');
  game.tick();
  wait(120_000);
  ask();
  assert.equal(asked.length, 4);
  game.onCreatorSaid('Okay, one more hint.', at());
  assert.match(cues.at(-1)!, /^They asked for another hint\. The biggest one, said loud for fun, in a few words/);
  // Nothing it was told about any of them says how many or how long, or tells them to get on with it.
  for (const told of cues) assert.doesNotMatch(told, /\b\d+\b|questions? (?:in|so far|now)|seconds|minutes|hurry|give up|just guess|dare/i, told);
  // Nor are the hints asked for in words that came back as they were, or as a list (2026-11-25).
  for (const told of cues.filter((one) => /hint|biggest/i.test(one))) assert.doesNotMatch(told, /usually seen with|best known for|everything/i, told);
});

test('the first card waits a moment for its checked answers, which are written for the creator\'s cards only, and a hint is made from them', async () => {
  const sheet = 'real or made up: made up\npowers: yes, great strength\nwhat it is best known for: smashing things\nwho it is usually with: a team of heroes';
  const asking = (release: { now?: (text: string | null) => void }, wanted: string[]) => (_system: string, user: string) =>
    new Promise<string | null>((resolve) => {
      wanted.push(/Card: (\w+)/.exec(user)![1]!);
      if (wanted.length === 1) release.now = resolve;
      else resolve(null);
    });
  // In time: the card goes on with its answers in the same cue.
  const first = table();
  const release: { now?: (text: string | null) => void } = {};
  const wanted: string[] = [];
  const game = turns(first.set, { dice: () => 0.9, writeSheet: asking(release, wanted) });
  game.start();
  game.tick();
  assert.equal(shown(game).phase, 'intro', 'the card waits for its answers');
  assert.equal(wanted.length, 2); // two cards will go on the creator's head in this game of four, and no other card is written up
  release.now!(sheet);
  await settled();
  game.tick();
  assert.equal(shown(game).phase, 'asking');
  assert.equal((game.logEntry().cards as { creator: string }).creator, wanted[0]); // and the first one dealt was asked for first
  assert.match(first.asked[0]!, /THE ANSWERS, CHECKED, for your eyes only: real or made up: made up \| powers: yes, great strength \| what it is best known for: smashing things \| who it is usually with: a team of heroes\. Answer from these and not from memory\./);
  // A hint they ask for comes with one thing from them, not every one (handed all of them, it gave them
  // as a list in the sheet's words, 2026-11-25): who it is with or what kind it is first, and what it is
  // best known for when the hint is bigger.
  game.onCreatorSaid('Give me a hint.', at());
  assert.match(first.cues.at(-1)!, / One true thing to make it from, for your eyes only, and never in these words: who it is usually with: a team of heroes\.$/);
  first.said.push('You hang out with a team.');
  game.tick();
  game.onCreatorSaid('Another hint, please.', at());
  assert.match(first.cues.at(-1)!, /^They asked for another hint\. A bigger one.* One true thing to make it from, for your eyes only, and never in these words: what it is best known for: smashing things\.$/);

  // Late: after four seconds the card goes on without them, and they follow it.
  const late = table();
  const held: { now?: (text: string | null) => void } = {};
  const other = turns(late.set, { dice: () => 0.9, writeSheet: asking(held, []) });
  other.start();
  wait(3900);
  other.tick();
  assert.equal(shown(other).phase, 'intro');
  wait(200);
  other.tick();
  assert.equal(shown(other).phase, 'asking');
  assert.match(late.asked[0]!, /Answer only what you are sure of/);
  held.now!(sheet);
  await settled();
  assert.match(late.cues.at(-1)!, /^THE ANSWERS for the card on their head, now checked, for your eyes only: real or made up: made up \|/);
});

test('an unanswered line is chased as what it is: a question about the card, a hint asked for, or talk', () => {
  const { set, asked, quiet } = table();
  const game = turns(set, { dice: () => 0.9 });
  game.start();
  game.tick();
  const chased = (line: string) => {
    quiet.ms = 500;
    game.onCreatorSaid(line, at());
    game.tick();
    const before = asked.length;
    quiet.ms = 4100;
    game.tick();
    game.tick(); // once
    return asked.length > before ? asked.at(-1)! : '';
  };
  assert.match(chased('Am I a guy?'), /^They asked: "Am I a guy\?" and you have not answered\. Answer it now, truthfully, for the card on their head \(\w+\): one word, as the rules say, without saying the name\.$/);
  assert.match(chased('Can I get a hint?'), /^They asked for a hint and you have not given one\. Give it now/);
  // (Talk gets talk, and nothing sends them back to their card: "Fair. You're up, ask me something." was
  // the answer this got to a complaint, 2026-11-25.)
  assert.match(chased('You are enjoying this a bit too much.'), /^They said: ".*" and you have not answered\. Answer what they said, in one short line about that and only that, giving nothing about their card away\.$/);
  // (A challenge where it was right gets its answer held in one line, and no reason argued.)
  const challenged = chased('Wait, you said I was a guy. How is that right?');
  assert.match(challenged, /^They challenged or corrected you: .* if you were right, say your answer stands, in one line\.$/);
  assert.doesNotMatch(challenged, /explain|factual reason/);
  assert.equal(chased('Hmm, okay.'), ''); // thinking out loud is theirs
  // (Asking for time is theirs too, however long, and "hold on" is not a challenge: both were chased
  // with an order to answer them, review of 2026-11-25.)
  assert.equal(chased('Hmm. Let me think.'), '');
  assert.equal(chased('Okay, let me think about this one.'), '');
  assert.equal(chased('Hold on, hold on, hold on.'), '');
  assert.match(chased('Hold on, you said I was a guy.'), /^They challenged or corrected you/);
});

test('the next card comes at once: seconds after the yes, sooner when asked for, and only an argument holds it', () => {
  const voiced = { ms: 0 };
  const play = (options: WhoTurnsOptions = {}) => {
    const made = table({ creatorVoicedSinceItsLine: () => voiced.ms });
    const game = turns(made.set, { dice: () => 0.9, ...options });
    game.start();
    game.tick();
    game.onCreatorSaid(`Am I ${(game.logEntry().cards as { creator: string }).creator}?`, at());
    made.said.push(`Yes! ${made.said.length}`);
    made.quiet.ms = 0;
    game.tick(); // its yes is out
    return { ...made, game, on: () => shown(game).guesser === 'cohost' };
  };
  voiced.ms = 0;
  // Three seconds after the card is settled, at two and a half of quiet: no minute of silence, and nothing read out.
  let a = play();
  a.quiet.ms = 2600;
  wait(2900);
  a.game.tick();
  assert.equal(a.on(), false, 'its card is not on yet');
  wait(200);
  a.game.tick();
  assert.equal(a.on(), true, 'its card is on');
  assert.match(a.asked.at(-1)!, /^A card is on YOUR head now\. If they are still on the last card, answer that first in one line\. Then call my_next_question and ask what it gives you, starting on the question itself\.$/);
  assert.deepEqual(a.read, []);
  // Talk about the card no longer starts the wait again; past twelve seconds the card takes the first breath.
  a = play();
  a.game.onCreatorSaid('That one was easy, I knew it from the hammer.', at());
  a.quiet.ms = 700;
  wait(11_900);
  a.game.tick();
  assert.equal(a.on(), false, 'its card is not on yet');
  wait(200);
  a.game.tick();
  assert.equal(a.on(), true, 'its card is on');
  // An argument about the card is the one thing that holds it: four seconds of quiet, or twenty-five in all.
  a = play();
  a.game.onCreatorSaid('No way. How is that not a yes? You said I was strong.', at());
  a.quiet.ms = 2600;
  wait(13_000);
  a.game.tick();
  assert.equal(a.on(), false, 'its card is not on yet');
  a.quiet.ms = 4100;
  a.game.tick();
  assert.equal(a.on(), true, 'its card is on');
  // Asked for, it comes at the first half second of quiet, whatever the clock says.
  for (const line of ['Next card.', 'Okay, put your card on your head.', 'Oh, come on!', "Let's see what you got.", 'You go.']) {
    a = play();
    a.game.onCreatorSaid(line, at());
    a.quiet.ms = 400;
    a.game.tick();
    assert.equal(a.on(), false, line);
    a.quiet.ms = 500;
    a.game.tick();
    assert.equal(a.on(), true, line);
  }
  // "Come on" shouted in an argument is not a request.
  a = play();
  a.game.onCreatorSaid('Come on, how is that fair? Explain that.', at());
  a.quiet.ms = 600;
  a.game.tick();
  assert.equal(a.on(), false, 'its card is not on yet');
  // They have said something it has not answered (the microphone knows before the ears do): the card
  // leaves room for the answer to begin. On a chain voice that is three seconds.
  a = play({ chain: true });
  voiced.ms = 900;
  a.quiet.ms = 2600;
  wait(3100);
  a.game.tick();
  assert.equal(a.on(), false, 'its card is not on yet');
  a.quiet.ms = 3000;
  a.game.tick();
  assert.equal(a.on(), true, 'its card is on');
  a = play();
  a.quiet.ms = 700;
  wait(12_100);
  a.game.tick();
  assert.equal(a.on(), false, 'the breath it takes past twelve seconds is not taken over their unanswered line');
  voiced.ms = 0;
  a.game.tick();
  assert.equal(a.on(), true, 'its card is on');
});

test('when they bring their own life in, the game is held: no next card, no first question and no hint until they are done', () => {
  const solved = () => {
    const made = table();
    const game = turns(made.set, { dice: () => 0.9 });
    game.start();
    game.tick();
    game.onCreatorSaid(`Am I ${(game.logEntry().cards as { creator: string }).creator}?`, at());
    made.said.push('Yes!');
    made.quiet.ms = 0;
    game.tick();
    return { ...made, game };
  };
  let a = solved();
  a.game.pause!(25_000);
  a.quiet.ms = 2600;
  wait(3100);
  a.game.tick();
  assert.equal(shown(a.game).guesser, 'creator', 'the card waits');
  assert.match((a.game.onCohostMove('my_next_question', { their_answer: 'none' }) as { result: string }).result, /^Not yet\. They are telling you something of their own: stay with that\./);
  // Four seconds of quiet end the hold early.
  a.quiet.ms = 4000;
  a.game.tick();
  assert.equal(shown(a.game).guesser, 'cohost');
  // So does its time running out, and a card they ask for comes whatever is held.
  a = solved();
  a.game.pause!(25_000);
  a.quiet.ms = 2600;
  wait(25_100);
  a.game.tick();
  assert.equal(shown(a.game).guesser, 'cohost');
  a = solved();
  a.game.pause!(25_000);
  a.game.onCreatorSaid('Okay, next card.', at());
  a.quiet.ms = 500;
  a.game.tick();
  assert.equal(shown(a.game).guesser, 'cohost');
  // A hint is not handed into it either.
  const { set, asked, said, quiet } = table();
  const game = turns(set, { dice: () => 0.9 });
  game.start();
  game.tick();
  quiet.ms = 2600;
  deck.openers!.slice(0, 7).forEach((question, i) => {
    game.onCreatorSaid(question, at());
    said.push(i % 2 ? 'No.' : 'Yeah.');
    game.tick();
  });
  game.pause!(25_000);
  game.onCreatorSaid(deck.openers![7]!, at());
  said.push('Nope.');
  game.tick();
  assert.equal(asked.length, 1, 'stuck, but held');
  wait(25_100);
  game.tick();
  assert.match(asked.at(-1)!, /^They are stuck on this card/);
});

test('the cohost asking for its first question is the deal: not refused, not into their voice, and not before its yes', () => {
  const mic = { ms: 5000 };
  const { set, asked, said, announced } = table({ micQuietFor: () => mic.ms });
  const game = turns(set, { dice: () => 0.9 });
  game.start();
  game.tick();
  game.onCreatorSaid(`Am I ${(game.logEntry().cards as { creator: string }).creator}?`, at());
  said.push('Yes!');
  game.tick();
  const call = () => game.onCohostMove('my_next_question', { their_answer: 'none' }) as { ok: boolean; result: string; quiet?: boolean; mustSay?: string[] };
  // In the same breath as its yes: it stays with them a moment longer.
  let got = call();
  assert.deepEqual([got.ok, got.quiet], [true, true]);
  assert.match(got.result, /^Not yet\. One line with them about the card they just finished/);
  assert.equal(shown(game).guesser, 'creator');
  wait(2100);
  mic.ms = 200; // they are talking
  assert.match(call().result, /^Not yet\./);
  mic.ms = 800;
  const before = asked.length;
  got = call();
  assert.equal(shown(game).guesser, 'cohost');
  assert.equal(shown(game).phase, 'asking');
  assert.match(got.result, /^Your card is on your head now: they can see it and you cannot\. Your next question \(keep what it asks, say it your way\): "[^"]+\?"/);
  assert.equal((got.mustSay ?? []).length > 0, true, 'the question has to be heard');
  assert.equal(asked.length, before); // the call's own answer is the deal: nothing else is asked of it
  assert.match(announced.at(-1)!, /Gremlin's turn to guess/);
  assert.doesNotMatch(got.result, /reader|card going on|waiting/i);
  // The same call again, before it has asked: the same question, without the news.
  assert.match(call().result, /^Your next question/);
});

test('a wrong name gets the word, the answer it clashes with thrown back, or that it is close: dealt, and never the same twice running', async () => {
  let card = '';
  const names = deck.items.map((item) => item.name);
  const others = () => names.filter((name) => name !== card);
  const think = async (system: string, user: string) => {
    if (/would call close/.test(system)) {
      card = /The card: (\w+)/.exec(user)![1]!;
      return JSON.stringify({ close: [others()[0]] });
    }
    // (The card itself is never taken as ruled out, whatever the small model says.)
    if (/names that answer rules out/.test(system)) return /"Am I a guy\?"/.test(user) ? `Here you go: ${JSON.stringify({ out: [others()[1], card] })}` : '{"out": []}';
    return null;
  };
  const { set, said } = table({ think });
  const game = turns(set, { dice: () => 0 });
  game.start();
  game.tick();
  await settled();
  const [close, clashing, plain] = others() as [string, string, string];
  const guess = (name: string) => {
    game.onCreatorSaid(`Am I ${name}?`, at());
    return (game.onCohostMove('creator_guessed', { name }) as { result: string }).result;
  };
  // Before it has answered anything, there is nothing to hold a name against.
  assert.equal(guess(plain), 'The answer is no. Say the one word and nothing else.');
  game.onCreatorSaid('Am I a guy?', at());
  said.push('Ha! Yeah.');
  game.tick();
  await settled();
  // The first clash of a card is thrown back, with the answer it clashes with.
  const thrown = guess(clashing);
  assert.equal(thrown, 'The answer is no, and it could never have been: you already told them yes when they asked "Am I a guy?". Throw that one fact back, laughing, in six words or fewer.');
  assert.equal(guess(clashing), thrown); // the ears and its own report are one guess, and get one reply
  assert.equal(guess(close), 'The answer is no, but it is close: say it is close, three words.');
  // After that it is dealt, one time in three. A name they have already been told no to is a clash for certain.
  wait(9000);
  assert.equal(guess(plain), 'The answer is no. Say the one word and nothing else.');
  wait(9000);
  assert.equal(guess(clashing), `The answer is no, and it could never have been: you already told them no to ${clashing}. Throw that one fact back, laughing, in six words or fewer.`);
  wait(9000);
  assert.equal(guess(plain), 'The answer is no. Say the one word and nothing else.'); // never twice running
  assert.equal(shown(game).phase, 'asking');
  assert.equal(shown(game).questions.creator, 4); // three names and a question, each once
});

test('a right guess is confirmed by amazement as well as by yes, and a joke no is taken back without a correction', () => {
  const toGuess = () => {
    const made = table();
    const game = createGame(deck, made.set, 'Gremlin');
    game.start();
    game.tick();
    game.onCreatorSaid('I give up.', at());
    game.onAction({ kind: 'next' });
    const card = shown(game).cards.cohost!.name;
    game.onCohostMove('guess_my_card', { name: card });
    made.said.push(`Am I ${card}?`);
    made.quiet.ms = 500;
    game.tick();
    return { ...made, game, card };
  };
  // "No way" opens on a no and is a yes. So is credit with no yes in it: it took 13.8 s to settle on 21 Nov.
  for (const reply of ['No way! How did you get that?', 'My god, good job. That was so impressive.', 'Shut up.', 'Wow. Okay.']) {
    const { game, announced, cues, card } = toGuess();
    game.onCreatorSaid(reply, at() + 1000);
    assert.equal(shown(game).phase, 'solved', reply);
    assert.deepEqual(shown(game).tally!.cohost, [{ card, questions: 1, gaveUp: false }]);
    assert.ok(!announced.some((line) => /was right|not correct/.test(line)), reply);
    // What its line is about went to it with the guess; this is for a writer, and has no number in it.
    // Its own card is a loud moment, and how it got there is for when they ask (2026-11-25). Asked in
    // the same line, the how follows the loud word (who-sonnet-scripted 67.1, 2026-11-25).
    const how = reply.endsWith('?')
      ? 'One or two loud words first: getting your own card is one of the moments a game earns\\. They asked how you got it: then that, in a few words of your own\\.'
      : 'One or two loud words first, the moment they say yes: .* How you got there only if they ask\\.';
    assert.match(cues.at(-1)!, new RegExp(`^You were right: you are ${card}\\. ${how} No number\\.`), reply);
    assert.doesNotMatch(cues.at(-1)!, COUNTS);
  }
  // A plain no is held for three seconds. The yes that takes it back settles it, and nothing corrects them.
  for (const takesBack of ['Just kidding. Yes.', 'Yeah, you got it.', 'I lied.']) {
    const { game, announced, asked } = toGuess();
    const before = asked.length;
    game.onCreatorSaid('No.', at() + 1000);
    wait(1500);
    game.tick();
    assert.equal(shown(game).phase, 'asking', takesBack);
    game.onCreatorSaid(takesBack, at() + 1000);
    assert.equal(shown(game).phase, 'solved', takesBack);
    assert.ok(!announced.some((line) => /was right/.test(line)), takesBack);
    assert.equal(asked.length, before);
  }
  // More of the joke inside the hold changes nothing; when it runs out the board says who was right.
  const { game, announced, asked, card } = toGuess();
  game.onCreatorSaid('Nope.', at() + 1000);
  game.onCreatorSaid('Not even close, buddy.', at() + 1000);
  wait(2900);
  game.tick();
  assert.equal(shown(game).phase, 'asking');
  wait(200);
  game.tick();
  assert.equal(shown(game).phase, 'solved');
  assert.equal(announced.at(-1), `Gremlin was right: ${card}.`);
  assert.match(asked.at(-1)!, /They told you no\. One line: you knew it, and they lied to your face\./);
  // A wrong guess still needs their yes or no: amazement does not make it right.
  const wrongGuess = table();
  const other = createGame(deck, wrongGuess.set, 'Gremlin');
  other.start();
  other.tick();
  other.onCreatorSaid('I give up.', at());
  other.onAction({ kind: 'next' });
  const wrong = deck.items.find((item) => item.name !== shown(other).cards.cohost!.name)!.name;
  other.onCohostMove('guess_my_card', { name: wrong });
  wrongGuess.said.push(`Am I ${wrong}?`);
  other.tick();
  other.onCreatorSaid('Wow. Okay.', at() + 1000);
  assert.equal(shown(other).phase, 'asking');
  other.onCreatorSaid('No way.', at() + 1000);
  assert.equal(shown(other).phase, 'asking');
  assert.deepEqual((other.logEntry() as { learned: string[] }).learned, [`Am I ${wrong}? no`]);
});

test('what it says after the yes goes by how the card went, and never by a number', () => {
  const after = (questions: number, ends: 'named' | 'gave up' | 'named after a hint' = 'named') => {
    const { set } = table();
    const game = turns(set, { dice: () => 0.9 });
    game.start();
    game.tick();
    for (const question of deck.openers!.slice(0, questions)) game.onCreatorSaid(question, at());
    if (ends === 'named after a hint') game.onCreatorSaid('Can I get a hint?', at());
    const card = (game.logEntry().cards as { creator: string }).creator;
    if (ends === 'gave up') return (game.onCohostMove('creator_gave_up', {}) as { result: string }).result;
    game.onCreatorSaid(`Am I ${card}?`, at());
    return (game.onCohostMove('creator_guessed', { name: card }) as { result: string }).result;
  };
  assert.match(after(2), /Then one short line: you cannot believe how fast that was: ask how they got it, or accuse them, as a joke, of seeing the card\. No number\./);
  // (No credit for their last question, which no host gives: it credited one that had cracked nothing,
  // "The suit one cracked it" for Star-Lord, 2026-11-25. And no word about a hint they had.)
  assert.match(after(5), /Then one short line: ask how they got it, or say they did not even need a hint, or one joke about what they turned out to be\. No number\./);
  assert.match(after(5, 'named after a hint'), /Then one short line: ask how they got it, or one joke about what they turned out to be\. No number\./);
  assert.doesNotMatch(after(5), /cracked|their last one/);
  assert.match(after(10), /Then one short line: relief, fond and not sore: you were on their side by the end\. No number\./);
  assert.match(after(3, 'gave up'), /^They gave up\. Their card was \w+: say the name, then the one question of theirs that pointed straight at it \(they asked: Am I a guy\? \/ Do I fly\? \/ Am I from space\?\)\. No number\./);
  assert.match(after(0, 'gave up'), /^They gave up\. Their card was \w+: say the name, then one line about what they turned out to be\. No number\./);
  for (const told of [after(2), after(5), after(10), after(3, 'gave up')]) {
    assert.doesNotMatch(told, COUNTS);
    assert.doesNotMatch(told, /finally|tally|reader|waiting/i);
    // Its own card comes next, and it is told so without a word about anything going on a head.
    assert.match(told, /Your card comes next by itself\. If they talk about the card that just ended, talk with them\.$/);
  }
});

test('after their card it asks how they got it, never a question about them and the card, and its own card waits for the answer', () => {
  // (A question about them and the card was dealt at their solve until 2026-11-25. It came out in the
  // cue's own words, "Yes! Would you want her powers?", and was never answered: who-gemini-scripted 24.7.
  // The hosts ask how: "Yes! How'd you get that?")
  const { set, said, quiet, asked } = table();
  const game = turns(set, { dice: () => 0 }, ['you beat them at Who Am I']);
  game.start();
  game.tick();
  assert.doesNotMatch(asked[0]!, /earlier game|last time/); // the game does not open on a memory any more
  const how = /Then one short line: you cannot believe how fast that was: ask how they got it, or accuse them, as a joke, of seeing the card\. No number\./;
  const told: string[] = [];
  for (const round of [1, 2]) {
    const card = (game.logEntry().cards as { creator: string }).creator;
    game.onCreatorSaid(`Am I ${card}?`, at());
    told.push((game.onCohostMove('creator_guessed', { name: card }) as { result: string }).result);
    assert.match(told.at(-1)!, how);
    assert.doesNotMatch(told.at(-1)!, /watched|on their side|small thing about them/);
    // It asks; the card does not go on over the answer it is waiting for.
    said.push(`Yes! How did you get that so fast? ${round}`);
    quiet.ms = 0;
    game.tick();
    quiet.ms = 2600;
    wait(3100);
    game.tick();
    assert.equal(shown(game).guesser, 'creator', 'the answer is waited for');
    assert.match((game.onCohostMove('my_next_question', { their_answer: 'none' }) as { result: string }).result, /^Not yet\. You asked them something/);
    game.onCreatorSaid('I just knew.', at());
    game.tick();
    assert.equal(shown(game).guesser, 'cohost');
    // Its own card, by hand, and on to their next one.
    game.onAction({ kind: 'got-it', by: 'cohost' });
    if (round === 1) game.onAction({ kind: 'next' });
  }
  // What it remembers of an earlier game comes with the first card that is settled, once, as a gist.
  assert.match(told[0]!, /Something from an earlier game, yours to bring up if it fits, as a gist and never in these words: you beat them at Who Am I\.$/);
  assert.doesNotMatch(told[1]!, /earlier game/);
  // And what it will remember of this one has no number in it.
  for (const memory of game.memories()) assert.doesNotMatch(memory, /\d|questions?/, memory);
  // Unanswered, the question holds the card for eight seconds and no longer.
  const again = table();
  const short = turns(again.set, { dice: () => 0 });
  short.start();
  short.tick();
  const card = (short.logEntry().cards as { creator: string }).creator;
  short.onCreatorSaid(`Am I ${card}?`, at());
  short.onCohostMove('creator_guessed', { name: card });
  again.said.push('Yes! Wait, how?');
  again.quiet.ms = 0;
  short.tick();
  again.quiet.ms = 7000;
  wait(7000);
  short.tick();
  assert.equal(shown(short).guesser, 'creator');
  wait(1100);
  short.tick();
  assert.equal(shown(short).guesser, 'cohost');
});

// The cohost's own card, played from the deck's table of answers (see who-table.ts), and how its moves
// reach a voice that is handed its words.
//                                 guy fly villain green
const HEROES: [string, string][] = [['Wasp', 'nynn'], ['Hulk', 'ynny'], ['Thor', 'yynn'], ['Loki', 'ynyy'], ['Groot', 'knnn'], ['Rocket', 'ynnn'], ['Storm', 'nynn'], ['Venom', 'ynyn']];
let heroDecks = 0;
/**
 * A deck of one card each, its names in the order given. With dice that never move a card (0.9) the
 * first name goes on the creator's head and the second on the cohost's; with dice of 0 the second and
 * the third. A new id each time: the table of a deck is kept for as long as the engine runs.
 */
const heroes = (order: string[] = HEROES.map(([name]) => name)): WhoAmIDeck => ({
  id: `own-card-${(heroDecks += 1)}`,
  title: 'Guess your hero',
  format: 'who-am-i',
  noun: 'hero',
  rounds: 1,
  openers: ['Am I a guy?', 'Do I fly?', 'Am I a villain?', 'Am I green?'],
  items: order.map((name) => ({ id: name.toLowerCase(), name })),
});
const tableOf = async (system: string) => (/One line for each name/.test(system) ? HEROES.map(([name, letters]) => `${name}: ${letters}`).join('\n') : null);
type Handed = { result: string; mustSay?: string[]; sayIt?: string; quiet?: boolean };
/** A game on that deck, taken to the cohost's own card: the creator gives theirs up, and the next card goes on. */
async function ownCard(how: { order?: string[]; dice?: () => number; chain?: boolean; picks?: (user: string) => string | null; noTable?: boolean; say?: boolean } = {}) {
  const picker: { system: string; user: string }[] = [];
  const think = async (system: string, user: string) => {
    if (!/You are the guesser/.test(system)) return null;
    picker.push({ system, user });
    return how.picks?.(user) ?? null;
  };
  const made = chainTable({ think, ...(how.noTable ? {} : { thinkWell: tableOf }), ...(how.chain ? {} : { say: undefined, aside: undefined }) });
  if (how.say === false) made.can.say = false;
  const game = turns(made.set, { dice: how.dice ?? (() => 0.9), chain: how.chain === true }, [], heroes(how.order));
  game.start();
  await settled(); // the table is in
  game.tick(); // the creator's card goes on
  game.onCreatorSaid('I give up.', at());
  game.onAction({ kind: 'next' }); // and now the cohost's
  const log = () => game.logEntry() as { left: number | null; table: boolean; learned: string[]; guess: { name: string } | null; asking: string | null; answered: string | null };
  /** The cohost calls for its next move (a voice that hears the room). */
  const next = (answer = 'none') => game.onCohostMove('my_next_question', { their_answer: answer }) as Handed;
  /** The cohost says a line. */
  const says = (line: string) => {
    made.said.push(line);
    game.tick();
  };
  /** The creator says a line: the game takes it, and then a voice that is handed its words is asked for its fixed words. */
  const hears = (line: string) => {
    game.onCreatorSaid(line, at() + 1000);
    return how.chain ? game.quickLine!(line) : null;
  };
  return { ...made, game, picker, log, next, says, hears };
}
const quoted = (result: string) => /"([^"]+[?.])"/.exec(result)![1]!;

test('its own card is played from the table: the question that splits the names, a guess at two left, and never two names running', async () => {
  const { game, picker, log, next, says, hears } = await ownCard();
  // Every card but the one the creator has just had.
  assert.deepEqual([log().table, log().left], [true, 7]);
  assert.equal(next().result, 'Your next question (keep what it asks, say it your way): "Am I green?" Ask it once, then wait for their answer.');
  says('Am I green?');
  hears('Yes.');
  // Two names are green: it guesses now, and one time in two it is wrong.
  const guessed = next('yes');
  assert.equal(log().left, 2);
  assert.match(guessed.result, /^No question this time: it is time to guess\. Say your guess as a question, sounding sure of it: "Am I Loki\?" Then stop: not another word after it\./);
  assert.deepEqual(guessed.mustSay, ['loki']);
  // The table had every move so far: the small model was not asked once.
  assert.equal(picker.length, 0);
  says('Am I Loki?');
  hears('No.');
  // After a miss, a question, whatever is left: six names in a row were guessed on one card on 21 Nov.
  const after = next('no');
  assert.equal(quoted(after.result), 'Am I a guy?');
  assert.equal(log().left, 1);
  // The picker is asked for it too, told so, and given only the names still possible.
  assert.match(picker[0]!.system, /one of these: Hulk\. /);
  assert.match(picker[0]!.user, /Names already guessed, all wrong: Loki\. Your last move was a wrong guess: this move MUST be a question\./);
  says('Am I a guy?');
  hears('Yes.');
  assert.match(next('yes').result, /"Am I Hulk\?"/);
  says('Am I Hulk?');
  hears('Yes!');
  assert.equal(shown(game).phase, 'finished');
  assert.deepEqual(shown(game).tally!.cohost, [{ card: 'Hulk', questions: 4, gaveUp: false }]);
});

test('the question owed after a miss is one whose answer is not already known, when the table has one', async () => {
  // The card is Groot, who is a kind of to "a guy" in the table: every other question is settled for him.
  const { game, next, says, hears } = await ownCard({ order: ['Wasp', 'Groot', 'Hulk', 'Thor', 'Loki', 'Rocket', 'Storm', 'Venom'] });
  const moves: string[] = [];
  for (const answer of ['No.', 'No.', 'No.', 'No.', 'Kind of.', 'Yes.']) {
    moves.push(quoted(next(moves.length ? 'no' : 'none').result));
    says(moves.at(-1)!);
    hears(answer);
  }
  assert.deepEqual(moves, ['Am I green?', 'Do I fly?', 'Am I a villain?', 'Am I Rocket?', 'Am I a guy?', 'Am I Groot?']);
  assert.equal(shown(game).phase, 'finished');
});

test('an answer that leaves no name puts the table down: every name not tried is possible again, and the picker plays from those', async () => {
  // The card is Hulk. The table has him a guy, and the creator is about to say that he is not.
  const { picker, log, next, says, hears } = await ownCard({
    picks: (user) =>
      /not answered yet: "Am I a guy\?"/.test(user)
        ? '{"yes": {"guess": "Hulk", "left": ["Hulk"]}, "no": {"ask": "Do I smash things?", "left": ["Hulk", "Thor", "Storm"]}, "kind of": {"ask": "Do I smash things?"}}'
        : /not answered yet: "Do I smash things\?"/.test(user)
          ? '{"yes": {"guess": "Hulk", "left": ["Hulk"]}, "no": {"guess": "Batman", "left": ["Thor", "Storm"]}, "kind of": {"ask": "Am I a doctor?"}}'
          : null,
  });
  says(quoted(next().result)); // "Am I green?"
  hears('Yes.');
  says(quoted(next('yes').result)); // "Am I Loki?"
  hears('No.');
  assert.equal(quoted(next('no').result), 'Am I a guy?');
  says('Am I a guy?');
  await settled();
  assert.deepEqual([log().table, log().left], [true, 1]);
  hears('No.');
  // Hulk was the one name left, and their no rules him out too: an answer was wrong somewhere, theirs or
  // the table's. The table is put down for this card, and the picker's question is asked, with its own
  // list of what is still possible.
  assert.equal(quoted(next('no').result), 'Do I smash things?');
  assert.deepEqual([log().table, log().left], [false, 3]);
  says('Do I smash things?');
  await settled();
  // From here the picker is given the names still possible, and its guess is one of them.
  assert.match(picker.at(-1)!.system, /one of these: (?:(?:Hulk|Thor|Storm)(?:, |\. )){3}You are given/);
  hears('Yes.');
  assert.match(next('yes').result, /"Am I Hulk\?"/);
});

test('with no table the picker plays, under one order: it is given the names still possible, and a guess outside them or outside the deck is refused', async () => {
  const { picker, log, next, says, hears } = await ownCard({
    noTable: true,
    picks: (user) => (/not answered yet/.test(user) ? '{"yes": {"guess": "Thor", "left": ["Hulk", "Loki"]}, "no": {"guess": "Batman"}, "kind of": {"guess": "Batman"}}' : '{"next": {"guess": "Batman", "left": ["Hulk"]}}'),
  });
  assert.deepEqual([log().table, log().left], [false, 7]);
  await settled();
  // The picker's own instructions say when to guess, once: the two orders that contradicted each other are gone.
  assert.match(picker[0]!.system, /Guess when the answers leave two names or fewer\. With three or more left, ask the question that splits them\. A guess must fit every answer so far\./);
  assert.match(picker[0]!.system, /Use words a twelve-year-old would/);
  assert.doesNotMatch(picker[0]!.system, /Guess early|do not guess early|counts as a question against you/i);
  // It is not told the card the creator has just had: that one was shown.
  assert.doesNotMatch(picker[0]!.system, /Wasp/);
  assert.match(picker[0]!.user, /"left" is every name on the list that still fits everything known/);
  // A name that is not in the deck is not guessed: a stock question is asked.
  const first = quoted(next().result);
  assert.equal(first, 'Am I a guy?');
  says(first);
  await settled();
  hears('Yes.');
  // Its guess for a yes is Thor, and its own list of what is left does not have Thor on it.
  const second = next('yes');
  assert.equal(quoted(second.result), 'Do I fly?');
  assert.equal(log().left, 2);
  assert.equal(log().guess, null);
});

test('the form of a move is dealt: now and then a card opens on a name, a guess is said flat, and a question starts with what the last answer ruled out', async () => {
  // Dice of 0 deal every one of them. (The cards: Wasp on the creator, Hulk on the cohost.)
  const { game, log, next, says, hears } = await ownCard({ dice: () => 0, order: ['Venom', 'Wasp', 'Hulk', 'Thor', 'Loki', 'Groot', 'Rocket', 'Storm'] });
  const cold = next();
  assert.match(cold.result, /^No question this time: it is time to guess\. Say your guess flat, as a statement and not a question, sounding sure of it: "I'm Venom\." Then stop/);
  assert.equal(cold.sayIt, 'Say your guess now, flat, sounding sure: "I\'m Venom." Then stop and wait for their answer.');
  // Asked again before it has said it, it is handed the same words.
  assert.match(next().result, /already queued but has not been heard yet\. Say "I'm Venom\." now/);
  says("I'm Venom.");
  assert.equal(shown(game).questions.cohost, 1); // said flat, it is the guess all the same
  hears('No.');
  // After the miss a question, and nothing in front of it: that line is about the miss.
  assert.equal(next('no').result, 'Your next question (keep what it asks, say it your way): "Do I fly?" Ask it once, then wait for their answer.');
  says('Do I fly?');
  hears('No.');
  // Their no ruled out the two who fly, and this is the question that may start by saying so: about
  // itself, in the first person, described and not quoted. (Told "you are not Groot", it said "You're not
  // Groot." on its own card, 2026-11-25.)
  const aloud = next('no');
  assert.equal(aloud.result, 'Your next question (keep what it asks, say it your way): "Am I green?" This once, say first, about yourself, in the first person and in three or four words of your own, that their last answer means you yourself are not Thor. Then the question, once, and wait for their answer.');
  assert.deepEqual(next('no'), aloud); // the same call again, before it has asked
  // Saying what it is not is not a guess at it, however it is put.
  says("So I'm not Thor. Am I green?");
  assert.equal(log().guess, null);
  assert.equal(shown(game).questions.cohost, 3);
  says("I'm no Thor, then. Am I green?");
  assert.equal(log().guess, null);
  hears('Yes.');
  assert.match(next('yes').result, /"I'm Hulk\."/);
  says("I'm Hulk.");
  hears('Yeah.');
  assert.equal(shown(game).phase, 'finished');
  assert.deepEqual(shown(game).tally!.cohost, [{ card: 'Hulk', questions: 4, gaveUp: false }]);
});

test('three guesses in ten come with two of the things it was told, and what the creator adds to an answer is kept as a clue', async () => {
  const roll = { value: 0.9 };
  const { game, log, next, says, hears } = await ownCard({ dice: () => roll.value, order: ['Wasp', 'Rocket', 'Thor', 'Hulk', 'Loki', 'Groot', 'Storm', 'Venom'] });
  for (const [question, answer] of [['Am I green?', 'No.'], ['Do I fly?', 'No, you walk everywhere on little legs.'], ['Am I a villain?', 'Nope.']] as const) {
    const handed = next(question === 'Am I green?' ? 'none' : 'no');
    // (Four questions in five start on the question: nothing is handed over to say in front of these.)
    assert.equal(handed.result, `Your next question (keep what it asks, say it your way): "${question}" Ask it once, then wait for their answer.`);
    says(question);
    hears(answer);
  }
  roll.value = 0;
  const guessed = next('no');
  assert.match(guessed.result, /^No question this time: it is time to guess\. This once, say first what got you there, in a few words of your own, from these two: Do I fly: no; Am I a villain: no\. Then your guess flat, as a statement and not a question, sounding sure of it: "I'm Rocket\." Then stop/);
  assert.deepEqual(log().learned, ['Am I green? no', 'Do I fly? no; they added: "No, you walk everywhere on little legs."', 'Am I a villain? no']);
  says("No wings, no evil plan. I'm Rocket.");
  hears('Yes!');
  assert.equal(shown(game).phase, 'finished');
});

test('a guess thrown back at it is taken in one line and kept as a clue: it is told once, and never to argue the fact', async () => {
  const { log, next, says, hears } = await ownCard();
  says(quoted(next().result));
  hears('Yes.');
  says(quoted(next('yes').result)); // "Am I Loki?"
  const thrown = 'No! Why would you be Loki? I told you, you are not a villain.';
  hears(thrown);
  const told = next('no');
  assert.equal(told.result, `They threw something back at you: "${thrown}" Take it in one short line, laughing at yourself or blaming their answers. Never argue the fact and never explain. Then call my_next_question again for your next move.`);
  assert.doesNotMatch(told.result, /factual reason|acknowledge|genuinely disagree/);
  assert.equal(log().learned.at(-1), `They told you ${thrown}`);
  // The call it is asked to make gets its move, and the line is not thrown at it a second time.
  assert.match(next('no').result, /^Your next question/);
  assert.equal(log().learned.filter((fact) => fact.startsWith('They told you')).length, 1);
  // Left unanswered, the same thing is asked of it by the game, once.
  const other = await ownCard();
  other.says(quoted(other.next().result));
  other.hears('Yes.');
  other.says(quoted(other.next('yes').result));
  other.hears(thrown);
  other.quiet.ms = 4100;
  other.game.tick();
  assert.match(other.asked.at(-1)!, /^They threw something back at you: .* Never argue the fact and never explain\. Then call my_next_question again for your next move\.$/);
  assert.match(other.next('no').result, /^Your next question/);
});

test('a voice that is handed its words has no moves to call: the engine makes them, and most are fixed words', async () => {
  const live = turns(table().set, { dice: () => 0.9 });
  assert.deepEqual(live.tools.map((tool) => tool.name), ['my_next_question', 'guess_my_card', 'creator_guessed', 'creator_gave_up']);
  const { game, spoken, asides, cues, asked, quiet, log, says, hears } = await ownCard({ chain: true });
  assert.deepEqual(game.tools, []);
  const own = game.rules.split('HOW YOU PLAY')[0]!;
  assert.doesNotMatch(own, /my_next_question|guess_my_card|creator_guessed|creator_gave_up|call /);
  assert.match(own, /YOU DO NOT MAKE UP YOUR OWN QUESTIONS, and you do not pick the name to guess\. Both are the producer's\./);
  // (Most misses get no line, as in the reference Shorts, and the line is described and not phrased: asked
  // for as what it was sure it was, two misses 9 s apart came back "I was so sure...", who-sonnet-scripted
  // 37.2 and 46.5, 2026-11-25.)
  assert.match(own, /After a missed guess your next move usually comes straight away; now and then one short line of your own first, a groan or a dig at their answers\. You never defend a guess with a fact\./);
  assert.doesNotMatch(own, /sure you were|blame on their answers/);
  // Its card goes to its writer in silence, and its first question is said for it.
  assert.match(cues.at(-1)!, /^A card is on YOUR head now: they can see it and you cannot\./);
  assert.deepEqual(spoken.map((one) => one.line), ['Guess your hero. Fewest questions wins.', 'Am I green?']);
  const before = asked.length;
  says('Am I green?');
  // Talk is not an answer: the question stays theirs, nothing is handed to the voice, and nothing is asked twice to hurry them.
  assert.equal(hears('Hmm, let me think about that one.'), null);
  says('Take your time.');
  quiet.ms = 20_000;
  game.tick();
  game.tick();
  assert.equal(spoken.length, 2);
  assert.equal(asked.length, before);
  // Their answer is answered at once with its next move, in fixed words: here the guess.
  assert.deepEqual(hears('Yes.'), { line: 'Am I Loki?' });
  says('Am I Loki?');
  // The first miss of a card is the writer's line: what happened, the line asked of it, and the question to ask after it.
  const notes = asides.length;
  assert.equal(hears('No.'), null);
  assert.equal(asides.length, notes + 1);
  assert.equal(asides.at(-1), 'Loki was wrong. One short line of your own first: a groan, or a dig at their answers. Then ask this, word for word: "Am I a guy?" Then stop and wait for their answer.');
  says('Ugh. Am I a guy?');
  // The engine's ears are the only judge of their answer: one that does not open on the word is still
  // read. It shows on the board as a move of theirs, until the cohost's next move takes it.
  game.onCreatorSaid('Uh, yeah.', at() + 1000);
  assert.deepEqual([log().asking, log().answered], ['Am I a guy?', 'yes']);
  assert.deepEqual(game.quickLine!('Uh, yeah.'), { line: 'Am I Hulk?' });
  assert.deepEqual([log().asking, log().answered], [null, null]);
  says('Am I Hulk?');
  assert.equal(hears('Yes!'), null);
  assert.equal(shown(game).phase, 'finished');
  assert.match(asides.at(-1)!, /^You were right: you are Hulk\./);
  assert.deepEqual(shown(game).tally!.cohost, [{ card: 'Hulk', questions: 4, gaveUp: false }]);
  // Nothing was asked of it as a cue in the whole card: every move rode on a sentence of theirs or went straight to the voice.
  assert.equal(asked.length, before);
});

test('on a voice that is handed its words, one question in five is its writer\'s, with what the answer ruled out; a voice in the middle of a line is asked for the words', async () => {
  const { spoken, asides, says, hears } = await ownCard({ chain: true, dice: () => 0, order: ['Venom', 'Wasp', 'Hulk', 'Thor', 'Loki', 'Groot', 'Rocket', 'Storm'] });
  // (With dice of 0 the card opens on a name, said flat.)
  assert.equal(spoken.at(-1)!.line, "I'm Venom.");
  says("I'm Venom.");
  assert.equal(hears('No.'), null);
  assert.match(asides.at(-1)!, /^Venom was wrong\. One short line of your own first: .* Then ask this, word for word: "Do I fly\?"/);
  says('Fine. Do I fly?');
  assert.equal(hears('No, you walk.'), null);
  // (About itself, in the first person: see askQueued.)
  assert.equal(asides.at(-1), 'Their last answer means you yourself are not Thor: say that first, about yourself, in the first person and in three or four words of your own. Then ask this, word for word: "Am I green?" Then stop and wait for their answer.');
  says("So I'm not Thor. Am I green?");
  assert.deepEqual(hears('You are.'), { line: "I'm Hulk." });

  // In the middle of a line of its own, its voice cannot be handed the first question: it is asked for it.
  const busy = await ownCard({ chain: true, say: false });
  assert.equal(busy.asked.at(-1), 'Your next line is this, word for word, with nothing in front of it: Am I green?');
});

test('on a voice that is handed its words, a hint is asked for in its writer\'s words, taken in one word handed to its voice, and the move after it follows at the first second of quiet', async () => {
  const { set, spoken, asides, asked, said, quiet } = chainTable();
  const game = turns(set, { chain: true, dice: () => 0.9 });
  game.start();
  game.tick();
  game.onCreatorSaid('I give up.', at());
  game.onAction({ kind: 'next' });
  const hears = (line: string) => {
    game.onCreatorSaid(line, at() + 1000);
    return game.quickLine!(line);
  };
  const says = (line: string) => {
    said.push(line);
    game.tick();
  };
  quiet.ms = 500;
  // Seven questions, each answered with the next one in fixed words.
  let question = spoken.at(-1)!.line;
  for (let i = 0; i < 6; i++) {
    says(question);
    question = (hears('No.') as { line: string }).line;
    assert.ok(deck.openers!.includes(question), question);
  }
  says(question);
  // Stuck, it asks for a hint, and that line is its writer's.
  assert.equal(hears('No.'), null);
  assert.equal(asides.at(-1), 'No question this time. You are sick of this card: ask them for a hint, in five words or fewer of your own. Then stop and wait.');
  // A writer that says something else is asked for it, once.
  const before = asked.length;
  says('This card is cursed.');
  assert.equal(asked.at(-1), 'Ask them for a hint now, in a few words. Then stop.');
  says('Come on, a hint?');
  assert.equal(asked.length, before + 1);
  // The hint is taken in one word handed straight to its voice, with nothing for its writer, and more of
  // it is only added to it. (Told to take it in three or four words, it said "Shield. Okay, that helps."
  // and asked one more question before its guess; handed one surprised word for its writer, it said "Wait,
  // what?" and the guess came 2.5 s later as another line: who-sonnet-scripted 60.7, 2026-11-25.)
  const notes = asides.length;
  const took = hears('You are very, very angry.');
  assert.ok(!!took && ['Ohh.', 'Ohhh.'].includes(took.line), JSON.stringify(took));
  assert.equal(asides.length, notes, 'nothing for its writer');
  assert.equal(hears('And you are green all over.'), null);
  assert.equal(asides.length, notes);
  assert.deepEqual((game.logEntry() as { learned: string[] }).learned.filter((fact) => fact.startsWith('A hint')), ['A hint they gave you You are very, very angry. And you are green all over.']);
  says(took!.line);
  const fixed = spoken.length;
  game.tick();
  assert.equal(spoken.length, fixed, 'not into the half second after its own word');
  quiet.ms = 900;
  game.tick();
  assert.equal(spoken.length, fixed, 'not before a second of quiet');
  // Held, because they have brought their own life in, its move waits with the rest of the game.
  game.pause!(25_000);
  quiet.ms = 1000;
  game.tick();
  assert.equal(spoken.length, fixed, 'held');
  wait(25_100);
  // Its next move comes at the first second of quiet, in fixed words, and asking for the hint did not count as a question.
  game.tick();
  assert.equal(spoken.length, fixed + 1);
  assert.ok(deck.openers!.includes(spoken.at(-1)!.line), spoken.at(-1)!.line);
  assert.equal(shown(game).questions.cohost, 7);
  game.tick();
  assert.equal(spoken.length, fixed + 1);
});

test('where it stands is whose head the card is on, and with the card on the creator there are no fixed words to hand over', () => {
  const { set, spoken, said } = chainTable();
  const game = turns(set, { chain: true, dice: () => 0.9 });
  game.start();
  assert.equal(game.whereItStands!(), '');
  game.tick();
  // (Nothing about who asks: "they ask, and you answer" went with every sentence of theirs and came back
  // as "Okay, I'm ready. Ask me.", who-sonnet-replay 116.6, 2026-11-25.)
  assert.equal(game.whereItStands!(), 'the card is on their head');
  const card = (game.logEntry().cards as { creator: string }).creator;
  game.onCreatorSaid('Am I a guy?', at());
  assert.equal(game.quickLine!('Am I a guy?'), null);
  said.push('Yeah.');
  game.tick();
  // The loud yes went to the voice as the game took their line: it is not handed over a second time.
  game.onCreatorSaid(`Am I ${card}?`, at());
  assert.equal(game.quickLine!(`Am I ${card}?`), null);
  assert.deepEqual(spoken.map((one) => one.line), ['Guess your hero. Fewest questions wins.', "That's it!"]);
  assert.equal(game.whereItStands!(), 'no card is on a head: the next one goes on yours');
  game.onAction({ kind: 'next' });
  assert.equal(game.whereItStands!(), 'the card is on your head: you ask, and they answer');
});

test('an answer is read wherever it comes in the line, and talk is not one', () => {
  for (const [line, answer] of [
    ['Yes.', 'yes'], ['Uh, yeah.', 'yes'], ['Oh, definitely.', 'yes'], ['He does.', 'yes'], ['You are.', 'yes'], ['I think so.', 'yes'], ['Let me think. Yeah, you do.', 'yes'],
    ['Nope.', 'no'], ['Well, no.', 'no'], ["I don't think so.", 'no'], ['Hmm. Not really.', 'no'], ["You don't.", 'no'], ['He is not.', 'no'], ['Why would you ask that? No.', 'no'],
    ['I mean, kind of.', 'kind of'], ['Hmm, sort of?', 'kind of'],
  ] as const) assert.equal(answerAnywhere(line), answer, line);
  for (const line of ['Hmm, let me think about that one.', 'No idea.', 'Not sure, to be honest.', 'You are very, very angry.', 'That is a good question.', 'What do you mean?']) assert.equal(answerAnywhere(line), null, line);
});

test('a slip of its own named in so many words is the session\'s to cue: the game asks for nothing more, and a real challenge is still answered', () => {
  const { set, asked, quiet } = table();
  const game = turns(set, { dice: () => 0.9 });
  game.start();
  game.tick();
  const before = asked.length;
  // (The session's caught cue has gone out for this one: see cohost/dig.ts.)
  game.onCreatorSaid("That's not what I said.", at());
  quiet.ms = 4100;
  game.tick();
  assert.equal(asked.length, before);
  game.onCreatorSaid('Why would you say yes to that? That is wrong.', at());
  game.tick();
  assert.equal(asked.length, before + 1);
  assert.match(asked.at(-1)!, /^They challenged or corrected you:/);
});

test('a boast of theirs is the game\'s to give back: held once, and the right guess that makes the board the cohost\'s throws their words back', async () => {
  const { game, next, says, hears, cues } = await ownCard();
  assert.equal(game.onJudged!("I'm gonna smoke you at this, easy.", 'boast', Date.now()), true);
  assert.equal(game.onJudged!('I always win at this.', 'boast', Date.now()), true, 'a second is taken and let go, so the session tells it nothing');
  assert.equal(game.onJudged!('That one was funny.', 'punchline', Date.now()), false);
  says(quoted(next().result)); // "Am I green?"
  hears('Yes.');
  says(quoted(next('yes').result)); // "Am I Loki?"
  hears('No.');
  says(quoted(next('no').result)); // "Am I a guy?"
  hears('Yes.');
  // They gave their card up, so a right guess here makes the board its own: the moment their words go back.
  const guess = next('yes');
  assert.match(guess.result, /"Am I Hulk\?".* If they say you are right: Earlier in this game they said "I'm gonna smoke you at this, easy", and it has just gone wrong for them: give them their own words back, once, in one line\. No number\.$/);
  assert.doesNotMatch(guess.result, /I always win/);
  says('Am I Hulk?');
  hears('Yes!');
  assert.match(cues.at(-1)!, /^You were right: you are Hulk\. Earlier in this game they said "I'm gonna smoke you at this, easy", and it has just gone wrong for them: give them their own words back, once, in one line\. No number\./);
});

test('on a voice that is handed its words, a guess with something in front of it is always a question, so it is said whole', async () => {
  // (Dice of 0.2: the cards are Groot on the creator and Thor on the cohost, and the guess is dealt flat with two facts in front.)
  const { spoken, asides, says, hears, log } = await ownCard({ chain: true, dice: () => 0.2 });
  assert.equal(spoken.at(-1)!.line, 'Am I a guy?');
  says('Am I a guy?');
  assert.equal(hears('Yes.'), null);
  says(`Not Wasp. ${quoted(asides.at(-1)!)}`);
  assert.deepEqual(hears('No.'), { line: 'Do I fly?' });
  says('Do I fly?');
  assert.equal(hears('Yes.'), null);
  // A chain voice cuts a line to one sentence three times in four: a flat guess after the facts would be the one cut.
  assert.match(asides.at(-1)!, /^Say what got you there in a few words of your own, from these two: .+\. Then your guess, word for word: "Am I Thor\?" Then stop/);
  assert.doesNotMatch(asides.at(-1)!, /I'm Thor/);
  says('No villain, and I fly. Am I Thor?');
  assert.deepEqual(log().guess, { name: 'Thor', right: true });
  hears('Yes!');
  assert.equal(log().guess, null);
});

// From the review of 2026-11-25: each of these failed before its fix, and stays to keep it fixed.

/** Its own card played to its request for a hint: seven questions, every answer a no (stock questions, no table, no picker). */
async function toTheHint() {
  const made = await ownCard({ noTable: true });
  made.quiet.ms = 500;
  let move = made.next();
  for (let i = 0; i < 12 && !/ask them for a hint/.test(move.result); i++) {
    // (Out of stock questions, it makes one up, as it is told to.)
    made.says(/"([^"]+[?.])"/.exec(move.result)?.[1] ?? `Do I have power number ${i}?`);
    made.hears('No.');
    move = made.next('no');
  }
  assert.match(move.result, /ask them for a hint/);
  return made;
}

test('on a voice that calls its moves, the hint it asked for, or a no to it, gets its next move even after a line of its own about it', async () => {
  const given = await toTheHint();
  given.says('Ugh. Give me a hint.');
  given.hears('You are really, really angry.');
  // It takes the hint in a line of its own, with no call, as the rules let it.
  given.says('Angry. Okay.');
  const after = given.next('none');
  assert.ok(!after.quiet, after.result);
  assert.match(after.result, /^(?:Nothing is prepared this time|Your next question)/);
  const refused = await toTheHint();
  refused.says('Give me a hint.');
  refused.hears('No.');
  refused.says('Fine.');
  assert.match(refused.next('none').result, /^(?:Nothing is prepared this time|Your next question)/);
  // Asked for and not answered yet, it still waits.
  const waiting = await toTheHint();
  waiting.says('Give me a hint.');
  assert.equal(waiting.next('none').result, 'You have asked them for a hint. Wait silently for it.');
});

test('a hint it asked for that never comes is taken as none after twelve seconds of quiet, and its own card goes on', async () => {
  // (A scripted game of 2026-11-25 asked twice, 39 s apart, and was still waiting at eight minutes.)
  const waiting = await toTheHint();
  waiting.says('Give me a hint.');
  const before = waiting.asked.length;
  waiting.game.tick(); // (sets down that the request was said)
  waiting.quiet.ms = 60_000;
  wait(11_000);
  waiting.game.tick();
  assert.equal(waiting.asked.length, before, 'still theirs at eleven seconds');
  wait(1_500);
  waiting.game.tick();
  assert.equal(waiting.asked.length, before + 1);
  assert.match(waiting.asked.at(-1)!, /No hint came\. Carry on with your own card: call my_next_question/);
  assert.match(waiting.next('none').result, /^(?:Nothing is prepared this time|Your next question)/);
  // Once: the next quiet does not ask again.
  waiting.game.tick();
  assert.equal(waiting.asked.length, before + 1);
});

test('on a voice that calls its moves, an answer the ears cannot read on its first word is taken from its report once they have spoken since the question', async () => {
  const { next, says, hears, log } = await ownCard({ noTable: true });
  says(quoted(next().result));
  hears('No.');
  const second = quoted(next('no').result);
  says(second);
  hears('Uh, no.');
  says('Okay.');
  // The same answer as the one that chose this question, reported after a line of theirs: not a repeated call.
  const after = next('no');
  assert.match(after.result, /^Your next question/);
  assert.ok(log().learned.includes(`${second} no`), log().learned.join(' | '));
  // The same call made again after the question is said, with nothing of theirs since, still waits.
  says(quoted(after.result));
  assert.equal(next('no').result, 'They have heard the question. Wait silently for their answer.');
});

test('on a voice that calls its moves, thinking out loud about its question leaves the question with them: nothing asks for a move, and a call for one waits', async () => {
  for (const thinking of ['Hold on, let me think.', 'Hmm, I need to think about that one.', 'Hang on.']) {
    const { next, says, hears, asked, quiet, game, log } = await ownCard();
    const first = quoted(next().result);
    says(first);
    hears(thinking);
    const before = asked.length;
    quiet.ms = 4100;
    game.tick();
    assert.equal(asked.length, before, `${thinking} ${asked.at(-1)}`);
    assert.equal(next('none').result, 'They have heard the question. Wait silently for their answer.', thinking);
    assert.equal(log().asking, first);
    assert.ok(!log().learned.some((fact) => /no clear answer|They told you/.test(fact)), log().learned.join(' | '));
    // Their answer, when it comes, is what its next move is made from.
    hears('Yes.');
    assert.match(next('yes').result, /"Am I Loki\?"/);
  }
  // A real challenge to the question is taken in a line, and no move comes with it: the question stands.
  const thrown = 'They threw something back at you: "Why would you even ask that?" Take it in one short line, laughing at yourself or blaming their answers. Never argue the fact and never explain.';
  const left = await ownCard();
  left.says(quoted(left.next().result));
  left.hears('Why would you even ask that?');
  left.quiet.ms = 4100;
  left.game.tick();
  assert.equal(left.asked.at(-1), thrown);
  assert.equal(left.next('none').result, 'They have heard the question. Wait silently for their answer.');
  // Calling by itself, it is told the same, and then waits.
  const called = await ownCard();
  called.says(quoted(called.next().result));
  called.hears('Why would you even ask that?');
  assert.equal(called.next('none').result, thrown);
  assert.equal(called.next('none').result, 'They have heard the question. Wait silently for their answer.');
  assert.equal(called.log().asking, 'Am I green?');
});

test('on a voice that is handed its words, asking for time is not a line thrown back, and a real one is taken without the question asked again or a move', async () => {
  const { asides, says, hears, spoken, log, quiet } = await ownCard({ chain: true });
  quiet.ms = 500;
  const question = spoken.at(-1)!.line;
  says(question);
  const notes = asides.length;
  for (const line of ['Hold on.', 'Hang on, let me think.']) assert.equal(hears(line), null);
  assert.equal(asides.length, notes);
  assert.ok(!log().learned.some((fact) => fact.startsWith('They told you')), log().learned.join(' | '));
  assert.equal(hears('Why would you even ask that?'), null);
  assert.equal(asides.at(-1), 'They threw something back at you: "Why would you even ask that?" Take it in one short line, laughing at yourself or blaming their answers. Never argue the fact and never explain.');
  assert.equal(log().asking, question);
  // With nothing of its own out, the same: asking for time is talk, and a move never rides with a line thrown back.
  const out = await ownCard({ chain: true, noTable: true });
  out.quiet.ms = 500;
  let line = out.spoken.at(-1)!.line;
  for (let i = 0; i < 3; i++) {
    out.says(line);
    line = (out.hears('No.') as { line: string }).line;
  }
  out.says(line);
  assert.equal(out.hears('No.'), null);
  assert.match(out.asides.at(-1)!, /^Ask ONE new yes-or-no question/);
  await settled();
  const had = out.asides.length;
  assert.equal(out.hears('Hold on.'), null);
  assert.equal(out.asides.length, had);
  assert.equal(out.hears('Why would you even ask that?'), null);
  assert.equal(out.asides.at(-1), 'They threw something back at you: "Why would you even ask that?" Take it in one short line, laughing at yourself or blaming their answers. Never argue the fact and never explain.');
  out.says('Okay, okay.');
  // Its move follows at the first quiet.
  out.quiet.ms = 1600;
  out.game.tick();
  assert.match(out.asked.at(-1)!, /^Ask ONE new yes-or-no question/);
});

test('on a voice that calls its moves, the question it was handed, said its own way, is the table\'s question: its answer rules names out, and it is not handed again', async () => {
  const { game, next, says, hears, log } = await ownCard();
  assert.equal(quoted(next().result), 'Am I green?');
  says('Am I, like, green?');
  assert.equal(log().asking, 'Am I green?');
  hears('Yes.');
  assert.match(next('yes').result, /"Am I Loki\?"/);
  assert.equal(log().left, 2);
  assert.equal(shown(game).questions.cohost, 1);
  // A different question, or the same one turned around, is a question of its own.
  for (const own of ['Am I not green?', 'Am I a villain?']) {
    const other = await ownCard();
    assert.equal(quoted(other.next().result), 'Am I green?');
    other.says(own);
    assert.equal(other.log().asking, own);
  }
});

// From the judging of twelve test games, 2026-11-25: each of these failed before its fix.

const MARVEL = ['Venom', 'Deadpool', 'Wolverine', 'Spider-Man', 'Thor'].map((name) => ({ id: name.toLowerCase().replace(/\W/g, ''), name }));

test('a name is a guess only in a sentence that is one: "Am I X?", "Is it X?", or the name alone', () => {
  const named = (line: string) => guessedIn(line, MARVEL).map((item) => item.name);
  for (const line of ['Am I Spider-Man?', 'Spider-Man?', 'Wait. Am I Spider-Man?', 'Uh, Spider-Man?', 'Is it Spider-Man?', "I'm Spider-Man.", 'Am I, like, Spider-Man?', "I'm gonna say Spider-Man.", 'Am I the Spider-Man?', 'Spider-Man has a mask, am I Spider-Man?', "I'm gonna guess Spider-Man.", "I'm going to guess Spider-Man.", 'Let me guess, Spider-Man?', 'Could I be Spider-Man?', 'Would I be Spider-Man?', 'Could it be Spider-Man?', 'Spider-Man, final answer.']) {
    assert.deepEqual(named(line), ['Spider-Man'], line);
  }
  // (A bare "I guess" stays talk, 2026-11-25.)
  for (const line of ['I guess Thor is stronger.', 'Could I be stronger than Thor?', 'He has powers, why would you guess Deadpool?', 'Wolverine has superpowers. He can live forever.', 'Do I fight Spider-Man?', 'Am I stronger than Thor?', 'Am I in a movie with Thor?', 'Am I like Thor?', 'Is Thor stronger than me?', "I'm not Thor.", "The first person I think of is Thor, I don't know what's wrong with you"]) {
    assert.deepEqual(named(line), [], line);
  }
});

test('on their card, a name in talk or in a question about something else is not a wrong guess: no flat no, no count, nothing towards a hint', () => {
  // (who-sonnet-replay 180.2: "He has powers, why would you guess Deadpool?" got "No." on a chain voice.)
  const marvel: Deck = { ...deck, id: 'who-names', rounds: 1, items: MARVEL };
  const { set, asides, said } = chainTable();
  const game = turns(set, { chain: true, dice: () => 0.9 }, [], marvel);
  game.start();
  game.tick();
  assert.equal((game.logEntry().cards as { creator: string }).creator, 'Venom');
  const count = () => shown(game).questions.creator;
  const heard = (line: string) => {
    const notes = asides.length;
    game.onCreatorSaid(line, at());
    said.push(`(its answer to: ${line})`);
    game.tick();
    return asides.slice(notes);
  };
  const ANSWER = new Set(ANSWER_NOTES.map(([, note]) => note));
  const NO = 'The answer is no. Say the one word and nothing else.';
  // Talk and complaints with a name in them: nothing is dealt and nothing is counted.
  assert.deepEqual(heard('He has powers, why would you guess Deadpool?'), []);
  assert.deepEqual(heard('Wolverine has superpowers. He can live forever.'), []);
  assert.equal(count(), 0);
  // A question that names another card is a question, answered as one (on a Venom card the true answer is yes).
  const fight = heard('Do I fight Spider-Man?');
  assert.equal(fight.length, 1);
  assert.ok(ANSWER.has(fight[0]!), fight[0]);
  assert.equal(count(), 1);
  // A guess at a name, put as one or said alone, is a guess.
  assert.deepEqual(heard('Am I Spider-Man?'), [NO]);
  assert.deepEqual(heard('Deadpool?'), [NO]);
  assert.equal(count(), 3);
  // Their own card named in a question is not their guess at it.
  heard('Is Venom stronger than me?');
  assert.equal(shown(game).phase, 'asking');
  heard('Wait. Am I Venom?');
  assert.equal(shown(game).phase, 'solved');
  assert.deepEqual(shown(game).tally!.creator, [{ card: 'Venom', questions: 5, gaveUp: false }]);
});

test('a line of the cohost\'s in the same words as the last is still a new line: one answer to each question, not two', () => {
  // (who-sonnet-replay 42.3: "No." and then, 5 s later with nothing between, "No." again: the second
  // answer in the same words was not seen, and four seconds on it was asked to answer again.)
  const { set, asked, said, quiet } = table();
  const game = turns(set, { dice: () => 0.9 });
  game.start();
  game.tick();
  quiet.ms = 500;
  game.onCreatorSaid('Am I part of a team?', at());
  said.push('No.');
  game.tick();
  game.onCreatorSaid('Am I part of the Guardians of the Galaxy?', at());
  said.push('No.');
  game.tick();
  const before = asked.length;
  quiet.ms = 4100;
  game.tick();
  assert.equal(asked.length, before, `its second "No." answered the second question: ${asked.at(-1)}`);
  // A reply with no words in it adds no line, and the last one is not taken again.
  const lines: string[] = ['No.'];
  const watch = watchLines(() => lines);
  assert.equal(watch.look().fresh, true);
  watch.seen();
  assert.equal(watch.look().fresh, false);
  lines.push('No.');
  assert.deepEqual(watch.look(), { line: 'No.', fresh: true });
  watch.seen();
  assert.equal(watch.look().fresh, false);
});

test('on its own card, stuck at seven questions with a guess ready, it guesses and does not ask for a hint', async () => {
  // (who-sonnet-scripted 57.4 and 71.8: it asked for a hint because it was at seven, when the answers
  // pointed at one name.) Here the picker has a guess from the seventh question on.
  const picks = (user: string) => ((user.match(/^- "/gm) ?? []).length >= 6 ? '{"yes": {"guess": "Hulk", "left": ["Hulk"]}, "no": {"guess": "Hulk", "left": ["Hulk"]}, "kind of": {"guess": "Hulk", "left": ["Hulk"]}}' : null);
  const { game, next, says, hears, quiet } = await ownCard({ noTable: true, picks });
  quiet.ms = 500;
  let move = next();
  for (let i = 0; i < 12 && !/time to guess|ask them for a hint/.test(move.result); i++) {
    says(/"([^"]+[?.])"/.exec(move.result)?.[1] ?? `Do I have power number ${i}?`);
    await settled();
    hears('No.');
    move = next('no');
  }
  assert.equal(shown(game).questions.cohost, 7);
  assert.doesNotMatch(move.result, /hint/);
  assert.match(move.result, /time to guess.*"Am I Hulk\?"/);
});

test('the hint it asked for is what the picker guesses from, and the guess after it carries the surprise', async () => {
  // (who-sonnet-scripted 114.5: "Shield." -> "Shield. Okay, that helps." -> "Do I carry the shield?" ->
  // "Am I Captain America?", 10 s and a question after the hint.)
  const picks = (user: string) => (/A hint they gave you/.test(user) ? '{"next": {"guess": "Hulk", "left": ["Hulk"]}}' : null);
  const made = await ownCard({ noTable: true, picks });
  made.quiet.ms = 500;
  let move = made.next();
  for (let i = 0; i < 12 && !/ask them for a hint/.test(move.result); i++) {
    made.says(/"([^"]+[?.])"/.exec(move.result)?.[1] ?? `Do I have power number ${i}?`);
    made.hears('No.');
    move = made.next('no');
  }
  made.says('Give me a hint.');
  made.hears('You are very, very angry.');
  await settled();
  assert.match(made.picker.at(-1)!.user, /They have just given you a hint: if one name on the list fits it and everything known, the move is a guess at it\./);
  const guess = made.next('none');
  assert.match(guess.result, /They have just given you a hint: one surprised word about it first, then your guess as a question, sounding sure of it: "Am I Hulk\?"/);
});

test('on a live voice, after its own wrong guess has been taken in a line, its next move is asked for at the first quiet', async () => {
  // (who-gemini-scripted 60.8: "No." -> "Ah, crud." -> 10.7 s of nothing on its own card.)
  const { next, says, hears, asked, quiet, game } = await ownCard();
  says(quoted(next().result)); // "Am I green?"
  hears('Yes.');
  says(quoted(next('yes').result)); // "Am I Loki?"
  quiet.ms = 500;
  hears('No.');
  says('Ugh, I really thought I was Loki.');
  const before = asked.length;
  quiet.ms = 1400;
  game.tick();
  assert.equal(asked.length, before, 'not before a moment of quiet');
  quiet.ms = 1600;
  game.tick();
  assert.equal(asked.at(-1), 'Call my_next_question and ask what it gives you.');
  assert.match(next('none').result, /^Your next question/);
  quiet.ms = 9000;
  game.tick();
  assert.equal(asked.length, before + 1, 'once');
});

// From the second judging of twelve test games, 2026-11-25: each of these failed before its fix.

test('with the card on their head nothing it is told says who asks or hands them the turn', () => {
  // (who-sonnet-replay: "Okay, I'm ready. Ask me.", "Take your time, I'm not going anywhere." and six
  // more lines that sent him back to his card, from the engine's own words sent with every sentence.)
  const asides: string[] = [];
  const { set, cues, said } = chainTable({ aside: (text) => void (text && asides.push(text)) });
  const game = turns(set, { chain: true, dice: () => 0.9 });
  game.start();
  game.tick();
  const told = () => [game.whereItStands!(), ...cues, ...asides].join('\n');
  game.onCreatorSaid('Am I a guy?', at());
  said.push('Do I fly, though?'); // a question about itself, which it has no card to ask
  game.onCohostSaid!('Do I fly, though?');
  game.onCreatorSaid('Are you still there?', at());
  const own = game.rules.split('WHEN THE CARD IS ON YOUR HEAD')[0]!;
  for (const text of [told(), own]) assert.doesNotMatch(text, /they ask,|they ask when|ask me|your turn|the floor is theirs|leave them the floor|time to think|hand it over/i, text);
  assert.match(own, /You have no card\. You ask nothing about yourself and you guess nothing: you only answer, every time\./);
  assert.match(asides.at(-1)!, /^You have no card: the card is on their head, and you only answer\.$/);
});

/** Its own card on a voice that is handed its words, played to a miss at a time: a picker that guesses a name not yet tried for any answer. */
async function toItsMisses(roll: { value: number }) {
  const names = ['Thor', 'Loki', 'Groot', 'Rocket'];
  const picks = (user: string) => {
    if (!/not answered yet/.test(user)) return null;
    const tried = /Names already guessed, all wrong: ([^.]*)\./.exec(user)?.[1] ?? '';
    const name = names.find((one) => !tried.includes(one))!;
    return JSON.stringify({ yes: { guess: name }, no: { guess: name }, 'kind of': { guess: name } });
  };
  const made = await ownCard({ chain: true, noTable: true, picks, dice: () => roll.value });
  /** Its question is answered, its guess at a name is said, and that guess is ruled wrong: what its voice and its writer are handed. */
  const miss = async (question: string) => {
    made.says(question);
    await settled();
    const guess = made.hears('Yes.') as { line: string };
    made.says(guess.line);
    const notes = made.asides.length;
    const line = made.hears('No.');
    return { guess: guess.line, line, note: made.asides.length > notes ? made.asides.at(-1)! : null };
  };
  return { ...made, miss };
}

test('on a voice that is handed its words, a miss of its own gets a line of its own on the first of a card and about one in three after, never two running', async () => {
  // (Every miss had one, asked for as what it was sure it was, or blame on their answers: "I was so sure,
  // that mask threw me." and "I was so sure I was Deadpool, your answers are junk." 9 s apart,
  // who-sonnet-scripted 37.2 and 46.5. In the reference Shorts most wrong names get no line at all.)
  const roll = { value: 0.9 };
  const { spoken, miss } = await toItsMisses(roll);
  const first = await miss(spoken.at(-1)!.line);
  assert.equal(first.guess, 'Am I Thor?');
  assert.equal(first.line, null);
  assert.equal(first.note, 'Thor was wrong. One short line of your own first: a groan, or a dig at their answers. Then ask this, word for word: "Do I fly?" Then stop and wait for their answer.');
  assert.doesNotMatch(first.note!, /sure you were|blame on their answers/);
  // The next, straight after one that had a line, has none: its question goes to the voice in fixed words.
  const second = await miss('Ugh. Do I fly?');
  assert.equal(second.guess, 'Am I Loki?');
  assert.deepEqual(second.line, { line: 'Am I a villain?' });
  assert.equal(second.note, null);
  // The third is dealt. Here the draw has no line in it: the request for a hint it is stuck on comes with nothing in front.
  const third = await miss('Am I a villain?');
  assert.equal(third.note, 'No question this time. You are sick of this card: ask them for a hint, in five words or fewer of your own. Then stop and wait.');
  // And when the draw has one, it comes first.
  const other = await toItsMisses(roll);
  await other.miss(other.spoken.at(-1)!.line);
  await other.miss('Ugh. Do I fly?');
  roll.value = 0;
  const dealt = await other.miss('Am I a villain?');
  assert.match(dealt.note!, /^Groot was wrong\. One short line of your own first: a groan, or a dig at their answers\. No question this time\./);
});

test('on a voice that is handed its words, the guess the hint points at follows its one word at the first second of quiet, in fixed words with nothing in front', async () => {
  // (who-sonnet-scripted 60.0 to 63.2: the hint, "Wait, what?" of its writer's, and the guess 2.5 s later.)
  const picks = (user: string) => (/A hint they gave you/.test(user) ? '{"next": {"guess": "Hulk", "left": ["Hulk"]}}' : null);
  const made = await ownCard({ chain: true, noTable: true, picks });
  made.quiet.ms = 500;
  let line = made.spoken.at(-1)!.line;
  for (let i = 0; i < 12 && !/ask them for a hint/.test(made.asides.at(-1) ?? ''); i++) {
    made.says(line);
    // (Out of stock questions, its writer makes one up, as it is told to.)
    line = made.hears('No.')?.line ?? `Do I have power number ${i}?`;
  }
  made.says('Ugh, give me a hint.');
  const took = made.hears('You are very, very angry.');
  assert.ok(!!took && ['Ohh.', 'Ohhh.'].includes(took.line), JSON.stringify(took));
  await settled(); // the picker reads the hint
  made.says(took!.line);
  const fixed = made.spoken.length;
  made.quiet.ms = 900;
  made.game.tick();
  assert.equal(made.spoken.length, fixed);
  made.quiet.ms = 1000;
  made.game.tick();
  assert.equal(made.spoken.at(-1)!.line, 'Am I Hulk?');
});

/** The last card is its own, and the game is theirs on the board: they had their own card at once (chain voice, played from the table). */
async function toItsLastGuess() {
  const made = chainTable({ think: async () => null, thinkWell: tableOf });
  const game = turns(made.set, { dice: () => 0.9, chain: true }, [], heroes());
  game.start();
  await settled();
  game.tick();
  game.onCreatorSaid('Am I Wasp?', at());
  game.onAction({ kind: 'next' });
  const says = (line: string) => {
    made.said.push(line);
    game.tick();
  };
  const hears = (line: string) => {
    game.onCreatorSaid(line, at() + 1000);
    return game.quickLine!(line);
  };
  says('Am I green?');
  says((hears('Yes.') as { line: string }).line); // "Am I Loki?"
  hears('No.');
  says('Ugh. Am I a guy?');
  says((hears('Yes.') as { line: string }).line); // "Am I Hulk?"
  made.quiet.ms = 500;
  return { ...made, game, says, hears };
}

test('asked how in the line that says its own guess is right, it says how after the loud word, and on its last card that they beat it waits for the line after', async () => {
  // (who-sonnet-scripted 66.2: "Yes! How did you get that?" got "LET'S GO! I'm Rocket! You beat me, Joel.",
  // and who-gemini-scripted 87.9 "Yes! You definitely beat me this time.": the how went unanswered.)
  const CONCEDE = 'That was the last card, and they won the game: one line that they beat you, and you mean it. Nothing after it, and how many each card took is on the board.';
  const asked = await toItsLastGuess();
  assert.equal(asked.hears('Yes! How did you get that?'), null);
  assert.equal(shown(asked.game).phase, 'finished');
  assert.equal(asked.asides.at(-1), 'You were right: you are Hulk. One or two loud words first: getting your own card is one of the moments a game earns. They asked how you got it: then that, in a few words of your own. No number. That was the last card. Nothing about who won in this line: that is for your next one.');
  const before = asked.asked.length;
  asked.says("YES! I'm Hulk! Green, and a guy.");
  assert.equal(asked.asked.length, before, 'not into its own line');
  asked.quiet.ms = 1000;
  asked.game.tick();
  assert.equal(asked.asked.at(-1), CONCEDE);
  asked.game.tick();
  assert.equal(asked.asked.length, before + 1, 'once');
  // They speak first: it is dropped.
  const moved = await toItsLastGuess();
  moved.hears('Yes! How did you get that?');
  moved.says("YES! I'm Hulk! Green, and a guy.");
  moved.hears('Okay, run it back.');
  const had = moved.asked.length;
  moved.quiet.ms = 5000;
  moved.game.tick();
  assert.equal(moved.asked.length, had);
  // Their yes taken from the first sentence of the line, before the rest is written down: the how goes in front of its line all the same.
  const split = await toItsLastGuess();
  split.hears('Yes!');
  assert.match(split.asides.at(-1)!, /after your reaction, one line that they beat you/);
  split.game.onCreatorSaid('Yes! How did you get that?', at() + 1000);
  assert.equal(split.asides.at(-1), 'They asked how you got it: after the loud word, that, in a few words of your own. Nothing about who won in this line: that is for your next one.');
  split.says("YES! I'm Hulk! Green, and a guy.");
  split.quiet.ms = 1000;
  split.game.tick();
  assert.equal(split.asked.at(-1), CONCEDE);
  // Not asked: the whoop and the concession in one line, as before, and nothing after.
  const plain = await toItsLastGuess();
  plain.hears('Yes!');
  assert.match(plain.asides.at(-1)!, /How you got there only if they ask\. No number\. That was the last card, and they won the game: after your reaction, one line that they beat you, and you mean it\./);
  const was = plain.asked.length;
  plain.says("YES! I'm Hulk! You beat me, though.");
  plain.quiet.ms = 5000;
  plain.game.tick();
  assert.equal(plain.asked.length, was);
  // A question with no how in it is not asking how: "Did I win?" asks who won, and who won is not held
  // back from it (review of 2026-11-25).
  for (const question of ['Yes! Did I win?', 'Yes! Are you serious?']) {
    const won = await toItsLastGuess();
    won.hears(question);
    assert.doesNotMatch(won.asides.at(-1)!, /They asked how|Nothing about who won/, question);
    assert.match(won.asides.at(-1)!, /after your reaction, one line that they beat you/, question);
    const had = won.asked.length;
    won.says("YES! I'm Hulk! You beat me, though.");
    won.quiet.ms = 5000;
    won.game.tick();
    assert.equal(won.asked.length, had, `${question}: no concession held for the line after`);
  }
  const after = await toItsLastGuess();
  after.hears('Yes!');
  const asides = after.asides.length;
  after.game.onCreatorSaid('Did I win?', at() + 1000);
  assert.equal(after.asides.length, asides, 'no how note for a question about who won');
});

test('what the last answer ruled out is said only while that answer is their last word and fresh', async () => {
  // (who-gemini-replay 154.3: "I'm not Venom. Am I a guy?" came 78 s after the answer that ruled Venom
  // out, with fries and producer talk between.)
  const play = async (between: (made: Awaited<ReturnType<typeof ownCard>>) => void) => {
    const made = await ownCard({ dice: () => 0, order: ['Venom', 'Wasp', 'Hulk', 'Thor', 'Loki', 'Groot', 'Rocket', 'Storm'] });
    made.says(quoted(made.next().result)); // "I'm Venom."
    made.hears('No.');
    made.says(quoted(made.next('no').result)); // "Do I fly?"
    made.hears('No.');
    between(made);
    return made.next('no').result;
  };
  assert.match(await play(() => undefined), /that their last answer means you yourself are not Thor\./);
  // Talk of theirs after the answer: it is not their last word any more.
  assert.doesNotMatch(await play((made) => made.hears('Having french fries right now, so good.')), /you yourself are not/);
  // Or it was given too long ago.
  assert.doesNotMatch(await play(() => wait(9000)), /you yourself are not/);
});
