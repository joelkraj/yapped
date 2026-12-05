import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captionLines, chaptersFor, reactionsFor, withChapters } from '../src/episode.js';

const round = (t: number, n: number, creator = 0, cohost = 0) => ({ t, type: 'game', phase: 'asking', round: n, score: { creator, cohost } });

test('chapters start at zero, one per round, and there are none when the game is too short for them', () => {
  const events = [round(12, 1), round(15, 1), round(190, 2), round(360, 3)];
  assert.deepEqual(chaptersFor(events, 2, 500), [{ atSec: 0, title: 'The setup' }, { atSec: 10, title: 'Round 1' }, { atSec: 188, title: 'Round 2' }, { atSec: 358, title: 'Round 3' }]);
  // YouTube wants at least three, so one round is not enough.
  assert.deepEqual(chaptersFor([round(12, 1)], 2, 500), []);
  assert.equal(withChapters('About it.', [{ atSec: 0, title: 'The setup' }, { atSec: 3725, title: 'Round 9' }]), 'About it.\n\n0:00 The setup\n1:02:05 Round 9');
});

test('the cohost gloats after winning a round and fumes after losing one, then settles', () => {
  const events = [round(10, 1), round(100, 2, 1, 0), round(200, 3, 1, 1)];
  assert.deepEqual(reactionsFor(events, ['smug', 'gleeful', 'outraged']), [
    { atSec: 100, pose: 'outraged' },
    { atSec: 107, pose: 'smug' },
    { atSec: 200, pose: 'gleeful' },
    { atSec: 207, pose: 'smug' },
  ]);
  // No art for a mood: it is left out, not guessed.
  assert.deepEqual(reactionsFor(events, ['smug', 'gleeful']).map((p) => p.pose), ['gleeful', 'smug']);
});

test('captions break at a change of speaker and at a pause', () => {
  const w = (speaker: 'creator' | 'cohost', startSec: number, text: string) => ({ speaker, startSec, endSec: startSec + 0.3, text });
  const lines = captionLines([w('creator', 0, 'Am'), w('creator', 0.4, 'I'), w('creator', 0.8, 'Thanos?'), w('cohost', 1.3, 'No.'), w('creator', 4, 'Liar.')]);
  assert.deepEqual(lines.map((l) => [l.speaker, l.text]), [['creator', 'Am I Thanos?'], ['cohost', 'No.'], ['creator', 'Liar.']]);
  // A line gives way to the next one, and does not hang through a long silence.
  assert.equal(lines[0]!.endSec, 1.3);
  assert.ok(lines[1]!.endSec < 3);
});

test('a sign-off is not talk about the set: the episode keeps it', async () => {
  const { SET_TALK } = await import('../src/episode.js');
  assert.ok(!SET_TALK.test("we'll see you in the next one where you will be retuned"));
  assert.ok(SET_TALK.test("It's kind of sluggish") && SET_TALK.test('Alright, this this game mode is broken.'));
});
