import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { LiveUsage, costOf, recentUsage, type SessionUsage } from '../src/live/usage.js';

test('a session adds up the audio each way and what the service counted', () => {
  const used = new LiveUsage();
  used.model = 'gemini';
  used.heard(LIVE_SAMPLE_RATE * 2 * 60); // a minute of microphone
  used.spoke(LIVE_SAMPLE_RATE * 2 * 30); // half a minute of the cohost
  // As Gemini reports a turn: mostly text read again (the instructions), a little audio each way, some thinking.
  used.counted({ promptTokenCount: 5317, responseTokenCount: 56, promptTokensDetails: [{ modality: 'TEXT', tokenCount: 5044 }, { modality: 'AUDIO', tokenCount: 174 }], responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 56 }], thoughtsTokenCount: 272 });
  used.counted({ promptTokenCount: 5553, responseTokenCount: 49, promptTokensDetails: [{ modality: 'TEXT', tokenCount: 5210 }, { modality: 'AUDIO', tokenCount: 230 }], responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 39 }], thoughtsTokenCount: 138 });
  const total = used.total(90_000);
  assert.equal(total.sessionSec, 90);
  assert.equal(total.heardSec, 60);
  assert.equal(total.spokeSec, 30);
  assert.deepEqual(total.tokens, { textIn: 10466, audioIn: 404, audioOut: 95, textOut: 420, reports: 2 });
  // Tokens are what is billed, so they are what the cost is worked out from: text and audio at their own prices.
  assert.deepEqual(total.cost, { usd: 0.0121, from: 'tokens' });
});

test('with no counts from the service, the cost comes from the minutes', () => {
  assert.deepEqual(costOf({ model: 'gemini', sessionSec: 3600, heardSec: 3600, spokeSec: 1200 }), { usd: 0.66, from: 'minutes' });
  // Grok bills for the open line, however little is said.
  assert.deepEqual(costOf({ model: 'grok', sessionSec: 3600, heardSec: 600, spokeSec: 300 }), { usd: 4.8, from: 'minutes' });
});

test('the week adds up to hours, dollars and dollars an hour', () => {
  const now = Date.parse('2026-11-16T12:00:00Z');
  const at = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const session = (days: number, sessionSec: number, usd: number) => ({ at: at(days), model: 'gemini', sessionSec, heardSec: sessionSec, spokeSec: 0, cost: { usd, from: 'minutes' } }) as SessionUsage;
  assert.deepEqual(recentUsage([session(1, 1800, 1), session(2, 1800, 2), session(20, 3600, 50)], 7, now), { sessions: 2, counted: 0, unknownCalls: 0, hours: 1, usd: 3, perHour: 3 });
  assert.equal(recentUsage([], 7, now).perHour, null);
});
