import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AuctionState, Deck } from '@yapped/shared';
import { closingLine } from '../../studio/src/auction-closing.js';
import { closeWindowFrom } from '../src/game/close-window.js';
import { createGame, type GameOptions, type Judgement, type Set } from '../src/game/game.js';
import { MOVES_ON_JUDGE } from '../src/game/player.js';

/**
 * When a standing bid sells (brief 5.1, M1): the window of quiet, what a sale that has come due waits
 * for (words still being written down, a line with the referee), how long it may wait, and the creator's
 * own call to end the bidding. Played on node:test's clock, so a check sent to the referee 450 ms after
 * a line and an answer that comes seconds later happen in the order they would in a session.
 */

const START = Date.parse('2026-11-27T21:05:06Z');
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Lines copied from a session's log (test/fixtures), in order. */
interface Logged {
  t: number;
  type: string;
  text?: string;
  name?: string;
  ms?: number;
  asked?: string;
  reply?: string | null;
  item?: string;
  highBid?: { by: string; amount: number } | null;
}
const logged = (name: string): Logged[] =>
  fs
    .readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Logged);

/** As a live session makes the game (socket.ts) with YAPPED_CLOSE_AFTER_ITS_BID_MS=5000: moves read from what is said, and a bid of the cohost's sells after 5 s of quiet. */
const LIVE: GameOptions = { moveFirst: true, spokenMoves: true, close: { afterItsBidMs: 5000 } };
/** The same with the game's own timings, as every game had them before. */
const BEFORE: GameOptions = { moveFirst: true, spokenMoves: true };

const deckOf = (names: string[], budget = 20): Deck => ({
  id: 'replay',
  title: 'Mystery $20 draft',
  format: 'blind-auction',
  goal: "meeting your partner's parents",
  budget,
  slots: 4,
  items: names.map((name, i) => ({ id: `i${i}`, name })),
});
/** The items of 2026-11-27T21-05-06 from the teddy bear on, and of 21-11-16 from the first. */
const BEAR = deckOf(['Your childhood teddy bear', 'A Lamborghini', 'A bunch of flowers', 'A pet tiger', 'A fog machine']);
const LIFT = deckOf(['A stand-up comedian', 'A pizza delivery guy', 'Shrek', 'Snoop Dogg', 'A bagpipe player']);

/** A referee or a quick model that answers in this many ms, as the session's would. */
const answers =
  <T,>(...replies: [number, Judgement<T>][]) =>
  () => {
    const [ms, ruling] = replies.length > 1 ? replies.shift()! : replies[0]!;
    return new Promise<Judgement<T>>((resolve) => setTimeout(() => resolve(ruling), ms));
  };
const TIMED_OUT = { kind: 'unknown', why: 'timeout', ms: 4004 } as const;

/**
 * A game on a set whose room is modelled the way the session reports it: the creator's voice (on, or off
 * since when), the cohost's line while it is audible, a room that is never quiet, and the ears on a line
 * they have not finished writing down (which may be said under the microphone's gate, with no voice).
 */
