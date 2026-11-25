import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cohostGivesUp, numberInWords, readCohostBid, readSpokenMove, saysYouGotIt, weighsABid, wrongHandoverPrice } from '../src/game/spoken.js';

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

// Money said in passing. In fifteen reference auction Shorts a sum is said outside a bid about 3.5 times
// each ("I have $7 left." "I would've went up to like nine for that!"); the cohost was told never to say
// a number but its bid, because a number it says is read as a bid and the board has to match what was
// heard. These are the 54 sentences of the audit of 2026-11-25: what it has left, what they spent, what
// it would have paid, a bid weighed out loud, and the real bids and give-ups that must still read. A
// third entry is how a sentence still reads when it is talk that starts on its number: the cohost's
// rule is that a sum in passing never does, so those are left as the bids they sound like.
const MONEY_TABLE: [sentence: string, is: string, stillReads?: string][] = [
  // what it has left
  ["I've got seven left.", 'talk'],
  ['I have seven dollars left.', 'talk'],
  ['I got seven left.', 'talk'],
  ['Seven left.', 'talk'],
  ['Seven left, so no.', 'talk'],
  ['Seven dollars left, and it is mine.', 'talk'],
  ['I only have four.', 'talk'],
  ["I'm down to four.", 'talk'],
  ['Down to my last three bucks.', 'talk'],
  ["Six is all I've got.", 'talk'],
  ["I can't beat that.", 'talk'],
  ["I've got six.", 'talk'],
  ['Four, and that is all I have.', 'talk', 'bid 4'],
  ["Seven dollars, that's all I've got.", 'talk', 'bid 7'],
  ["I'm at seven left.", 'talk'],
  ['You have four dollars left, pal.', 'talk'],
  ["You're out of money.", 'talk'],
  // what they spent
  ['You paid eight for that.', 'talk'],
  ['You already spent eight on rice.', 'talk'],
  ['You spent six on a dog.', 'talk'],
  // (The second sentence gives the thing up, and that is what it is.)
  ['Eight for that? Take it.', 'give-up'],
  ['Six bucks for a dog.', 'talk', 'bid 6'],
  ['Six for a dog.', 'talk'],
  ['Six dollars on a dog and nothing to feed him.', 'talk', 'bid 6'],
  // what it would have paid
  ["I would've gone to nine.", 'talk'],
  ['I would have gone to nine for that.', 'talk'],
  ["I'd have paid nine.", 'talk'],
  ['I was going to nine on that.', 'talk'],
  ['Nine was my limit.', 'talk'],
  ['I was trying to get you to go eight.', 'talk'],
  ['I was trying to get you to eight.', 'talk'],
  // weighing a bid out loud
  ["If I go eight that's my whole board.", 'talk'],
  ['If I go eight I am broke.', 'talk'],
  ['Do I go five here.', 'talk'],
  ['Should I go five?', 'talk'],
  ['Is it worth six.', 'talk'],
  ["I don't know if I can spend four.", 'talk'],
  ["I'd go six, maybe.", 'talk'],
  ['Six is a lot for that.', 'talk'],
  ['Twenty bucks and nothing to show for it.', 'talk', 'bid 20'],
  // real bids, which must still read as bids
  ['Six.', 'bid 6'],
  ["I'll go six.", 'bid 6'],
  ['Six bucks.', 'bid 6'],
  ['Six, try me.', 'bid 6'],
  ["Nine, I'm not dying of smallpox.", 'bid 9'],
  ['Two dollars and I am cooking.', 'bid 2'],
  ["I'm going six.", 'bid 6'],
  ['Make it seven.', 'bid 7'],
  ['Five? Six.', 'bid 6'],
  ["Seven, and that's my last dollar.", 'bid 7'],
  // giving up, with and without the price
  ['Take it.', 'give-up'],
  ['Take it for five.', 'give-up'],
  ['You can have it for four.', 'give-up'],
  ["Take it for five. I don't need it.", 'give-up'],
];
/** A line read the way the engine reads the cohost's: a sentence at a time, each a bid, a give-up or talk. */
const readAsCohost = (line: string): string => {
  const each = line.split(/(?<=[.!?])\s+/).map((part) => {
    const amount = readCohostBid(part);
    return amount !== null ? `bid ${amount}` : cohostGivesUp(part) ? 'give-up' : 'talk';
  });
  const moves = [...new Set(each.filter((one) => one !== 'talk'))];
  return moves.length ? moves.join(' + ') : 'talk';
};

