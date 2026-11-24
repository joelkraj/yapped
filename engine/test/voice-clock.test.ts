import assert from 'node:assert/strict';
import { test } from 'node:test';
import { voiceChunkStart } from '../../studio/src/voice-clock.js';

test('startup is buffered, but timely chunks stay contiguous even with less than 100ms left', () => {
  assert.deepEqual(voiceChunkStart(1, 0, true), { start: 1.1, gapMs: 0 });
  assert.deepEqual(voiceChunkStart(1.16, 1.2, false), { start: 1.2, gapMs: 0 });
  assert.deepEqual(voiceChunkStart(1.2, 1.2, false), { start: 1.2, gapMs: 0 });
  assert.deepEqual(voiceChunkStart(1.3, 1.2, false), { start: 1.32, gapMs: 120 });
  assert.deepEqual(voiceChunkStart(3, 3.2, true), { start: 3.2, gapMs: 0 });
});
