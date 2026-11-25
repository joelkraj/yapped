import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck, WhoAmIDeck, WhoAmIState } from '@yapped/shared';
import { createGame, type Set } from '../src/game/game.js';
import { ASKS_ABOUT_SELF, GUESSES_SELF, PICKER, createWhoAmI, heardAmI, namesCard, readAnswer, type WhoTogetherOptions } from '../src/game/who-am-i.js';
import { buildSystemPrompt } from '../src/cohost/persona.js';
import { PLAYER_LAYER, playerLayer } from '../src/game/player.js';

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

/**
 * A game on a silent set, with the first cards already dealt. The dice are the test's: about one round in
 * eight the cohost opens on a name and not a question, and a dice of 0.9 deals none of the rarer forms.
 */
function play(remembered: string[] = [], think?: (system: string, user: string) => Promise<string | null>, theDeck: Deck = deck, options: WhoTogetherOptions = {}, extra: Partial<Set> = {}) {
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
    ...extra,
  };
  // The game with a card on each head at once, which is still there behind YAPPED_WHO_TOGETHER. (The one played a turn at a time has its own tests.)
  const game = createWhoAmI(theDeck as WhoAmIDeck, set, remembered, { dice: () => 0.9, cohostName: 'Gremlin', ...options });
  game.start();
  ahead += 3000;
  game.tick(); // the first breath, so the cards go on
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

