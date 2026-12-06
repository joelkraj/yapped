import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import type { LiveModelInfo } from '@yapped/shared';
import { voiceToStart } from '../../studio/src/live-voice.js';

/**
 * "Start the game" with no cohost voice key made the recording's project first and only then heard the
 * engine refuse, leaving an empty 0-second session ("RECORDING INCOMPLETE", walkthrough of 2026-12-05).
 * The voice is now decided before anything is made.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const models = (ready: string[]): LiveModelInfo[] => [
  { id: 'grok', label: 'Grok Voice 3.0 (xAI, through fal)', ready: ready.includes('grok'), needs: 'FAL_KEY' },
  { id: 'gemini', label: 'Gemini 3.8 Live (Google)', ready: ready.includes('gemini'), needs: 'GEMINI_API_KEY' },
];

test('with no voice ready the start is refused, saying which key the chosen voice needs', () => {
  const got = voiceToStart(models([]), 'gemini');
  assert.ok('refusal' in got);
  assert.match(got.refusal, /nothing was started or recorded/);
  assert.match(got.refusal, /Gemini 3\.8 Live \(Google\) needs GEMINI_API_KEY/);
  // Before the list has come from the engine, nothing is started either.
  assert.ok('refusal' in voiceToStart([], 'grok'));
});

test('the chosen voice is used when ready, else the first ready one, as before', () => {
  assert.deepEqual(voiceToStart(models(['grok', 'gemini']), 'gemini'), { model: 'gemini' });
  assert.deepEqual(voiceToStart(models(['grok']), 'gemini'), { model: 'grok' });
});

test("the engine's own list with no provider keys refuses", async () => {
  // Imported first: a .env file is read as the module loads, and the keys are taken away after it.
  const { liveModels } = await import('../src/live/cohost.js');
  const saved: Record<string, string | undefined> = {};
  const keys = ['FAL_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ELEVENLABS_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'YAPPED_CHAIN_VOICE'];
  for (const k of keys) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  try {
    const got = voiceToStart(liveModels(), 'grok');
    assert.ok('refusal' in got);
    assert.match(got.refusal, /Grok Voice 3\.0 \(xAI, through fal\) needs FAL_KEY/);
  } finally {
    for (const k of keys) if (saved[k] !== undefined) process.env[k] = saved[k];
  }
});

test('the studio checks the voice before it makes the recording\'s project', () => {
  const live = fs.readFileSync(path.join(here, '..', '..', 'studio', 'src', 'Live.tsx'), 'utf8');
  const start = live.indexOf('const start = async');
  const check = live.indexOf('voiceToStart(models, model)', start);
  const capture = live.indexOf('startCapture(', start);
  assert.ok(start > 0 && check > start && capture > check, 'voiceToStart must come before startCapture in start()');
  // And a refusal returns before the capture: nothing below it runs.
  assert.match(live.slice(check, capture), /'refusal' in voiceCheck\)[\s\S]*?return;/);
});
