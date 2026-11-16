import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Persona } from '@yapped/shared';
import { personaFrom } from '../src/cohost/maker.js';
import { blend, boxOf, changed, cutOut, patch, type Picture } from '../src/cohost/pixels.js';

/** A flat navy square with a white-rimmed red disc in the middle, like a sticker on its background. */
function sticker(size = 64): Picture {
  const data = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - size / 2, y - size / 2);
      const [r, g, b] = d < 16 ? [220, 40, 40] : d < 20 ? [255, 255, 255] : [36, 26, 63];
      data.set([r!, g!, b!, 255], (y * size + x) * 4);
    }
  return { w: size, h: size, data };
}

test('the character is cut out of its flat background, and a dark patch inside it is kept', () => {
  const pic = sticker();
  // A navy "pupil" inside the disc: same colour as the background, but not connected to the edge.
  for (let y = 30; y < 34; y++) for (let x = 30; x < 34; x++) pic.data.set([36, 26, 63, 255], (y * 64 + x) * 4);
  const alpha = cutOut(pic);
  assert.equal(alpha[0], 0);
  assert.equal(alpha[5 * 64 + 60], 0);
  assert.equal(alpha[32 * 64 + 32], 255);
  assert.equal(alpha[32 * 64 + 40], 255);
});

test('only what changed between two pictures is laid onto the first', () => {
  const shut = sticker();
  const open = sticker();
  // The "mouth": a black bar. And one stray speck of noise far away, which must be ignored.
  for (let y = 36; y < 42; y++) for (let x = 26; x < 38; x++) open.data.set([0, 0, 0, 255], (y * 64 + x) * 4);
  open.data.set([0, 0, 0, 255], (10 * 64 + 50) * 4);
  const mask = patch(changed(shut, open), 64, 64, 3);
  const box = boxOf(mask, 64, 64)!;
  assert.ok(box.x <= 26 && box.x + box.w >= 38 && box.y <= 36 && box.y + box.h >= 42);
  assert.ok(box.w < 30 && box.h < 24);
  const out = blend(shut, open, mask, cutOut(shut));
  // The mouth came across; the speck did not; the background is still see-through.
  assert.deepEqual([...out.data.subarray((39 * 64 + 32) * 4, (39 * 64 + 32) * 4 + 4)], [0, 0, 0, 255]);
  assert.equal(out.data[(10 * 64 + 50) * 4 + 3], 0);
  assert.deepEqual([...out.data.subarray((24 * 64 + 32) * 4, (24 * 64 + 32) * 4 + 3)], [220, 40, 40]);
});

test('a written character becomes a persona with the house rules, minus anything about one creator', () => {
  const house = { id: 'gremlin', model: 'm', voice: { provider: 'fal-elevenlabs', model: 'vm', voice: 'Charlie' }, liveVoice: 'rex', bannedPhrases: ['great question'], limits: ['No slurs.', 'The creator makes an app called LimeFire.'], emotions: ['smug'] } as unknown as Persona;
  const persona = personaFrom(
    { name: 'Squawk', tagline: 't', drive: 'd', speakingStyle: ['a'], comedyMoves: ['b'], takes: [{ topic: 'x', stance: 'y', conviction: 14 }], look: 'a parrot', den: 'a ship', liveVoice: 'nope', voice: 'Brian' },
    'squawk',
    house,
  );
  assert.equal(persona.voice.voice, 'Brian');
  assert.equal(persona.liveVoice, 'rex');
  assert.deepEqual(persona.limits, ['No slurs.']);
  assert.equal(persona.takes[0]!.conviction, 10);
  assert.equal(persona.look, 'a parrot');
});

test('background caught inside the character is removed, but a small dark pupil is not', () => {
  const size = 160;
  const data = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - 80, y - 80);
      // A white-rimmed red disc with a big navy hole ringed in white (an arm held away from the body),
      // and a small navy pupil sitting straight on the red.
      const hole = Math.hypot(x - 80, y - 50);
      const pupil = Math.hypot(x - 80, y - 110);
      const [r, g, b] = d >= 70 ? [36, 26, 63] : d >= 64 ? [255, 255, 255] : hole < 12 ? [36, 26, 63] : hole < 18 ? [255, 255, 255] : pupil < 4 ? [36, 26, 63] : [220, 40, 40];
      data.set([r!, g!, b!, 255], (y * size + x) * 4);
    }
  const alpha = cutOut({ w: size, h: size, data });
  assert.equal(alpha[50 * size + 80], 0);
  assert.equal(alpha[110 * size + 80], 255);
  assert.equal(alpha[80 * size + 80], 255);
});
