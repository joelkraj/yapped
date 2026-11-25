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
  // Two things a game get a sentence from its own life, described and with no example of one quoted.
  const life = WANTS_WRITER.split('\n').find((line) => line.startsWith('- TWO OF THE THINGS, AND ONLY TWO'))!;
  assert.match(life, /The sentence starts with "I"/);
  assert.match(life, /never reaches back to growing up, has nobody else in it, and is never about the player's body/);
  assert.deepEqual(life.match(/"[^"]+"/g), ['"I"']);
  assert.match(WANTS_WRITER, /Name \| number \| reason\nand for the two things that get a sentence from the player's own life, in this form:\nName \| number \| reason \| sentence$/);
});

test('two things a game carry a sentence from its own life, and it claims no childhood, family, school or body', () => {
  const names = ['Old cartoons', 'A dog', 'A salad', 'Wi-Fi'];
  const at = '2026-11-25T12:00:00Z';
  const read = (lines: string[]) => readWants(lines.join('\n'), names, at)!;
  const plain = read(["Old cartoons | 10 | the villains are the best part | I've stayed up for every one of them.", 'A dog | 9 | I would never be bored again | I have wanted one for years and I am not allowed.', 'A salad | 1 | nobody is happy eating that', 'Wi-Fi | 6 | something to do down there']);
  assert.deepEqual(plain['old cartoons'], { want: 10, why: 'the villains are the best part', lived: "I've stayed up for every one of them", at });
  assert.equal(plain.dog!.lived, 'I have wanted one for years and I am not allowed');
  assert.ok(!('lived' in plain.salad!) && !('lived' in plain['wi fi']!));

  // Asked for two, it may hang one on every thing: the two it feels most strongly about keep theirs.
  const all = read(['Old cartoons | 10 | a | I watch them every night', 'A dog | 7 | b | I look at dogs all day', 'A salad | 1 | c | I skip every one I see', 'Wi-Fi | 5 | d | I leave it on all night']);
  assert.deepEqual(names.filter((name) => all[thing(name)]!.lived), ['Old cartoons', 'A salad']);

  // What it may not claim is dropped, and the thing keeps its number and its reason.
  const only = (sentence: string) => read([`Old cartoons | 10 | the villains are the best part | ${sentence}`, 'A dog | 9 | b', 'A salad | 1 | c', 'Wi-Fi | 6 | d'])['old cartoons']!;
  for (const claimed of [
    'I watched them every morning as a kid.', // a childhood
    'I grew up on these.',
    'I watched them with my dad.', // a family
    'I have a sister who hates them.',
    'I drew them in class all through high school.', // a school
    'I watched these after school.',
    'I ate cereal in front of them every week.', // a body
    'I laughed until my stomach hurt.',
    'I watched every one of them with you.', // someone else in it
    'I have seen them all forty times.', // a number said aloud is read as a bid
    'I have seen all 12 of them.',
    "I'm out on the new ones.", // and this is giving a thing up
    'It is the only thing worth watching.', // not from itself
    'I do.', // not a sentence of anything
    'I have watched every single one of them from the first to the last and then all over again because nothing else is on.', // a story
    'I think they are great?',
  ]) {
    assert.deepEqual(only(claimed), { want: 10, why: 'the villains are the best part', at }, claimed);
  }
  // (The patterns err towards dropping. These are let through.)
  for (const fine of ["I've stayed up for every one of them.", 'I still root for the villain every time.', 'I have wanted a dog for years and I am not allowed.', 'I only ever play the first one.', 'I have watched the old-school ones more than the new.']) {
    assert.equal(only(fine).lived, fine.replace(/\.$/, ''), fine);
  }
  // A reason that claims a childhood or a family is left blank; one about eating is its character's, for now.
  const reasons = read(['Old cartoons | 10 | my mom put these on every morning', 'A dog | 9 | I grew up with one', 'A salad | 1 | I would never eat that', 'Wi-Fi | 6 | college football streams on it']);
  assert.deepEqual([reasons['old cartoons']!.why, reasons.dog!.why, reasons.salad!.why, reasons['wi fi']!.why], ['', '', 'I would never eat that', 'college football streams on it']);
});

test('a sentence from its own life is put to it turned round, as something true of it and not as a line', async () => {
  assert.equal(livedFor({ want: 10, why: 'x', lived: "I've stayed up for every one of them", at: 'x' }), 'True of you, to bring up once in words of your own that start with "I": you\'ve stayed up for every one of them.');
  assert.equal(asYou("I'm not allowed a dog and I was never given a reason, so I made my own list for myself."), "you're not allowed a dog and you were never given a reason, so you made your own list for yourself");
  assert.equal(asYou('I’d watch it again, and nobody could stop me. The remote is mine!'), "you'd watch it again, and nobody could stop you. The remote is yours");
  assert.equal(livedFor({ want: 5, why: 'x', at: 'x' }), '');
  assert.equal(livedFor(null), '');
  // It is kept on disk with the want, and comes back with it.
  const kept = { want: 10, why: 'the villains are the best part', lived: 'I watch them every night', at: '2026-11-25T12:00:00.000Z' };
  await saveStanding('gremlin-with-a-life', { wants: { 'old cartoons': kept }, mood: null });
  assert.deepEqual((await loadStanding('gremlin-with-a-life')).wants['old cartoons'], kept);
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
  assert.match(cold.cue, /bid once if it is going under \$\d+, to make them pay/);
  assert.match(cold.cue, /Let them open/); // and hangs back from what it does not
  // What it is willing to pay follows: about half as much again for the thing it has to have.
  const price = (cue: string) => Number(/Stop at about \$(\d+)/.exec(cue)?.[1]);
  assert.ok(price(keen.cue) > price(cold.cue) * 1.8, `${price(keen.cue)} against ${price(cold.cue)}`);
  // And what it wanted is kept for the next game.
  assert.equal(keen.game.character!().wants['item a']!.want, 10);
});

const { MURMUR_AFTER_MS, MURMUR_EVERY_MS, loadMurmurs, murmurDue, murmurFor } = await import('../src/cohost/murmurs.js');

test('a small sound is made under a long stretch of talk, at a breath, and not often', () => {
  const long = 'so the thing about that movie is that nobody in it ever makes a decision that';
  const now = { talkingMs: MURMUR_AFTER_MS + 500, sinceLastMs: MURMUR_EVERY_MS + 1000, soFar: long, dice: 0.2 };
  assert.ok(murmurDue(now));
  assert.ok(!murmurDue({ ...now, talkingMs: 1500 })); // they have only just started
  assert.ok(!murmurDue({ ...now, sinceLastMs: 4000 })); // it made one a moment ago
  assert.ok(!murmurDue({ ...now, dice: 0.9 })); // and not at every breath
  assert.ok(!murmurDue({ ...now, soFar: 'so what do you think I should do about the doctor then?' })); // a question wants an answer
  assert.ok(!murmurDue({ ...now, soFar: 'okay so listen' })); // a few words are not a stretch of talk
});

test('the sound fits what is being said, and is never the one made last', () => {
  const have = ['mm', 'mhm', 'hm', 'ha', 'pff', 'oh'];
  assert.equal(murmurFor('and it was so funny because he just fell over', have, '', 0), 'ha');
  assert.equal(murmurFor('trust me I never lose at this', have, '', 0), 'pff');
  assert.equal(murmurFor('trust me I never lose at this', have, 'pff', 0), 'hm');
  assert.equal(murmurFor('and then guess what happened at the store', have, '', 0), 'oh');
  // Otherwise the sounds of following along, in turn.
  assert.equal(murmurFor('I went to the store and bought some bread and', have, '', 0), 'mm');
  assert.equal(murmurFor('I went to the store and bought some bread and', have, 'mm', 0), 'mhm');
  assert.equal(murmurFor('I went to the store and bought some bread and', have, '', 0.99), 'hm');
  // A persona with nothing recorded listens in silence.
  assert.equal(murmurFor('I went to the store', [], '', 0), null);
});

test('a persona with no sounds recorded has none', async () => {
  assert.equal((await loadMurmurs('nobody-at-all')).size, 0);
});
