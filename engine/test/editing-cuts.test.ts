import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Cut } from '@yapped/shared';
import { inOrder, planCuts } from '../src/render/autoedit.js';

const here = path.dirname(fileURLToPath(import.meta.url));

interface Case {
  beats: Cut[];
  spoke: { creator: Cut[]; cohost: Cut[] };
  readerSpans: Cut[];
  durationSec: number;
}

const overlaps = (cuts: Cut[]) => cuts.flatMap((cut, i) => (i > 0 && cut.startSec < cuts[i - 1]!.endSec - 1e-9 ? [[cuts[i - 1]!.endSec, cut.startSec]] : []));
const length = (cuts: Cut[]) => cuts.reduce((sum, cut) => sum + cut.endSec - cut.startSec, 0);
/** How much of `spans` lies inside `cuts`. */
const covered = (spans: Cut[], cuts: Cut[]) => spans.reduce((sum, s) => sum + cuts.reduce((inner, c) => inner + Math.max(0, Math.min(s.endSec, c.endSec) - Math.max(s.startSec, c.startSec)), 0), 0);

// Beats and speech exactly as the cutter saw them in two real sessions (the plain whole-game plan, and the
// loudness of the copied mic and voice tracks). Before the fix these made the overlaps found in the edits
// on disk: 16 for the samurai-sword draft, and the one at 98.8 s in the 21 Nov auction whose whole game
// also failed to render with ENAMETOOLONG.
for (const session of ['2026-11-27-19-46-20-6b90ef', '2026-11-21-04-32-50-e01270']) {
  test(`cuts never overlap or run backwards: the real beats of ${session}`, () => {
    const c = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', `editing-overlap-${session}.json`), 'utf8')) as Case;
    const cuts = planCuts(c.beats, c.spoke, c.readerSpans, c.durationSec);
    assert.deepEqual(overlaps(cuts), []);
    // Nothing anybody said inside the beats is lost by keeping the cuts apart.
    const speech = inOrder([...c.spoke.creator, ...c.spoke.cohost, ...c.readerSpans]);
    const inBeats = covered(speech, inOrder(c.beats));
    assert.ok(covered(speech, cuts) >= inBeats - 0.01, `${covered(speech, cuts).toFixed(2)} s of speech kept, ${inBeats.toFixed(2)} s in the beats`);
    assert.ok(length(cuts) > 30);
  });
}

test('a beat widened to the end of a breath and the next widened back to its start share no time', () => {
  // One breath of speech from 29.2 to 29.8 s crosses the line between two beats.
  const spoke = { creator: [{ startSec: 20, endSec: 29.1 }, { startSec: 29.2, endSec: 29.8 }, { startSec: 30, endSec: 34 }], cohost: [] };
  const cuts = planCuts([{ startSec: 20, endSec: 29.5 }, { startSec: 29.6, endSec: 35 }], spoke, [], 60);
  assert.deepEqual(overlaps(cuts), []);
  assert.ok(cuts[0]!.startSec <= 20 && cuts.at(-1)!.endSec >= 34);
});

test('beats that overlap each other, or come out of order, are cut as one stretch played once', () => {
  const spoke = { creator: [{ startSec: 10, endSec: 14 }, { startSec: 15, endSec: 19 }], cohost: [] };
  const cuts = planCuts([{ startSec: 14.5, endSec: 19.5 }, { startSec: 9.8, endSec: 16 }], spoke, [], 60);
  assert.deepEqual(overlaps(cuts), []);
  // Two cuts, one for each breath, with the silence between them out, and each breath in once.
  assert.equal(cuts.length, 2);
  // (4.2 s and 4.2 s of speech, plus the 2.5 s held at the end; played twice, the second breath made it 12.)
  assert.ok(length(cuts) < 11);
  assert.deepEqual(inOrder([{ startSec: 5, endSec: 6 }, { startSec: 1, endSec: 3 }, { startSec: 2, endSec: 4 }]), [{ startSec: 1, endSec: 4 }, { startSec: 5, endSec: 6 }]);
});
