import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GameItem, GameState } from '@yapped/shared';
import { HEARD_JUDGE, verdictOf } from '../src/cohost/laughs.js';
import { cohostGivesUp, readCohostBid } from '../src/game/spoken.js';
import { heardAmI } from '../src/game/who-am-i.js';
import {
  ASKED_CUE,
  asksItSomething,
  asksThemSomething,
  COUNT_SAID,
  createEar,
  DEFAULT_SETUP,
  createPlainWords,
  createSlangCount,
  hangingQuietMs,
  hasBigWord,
  LIFE_CUE,
  LIFE_PAUSE_MS,
  looksForeign,
  namesOnTable,
  NOT_ENGLISH,
  onlyStockPhrase,
  PLAIN_AFTER_ONE,
  PLAIN_FROM_HERE,
  QUICK_GIVE_UP_SHARE,
  quickBidLine,
  quickWords,
  saysACount,
  settledOn,
  stateInAClause,
  voicedStep,
  whoAmIPlay,
} from '../src/live/socket.js';

const card = (name: string, aliases: string[] = []): GameItem => ({ id: name.toLowerCase().replace(/[^a-z]+/g, '-'), name, aliases });
const CARDS = [card('Iron Man'), card('Thor'), card('Black Widow'), card('Spider-Man', ['Spidey'])];

test('the memory desk is given only the names both players can see', () => {
  // An auction's item is read out to both of them.
  assert.deepEqual(namesOnTable({ format: 'blind-auction', phase: 'bidding', item: 'a generator' }), ['a generator']);
  assert.deepEqual(namesOnTable({ phase: 'intro' }), []);
  // A card on a head is hidden from the one wearing it, whoever that is (2026-11-21: a memory naming
  // Iron Man reached the cohost with Iron Man on its own head).
  assert.deepEqual(namesOnTable({ format: 'who-am-i', phase: 'asking', cards: { creator: null, cohost: 'Iron Man' }, lastResult: null }), []);
  assert.deepEqual(namesOnTable({ format: 'who-am-i', phase: 'asking', cards: { creator: 'Black Widow', cohost: null }, lastResult: { creator: 'Thor' } }), []);
  assert.deepEqual(namesOnTable({ format: 'who-am-i', phase: 'asking', cards: { creator: 'Black Widow', cohost: 'Thor' } }), []);
  // Turned over, it is on the table for both.
  assert.deepEqual(namesOnTable({ format: 'who-am-i', phase: 'solved', cards: { creator: 'Black Widow', cohost: null }, lastResult: { creator: 'Black Widow' } }), ['Black Widow']);
  assert.deepEqual(namesOnTable({ format: 'who-am-i', phase: 'finished', cards: null, lastResult: { creator: 'Thor', cohost: 'Iron Man' } }), ['Thor', 'Iron Man']);
  // The same for the secrets of a duel.
  assert.deepEqual(namesOnTable({ format: 'guess-number', phase: 'guessing', secrets: { creator: 'the moon', cohost: 'a whale' } }), []);
  assert.deepEqual(namesOnTable({ format: 'guess-number', phase: 'solved', secrets: { creator: 'the moon', cohost: 'a whale' }, lastResult: { creator: 'the moon', cohost: 'a whale' } }), ['the moon', 'a whale']);
});

test('the transcriber\'s "and my" at the start of a sentence in Who Am I is "Am I"', () => {
  assert.equal(heardAmI('and my door.'), 'Am I door.');
  assert.equal(heardAmI('And my a villain?'), 'Am I a villain?');
  assert.equal(heardAmI('Okay. am my Thor?'), 'Okay. Am I Thor?');
  assert.equal(heardAmI('Hmm. And my human? And my a man?'), 'Hmm. Am I human? Am I a man?');
  // Only where a sentence starts: in the middle of one it is what they said.
  assert.equal(heardAmI('You and my brother would get along.'), 'You and my brother would get along.');
  assert.equal(heardAmI('Am I Thor?'), 'Am I Thor?');
});

