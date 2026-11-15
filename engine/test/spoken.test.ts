import assert from 'node:assert/strict';
import { test } from 'node:test';
import { numberInWords, readSpokenMove } from '../src/game/spoken.js';

const bid = (amount: number) => ({ kind: 'bid', amount, sure: true });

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
  for (const line of ['Okay, pass.', 'Nah, pass on that.', 'fase', 'You go.', 'Alright, buddy. Just go.', 'I pass, you can have him.', "Nah, I'm out.", "Fine, he's all yours.", 'Too rich for me.']) {
    assert.deepEqual(readSpokenMove(line), { kind: 'let-go' }, line);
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