function table(t: TestContext, deck: Deck, options: GameOptions, extra: Partial<Set> = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  const room = { on: false, at: START - 60_000, cohostUntil: 0, noisy: false, busy: false };
  const said: string[] = [];
  const read: string[] = [];
  const sounds: string[] = [];
  const set: Set = {
    announce: (text) => said.push(text),
    read: (text) => (read.push(text), 0),
    sound: (name) => sounds.push(name),
    cue: () => undefined,
    publish: () => undefined,
    recentLines: () => ['Ready to lose?'],
    interject: () => undefined,
    creatorTalkingFor: () => (room.on ? Date.now() - room.at : 0),
    quietFor: () => (room.noisy || room.on || Date.now() < room.cohostUntil ? 0 : Date.now() - Math.max(room.at, room.cohostUntil)),
    // (A room that is never quiet is loud on the microphone too: the ears then say whether anyone is talking.)
    micQuietFor: () => (room.on || room.noisy ? 0 : Date.now() - room.at),
    earsOn: () => true,
    earsBusy: () => room.busy,
    pace: () => 1,
    judgeBid: async () => null,
    ...extra,
  };
  const game = createGame(deck, set, 'Gremlin', [], options);
  const state = () => game.state() as AuctionState;
  /** Let this much time pass, the producer looking every tenth of a second, with whatever each step sets off. */
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      t.mock.timers.tick(Math.min(100, left));
      game.tick();
      await settle();
    }
  };
  /** Pass until this moment (epoch ms). */
  const until = (at: number) => pass(Math.max(0, at - Date.now()));
  const table = {
    game,
    room,
    said,
    read,
    sounds,
    state,
    pass,
    until,
    sales: () => sounds.filter((name) => name === 'sale').length,
    /** The game starts and the first item is read. */
    begin: async () => {
      game.start();
      await pass(3000);
      assert.equal(state().phase, 'bidding');
    },
    /** Their voice starts or stops (the microphone, and the voice service). */
    voice: (on: boolean) => Object.assign(room, { on, at: Date.now() }),
    /** The ears begin a reading of a line of theirs. */
    hears: () => void (room.busy = true),
    /** ...and write it down: the game is given it. */
    heard: (text: string, startedAt: number) => {
      room.busy = false;
      game.onCreatorSaid(text, startedAt);
    },
    /** They say a line out loud, start to end, and the ears write it down just after. */
    says: async (text: string, ms = 900) => {
      const began = Date.now();
      table.voice(true);
      table.hears();
      await pass(ms);
      table.voice(false);
      await pass(100);
      table.heard(text, began);
    },
    cohostBids: (amount: number, audibleMs = 600) => {
      room.cohostUntil = Date.now() + audibleMs;
      return game.onCohostMove('place_bid', { amount }) as { ok: boolean };
    },
    cohostSays: (text: string, audibleMs: number) => {
      room.cohostUntil = Date.now() + audibleMs;
      game.onCohostSaid?.(text);
    },
  };
  return table;
}

/**
 * The teddy bear of 2026-11-27T21-05-06 at t=172.8: their $5, the cohost's "Six dollars.", and the
 * room quiet from when its line ends. Returns when the quiet began.
 */
async function sixStands(t: TestContext, options: GameOptions, extra: Partial<Set> = {}) {
  const tb = table(t, BEAR, options, extra);
  await tb.begin();
  await tb.pass(1000);
  await tb.says('5.', 600);
  assert.deepEqual(tb.state().highBid, { by: 'creator', amount: 5 });
  await tb.pass(200);
  assert.equal(tb.cohostBids(6).ok, true);
  await tb.pass(600);
  return { ...tb, quietFrom: Date.now() };
}

// The window, and what is shown of it.

test('a bid of the cohost the creator does not answer sells after 8 s of quiet by default, and after 5 s in a live session', async (t) => {
  const old = await sixStands(t, BEFORE);
  await old.until(old.quietFrom + 7800);
  assert.equal(old.state().phase, 'bidding');
  await old.until(old.quietFrom + 8200);
  assert.equal(old.sales(), 1);
  assert.equal(old.state().lastResult?.winner, 'cohost');
  t.mock.timers.reset();

  const live = await sixStands(t, LIVE);
  await live.until(live.quietFrom + 4800);
  assert.equal(live.state().phase, 'bidding');
  await live.until(live.quietFrom + 5200);
  assert.equal(live.sales(), 1);
  assert.deepEqual(live.state().lastResult, { item: live.state().lastResult!.item, winner: 'cohost', price: 6 });
});

test('the board shows the last stretch of the count as when it closes, with nothing held, and nothing once they speak', async (t) => {
  const tb = await sixStands(t, LIVE);
  await tb.until(tb.quietFrom + 1800);
  assert.equal(tb.state().closing, undefined, 'not for the first seconds of quiet');
  await tb.until(tb.quietFrom + 2200);
  const closing = tb.state().closing!;
  assert.equal(closing.by, 'cohost');
  assert.equal(closing.held, null);
  assert.ok(Math.abs(closing.until - (tb.quietFrom + 5000)) <= 100, `closes at the end of the window, not ${closing.until - tb.quietFrom}`);
  // They start to talk: the count is broken, and the board says nothing about closing.
  tb.voice(true);
  await tb.pass(200);
  assert.equal(tb.state().closing, undefined);
});

