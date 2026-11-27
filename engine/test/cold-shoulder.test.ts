import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AI_TEASED, BEAT_MS, caughtAt, caughtCue, createColdShoulder, isDig, PILED_ON, REVERSAL_CHANCE, reversalAllowed, SHOT_REVERSED, SHOT_TAKEN, shotNote, teasedAsAI } from '../src/cohost/dig.js';
import { news } from '../src/game/deck-writer.js';
import { parseTrends, trendFor, trendNotes } from '../src/trends.js';

test('a shot at the cohost itself is told from talk about the game', () => {
  for (const shot of ["You're trash at this.", 'Shut up.', 'Oh shut the hell up', 'Nobody asked you.', "You don't know what you're talking about", 'Bro you suck', "You're so annoying", 'You have no taste', "I'll mute you"])
    assert.equal(isDig(shot), true, shot);
  for (const talk of ['Your lineup stinks.', 'That was a terrible pick.', 'Seven.', "I'll go five. You overpaid.", 'That movie is trash.', "You're winning, I hate it.", 'You are so lucky.', "You're trash, just kidding, love you", 'Who asked for pretzels?', 'I made a mistake', 'Next one.', 'Shut it down.'])
    assert.equal(isDig(talk), false, talk);
});

test('teased about being an AI is not a shot: it is left to the cohost to tease back or laugh at itself', async () => {
  // (Each of the first four was a shot until 2026-11-25 and got the roast. The creator's decision: being
  // told it is just an AI, that he built it, that he could switch it off or that it cannot eat is teasing
  // between friends.)
  for (const tease of ["You're just a program.", 'You are just an AI', 'I built you, remember?', "I'll unplug you", "You can't even eat.", 'You work for me. I coded you.', "You don't even have a body.", 'Okay, clanker.', "You're not even real.", "You're a robot.", "You're such a bot."]) {
    assert.equal(isDig(tease), false, tease);
    assert.equal(teasedAsAI(tease), true, tease);
  }
  // A real insult in the same breath is still the shot it was.
  for (const shot of ["You're just a stupid program.", 'Shut up, I built you.', 'Shut it, clanker.', "You're a stupid robot."]) {
    assert.equal(isDig(shot), true, shot);
    assert.equal(teasedAsAI(shot), false, shot);
  }
  for (const talk of ['That robot is the best one.', 'I made it to the end.', 'Seven.', 'You ate that one.']) assert.equal(teasedAsAI(talk), false, talk);
  // The tease has to be all that is aimed at it: an insult the shot patterns do not know, said with the
  // tease, leaves the quick judge's verdict standing. And a tease with friendly words round it is still one.
  // (Review of 2026-11-25: "I built you and you're a disgrace." had lost its SHOT.)
  for (const both of ["I built you and you're a disgrace.", "I made you and you're an embarrassment.", "You're just a program and an idiot.", 'I built you, you absolute muppet.']) assert.equal(teasedAsAI(both), false, both);
  for (const tease of ["You can't even eat, you're missing out.", "Haha, I made you, you're welcome.", 'You work for me, buddy.', "You're a robot, bro.", 'I coded you, I can delete you.']) assert.equal(teasedAsAI(tease), true, tease);
  // Nor when the quick model calls it one: a line long enough is put to it, and it is told as much too.
  const { HEARD_JUDGE, verdictOf } = await import('../src/cohost/laughs.js');
  assert.match(HEARD_JUDGE, /\nSHOT [^\n]*Teasing the listener about being an AI \(just a program, built by the speaker, cannot eat\) is not a shot either\.\n/);
  for (const tease of ["You're just an AI, you can't win.", 'I built you, so I know your tricks.', 'Come on, you are just a toaster with opinions.']) assert.equal(verdictOf('SHOT', tease), 'no', tease);
  for (const shot of ["You're just a stupid program.", 'Shut up, I built you.']) assert.equal(verdictOf('SHOT', shot), 'shot', shot);
  // What else the quick model says of such a line still stands: their own day is a way in.
  assert.equal(verdictOf('LIFE', "I'm having french fries right now. You can't eat."), 'life');
  assert.equal(verdictOf('PUNCHLINE', "You're just a toaster with opinions."), 'punchline');
});

