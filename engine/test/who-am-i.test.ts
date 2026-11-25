import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck, WhoAmIDeck, WhoAmIState } from '@yapped/shared';
import { createGame, type Set } from '../src/game/game.js';
import { ASKS_ABOUT_SELF, GUESSES_SELF, PICKER, createWhoAmI, heardAmI, namesCard, readAnswer } from '../src/game/who-am-i.js';
import { buildSystemPrompt } from '../src/cohost/persona.js';

const deck: Deck = {
  id: 'test-who',
  title: 'Guess your test card',
  format: 'who-am-i',
  noun: 'test card',
  rounds: 2,
  items: [
    { id: 'thor', name: 'Thor' },
    { id: 'spider-man', name: 'Spider-Man', aliases: ['Peter Parker'] },
    { id: 'hulk', name: 'The Hulk' },
    { id: 'iron-man', name: 'Iron Man' },
  ],
};

// The game reads the clock, so the tests own it: time only moves when a test says so.
const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;

/** A game on a silent set, with the first cards already dealt. */
function play(remembered: string[] = [], think?: (system: string, user: string) => Promise<string | null>, theDeck: Deck = deck) {
  const said: string[] = [];
  const read: string[] = [];
  const sounds: string[] = [];
  const cues: { text: string; respond: boolean }[] = [];
  const lines = ['Ready to lose?'];
  const quiet = { ms: 60_000 };
  const set: Set = {
    announce: (text) => said.push(text),
    read: (text) => (read.push(text), 0),
    sound: (name) => sounds.push(name),
    cue: (text, respond) => cues.push({ text, respond: !!respond }),
    publish: () => undefined,
    recentLines: () => lines,
    interject: (text) => cues.push({ text, respond: true }),
    creatorTalkingFor: () => 0,
    quietFor: () => quiet.ms,
    pace: () => 1,
    judgeBid: async () => null,
    ...(think ? { think } : {}),
  };
  // The game with a card on each head at once, which is still there behind YAPPED_WHO_TOGETHER. (The one played a turn at a time has its own tests.)
  const game = createWhoAmI(theDeck as WhoAmIDeck, set, remembered);
  game.start();
  ahead += 3000;
  game.tick(); // the opening line has had its moment, so the cards go on
  const state = () => game.state() as WhoAmIState;
  /** Both cards, which only the recording is allowed to know. */
  const secret = () => (game.logEntry() as { cards: { creator: string; cohost: string } }).cards;
  const wait = (ms: number) => {
    ahead += ms;
    game.tick();
  };
  const creatorSays = (text: string) => game.onCreatorSaid(text, Date.now());
  const move = (name: string, args: Record<string, unknown>) => game.onCohostMove(name, args) as { ok: boolean; result?: string; reason?: string };
  return { game, state, secret, said, read, sounds, cues, lines, quiet, wait, creatorSays, move };
}

test('a name matches whatever the spacing, and only as whole words', () => {
  const spider = deck.items[1]!;
  assert.ok(namesCard('Am I Spider-Man?', spider));
  assert.ok(namesCard('am i spiderman', spider));
  assert.ok(namesCard('Wait, am I spider man or what', spider));
  assert.ok(namesCard('Am I Peter Parker?', spider), 'an alias counts');
  assert.ok(!namesCard('Am I a spider?', spider));
  assert.ok(namesCard('Am I Hulk?', deck.items[2]!), 'a leading "the" does not matter');
  assert.ok(!namesCard('Am I an author?', deck.items[0]!), '"Thor" is not found inside another word');
});

test('the transcriber\'s "and my" at the start of a sentence is put back to "Am I", and nowhere else', () => {
  // (Six times in five sessions: "and my door." for a guess at Thor.)
  assert.equal(heardAmI('and my thor?'), 'Am I thor?');
  assert.equal(heardAmI('Okay. And my a guy?'), 'Okay. Am I a guy?');
  assert.equal(heardAmI('Am my from space? and my strong?'), 'Am I from space? Am I strong?');
  for (const line of ['Me and my brother saw that one.', 'Am I a guy?', 'My card is hard.', 'You and my card do not get along.']) assert.equal(heardAmI(line), line);
  // Put back, the line names the card and asks about it.
  assert.ok(namesCard(heardAmI('and my thor?'), deck.items[0]!), 'the guess is heard');
  assert.ok(ASKS_ABOUT_SELF.test(heardAmI('And my a guy?')), 'the question is heard');
});

