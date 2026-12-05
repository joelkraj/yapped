import assert from 'node:assert/strict';
import { test } from 'node:test';

/**
 * What the studio's cohost pickers show before a session starts (GET /api/personas/versions): the
 * version a live session of each persona would run, worked out as personaForSession does it, and the
 * fall-back to v1 when an edit no longer fits the revision (that case's text is sessionPersonaOf's,
 * tested in persona-v2-live.test.ts).
 */
delete process.env.YAPPED_PERSONA_VERSION;
const { personaVersionStatus } = await import('../src/cohost/revision.js');

test('the pickers are told the version a session would run: v2 by default, v1 when YAPPED_PERSONA_VERSION=v1', async () => {
  try {
    assert.deepEqual(await personaVersionStatus('gremlin'), { id: 'gremlin', chosen: 'v2', runs: 'v2', setting: null });
    process.env.YAPPED_PERSONA_VERSION = 'v1';
    assert.deepEqual(await personaVersionStatus('gremlin'), { id: 'gremlin', chosen: 'v1', runs: 'v1', setting: 'v1' });
    // An unknown value is the newest, as the session takes it, and the setting is shown as it is.
    process.env.YAPPED_PERSONA_VERSION = 'v9';
    assert.deepEqual(await personaVersionStatus('gremlin'), { id: 'gremlin', chosen: 'v2', runs: 'v2', setting: 'v9' });
  } finally {
    delete process.env.YAPPED_PERSONA_VERSION;
  }
});