test('money said in passing is talk, sentence shape by sentence shape, and every real bid and give-up still reads', () => {
  assert.equal(MONEY_TABLE.length, 54);
  const misread: string[] = [];
  for (const [sentence, is, stillReads] of MONEY_TABLE) {
    const got = readAsCohost(sentence);
    if (got === is) continue;
    misread.push(sentence);
    // The only ones let through: talk that starts on its number, read as the bid it sounds like.
    assert.equal(got, stillReads, `"${sentence}" read as ${got}, and is ${is}`);
    assert.match(sentence, /^(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty)\b/i, sentence);
  }
  assert.ok(misread.length <= 5, `${misread.length} misread: ${misread.join(' | ')}`);
});

test('the sums the cues now ask for read as talk, and a bid with a sum riding on it is still the bid', () => {
  // As a live voice service writes them down, with digits.
  for (const line of ['I have $7 left.', "I've got $5.", 'You paid $8 for that.', 'I would have gone to $9.', '$4 left.', 'You have $4 left, pal.']) assert.equal(readAsCohost(line), 'talk', line);
  // What the producer's money clauses, the weighing and the looking back come out as.
  for (const line of ["I'm down to five.", 'I only have five left.', "You've got four left.", "You're down to four.", 'I spent nine on that.', 'I had nine on that.', 'You would have to go six.', 'Do I really go six for that.', 'Is it worth five to me.', "I've got four left, so no.", 'Seven left and one more thing to buy.', 'Wait, should I go six here.', 'So if I go seven I have three left.']) {
    assert.equal(readAsCohost(line), 'talk', line);
  }
  // A bid is a bid whatever rides on it: the number first, or after "I'll go".
  const bids: [string, number][] = [
    ['Four, just making you pay.', 4],
    ["Six, you're only running me up.", 6],
    ["I'll go four, only to make you pay.", 4],
    ["Six, and I've got ten left.", 6],
    ["I'll go six, I've got ten left.", 6],
    ["If I have to, I'll go eight.", 8],
    ['One dollar.', 1],
    ['A dollar.', 1],
    ["I'll go three bucks.", 3],
  ];
  for (const [line, amount] of bids) assert.equal(readCohostBid(line), amount, line);
  // And giving up with the price in it, the way the cue now names it.
  for (const line of ['Take it for three.', 'Take it for five, I am saving up.', 'Take him for six.']) assert.equal(readAsCohost(line), 'give-up', line);
});

test('the lines a sale asks the cohost for read as talk: what it cannot afford, what it would have gone to, what it is stuck with', () => {
  // (2026-11-25: asked to say it cannot beat a bid, "start with I and put your money after have or
  // got", and how high it would have gone, "the number comes after gone to". Neither may move the board.)
  const lines = [
    'I only have twenty.',
    "I've only got four.",
    "I can't beat that, I've got four.",
    "I've got four. Can't beat it.",
    'I have four, you win.',
    "I've got twenty too.",
    "I'd have gone to nine.",
    'I would have gone to nine for that.',
    "I would've gone to nine, easy.",
    'I never wanted it.',
    'I was only making you pay.',
    'I got stuck with it.',
    'I paid too much.',
    'You ran me up.',
  ];
  for (const line of lines) {
    assert.equal(readCohostBid(line), null, line);
    assert.equal(cohostGivesUp(line), false, line);
  }
});

test('a bid weighed out loud, and what is said while they think, read as talk; the answer that follows is still the bid', () => {
  // (2026-11-25: asked to think out loud when the price is close, in a line that starts "Do I", "Is it"
  // or "If I"; and, while they think about its bid, to say what it would cost them now, starting with
  // "You". Neither may move the board. "If I go eight that's my whole board." used to read as eight.)
  const weighed = [
    'Do I go eight for this?',
    'Do I really go thirteen for a generator.',
    'Do I have eight to spend on this.',
    'Is it worth eight?',
    'Is it worth eight dollars to me.',
    'Is it eight or nothing.',
    'If I go eight I am broke.',
    "If I go eight, that's my whole board.",
    'Hold on. If I pay eight, what is left?',
    'Should I go nine here?',
    "I don't know if it's worth eight.",
    'What else is still coming?',
  ];
  for (const line of weighed) {
    assert.equal(readCohostBid(line), null, line);
    assert.equal(cohostGivesUp(line), false, line);
  }
  for (const line of ['Do I go eight for this?', 'Is it worth eight dollars to me.', 'If I go eight I am broke.', 'Should I go nine here?']) assert.equal(weighsABid(line), true, line);
  for (const line of ['Eight.', "I'll go eight.", 'You scared?', 'What else is still coming?', 'Take it.', "If I have to, I'll go eight."]) assert.equal(weighsABid(line), false, line);
  // The weighing that ends in the bid itself is the bid, and so is the answer asked for next.
  assert.equal(readCohostBid("If I have to, I'll go eight."), 8);
  assert.equal(readCohostBid('Thirteen.'), 13);
  // What it would cost them now, and the other things said while they think.
  const company = [
    "You'd need seven now.",
    'You need seven to take it.',
    'You would have to go seven.',
    "You're looking at seven, minimum.",
    'It costs you seven now.',
    'You could buy two generators with that.',
    'What are you thinking?',
    'I want this one bad.',
    'I am putting it by the door.',
    "I'll pay you a dollar to take it.",
    'A dollar says you take it.',
  ];
  for (const line of company) {
    assert.equal(readCohostBid(line), null, line);
    assert.equal(cohostGivesUp(line), false, line);
  }
});