test('one shot gets a beat; a second in a row is piling on, once, with the same short beat (the tease back, 2026-11-27)', () => {
  const shoulder = createColdShoulder();
  const t = 1_000_000;
  assert.equal(shoulder.heard('Nice pick.', t), null);
  assert.deepEqual(shoulder.heard("You're trash.", t), { beat: BEAT_MS, piledOn: false, sure: true });
  // The same sentence heard again a moment later (as it ends, by the service) is the same shot.
  assert.equal(shoulder.heard("You're trash.", t + 900), null);
  assert.deepEqual(shoulder.heard('Shut up.', t + 12_000), { beat: BEAT_MS, piledOn: true, sure: true });
  // Still piling on: a shot again, the lighter answer is not a habit.
  assert.deepEqual(shoulder.heard('You suck.', t + 30_000), { beat: BEAT_MS, piledOn: false, sure: true });
  // Much later, alone: a beat.
  assert.equal(shoulder.heard('Nobody asked you.', t + 600_000)?.beat, BEAT_MS);
  assert.deepEqual(shoulder.heard("You're trash at this.", t + 610_000), { beat: BEAT_MS, piledOn: true, sure: true });
  // Teased about being an AI is not a shot, and starts no count (2026-11-25).
  assert.equal(shoulder.heard("You're just a program.", t + 900_000), null);
});

test("this week's topics are read from the search model's reply, and what is not a game is dropped", () => {
  const names = ['GTA III', 'Vice City', 'San Andreas', 'GTA IV', 'GTA V', 'GTA VI'];
  const reply = `Here you go:\n${JSON.stringify({
    trends: [
      { topic: 'GTA 6 is out', what: 'Rockstar released Grand Theft Auto VI on November 19, 2026.', argued: 'Whether it beats San Andreas.', things: [...names, 'GTA V'] },
      { topic: 'Actor on trial', what: 'A famous actor was sentenced this week.', argued: 'x', things: names },
      { topic: 'Thin one', what: 'Something happened.', argued: 'x', things: ['A', 'B'] },
      { topic: 'gta 6 is out', what: 'Again.', argued: 'x', things: names },
    ],
  })}`;
  const trends = parseTrends(reply);
  assert.deepEqual(trends.map((t) => t.topic), ['GTA 6 is out']);
  assert.equal(trends[0]!.things.length, 6); // the repeated name is one name
  assert.deepEqual(parseTrends('no json here'), []);
  assert.equal(trendFor(trends, 'gta 6')?.topic, 'GTA 6 is out');
  assert.equal(trendFor(trends, 'the Oscars'), undefined);
  assert.equal(trendFor(trends, ''), undefined);
  // The deck writer is told what is new, and only when there is something to tell.
  assert.match(news(trendNotes(trends[0]!)), /GTA VI/);
  assert.equal(news(undefined), '');
});

test('the new thing a game of this week is about is always dealt, and late in a ranking', async () => {
  const { withMust } = await import('../src/game/blind-auction.js');
  const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => ({ id }));
  for (let i = 0; i < 30; i++) {
    const dealt = withMust(list, 4, ['g']);
    assert.equal(dealt.length, 4);
    assert.ok(dealt.some((item) => item.id === 'g'));
    const late = withMust(list, 5, ['a'], true).map((item) => item.id);
    assert.ok(late.indexOf('a') >= 3, late.join());
    assert.equal(new Set(late).size, 5);
  }
  assert.deepEqual(withMust(list, 3).map((item) => item.id), ['a', 'b', 'c']);
});

test('a laugh the voice writes down as a stage direction is not passed on as words', async () => {
  const { withoutDirections } = await import('../src/live/socket.js');
  const whole = (pieces: string[]) => {
    const state = { depth: 0 };
    return pieces.map((piece) => withoutDirections(piece, state)).join('').replace(/\s+/g, ' ').trim();
  };
  assert.equal(whole(['*(wheezing, breathless laugh)* …that bird would win.']), 'that bird would win.');
  assert.equal(whole(['*(short, bre', 'athy laugh)* Seven bucks ', 'for a bald spot!']), 'Seven bucks for a bald spot!');
  assert.equal(whole(['[laughing] What a steal, bro!']), 'What a steal, bro!');
  assert.equal(whole(['Five. I need that one.']), 'Five. I need that one.');
});