test('the studio board says calmly who a closing lot is going to, or what it waits on, with no seconds counted', async (t) => {
  const names = { creator: 'You', cohost: 'Gremlin' };
  const lines: string[] = [];
  const tb = await sixStands(t, LIVE, { judgeBidOutcome: () => new Promise<Judgement<number>>(() => undefined) });
  assert.equal(closingLine(tb.state().closing, names), null);
  await tb.until(tb.quietFrom + 2500);
  lines.push(closingLine(tb.state().closing, names)!);
  await tb.until(tb.quietFrom + 4600);
  tb.hears();
  await tb.until(tb.quietFrom + 5200);
  lines.push(closingLine(tb.state().closing, names)!);
  tb.heard('I would pay seven for that', tb.quietFrom + 4600);
  await tb.pass(200);
  lines.push(closingLine(tb.state().closing, names)!);
  assert.deepEqual(lines, ['Closing: going to Gremlin', 'Holding a moment: still listening', 'Holding a moment: checking your bid']);
  assert.ok(lines.every((line) => !/\d/.test(line)), 'nothing counted down');
});

// What a sale that has come due waits for.

test('a short bid said quietly just before the close is kept: the sale waits for the ears to write it down', async (t) => {
  // (2026-11-27T21-05-06: his "5." came as the item was about to go, 7.9 s into a quiet of 8. Said under
  // the microphone's gate, a word like that is only in the ears' reading until it is written down.)
  const tb = await sixStands(t, LIVE);
  await tb.until(tb.quietFrom + 4600);
  const began = Date.now();
  tb.hears();
  await tb.until(tb.quietFrom + 5300);
  assert.equal(tb.state().phase, 'bidding', 'the window ran out with the ears on a line of theirs');
  assert.equal(tb.state().closing?.held, 'ears');
  assert.equal(tb.state().closing?.by, 'cohost');
  await tb.until(tb.quietFrom + 5800);
  tb.heard('Seven.', began);
  await tb.pass(1000);
  assert.deepEqual(tb.state().highBid, { by: 'creator', amount: 7 });
  assert.equal(tb.sales(), 0);
  assert.equal(tb.state().closing, undefined);
  t.mock.timers.reset();

  // Where the set cannot say its ears are on a line, the sale goes at the window and the bid is lost.
  const deaf = await sixStands(t, LIVE, { earsBusy: undefined });
  await deaf.until(deaf.quietFrom + 4600);
  const deafBegan = Date.now();
  await deaf.until(deaf.quietFrom + 5800);
  deaf.heard('Seven.', deafBegan);
  await deaf.pass(1000);
  assert.equal(deaf.sales(), 1);
  assert.equal(deaf.state().lastResult?.winner, 'cohost');
});

test('no sale while the ears are writing down a line of theirs, and none held longer than the listening grace', async (t) => {
  const tb = await sixStands(t, LIVE);
  await tb.until(tb.quietFrom + 4000);
  tb.hears(); // ...and the ears stay on it: a long line, or a room they keep reading
  await tb.until(tb.quietFrom + 6900);
  assert.equal(tb.state().phase, 'bidding');
  assert.equal(tb.state().closing?.held, 'ears');
  assert.ok(Math.abs(tb.state().closing!.until - (tb.quietFrom + 7000)) <= 100);
  await tb.until(tb.quietFrom + 7200);
  assert.equal(tb.sales(), 1, 'two seconds past the window at most');
  assert.equal(tb.state().lastResult?.winner, 'cohost');
  t.mock.timers.reset();

  // A shorter grace, given, is kept to.
  const quick = await sixStands(t, { ...LIVE, close: { afterItsBidMs: 5000, listenGraceMs: 800 } });
  await quick.until(quick.quietFrom + 4000);
  quick.hears();
  await quick.until(quick.quietFrom + 5700);
  assert.equal(quick.state().phase, 'bidding');
  await quick.until(quick.quietFrom + 6000);
  assert.equal(quick.sales(), 1);
});