test('a guess at its own card is heard as a question, as a flat statement, and through the same mishearing', () => {
  for (const line of ['Am I Thor?', "I'm Thor.", 'I am Thor, obviously.', "It's Thor, isn't it.", 'I must be Thor.', "I've got to be Thor.", 'I gotta be Thor.', 'My guess: Thor.', 'And my Thor?', 'Hm. Am my Thor?']) assert.ok(GUESSES_SELF.test(line), line);
  for (const line of ['Thor would never do that.', 'You and my card do not get along.', 'Do I fly?']) assert.ok(!GUESSES_SELF.test(line), line);
});

test('not knowing is not a no', () => {
  for (const line of ['No idea.', 'Not sure.', 'No clue, honestly.', 'Not a clue.']) assert.equal(readAnswer(line), null, line);
  for (const line of ['No.', 'Nope.', 'Not really.', 'No, you do not.']) assert.equal(readAnswer(line), 'no', line);
});

test('the picker is under one order: guess at two names left, in words a twelve-year-old would use', () => {
  const told = PICKER('hero', ['Thor', 'Hulk']);
  assert.match(told, /Guess when the answers leave two names or fewer\. With three or more left, ask the question that splits them\. A guess must fit every answer so far\./);
  assert.match(told, /Use words a twelve-year-old would: strong, not superhuman strength; a robot arm, not a mechanical body part\./);
  assert.doesNotMatch(told, /Guess early|a confident wrong guess is fine/);
});

test('the reader opens the round and the creator is never shown their own card', () => {
  const { state, read, secret, cues } = play();
  assert.equal(state().phase, 'asking');
  assert.equal(state().round, 1);
  assert.deepEqual(read, ['Guess your test card.']);
  assert.equal(state().cards.creator, null, 'the studio must not get the creator\'s own card');
  assert.equal(state().cards.cohost?.name, secret().cohost);
  assert.notEqual(secret().creator, secret().cohost);
  // The cohost is told the creator's card and never its own.
  const dealt = cues.at(-1)!.text;
  assert.ok(dealt.includes(secret().creator));
  assert.ok(!cues.some((cue) => cue.text.includes(secret().cohost)), 'the cohost was told its own card');
});

test('every line the reader can say is known before the game starts', () => {
  const { game, read, state, sounds, wait } = play();
  for (let i = 0; i < 10 && state().phase !== 'finished'; i++) {
    game.onAction({ kind: 'next' });
    wait(10_000);
  }
  assert.equal(state().phase, 'finished');
  assert.deepEqual(read, ['Guess your test card.', 'Round two.']);
  assert.deepEqual(sounds, ['reveal', 'reveal'], 'skipped rounds reveal without a victory chime');
  for (const line of read) assert.ok(game.lines.includes(line), `"${line}" was not prepared`);
});

test('the creator wins the round by saying their card, and both cards are then shown', () => {
  const { state, secret, creatorSays, sounds, cues } = play();
  const mine = secret().creator;
  creatorSays('Am I a guy?');
  assert.equal(state().questions.creator, 1);
  creatorSays('Am I a guy? No wait.'); // the same line arriving again, longer, is still one question
  creatorSays(`Okay. Am I ${mine}?`);
  assert.equal(state().phase, 'solved');
  assert.equal(state().score.creator, 1);
  assert.equal(state().cards.creator?.name, mine);
  assert.equal(state().lastResult?.winner, 'creator');
  assert.deepEqual(sounds, ['win']);
});

