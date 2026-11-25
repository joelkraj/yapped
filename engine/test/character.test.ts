import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-character-'));
const { characterOf, loadStanding, moodLine, moodNow, readWants, saveStanding, thing, wantsAsk } = await import('../src/cohost/character.js');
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
  assert.match(ask, /Decided in earlier games:\n- A doctor: 9 \(keeps me alive\)$/);
  assert.doesNotMatch(wantsAsk(who, 'g', [{ name: 'Wi-Fi' }], {}), /Decided in earlier games/);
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

test('in an auction it goes for what it wants and pays more for it, and says why it does not want the rest', async () => {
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
  const keen = await play(all('10 | the only thing that matters down there'));
  // The thing it wants most it tries to hide, badly: that is its tell.
  assert.match(keen.cue, /the one you want most in the whole game \(what it comes down to for you, said the plain way you would say it to a friend and not as a saying: the only thing that matters down there\), and you are trying to hide it, badly/);
  const fond = await play(all('8 | it keeps the lights on'));
  assert.match(fond.cue, /You want this one badly \(what it comes down to.*not as a saying: it keeps the lights on\)\. It shows, and you fight for it\./);
  assert.match(keen.cue, /Get in first/); // it goes for what it wants
  const cold = await play(all('1 | a waste of floor'));
  assert.match(cold.cue, /This is not what you came for \(what it comes down to.*not as a saying: a waste of floor\), and you can say so\./);
  // (It used to be told to let them have it, and gave a doctor away for two dollars and food for one.)
  assert.match(cold.cue, /nothing goes to them for a dollar or two: if they bid under \$\d, answer with a bid of your own, once/);
  assert.match(cold.cue, /Let them open this one/); // and hangs back from what it does not
  // What it is willing to pay follows: about half as much again for the thing it has to have.
  const price = (cue: string) => Number(/Past about \$(\d+)/.exec(cue)?.[1]);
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