test('a line with the referee holds the sale for as long as its check runs, never past twice maxGraceMs, however the holds take turns', async (t) => {
  // A referee that never answers (the real one gives up after 4 s, twice: see referee.ts).
  const never = () => new Promise<Judgement<number>>(() => undefined);
  const tb = await sixStands(t, LIVE, { judgeBidOutcome: never });
  await tb.until(tb.quietFrom + 4500);
  // Under the microphone's gate, every second and a half: money talk the referee is asked about, the ears between.
  const due = tb.quietFrom + 5000;
  const held: (string | null | undefined)[] = [];
  let soldAt = 0;
  for (let at = due - 300; at < due + 21_000 && !soldAt; at += 1500) {
    await tb.until(at);
    held.push(tb.state().closing?.held);
    tb.hears();
    for (let step = 0; step < 6 && !soldAt; step++) {
      await tb.pass(100);
      if (tb.state().phase !== 'bidding') soldAt = Date.now();
    }
    if (!soldAt) tb.heard('I would pay seven for that', at);
    for (let step = 0; step < 9 && !soldAt; step++) {
      await tb.pass(100);
      if (tb.state().phase !== 'bidding') soldAt = Date.now();
    }
  }
  assert.ok(held.includes('referee'), `held for the referee: ${held}`);
  assert.equal(tb.sales(), 1);
  assert.equal(tb.state().lastResult?.winner, 'cohost');
  // (Each line starts a check of its own, so the referee holds on; the limit is twice maxGraceMs.)
  assert.ok(Math.abs(soldAt - (due + 18_000)) <= 200, `sold ${soldAt - due} ms past the window`);
  t.mock.timers.reset();

  // Measured on its own: held from the moment it came due until maxGraceMs past it, then sold.
  const one = await sixStands(t, { ...LIVE, close: { afterItsBidMs: 5000, maxGraceMs: 3000 } }, { judgeBidOutcome: never });
  await one.until(one.quietFrom + 4600);
  one.hears();
  await one.pass(300);
  one.heard('I would pay seven for that', one.quietFrom + 4600);
  await one.until(one.quietFrom + 5400);
  assert.equal(one.state().closing?.held, 'referee');
  await one.until(one.quietFrom + 7900);
  assert.equal(one.state().phase, 'bidding');
  await one.until(one.quietFrom + 8200);
  assert.equal(one.sales(), 1, 'three seconds past the window, as given');
});

// No answer is not a no.

test('a referee that times out does not forfeit a bid: it is asked again, and the sale waits for the answer', async (t) => {
  // Before: the old referee's timeout was a no, and the sale went at the window (2026-11-20T02-21-31:
  // "for four dollars." came back after 4.4 s as nothing).
  const old = await sixStands(t, LIVE, { judgeBid: () => new Promise((resolve) => setTimeout(() => resolve(null), 4004)) });
  await old.until(old.quietFrom + 3000);
  await old.says('I would pay seven for that');
  await old.until(old.quietFrom + 9500);
  assert.equal(old.sales(), 1);
  assert.equal(old.state().lastResult?.winner, 'cohost');
  t.mock.timers.reset();

  const asked: string[] = [];
  const ruled = answers<number>([4004, TIMED_OUT], [700, { kind: 'yes', value: 7, ms: 700 }]);
  const tb = await sixStands(t, LIVE, { judgeBidOutcome: (line) => (asked.push(line), ruled()) });
  await tb.until(tb.quietFrom + 3000);
  await tb.says('I would pay seven for that');
  // Their voice stopped at +3.9 s: the window runs out at +8.9 s, with the second check still out.
  await tb.until(tb.quietFrom + 9000);
  assert.equal(tb.state().phase, 'bidding');
  assert.equal(tb.state().closing?.held, 'referee');
  await tb.until(tb.quietFrom + 9600);
  assert.deepEqual(asked, ['I would pay seven for that', 'I would pay seven for that']);
  assert.deepEqual(tb.state().highBid, { by: 'creator', amount: 7 });
  assert.equal(tb.sales(), 0);
});