test('when the creator gets it, the cohost is only corrected if it does not say so itself', () => {
  for (const [line, corrected] of [['Yes. Lucky guess.', false], ['Nope. Do I fly?', true]] as const) {
    const { secret, creatorSays, lines, wait, cues, quiet } = play();
    quiet.ms = 0;
    creatorSays(`Am I ${secret().creator}?`);
    const before = cues.length;
    lines.push(line);
    wait(300);
    assert.equal(cues.length, before + (corrected ? 1 : 0), line);
    // Only then is it told what was on its own head.
    if (corrected) assert.ok(cues.at(-1)!.respond && cues.at(-1)!.text.includes(secret().cohost));
  }
});

test('the cohost reports the creator\'s guess, right or wrong, and the producer rules on it', () => {
  const { state, secret, move } = play();
  const wrong = deck.items.find((item) => item.name !== secret().creator && item.name !== secret().cohost)!.name;
  const no = move('creator_guessed', { name: wrong });
  assert.ok(no.ok);
  assert.match(no.result!, /not their card/);
  assert.equal(state().phase, 'asking');
  const yes = move('creator_guessed', { name: secret().creator });
  assert.match(yes.result!, /They are right/);
  assert.match(yes.result!, /One loud word first, the instant they finish: yes or yeah\. They got it: they are [\w -]+, and the round is theirs\./);
  assert.doesNotMatch(yes.result!, /sore line|your excuse|rub it in/i);
  assert.equal(state().score.creator, 1);
  // A second report of the same guess, after the producer has already counted it, changes nothing.
  move('creator_guessed', { name: secret().creator });
  assert.equal(state().score.creator, 1);
});

test('the cohost guesses its own card, and the creator is the one who tells it yes or no', () => {
  const { state, secret, move, cues, lines, wait, creatorSays, quiet, sounds } = play();
  quiet.ms = 0;
  const wrong = deck.items.find((item) => item.name !== secret().creator && item.name !== secret().cohost)!.name;
  const miss = move('guess_my_card', { name: wrong });
  lines.push(`Am I ${wrong}?`);
  wait(300);
  assert.equal(state().phase, 'asking');
  const before = cues.length;
  creatorSays('No. Not even close.');
  assert.equal(state().phase, 'asking');
  assert.equal(cues.length, before, 'they told it no themselves, so the producer says nothing');
  assert.match(move('guess_my_card', { name: wrong }).result!, /already tried/);
  wait(2000);

  const hit = move('guess_my_card', { name: secret().cohost });
  assert.equal(hit.result!.replace(secret().cohost, wrong), miss.result, 'a right guess and a wrong one are told the same thing');
  lines.push(`Fine. Am I ${secret().cohost}?`);
  wait(300);
  assert.equal(state().phase, 'asking', 'nothing is revealed until they answer');
  assert.deepEqual(sounds, []);
  creatorSays('Yes! How?');
  assert.equal(state().phase, 'solved');
  assert.equal(state().score.cohost, 1);
  assert.deepEqual(sounds, ['win']);
});

test('the cohost cannot guess the name it can see on the creator\'s head', () => {
  const { state, secret, move } = play();
  const refused = move('guess_my_card', { name: secret().creator });
  assert.equal(refused.ok, false);
  assert.match(refused.reason!, /THEIR card/);
  assert.equal(state().phase, 'asking');
});

test('something the creator said before the guess was out is not their answer to it', () => {
  const { state, secret, move, lines, wait, creatorSays, quiet } = play();
  quiet.ms = 0;
  move('guess_my_card', { name: secret().cohost });
  wait(1200);
  creatorSays('Yes. Am I green?'); // still answering the last question, while the guess is being said
  wait(1200);
  lines.push(`No. Am I ${secret().cohost}?`);
  wait(300);
  assert.equal(state().phase, 'asking');
  creatorSays('Yes!');
  assert.equal(state().phase, 'solved');
});

test('a guess the creator does not answer is settled by the producer after a few seconds', () => {
  const { state, secret, move, cues, lines, wait, quiet } = play();
  quiet.ms = 0;
  move('guess_my_card', { name: secret().cohost });
  lines.push(`Am I ${secret().cohost}?`);
  wait(300);
  quiet.ms = 5000;
  wait(300);
  assert.equal(state().phase, 'asking');
  quiet.ms = 6100;
  wait(300);
  assert.equal(state().phase, 'solved');
  assert.ok(cues.at(-1)!.respond && /your guess was right/.test(cues.at(-1)!.text));
});