test('a shot only the quick model saw holds nothing, and is piling on only after one there was no doubt about', () => {
  const shoulder = createColdShoulder();
  const t = 5_000_000;
  // (Until 2026-11-25 it got the beat too: 1.3 s of nothing on lines that were mostly not insults.)
  assert.deepEqual(shoulder.shot(t, false), { beat: 0, piledOn: false, sure: false });
  assert.equal(shoulder.shot(t + 900, false), null); // the same sentence, heard twice
  assert.deepEqual(shoulder.shot(t + 10_000, false), { beat: 0, piledOn: false, sure: false }); // two doubtful ones in a row are not piling on
  assert.deepEqual(shoulder.heard("You're trash.", t + 60_000), { beat: BEAT_MS, piledOn: false, sure: true }); // nor do they make a sure one the second
  assert.deepEqual(shoulder.shot(t + 70_000, false), { beat: 0, piledOn: true, sure: false }); // after a sure one, it is: the tease back, and still no silence
  // A second one the patterns are sure of is piling on, with the same short beat.
  assert.deepEqual(shoulder.heard('Shut up.', t + 80_000), { beat: BEAT_MS, piledOn: true, sure: true });
});

test('which word in its ear a shot gets: the tease back for piling on, the reversal only for a sure shot with no move to carry', () => {
  const sure = { beat: BEAT_MS, piledOn: false, sure: true };
  const judged = { beat: 0, piledOn: false, sure: false };
  // Rare: one sure shot in ten at most, since 2026-11-25 (it was one in four). A real insult still gets the roast.
  assert.equal(REVERSAL_CHANCE, 0.1);
  assert.deepEqual(shotNote(sure, true, 0.05), { note: SHOT_REVERSED, reversed: true });
  assert.deepEqual(shotNote(sure, true, REVERSAL_CHANCE), { note: SHOT_TAKEN, reversed: false });
  assert.deepEqual(shotNote(sure, true, 0.2), { note: SHOT_TAKEN, reversed: false });
  // Not when its next line has a bid in it, or it has had its one for the session.
  assert.deepEqual(shotNote(sure, false, 0), { note: SHOT_TAKEN, reversed: false });
  // Never on the quick model's word alone: on a fair complaint it would be sulking at being corrected.
  assert.deepEqual(shotNote(judged, true, 0), { note: SHOT_TAKEN, reversed: false });
  assert.deepEqual(shotNote({ beat: BEAT_MS, piledOn: true, sure: true }, true, 0), { note: PILED_ON, reversed: false });
  assert.deepEqual(shotNote({ beat: 0, piledOn: true, sure: false }, true, 0), { note: PILED_ON, reversed: false });
  // After the reversal it is itself again, and loud is not its usual self (2026-11-25).
  assert.match(SHOT_REVERSED, /Your line after that is your usual self again\./);
  assert.doesNotMatch(SHOT_REVERSED, /loud/);
});

