import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cohostGivesUp, numberInWords, readCohostBid, readSpokenMove, wrongHandoverPrice } from '../src/game/spoken.js';

const bid = (amount: number) => ({ kind: 'bid', amount, sure: true });

test('only a handover quotes the selling price, including a named item and a changed price in a second clause', () => {
  for (const line of ['Fine, take him for $6.', "It's all yours for six.", 'I guess you can have the lift mechanic for six.', 'I pass. Yours for six.', 'Take it for five, take it for six.']) {
    assert.ok(wrongHandoverPrice(line, 5), line);
    assert.ok(cohostGivesUp(line.split('. ').at(-1)!), line);
    assert.equal(readCohostBid(line), null, line);
  }
  for (const line of ['Take it for five.', 'Take it, I still have six dollars.', "I'll take it for six.", 'Can you take it for six?', 'Take it for six minutes.']) {
    assert.ok(!wrongHandoverPrice(line, 5), line);
  }
});

test('plain bids are read and trusted', () => {
  const lines: [string, number][] = [
    ["I'll bid twenty-five.", 25],
    ['Okay, thirty.', 30],
    ['Forty five dollars!', 45],
    ["I'll go 12", 12],
    ['Fine, $60.', 60],
    ['Make it a hundred.', 100],
    ["I'll take him for fourteen.", 14],
    ['I take him for 14$', 14],
    ["Yeah I'll take her for $22", 22],
    ['Fourteen for him.', 14],
    ["I'm at thirty.", 30],
    ['Nah. Twenty.', 20],
    ['Uh, 1 dollar. 2 dollars.', 2],
    ['drei', 3],
    ['nein', 9],
    ['Okay. Cinco.', 5],
    ['Hmm. Okay. Six.', 6],
  ];
  for (const [line, amount] of lines) assert.deepEqual(readSpokenMove(line), bid(amount), line);
});

test('the last amount in a line is the bid', () => {
  assert.deepEqual(readSpokenMove("I'll bid ten. No wait, raise it to fifteen."), bid(15));
});

test('talk that mentions money is never trusted as a bid', () => {
  const lines = [
    'You only have twenty dollars left.',
    "He's not worth fifteen bucks.",
    "I'm not paying twenty for that.",
    'Why would you pay forty for him?',
    'You bid twenty on a guy with a bow?',
    'I have like sixty dollars.',
    'That cost you thirty bucks, idiot.',
    'I would go twenty if he could fly.',
    'Should I go thirty?',
    "I wouldn't take him for five.",
  ];
  for (const line of lines) {
    const move = readSpokenMove(line);
    assert.ok(move === null || (move.kind === 'bid' && !move.sure), `"${line}" was trusted as ${JSON.stringify(move)}`);
  }
});

test('lines with no move in them', () => {
  for (const line of ['Hawkeye is not worth fifty of anything.', 'He has like three movies.', 'That was a great pass in the game last night.', "I'd take it then.", 'Oh come on.']) {
    const move = readSpokenMove(line);
    assert.ok(move === null || (move.kind === 'bid' && !move.sure), `"${line}" was read as ${JSON.stringify(move)}`);
  }
});

test('giving an item up', () => {
  for (const line of ['Okay, pass.', 'Nah, pass on that.', 'fase', 'I pass, you can have him.', "Nah, I'm out.", "Fine, he's all yours.", 'Too rich for me.', 'All right, I have to pass, I guess.', "I think I'll pass.", "You can keep it, I don't want it.", "I don't want it, you can have it.", 'Go ahead, take it.']) {
    assert.deepEqual(readSpokenMove(line), { kind: 'let-go' }, line);
  }
});

test('telling the other one to go first hands over the opening, not the item', () => {
  for (const line of ['You go.', 'Alright, buddy. Just go.', 'Go ahead.', 'Your turn.', 'You go first.', 'Nah, you start.']) {
    assert.deepEqual(readSpokenMove(line), { kind: 'let-go', opening: true }, line);
  }
  // Inside a longer sentence the same words are talk.
  for (const line of ['Go ahead, tell me how a hot tub helps.', 'Go ahead and explain that.', 'Your turn to explain yourself.']) {
    assert.equal(readSpokenMove(line), null, line);
  }
});