test('a guess the cohost says without making the move still counts, and its questions are counted', () => {
  const { state, secret, lines, wait } = play();
  lines.push('Nope. Am I from space?');
  wait(300);
  assert.equal(state().questions.cohost, 1);
  // Naming a card while talking about the creator is not a guess.
  lines.push(`You are nothing like ${secret().cohost}.`);
  wait(300);
  assert.equal(state().phase, 'asking');
  lines.push(`Okay, I know this. Am I ${secret().cohost}?`);
  wait(300);
  assert.equal(state().phase, 'solved');
  assert.equal(state().score.cohost, 1);
});

test('the next round waits for them to stop talking, then deals new cards', () => {
  const { state, secret, creatorSays, quiet, wait, read } = play();
  const first = secret();
  creatorSays(`Am I ${first.creator}?`);
  quiet.ms = 0; // still going at each other
  wait(20_000);
  assert.equal(state().phase, 'solved');
  quiet.ms = 3000; // a breath in the middle of an argument is not the end of it
  wait(250);
  assert.equal(state().phase, 'solved');
  quiet.ms = 5000;
  wait(250);
  assert.equal(state().phase, 'asking');
  assert.equal(state().round, 2);
  assert.equal(read.at(-1), 'Round two.');
  assert.ok(![first.creator, first.cohost].includes(secret().creator), 'a card came up twice');
  assert.deepEqual(state().questions, { creator: 0, cohost: 0 });
});

test('a line begun before the cards were dealt is about the last round', () => {
  const { game, state, secret } = play();
  game.onCreatorSaid(`Am I ${secret().creator}?`, Date.now() - 5000);
  assert.equal(state().phase, 'asking');
});

test('the producer leaves the creator to think, and is quick only when the cohost owes an answer', () => {
  const { cues, quiet, wait, lines, creatorSays } = play();
  quiet.ms = 0;
  lines.push('Nope. Am I from space?');
  wait(300);
  const before = cues.length;
  // The cohost has asked. Ten seconds of thinking is normal and gets nothing.
  quiet.ms = 10_000;
  wait(300);
  assert.equal(cues.length, before);
  quiet.ms = 16_500;
  wait(300);
  assert.equal(cues.length, before + 1);
  // Company, not a hurry-up: the creator is never told to get on with it.
  assert.match(cues.at(-1)!.text, /the time is theirs\. Keep them company/);
  assert.doesNotMatch(cues.at(-1)!.text, /Needle|Any day now|just guess/);
  // Its line of company is not a new question, so its question still stands and it is not told to ask another.
  quiet.ms = 0;
  lines.push('I bet mine is a good one.');
  wait(300);
  quiet.ms = 9000;
  wait(300);
  assert.equal(cues.length, before + 1);
  // Once they have spoken, the cohost is expected to answer straight away.
  creatorSays('No. Am I a guy?');
  quiet.ms = 4200;
  wait(300);
  assert.equal(cues.length, before + 2);
  assert.match(cues.at(-1)!.text, /have not answered/);
});

test('with nobody asking, the cohost asks, and every round\'s cards reach it in a cue it must answer', () => {
  const { cues, quiet, wait, secret } = play();
  // The creator goes first in round one, but the cue still asks the cohost for a line, so it cannot be left undelivered.
  const dealt = cues.find((cue) => cue.text.includes(secret().creator))!;
  assert.ok(dealt.respond);
  assert.match(dealt.text, /They go first/);
  const before = cues.length;
  quiet.ms = 5000;
  wait(300);
  assert.equal(cues.length, before);
  quiet.ms = 8200;
  wait(300);
  assert.equal(cues.length, before + 1);
  assert.match(cues.at(-1)!.text, /Nobody is asking/);
});

test('the last round ends the game, and by hand a missed guess can be given', () => {
  const { game, state, wait } = play();
  game.onAction({ kind: 'got-it', by: 'cohost' });
  assert.equal(state().score.cohost, 1);
  wait(10_000);
  assert.equal(state().round, 2);
  game.onAction({ kind: 'got-it', by: 'creator' });
  assert.equal(state().phase, 'finished');
  assert.deepEqual(state().score, { creator: 1, cohost: 1 });
  assert.ok(game.memories().some((memory) => /could not work out/.test(memory)));
});

