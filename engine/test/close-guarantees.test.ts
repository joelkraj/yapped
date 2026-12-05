import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { AuctionState, Deck } from '@yapped/shared';
import { closeStep, closeTimings, closeWindowFrom, holdFor, refereeUntil } from '../src/game/close-window.js';
import { createGame, type GameOptions, type Judgement, type Set } from '../src/game/game.js';

/**
 * What the gavel never does, with the close a live session gets when nothing is set in the env (the
 * adaptive close since 2026-12-05, closeWindowFrom with no keys, as socket.ts makes it):
 * - it never sells over a bid in flight: one being said and not yet written down, one with the referee,
 *   or a reply of the cohost's being made that carries its own bid;
 * - it never sells while either of them is talking: the creator's microphone, or the cohost's voice;
 * - it never sells while a ruling of the referee's is still to come.
 * Played on node:test's clock, the game ticking every tenth of a second as socket.ts ticks it, on a set
 * whose room is modelled as the session reports it (see auction-close.test.ts).
 */

const START = Date.parse('2026-12-05T12:00:00Z');
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
/** The live session's options with nothing set in the env. */
const LIVE: GameOptions = { moveFirst: true, spokenMoves: true, close: closeWindowFrom(() => undefined) };
const TIMED_OUT = { kind: 'unknown', why: 'timeout', ms: 4004 } as const;

const DECK: Deck = {
  id: 'guarantees',
  title: 'Mystery $20 draft',
  format: 'blind-auction',
  goal: "meeting your partner's parents",
  budget: 20,
  slots: 4,
  items: ['Your childhood teddy bear', 'A Lamborghini', 'A bunch of flowers', 'A pet tiger', 'A fog machine'].map((name, i) => ({ id: `i${i}`, name })),
};

function table(t: TestContext, extra: Partial<Set> = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  /** Their voice (on, or off since `at`), the cohost's voice until `cohostUntil`, a reply of its being made, and the ears on a line. */
  const room = { on: false, at: START - 60_000, cohostUntil: 0, making: false, busy: false };
  const sounds: string[] = [];
  const voice = () => room.making || Date.now() < room.cohostUntil;
  const set: Set = {
    announce: () => undefined,
    read: () => 0,
    sound: (name) => sounds.push(name),
    cue: () => undefined,
    publish: () => undefined,
    recentLines: () => ['Ready to lose?'],
    interject: () => undefined,
    creatorTalkingFor: () => (room.on ? Date.now() - room.at : 0),
    voicesSounding: voice,
    // (As socket.ts: nothing is quiet while anyone's voice is on or a reply is being made.)
    quietFor: () => (room.on || voice() ? 0 : Date.now() - Math.max(room.at, room.cohostUntil)),
    micQuietFor: () => (room.on ? 0 : Date.now() - room.at),
    earsOn: () => true,
    earsBusy: () => room.busy,
    pace: () => 1,
    judgeBid: async () => null,
    ...extra,
  };
  const game = createGame(DECK, set, 'Gremlin', [], LIVE);
  const state = () => game.state() as AuctionState;
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      t.mock.timers.tick(Math.min(100, left));
      game.tick();
      await settle();
    }
  };
  const tb = {
    game,
    room,
    state,
    pass,
    until: (at: number) => pass(Math.max(0, at - Date.now())),
    sales: () => sounds.filter((name) => name === 'sale').length,
    begin: async () => {
      game.start();
      await pass(3000);
      assert.equal(state().phase, 'bidding');
    },
    voice: (on: boolean) => Object.assign(room, { on, at: Date.now() }),
    says: async (text: string, ms = 900) => {
      const began = Date.now();
      Object.assign(room, { on: true, at: Date.now(), busy: true });
      await pass(ms);
      Object.assign(room, { on: false, at: Date.now() });
      const stopped = Date.now();
      await pass(100);
      room.busy = false;
      game.onCreatorSaid(text, began);
      return stopped;
    },
    cohostBids: (amount: number, audibleMs = 600) => {
      room.cohostUntil = Date.now() + audibleMs;
      return game.onCohostMove('place_bid', { amount }) as { ok: boolean };
    },
  };
  return tb;
}

/** Their $5, then the cohost's $6, its line over: returns when the quiet began (the live window is 6 s). */
async function sixStands(t: TestContext, extra: Partial<Set> = {}) {
  const tb = table(t, extra);
  await tb.begin();
  await tb.pass(1000);
  await tb.says('5.', 600);
  assert.deepEqual(tb.state().highBid, { by: 'creator', amount: 5 });
  await tb.pass(200);
  assert.equal(tb.cohostBids(6).ok, true);
  tb.game.onCohostSaid?.('Six.');
  await tb.pass(600);
  return { ...tb, quietFrom: Date.now() };
}

