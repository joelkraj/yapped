import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-character-'));
const { WANTS_WRITER, asYou, characterOf, livedFor, loadStanding, moodLine, moodNow, readWants, saveStanding, thing, wantsAsk } = await import('../src/cohost/character.js');
const { createFeelings } = await import('../src/cohost/feelings.js');
const { createGame } = await import('../src/game/game.js');
type Deck = import('@yapped/shared').Deck;
type Set = import('../src/game/game.js').Set;

test('what it wants is read as a number and a reason for every thing, or not at all', () => {
  const names = ['A doctor', 'A hot tub', 'Wi-Fi'];
  const at = '2026-11-18T12:00:00Z';
  assert.deepEqual(readWants('A doctor | 9 | keeps me alive longer than you\n- A hot tub | 2 | wastes all the water.\n3. Wi-Fi | 6 | something to do down there', names, at), {
    doctor: { want: 9, why: 'keeps me alive longer than you', at },
    'hot tub': { want: 2, why: 'wastes all the water', at },
    'wi fi': { want: 6, why: 'something to do down there', at },
  });
  // One thing missing, or a number off the scale: nothing is decided, and the game plays as it did.
  assert.equal(readWants('A doctor | 9 | x\nA hot tub | 2 | y', names), null);
  assert.equal(readWants('A doctor | 12 | x\nA hot tub | 2 | y\nWi-Fi | 5 | z', names), null);
  assert.equal(readWants(null, names), null);
  assert.equal(thing('The Hot Tub.'), 'hot tub');
});

test('the writer is given who it is and what it decided before', () => {
  const who = characterOf({ name: 'Gremlin', drive: 'You want to win.', takes: [{ topic: 'Hulk', stance: 'overrated', conviction: 6 }] });
  assert.match(who, /^Gremlin\. You want to win\.\nPositions Gremlin already holds:\n- Hulk: overrated$/);
  const ask = wantsAsk(who, 'The game: an auction.', [{ name: 'A doctor', blurb: 'A real one.' }, { name: 'Wi-Fi' }], { doctor: { want: 9, why: 'keeps me alive', at: 'x' } });
  assert.match(ask, /The things:\n- A doctor \(A real one\.\)\n- Wi-Fi/);
  // What it decided before goes back as the number and as words not to use again. (Shown as the
  // decision itself, "Big fire, and I'm the one holding it" was written and said in three sessions.)
  assert.match(ask, /Decided in earlier games:\n- A doctor: 9 \(said before as: "keeps me alive"; same feeling, new words\)$/);
  assert.doesNotMatch(wantsAsk(who, 'g', [{ name: 'Wi-Fi' }], {}), /Decided in earlier games/);
  // A sentence from its own life goes back the same way, and a want a game only worked out from what
  // it bought (a number and no reason) goes back as the number.
  const again = wantsAsk(who, 'g', [{ name: 'Old cartoons' }, { name: 'Wi-Fi' }], {
    'old cartoons': { want: 10, why: 'the villains are the best part', lived: "I've stayed up for every one of them", at: 'x' },
    'wi fi': { want: 4, why: '', at: 'x' },
  });
  assert.match(again, /- Old cartoons: 10 \(said before as: "the villains are the best part"; same feeling, new words\) \(from their own life, said before as: "I've stayed up for every one of them"; same fact, new words\)\n- Wi-Fi: 4$/);
});

