import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AuctionDeck, GameState, LiveEvent, ProductionBrief } from '@yapped/shared';

/**
 * When a private cue goes up (docs/studio/cue-eval.md): never over a line of Joel's, never long after
 * the moment it is about, and long enough to be read once it is up. Measured first over 37 recorded
 * sessions, then pinned here: on a stand-in board, and by replaying the real $20 mystery draft of
 * 27 November (its speech and its board, from the live log, copied into test/fixtures).
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-cue-pacing-'));
const { createDirection, CUE_AFTER_BREATH_MS, CUE_FRESH_MS } = await import('../src/production/direction.js');
const { plainBrief } = await import('../src/production/brief.js');
const { withRevision } = await import('../src/production/revision.js');
const { replayCues, speechOf, summarise } = await import('../src/production/cues-eval.js');
type Game = import('../src/game/game.js').Game;
type LogEntry = import('../src/production/cues-eval.js').LogEntry;

const here = path.dirname(fileURLToPath(import.meta.url));
const deck = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'mystery-b94d-deck.json'), 'utf8')) as AuctionDeck;
const START = Date.parse('2026-12-04T12:00:00Z');

function board(phase: string, owned: [string, number][] = []): GameState {
  return {
    format: 'blind-auction',
    phase,
    itemNumber: 1,
    secret: true,
    goal: '',
    current: phase === 'bidding' ? deck.items[0] : null,
    unsold: [],
    players: { creator: { budget: 20, lineup: owned.map(([name, price]) => ({ item: deck.items.find((i) => i.name === name)!, price })) }, cohost: { budget: 20, lineup: [] } },
    lastResult: null,
  } as unknown as GameState;
}

function rig(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  const brief: ProductionBrief = plainBrief({ deck, preset: 'produced-challenge', cohost: 'gremlin', now: START - 60_000, pictureExists: () => true, id: 'pacing' });
  const sent: LiveEvent[] = [];
  const kept: Record<string, unknown>[] = [];
  let current = board('bidding');
  let micQuiet = Infinity;
  const game = withRevision({ state: () => current } as unknown as Game);
  let seq = 0;
  const direction = createDirection({
    connectionId: 'c',
    production: { policy: brief.policy, brief },
    deck,
    cohostName: 'Gremlin',
    send: (e) => void sent.push(e),
    keep: (e) => void kept.push(e),
    log: () => undefined,
    game: () => game,
    quietFor: () => 0,
    creatorQuietFor: () => micQuiet,
    aside: () => undefined,
    cutCohost: () => undefined,
  });
  game.revision!();
  const sell = () => {
    current = board('sold', [['A samurai sword', 9]]);
    game.revision!();
    direction.observe({ type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 1, lineups: { creator: [{ item: 'A samurai sword', price: 9 }], cohost: [] }, seq: ++seq });
  };
  return {
    direction,
    brief,
    sell,
    talking: (on: boolean) => void (micQuiet = on ? 0 : Infinity),
    breathed: (ms: number) => void (micQuiet = ms),
    up: () => sent.filter((e): e is Extract<LiveEvent, { type: 'direction' }> => e.type === 'direction' && !!e.cue),
    last: () => sent.filter((e): e is Extract<LiveEvent, { type: 'direction' }> => e.type === 'direction').at(-1),
    dropped: () => kept.filter((e) => e.type === 'proposal' && e.outcome === 'dropped').map((e) => String(e.why)),
    tick: (ms: number) => {
      for (let left = ms; left > 0; left -= 250) t.mock.timers.tick(Math.min(250, left));
    },
  };
}

test('a cue made while Joel is talking waits for his breath, then goes up with time to be read', async (t) => {
  const run = rig(t);
  try {
    run.talking(true);
    run.sell(); // $9 is over the plan's big spend: "Sell why you paid that"
    assert.equal(run.up().length, 0, 'not over his line');
    run.tick(3000);
    assert.equal(run.up().length, 0, 'still talking');
    run.breathed(CUE_AFTER_BREATH_MS - 100);
    run.tick(250);
    assert.equal(run.up().length, 0, 'not in the first tenths of a pause');
    run.breathed(CUE_AFTER_BREATH_MS + 50);
    run.tick(1000);
    const up = run.up();
    assert.equal(up.length, 1);
    assert.equal(up[0]!.cue!.text, 'Sell why you paid that');
    const left = up[0]!.cue!.expiresAt - Date.now();
    assert.ok(left >= 5000, `it stays up long enough to read (${left} ms)`);
    assert.ok(left <= run.brief.policy.cues.expireMs, 'and never longer than its own life');
  } finally {
    await run.direction.close();
  }
});

test('a cue that cannot find a breath within its moment is dropped, not shown late', async (t) => {
  const run = rig(t);
  try {
    run.talking(true);
    run.sell();
    run.tick(CUE_FRESH_MS + 1000);
    run.talking(false);
    run.tick(2000);
    assert.equal(run.up().length, 0);
    assert.ok(run.dropped().some((why) => /moment passed/.test(why)), run.dropped().join('; '));
  } finally {
    await run.direction.close();
  }
});

test('a cue Joel asks for goes up at once, even mid-line', async (t) => {
  const run = rig(t);
  try {
    run.talking(true);
    run.direction.command({ type: 'direction-request' });
    assert.equal(run.up().length, 1);
    assert.equal(run.up()[0]!.cue!.requested, true);
  } finally {
    await run.direction.close();
  }
});

test('the log alone holds a cue while the ears are mid-line, with no microphone signal', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  const brief = plainBrief({ deck, preset: 'produced-challenge', cohost: 'gremlin', now: START - 60_000, pictureExists: () => true, id: 'pacing-log' });
  const sent: LiveEvent[] = [];
  let current = board('bidding');
  const game = withRevision({ state: () => current } as unknown as Game);
  const direction = createDirection({ connectionId: 'c', production: { policy: brief.policy, brief }, deck, cohostName: 'Gremlin', send: (e) => void sent.push(e), keep: () => undefined, log: () => undefined, game: () => game, quietFor: () => 0, aside: () => undefined, cutCohost: () => undefined });
  game.revision!();
  try {
    direction.observe({ type: 'ears-hearing', text: 'Okay so the', seq: 1 });
    current = board('sold', [['A samurai sword', 9]]);
    game.revision!();
    direction.observe({ type: 'game', format: 'blind-auction', phase: 'sold', itemNumber: 1, lineups: { creator: [{ item: 'A samurai sword', price: 9 }], cohost: [] }, seq: 2 });
    assert.equal(sent.filter((e) => e.type === 'direction').length, 0, 'mid-line by the ears');
    t.mock.timers.tick(250);
    direction.observe({ type: 'ears-heard', text: 'Okay so the sword is mine.', seq: 3 });
    assert.equal(sent.filter((e) => e.type === 'direction').length, 0, 'the line just ended: not yet');
    for (let i = 0; i < 8; i++) t.mock.timers.tick(250);
    assert.equal(sent.filter((e) => e.type === 'direction' && e.cue).length, 1, 'after a breath');
  } finally {
    await direction.close();
  }
});

const log = fs
  .readFileSync(path.join(here, 'fixtures', '2026-11-27T19-46-20-live-speech.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as LogEntry);

test('replayed over the real 27 November draft: every cue goes up in a gap, within six seconds of its moment, in three to seven words', () => {
  const speech = speechOf(log);
  assert.ok(speech.joel.length > 40, 'the log has Joel talking throughout');
  for (const preset of ['produced-challenge', 'planned-entertainment', 'blind-challenge'] as const) {
    const brief = plainBrief({ deck, preset, cohost: 'gremlin', now: START, pictureExists: () => true, id: `replay-${preset}` });
    const replay = replayCues('2026-11-27T19-46-20', log, deck, brief);
    const sum = summarise([replay]);
    for (const cue of replay.shown) {
      assert.equal(cue.overJoel, false, `${preset}: "${cue.text}" at ${cue.at}s went up over Joel`);
      assert.ok(cue.lagSec === null || cue.lagSec <= CUE_FRESH_MS / 1000, `${preset}: "${cue.text}" ${cue.lagSec}s late`);
      assert.ok(cue.words >= 3 && cue.words <= 7);
    }
    assert.ok(sum.perMinute <= 60_000 / brief.policy.cues.minIntervalMs + 0.01, `${preset}: no more often than the interval allows`);
    if (preset === 'blind-challenge') assert.ok(replay.shown.every((c) => !/move on|hurry|next/i.test(c.text)), 'nothing in a blind challenge tells Joel to hurry');
  }
});

test('without the microphone signal (log entries only) a cue still lands on Joel: the mic is what keeps it off, and the mic replay is 0 by construction', () => {
  const brief = plainBrief({ deck, preset: 'produced-challenge', cohost: 'gremlin', now: START, pictureExists: () => true, id: 'replay-nomic' });
  const withMic = replayCues('mic', log, deck, brief);
  const logOnly = replayCues('log-only', log, deck, brief, { mic: false });
  // The mic stand-in is built from the same speech spans overJoel is graded on, so this can only be 0:
  // it checks the hold works, not that the live mic does (docs/studio/cue-eval.md, Method).
  assert.equal(withMic.shown.filter((c) => c.overJoel).length, 0);
  // Measured, the log signals alone: on this session one cue goes up as Joel speaks ("Sell why you paid
  // that" at 86.2 s). Pinned so that a change which makes the log-only path better or worse shows here
  // and the numbers in cue-eval.md are rerun.
  const over = logOnly.shown.filter((c) => c.overJoel);
  assert.deepEqual(over.map((c) => c.text), ['Sell why you paid that']);
  assert.ok(over.every((c) => c.lagSec <= 1), 'it went up on time: the log just had not heard him yet');
});