test('the recording configuration: with nothing set, a live session gets the adaptive close; YAPPED_CLOSE_ADAPTIVE=off is the fixed 8 s / 5 s', () => {
  assert.deepEqual(LIVE.close, { adaptive: { quietMs: 4000, liveMs: 6000 } });
  const fixed = closeTimings(closeWindowFrom((key) => (key === 'YAPPED_CLOSE_ADAPTIVE' ? 'off' : undefined)));
  assert.equal(fixed.afterItsBidMs, 8000);
  assert.equal(fixed.afterMs, 5000);
  // An env that kept the old opt-in close off another way keeps the fixed close; anything else is adaptive.
  for (const value of ['off', 'OFF', 'fixed', 'no', 'false', '0', 'disabled']) {
    assert.equal(closeWindowFrom((key) => (key === 'YAPPED_CLOSE_ADAPTIVE' ? value : undefined)).adaptive, undefined, value);
  }
  for (const value of ['', 'on', 'yes', 'true', '1']) {
    assert.deepEqual(closeWindowFrom((key) => (key === 'YAPPED_CLOSE_ADAPTIVE' ? value : undefined)).adaptive, { quietMs: 4000, liveMs: 6000 }, value);
  }
});

// 1. Never over a bid in flight.

test('a bid being said under the gavel, not yet written down, is never sold over: the sale waits for the ears, and the bid stands', async (t) => {
  const tb = await sixStands(t);
  // A quiet "seven" at 5.8 s of the 6: under the microphone's gate, only the ears have it.
  await tb.until(tb.quietFrom + 5800);
  const began = Date.now();
  tb.room.busy = true;
  await tb.until(tb.quietFrom + 7000);
  assert.equal(tb.state().phase, 'bidding');
  assert.equal(tb.state().closing?.held, 'ears');
  tb.room.busy = false;
  tb.game.onCreatorSaid('Seven.', began);
  await tb.pass(500);
  assert.deepEqual(tb.state().highBid, { by: 'creator', amount: 7 });
  assert.equal(tb.sales(), 0);
});

test('a bid said out loud as the window runs out is never sold over: their voice breaks the count', async (t) => {
  const tb = await sixStands(t);
  await tb.until(tb.quietFrom + 5700);
  await tb.says('Okay fine, seven dollars', 1800);
  assert.equal(tb.sales(), 0, 'nothing sold while they said it');
  assert.deepEqual(tb.state().highBid, { by: 'creator', amount: 7 });
});

test("the cohost's own bid in flight is never sold over: while its reply is being made, nothing sells, and the bid it carries counts", async (t) => {
  const tb = table(t);
  await tb.begin();
  await tb.says('Five.', 500);
  // Its answer is being made from 3.9 s into the quiet (the 4 s window for their bid), for 3 s.
  const quietFrom = Date.now();
  await tb.until(quietFrom + 3900);
  assert.equal(tb.state().phase, 'bidding');
  tb.room.making = true;
  await tb.until(quietFrom + 6900);
  assert.equal(tb.sales(), 0, 'not sold while its reply was being made');
  tb.room.making = false;
  assert.equal(tb.cohostBids(6).ok, true, 'its raise counts');
  assert.deepEqual(tb.state().highBid, { by: 'cohost', amount: 6 });
});

// 2. Never while either of them is talking.

test('a long stretch of their talk never has the lot sold under it; the window starts again after it', async (t) => {
  const tb = await sixStands(t);
  await tb.until(tb.quietFrom + 3000);
  const stopped = await tb.says('Nobody in their right mind would ever pay that for a bear, I mean come on, look at it', 12_000);
  assert.equal(tb.sales(), 0, 'not under twelve seconds of their talk');
  await tb.until(stopped + 5700);
  assert.equal(tb.state().phase, 'bidding', 'the live window counts from the end of their talk');
  await tb.until(stopped + 6500);
  assert.equal(tb.sales(), 1);
});

test("a long line of the cohost's never has the lot sold under it", async (t) => {
  const tb = await sixStands(t);
  await tb.until(tb.quietFrom + 3000);
  tb.room.cohostUntil = Date.now() + 10_000;
  tb.game.onCohostSaid?.('Look, the bear is a family heirloom, and I am the family now, so I will be keeping it.');
  await tb.until(tb.room.cohostUntil);
  assert.equal(tb.sales(), 0);
});

test('a bid of the cohost they cannot beat waits for a breath: it is not sold over them talking at 6 s', async (t) => {
  const tb = table(t);
  await tb.begin();
  assert.equal(tb.cohostBids(20).ok, true);
  await tb.pass(500);
  // They argue from half a second in, for nine seconds straight.
  tb.voice(true);
  await tb.pass(9000);
  assert.equal(tb.sales(), 0, 'not sold over them at 6 s');
  tb.voice(false);
  await tb.pass(1600);
  assert.equal(tb.sales(), 1, 'sold at their breath');
  assert.equal(tb.state().lastResult?.winner, 'cohost');
});