test('the opposite of a pass, said with the same words, is not a pass', () => {
  // With the cohost's bid standing, each of these used to sell the item to it.
  for (const line of [
    "I'm not letting you have it.",
    "I won't let you take it.",
    'No way you can have it.',
    "I'm not passing on that.",
    'I will never pass on a doctor.',
    "You can't have it.",
    'It is not yours yet.',
    'Should I pass?',
    'You think I will pass?',
    'If I pass you get it for nothing.',
    "I'm not out yet.",
    'I am done with you.',
    "I'm out of patience with you.",
  ]) {
    const move = readSpokenMove(line);
    assert.ok(move === null || move.kind !== 'let-go', `"${line}" was read as ${JSON.stringify(move)}`);
  }
});

test('a short bid the transcriber wrote down wrong is still the bid', () => {
  for (const [line, amount] of [['bed 5', 5], ['a bed 3', 3], ['A bit 3.', 3], ['Avid 5', 5], ['Hago five.', 5], ['I go for.', 4], ['bid 7', 7]] as const) {
    assert.deepEqual(readSpokenMove(line), { kind: 'bid', amount, sure: true }, line);
  }
});

test('numbers in words read back as the same number', () => {
  assert.equal(numberInWords(25), 'twenty-five');
  assert.equal(numberInWords(14), 'fourteen');
  assert.equal(numberInWords(100), 'one hundred');
  assert.equal(numberInWords(140), 'one hundred forty');
  for (let n = 1; n <= 200; n++) assert.deepEqual(readSpokenMove(`${numberInWords(n)}!`), bid(n), String(n));
});

test('handing an item over is giving it up, even with the price in it', () => {
  for (const line of ['Take it.', 'Take it for six.', 'Fine, take it for eight.', 'Nah, you can have it for 5.', 'Just take him.', 'Take it then.', 'Okay. Take it for twelve dollars.']) {
    assert.deepEqual(readSpokenMove(line), { kind: 'let-go' }, line);
  }
  // Taking it yourself is still a bid.
  assert.deepEqual(readSpokenMove("I'll take it for six."), { kind: 'bid', amount: 6, sure: true });
  assert.deepEqual(readSpokenMove("I'll take him for 14"), { kind: 'bid', amount: 14, sure: true });
});

test('a short bid the transcriber misheard is still a bid', () => {
  // As written down in a real session for "I bid three", "I bid five", "I'll go four", "I'll go five".
  const lines: [string, number][] = [['a bed 3', 3], ['A bit 3.', 3], ['Avid 5', 5], ['I go for.', 4], ['Hago five.', 5], ['I bet $1.', 1]];
  for (const [line, amount] of lines) assert.deepEqual(readSpokenMove(line), { kind: 'bid', amount, sure: true }, line);
  // Inside a longer sentence the same words are only words.
  const talk = readSpokenMove('He made a bed for the three of us.');
  assert.ok(!talk || talk.kind !== 'bid' || !talk.sure);
});

test('the cohost\'s own bids are read in the shapes it is asked to say them in', () => {
  // Real lines that were bids, and the rules' own example. One in ten of these went unread.
  const bids: [string, number][] = [
    ['Six.', 6], ['Six dollars.', 6], ['Six, try me.', 6], ['Three, just to spite you.', 3], ['Two dollars and I\'m cooking.', 2], ['Two dollars for power.', 2],
    ['I\'m going six.', 6], ['I\'ll go six, I would die without Wi-Fi.', 6], ['I\'ll do six.', 6], ['Six then.', 6], ['Six it is.', 6], ['Ooh, four.', 4], ['Make it seven.', 7], ['Six, final offer.', 6],
  ];
  for (const [line, amount] of bids) assert.equal(readCohostBid(line), amount, line);
  // Talk with a number in it, their number asked back, and a refusal are not bids.
  for (const line of ['Five?', 'Three doesn\'t beat eight.', 'Two words.', 'One thing, trash.', 'Ten out of ten.', 'You paid nine dollars for that.', 'I\'m not going six.', 'Going once, going twice.', 'I need one more big hitter.']) {
    assert.equal(readCohostBid(line), null, line);
  }
});