test('the reversal never answers the first sure insult of a session, and comes once at most (second judging of 2026-11-25)', () => {
  // It came in two scripted build-offs of three, each game its own session with one sure insult: the
  // creator decided a real insult gets the roast and the reversal is rare, once a session at most.
  assert.equal(reversalAllowed({ roasted: 0, reversed: false }, false), false, 'the first sure insult is roasted');
  assert.equal(reversalAllowed({ roasted: 1, reversed: false }, false), true, 'a later one may get it, by the dice');
  assert.equal(reversalAllowed({ roasted: 3, reversed: true }, false), false, 'once a session');
  assert.equal(reversalAllowed({ roasted: 1, reversed: false }, true), false, 'never with a move to carry');
  // Its hurt thing is described, and none is given to say: the three it was given came back as written
  // ("I thought we were having fun.", "I was just trying, you know.").
  assert.doesNotMatch(SHOT_REVERSED, /trying|friends|nice time|having fun|"/);
  assert.match(SHOT_REVERSED, /one small hurt thing about YOURSELF, quietly and completely straight, in your own words/);
});

test('the roast stands on something true, and is not built out of their own sentence (rank 2 of 2026-11-25, second judging)', () => {
  assert.doesNotMatch(SHOT_TAKEN, /their own sentence|who it is coming from|dumbest thing|"/);
  assert.match(SHOT_TAKEN, /one short line, ten words at most, built on the true thing below if there is one/);
  assert.match(SHOT_TAKEN, /Never a fact that is not on the board/);
  assert.match(SHOT_TAKEN, /If you already hit back, leave it\.$/);
});

test('teases about being an AI it missed are known, and a clause is not read across (rank 3 of 2026-11-25, second judging)', async () => {
  // who-gemini-replay t=315.3 and t=16.4, auction-haiku-scripted t=42.7, mystery-gemini-scripted t=31.5 (without its insult).
  for (const tease of [
    'I can retune you right now. I can do it in five seconds.',
    "No, how can you be an AI that knows everything but can't answer a question correctly?",
    "Bet you can't even breathe without asking your server first.",
    "You're a glorified calculator.",
    "I'll reset you, I swear.",
    'Somebody debug you already.',
  ]) {
    assert.equal(teasedAsAI(tease), true, tease);
    assert.equal(isDig(tease), false, tease);
  }
  // Talk that only looks like one, and the comma it was read across (2026-11-25T21-36-23-210Z t=105.5).
  for (const talk of ["I'll update you on the score later.", 'Let me fix you a plate.', "Bet you're bidding on the Cobra Kai reboot, you sucker.", 'How can you be so sure about that?'])
    assert.equal(teasedAsAI(talk), false, talk);
  // With a real insult in the same breath it is still the shot.
  assert.equal(teasedAsAI("Shut the hell up, Gremlin. You're a glorified calculator and you're trash at this."), false);
  // What it is told: tease back or laugh at itself, nothing about how it works, never the roast, and no line to say.
  assert.match(AI_TEASED, /^That was a tease about you being an AI, between friends\. One line back, friendly: tease them back, or laugh at yourself for it/);
  assert.match(AI_TEASED, /Nothing about how you work inside, and no disclaimer\.$/);
  // (A word named to it is a word it says: not the roast it is not to give, nor a glitch to say every time.)
  assert.doesNotMatch(AI_TEASED, /"|glitch|roast/);
});

test('a catch only the quick model saw is not owned as a slip, and the judge needs a slip named (rank 8 of 2026-11-25, second judging)', async () => {
  const unsure = caughtCue('They hold the bid on Shrek, at $4.', false, false);
  assert.match(unsure, /^They may be pointing at something you got wrong\. If you really did, own it in one short line, laughing at yourself\. If not, one short line back, true to the board\. They hold the bid on Shrek, at \$4\.$/);
  assert.doesNotMatch(unsure, /No defence/);
  // A slip named in so many words is still owned; "and carry on" became "and leave it there" (rank 10:
  // with where the game stands after it, the chain heard it as handing him the turn).
  assert.match(caughtCue('', false), /Own it in one short line, laughing at yourself, and leave it there\. No defence and no comeback\.$/);
  assert.doesNotMatch(caughtCue('', false), /carry on/);
  const { HEARD_JUDGE } = await import('../src/cohost/laughs.js');
  const line = HEARD_JUDGE.split('\n').find((one) => one.startsWith('CAUGHT '))!;
  assert.match(line, /^CAUGHT only if the speaker names a concrete slip of the listener's/);
  assert.match(line, /An insult about how the listener plays \("bidding like that", "you couldn't even\.\.\."\) is SHOT\. A sentence that trails off unfinished is NO\./);
  assert.doesNotMatch(line, /lost in the game|bidding against itself/);
  assert.match(HEARD_JUDGE, /\nSHOT only for a clear personal insult aimed at the listener that is none of the four above\./);
  // Which of the judge's catches are jabs at how it plays: aimed at it, no number, nothing said or asked before.
  const { jabNotCatch } = await import('../src/live/socket.js');
  for (const jab of ["You couldn't even bid on a dog's bone without my help, Gremlin.", "Bidding like that, you'd lose a fight to a toaster, Gremlin."]) assert.equal(jabNotCatch(jab), true, jab);
  for (const catchOf of ['Wait, the Rock, so I was just... um, yeah.', 'Why did you just double bid four dollars?', 'You asked me that two minutes ago.', 'You said the opposite before.', "How can you be an AI that can't even count?"])
    assert.equal(jabNotCatch(catchOf), false, catchOf);
  // A plain correction is a catch, not a shot: these were let through to the roast (review of 2026-11-25).
  for (const correction of ['No, Gremlin, that doctor is mine.', "You're wrong, Gremlin, he's a hero.", "You've got it backwards, the Rock is yours.", "Gremlin, Batman isn't a villain."])
    assert.equal(jabNotCatch(correction), false, correction);
});

test('a joke with no laugh to answer it is played along with, and never rated (rank 7 of 2026-11-25, second judging)', async () => {
  const { JOKE_HEARD } = await import('../src/cohost/laughs.js');
  assert.match(JOKE_HEARD, /^That was a joke of theirs\. Play along in a few words: take it one step further\./);
  assert.match(JOKE_HEARD, /No game point, and never rate it\.$/);
  // Not asked to laugh in words (a voice says "ha ha" as words), and "funny", its graded answer, is not named.
  assert.doesNotMatch(JOKE_HEARD, /laugh|\bha\b|funny|"/i);
});

test('pointing at something the cohost got wrong is caught, not a shot, and the slip is known from the words', () => {
  // The lines it defended or roasted in the real sessions (study of 2026-11-25).
  for (const [line, slip] of [
    ['You already asked that.', 'repeat'],
    ['No, we need to fix your memory here.', 'repeat'],
    ["That's not what I said. I said four.", 'misheard'],
    ['I said four.', 'misheard'],
    ['No, I said four, not five.', 'misheard'],
    ["I think you're lost you don't know how this game works", 'lost'],
    ["I think you're a little busted today.", 'lost'],
    ['You got stuck there for a minute.', 'lost'],
    ["You're bidding against yourself, dude.", 'own-bid'],
    ['You already have the high bid.', 'own-bid'],
    ['What was that noise?', 'noise'],
    ['Hello? Are you there?', 'quiet'],
    ['Why did you go quiet?', 'quiet'],
  ] as const) {
    assert.equal(caughtAt(line), slip, line);
    assert.equal(isDig(line), false, line);
  }
  // A bid, the score, an argument and plain talk are none of these.
  for (const line of ['I bid four.', 'Four.', 'You lost that one.', 'You just said it was useless.', 'Were you there when it came out?', 'That thing makes a funny sound.', 'Say something nice about my lineup.', "You're trash at this.", 'I think I overpaid.', 'You got the bid, fine.'])
    assert.equal(caughtAt(line), null, line);
  // What it is told: own it, where the game truly stands, and the second time that it is a joke by now.
  const once = caughtCue('You hold the bid on a generator, at $6.', false);
  assert.match(once, /^They have caught you getting something wrong\. Own it in one short line/);
  assert.match(once, /No defence and no comeback\. You hold the bid on a generator, at \$6\.$/);
  assert.match(caughtCue('', true), /no comeback\. That is twice: it is a running joke between you now/);
  assert.doesNotMatch(caughtCue('', false), /twice|undefined|  /);
});

test('a recorded laugh is never the one before, not too often, and cut short with a fade', async () => {
  const { createLaughs, LAUGH_EVERY_MS, shortened, verdictOf } = await import('../src/cohost/laughs.js');
  const takes = [Buffer.alloc(4, 1), Buffer.alloc(4, 2), Buffer.alloc(4, 3)];
  const laughs = createLaughs(takes);
  const first = laughs.choose(1000, 0);
  assert.ok(first);
  assert.equal(laughs.choose(2800, 0), first, 'a second sentence superseded the first take before it played');
  const deliveredAt = 4100;
  laughs.played(first, deliveredAt);
  assert.equal(laughs.choose(deliveredAt + LAUGH_EVERY_MS - 1), null);
  const second = laughs.choose(deliveredAt + LAUGH_EVERY_MS, 0);
  assert.ok(second && second !== first);
  assert.equal(createLaughs([]).choose(0), null);
  assert.equal(createLaughs([]).have, false);
  // 24 kHz, 16 bit: a three-second take comes back at the longest a laugh may be, ending in silence.
  const long = Buffer.alloc(24000 * 2 * 3);
  for (let i = 0; i < long.length; i += 2) long.writeInt16LE(10000, i);
  const cut = shortened(long, 1000);
  assert.equal(cut.length, 48000);
  assert.equal(cut.readInt16LE(0), 10000);
  assert.ok(Math.abs(cut.readInt16LE(cut.length - 2)) < 100);
  assert.equal(shortened(Buffer.alloc(100), 1000).length, 100);
  assert.equal(verdictOf('FUNNY'), 'funny');
  assert.equal(verdictOf(' shot.'), 'shot');
  assert.equal(verdictOf('SHOT', 'I think I overpaid, but water is the only thing you need.'), 'no');
  // (Never a shot, and since 2026-11-25 something more: a slip of the cohost's that they caught.)
  assert.equal(verdictOf('SHOT', 'you already asked me that'), 'caught');
  assert.equal(verdictOf('SHOT', 'you rank everything by how loud you sound'), 'shot');
  assert.equal(verdictOf('FUNNY', 'You going to rob a baby now?'), 'funny');
  assert.equal(verdictOf('No'), 'no');
  assert.equal(verdictOf(null), 'no');
});

test("the service's own notes, written down as speech, are not captions", async () => {
  const { withoutNotes } = await import('../src/live/gemini-live.js');
  const leaked = 'Oh, here it is.    \n\n       Context: The reader just read "San Andreas". My locked rank for it is 3.\n       Style Check: Fast, punchy.\n       Draft: Oh, big one.Oh, big one.';
  assert.equal(withoutNotes(leaked, true), 'Oh, here it is. Oh, big one.');
  // As it arrives: nothing after the line break gets out, and what is passed on only ever grows.
  let out = '';
  for (let n = 1; n <= leaked.length; n++) {
    const clean = withoutNotes(leaked.slice(0, n), false);
    if (clean.startsWith(out)) out = clean;
  }
  assert.equal(out.trimEnd(), 'Oh, here it is.');
  assert.equal(withoutNotes('Four. Everybody calls it the best, so no.', false), 'Four. Everybody calls it the best, so no.');
  assert.equal(withoutNotes('One.\nTwo, actually.', true), 'One.\nTwo, actually.');
});

test('a direct personal dig is still recognized', () => {
  assert.equal(isDig('shut it, clanker'), true);
});

test("a boast of the creator's is held, and not every sentence is one", async () => {
  const { boastWords, createBoasts, isBoast } = await import('../src/cohost/chemistry.js');
  for (const line of ["I guarantee it's gonna be better than lasagna.", "This next one is mine.", "You're not getting him, trust me.", "I'm gonna cook you this round.", 'Easy win.  Watch this.']) assert.equal(isBoast(line), true, line);
  for (const line of ['Four dollars.', "I'm putting that at three.", 'Do you guarantee that?', 'He is the best one on the board.']) assert.equal(isBoast(line), false, line);
  // The plain ones he made in real games, which the patterns used to let by (the first was judged a shot at the cohost).
  for (const line of ['What are you talking about? I always beat you at this game. You have not won a single round.', "I always win. You haven't beat me in forever.", 'I win. I win. I completely demolish you.', 'Okay buddy, I win.', "I bet you can't beat that.", 'I swear this one is going number one.'])
    assert.equal(isBoast(line), true, line);
  // A promise about procedure is not one (2026-11-25: "Yeah, I promise. Set aside." was held as a boast),
  // nor a denial about what already happened, nor a game that is only wondered about or already settled.
  for (const line of ['Yeah, I promise. Set aside.', 'I swear I said four.', "I promise I didn't look.", 'I bet.', 'I bet you did.', 'If I win this one we are even.', 'Do I win if I get the doctor?', 'I think I win.', 'Okay, I win that one.'])
    assert.equal(isBoast(line), false, line);
  // Their words come back as the sentence that staked something, eight words of it at the most.
  assert.equal(boastWords('What are you talking about? I always beat you at this game. You have not won a single round.'), 'I always beat you at this game');
  assert.equal(boastWords("I guarantee it's gonna be better than lasagna, and you know it."), "I guarantee it's gonna be better than lasagna");
  assert.equal(boastWords('Come on. My bunker is the one that survives.'), 'My bunker is the one that survives');
  const boasts = createBoasts();
  const held = boasts.heard("I guarantee it's better than lasagna.");
  assert.match(held, /"I guarantee it's better than lasagna"\. Say nothing about it now/);
  // One a game: collecting on every one is a tic, and the one that is held has to be the one collected.
  assert.equal(boasts.heard('This one is mine.'), '');
  assert.equal(boasts.heard('My bunker wins this easily, no question.', true), '');
  // What only the quick model called a boast is held on its word.
  const judged = createBoasts();
  assert.equal(judged.heard('My bunker wins this easily, no question.'), '');
  assert.match(judged.heard('My bunker wins this easily, no question.', true), /"My bunker wins this easily, no question"/);
});

test('what was looked up goes with the items it is about', async () => {
  const { parseLookUp } = await import('../src/trends.js');
  const { withFacts, looked } = await import('../src/game/deck-writer.js');
  const found = parseLookUp('Here: {"news":"It came out on 19 November 2026.","things":[{"name":"Grand Theft Auto VI","facts":["set in Leonida","two leads, Jason and Lucia","x","y"]},{"name":"Made Up","facts":[]}]}');
  assert.ok(found);
  assert.equal(found.things[0]!.facts.length, 4);
  assert.match(looked(found), /Grand Theft Auto VI: set in Leonida/);
  const deck = withFacts({ id: 'rank-x', title: 'T', format: 'blind-ranking', topic: 't', items: [{ id: 'gta-vi', name: 'GTA VI', aliases: ['Grand Theft Auto VI'] }, { id: 'other', name: 'Other' }] }, found);
  assert.deepEqual(deck.items[0]!.facts, ['set in Leonida', 'two leads, Jason and Lucia', 'x', 'y']);
  assert.equal(deck.items[1]!.facts, undefined);
  assert.equal((deck as { news?: string }).news, 'It came out on 19 November 2026.');
  assert.equal(parseLookUp('nothing here'), null);
});

test('a number with only a groan round it is a bid, question mark and all', async () => {
  const { readSpokenMove } = await import('../src/game/spoken.js');
  for (const [line, amount] of [['Oh my god, six?', 6], ['Six?', 6], ['Ugh, fine, seven?', 7], ['Okay... eight?', 8]] as const) assert.deepEqual(readSpokenMove(line), { kind: 'bid', amount, sure: true }, line);
  // Asking about a price is still talk.
  for (const line of ['Should I take it for six?', 'Why would I pay six?', 'You went six?', 'Is it worth six?']) assert.notEqual((readSpokenMove(line) as { sure?: boolean } | null)?.sure, true, line);
  assert.deepEqual(readSpokenMove('Take it for six.'), { kind: 'let-go' });
});

test('a second jab in a row gets a tease back, quick and light, never a bare okay (the creator, 2026-11-27)', () => {
  assert.match(PILED_ON, /Tease back, lighter than your first answer/);
  assert.match(PILED_ON, /their own word handed back as a question/);
  assert.match(PILED_ON, /Never a bare okay/);
  assert.doesNotMatch(PILED_ON, /flat|quiet|do not roast/);
  // And no long silence first: the same short beat as the first.
  const shoulder = createColdShoulder();
  shoulder.heard('Shut up.', 1_000);
  assert.deepEqual(shoulder.heard("You're trash.", 10_000), { beat: BEAT_MS, piledOn: true, sure: true });
});