test('a line that is the game of Who Am I being played is not put to the judge of shots', () => {
  const his = { phase: 'asking', guesser: 'creator' };
  const its = { phase: 'asking', guesser: 'cohost' };
  // Their card: a question about it, or a name tried.
  assert.ok(whoAmIPlay('Okay so am I one of the bad guys?', his, CARDS));
  assert.ok(whoAmIPlay('I think it is Spidey, right there', his, CARDS));
  assert.ok(!whoAmIPlay('You are terrible at giving hints', his, CARDS));
  // Its card: their answer to its question (2026-11-21, 01:07: an answer was judged a shot).
  assert.ok(whoAmIPlay('No, you are not a villain.', its, CARDS));
  assert.ok(whoAmIPlay('Kind of, in the later movies.', its, CARDS));
  assert.ok(!whoAmIPlay('You are terrible at this game', its, CARDS));
  // On its turn a name they say is not a guess of theirs, and on theirs a "no" is not an answer.
  assert.ok(!whoAmIPlay('This one is easier than Thor was', its, CARDS));
  assert.ok(!whoAmIPlay('No way you get this one', his, CARDS));
  // A card on each head at once: both.
  assert.ok(whoAmIPlay('Do I wear a mask at all?', { phase: 'asking' }, CARDS));
  assert.ok(whoAmIPlay('Yeah, you do, most of the time.', { phase: 'asking' }, CARDS));
  // Between cards everything is talk.
  assert.ok(!whoAmIPlay('Am I really that bad at this?', { phase: 'solved', guesser: 'creator' }, CARDS));
});