test('with the category a secret, zero opens a thing, from either of them, and nowhere else', () => {
  // The creator's opening of zero, read only where the game says one can be made (a secret category,
  // no bid yet). In the muted drafts 18 of 64 openers are zero. (2026-11-25)
  const zero = { kind: 'bid', amount: 0, sure: true };
  for (const line of ['Zero.', 'Zero dollars.', "I'll go zero.", "I'll start at zero.", "I'll take it for nothing.", 'For free.', 'Mine for nothing.', 'Okay, zero.']) {
    assert.deepEqual(readSpokenMove(line, { zeroOpens: true }), zero, line);
    assert.equal(readSpokenMove(line), null, `${line} (no zero where the game does not allow one)`);
  }
  // Not a question, a refusal, a sum said about something, or a zero taken back for another number.
  for (const line of ['Nothing.', "I wouldn't take it for free.", 'Would you take it for nothing?', 'Zero chance.', 'I have zero idea what that is.', "That's worth nothing.", 'Zero. Actually two.']) {
    const move = readSpokenMove(line, { zeroOpens: true });
    assert.ok(!(move?.kind === 'bid' && move.amount === 0), line);
  }
  // A number above zero is the bid it always was, and a give-up is still a give-up.
  assert.deepEqual(readSpokenMove('Three.', { zeroOpens: true }), bid(3));
  assert.deepEqual(readSpokenMove('You can have it for nothing.', { zeroOpens: true }), { kind: 'let-go' });
  // The cohost's opening of zero, and the bid shapes the mystery draft asks of it, read only there.
  for (const [line, amount] of [['Zero.', 0], ["I'll start at zero.", 0], ['Zero, I guess.', 0], ["I'll go four, I don't know what it is.", 4], ['Two and I have no idea what this is.', 2], ['Four, no idea what it is for.', 4], ['Nine, nine.', 9]] as const) {
    assert.equal(readCohostBid(line, true), amount, line);
  }
  for (const line of ['Zero.', "I'll start at zero.", "I'll go four, I don't know what it is."]) assert.equal(readCohostBid(line), null, `${line} (build-off)`);
  for (const line of ['Zero chance.', 'Zero interest in that.', 'Is it zero?', 'I have no idea what it is for.', 'You got it.']) assert.equal(readCohostBid(line, true), null, line);
});

test('with the category a secret, "You got it." gives a thing up, in the narrow shapes that mean it', () => {
  // 31 of 55 give-ups in the muted drafts. As plain words it is also praise, hence only there.
  for (const line of ['You got it.', 'You got it, I have no idea what that is.', 'Fine, you got it.', 'You got it, man.', 'No clue what that is, you got it.', 'You got that one.']) {
    assert.equal(cohostGivesUp(line, true), true, line);
    assert.equal(cohostGivesUp(line), false, `${line} (build-off)`);
  }
  for (const line of ['You got it wrong.', 'You got it for a steal.', 'You got it?', 'Yeah you got it cheap.']) assert.equal(cohostGivesUp(line, true), false, line);
  // From the creator: the words with no number in the line, not a question and not the opposite.
  for (const line of ['You got it.', 'Alright, you got it.', "You got it. I don't even know what that is."]) assert.equal(saysYouGotIt(line), true, line);
  for (const line of ['You got it for two.', 'You got it wrong.', 'No way you got it.', 'You got it?', 'I got it.', 'You got it, three.']) assert.equal(saysYouGotIt(line), false, line);
});