test('the cards go on at the first breath with the name of the game and the stake, and the creator is never shown their own card', () => {
  const { state, read, secret, cues, said } = play();
  assert.equal(state().phase, 'asking');
  assert.equal(state().round, 1);
  // Nothing is read out, and nothing comes before the cards: the cue that carries them asks for the
  // name of the game, the first words of the reference Shorts played this way.
  assert.deepEqual(read, []);
  assert.equal(cues.length, 1);
  assert.ok(cues[0]!.respond);
  assert.match(cues[0]!.text, /exactly: "Guess your test card, last one to get it loses\." Then stop\. They ask first, and your answer to their first question is one word\.$/);
  assert.doesNotMatch(cues[0]!.text, /trash talk|"You first\."|Go on, ask|Talk like a friend/);
  // The screen says what to do.
  assert.match(said.at(-1)!, /^New cards: one on each head\. You can see Gremlin's, not your own\. You ask first\. Ask yes-or-no questions\. Stuck\? Ask for a hint\.$/);
  assert.equal(state().cards.creator, null, 'the studio must not get the creator\'s own card');
  assert.equal(state().cards.cohost?.name, secret().cohost);
  assert.notEqual(secret().creator, secret().cohost);
  // The cohost is told the creator's card and never its own.
  const dealt = cues.at(-1)!.text;
  assert.ok(dealt.includes(secret().creator));
  assert.ok(!cues.some((cue) => cue.text.includes(secret().cohost)), 'the cohost was told its own card');
});

test('the reader says nothing in this game, and a new round goes on with a line asked of the cohost', () => {
  const { game, read, state, sounds, wait, cues } = play();
  assert.deepEqual(game.lines, []);
  for (let i = 0; i < 10 && state().phase !== 'finished'; i++) {
    game.onAction({ kind: 'next' });
    wait(10_000);
  }
  assert.equal(state().phase, 'finished');
  assert.deepEqual(read, []);
  assert.deepEqual(sounds, ['reveal', 'reveal'], 'skipped rounds reveal without a victory chime');
  // The second round is the cohost's to start: its card reaches it in a cue that asks for its first question.
  assert.ok(cues.some((cue) => cue.respond && /^New round, new cards\..*You go first this round: call my_next_question now/.test(cue.text)));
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

test('a guess the creator does not answer is never ruled on in silence: the screen asks them, once', () => {
  const { state, secret, move, cues, lines, wait, quiet, said, creatorSays } = play();
  quiet.ms = 0;
  move('guess_my_card', { name: secret().cohost });
  lines.push(`Am I ${secret().cohost}?`);
  wait(300);
  quiet.ms = 5000;
  wait(300);
  assert.equal(state().phase, 'asking');
  const before = cues.length;
  // (After 15 s, and it says what was guessed: nothing on it tells them to answer, 2026-11-25.)
  quiet.ms = 14_000;
  wait(300);
  assert.equal(cues.length, before);
  quiet.ms = 15_100;
  wait(300);
  wait(30_000);
  assert.equal(state().phase, 'asking', 'the producer ruled on a guess nobody answered');
  assert.equal(said.at(-1), `Gremlin guessed ${secret().cohost}.`);
  // One silent note, and nothing that asks it to speak or gives the result away.
  assert.equal(cues.length, before + 1);
  assert.equal(cues.at(-1)!.respond, false);
  assert.doesNotMatch(cues.at(-1)!.text, /were right|was wrong|is (?:not )?correct|you are /i);
  creatorSays('Yep.');
  assert.equal(state().phase, 'solved');
});

test('a right guess is confirmed by amazement as well as by yes, and a no to it is held a moment in case it is a joke', () => {
  // Amazement settles it at once, with no correction.
  const a = play();
  a.quiet.ms = 0;
  a.move('guess_my_card', { name: a.secret().cohost });
  a.lines.push(`Am I ${a.secret().cohost}?`);
  a.wait(300);
  a.creatorSays('No way, how did you get that?');
  assert.equal(a.state().phase, 'solved');
  assert.ok(!a.said.some((line) => /was right/.test(line)));
  // A no, taken back inside the hold: no correction either.
  const b = play();
  b.quiet.ms = 0;
  b.move('guess_my_card', { name: b.secret().cohost });
  b.lines.push(`Am I ${b.secret().cohost}?`);
  b.wait(300);
  b.creatorSays('No.');
  b.wait(1000);
  assert.equal(b.state().phase, 'asking');
  b.creatorSays('Kidding, yes.');
  assert.equal(b.state().phase, 'solved');
  assert.ok(!b.said.some((line) => /was right/.test(line)));
  // A no that stands: after three seconds the screen says who was right, and the cohost is asked for the line a person would say.
  const c = play();
  c.quiet.ms = 0;
  c.move('guess_my_card', { name: c.secret().cohost });
  c.lines.push(`Am I ${c.secret().cohost}?`);
  c.wait(300);
  c.creatorSays('No.');
  c.wait(2900);
  assert.equal(c.state().phase, 'asking');
  c.wait(200);
  assert.equal(c.state().phase, 'solved');
  assert.equal(c.said.at(-1), `Gremlin was right: ${c.secret().cohost}.`);
  assert.ok(c.cues.at(-1)!.respond);
  assert.match(c.cues.at(-1)!.text, /^The board says you were right: you are [\w -]+\. They told you no\. One line: you knew it, and they lied to your face\./);
  // A yes to a wrong guess is corrected on the screen, and the cohost is told not to claim it.
  const d = play();
  d.quiet.ms = 0;
  const wrong = deck.items.find((item) => item.name !== d.secret().creator && item.name !== d.secret().cohost)!.name;
  d.move('guess_my_card', { name: wrong });
  d.lines.push(`Am I ${wrong}?`);
  d.wait(300);
  d.creatorSays('Yes!');
  assert.equal(d.state().phase, 'asking');
  assert.equal(d.said.at(-1), `That guess is not correct: Gremlin is not ${wrong}.`);
  assert.match(d.cues.at(-1)!.text, /^The board corrected their yes: .* was a wrong guess\. Do not claim the card/);
});

test('a guess the cohost says without making the move still counts, and its questions are counted', () => {
  const { state, secret, lines, wait, creatorSays, game } = play();
  lines.push('Nope. Am I from space?');
  wait(300);
  assert.equal(state().questions.cohost, 1);
  // Naming a card while talking about the creator is not a guess, and nor is saying what it is not.
  lines.push(`You are nothing like ${secret().cohost}.`);
  wait(300);
  lines.push(`So I'm not ${secret().cohost}. Do I fly?`);
  wait(300);
  assert.equal((game.logEntry() as { guess: unknown }).guess, null);
  assert.equal(state().phase, 'asking');
  lines.push(`Okay, I know this. Am I ${secret().cohost}?`);
  wait(300);
  // Said, it waits for their answer: the creator is the one who rules on it.
  assert.equal(state().phase, 'asking');
  assert.deepEqual((game.logEntry() as { guess: unknown }).guess, { name: secret().cohost, right: true });
  creatorSays('Yes.');
  assert.equal(state().phase, 'solved');
  assert.equal(state().score.cohost, 1);
});

test('the next round comes at once: seconds after the yes, at the first breath once they have had their moment', () => {
  const { state, secret, creatorSays, quiet, wait, read, lines } = play();
  const first = secret();
  creatorSays(`Am I ${first.creator}?`);
  lines.push('Yes! How did you get that?');
  quiet.ms = 0; // still going at each other
  wait(2000);
  quiet.ms = 2000; // a breath, and too soon after the yes
  wait(250);
  assert.equal(state().phase, 'solved');
  quiet.ms = 0;
  wait(1000);
  quiet.ms = 2600; // three seconds on, a pause is enough
  wait(250);
  assert.equal(state().phase, 'asking');
  assert.equal(state().round, 2);
  assert.deepEqual(read, [], 'nothing is read out between rounds');
  assert.ok(![first.creator, first.cohost].includes(secret().creator), 'a card came up twice');
  assert.deepEqual(state().questions, { creator: 0, cohost: 0 });

  // Talk that never pauses for long is not held up past twelve seconds: the first breath after that.
  const b = play();
  b.creatorSays(`Am I ${b.secret().creator}?`);
  b.lines.push('Yes, finally.');
  b.quiet.ms = 0;
  b.wait(11_000);
  b.quiet.ms = 700;
  b.wait(250);
  assert.equal(b.state().phase, 'solved');
  b.wait(1000);
  assert.equal(b.state().phase, 'asking');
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
  // The cohost has asked. Ten seconds of thinking is normal and gets nothing, and neither does a long
  // one: the silence is theirs. (This was a needle, "Any day now.", and then an order to tell them to
  // just guess; then a line of company, which was still talk into their thinking.)
  quiet.ms = 10_000;
  wait(300);
  assert.equal(cues.length, before);
  quiet.ms = 16_500;
  wait(300);
  assert.equal(cues.length, before);
  // A line of its own is not a new question, so its question still stands and it is not told to ask another.
  quiet.ms = 0;
  lines.push('I bet mine is a good one.');
  wait(300);
  quiet.ms = 9000;
  wait(300);
  assert.equal(cues.length, before);
  // After a second long wait it may ask again, once and plainly, in case it was not heard.
  wait(20_000);
  assert.equal(cues.length, before + 1);
  assert.match(cues.at(-1)!.text, /^They may be unsure what you asked\. Repeat the same question once, plainly and neutrally/);
  assert.doesNotMatch(cues.map((cue) => cue.text).join('\n'), /Needle|Any day now|just guess|Keep them company/);
  // Once they have spoken, the cohost is expected to answer straight away, and to take its next question from the producer.
  creatorSays('No. Am I a guy?');
  quiet.ms = 4200;
  wait(300);
  assert.equal(cues.length, before + 2);
  assert.match(cues.at(-1)!.text, /have not answered\. Answer it now, one word as the rules say, then call my_next_question and ask what it gives you\.$/);
  // Thinking out loud, or asking for time, is theirs: nothing is sent, and "hold on" is not an
  // argument (review of 2026-11-25). A hint asked for is chased as a hint, not as "one word".
  for (const line of ['Hmm.', 'Hmm. Let me think.', 'Okay, let me think about this one.', 'Hold on, hold on, hold on.']) {
    const sent = cues.length;
    quiet.ms = 0;
    creatorSays(line);
    quiet.ms = 4200;
    wait(300);
    wait(300);
    assert.equal(cues.length, sent, line);
  }
  quiet.ms = 0;
  creatorSays('Can I get a hint?');
  quiet.ms = 4200;
  wait(300);
  assert.equal(cues.at(-1)!.text, 'They asked for a hint and you have not given one. Call my_next_question now: what it gives you starts with their hint.');
});

test('with nobody asking, the cohost asks, and every round\'s cards reach it in a cue it must answer', () => {
  const { cues, quiet, wait, secret } = play();
  // The creator goes first in round one, but the cue still asks the cohost for a line (the name of the
  // game), so it cannot be left undelivered.
  const dealt = cues.find((cue) => cue.text.includes(secret().creator))!;
  assert.ok(dealt.respond);
  assert.match(dealt.text, /They ask first/);
  const before = cues.length;
  quiet.ms = 5000;
  wait(300);
  assert.equal(cues.length, before);
  quiet.ms = 8200;
  wait(300);
  assert.equal(cues.length, before + 1);
  // Its question is the producer's, never one of its own.
  assert.equal(cues.at(-1)!.text, 'Nobody is asking anything. Call my_next_question and ask what it gives you.');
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
  const think = async (system: string, user: string) => {
    // (The same small model is asked which names an answer rules out, and which are close to their card: not counted here.)
    if (!/You are the guesser/.test(system)) return null;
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

test('the picker only guesses cards that are in the deck, and is told the ones its card can still be', async () => {
  let asked = '';
  const think = async (system: string) => (/You are the guesser/.test(system) ? ((asked = system), '{"yes": {"guess": "Batman"}, "no": {"guess": "Batman"}, "kind of": {"guess": "Batman"}}') : null);
  const { move, creatorSays, quiet, game, secret } = play([], think, withOpeners);
  quiet.ms = 0;
  move('my_next_question', { their_answer: 'none' });
  await settle();
  // Every card its own could be: all but theirs, which it can see.
  const could = deck.items.filter((item) => item.name !== secret().creator);
  assert.ok(could.every((item) => asked.includes(item.name)), 'the picker was not given the cards');
  assert.ok(!asked.includes(secret().creator), 'the picker was given the card on their head');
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
  wait(1000);
  creatorSays('No way, you said I had no powers.');
  quiet.ms = 3000; // enough after a quiet round, not after an argument
  wait(2500);
  assert.equal(state().phase, 'solved');
  quiet.ms = 4100;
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
  // (It was told to take this as pulling rank and push back harder until 2026-11-25. The creator's
  // decision: being teased about being an AI is teased back or laughed off.)
  const told = move('my_next_question', { their_answer: 'none' }).result!;
  assert.match(told, /If they are teasing you about being an AI, tease back or laugh at yourself\./);
  assert.doesNotMatch(told, /pulling rank|push back harder/);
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

// ---- Brought into line with the game played a turn at a time (2026-11-25) ----

/** Anything that would have the cohost say a number of questions, or press them. */
const COUNTS = /\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) questions?\b|dare them|guess or give up|cost (?:them|you)|You have won \w+/i;

test('the rules: the word at once, free hints, no count, its questions handed to it and started on the question, and the Who Am I layer', () => {
  const { game, cues } = play();
  const rules = game.rules;
  assert.ok(rules.includes(playerLayer('who-am-i')), 'the Who Am I layer');
  assert.ok(!rules.includes(PLAYER_LAYER), 'the layer every other game takes');
  assert.match(rules, /You never say a number of questions or who is ahead/);
  assert.match(rules, /Six times in ten the word is the whole of your answer, and your question follows it\./);
  assert.match(rules, /When they ask for a hint, give one at once and for free, then your question\./);
  assert.match(rules, /They ask; you answer in the word; then you ask the question you are handed, starting on the question itself\./);
  // (Described, and not phrased: "what you were sure you were, or blame on their answers" came back in
  // those words in the game played a turn at a time, "I was so sure...", who-sonnet-scripted 37.2, 2026-11-25.)
  assert.match(rules, /A missed guess gets one short line of your own: a groan, or a dig at their answers\. You never defend a guess with a fact\./);
  assert.doesNotMatch(rules, /sure you were|blame on their answers/);
  // What put a word in front of its questions is gone, and so are the quoted jabs and the dealt shapes.
  assert.doesNotMatch(rules, /react to it first|Never just acknowledge it|accuse them of lying|Bro, you asked that already|Only yes-or-no questions get an answer|hurry them into a wrong guess/);
  assert.doesNotMatch(cues.map((cue) => cue.text).join('\n'), /Talk like a friend on a call|This line:|What it is about/);
  assert.doesNotMatch(rules + cues.map((cue) => cue.text).join('\n'), COUNTS);
  assert.deepEqual(game.tools.map((tool) => tool.name), ['my_next_question', 'guess_my_card', 'creator_guessed']);
  // A voice that is handed its words has no moves to call, and its rules say nothing of calling one.
  const chained = play([], undefined, deck, { chain: true });
  assert.deepEqual(chained.game.tools, []);
  assert.doesNotMatch(chained.game.rules.split('HOW YOU PLAY')[0]!, /my_next_question|guess_my_card|creator_guessed|call /);
});

test('a hint is free: asked for, it is given at once before its own move; stuck, one is handed over at a pause after its turn; told none are wanted, none is', () => {
  const { game, state, move, creatorSays, cues, lines, quiet, wait } = play();
  quiet.ms = 0;
  creatorSays('Can I get a hint?');
  assert.equal(state().questions.creator, 0, 'a hint is not a question');
  assert.deepEqual((game.logEntry() as { hints: unknown }).hints, { creator: 1, cohost: 0 });
  const turn = move('my_next_question', { their_answer: 'none' });
  // (One thing, blurted: asked for "what kind of thing it is", hints came back as lists in the sheet's words, 2026-11-25.)
  assert.match(turn.result!, / First the hint they asked for\. They asked for a hint\. Give it at once, blurted: one thing only, five words or fewer, in plain words of your own; it costs them nothing\. No word from the name\. Then your own move\./);
  // Stuck: eight questions in, at a pause after its own turn, one is handed over without being asked.
  for (let i = 0; i < 8; i++) {
    wait(10);
    creatorSays(`Am I number ${i}?`);
  }
  assert.equal(state().questions.creator, 8);
  lines.push('No. Am I tall?');
  wait(300);
  const before = cues.length;
  quiet.ms = 2600;
  wait(300);
  assert.equal(cues.length, before + 1);
  assert.ok(cues.at(-1)!.respond);
  assert.match(cues.at(-1)!.text, /^Still stuck\. A bigger hint, blurted: one thing only/, 'the next step up from the one they asked for');
  assert.doesNotMatch(cues.at(-1)!.text, COUNTS);
  // Not again at the next pause: a bigger one only after three more questions or thirty seconds.
  wait(300);
  assert.equal(cues.length, before + 1);
  // Told they want none, none is handed over.
  const b = play();
  b.quiet.ms = 0;
  b.creatorSays('No hints, I want to get this myself.');
  for (let i = 0; i < 8; i++) {
    b.wait(10);
    b.creatorSays(`Am I number ${i}?`);
  }
  b.lines.push('No. Am I tall?');
  b.wait(300);
  const quietBefore = b.cues.length;
  b.quiet.ms = 2600;
  b.wait(300);
  assert.equal(b.cues.length, quietBefore);
});

test('stuck on its own card, it asks them for a hint, and what they say is a clue for its next move', () => {
  const asked: string[] = [];
  const think = async (system: string, user: string) => (/You are the guesser/.test(system) ? (asked.push(user), '{"next": {"ask": "Do I fly?"}}') : null);
  const { move, lines, wait, creatorSays, quiet, game } = play([], think);
  quiet.ms = 0;
  for (let i = 0; i < 7; i++) {
    lines.push(`No. Am I thing ${i}?`);
    wait(300);
  }
  creatorSays('No. Am I tall?');
  const turn = move('my_next_question', { their_answer: 'no' }) as { result: string; mustSay: string[] };
  assert.match(turn.result, /^No question this time\. You are sick of this card: ask them for a hint, in five words or fewer of your own\. Then stop and wait\. First answer theirs/);
  assert.deepEqual(turn.mustSay, ['hint', 'clue', 'help']);
  lines.push('No. Give me a hint?');
  wait(300);
  assert.equal(game.state().questions.cohost, 7, 'asking for a hint is not a question');
  creatorSays('You have a hammer. Am I green?');
  assert.ok((game.logEntry() as { learned: string[] }).learned.includes('A hint they gave you You have a hammer. Am I green?'));
});

test('a wrong name of theirs gets the word, the answer it clashes with thrown back, or that it is close: dealt, then its own move', async () => {
  const think = async (system: string) => (/rules out/.test(system) ? '{"out": ["Iron Man"]}' : /would call close/.test(system) ? '{"close": ["The Hulk"]}' : null);
  const { move, creatorSays, lines, wait, quiet, secret } = play([], think);
  quiet.ms = 0;
  assert.deepEqual([secret().creator, secret().cohost], ['Thor', 'Spider-Man']);
  await settle(); // which names are close to their card, asked as it went on
  creatorSays('Am I a robot?');
  lines.push('No. Am I a guy?');
  wait(300);
  await settle(); // which names that answer rules out
  creatorSays('Am I Iron Man?');
  const clash = move('creator_guessed', { name: 'Iron Man' }).result!;
  assert.match(clash, /^That is not their card\. The answer is no, and it could never have been: you already told them no when they asked "Am I a robot\?"\. Throw that one fact back, laughing, in six words or fewer\. Then: /);
  creatorSays('Am I The Hulk?');
  assert.match(move('creator_guessed', { name: 'The Hulk' }).result!, /^That is not their card\. The answer is no, but it is close: say it is close, three words\. Then: /);
  assert.doesNotMatch(clash, /Not even close|in a word or two/);
});

// The cohost's own card, played from the deck's table of answers, as in the game played a turn at a time.
//                                 guy fly villain green
const HEROES: [string, string][] = [['Wasp', 'nynn'], ['Hulk', 'ynny'], ['Thor', 'yynn'], ['Loki', 'ynyy'], ['Groot', 'knnn'], ['Rocket', 'ynnn'], ['Storm', 'nynn'], ['Venom', 'ynyn']];
let heroDecks = 0;
/** One round, its names in the order given: with dice of 0.9 the first goes on the creator's head and the second on the cohost's; with dice of 0, the second and the third. */
const heroes = (order: string[] = HEROES.map(([name]) => name)): Deck =>
  ({ id: `together-${(heroDecks += 1)}`, title: 'Guess your hero', format: 'who-am-i', noun: 'hero', rounds: 1, openers: ['Am I a guy?', 'Do I fly?', 'Am I a villain?', 'Am I green?'], items: order.map((name) => ({ id: name.toLowerCase(), name })) }) as Deck;
const tableOf = async (system: string) => (/One line for each name/.test(system) ? HEROES.map(([name, letters]) => `${name}: ${letters}`).join('\n') : null);
const quoted = (result: string) => /"([^"]+[?.])"/.exec(result)![1]!;

test('its own card is played from the table: the question that splits the names, a guess at two left, and never two names running', async () => {
  const { move, creatorSays, lines, wait, quiet, secret, game, state } = play([], tableOf, heroes());
  quiet.ms = 0;
  await settle();
  await settle(); // the table is in
  assert.deepEqual([secret().creator, secret().cohost], ['Wasp', 'Hulk']);
  const log = () => game.logEntry() as { table: boolean; left: number | null };
  // Every card but the one on their head.
  assert.deepEqual([log().table, log().left], [true, 7]);
  creatorSays('Am I a bird?');
  const first = move('my_next_question', { their_answer: 'none' });
  assert.equal(quoted(first.result!), 'Am I green?');
  assert.match(first.result!, /First answer theirs, truthfully, for THEIR card \(Wasp\): one word, as the rules say, without saying the name\./);
  lines.push('No. Am I green?');
  wait(300);
  creatorSays('Yes. Am I a guy?');
  // Two names are green: it guesses now.
  const second = move('my_next_question', { their_answer: 'yes' });
  assert.equal(log().left, 2);
  assert.match(second.result!, /it is time to guess\..*"Am I Loki\?"/);
  lines.push('No. Am I Loki?');
  wait(300);
  creatorSays('No. Am I tall?');
  // After a miss, a question, whatever is left.
  assert.equal(quoted(move('my_next_question', { their_answer: 'no' }).result!), 'Am I a guy?');
  lines.push('No. Am I a guy?');
  wait(300);
  creatorSays('Yes. Do I fly?');
  assert.match(move('my_next_question', { their_answer: 'yes' }).result!, /"Am I Hulk\?"/);
  lines.push('Yes. Am I Hulk?');
  wait(300);
  creatorSays('Yes!');
  assert.equal(state().phase, 'finished');
  assert.equal(state().score.cohost, 1);
});

test('the form of a move is dealt: now and then a round opens on a name, said flat, and a question starts with what the last answer ruled out', async () => {
  // Dice of 0 deal every one of them. (The cards: Wasp on the creator, Hulk on the cohost.)
  const { move, creatorSays, lines, wait, quiet, secret, game } = play([], tableOf, heroes(['Venom', 'Wasp', 'Hulk', 'Thor', 'Loki', 'Groot', 'Rocket', 'Storm']), { dice: () => 0 });
  quiet.ms = 0;
  await settle();
  await settle();
  assert.deepEqual([secret().creator, secret().cohost], ['Wasp', 'Hulk']);
  creatorSays('Am I a bird?');
  const cold = move('my_next_question', { their_answer: 'none' });
  assert.match(cold.result!, /^No question this turn: it is time to guess\. First answer theirs.* Say your guess flat, as a statement and not a question, sounding sure of it: "I'm Venom\."/);
  lines.push("No. I'm Venom.");
  wait(300);
  assert.deepEqual((game.logEntry() as { guess: unknown }).guess, { name: 'Venom', right: false });
  creatorSays('No. Am I tall?');
  // After the miss a question, and nothing in front of it.
  const after = move('my_next_question', { their_answer: 'no' });
  assert.equal(quoted(after.result!), 'Do I fly?');
  assert.doesNotMatch(after.result!, /ruled out/);
  lines.push('No. Do I fly?');
  wait(300);
  creatorSays('No, you walk. Am I old?');
  const aloud = move('my_next_question', { their_answer: 'no' });
  // (Their question is answered first, so what it ruled out comes between that and its own: one "first".)
  // (About itself, in the first person: told "you are not Groot", it said "You're not Groot." on its own card, 2026-11-25.)
  assert.match(aloud.result!, /"Am I green\?" First answer theirs.* This once, between that and your question, say, about yourself, in the first person and in three or four words of your own, that their last answer means you yourself are not Thor\./);
  assert.equal(aloud.result!.match(/\bfirst\b(?! person)/gi)?.length, 1);
  // Saying what it is not is not a guess at it.
  lines.push("So I'm not Thor. Am I green?");
  wait(300);
  assert.equal((game.logEntry() as { guess: unknown }).guess, null);
});

test('a guess thrown back at it is taken in one line and kept as a clue: told once, never to argue the fact', async () => {
  const { move, creatorSays, lines, wait, quiet, game, cues } = play([], tableOf, heroes());
  quiet.ms = 0;
  await settle();
  await settle();
  creatorSays('Am I a bird?');
  move('my_next_question', { their_answer: 'none' });
  lines.push('No. Am I green?');
  wait(300);
  creatorSays('Yes. Am I a guy?');
  move('my_next_question', { their_answer: 'yes' }); // "Am I Loki?"
  lines.push('No. Am I Loki?');
  wait(300);
  const thrown = 'No! Why would you be Loki? I told you, you are not a villain.';
  creatorSays(thrown);
  const told = move('my_next_question', { their_answer: 'no' }).result!;
  assert.equal(told, `They threw something back at you: "${thrown}" Take it in one short line, laughing at yourself or blaming their answers. Never argue the fact and never explain. Then call my_next_question again for your next move.`);
  assert.equal((game.logEntry() as { learned: string[] }).learned.at(-1), `They told you ${thrown}`);
  assert.match(move('my_next_question', { their_answer: 'no' }).result!, /^Your question this turn/);
  assert.doesNotMatch(cues.map((cue) => cue.text).join('\n'), /argue back/i);
});

test('a voice that is handed its words: the name of the game in fixed words, and each turn of theirs takes a note with the answer and its next move', async () => {
  const spoken: { line: string; then?: string }[] = [];
  const asides: string[] = [];
  const chain = { say: (line: string, then?: string) => (spoken.push({ line, then }), true), aside: (text: string, name?: string) => void (text && !name && asides.push(text)) };
  const { game, creatorSays, lines, wait, quiet, cues, state } = play([], tableOf, heroes(), { chain: true }, chain);
  quiet.ms = 0;
  await settle();
  await settle();
  assert.deepEqual(game.tools, []);
  // The name of the game goes straight to the voice, and the card to its writer in silence.
  assert.deepEqual(spoken, [{ line: 'Guess your hero, last one to get it loses.', then: undefined }]);
  assert.equal(cues.filter((cue) => cue.respond).length, 0);
  assert.match(cues[0]!.text, /The card on THEIR head says: Wasp\..*They ask first, and your answer to their first question is one word, as the rules say\.$/);
  const hears = (line: string) => {
    creatorSays(line);
    return game.quickLine!(line);
  };
  // Their question: the dealt answer and its own question, word for word, ride with their sentence. (The
  // pack is dealt from its end: the first is the one that may enjoy a funny question, two sentences of it.)
  assert.equal(hears('Am I a bird?'), null);
  assert.equal(asides.at(-1), 'Your answer to their question: if it is funny against their card, enjoy it first, then the word; otherwise the one word. Two short sentences before your own move. Then ask this, word for word: "Am I green?" Then stop and wait for their answer.');
  lines.push('Ha. No. Am I green?');
  wait(300);
  // Their answer to its question is read from their line, and its guess comes with the answer to theirs.
  assert.equal(hears('Yeah. Am I tall?'), null);
  assert.match(asides.at(-1)!, /^Your answer to their question: the honest hedge where the true answer is kind of, otherwise the one word\. Then your guess, word for word: "Am I Loki\?"/);
  lines.push('No. Am I Loki?');
  wait(300);
  // A miss, their answer and its next question: three things of the writer's to say, so it is let run.
  assert.equal(hears('No. Do I fly?'), null);
  assert.match(asides.at(-1)!, /^Loki was wrong\. One short line of your own: a groan, or a dig at their answers\. Your answer to their question: the word, then the fact said back in three or four words\. Let it run\. Then ask this, word for word: "Am I a guy\?"/);
  lines.push('Ugh. No, you walk. Am I a guy?');
  wait(300);
  // A wrong name of theirs is answered with the word, and its own move follows.
  assert.equal(hears('Yes. Am I Thor?'), null);
  assert.match(asides.at(-1)!, /^The answer is no: the one word\. Then your guess, word for word: "Am I Hulk\?"/);
  lines.push('No. Am I Hulk?');
  wait(300);
  // Its right guess, confirmed: what its line is about goes with their sentence.
  assert.equal(hears('Yes!'), null);
  assert.equal(state().phase, 'finished');
  assert.match(asides.at(-1)!, /^You were right: you are Hulk, and the round is yours\./);
  assert.equal(cues.filter((cue) => cue.respond).length, 0, 'nothing was asked of it as a cue');
  // Their right guess is answered at once with the loud word, and its writer gets the line after it.
  const other = play([], undefined, heroes(), { chain: true }, { say: (line: string, then?: string) => (spoken.push({ line, then }), true), aside: () => undefined });
  other.creatorSays('Am I Wasp?');
  assert.ok(['Yes!', 'Yeah!', 'YES.', 'Yep!', "That's it!"].includes(spoken.at(-1)!.line));
  assert.match(spoken.at(-1)!.then!, /^They got it: they are Wasp, the round is theirs, and your yes is out\. Your own card was Hulk\. Now one short line: you cannot believe how fast that was/);
});

test('on a voice that is handed its words, a question of its own left unanswered is asked again, and a bare no to its guess gets its line then', async () => {
  const asides: string[] = [];
  const chain = { say: () => true, aside: (text: string, name?: string) => void (text && !name && asides.push(text)) };
  const { game, creatorSays, lines, wait, quiet, state } = play([], tableOf, heroes(), { chain: true }, chain);
  quiet.ms = 0;
  await settle();
  await settle();
  const hears = (line: string) => {
    creatorSays(line);
    return game.quickLine!(line);
  };
  hears('Am I a bird?');
  assert.match(asides.at(-1)!, /Then ask this, word for word: "Am I green\?"/);
  lines.push('No. Am I green?');
  wait(300);
  assert.equal(state().questions.cohost, 1);
  // Their next question comes without an answer to its own: it answers theirs, and asks its own again.
  hears('Wait, what? Am I a cat?');
  assert.match(asides.at(-1)!, /^Your answer to their question: .* Then ask your last question again, word for word: "Am I green\?" Then stop and wait for their answer\.$/);
  lines.push('No. Am I green?');
  wait(300);
  assert.equal(state().questions.cohost, 1, 'a question asked again is one question');
  hears('Yes. Am I old?');
  assert.match(asides.at(-1)!, /"Am I Loki\?"/);
  lines.push('No. Am I Loki?');
  wait(300);
  // Their bare no: its one line about the miss now, and its next move with their next question, without the miss again.
  const notes = asides.length;
  hears('No.');
  assert.equal(asides.length, notes + 1);
  assert.equal(asides.at(-1), 'Loki was wrong. One short line of your own: a groan, or a dig at their answers. One line.');
  lines.push('Ugh, I was so sure.');
  wait(300);
  hears('Am I a robot?');
  assert.match(asides.at(-1)!, /^Your answer to their question: [^"]+ Then ask this, word for word: "Am I a guy\?"/);
  assert.doesNotMatch(asides.at(-1)!, /Loki/);
});

test('the round settles with no number: the loud yes and a line by how it went, a remembered game as a gist with the first round, and the last round ends on the reaction', () => {
  const { move, secret, cues, state, game, wait } = play(['they guessed Thor in one question last time']);
  assert.ok(!cues.some((cue) => /last time|guessed Thor/.test(cue.text)), 'a remembered game was handed over at the start');
  const told = move('creator_guessed', { name: secret().creator }).result!;
  assert.match(told, /^They are right\. One loud word first, the instant they finish: yes or yeah\. They got it: they are Thor, and the round is theirs\. Your own card was Spider-Man\. Then one short line: you cannot believe how fast that was/);
  assert.match(told, /Something from an earlier game, yours to bring up if it fits, as a gist and never in these words: they guessed Thor in one question last time\./);
  assert.doesNotMatch(told, COUNTS);
  assert.doesNotMatch(told, /You have won|They can see the score|Next round\./);
  wait(13_000);
  assert.equal(state().round, 2);
  const last = move('creator_guessed', { name: secret().creator }).result!;
  // (They won the game: it says so in one line and means it, the creator's decision of 2026-11-25.)
  assert.match(last, /That was the last round, and they won the game: after your reaction, one line that they beat you, and you mean it\. Nothing after it, and the score is on the board\.$/);
  assert.doesNotMatch(last, /gist/);
  assert.ok(game.memories().every((memory) => !/\d|one|two|three/.test(memory)), game.memories().join(' | '));
});

test('when they bring their own life in, the next round waits until they are done', () => {
  const { game, move, secret, state, quiet, wait } = play();
  move('creator_guessed', { name: secret().creator });
  game.pause!(25_000);
  quiet.ms = 3000;
  wait(5000);
  assert.equal(state().phase, 'solved');
  quiet.ms = 4100; // four seconds of quiet ends the hold
  wait(250);
  assert.equal(state().phase, 'asking');
});

// From the review of 2026-11-25: failed before its fix, and stays to keep it fixed.
test('its question, said and not answered, is theirs: thinking out loud about it and then quiet close nothing and ask nothing new (chain and live)', () => {
  for (const chain of [true, false]) {
    const spoken: string[] = [];
    const asides: string[] = [];
    const voice = chain ? { say: (line: string) => (spoken.push(line), true), aside: (text: string, name?: string) => void (text && !name && asides.push(text)) } : {};
    const { game, creatorSays, lines, quiet, cues, move } = play([], undefined, heroes(), { chain }, voice);
    const log = () => game.logEntry() as { asking: string | null; learned: string[] };
    quiet.ms = 1000;
    creatorSays('Am I a guy?');
    let own: string;
    if (chain) {
      game.quickLine!('Am I a guy?');
      own = /word for word: "([^"]+)"/.exec(asides.at(-1)!)![1]!;
    } else own = quoted(move('my_next_question', { their_answer: 'none' }).result!);
    lines.push(`Yeah. ${own}`);
    game.tick();
    assert.equal(log().asking, own);
    // They think about it out loud, and it answers that in a line of talk.
    creatorSays('Hmm, let me think about that one.');
    if (chain) assert.equal(game.quickLine!('Hmm, let me think about that one.'), null);
    lines.push('Take your time.');
    game.tick();
    const before = { spoken: spoken.length, cues: cues.length };
    quiet.ms = 8100;
    game.tick();
    game.tick();
    assert.equal(spoken.length, before.spoken, `${chain}: ${spoken.at(-1)}`);
    assert.equal(cues.length, before.cues, `${chain}: ${cues.at(-1)?.text}`);
    assert.equal(log().asking, own);
    assert.ok(!log().learned.some((fact) => /no clear answer/.test(fact)), log().learned.join(' | '));
    if (!chain) {
      // A call for its move, made by itself, waits for their answer.
      assert.equal(move('my_next_question', { their_answer: 'none' }).result, 'They have heard the question. Wait silently for their answer.');
      assert.equal(log().asking, own);
      creatorSays('Yes. Do I fly?');
      assert.match(move('my_next_question', { their_answer: 'yes' }).result!, /^Your question this turn|it is time to guess/);
      assert.ok(log().learned.includes(`${own} yes`), log().learned.join(' | '));
    }
  }
});