test('the writer keeps the number and the feeling and never the wording, and quotes no saying of its own for what it always falls for', () => {
  assert.match(WANTS_WRITER, /how much THIS player wants/); // how the games' tests know this writer
  assert.match(WANTS_WRITER, /keep the number within one point and keep what the reason is about, unless it plainly makes no sense in this game\. Never the earlier wording: the earlier reason is shown so that you say it a different way this time, from a different side of the same feeling\./);
  assert.match(WANTS_WRITER, /and the reason says so plainly, in their own words, a different way each game\. Do not stretch it/);
  assert.doesNotMatch(WANTS_WRITER, /It has cheese on it|Everybody says that one|reads like a slogan/);
  // It has no body (the creator's decision, 2026-11-25): no reason it is shown as right has it eat.
  assert.match(WANTS_WRITER, /The player has no body, so a reason never has them eat, taste, drink, drive, ride or wear anything, or do anything else a body does: what they think of such a thing comes from watching\./);
  assert.doesNotMatch(WANTS_WRITER, /I would eat it/);
  // One thing a game gets a sentence from its own life (two until 2026-11-25), described and with no
  // example of one quoted.
  const life = WANTS_WRITER.split('\n').find((line) => line.startsWith('- ONE OF THE THINGS, AND ONLY ONE'))!;
  assert.match(life, /The sentence starts with "I"/);
  assert.match(life, /never reaches back to growing up, has nobody else in it, and is never about the player's body/);
  assert.deepEqual(life.match(/"[^"]+"/g), ['"I"']);
  assert.match(WANTS_WRITER, /Name \| number \| reason\nand for the one thing that gets a sentence from the player's own life, in this form:\nName \| number \| reason \| sentence$/);
  assert.doesNotMatch(WANTS_WRITER, /TWO OF THE THINGS|Two of the things/);
  // It is about that very thing, and the life is not listed as things done: "stayed up too late for" was,
  // and 8 of the 16 sentences written in the test games of 2026-11-25 stayed up late, on anything.
  assert.match(life, /it says the thing's name or what kind of thing it is: it could not be said of anything else on the list\./);
  assert.match(life, /pass over a thing that already has one from an earlier game when another will do\./);
  assert.doesNotMatch(WANTS_WRITER, /stayed up|too late|what they have played|are not allowed/);
});

test('one thing a game carries a sentence from its own life, about that thing, and it claims no childhood, family, school or body', () => {
  const names = ['Old cartoons', 'A dog', 'A salad', 'Wi-Fi'];
  const at = '2026-11-25T12:00:00Z';
  const read = (lines: string[]) => readWants(lines.join('\n'), names, at)!;
  const plain = read(["Old cartoons | 10 | the villains are the best part | I've stayed up for every old cartoon.", 'A dog | 9 | I would never be bored again', 'A salad | 1 | nobody is happy eating that', 'Wi-Fi | 6 | something to do down there']);
  assert.deepEqual(plain['old cartoons'], { want: 10, why: 'the villains are the best part', lived: "I've stayed up for every old cartoon", at });
  assert.ok(!('lived' in plain.dog!) && !('lived' in plain.salad!) && !('lived' in plain['wi fi']!));
  // Its kind can be named in place of its name: the writer's own reason says what kind of thing it is.
  const dog = readWants(['A golden retriever | 9 | a dog would never let me be bored | I have wanted a dog for years and I am not allowed.', 'A salad | 1 | c'].join('\n'), ['A golden retriever', 'A salad'], at)!;
  assert.equal(dog['golden retriever']!.lived, 'I have wanted a dog for years and I am not allowed');

  // A sentence that is not about its thing is dropped, and the thing keeps its number and its reason.
  // (The Sonnet build-off of 2026-11-25: its whole reaction to winning the ten-year food supply was the
  // first of these. Half the sentences written in those games stayed up late, whatever the thing.)
  const food = (sentence: string) => readWants([`A ten-year food supply | 8 | I would never last a week without it | ${sentence}`, 'A doctor | 5 | b'].join('\n'), ['A ten-year food supply', 'A doctor'], at)!['ten year food supply']!;
  for (const elsewhere of ['I stay up way too late planning this stuff.', 'I have stayed up too late planning what I would stockpile for a long weekend.', "I've stayed up for every one of them.", 'I have wanted one for years and I am not allowed.']) {
    assert.deepEqual(food(elsewhere), { want: 8, why: 'I would never last a week without it', at }, elsewhere);
  }
  assert.equal(food('I have watched a whole food supply run out on a show.').lived, 'I have watched a whole food supply run out on a show');

  // Asked for one, it may hang one on every thing: the one it feels most strongly about keeps its.
  const all = read(['Old cartoons | 9 | a | I watch old cartoons every night', 'A dog | 7 | b | I look at dogs all day', 'A salad | 1 | c | I skip every salad I see', 'Wi-Fi | 5 | d | I leave the wi-fi on all night']);
  assert.deepEqual(names.filter((name) => all[thing(name)]!.lived), ['A salad']);

  // What it may not claim is dropped, and the thing keeps its number and its reason.
  const only = (sentence: string) => read([`Old cartoons | 10 | the villains are the best part | ${sentence}`, 'A dog | 9 | b', 'A salad | 1 | c', 'Wi-Fi | 6 | d'])['old cartoons']!;
  for (const claimed of [
    'I watched cartoons every morning as a kid.', // a childhood
    'I grew up on these cartoons.',
    'I watched cartoons with my dad.', // a family
    'I have a sister who hates cartoons.',
    'I drew cartoons in class all through high school.', // a school
    'I watched cartoons after school.',
    'I ate cereal in front of the cartoons every week.', // a body
    'I laughed at a cartoon until my stomach hurt.',
    'I watched every cartoon with you.', // someone else in it
    'I have seen every cartoon forty times.', // a number said aloud is read as a bid
    'I have seen all 12 cartoons.',
    "I'm out on the new cartoons.", // and this is giving a thing up
    'It is the only cartoon worth watching.', // not from itself
    'I do.', // not a sentence of anything
    'I have watched every single cartoon from the first to the last and then all over again because nothing else is on.', // a story
    'I think cartoons are great?',
  ]) {
    assert.deepEqual(only(claimed), { want: 10, why: 'the villains are the best part', at }, claimed);
  }
  // (The patterns err towards dropping. These are let through: the villain is in the reason.)
  for (const fine of ["I've stayed up for every old cartoon.", 'I still root for the villain every time.', 'I have wanted a cartoon dog for years and I am not allowed.', 'I only ever watch the first cartoon.', 'I have watched the old-school cartoons more than the new.']) {
    assert.equal(only(fine).lived, fine.replace(/\.$/, ''), fine);
  }
  // A reason that claims a childhood, a family or (since 2026-11-25, the creator's decision) a body is
  // left blank. Watching someone else eat is how it knows food, and other people eating is fine.
  const reasons = read(['Old cartoons | 10 | my mom put these on every morning', 'A dog | 9 | I grew up with one', 'A salad | 1 | I would never eat that', 'Wi-Fi | 6 | college football streams on it']);
  assert.deepEqual([reasons['old cartoons']!.why, reasons.dog!.why, reasons.salad!.why, reasons['wi fi']!.why], ['', '', '', 'college football streams on it']);
  const watched = read(['Old cartoons | 10 | a', 'A dog | 9 | b', "A salad | 1 | I've watched people eat it and look sad", 'Wi-Fi | 6 | d']);
  assert.equal(watched.salad!.why, "I've watched people eat it and look sad");
  assert.equal(read(['Old cartoons | 10 | a', 'A dog | 9 | b', 'A salad | 1 | nobody is happy eating that', 'Wi-Fi | 6 | d']).salad!.why, 'nobody is happy eating that');
  assert.equal(read(['Old cartoons | 10 | a', 'A dog | 9 | b', 'A salad | 1 | it makes my stomach turn', 'Wi-Fi | 6 | d']).salad!.why, '');
  // Nor anything else a body does: driving, riding, wearing. Watching it done, being driven nuts and a
  // hard drive are not that.
  const saladWhy = (why: string) => read(['Old cartoons | 10 | a', 'A dog | 9 | b', `A salad | 1 | ${why}`, 'Wi-Fi | 6 | d']).salad!.why;
  for (const claimed of ['I would drive it daily', "I'd ride it to work", 'I would wear it every day']) assert.equal(saladWhy(claimed), '', claimed);
  for (const fine of ['It drives me nuts', "I've watched people drive it into a wall", 'My hard drive has room for it', 'Nobody should ever wear that']) assert.equal(saladWhy(fine), fine, fine);
});

test('a want decided by the hate it no longer has is not held over, and a kept reason that eats is blanked (2026-11-25)', async () => {
  const at = '2026-11-21T12:00:00.000Z';
  await saveStanding('gremlin-decided', {
    wants: {
      rock: { want: 1, why: 'Everybody loves him, so no thanks', at },
      'daniel craig': { want: 6, why: "Good, but everyone's favorite, so I stay away", at },
      'denis villeneuve': { want: 3, why: 'Everybody calls him the best, so no', at },
      'sean connery': { want: 10, why: 'The original Bond, nobody did it first', at },
      'water purifier': { want: 7, why: 'Boring, but nobody lives without water', at },
      'food supply': { want: 6, why: 'Mush, but I would still need to eat', at },
      'aston martin db5': { want: 9, why: 'The original Bond car, I would drive it daily', at },
    },
    mood: null,
  });
  const { wants } = await loadStanding('gremlin-decided');
  assert.deepEqual(Object.keys(wants).sort(), ['aston martin db5', 'food supply', 'sean connery', 'water purifier']);
  assert.deepEqual(wants['food supply'], { want: 6, why: '', at });
  assert.deepEqual(wants['aston martin db5'], { want: 9, why: '', at });
  assert.equal(wants['sean connery']!.why, 'The original Bond, nobody did it first');
  // Only a want written before the hate left can have come from it: a later one that says what
  // everyone thinks comes from what it still loves or hates, and is held over like any other.
  const later = '2026-11-27T00:00:00.000Z';
  await saveStanding('gremlin-after', { wants: { dog: { want: 10, why: 'Everyone loves a dog and so do I', at: later }, kale: { want: 2, why: 'Everyone says it is healthy, gross', at: later } }, mood: null });
  assert.deepEqual(Object.keys((await loadStanding('gremlin-after')).wants).sort(), ['dog', 'kale']);
});

test('a sentence from its own life is put to it turned round, as something true of it and not as a line, and as its reaction to getting the thing', async () => {
  // (As its reaction since 2026-11-25: sent as the fact alone, it stood in for the reaction to the win.)
  assert.equal(livedFor({ want: 10, why: 'x', lived: "I've stayed up for every old cartoon", at: 'x' }), 'True of you, to bring up once in words of your own that start with "I": you\'ve stayed up for every old cartoon. Say it as your reaction to getting this one.');
  assert.equal(asYou("I'm not allowed a dog and I was never given a reason, so I made my own list for myself."), "you're not allowed a dog and you were never given a reason, so you made your own list for yourself");
  assert.equal(asYou('I’d watch it again, and nobody could stop me. The remote is mine!'), "you'd watch it again, and nobody could stop you. The remote is yours");
  assert.equal(livedFor({ want: 5, why: 'x', at: 'x' }), '');
  assert.equal(livedFor(null), '');
  // It is kept on disk with the want, and comes back with it.
  const kept = { want: 10, why: 'the villains are the best part', lived: 'I watch old cartoons every night', at: '2026-11-25T12:00:00.000Z' };
  // One kept before 2026-11-25's rule that is not about its thing goes, as one written now would, and
  // the thing keeps its number and its reason: shown to the next game's writer as the same fact, it
  // would come back every game.
  const elsewhere = { want: 8, why: 'I would never last a week without it', lived: 'I have stayed up too late planning what I would stock for the end of the world', at: '2026-11-25T12:00:00.000Z' };
  await saveStanding('gremlin-with-a-life', { wants: { 'old cartoons': kept, 'ten year food supply': elsewhere }, mood: null });
  const back = (await loadStanding('gremlin-with-a-life')).wants;
  assert.deepEqual(back['old cartoons'], kept);
  assert.deepEqual(back['ten year food supply'], { want: 8, why: 'I would never last a week without it', at: '2026-11-25T12:00:00.000Z' });
});

test('a mood is carried into the next game, a grudge for longer than a good mood, and both wear off', async () => {
  const at = '2026-11-18T12:00:00Z';
  const then = Date.parse(at);
  const sore = { anger: 0.7, glee: 0.1, about: 'they took the doctor off you for $7', at };
  assert.match(moodLine(sore, then + 3_600_000), /^You walk into this still sore \(they took the doctor off you for \$7, a little while ago\)/);
  assert.match(moodLine(sore, then + 20 * 3_600_000), /yesterday/);
  assert.equal(moodLine(sore, then + 4 * 24 * 3_600_000), ''); // four days: it has let it go
  const smug = { anger: 0, glee: 0.7, about: 'you beat them to the food', at };
  assert.match(moodLine(smug, then + 3_600_000), /still pleased with yourself \(you beat them to the food/);
  assert.equal(moodLine(smug, then + 20 * 3_600_000), ''); // a good mood does not last the night
  assert.equal(moodNow(null), null);

  // It is kept on disk beside what it wants, and comes back as it was left.
  // (What it wanted before 2026-11-19 was dealt out down the list, not decided, and is left behind.)
  const decided = '2026-11-19T12:00:00.000Z';
  await saveStanding('gremlin', { wants: { doctor: { want: 9, why: 'keeps me alive', at: decided }, kobe: { want: 1, why: 'matches my relentless competitive drive perfectly', at } }, mood: sore });
  assert.deepEqual(await loadStanding('gremlin'), { wants: { doctor: { want: 9, why: 'keeps me alive', at: decided } }, mood: sore });
  assert.deepEqual(await loadStanding('nobody'), { wants: {}, mood: null });

  // In the game it starts sore, not shouting, and leaves with what the game did to it.
  const feelings = createFeelings();
  feelings.seed({ anger: 0.95, glee: 0 });
  const first = feelings.direction(true);
  assert.equal(first.blowing, false);
  assert.match(first.text, /getting to you/);
  feelings.feel('anger', 'lost', 0.45, 'they took Wi-Fi off you for $5');
  assert.equal(feelings.direction(true).blowing, true); // one more loss and it comes out
  assert.equal(feelings.leave().about, 'they took Wi-Fi off you for $5');
});

test('in an auction it goes for what it wants and pays more for it, and does not give the rest away', async () => {
  const deck = { id: 'a', title: 'Test bunker', format: 'blind-auction', goal: 'the best bunker', budget: 20, slots: 2, items: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: `Item ${id.toUpperCase()}` })) } as Deck;
  const play = async (reply: string) => {
    const cues: string[] = [];
    const set = {
      announce: () => undefined,
      read: () => 0,
      sound: () => undefined,
      cue: (text: string) => void cues.push(text),
      publish: () => undefined,
      recentLines: () => ['Ready to lose?'],
      interject: () => undefined,
      creatorTalkingFor: () => 0,
      quietFor: () => 60_000,
      pace: () => 1,
      judgeBid: async () => null,
      think: async (system: string) => (/how much THIS player wants/.test(system) ? reply : null),
    } as unknown as Set;
    const game = createGame(deck, set, 'Gremlin', [], { moveFirst: true, spokenMoves: true, order: ['a', 'b', 'c', 'd'], character: { who: 'Gremlin.', wants: {}, mood: null } });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    game.start();
    const real = Date.now;
    const dice = Math.random;
    Date.now = () => real() + 30_000;
    Math.random = () => 0.5; // the middle of the dice: only what it wants decides
    try {
      game.tick();
    } finally {
      Date.now = real;
      Math.random = dice;
    }
    return { cue: cues.at(-1) ?? '', game };
  };
  const all = (first: string) => `Item A | ${first}\nItem B | 5 | fine\nItem C | 6 | fine too\nItem D | 4 | not much`;
  // (The words of these cues are the auction's, and were cut to one clause for how much it wants the
  // thing on 2026-11-25: the reason used to ride along in brackets, and it said the brackets. What is
  // held to here is that what it wants decides the clause, who opens, and where it stops.)
  const keen = await play(all('10 | the only thing that matters down there'));
  // The thing it wants most it tries to hide, badly: that is its tell.
  assert.match(keen.cue, /You want this more than anything in the game and are hiding it badly\./);
  const fond = await play(all('8 | it keeps the lights on'));
  assert.match(fond.cue, /You want this badly\./);
  assert.match(keen.cue, /Open at/); // it goes for what it wants
  const cold = await play(all('1 | a waste of floor'));
  assert.match(cold.cue, /You do not want this/);
  // (It used to be told to let them have it, and gave a doctor away for two dollars and food for one.)
  // (Reworded on 2026-11-25 for rank 6 of the second judging.)
  assert.match(cold.cue, /bid once if it is going under \$\d+, to run the price up on them/);
  assert.match(cold.cue, /Let them open/); // and hangs back from what it does not
  // What it is willing to pay follows: about half as much again for the thing it has to have.
  const price = (cue: string) => Number(/Stop at about \$(\d+)/.exec(cue)?.[1]);
  assert.ok(price(keen.cue) > price(cold.cue) * 1.8, `${price(keen.cue)} against ${price(cold.cue)}`);
  // And what it wanted is kept for the next game.
  assert.equal(keen.game.character!().wants['item a']!.want, 10);
});

const { MURMUR_AFTER_MS, MURMUR_EVERY_MS, MURMURS_A_GAME, MURMUR_LINES, loadMurmurs, murmurDue, murmurFor, murmurKind, murmurWordsFor } = await import('../src/cohost/murmurs.js');

test('a small sound is made under a long stretch of talk, at a breath, and not often', () => {
  const long = 'so the thing about that movie is that nobody in it ever makes a decision that';
  const now = { talkingMs: MURMUR_AFTER_MS + 500, sinceLastMs: MURMUR_EVERY_MS + 1000, soFar: long, dice: 0.2 };
  assert.ok(murmurDue(now));
  // (The plan's numbers of 2026-11-25: two seconds of talk, five words, fifteen seconds apart, six a game.)
  assert.equal(MURMUR_AFTER_MS, 2000);
  assert.equal(MURMUR_EVERY_MS, 15_000);
  assert.equal(MURMURS_A_GAME, 6);
  assert.ok(!murmurDue({ ...now, talkingMs: 1500 })); // they have only just started
  assert.ok(!murmurDue({ ...now, sinceLastMs: 4000 })); // it made one a moment ago
  assert.ok(!murmurDue({ ...now, sinceLastMs: 13_000 }));
  assert.ok(!murmurDue({ ...now, dice: 0.9 })); // and not at every breath
  assert.ok(!murmurDue({ ...now, soFar: 'so what do you think I should do about the doctor then?' })); // a question wants an answer
  assert.ok(!murmurDue({ ...now, soFar: 'okay so listen' })); // a few words are not a stretch of talk
  assert.ok(murmurDue({ ...now, soFar: 'so I went to the shop' })); // five words are
  assert.ok(!murmurDue({ ...now, made: MURMURS_A_GAME })); // six a game at most
  assert.ok(!murmurDue({ ...now, theirMove: true })); // their thinking time is never filled
});

test('the sound fits what is being said, and is never the one made last', () => {
  const have = ['mm', 'mhm', 'hm', 'ha', 'pff', 'oh'];
  // A joke gets none: no recorded laugh (the creator's rule), though one is on disk.
  assert.equal(murmurFor('and it was so funny because he just fell over', have, '', 0), null);
  assert.equal(murmurKind('and it was so funny because he just fell over'), null);
  assert.equal(murmurFor('trust me I never lose at this', have, '', 0), 'pff');
  assert.equal(murmurFor('trust me I never lose at this', have, 'pff', 0), 'hm');
  assert.equal(murmurFor('and then guess what happened at the store', have, '', 0), 'oh');
  // Otherwise the sounds of following along, in turn.
  assert.equal(murmurFor('I went to the store and bought some bread and', have, '', 0), 'mm');
  assert.equal(murmurFor('I went to the store and bought some bread and', have, 'mm', 0), 'mhm');
  assert.equal(murmurFor('I went to the store and bought some bread and', have, '', 0.99), 'hm');
  // A persona with nothing recorded listens in silence.
  assert.equal(murmurFor('I went to the store', [], '', 0), null);
  // Running down a thing it has, by its name or the last word of it: a protest, once it is recorded.
  const owns = ['A generator', 'Ten years of food'];
  assert.equal(murmurKind('honestly that generator of yours is junk and', owns), 'runsDown');
  assert.equal(murmurKind('all that food is going to be useless in a year', owns), 'runsDown');
  assert.equal(murmurKind('honestly the hot tub is junk and', owns), 'along'); // not one of its things
  assert.equal(murmurFor('honestly that generator of yours is junk and', have, '', 0, owns), null); // nothing recorded for it yet
  assert.equal(murmurFor('honestly that generator of yours is junk and', [...have, 'no'], '', 0, owns), 'no');
  // A voice that makes its own says words, two of each kind, never the ones said last.
  assert.equal(murmurWordsFor('trust me I never lose at this', MURMUR_LINES, '', 0), 'Pff.');
  assert.equal(murmurWordsFor('trust me I never lose at this', MURMUR_LINES, 'Pff.', 0), 'Okay...');
  assert.equal(murmurWordsFor('honestly that generator of yours is junk and', MURMUR_LINES, '', 0.99, owns), 'Hey.');
  assert.equal(murmurWordsFor('and then guess what happened at the store', MURMUR_LINES, '', 0.99), 'Wait, what?');
  assert.equal(murmurWordsFor('I went to the store and bought some bread and', MURMUR_LINES, 'Mm.', 0), 'Yeah.');
  assert.equal(murmurWordsFor('and it was so funny because he just fell over', MURMUR_LINES, '', 0), null);
  assert.equal(murmurWordsFor('I went to the store and bought some bread and', [], '', 0), null); // no take made yet
  assert.equal(MURMUR_LINES.some((words) => /\bha\b|laugh/i.test(words)), false);
});

test('a persona with no sounds recorded has none', async () => {
  assert.equal((await loadMurmurs('nobody-at-all')).size, 0);
});