// (2026-11-25, review A5.) Two give-ups the mystery draft deals words for went unread: the creator heard
// the thing given up and the board did not move. "You got it" with the standing price in it, and "You
// got it" with a doubt after it that has a "wouldn't give" in it.
test('with the category a secret, "You got it for five." and "You got it" with a doubt that says "wouldn\'t give" give the thing up', () => {
  for (const line of ['You got it for five.', 'Fine, you got it for five.', "You got it, I wouldn't give a dollar for that.", "You got it, I'm not giving more for a mystery."]) {
    assert.equal(cohostGivesUp(line, true), true, line);
    assert.equal(readCohostBid(line, true), null, line);
  }
  // The price in it is checked against the standing one, as "Take it for six." is.
  assert.ok(wrongHandoverPrice('You got it for six.', 5, true));
  assert.ok(!wrongHandoverPrice('You got it for five.', 5, true));
  // Still not a question, the opposite, or the words with more hanging straight off them, and in a
  // build-off "You got it" is not a give-up with a price either.
  for (const line of ['You got it for five?', "I'm not letting go, you got it for five.", 'You got it for a steal.', 'You got it wrong, I would never give that up.']) assert.equal(cohostGivesUp(line, true), false, line);
  assert.equal(cohostGivesUp('You got it for five.'), false, 'build-off');
  assert.ok(!wrongHandoverPrice('You got it for six.', 5), 'build-off');
  // The creator's own words are read as they were: their "You got it" is never one with a number in it.
  assert.equal(saysYouGotIt('You got it for two.'), false);
});

// (2026-11-25, review A6.) "Say zero" with more said after the zero is talk, not an opening of zero:
// "I'd say zero people want that." opened the thing at zero, and it could go to them for nothing.
test('with the category a secret, zero opens only where the zero ends what is said, or only money or the thing follows it', () => {
  const zero = { kind: 'bid', amount: 0, sure: true };
  for (const line of ["I'd say zero people want that.", 'Say zero to me again.', "I'd go zero percent on that being food.", 'I bid zero chance this is camping.']) {
    const move = readSpokenMove(line, { zeroOpens: true });
    assert.ok(!(move?.kind === 'bid' && move.amount === 0), line);
  }
  for (const line of ["I'd say zero.", "I'll go zero dollars.", "I'll go zero for it.", "I'll go zero on that.", "I'll go zero, I guess.", 'Zero bucks.', 'I bid zero.']) assert.deepEqual(readSpokenMove(line, { zeroOpens: true }), zero, line);
});

test('"I\'m good" in front of a give-up still gives the thing up; alone it does not', () => {
  for (const line of ["I'm good, you can have it.", "I'm good, take it.", "I'm good, you can have the tub."]) assert.equal(cohostGivesUp(line), true, line);
  assert.equal(cohostGivesUp("I'm good."), false);
  assert.equal(cohostGivesUp("I'm good at this."), false);
});

// (2026-11-25: an opener of the build-off now and then has a word on the thing first, then "I'll go" and
// the number. Said as two sentences each is read on its own; said as one, a take with a "not" in it
// would have kept the bid that closes it off the board.)
test('a word on the thing and then the bid in so many words is the bid, whatever the word was', () => {
  for (const [line, amount] of [
    ["Eh, not my thing, I'll go two.", 2],
    ["Don't really need it, I'll go one dollar.", 1],
    ["Love a dog, I'll go three.", 3],
    ['Big. ', null],
    ["I'll go two.", 2],
    ['Not bothered, so I\'ll go two bucks.', 2],
  ] as const) {
    assert.equal(readCohostBid(line), amount, line);
    assert.equal(cohostGivesUp(line), false, line);
  }
  // Still talk: a question, a bid weighed out loud, a number that is not the bid in so many words.
  for (const line of ["Not sure, I'll go two?", "I don't know if I'd go two.", "I can't beat that, I've got four.", "I'll go four, I don't know what it is."]) assert.equal(readCohostBid(line), null, line);
});

// (2026-11-25, rank 28 of the judged test games: in the mystery draft about one give-up in four now
// throws their number back as a question first, "Seven? You got it.", as the muted drafts' hosts do. As
// two sentences the number is a question and no bid; written down as one, with its question mark or a
// comma, it was read as a bid of their own number, and the give-up after it was never taken.)
test('with the category a secret, their number said back before a give-up is the give-up, not a bid; in a build-off nothing changes', () => {
  for (const line of ['Seven? You got it.', 'Seven, you got it.', 'Seven? You can have it.', 'Okay, seven? Take it.', '7, you can have it, I have no idea what it is.']) {
    assert.equal(readCohostBid(line, true), null, line);
    assert.equal(cohostGivesUp(line, true), true, line);
  }
  assert.equal(readCohostBid('Seven?', true), null);
  assert.equal(cohostGivesUp('Seven?', true), false);
  // Still a bid: the number with a doubt riding on it, or a give-up it does not make.
  assert.equal(readCohostBid('Seven, no idea what it is.', true), 7);
  assert.equal(readCohostBid("Seven, I'm not letting you have it.", true), 7);
  assert.equal(cohostGivesUp('Seven, take it or leave it.', true), false);
  // In a build-off, as before.
  assert.equal(readCohostBid('Seven, take it.'), 7);
  assert.equal(cohostGivesUp('Seven? Take it.'), false);
});
