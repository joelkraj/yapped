import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { AuctionState, Deck } from '@yapped/shared';
import { ADAPTIVE_DEFAULTS, closeWindowFrom, liveTalk, needleAfter, quietNeeded, thinksAloud } from '../src/game/close-window.js';
import { createGame, type GameOptions, type Set } from '../src/game/game.js';

/**
 * The adaptive auction close (on unless YAPPED_CLOSE_ADAPTIVE=off, since 2026-12-05): a standing bid sells
 * after a short quiet when nothing is going on, and waits longer while the talk about it is live (their
 * turn to answer the cohost's bid, a question in the air, them thinking out loud, the two talking over
 * each other). Switched off, the fixed windows are unchanged (auction-close.test.ts pins those).
 */

const START = Date.parse('2026-12-04T12:00:00Z');
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const ADAPTIVE: GameOptions = { moveFirst: true, spokenMoves: true, close: { adaptive: { ...ADAPTIVE_DEFAULTS } } };

const BEAR: Deck = {
  id: 'adaptive',
  title: 'Mystery $20 draft',
  format: 'blind-auction',
  goal: "meeting your partner's parents",
  budget: 20,
  slots: 4,
  items: ['Your childhood teddy bear', 'A Lamborghini', 'A bunch of flowers', 'A pet tiger', 'A fog machine'].map((name, i) => ({ id: `i${i}`, name })),
};

/** A game on a set whose room is the creator's voice, the cohost's audible line, and the ears (as auction-close.test.ts). */
function table(t: TestContext, options: GameOptions, extra: Partial<Set> = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START });
  const room = { on: false, at: START - 60_000, cohostUntil: 0, busy: false };
  const sounds: string[] = [];
  const cues: { text: string; at: number; stillTrue?: () => boolean }[] = [];
  const set: Set = {
    announce: () => undefined,
    read: () => 0,
    sound: (name) => sounds.push(name),
    cue: (text, _respond, _delay, when) => void cues.push({ text, at: Date.now(), ...(when?.stillTrue ? { stillTrue: when.stillTrue } : {}) }),
    publish: () => undefined,
    recentLines: () => ['Ready to lose?'],
    interject: () => undefined,
    creatorTalkingFor: () => (room.on ? Date.now() - room.at : 0),
    voicesSounding: () => Date.now() < room.cohostUntil,
    quietFor: () => (room.on || Date.now() < room.cohostUntil ? 0 : Date.now() - Math.max(room.at, room.cohostUntil)),
    micQuietFor: () => (room.on ? 0 : Date.now() - room.at),
    earsOn: () => true,
    earsBusy: () => room.busy,
    pace: () => 1,
    judgeBid: async () => null,
    ...extra,
  };
  const game = createGame(BEAR, set, 'Gremlin', [], options);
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
    cues,
    state,
    pass,
    until: (at: number) => pass(Math.max(0, at - Date.now())),
    sales: () => sounds.filter((name) => name === 'sale').length,
    begin: async () => {
      game.start();
      await pass(3000);
      assert.equal(state().phase, 'bidding');
    },
    /** They say a line, start to end; the ears write it down just after. Returns when their voice stopped. */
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
    cohostSays: (text: string, audibleMs: number) => {
      room.cohostUntil = Date.now() + audibleMs;
      game.onCohostSaid?.(text);
    },
  };
  return tb;
}

