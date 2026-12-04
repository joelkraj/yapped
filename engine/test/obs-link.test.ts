import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FakeObs, PASSWORD } from './fake-obs.js';

/**
 * No test can reach the creator's real OBS. .env has the last word on every key it lists (env.ts), so a
 * filled-in YAPPED_OBS=on, OBS_WEBSOCKET_PORT or OBS_WEBSOCKET_PASSWORD there would replace whatever a test
 * set, and a test that changes a show's scene or the OBS recording would move his OBS. Here the environment
 * says OBS control is on and points at an OBS (a stand-in), as a filled-in .env would: under the test
 * runner it stays off and nothing connects, until a test points it somewhere by hand.
 */

const real = await new FakeObs().listen();
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-obs-link-'));
process.env.YAPPED_OBS = 'on';
process.env.OBS_WEBSOCKET_PORT = String(real.port);
process.env.OBS_WEBSOCKET_PASSWORD = PASSWORD;
const { closeEngineObs, engineObs, obsOn, pinObsForTests } = await import('../src/show/obs-link.js');
const { engineShows, gatherHealth } = await import('../src/show/show-link.js');

test('under the test runner, OBS control is off whatever the environment says, and nothing connects', async (t) => {
  t.after(async () => {
    await closeEngineObs();
    real.close();
  });
  assert.equal(obsOn(), false);
  assert.equal(engineObs(), null);
  // A show changing scene, and the health check, are the two things that reach for OBS on their own.
  const shows = engineShows();
  const show = shows.create({ title: 'Nothing reaches OBS', segments: [{ id: 'one', kind: 'conversation', title: 'One', budgetSec: 60, scene: 'conversation' }, { id: 'two', kind: 'break', title: 'Two', budgetSec: 60, scene: 'break' }] });
  shows.scene(show.rundown.showId, 'chat');
  const health = await gatherHealth(null, { destinations: async () => null });
  assert.equal(health.find((line) => line.id === 'obs-control')?.state === 'ok', false);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(real.connections, 0, 'the OBS the environment named was never connected to');

  // A test points it at its own stand-in by hand, and only then does it connect.
  const stand = await new FakeObs().listen();
  t.after(() => stand.close());
  pinObsForTests({ port: stand.port, password: PASSWORD });
  assert.equal(obsOn(), true);
  await engineObs()!.ready();
  assert.equal(stand.connections, 1);
  assert.equal(real.connections, 0);
});