test('in this game the cohost is shown how it sounds in this game, not in the auction', () => {
  const persona = {
    id: 'p', name: 'P', tagline: 't', model: 'm', voice: { provider: 'fal-elevenlabs' as const, model: 'm', voice: 'v' }, drive: 'd',
    speakingStyle: [], comedyMoves: [], bannedPhrases: [], limits: [], takes: [], emotions: ['smug'],
    spokenExamples: ['[opening bid] I will go two.'],
    gameExamples: { 'who-am-i': ['[answering no, then your question] Nope. Am I from space?'] },
  };
  const who = buildSystemPrompt(persona, 'setup', 'voice', 'who-am-i');
  assert.ok(who.includes('Nope. Am I from space?'));
  assert.ok(!who.includes('I will go two.'));
  const auction = buildSystemPrompt(persona, 'setup', 'voice', 'blind-auction');
  assert.ok(auction.includes('I will go two.'));
});

// ---- The question-picker ----

const withOpeners: Deck = { ...deck, openers: ['Am I a guy?'] } as Deck;
const settle = () => new Promise((resolve) => setImmediate(resolve));
type Result = { ok: boolean; result?: string; mustSay?: string[] };

test('the cohost is handed its questions: an opener first, then the one worked out for the answer it got', async () => {
  const asked: string[] = [];
  const think = async (_system: string, user: string) => {
    asked.push(user);
    return '{"yes": {"ask": "Do I wear a cape?"}, "no": {"ask": "Am I an animal?"}, "kind of": {"ask": "Am I a robot?"}}';
  };
  const { move, creatorSays, lines, wait, quiet, secret } = play([], think, withOpeners);
  quiet.ms = 0;
  const first = move('my_next_question', { their_answer: 'none' }) as Result;
  assert.match(first.result!, /"Am I a guy\?"/);
  assert.ok(first.mustSay!.includes('guy'), 'the question has to be heard, so it is chased if it is not said');
  // The picker is asked while the creator is thinking, and is never told either card.
  await settle();
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /"Am I a guy\?"/);
  assert.ok(!asked[0]!.includes(secret().creator) && !asked[0]!.includes(secret().cohost));
  lines.push('Nope. Am I a guy?');
  wait(300);
  // The cohost says what it heard; if it does not, the producer goes by the creator's own words.
  creatorSays('Yeah. Am I strong?');
  const second = move('my_next_question', { their_answer: 'none' }) as Result;
  assert.match(second.result!, /"Do I wear a cape\?"/);
  await settle();
  assert.match(asked[1]!, /"Am I a guy\?" -> yes/);
  creatorSays('No. Am I old?');
  const third = move('my_next_question', { their_answer: 'kind of' }) as Result;
  assert.match(third.result!, /"Am I a robot\?"/, 'what the cohost heard wins over the words');
});

test("when the picker says guess, the guess is made for the cohost and waits for the creator's answer", async () => {
  let name = '';
  const think = async () => `{"yes": {"guess": "${name}"}, "no": {"guess": "${name}"}, "kind of": {"guess": "${name}"}}`;
  const { move, creatorSays, lines, wait, quiet, secret, state } = play([], think, withOpeners);
  quiet.ms = 0;
  name = secret().cohost;
  move('my_next_question', { their_answer: 'none' });
  await settle();
  lines.push('No. Am I a guy?');
  wait(300);
  creatorSays('Yes. Am I tall?');
  const turn = move('my_next_question', { their_answer: 'yes' }) as Result;
  assert.ok(turn.result!.includes(`"Am I ${name}?"`));
  assert.match(move('my_next_question', { their_answer: 'none' }).result!, /still waiting/);
  wait(1500);
  lines.push(`No. Am I ${name}?`);
  wait(300);
  assert.equal(state().phase, 'asking');
  creatorSays('Yes!');
  assert.equal(state().score.cohost, 1);
});