test('a line the referee never rules on keeps the item open and asks them on screen to say it again', async (t) => {
  const tb = await sixStands(t, LIVE, { judgeBidOutcome: answers<number>([4004, TIMED_OUT]) });
  await tb.until(tb.quietFrom + 3000);
  await tb.says('I would pay seven for that');
  await tb.until(tb.quietFrom + 13_000);
  assert.equal(tb.state().phase, 'bidding');
  assert.ok(tb.said.includes('Was that a $7 bid? Say it again to make it count.'), tb.said.join(' | '));
  assert.deepEqual(tb.state().highBid, { by: 'cohost', amount: 6 }, 'nothing is put on the board for them');
  await tb.says('Seven.', 500);
  await tb.pass(300);
  assert.deepEqual(tb.state().highBid, { by: 'creator', amount: 7 });
  t.mock.timers.reset();

  // Said nothing more, it sells as before, one window after the screen asked.
  const quiet = await sixStands(t, LIVE, { judgeBidOutcome: answers<number>([4004, TIMED_OUT]) });
  await quiet.until(quiet.quietFrom + 3000);
  await quiet.says('I would pay seven for that');
  const keptAt = quiet.quietFrom + 4000 + 450 + 2 * 4004;
  await quiet.until(keptAt + 4800);
  assert.equal(quiet.state().phase, 'bidding');
  await quiet.until(keptAt + 5300);
  assert.equal(quiet.sales(), 1);
  assert.equal(quiet.said.filter((line) => line.startsWith('Was that')).length, 1);
});

test('a bid said plainly is read from the words and never waits on the referee', async (t) => {
  let refereed = 0;
  const tb = table(t, deckOf(['A Lamborghini', 'A pet tiger'], 100), LIVE, {
    judgeBidOutcome: async () => (refereed++, { kind: 'no', ms: 1 }),
    judgeBid: async () => (refereed++, null),
  });
  await tb.begin();
  let cohost = 10;
  for (const [said, amount] of [['40.', 40], ['fifty', 50], ["I'll go sixty", 60], ['sixty-five', 65], ['seventy bucks', 70]] as const) {
    tb.cohostBids(cohost);
    await tb.pass(500);
    await tb.says(said, 600);
    assert.deepEqual(tb.state().highBid, { by: 'creator', amount }, said);
    cohost = amount + 2;
  }
  await tb.pass(1000);
  assert.equal(refereed, 0);
});

test('a quick model that times out on a call for the next one is asked again, and its yes moves the game', async (t) => {
  // 2026-11-27T21-11-16 t=147.7: "Got the rock who else", with the last thing sold. The thought took
  // 4004 ms and came back as nothing, read as a no.
  const thought = logged('2026-11-27T21-11-16-auction-close.jsonl').find((entry) => entry.type === 'thought' && entry.asked?.includes('Got the rock'))!;
  assert.equal(thought.reply, null);
  assert.ok(thought.ms! > 4000);
  const line = 'Got the rock who else';
  assert.equal(thought.asked, `The creator said: "${line}"`);

  const scene = async (extra: Partial<Set>) => {
    const tb = table(t, LIFT, { ...LIVE, order: LIFT.items.map((item) => item.id) }, extra);
    await tb.begin();
    tb.cohostBids(5);
    await tb.pass(500);
    tb.game.onAction({ kind: 'let-go' });
    assert.equal(tb.state().phase, 'sold');
    // A room that is not quiet: only a request brings the next one before long.
    tb.room.noisy = true;
    const before = tb.read.length;
    await tb.pass(1000);
    tb.game.onCreatorSaid(line, Date.now() - 2300);
    return { ...tb, before };
  };
  const old = await scene({ think: () => new Promise((resolve) => setTimeout(() => resolve(null), thought.ms!)) });
  await old.pass(9000);
  assert.equal(old.read.length, old.before, 'before: taken for a no, nothing moves');
  t.mock.timers.reset();

  const asked: string[] = [];
  const moves = answers<string>([thought.ms!, TIMED_OUT], [600, { kind: 'yes', value: 'YES', ms: 600 }]);
  const tb = await scene({ thinkOutcome: (system, user) => (system === MOVES_ON_JUDGE && asked.push(user), moves()) });
  await tb.pass(thought.ms! + 600 + 3000);
  assert.deepEqual(asked, [thought.asked, thought.asked]);
  assert.equal(tb.read.length, tb.before + 1, 'the next one is read');
  assert.equal(tb.state().phase, 'bidding');
});

