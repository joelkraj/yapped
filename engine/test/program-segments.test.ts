import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GameState, LiveEvent, ProgramScene, ProgramSnapshot, ShowState } from '@yapped/shared';
import { createProgram, programTap, type ProgramClock } from '../src/show/program.js';

/**
 * A show changes segment by closing one session and opening the next, while the show's state moves
 * first. The program must go from one segment's scene to the next with nothing in between, and never
 * draw a segment's scene with another segment's caption or board.
 */

const cast = () => ({ personaId: 'gremlin', cohostName: 'Gremlin', creatorName: 'Joel' });
const clock: ProgramClock = { now: () => Date.parse('2026-12-04T12:00:00Z'), later: () => () => {} };

const show = (segmentId: string, scene: ProgramScene, showId = 'show-1'): LiveEvent => ({
  type: 'show',
  state: { showId, segmentId, segmentIndex: 0, startedAt: 0, revision: 1, participation: 'active', scene, directionMuted: false, cohostMuted: false } as ShowState,
});

const auction = (): GameState =>
  ({
    format: 'blind-auction',
    title: 'Build a life',
    goal: '',
    secret: false,
    style: 'lineup',
    phase: 'bidding',
    chooser: null,
    itemNumber: 2,
    itemCount: 5,
    slots: 3,
    current: { id: 'wine', name: 'A bottle of wine' },
    highBid: null,
    unsold: [],
    players: {
      creator: { budget: 80, lineup: [{ item: { id: 'doc', name: 'A doctor' }, price: 20 }] },
      cohost: { budget: 100, lineup: [] },
    },
    lastResult: null,
  }) as unknown as GameState;

/** A tap the way socket.ts makes one, with a socket that can be closed. */
function session(program: ReturnType<typeof createProgram>, name: string, segment: string | null) {
  const listeners: (() => void)[] = [];
  const ws = { once: (_event: 'close', listener: () => void) => listeners.push(listener) };
  const send = programTap(ws, name, cast, program, segment);
  return { send, close: () => listeners.forEach((run) => run()) };
}

test('at a segment change the program goes straight from one scene to the next, never through another or with the last segment on it', () => {
  const program = createProgram(clock);
  const seen: ProgramSnapshot[] = [];
  program.subscribe((snapshot) => seen.push(snapshot));

  const first = session(program, 'a', 'chal');
  first.send({ type: 'ready', voice: 'gemini' });
  first.send(show('chal', 'challenge'));
  first.send({ type: 'game', state: auction() } as LiveEvent);
  first.send({ type: 'cohost-start', reply: 1, latencyMs: null } as LiveEvent);
  first.send({ type: 'cohost-text', delta: 'I want the doctor.' } as LiveEvent);
  first.send({ type: 'cohost-done' } as LiveEvent);
  // The show moves on first: the session still on the program is sent the next segment's state.
  first.send(show('talk', 'conversation'));
  first.close();
  const second = session(program, 'b', 'talk');
  second.send({ type: 'ready', voice: 'gemini' });
  second.send(show('talk', 'conversation'));

  const runs = seen.map((x) => x.scene).filter((x, i, all) => x !== all[i - 1]);
  // Nothing on before the show, then its two scenes in order, and nothing else at any moment.
  assert.deepEqual(runs, ['break', 'challenge', 'conversation'], `scenes went ${runs.join(' → ')}`);
  for (const x of seen.filter((x) => x.scene === 'conversation')) {
    assert.equal(x.board, null, 'the conversation is never drawn with the challenge board');
    assert.ok(!x.caption?.text.includes('doctor'), 'nor with the challenge caption');
  }
});

test('an ordinary session still follows its own game, whatever scene a show left', () => {
  const program = createProgram(clock);
  const showSession = session(program, 'a', 'end');
  showSession.send(show('end', 'ending'));
  showSession.close();
  const ordinary = session(program, 'b', null);
  assert.equal(program.snapshot().scene, 'conversation');
  ordinary.send({ type: 'game', state: auction() } as LiveEvent);
  assert.equal(program.snapshot().scene, 'challenge');
});

test("a show's ending, with no game of its own, shows the board the show's last game left", () => {
  const program = createProgram(clock);
  const game = session(program, 'a', 'chal');
  game.send(show('chal', 'challenge'));
  game.send({ type: 'game', state: auction() } as LiveEvent);
  game.close();
  // A conversation between them neither shows that board nor wipes it.
  const talk = session(program, 'b', 'talk');
  talk.send(show('talk', 'conversation'));
  assert.equal(program.snapshot().board, null);
  talk.close();
  const end = session(program, 'c', 'end');
  end.send(show('end', 'ending'));
  const ending = program.snapshot();
  assert.equal(ending.scene, 'ending');
  assert.equal(ending.board?.current?.name, 'A bottle of wine');
  assert.ok(ending.board?.sides.some((side) => side.items.some((item) => item.name === 'A doctor')));
  end.close();

  // Another show's ending does not show this one's board.
  const other = session(program, 'd', 'end');
  other.send(show('end', 'ending', 'show-2'));
  assert.equal(program.snapshot().board, null);
});

test("a show that follows an ordinary game does not open on that game's scene", () => {
  const program = createProgram(clock);
  const ordinary = session(program, 'a', null);
  ordinary.send({ type: 'game', state: auction() } as LiveEvent);
  assert.equal(program.snapshot().scene, 'challenge');

  const seen: ProgramSnapshot[] = [];
  program.subscribe((snapshot) => seen.push(snapshot));
  // The show's session opens while the ordinary one is still open (closing it alone would already
  // have put the break up).
  const talk = session(program, 'b', 'talk');
  // Before the segment says its scene, the program holds the break: 'challenge' here was worked out
  // from the ordinary session's game, and showing it would put up a challenge with no board.
  assert.equal(program.snapshot().scene, 'break');
  ordinary.close();
  assert.equal(program.snapshot().scene, 'break');
  talk.send(show('talk', 'conversation'));
  assert.equal(program.snapshot().scene, 'conversation');
  assert.ok(!seen.some((x) => x.scene === 'challenge' && x.board === null), 'never a challenge with no board');
});