test("the picker cannot make the cohost guess the creator's card, and with no picker the cohost asks its own", async () => {
  let name = '';
  const think = async () => `{"yes": {"guess": "${name}"}, "no": {"guess": "${name}"}, "kind of": {"guess": "${name}"}}`;
  const a = play([], think, withOpeners);
  a.quiet.ms = 0;
  name = a.secret().creator;
  a.move('my_next_question', { their_answer: 'none' });
  await settle();
  a.creatorSays('Yes. Am I tall?');
  assert.match(a.move('my_next_question', { their_answer: 'yes' }).result!, /Nothing is prepared/);
  assert.equal((a.game.logEntry() as { guess: unknown }).guess, null);

  const b = play(); // no model and no openers
  assert.match(b.move('my_next_question', { their_answer: 'none' }).result!, /Nothing is prepared/);
});

test('the picker only guesses cards that are in the deck, and is told which they are', async () => {
  let asked = '';
  const think = async (system: string) => ((asked = system), '{"yes": {"guess": "Batman"}, "no": {"guess": "Batman"}, "kind of": {"guess": "Batman"}}');
  const { move, creatorSays, quiet, game } = play([], think, withOpeners);
  quiet.ms = 0;
  move('my_next_question', { their_answer: 'none' });
  await settle();
  assert.ok(deck.items.every((item) => asked.includes(item.name)), 'the picker was not given the cards');
  creatorSays('Yes. Am I tall?');
  assert.doesNotMatch(move('my_next_question', { their_answer: 'yes' }).result!, /Batman/);
  assert.equal((game.logEntry() as { guess: unknown }).guess, null);
});

test("a wrong guess from the creator comes back with the cohost's next question, and its answers are about their card", async () => {
  const think = async () => '{"yes": {"ask": "Do I wear a cape?"}, "no": {"ask": "Do I wear a cape?"}, "kind of": {"ask": "Do I wear a cape?"}}';
  const { move, creatorSays, quiet, secret, state } = play([], think, withOpeners);
  quiet.ms = 0;
  move('my_next_question', { their_answer: 'none' });
  await settle();
  creatorSays('No. Can you fly?');
  const turn = move('my_next_question', { their_answer: 'no' }) as { result?: string; sayIt?: string };
  assert.match(turn.result!, /Do I wear a cape\?/);
  assert.ok(turn.sayIt!.includes(secret().creator), 'the cue does not say whose card the question is about');
  await settle();
  creatorSays('Yes. Am I Batman?');
  const told = move('creator_guessed', { name: 'Batman' }).result!;
  assert.match(told, /not their card/);
  assert.match(told, /Your question this turn|Nothing is prepared/);
  assert.equal(state().phase, 'asking');
});

test('an argument is not a turn: no question is handed over mid-round, and the next cards wait longer after one', async () => {
  const think = async () => '{"yes": {"ask": "Do I wear a cape?"}, "no": {"ask": "Do I wear a cape?"}, "kind of": {"ask": "Do I wear a cape?"}}';
  const { move, creatorSays, quiet, wait, state, secret } = play([], think, withOpeners);
  quiet.ms = 0;
  move('my_next_question', { their_answer: 'none' });
  await settle();
  creatorSays('How is he a genius? Explain that to me.');
  const told = move('my_next_question', { their_answer: 'none' }).result!;
  assert.match(told, /arguing with you/);
  assert.doesNotMatch(told, /Your question this turn/);
  // Back to the game: their question gets an answer and the cohost gets its own.
  creatorSays('Fine. Am I tall?');
  assert.match(move('my_next_question', { their_answer: 'none' }).result!, /Your question this turn/);

  creatorSays(`Am I ${secret().creator}?`);
  assert.equal(state().phase, 'solved');
  wait(6000);
  creatorSays('No way, you said I had no powers.');
  quiet.ms = 6000; // enough after a quiet round, not after an argument
  wait(250);
  assert.equal(state().phase, 'solved');
  quiet.ms = 9000;
  wait(250);
  assert.equal(state().phase, 'asking');
});