test('a quick model that gives no answer twice on a call for the next one is not taken for a no: they are asked on screen, and "next" moves the game', async (t) => {
  const line = 'Got the rock who else';
  const scene = async (extra: Partial<Set>) => {
    const tb = table(t, LIFT, { ...LIVE, order: LIFT.items.map((item) => item.id) }, extra);
    await tb.begin();
    tb.cohostBids(5);
    await tb.pass(500);
    tb.game.onAction({ kind: 'let-go' });
    tb.room.noisy = true;
    const before = tb.read.length;
    await tb.pass(1000);
    tb.game.onCreatorSaid(line, Date.now() - 2300);
    return { ...tb, before };
  };
  const asked: string[] = [];
  const tb = await scene({ thinkOutcome: (system) => (system === MOVES_ON_JUDGE && asked.push(system), answers<string>([4004, TIMED_OUT])()) });
  await tb.pass(2 * 4004 + 500);
  assert.equal(asked.length, 2, 'asked once more, then no more');
  const ask = 'Want the next one? Say "next".';
  assert.deepEqual(tb.said.filter((text) => text === ask), [ask], 'asked on screen, once');
  assert.equal(tb.read.length, tb.before, 'nothing moved on a guess');
  await tb.says('Next.', 400);
  await tb.pass(3000);
  assert.equal(tb.read.length, tb.before + 1, 'the next one is read');
  t.mock.timers.reset();

  // With no quick model at all the words alone decide, as they always did: nothing is asked on screen.
  const bare = await scene({ thinkOutcome: async () => ({ kind: 'unknown', why: 'no-model', ms: 0 }) });
  await bare.pass(3000);
  assert.equal(bare.said.filter((text) => text.startsWith('Want the next one')).length, 0);
});

// His own call to end the bidding.

/**
 * A stretch of a logged session played again from its first reader line, up to its first sale: their
 * voice from you-start to you-stop, the ears on a line from its first reading to the final one, each
 * final line given to the game as it was then, the cohost's bids as the board showed them, and its lines
 * audible for a moment after. When, on the logged clock, the item sold and the next one was read.
 */
async function replayed(t: TestContext, name: string, deck: Deck, options: GameOptions, extra: Partial<Set> = {}) {
  const lines = logged(name);
  const first = lines.find((entry) => entry.type === 'reader')!;
  const sale = lines.find((entry) => entry.type === 'sound' && entry.name === 'sale')!;
  const tb = table(t, deck, { ...options, order: deck.items.map((item) => item.id) }, extra);
  await tb.begin();
  const zero = Date.now() - first.t * 1000;
  const clock = (sec: number) => zero + Math.round(sec * 1000);
  const marks = { began: Date.now(), soldAt: 0, readAtSale: 0, nextAt: 0 };
  const watch = async (to: number) => {
    while (Date.now() < to) {
      await tb.pass(100);
      if (!marks.soldAt && tb.state().phase !== 'bidding') Object.assign(marks, { soldAt: Date.now(), readAtSale: tb.read.length });
      if (marks.soldAt && !marks.nextAt && tb.read.length > marks.readAtSale) marks.nextAt = Date.now();
    }
  };
  for (const entry of lines.filter((line) => line.t > first.t && line.t < sale.t)) {
    await watch(clock(entry.t));
    if (entry.type === 'you-start') {
      marks.began = Date.now();
      tb.voice(true);
    } else if (entry.type === 'you-stop') tb.voice(false);
    else if (entry.type === 'ears-hearing') tb.hears();
    else if (entry.type === 'you-text' && entry.text) tb.heard(entry.text, marks.began);
    else if (entry.type === 'cohost-said' && entry.text) tb.cohostSays(entry.text, Math.max(600, entry.text.split(/\s+/).length * 300));
    else if (entry.type === 'game' && entry.highBid?.by === 'cohost' && tb.state().phase === 'bidding' && tb.state().highBid?.amount !== entry.highBid.amount) tb.cohostBids(entry.highBid.amount);
  }
  await watch(clock(sale.t) + 8000);
  const at = (ms: number) => (ms ? Math.round((ms - zero) / 100) / 10 : null);
  return { lines, tb, sale: sale.t, soldAt: at(marks.soldAt), nextAt: at(marks.nextAt) };
}