test('a bid of theirs the cohost cannot beat waits for a breath too: it is not sold over them talking at 8 s, and goes at their breath', async (t) => {
  const tb = table(t);
  await tb.begin();
  await tb.says('Twenty.', 600);
  assert.deepEqual(tb.state().highBid, { by: 'creator', amount: 20 });
  await tb.pass(300);
  // They talk on from just after their bid, for eleven seconds straight; the cohost says nothing.
  tb.voice(true);
  await tb.pass(11_000);
  assert.equal(tb.sales(), 0, 'not sold over them at 4 s or 8 s');
  tb.voice(false);
  await tb.pass(600);
  assert.equal(tb.sales(), 1, 'sold at their breath');
  assert.equal(tb.state().lastResult?.winner, 'creator');
});

test('a bid of theirs the cohost cannot beat still sells over talk that never stops, after 15 s', async (t) => {
  const tb = table(t);
  await tb.begin();
  await tb.says('Twenty.', 600);
  const bidAt = Date.now();
  tb.voice(true);
  await tb.until(bidAt + 14_500);
  assert.equal(tb.sales(), 0);
  await tb.until(bidAt + 16_000);
  assert.equal(tb.sales(), 1);
  assert.equal(tb.state().lastResult?.winner, 'creator');
});

test("the one-minute backstop waits for the cohost's voice to end, and a raise it says in it still counts", async (t) => {
  const tb = table(t);
  await tb.begin();
  await tb.says('Five.', 500);
  const bidAt = Date.now();
  // Never a quiet: the cohost's floor is taken from here to 71.5 s (it makes and says replies back to back).
  tb.room.making = true;
  await tb.until(bidAt + 71_000);
  assert.equal(tb.state().phase, 'bidding', 'the backstop came due at 70 s, but its voice is on');
  assert.equal(tb.state().closing?.held, 'speech');
  tb.room.making = false;
  assert.equal(tb.cohostBids(6).ok, true, 'its raise, made in the line the sale waited for, counts');
  assert.deepEqual(tb.state().highBid, { by: 'cohost', amount: 6 });
});

// 3. Never while the referee has yet to rule.

test('a line written down in the last moment of the ears hold keeps the sale held through both tries of the referee, and its bid counts', async (t) => {
  // (Before 2026-12-05 the referee's hold ended maxGraceMs after the sale came due, whatever began when:
  // this line, written down 1.9 s into the ears hold, had its second try cut short and the lot sold.)
  const asked: number[] = [];
  const rulings: [number, Judgement<number>][] = [
    [4004, TIMED_OUT],
    [3800, { kind: 'yes', value: 7, ms: 3800 }],
  ];
  const tb = await sixStands(t, {
    judgeBidOutcome: () => {
      asked.push(Date.now());
      const [ms, ruling] = rulings.shift()!;
      return new Promise((resolve) => setTimeout(() => resolve(ruling), ms));
    },
  });
  const due = tb.quietFrom + 6000;
  await tb.until(due - 200);
  const began = Date.now();
  tb.room.busy = true;
  await tb.until(due + 1900);
  assert.equal(tb.state().closing?.held, 'ears');
  tb.room.busy = false;
  tb.game.onCreatorSaid('I would pay seven for that', began);
  await tb.until(due + 9500);
  assert.equal(tb.state().phase, 'bidding', 'past maxGraceMs from the due moment, the ruling is still to come: held');
  assert.equal(tb.state().closing?.held, 'referee');
  await tb.until(due + 11_000);
  assert.equal(asked.length, 2);
  assert.deepEqual(tb.state().highBid, { by: 'creator', amount: 7 });
  assert.equal(tb.sales(), 0);
});

test('the holds, one at a time: a referee check holds for its whole run, a voice for as long as it sounds, each with a limit', () => {
  const timings = closeTimings();
  const room = { refereePending: false, earsBusy: false, earsAreTheRoom: false, talkingMs: 0, micQuietMs: 60_000, micIsTheRoom: false, wordsAgoMs: 60_000 };
  assert.equal(holdFor(room), null);
  assert.equal(holdFor({ ...room, voicesSounding: true }), 'speech', "the cohost's voice, or a reply being made");
  assert.equal(holdFor({ ...room, talkingMs: 800 }), 'speech');
  assert.equal(holdFor({ ...room, earsBusy: true }), 'ears');
  assert.equal(holdFor({ ...room, refereePending: true, voicesSounding: true }), 'referee');
  // A check begun before the sale came due: the old limit. One begun after: its own run, up to twice the limit.
  assert.equal(refereeUntil(10_000, 9_000, 9000), 19_000);
  assert.equal(refereeUntil(10_000, 12_000, 9000), 21_000);
  assert.equal(refereeUntil(10_000, 25_000, 9000), 28_000);
  // A voice holds past the listening grace, to maxGraceMs; a creator's speech hold only for the grace.
  const voiced = closeStep(null, { now: 10_000, lot: 1, by: 'cohost', held: 'speech', timings, voice: true });
  assert.equal(voiced.sell, false);
  assert.equal(voiced.closing.until, 10_000 + timings.maxGraceMs);
  const spoken = closeStep(null, { now: 10_000, lot: 1, by: 'cohost', held: 'speech', timings });
  assert.equal(spoken.closing.until, 10_000 + timings.listenGraceMs);
});