/** Their $5, then the cohost's $6, its line over: returns when the quiet began. */
async function sixStands(t: TestContext, options: GameOptions = ADAPTIVE, extra: Partial<Set> = {}) {
  const tb = table(t, options, extra);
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

// The switch.

test('the adaptive close is on unless switched off (2026-12-05), and its numbers stay inside 3-5 s of quiet and 8 s live', () => {
  const from = (vars: Record<string, string>) => closeWindowFrom((key) => vars[key]);
  assert.deepEqual(from({}), { adaptive: { quietMs: 4000, liveMs: 6000 } }, 'left alone: the adaptive close');
  assert.deepEqual(from({ YAPPED_CLOSE_ADAPTIVE: '' }), { adaptive: { quietMs: 4000, liveMs: 6000 } });
  // The one setting that brings back the fixed 8 s / 5 s close.
  assert.deepEqual(from({ YAPPED_CLOSE_ADAPTIVE: 'off' }), {}, "switched off: the game's own 8 s and 5 s");
  assert.deepEqual(from({ YAPPED_CLOSE_ADAPTIVE: ' OFF ' }), {});
  // A fixed window set by hand with the switch blank stays the fixed close it was; "on" puts the adaptive one beside it.
  assert.deepEqual(from({ YAPPED_CLOSE_AFTER_ITS_BID_MS: '5000' }), { afterItsBidMs: 5000 });
  assert.deepEqual(from({ YAPPED_CLOSE_ADAPTIVE: 'on' }), { adaptive: { quietMs: 4000, liveMs: 6000 } });
  assert.deepEqual(from({ YAPPED_CLOSE_ADAPTIVE: ' ON ', YAPPED_CLOSE_QUIET_MS: '3000', YAPPED_CLOSE_LIVE_MS: '7000' }), { adaptive: { quietMs: 3000, liveMs: 7000 } });
  // (A quiet outside 3-5 s, or a live window under the quiet or past 8 s, is a typo: the default is kept.)
  assert.deepEqual(from({ YAPPED_CLOSE_ADAPTIVE: 'on', YAPPED_CLOSE_QUIET_MS: '1500', YAPPED_CLOSE_LIVE_MS: '20000' }), { adaptive: { quietMs: 4000, liveMs: 6000 } });
  assert.deepEqual(from({ YAPPED_CLOSE_ADAPTIVE: 'on', YAPPED_CLOSE_QUIET_MS: '5000', YAPPED_CLOSE_LIVE_MS: '4500' }), { adaptive: { quietMs: 5000, liveMs: 6000 } });
  // The fixed switch and the adaptive one sit side by side.
  assert.deepEqual(from({ YAPPED_CLOSE_ADAPTIVE: 'on', YAPPED_CLOSE_AFTER_ITS_BID_MS: '5000' }), { afterItsBidMs: 5000, adaptive: { quietMs: 4000, liveMs: 6000 } });
});

// What counts as the talk still going on.

test('the talk about a bid is live while it is their turn to answer the cohost, a question is in the air, or they think out loud', () => {
  const bidAt = 100_000;
  const now = bidAt + 3000;
  const base = { now, bidAt, overlapAt: 0 };
  // The cohost bid and they have said nothing since: they are weighing it.
  assert.equal(liveTalk({ ...base, by: 'cohost', creator: { text: '5.', at: bidAt - 2000 }, cohost: { text: 'Six.', at: bidAt } }), 'weighing');
  // They answered, and the cohost has had the last word since: their turn again (2026-11-20T20-07-01, "five?" after 4.7 s).
  assert.equal(liveTalk({ ...base, by: 'cohost', creator: { text: 'What are you laughing at?', at: bidAt + 1000 }, cohost: { text: "He's anchoring my entire lineup.", at: bidAt + 2000 } }), 'weighing');
  // ...but where the cohost is only opening at nothing (noLean), its bid is not one they are weighing.
  assert.equal(liveTalk({ ...base, by: 'cohost', noLean: true, creator: null, cohost: { text: 'Zero.', at: bidAt } }), null);
  // They had the last word on the cohost's bid, and it was a plain statement: still theirs to weigh, never
  // the short window (review of 2026-12-04: it sold 4 s after their line, with the lean 2 s after it).
  assert.equal(liveTalk({ ...base, by: 'cohost', creator: { text: 'Nobody needs a teddy bear.', at: bidAt + 2000 }, cohost: { text: 'Six.', at: bidAt } }), 'weighing');
  // On their own bid, a plain statement after the cohost's line: nothing is going on.
  assert.equal(liveTalk({ ...base, by: 'creator', creator: { text: 'Seven.', at: bidAt }, cohost: { text: 'Hm, okay.', at: bidAt + 1000 } }), null);
  // A question either way, unanswered.
  assert.equal(liveTalk({ ...base, by: 'creator', creator: { text: 'Seven.', at: bidAt }, cohost: { text: 'Seven? For a teddy bear?', at: bidAt + 1000 } }), 'question');
  assert.equal(liveTalk({ ...base, by: 'creator', creator: { text: 'Are you gonna bid or what?', at: bidAt + 1500 }, cohost: { text: 'Hm.', at: bidAt + 500 } }), 'question');
  // Them thinking out loud.
  for (const text of ['Hmm, let me think.', 'I mean, is it worth it', "I don't know, maybe", 'You can have it for...', 'Okay, so it depends if']) assert.equal(liveTalk({ ...base, by: 'creator', creator: { text, at: bidAt + 1500 }, cohost: null }), 'thinking', text);
  for (const text of ['Seven.', 'You can have it.', "That's my bear."]) assert.equal(thinksAloud(text), false, text);
  // They talked while the cohost's floor was taken (a voice sounding, or a reply being made) since the bid.
  assert.equal(liveTalk({ ...base, overlapAt: bidAt + 1200, by: 'creator', creator: { text: 'Seven.', at: bidAt }, cohost: null }), 'overlap');
  assert.equal(quietNeeded('weighing', ADAPTIVE_DEFAULTS), 6000);
  assert.equal(quietNeeded(null, ADAPTIVE_DEFAULTS), 4000);
});

// The game.

test('with nothing going on, their own standing bid sells after 4 s of quiet, not the old 5', async (t) => {
  for (const [options, window] of [
    [ADAPTIVE, 4000],
    [{ moveFirst: true, spokenMoves: true }, 5000],
  ] as const) {
    const tb = table(t, options);
    await tb.begin();
    tb.cohostBids(4);
    tb.game.onCohostSaid?.('Four.');
    await tb.pass(1000);
    await tb.says('Five.', 500);
    assert.deepEqual(tb.state().highBid, { by: 'creator', amount: 5 });
    // The cohost is asked for its answer to their bid, and says a plain line with no move in it.
    while (!tb.cues.some((cue) => cue.text.includes('still standing'))) await tb.pass(100);
    tb.cohostSays('That bear has seen things.', 1200);
    await tb.pass(1200);
    const quietFrom = Date.now();
    await tb.until(quietFrom + window - 200);
    assert.equal(tb.state().phase, 'bidding', `not before ${window} ms of quiet`);
    await tb.until(quietFrom + window + 300);
    assert.equal(tb.sales(), 1, `sold at ${window} ms`);
    assert.equal(tb.state().lastResult?.winner, 'creator');
    t.mock.timers.reset();
  }
});

test('a bid of the cohost that they have not answered waits the live window, with the line that keeps them company before the sale', async (t) => {
  t.mock.method(Math, 'random', () => 0.9); // not the one time in six it says nothing
  const tb = await sixStands(t);
  await tb.until(tb.quietFrom + 4300);
  assert.equal(tb.state().phase, 'bidding', 'they are weighing it: not sold at 4 s');
  await tb.until(tb.quietFrom + 6300);
  assert.equal(tb.sales(), 1);
  assert.equal(tb.state().lastResult?.winner, 'cohost');
  const lean = tb.cues.find((cue) => cue.text.startsWith('They are thinking about your $6'));
  assert.ok(lean, 'the line that keeps them company was asked for');
  assert.ok(lean.at - tb.quietFrom <= needleAfter(6000) + 200, `asked at ${lean.at - tb.quietFrom} ms`);
  // (Had it been held up and not gone out by the sale, it is dropped: never said after the sale.)
  assert.equal(lean.stillTrue?.(), false);
});

test('when the cohost says its line that keeps them company, the sale waits for the quiet after it', async (t) => {
  t.mock.method(Math, 'random', () => 0.9);
  const tb = await sixStands(t, ADAPTIVE, {
    cue: (text) => {
      // The voice says it as soon as it is asked: 1.2 s to make, 1.3 s to say.
      if (text.startsWith('They are thinking about')) {
        tb.room.cohostUntil = Date.now() + 2500;
        setTimeout(() => tb.game.onCohostSaid?.('I kind of need this one.'), 1200);
      }
    },
  });
  await tb.until(tb.quietFrom + 3200);
  const lineEnds = tb.room.cohostUntil;
  assert.ok(lineEnds > Date.now(), 'its line is going');
  // Still their turn (the cohost had the last word): the live window from the end of its line.
  await tb.until(lineEnds + 5800);
  assert.equal(tb.state().phase, 'bidding');
  await tb.until(lineEnds + 6300);
  assert.equal(tb.sales(), 1);
});

test("after they answer the cohost's bid with a plain line and nobody says more, it still waits the live window, never 4 s", async (t) => {
  // (Review of 2026-12-04: this sold 4 s after their line, the lean was asked for 2 s after it and the
  // board counted down after 1 s. A comment on the cohost's bid is them still weighing it.)
  const cues: number[] = [];
  const tb = await sixStands(t, ADAPTIVE, { cue: (text) => { if (text.startsWith('They are thinking about')) cues.push(Date.now()); } });
  await tb.pass(1500);
  const stopped = await tb.says('Nobody needs a teddy bear.', 1200);
  await tb.until(stopped + 4400);
  assert.equal(tb.state().phase, 'bidding', 'not sold 4 s after their line');
  assert.ok(cues.every((at) => at >= stopped + 2900), 'the lean is not asked for sooner than 3 s after their line');
  await tb.until(stopped + 5800);
  assert.equal(tb.state().phase, 'bidding');
  await tb.until(stopped + 6400);
  assert.equal(tb.sales(), 1);
  assert.equal(tb.state().lastResult?.winner, 'cohost');
});

test('them thinking out loud, or a question, keeps the lot open for the live window', async (t) => {
  for (const line of ['Hmm, I mean, is it worth seven', 'Why do you even want a teddy bear?']) {
    const tb = await sixStands(t);
    await tb.pass(1500);
    const stopped = await tb.says(line, 1500);
    await tb.until(stopped + 5000);
    assert.equal(tb.state().phase, 'bidding', `still open 5 s after "${line}"`);
    await tb.until(stopped + 6400);
    assert.equal(tb.sales(), 1, line);
    t.mock.timers.reset();
  }
});

test('them talking while the cohost talks since the bid keeps the lot open for the live window', async (t) => {
  const tb = table(t, ADAPTIVE);
  await tb.begin();
  await tb.says('Five.', 500);
  await tb.pass(1500);
  // The cohost talks, and they talk over it.
  tb.cohostSays('That is way too much for a', 2000);
  await tb.pass(800);
  const stopped = await tb.says('No it is not.', 900);
  await tb.until(Math.max(stopped, tb.room.cohostUntil) + 4500);
  assert.equal(tb.state().phase, 'bidding');
  await tb.until(Math.max(stopped, tb.room.cohostUntil) + 6400);
  assert.equal(tb.sales(), 1);
});

test('the fixed windows are untouched when the adaptive close is off', async (t) => {
  const tb = await sixStands(t, { moveFirst: true, spokenMoves: true });
  await tb.pass(1500);
  const stopped = await tb.says('Nobody needs a teddy bear.', 1200);
  await tb.until(stopped + 7800);
  assert.equal(tb.state().phase, 'bidding', "the game's own 8 s");
  await tb.until(stopped + 8400);
  assert.equal(tb.sales(), 1);
});