test('replayed, 2026-11-27T21-11-16: "Alright, let\'s see what\'s next." with the cohost\'s $2 standing ends the bidding then, not 9.6 s later', async (t) => {
  const call = logged('2026-11-27T21-11-16-auction-close.jsonl').find((entry) => entry.type === 'you-text' && entry.text === "Alright, let's see what's next.")!;
  const old = await replayed(t, '2026-11-27T21-11-16-auction-close.jsonl', LIFT, BEFORE, { judgeBidOutcome: async () => ({ kind: 'no', ms: 1500 }) });
  assert.ok(old.sale - call.t > 9, 'as logged: the sale came 9.6 s after the call');
  // With the timings it had then, the call itself ends it: sold to the cohost for its $2 as it is heard,
  // and the next thing comes on the first breath after.
  assert.ok(old.soldAt !== null && old.soldAt - call.t <= 0.2 && old.soldAt >= call.t, `sold at ${old.soldAt}`);
  assert.deepEqual(old.tb.state().players.cohost.lineup.map((slot) => [slot.item.name, slot.price]), [['A stand-up comedian', 2]]);
  assert.ok(old.nextAt !== null && old.nextAt - call.t <= 4, `the next one read at ${old.nextAt}, logged 40.3`);
  t.mock.timers.reset();

  // In a live session now the same: the 5 s window from the end of its "Two." would have run out at 20.5,
  // and his voice came at 20.2.
  const live = await replayed(t, '2026-11-27T21-11-16-auction-close.jsonl', LIFT, LIVE, { judgeBidOutcome: async () => ({ kind: 'no', ms: 1500 }) });
  assert.ok(live.soldAt !== null && live.soldAt - call.t <= 0.2 && live.soldAt >= call.t, `sold at ${live.soldAt}`);
  assert.ok(live.nextAt !== null && live.nextAt - call.t <= 4, `the next one read at ${live.nextAt}`);
});

test('replayed, 2026-11-27T21-05-06: "Alright, let\'s see what\'s the last item. What are we waiting on?" with the cohost\'s $6 standing ends it then, not 16 s later', async (t) => {
  const call = logged('2026-11-27T21-05-06-auction-close.jsonl').find((entry) => entry.type === 'you-text' && entry.text?.startsWith("Alright, let's see"))!;
  for (const options of [BEFORE, LIVE]) {
    const run = await replayed(t, '2026-11-27T21-05-06-auction-close.jsonl', BEAR, options);
    assert.ok(run.sale - call.t > 15, 'as logged: the sale came 16 s after the call');
    assert.ok(run.soldAt !== null && run.soldAt <= call.t + 0.2, `sold at ${run.soldAt}`);
    assert.deepEqual(run.tb.state().players.cohost.lineup.map((slot) => [slot.item.name, slot.price]), [['Your childhood teddy bear', 6]]);
    assert.deepEqual(run.tb.state().players.creator.lineup, [], 'his $5 was beaten, and nothing of his was taken');
    t.mock.timers.reset();
  }
});

test('a call to end the bidding is a fixed set of words: talk to the cohost with the same words, or "next" as the item comes in, is not one', async (t) => {
  const tb = await sixStands(t, LIVE);
  // Chatty enough that the window never runs out.
  for (const said of ['What will you buy next?', "I'm sold on the bear.", 'Hurry up.', 'Next time I win.']) {
    await tb.says(said, 800);
    await tb.pass(1500);
    assert.equal(tb.state().phase, 'bidding', said);
  }
  await tb.says('Sold.', 400);
  assert.equal(tb.state().phase, 'sold', '"Sold." ends it');
  assert.equal(tb.state().lastResult?.winner, 'cohost');
  t.mock.timers.reset();

  // The same "next" that brought the item in, written down a second time just after, does not throw it away.
  const early = table(t, BEAR, LIVE);
  await early.begin();
  early.cohostBids(1);
  await early.pass(800);
  await early.says("Let's see what's next.", 600);
  assert.equal(early.state().phase, 'bidding');
});

test('his "Sold." on his own standing bid makes it his once the cohost has had its say', async (t) => {
  const tb = table(t, BEAR, LIVE);
  await tb.begin();
  tb.cohostBids(4);
  await tb.pass(1000);
  await tb.says('Five.', 500);
  const bidAt = Date.now();
  assert.deepEqual(tb.state().highBid, { by: 'creator', amount: 5 });
  await tb.pass(600);
  await tb.says('Sold. Going once, going twice, sold!', 1200);
  assert.equal(tb.state().phase, 'bidding', 'not over the cohost: it may still answer');
  // Their voice stopped 1.8 s after the bid, so the window would run out at 6.8 s: the call is sooner.
  await tb.until(bidAt + 4300);
  assert.equal(tb.state().phase, 'sold');
  assert.deepEqual(tb.state().lastResult && { winner: tb.state().lastResult!.winner, price: tb.state().lastResult!.price }, { winner: 'creator', price: 5 });
});