test('the cohost gives an item up in so many words, and a taunt built on the same words is not that', () => {
  for (const line of ['Take it.', 'Take it for six.', 'Fine, take it for eight.', 'You can have him.', 'Nah, I\'m out.', 'It\'s all yours.', 'Too rich for me.', 'Take it then.']) assert.ok(cohostGivesUp(line), line);
  for (const line of ['Have it your way.', 'Take that!', 'Keep it coming.', 'Take it or leave it.', 'Keep that energy.', 'You can have it when I am done with it.', 'Take it easy.', 'I\'ll take it for six.', 'Should I take it?', 'I\'m not letting you have it.']) {
    assert.ok(!cohostGivesUp(line), line);
  }
});

test('moves said in the first real games with spoken bids, and not taken then', () => {
  // The price in the hand-over read as a possible bid, and the item sat unsold for 35 seconds.
  assert.deepEqual(readSpokenMove("Yeah, you can. I'll pass. You can have Wi-Fi for five."), { kind: 'let-go' });
  assert.deepEqual(readSpokenMove("I'll pass. That is worth five at most."), { kind: 'let-go' });
  // A pass taken back by a clear bid after it is still a bid.
  assert.deepEqual(readSpokenMove("I'll pass. No wait, I bid six."), { kind: 'bid', amount: 6, sure: true });
  // The cohost giving up with something riding on it.
  for (const line of ['Take it, have fun.', 'Take it and choke on it.', 'Fine, take it, I hope it breaks.', 'Keep it, I never wanted it.']) assert.ok(cohostGivesUp(line), line);
  for (const line of ['Take it or leave it.', 'Take it from me, that is trash.', 'Take it easy, pal.', 'Have it your way, then.']) assert.ok(!cohostGivesUp(line), line);
});

test('what the skeptics found in the first fixes', () => {
  // A fight on the same words is not a hand-over.
  for (const line of ['Take it, or I will.', 'Take it - I dare you.', 'Take it, but you will regret it.', 'Take it, if you can.']) assert.ok(!cohostGivesUp(line), line);
  // The pass as the service wrote it, with the price being conceded behind it.
  assert.deepEqual(readSpokenMove("Yeah, you can I'll pass. You can have Wi-Fi for five. That's nuts."), { kind: 'let-go' });
  // "The next one" is not a dollar.
  assert.equal(readSpokenMove("All right, let's have the next one. You're making no sense."), null);
  assert.equal(readSpokenMove('I want that one.'), null);
  assert.deepEqual(readSpokenMove('I bid one.'), { kind: 'bid', amount: 1, sure: true });
});

test('seen in the replay of the fixed build', () => {
  assert.equal(readCohostBid("Nine, I'm not dying of smallpox."), 9);
  assert.equal(readCohostBid("Six dollars, you can't have him."), 6);
  assert.equal(readCohostBid('Five, for that?'), null);
  assert.deepEqual(readSpokenMove('Five, five, five.'), { kind: 'bid', amount: 5, sure: true });
});

test('asking for the thing at a price is a bid', () => {
  // Said to a cohost that had bid one, the first of these went unread until it was said again as "I bid $2".
  assert.deepEqual(readSpokenMove('Alright, give it to me for two.'), { kind: 'bid', amount: 2, sure: true });
  assert.deepEqual(readSpokenMove("The producer's not giving it to me. I'm saying two."), { kind: 'bid', amount: 2, sure: true });
  assert.deepEqual(readSpokenMove('Mine for four.'), { kind: 'bid', amount: 4, sure: true });
  assert.deepEqual(readSpokenMove('I guess I open at one.'), { kind: 'bid', amount: 1, sure: true });
  // Handing it over, and talk about someone else, are still not bids.
  assert.deepEqual(readSpokenMove('You can have it for two.'), { kind: 'let-go' });
  assert.equal(readSpokenMove('Give it to him for two.'), null);
  assert.equal(readSpokenMove("You're saying two?"), null);
});
