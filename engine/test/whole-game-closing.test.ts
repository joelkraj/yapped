import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionEvent } from '../src/render/autoedit.js';
import type { Unit } from '../src/render/moments.js';
import { gameItems, planFullGame, reactionExchange } from '../src/render/whole-game.js';

// The 5 Dec cut audit of the 19 evaluation sessions: the closing reaction a whole game keeps, the board it
// holds, and what of the call it keeps. Each case is shaped like the real one.

type Line = [Unit['speaker'], number, string, number?];
const unitsOf = (lines: Line[]): Unit[] => lines.map(([speaker, at, text, sec = 1.2]) => ({ speaker, startSec: at, endSec: at + sec, text })).sort((a, b) => a.startSec - b.startSec);

test("when only one of them answers inside the ten seconds, the other's answer and the reply to it are kept whole", () => {
  // 41a022: Gremlin's answer to "Who built it better?" ran past the cap, and Joel's answer and Gremlin's
  // "Doctor's good, Joel. I'll give you that." were left out by it.
  const units = unitsOf([
    ['producer', 370, "That's the auction. Who built it better?", 1.5],
    ['cohost', 372, "Okay, the reader's asking, who built it better?", 2],
    ['cohost', 374.5, 'Honest answer, Joel.', 1],
    ['cohost', 376, 'My food lasts ten years, and your generator dies when the fuel runs out.', 5],
    ['cohost', 381.5, "So I'm not sweating it.", 1.5],
    ['cohost', 383.6, 'Who do you think wins?', 1],
    ['creator', 386, 'I think I win, I got a generator, a doctor, you can die from anything', 12],
    ['cohost', 399.3, "Doctor's good, Joel.", 1],
    ['cohost', 400.5, "I'll give you that.", 1],
    ['cohost', 401.8, 'But a doctor with no food is just a guy watching us starve.', 3],
    ['creator', 410.5, "No, I can go scavenge for food, I'm better off.", 3],
    ['creator', 414, 'Let us get on to the next game, see ya.', 2],
  ]);
  const last = reactionExchange(units, 371.5, 0);
  assert.equal(units[last]!.text, 'But a doctor with no food is just a guy watching us starve.');
});

test('when both of them answered inside the ten seconds, the exchange ends where it did', () => {
  // d7678f: "But you've got no food, and my dog eats first." / "Are you gonna eat the dog?" / "No! I'm not eating the dog!"
  const units = unitsOf([
    ['producer', 290, "That's the auction. Who built it better?", 1.5],
    ['cohost', 292, "But you've got no food, and my dog eats first.", 3],
    ['creator', 295.5, 'Are you gonna eat the dog?', 1.2],
    ['cohost', 297.2, "No! I'm not eating the dog!", 1.5],
    ['cohost', 300, "Okay, that's a real hole.", 1.5],
  ]);
  assert.equal(units[reactionExchange(units, 291.5, 0)]!.text, "No! I'm not eating the dog!");
});

test('an item the session stopped on is not settled, so a game stopped part way has no final board to hold', () => {
  // cae512: four picks read, three placed, the session stopped on the fourth.
  const events = [
    { t: 4, type: 'game', format: 'blind-ranking', phase: 'intro', itemNumber: 0 },
    { t: 16, type: 'game', format: 'blind-ranking', phase: 'placing', itemNumber: 1, item: 'Shape-shifting' },
    { t: 26, type: 'game', format: 'blind-ranking', phase: 'placed', itemNumber: 1, item: 'Shape-shifting' },
    { t: 39, type: 'game', format: 'blind-ranking', phase: 'placing', itemNumber: 2, item: 'Invisibility' },
    { t: 100, type: 'game', format: 'blind-ranking', phase: 'placing', itemNumber: 2, item: 'Invisibility' },
  ] as SessionEvent[];
  const game = gameItems(events)!;
  assert.deepEqual(game.items.map((item) => item.settled), [true, false]);
});

test('talk about the call inside a game is left out of a whole game cut by line, with the exclamations around it', () => {
  // f9340e: "Wa alaikum assalam. How's it going, man?" and "Huh? I lost you there. Oh no." in the read-back.
  const events: Record<string, unknown>[] = [{ t: 1, type: 'game', format: 'blind-auction', phase: 'intro', itemNumber: 0 }];
  const lines: Line[] = [];
  ['Shrek', 'Snoop Dogg', 'A bagpipe player'].forEach((name, n) => {
    const t = 10 + n * 20;
    events.push({ t, type: 'game', format: 'blind-auction', phase: 'bidding', itemNumber: n + 1, item: name });
    lines.push(['producer', t + 0.2, `Next up is ${name}.`], ['creator', t + 2, 'Two dollars.', 0.6], ['cohost', t + 3, 'Three.', 0.4], ['cohost', t + 4, `I really want ${name} for my team.`, 2]);
    events.push({ t: t + 6, type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: n + 1, item: name });
  });
  events.push({ t: 70, type: 'game', format: 'blind-auction', phase: 'finished', itemNumber: 3 });
  lines.push(['cohost', 71, 'Wa alaikum assalam.', 0.9], ['cohost', 72.2, "How's it going, man?", 0.9], ['cohost', 74, 'Huh?', 0.4], ['cohost', 74.6, 'I lost you there.', 0.9], ['cohost', 75.8, 'Oh no.', 0.6], ['producer', 77, 'And finally, the Rock.', 1], ['cohost', 78.3, "Okay, the Rock's good.", 1.4]);
  const units = unitsOf(lines);
  const said = planFullGame(units, events as unknown as SessionEvent[])!.kept.map((i) => units[i]!.text);
  for (const gone of ['Wa alaikum assalam.', "How's it going, man?", 'Huh?', 'I lost you there.', 'Oh no.']) assert.ok(!said.includes(gone), `"${gone}" is kept: ${said.join(' | ')}`);
  assert.ok(said.includes("Okay, the Rock's good."));
});

test("an answer nobody replies to is not taken in: the game ends on the first reply", () => {
  const units = unitsOf([
    ['producer', 370, "That's the auction. Who built it better?", 1.5],
    ['cohost', 372, 'My food lasts ten years, and your generator dies when the fuel runs out.', 9],
    ['cohost', 381.5, "So I'm not sweating it.", 1.5],
    ['cohost', 383.6, 'Who do you think wins?', 1],
    ['creator', 386, 'I think I win, I got a generator, a doctor, you can die from anything', 12],
  ]);
  // (Gremlin's own run-on, the question, is his first reply; Joel's speech that answers it is not taken in.)
  assert.equal(units[reactionExchange(units, 371.5, 0)]!.speaker, 'cohost');
});