test('his "Sold." with the ears still on a line holds the sale for the listening grace, not until the window, and the board is not redrawn every tick', async (t) => {
  // (A review probe: the count before a sale, being only for the cohost's bids, cleared the closing his
  // call had made due on every tick, so the hold began again each time and never ran out.)
  let publishes = 0;
  const tb = table(t, BEAR, LIVE, { publish: () => void publishes++ });
  await tb.begin();
  tb.cohostBids(4);
  await tb.pass(1000);
  await tb.says('Five.', 500);
  const bidAt = Date.now();
  await tb.pass(600);
  await tb.says('Sold. Going once, going twice, sold!', 1200);
  tb.hears(); // ...and the ears stay on something after it, and never write it down
  // The call can be taken 4 s after his bid (the cohost has had time to answer): it is held for the ears.
  await tb.until(bidAt + 4300);
  assert.equal(tb.state().phase, 'bidding');
  assert.equal(tb.state().closing?.held, 'ears');
  const heldUntil = tb.state().closing!.until;
  const before = publishes;
  await tb.until(bidAt + 5500);
  assert.equal(tb.state().closing?.until, heldUntil, 'the hold keeps the limit it began with');
  assert.ok(publishes - before <= 2, `published ${publishes - before} times while held`);
  // The listening grace (2 s) from when the call came due, well before his 5 s window would have run out.
  await tb.until(bidAt + 4000 + 2000 + 200);
  assert.equal(tb.state().phase, 'sold');
  assert.equal(tb.state().lastResult?.winner, 'creator');
});

test("a live session closes adaptively unless switched off; then on the game's own 8 s unless a shorter window is set, and a typo is not a window", () => {
  const from = (vars: Record<string, string>) => closeWindowFrom((key) => vars[key]);
  const ADAPTIVE_ON = { adaptive: { quietMs: 4000, liveMs: 6000 } };
  assert.deepEqual(from({}), ADAPTIVE_ON, 'left alone: the adaptive close (2026-12-05)');
  assert.deepEqual(from({ YAPPED_CLOSE_ADAPTIVE: 'off' }), {}, "switched off: the game's own timings");
  // (A fixed window set by hand, with the switch blank, is kept as the fixed close it was set as.)
  assert.deepEqual(from({ YAPPED_CLOSE_AFTER_ITS_BID_MS: '5000' }), { afterItsBidMs: 5000 });
  assert.deepEqual(from({ YAPPED_CLOSE_AFTER_ITS_BID_MS: ' 6000 ', YAPPED_CLOSE_AFTER_MS: '4000' }), { afterItsBidMs: 6000, afterMs: 4000 });
  // (A typo is not a window: it neither changes the fixed close nor turns the adaptive one off.)
  for (const typo of ['5', 'five', '-5000', '600000', '']) {
    assert.deepEqual(from({ YAPPED_CLOSE_AFTER_ITS_BID_MS: typo }), ADAPTIVE_ON, typo);
    assert.deepEqual(from({ YAPPED_CLOSE_ADAPTIVE: 'off', YAPPED_CLOSE_AFTER_ITS_BID_MS: typo }), {}, typo);
  }
});

test('the line that keeps him company while he weighs its bid still comes before the sale, at 8 s and at 5 s', async (t) => {
  // (At 5 s the sale was tested first on the tick the lean came due, and the lean was never said.)
  t.mock.method(Math, 'random', () => 0.9); // not the one time in six it says nothing
  for (const options of [BEFORE, LIVE]) {
    const cues: { text: string; at: number }[] = [];
    const tb = await sixStands(t, options, { cue: (text) => void cues.push({ text, at: Date.now() }) });
    const window = options.close?.afterItsBidMs ?? 8000;
    await tb.until(tb.quietFrom + window + 400);
    const lean = cues.find((cue) => cue.text.startsWith('They are thinking about your $6'));
    assert.ok(lean, `a lean with the ${window} ms window`);
    assert.equal(tb.sales(), 1);
    assert.ok(lean.at - tb.quietFrom <= window - 2500, `the lean at ${lean.at - tb.quietFrom} ms, the sale at ${window}`);
    t.mock.timers.reset();
  }
});
