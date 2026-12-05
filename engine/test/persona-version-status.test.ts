import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Persona } from '@yapped/shared';

/**
 * What the studio's cohost pickers show before a session starts (GET /api/personas/versions): the
 * version a live session of each persona would run, worked out as personaForSession does it, and the
 * fall-back to v1 when an edit no longer fits the revision (that case's text is sessionPersonaOf's,
 * tested in persona-v2-live.test.ts).
 */
delete process.env.YAPPED_PERSONA_VERSION;
const { personaVersionStatus, readRevision, sessionPersonaOf } = await import('../src/cohost/revision.js');
const { getPersona } = await import('../src/cohost/persona.js');

test('the pickers are told the version a session would run: the newest by default, v1 when YAPPED_PERSONA_VERSION=v1', async () => {
  // What a session would run with the persona file as it is now (a studio edit may have made v2 fall back:
  // that is the next test's case, so this one says the same thing a session would, whatever the file holds).
  const base = await getPersona('gremlin');
  const ran = sessionPersonaOf(base, 'v2', await readRevision('gremlin', 'v2'), null);
  const now = { id: 'gremlin', chosen: 'v2', runs: ran.version, ...(ran.fellBack ? { fellBack: ran.fellBack } : {}) };
  try {
    assert.deepEqual(await personaVersionStatus('gremlin'), { ...now, setting: null });
    process.env.YAPPED_PERSONA_VERSION = 'v1';
    assert.deepEqual(await personaVersionStatus('gremlin'), { id: 'gremlin', chosen: 'v1', runs: 'v1', setting: 'v1' });
    // An unknown value is the newest, as the session takes it, and the setting is shown as it is.
    process.env.YAPPED_PERSONA_VERSION = 'v9';
    assert.deepEqual(await personaVersionStatus('gremlin'), { ...now, setting: 'v9' });
  } finally {
    delete process.env.YAPPED_PERSONA_VERSION;
  }
});

test('a persona edit that no longer fits v2 is reported to the pickers as running v1, with the reason', async () => {
  const revision = (await readRevision('gremlin', 'v2'))!;
  assert.ok(revision?.replace?.length, 'the v2 revision swaps lines of the persona');
  // As the studio's persona editor might save it: a line a v2 replacement points at, reworded. (Passed in,
  // never written to the repo's persona file.)
  const target = revision.replace![0]!;
  const edited = structuredClone(await getPersona('gremlin')) as Persona & Record<string, string[]>;
  const at = edited[target.field]!.findIndex((line) => line.startsWith(target.startsWith));
  assert.ok(at >= 0, 'the line the revision swaps is in the persona file');
  edited[target.field]![at] = `Reworded in the studio: ${edited[target.field]![at]}`;
  const status = await personaVersionStatus('gremlin', edited);
  assert.equal(status.chosen, 'v2');
  assert.equal(status.runs, 'v1');
  assert.match(status.fellBack ?? '', /Running v1 for this session\./);
});