test('asking for the cards deals them, whoever asks', () => {
  const a = play();
  a.quiet.ms = 0;
  a.creatorSays(`Am I ${a.secret().creator}?`);
  assert.equal(a.state().phase, 'solved');
  a.wait(1000);
  a.creatorSays('Fine. Deal the cards.');
  assert.equal(a.state().round, 2);

  const b = play();
  b.quiet.ms = 0;
  b.creatorSays(`Am I ${b.secret().creator}?`);
  b.wait(2500);
  b.lines.push('Lucky. Next round.');
  b.wait(300);
  assert.equal(b.state().round, 2);
});

test('a question that asks for a clue gets none, and a name the creator said is their guess, not the cohost\'s', async () => {
  const think = async () => '{"yes": {"ask": "Do I wear a cape?"}, "no": {"ask": "Do I wear a cape?"}, "kind of": {"ask": "Do I wear a cape?"}}';
  const { move, creatorSays, quiet, secret, state } = play([], think, withOpeners);
  quiet.ms = 0;
  move('my_next_question', { their_answer: 'none' });
  await settle();
  creatorSays('What letter do I start with?');
  const refused = move('my_next_question', { their_answer: 'none' }).result!;
  assert.match(refused, /asks for the name or a letter of it, the one thing you refuse/);
  assert.doesNotMatch(refused, /Your question this turn/);
  // A question that is only not yes-or-no in form is answered like any other, not thrown out.
  creatorSays('What colour am I?');
  const answered = move('my_next_question', { their_answer: 'none' }).result!;
  assert.doesNotMatch(answered, /refuse|yes-or-no question/);
  assert.match(answered, /First answer theirs, truthfully/);

  const other = deck.items.map((item) => item.name).find((name) => name !== secret().creator && name !== secret().cohost)!;
  creatorSays(`${other}?`);
  const echoed = move('guess_my_card', { name: other }).result!;
  assert.match(echoed, /THEIR guess/);
  assert.equal((state() as unknown as { phase: string }).phase, 'asking');
  assert.match(move('guess_my_card', { name: 'Pocket God' }).result!, /not one of the cards/);
});

test('a slip or a dig from the creator holds the question so the cohost can jump on it, once', async () => {
  const think = async () => '{"yes": {"ask": "Do I wear a cape?"}, "no": {"ask": "Do I wear a cape?"}, "kind of": {"ask": "Do I wear a cape?"}}';
  const { move, creatorSays, quiet } = play([], think, withOpeners);
  quiet.ms = 0;
  move('my_next_question', { their_answer: 'none' });
  await settle();
  creatorSays('Oh shit, I messed up.');
  const told = move('my_next_question', { their_answer: 'none' }).result!;
  assert.match(told, /jump on it/);
  assert.doesNotMatch(told, /Your question this turn/);
  // The same line does not hold the game up a second time.
  assert.match(move('my_next_question', { their_answer: 'none' }).result!, /Your question this turn/);
  // A question with a swear in it is still a question, and gets its answer.
  await settle();
  creatorSays('Damn. Am I tall?');
  assert.match(move('my_next_question', { their_answer: 'none' }).result!, /Your question this turn/);
});

test('"I made you" is a moment, not a turn', async () => {
  const think = async () => '{"yes": {"ask": "Do I wear a cape?"}, "no": {"ask": "Do I wear a cape?"}, "kind of": {"ask": "Do I wear a cape?"}}';
  const { move, creatorSays, quiet } = play([], think, withOpeners);
  quiet.ms = 0;
  move('my_next_question', { their_answer: 'none' });
  await settle();
  creatorSays('Humans one, AI zero. I made you, remember.');
  assert.match(move('my_next_question', { their_answer: 'none' }).result!, /pulling rank/);
});

test('a slip the cohost lets go by is cued back to it within two seconds, not four', () => {
  const { creatorSays, quiet, wait, cues } = play();
  quiet.ms = 0;
  wait(1000);
  const before = cues.length;
  creatorSays('Oh shit, I messed up.');
  quiet.ms = 1600;
  wait(1600);
  const cued = cues.slice(before).map((c) => c.text).join('\n');
  assert.match(cued, /jump on it/);
});