test('a count of questions said out loud is caught, and the note names no number', () => {
  for (const line of ['That makes seven questions now.', 'And that cost you a question.', 'Three questions in and nothing.', 'New record, by the way.', '12 questions. Wow.']) assert.ok(saysACount(line), line);
  for (const line of ['No. Lower.', 'Yeah, you do.', 'Good question, though.', 'Any more questions?', 'It would cost a fortune.']) assert.ok(!saysACount(line), line);
  assert.doesNotMatch(COUNT_SAID, /\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
});

test('a scrap the transcriber makes of a breath is not a line for the writer', () => {
  for (const line of ['you', 'You.', 'Thank you.', 'Thank you so much for watching.', 'Okay.', 'it', 'We.', 'to me', 'This.', 'End.', 'your', 'If,']) assert.ok(onlyStockPhrase(line), line);
  for (const line of ['Seven.', 'Take it.', 'No.', 'Yes.', 'Am I a man?', 'It is mine.', 'Thank you for the doctor.', 'Okay, six.', 'To me that is a steal.']) assert.ok(!onlyStockPhrase(line), line);
});

test('words that only make a thing bigger are caught in code, and the cohost is told once in eight lines', () => {
  for (const line of ["Absolutely, it's a massive W!", "I'm buying pure chaos, and this is still an incredible bargain.", 'No. Not even close.', 'Definitely.', 'That is literally the best one.', 'An absolute steal.']) assert.ok(hasBigWord(line), line);
  // Plain talk, and the words a game needs: a lineup is complete, money has a total, a boast is handed back.
  for (const line of ['Six.', 'That is a lot of money for a chair.', 'My lineup is complete.', 'What is your total?', 'You guaranteed it!', 'Wait, actually?', 'Seriously?', "It's great, I'd eat that every day."]) assert.ok(!hasBigWord(line), line);
  // The note itself names none of them: a word named to it is a word it says.
  assert.ok(!hasBigWord(PLAIN_FROM_HERE));

  const plain = createPlainWords();
  assert.equal(plain.said('That is definitely mine.'), false); // one line in six is not a habit
  assert.equal(plain.said('Six.'), false);
  assert.equal(plain.said('Take it.'), false);
  assert.equal(plain.said('A massive mistake, that.'), true); // the second of its last six
  // Told a moment ago: not again for eight lines, whatever it says.
  assert.equal(plain.said('Absolutely not.'), false);
  assert.equal(plain.said('Totally fine by me.'), false);
  for (let i = 0; i < 5; i++) assert.equal(plain.said('Seven.'), false);
  // Eight lines on, one such word with five plain lines behind it is not two in six.
  assert.equal(plain.said('Pure luck.'), false);
  assert.equal(plain.said('Completely fair.'), true);
});

test('on a voice that hears the room the cohost is told after one big word, still once in eight lines, and the note says one (rank 12 of 2026-11-25)', () => {
  // (Test games on Gemini Live: 7 to 14 such lines in a hundred, the references about 2.)
  for (const line of ['That five on the dog was a total steal.', 'My bunker is still objectively better.']) assert.ok(hasBigWord(line), line);
  for (const line of ['That makes a total of six.', 'What is the total?', 'Your total is eight.']) assert.ok(!hasBigWord(line), line);
  assert.ok(!hasBigWord(PLAIN_AFTER_ONE));
  assert.match(PLAIN_AFTER_ONE, /^Your last line leaned on a big word/);

  const plain = createPlainWords();
  assert.equal(plain.said('Six.', 1), false);
  assert.equal(plain.said('His skills are totally unproven.', 1), true); // auction-gemini-scripted t=17.9
  for (let i = 0; i < 6; i++) assert.equal(plain.said('Food is definitely a bunker necessity.', 1), false, `line ${i + 2} after the note`);
  assert.equal(plain.said('Four dollars is a steal.', 1), false);
  assert.equal(plain.said("I'm totally running away with this.", 1), true); // eight lines on
});

test('its online words and stand-in swears are counted by the line, as they are meant and not as plain talk, and the note is due from the second', async () => {
  const lingo = ['chat: the people watching', "cooked: finished, done for", 'W / L: a win or a loss', 'mid: not bad, not good', 'cap / no cap: a lie / I am not lying', 'bet: fine, deal', 'ate: did it perfectly', 'aura: how cool someone looks', 'six seven: said for no reason', 'clanker: what people call a machine'];
  const count = createSlangCount({ lingo, swears: 'soft' });
  // Plain talk that happens to hold the letters.
  for (const line of ['I bet you want it.', 'I ate lunch already.', 'Six? Seven.', 'We chat about this later.', "Let's chat!", 'That needs no cooking.', 'A lot of money.', 'Capital idea.']) assert.equal(count.said(line), 0, line);
  // The first line that carries one is let by: about once a game and three at most leaves room for a
  // second before it is told it has had them (the creator's decision, 2026-11-25).
  assert.equal(count.said('Bet.'), 0);
  assert.equal(count.said('Ha! Heard that one. Chat, he said the bad word.'), 2);
  assert.equal(createSlangCount({ lingo }).said('Is this real, chat?'), 0);
  assert.equal(count.said("You're cooked."), 3);
  assert.equal(count.said('That is a massive W for me.'), 4);
  assert.equal(count.said('He ate that.'), 5);
  assert.equal(count.said('Minus a thousand aura.'), 6);
  assert.equal(count.said('No cap, I wanted it.'), 7);
  assert.equal(count.said('What the heck was that?'), 8);
  assert.equal(count.said('Dang it.'), 9);
  assert.equal(count.said("That's an effing robbery."), 10);
  assert.equal(count.said('Fine. Take it.'), 0);
  assert.equal(count.spent, 'You have had your online words and stand-in swears for this game. None for the rest of it.');
  // A character that swears for real has no stand-ins to count, and one with no slang has nothing to say about slang.
  const sweary = createSlangCount({ lingo, swears: true });
  assert.equal(sweary.said('Dang it.'), 0);
  assert.equal(sweary.said('Bruh.'), 0); // not one of this list's words
  assert.equal(sweary.said('That is mid.'), 0); // the first
  assert.equal(sweary.said("You're cooked."), 2);
  assert.equal(sweary.spent, 'You have had your online words for this game. None for the rest of it.');
  const soft = createSlangCount({ swears: 'soft' });
  assert.equal(soft.said('That is mid, what the heck.'), 0);
  // "damn" and "damn it" are stand-ins since 2026-11-25 (the creator's decision).
  assert.equal(soft.said('Damn it.'), 2);
  assert.equal(soft.spent, 'You have had your stand-in swears for this game. None for the rest of it.');
  assert.equal(createSlangCount({}).said('Chat, what the heck, bet.'), 0);

  // Gremlin's own words since 2026-11-25: the easiest common ones, its stand-ins with "damn" among them.
  const { getPersona } = await import('../src/cohost/persona.js');
  const gremlin = createSlangCount(await getPersona('gremlin'));
  assert.equal(gremlin.said('No cap, that aura is delulu.'), 0); // none of its words any more
  assert.equal(gremlin.said('Let’s go!'), 0); // the first, and a curly apostrophe is still the word
  for (const line of ['Bro. What was that.', 'Dude, no.', 'That is mid.', 'I am cooked.', 'Bruh.', 'Lowkey I wanted that.', 'Damn.']) assert.ok(gremlin.said(line) >= 2, line);
  // As they are said, drawn out; and "let's go" as the cheer, not as the way to the next one.
  const drawn = createSlangCount(await getPersona('gremlin'));
  for (const line of ["Let's go to the next one.", 'Lets go with that.', 'Brother, no.', 'A broken one.']) assert.equal(drawn.said(line), 0, line);
  assert.equal(drawn.said('Brooo.'), 0); // the first
  for (const line of ['Lets gooo!', "Let's go, that's mine.", 'Duuude.', 'Okay bro']) assert.ok(drawn.said(line) >= 2, line);
});

test('a raise handed straight to the voice is dealt in the forms the reference hosts use, and the game reads every one', () => {
  const quick = { over: 6, to: 7 };
  assert.equal(quickBidLine(quick, 0), 'Seven.');
  assert.equal(quickBidLine(quick, 0.69), 'Seven.');
  assert.equal(quickBidLine(quick, 0.7), 'Seven dollars.');
  assert.equal(quickBidLine(quick, 0.76), 'Seven bucks.');
  assert.equal(quickBidLine(quick, 0.82), "I'll go seven.");
  assert.equal(quickBidLine(quick, 0.96), "I'll go seven.");
  assert.equal(quickBidLine(quick, 0.97), 'Six? Seven.');
  // What is said has to be on the board: each form is a bid of seven to the reader of its lines.
  for (const roll of [0, 0.7, 0.76, 0.82]) assert.equal(readCohostBid(quickBidLine(quick, roll)), 7, quickBidLine(quick, roll));
  // (The echo is two sentences, and they reach the game one at a time: their number asked back is no bid.)
  assert.equal(readCohostBid('Six?'), null);
  assert.equal(readCohostBid('Seven.'), 7);
  for (const to of [1, 12, 20]) assert.equal(readCohostBid(quickBidLine({ over: to - 1, to }, 0.9)), to);
});

test('what goes straight to the voice: a raise, the give-up seven times in ten, or the game\'s own words', () => {
  const none = { quickRaise: () => null, quickGiveUp: () => false };
  const all = { bid: true, fixed: true };
  // A bare bid it would raise.
  assert.deepEqual(quickWords('Six.', { quickRaise: () => ({ over: 6, to: 7 }) }, all, () => 0), { line: 'Seven.', bid: true });
  assert.deepEqual(quickWords("I'll go six", { quickRaise: () => ({ over: 6, to: 8 }) }, all, () => 0.9), { line: "I'll go eight.", bid: true });
  // A bare bid it would let go: the two words, or its writer.
  assert.ok(QUICK_GIVE_UP_SHARE > 0.6 && QUICK_GIVE_UP_SHARE < 0.8);
  assert.deepEqual(quickWords('Nine.', { quickRaise: () => null, quickGiveUp: () => true }, all, () => 0.69), { line: 'Take it.', bid: true });
  assert.equal(quickWords('Nine.', { quickRaise: () => null, quickGiveUp: () => true }, all, () => 0.7), 'writer');
  assert.ok(cohostGivesUp('Take it.'));
  // Neither, and the game has no words of its own: its writer answers.
  assert.equal(quickWords('Nine.', none, all, () => 0), null);
  assert.equal(quickWords('Nine.', {}, all, () => 0), null);
  // More than a number is talk, and is written.
  assert.equal(quickWords('Six, and you know why.', { quickRaise: () => ({ over: 6, to: 7 }), quickGiveUp: () => true }, all, () => 0), null);
  // Where the board did not move on their number, it is not answered as a bid.
  assert.equal(quickWords('Six.', { quickRaise: () => ({ over: 6, to: 7 }) }, { bid: false, fixed: true }, () => 0), null);
  // The game's own words for what they just said, with what goes in front of the writer after.
  const asked: string[] = [];
  const who = { quickLine: (heard: string) => (asked.push(heard), heard === 'Yes.' ? { line: ' Am I a villain? ', then: 'They said yes to the last one.' } : null) };
  assert.deepEqual(quickWords('Yes.', who, all, () => 0.99), { line: 'Am I a villain?', then: 'They said yes to the last one.', bid: false });
  assert.equal(quickWords('What do you mean?', who, all), null);
  // Not asked at their first pause, where the line may not be all of it.
  assert.equal(quickWords('Yes.', who, { bid: true, fixed: false }), null);
  assert.deepEqual(asked, ['Yes.', 'What do you mean?']);
  // A raise comes before the game's own words, which are then not asked for.
  assert.deepEqual(quickWords('Six.', { quickRaise: () => ({ over: 6, to: 7 }), quickLine: () => ({ line: 'Never.' }) }, all, () => 0), { line: 'Seven.', bid: true });
  assert.deepEqual(quickWords('Six.', { quickRaise: () => null, quickLine: () => ({ line: 'Never.' }) }, all, () => 0), { line: 'Never.', bid: false });
});

test('their voiced time counts from a tenth of a second on, the whole run so far and then block by block', () => {
  // 40 ms blocks: nothing until the run reaches 100 ms, then all of it, then each block.
  assert.equal(voicedStep(40, 40), 0);
  assert.equal(voicedStep(80, 40), 0);
  assert.equal(voicedStep(120, 40), 120);
  assert.equal(voicedStep(160, 40), 40);
  // 100 ms blocks, as the studio sends them today.
  assert.equal(voicedStep(100, 100), 100);
  assert.equal(voicedStep(200, 100), 100);
  let total = 0;
  for (let run = 40; run <= 640; run += 40) total += voicedStep(run, 40);
  assert.equal(total, 640);
});

test('the quick judge is asked about a catch first and their own life second, and each is read before a shot', () => {
  // The order the judge is given them in is the order they are tested in.
  const at = (word: string) => HEARD_JUDGE.indexOf(`\n${word} `);
  const order = ['CAUGHT', 'LIFE', 'ASKED', 'BOAST', 'SHOT', 'PUNCHLINE'].map(at);
  assert.equal(order.includes(-1), false);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  // A boast is read before a shot too ("I always beat you at this game." was judged a shot, 2026-11-21T04-29-10 t=14.5),
  // and one the judge called a shot is still a boast when the words say so. Asking is not staking anything.
  assert.equal(verdictOf('BOAST', 'My bunker wins this, no question.'), 'boast');
  assert.equal(verdictOf(' Boast.'), 'boast');
  assert.equal(verdictOf('SHOT', 'What are you talking about? I always beat you at this game. You have not won a single round.'), 'boast');
  assert.equal(verdictOf('BOAST', 'Do you guarantee that?'), 'no');
  assert.equal(verdictOf('boastful of you, honestly'), 'no');
  assert.equal(verdictOf('CAUGHT', "I think you're a little off today, that was my bid"), 'caught');
  assert.equal(verdictOf(' caught.', 'Wrong, it sold for six'), 'caught');
  assert.equal(verdictOf('LIFE', "I'm having french fries right now. You can't eat. How does that feel?"), 'life');
  assert.equal(verdictOf('Life'), 'life');
  // Their own slip is nobody being caught, whatever the judge made of it.
  assert.equal(verdictOf('CAUGHT', 'Oh wait, my bad, I already asked that'), 'no');
  assert.equal(verdictOf('SHOT', 'My mistake, you had it first'), 'no');
  // A slip of the cohost's named in so many words is a catch even when the judge called it a shot
  // ("No, we need to fix your memory here." got "My hardware is perfectly fine.", 2026-11-21T04-37-24).
  assert.equal(verdictOf('SHOT', 'No, we need to fix your memory here.'), 'caught');
  assert.equal(verdictOf('SHOT', "I think you're lost you don't know how this game works"), 'caught');
  // And an insult is still an insult.
  assert.equal(verdictOf('SHOT', 'you rank everything by how loud you sound'), 'shot');
  assert.equal(verdictOf('lifeless take, honestly'), 'no');
});

test('a question about the cohost itself is its own verdict, after their own day and before a shot (2026-11-25)', () => {
  // (Test game auction-gemini-scripted t=102.2: "What were you even doing last night?" was judged their
  // own life, and it asked him about its own cartoons.) Their own life is theirs alone now.
  const life = HEARD_JUDGE.split('\n').find((line) => line.startsWith('LIFE '))!;
  assert.doesNotMatch(life, /listener about itself/);
  const asked = HEARD_JUDGE.split('\n').find((line) => line.startsWith('ASKED '))!;
  assert.match(asked, /about the listener itself as a person/);
  assert.match(asked, /an insult put as a question, is not ASKED\.$/);
  assert.equal(verdictOf('ASKED', 'Alright, Gremlin, forget the bunker. What were you even doing last night?'), 'asked');
  assert.equal(verdictOf(' asked.'), 'asked');
  assert.equal(verdictOf('askedabout'), 'no');
  // A line about their own day that ends on a question to it is still their day: LIFE comes first.
  assert.ok(HEARD_JUDGE.indexOf('\nLIFE ') < HEARD_JUDGE.indexOf('\nASKED '));
});

test('where the game truly stands is one clause, for a cohost that has just been caught out', () => {
  const item = (name: string): GameItem => ({ id: name, name });
  const auction = { format: 'blind-auction', phase: 'bidding', current: item('a generator'), highBid: { by: 'cohost', amount: 6 }, lastResult: null } as unknown as GameState;
  // (2026-11-25T03-00-54: holding the generator at six, it told him he had paid six for it.)
  assert.equal(stateInAClause(auction), 'You hold the bid on a generator, at $6.');
  assert.equal(stateInAClause({ ...auction, highBid: { by: 'creator', amount: 4 } } as GameState), 'They hold the bid on a generator, at $4.');
  assert.equal(stateInAClause({ ...auction, highBid: null } as GameState), 'Nobody has bid on a generator yet.');
  const sold = { ...auction, phase: 'sold', highBid: null, lastResult: { item: item('a doctor'), winner: 'creator', price: 7 } } as unknown as GameState;
  assert.equal(stateInAClause(sold), 'A doctor went to them for $7.');
  assert.equal(stateInAClause({ ...sold, lastResult: { item: item('a doctor'), winner: 'cohost', price: 3 } } as unknown as GameState), 'A doctor went to you for $3.');
  assert.equal(stateInAClause({ ...auction, phase: 'intro', current: null, highBid: null } as unknown as GameState), '');
  // Who Am I: whose head the card is on, and never the card.
  const who = { format: 'who-am-i', phase: 'asking', guesser: 'creator', cards: { creator: null, cohost: null } } as unknown as GameState;
  assert.equal(stateInAClause(who), 'The card is on their head: they are the one asking.');
  assert.equal(stateInAClause({ ...who, guesser: 'cohost' } as GameState), 'The card is on your head: you are the one asking.');
  assert.equal(stateInAClause({ ...who, phase: 'solved' } as GameState), '');
  assert.equal(stateInAClause(undefined), '');
});

test('a question put to the cohost comes before a waiting game cue, and the game being played does not', () => {
  const talk = { moved: false, play: false, forNext: false };
  for (const line of ['Why would you even want a hot tub?', 'What hallways? Why are you making up these hallway scenarios?', 'You good?"']) assert.equal(asksItSomething(line, talk), true, line);
  // Not a question, a bid said with a rising voice, a question about their own card, a call for the next item.
  assert.equal(asksItSomething('That is a terrible pick.', talk), false);
  assert.equal(asksItSomething('Oh my god, six?', { ...talk, moved: true }), false);
  assert.equal(asksItSomething('Am I a villain?', { ...talk, play: true }), false);
  assert.equal(asksItSomething('Can we get the next one?', { ...talk, forNext: true }), false);
});

test('a line left hanging is chased sooner when it was a question or the cohost owes a move', () => {
  assert.equal(hangingQuietMs('Oh my god, what did we create?', false), 2500);
  assert.equal(hangingQuietMs('A hot tub and a doctor.', false), 3500);
  assert.equal(hangingQuietMs('A hot tub and a doctor.', true), 2500);
});

test('what it is told when they bring their own life in asks for no hurry and names no line to say', () => {
  assert.match(LIFE_CUE, /^They have just let you into their day\./);
  assert.match(LIFE_CUE, /The game waits\.$/);
  assert.doesNotMatch(LIFE_CUE, /"|\u2014|hurry|quick|move on|back to/i);
  assert.equal(LIFE_PAUSE_MS, 25_000);
  // No body (the creator's decision): its view is from watching people, not "from the couch" (2026-11-25).
  assert.doesNotMatch(LIFE_CUE, /couch|taste|smell|eat\b/i);
  assert.match(LIFE_CUE, /from watching people, or one small question about it\./);
  // A line at a time, and never advice: "Moderation is probably a good idea here, dude." was its answer
  // to his fries (who-gemini-replay t=102.1; second judging of 2026-11-25, rank 14). It names no food.
  assert.match(LIFE_CUE, /a line at a time/);
  assert.match(LIFE_CUE, /Never advice, and never agreement for its own sake\./);
  assert.doesNotMatch(LIFE_CUE, /food|fries|healthy/i);
});

test('what it is told when they ask about it: one line from its own life, never a question about its own answer, and the game is not held (2026-11-25)', () => {
  assert.match(ASKED_CUE, /^They asked about you\. Answer in one plain line from your own small life/);
  assert.match(ASKED_CUE, /Never a question about your own answer\.$/);
  // It names no line to say and holds nothing up: one line answers it.
  assert.doesNotMatch(ASKED_CUE, /"|\u2014|game waits|couch|hurry|quick/i);
});

test('a line in another language is caught, Spanish words with no letter English lacks included, and the note names no other language (2026-11-25)', () => {
  // Test game auction-gemini-replay t=42.2, after "Okay if you say so.".
  assert.ok(looksForeign('Necesito ese perro en mi b\u00fanker.'));
  assert.ok(looksForeign('Quiero esta cosa para mi casa.'));
  for (const line of ['I need that dog in my bunker.', 'Mi casa is a great name for a bunker.', 'Okay, esta.', 'Pok\u00e9mon cards for three.', 'Beyonc\u00e9 would win this.']) assert.ok(!looksForeign(line), line);
  assert.doesNotMatch(NOT_ENGLISH, /spanish|german|french|chinese|italian|portuguese|japanese|"/i);
  assert.doesNotMatch(NOT_ENGLISH, /again|say it/i, 'it is not asked to say the line once more');
});

/** A cohost that only writes down what it is told, for the tests of createEar. */
function listener(chain: boolean) {
  const told: unknown[][] = [];
  const state = { replyBeganAt: 0, askedAt: 0, asking: 0 };
  const ear = createEar({
    chain: () => chain,
    note: (...note) => void told.push(note),
    replyBeganAt: () => state.replyBeganAt,
    askedAt: () => state.askedAt,
    asking: () => (state.asking += 1),
  });
  return { ear, told, state };
}

test('a word about the line they just said goes with their sentence to a voice that is shown it, and is asked for again only before its answer sounds', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  // Known from the words, before the writer is asked: it waits for the sentence, and nothing is asked.
  const inTime = listener(true);
  inTime.ear.tell('Own it.', 'caught', Date.now() - 600, false, false);
  assert.deepEqual(inTime.told, [['Own it.', false, 0, 'caught']]);
  assert.equal(inTime.state.asking, 0);
  // Its answer begins: the word was for that answer, and whatever is left of it is taken back.
  inTime.ear.lineBegan();
  assert.deepEqual(inTime.told.at(-1), ['', false, 0, 'caught']);
  t.mock.timers.tick(20_000);
  assert.equal(inTime.told.length, 2, 'taken back once');

  // The judge's verdict, after the writer was asked and before a sound of its answer: asked again with this in front.
  const late = listener(true);
  late.ear.tell('Own it.', 'caught', Date.now() - 900, true, false);
  assert.deepEqual(late.told, [['Own it.', true]]);
  assert.equal(late.state.asking, 1);

  // Its answer is already being heard: left alone, and nothing is left lying for its next line.
  const begun = listener(true);
  begun.state.replyBeganAt = Date.now() - 200;
  begun.ear.tell('Own it.', 'caught', Date.now() - 900, true, false);
  assert.deepEqual(begun.told, []);
  // Unless it is worth having for the lines after: it goes with their next sentence, for twelve seconds.
  begun.ear.tell('Stay with it.', 'life', Date.now() - 900, true, true);
  assert.deepEqual(begun.told, [['Stay with it.', false, 0, 'life']]);
  begun.ear.lineBegan();
  assert.equal(begun.told.length, 1, 'not taken back as a line begins');
  t.mock.timers.tick(11_900);
  assert.equal(begun.told.length, 1);
  t.mock.timers.tick(200);
  assert.deepEqual(begun.told.at(-1), ['', false, 0, 'life']);
});

test('a voice that hears the room is asked for that line only when nothing came back, and never on top of an answer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2_000_000 });
  // Held, to ride on whatever it is asked next. Nothing comes back in 1.2 s: it is asked for the line,
  // marked as only a reaction and only for that answer.
  const silent = listener(false);
  silent.ear.tell('Own it.', 'caught', Date.now() - 1200, false, false);
  assert.deepEqual(silent.told, [['Own it.', false, 0, 'caught']]);
  t.mock.timers.tick(1100);
  assert.equal(silent.told.length, 1);
  t.mock.timers.tick(150);
  assert.deepEqual(silent.told.slice(1), [['', false, 0, 'caught'], ['Own it.', true, 0, true, true]]);
  assert.equal(silent.state.asking, 1);
  t.mock.timers.tick(20_000);
  assert.equal(silent.told.length, 4, 'and its name is cleared once more when its time is up, which changes nothing');

  // Its own answer began meanwhile: not asked, and what was held is taken back as the line begins.
  const answering = listener(false);
  const since = Date.now() - 1200;
  answering.ear.tell('Own it.', 'caught', since, false, false);
  t.mock.timers.tick(300);
  answering.state.replyBeganAt = Date.now();
  answering.ear.lineBegan();
  assert.deepEqual(answering.told.at(-1), ['', false, 0, 'caught']);
  t.mock.timers.tick(5000);
  assert.equal(answering.state.asking, 0);
  assert.equal(answering.told.length, 2);

  // The game asked it for something since (or their typed line went to it): the word rode on that.
  const cued = listener(false);
  cued.ear.tell('Own it.', 'caught', Date.now() - 1200, false, false);
  t.mock.timers.tick(200);
  cued.state.askedAt = Date.now();
  t.mock.timers.tick(2000);
  assert.equal(cued.state.asking, 0);
  assert.equal(cued.told.length, 1);

  // The verdict came after its answer had begun: nothing at all, unless it is worth having afterwards.
  const tooLate = listener(false);
  tooLate.state.replyBeganAt = Date.now() - 100;
  tooLate.ear.tell('Own it.', 'caught', Date.now() - 1500, true, false);
  assert.deepEqual(tooLate.told, []);
  tooLate.ear.tell('Stay with it.', 'life', Date.now() - 1500, true, true);
  assert.deepEqual(tooLate.told, [['Stay with it.', false, 0, 'life']]);
  t.mock.timers.tick(2000);
  assert.equal(tooLate.state.asking, 0, 'it is answering them: not asked');
  // A newer word under the same name takes the place of the old one.
  tooLate.ear.tell('Stay with it, again.', 'life', Date.now() - 1500, true, true);
  assert.deepEqual(tooLate.told.slice(1), [['', false, 0, 'life'], ['Stay with it, again.', false, 0, 'life']]);
});

test('a real question of the cohost to them is told from a number said back and from a follow-up that means nothing alone', () => {
  // What they answer to one of these is kept as something about them (see MemoryDesk.answered).
  assert.equal(asksThemSomething('Okay. What are you even powering down there?'), 'What are you even powering down there?');
  assert.equal(asksThemSomething('Why would you pay six for that?'), 'Why would you pay six for that?');
  assert.equal(asksThemSomething('Hey, what did you have for lunch?'), 'Hey, what did you have for lunch?');
  assert.equal(asksThemSomething("You’re really keeping the dog?"), "You’re really keeping the dog?");
  for (const line of ['Six?', 'Wait, what kind?', 'Am I a villain?', 'Is it from a movie or a show?', 'I wanted that one.', 'Would you live on a boat? I would not.', ''])
    assert.equal(asksThemSomething(line), null, line);
  // Just after a thing was settled on them, the question the game deals is short and often has no "you" in it.
  for (const line of ['Ever had one?', 'Nice. Ever actually used one?', 'Wait, what kind?', 'Seen the movie, though?']) assert.equal(asksThemSomething(line, true), line.split(/(?<=[.!?])\s+/).at(-1), line);
  // Still not a price said back, a word or two, or a question about its own card or its own things.
  for (const line of ['Six for that?', 'Seriously, $6?', 'Six dollars, really?', 'Why?', 'Really?', 'Am I next?', 'Is my bunker better?', 'Ready for the next one?']) assert.equal(asksThemSomething(line, true), null, line);
});

test('what has just been settled on them is the thing sold to them, or their own card once it is turned over', () => {
  const item = (name: string): GameItem => ({ id: name, name });
  const sold = { format: 'blind-auction', phase: 'sold', lastResult: { item: item('a generator'), winner: 'creator', price: 6 } } as unknown as GameState;
  assert.equal(settledOn(sold), 'a generator');
  assert.equal(settledOn({ ...sold, lastResult: { item: item('a generator'), winner: 'cohost', price: 6 } } as unknown as GameState), '');
  assert.equal(settledOn({ ...sold, phase: 'bidding' } as unknown as GameState), '');
  const solved = { format: 'who-am-i', phase: 'solved', lastResult: { winner: 'creator', cards: { creator: item('Thor') } } } as unknown as GameState;
  assert.equal(settledOn(solved), 'Thor');
  assert.equal(settledOn({ ...solved, lastResult: { winner: 'cohost', cards: { cohost: item('Hulk') } } } as unknown as GameState), '');
  assert.equal(settledOn({ ...solved, phase: 'asking' } as unknown as GameState), '');
  assert.equal(settledOn(undefined), '');
});

test('with no game on it is told it is half of the conversation, not that it reacts to whatever comes', () => {
  assert.match(DEFAULT_SETUP, /^No game is running\. You are half of this conversation, not its audience: answer what they bring up and ask about it, and when it goes quiet bring something up yourself/);
  assert.doesNotMatch(DEFAULT_SETUP, /react to whatever|bid|Take it|playing a game together/);
});
