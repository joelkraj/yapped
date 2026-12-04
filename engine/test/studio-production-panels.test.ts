import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DeckCheck, LiveCommand, LiveEvent } from '@yapped/shared';
import { commandLine, productionParams } from '../../studio/src/production/bus.js';
import { seeDevices, type MediaLike } from '../../studio/src/production/devices.js';
import { applyProductionChoice, changedFields, cueSecondsLeft, emptyLiveProduction, foldLiveEvent, onSessionClock, startBlockReason } from '../../studio/src/production/prep.js';

/**
 * The plain logic behind the studio's production panels (studio/src/production/prep.ts): when Start is
 * held back, what the next session's address carries, and what the monitor shows of the live session.
 */

const checks: DeckCheck[] = [
  { severity: 'warn', code: 'misheard', message: 'A name may be misheard.' },
  { severity: 'block', code: 'no-picture', message: 'An item has no picture.' },
  { severity: 'block', code: 'no-picture', message: 'An item has no picture.' },
];

test('a block holds Start back only for a produced recording, with the reason once', () => {
  assert.equal(startBlockReason(checks, false), null, 'an ordinary session starts as it always has');
  assert.equal(startBlockReason(checks, true), 'Fix before recording: An item has no picture.');
  assert.equal(startBlockReason(checks.filter((c) => c.severity !== 'block'), true), null);
});

test('the next session carries a brief, or a preset alone, or nothing', () => {
  applyProductionChoice({ preset: 'produced-challenge', briefId: '' });
  assert.deepEqual(productionParams(), { preset: 'produced-challenge' });
  // A brief names its own preset: sending both could only disagree.
  applyProductionChoice({ preset: 'produced-challenge', briefId: 'b-1' });
  assert.deepEqual(productionParams(), { brief: 'b-1' });
  applyProductionChoice({ preset: '', briefId: '' });
  assert.deepEqual(productionParams(), {});
});

test('the monitor folds the live events: one cue, the show, marks with the leave-out state, health by component', () => {
  const at = Date.parse('2026-12-04T12:00:00Z');
  let state = emptyLiveProduction();
  const cue = { id: 'c1', showId: 's', segmentId: 'g', revision: 2, text: 'Ask why he paid that', createdAt: at, expiresAt: at + 12_000, because: [] };
  const events: LiveEvent[] = [
    { type: 'direction', cue },
    { type: 'marker', marker: { id: 'k1', kind: 'exclude-start', at: at + 1000, by: 'creator' } },
    { type: 'health', health: { component: 'producer', state: 'ok', detail: 'fine', at } },
    { type: 'health', health: { component: 'producer', state: 'down', detail: 'stopped', at: at + 5 } },
  ];
  for (const event of events) state = foldLiveEvent(state, event);
  assert.equal(state.cue?.text, 'Ask why he paid that');
  assert.equal(state.excluding, true);
  assert.deepEqual(state.health.map((h) => h.state), ['down']);
  state = foldLiveEvent(state, { type: 'marker', marker: { id: 'k2', kind: 'exclude-end', at: at + 9000, by: 'creator' } });
  state = foldLiveEvent(state, { type: 'direction', cue: null });
  assert.equal(state.excluding, false);
  assert.equal(state.cue, null);
  for (let i = 0; i < 50; i++) state = foldLiveEvent(state, { type: 'marker', marker: { id: `m${i}`, kind: 'mark', at: at + i, by: 'creator' } });
  assert.equal(state.markers.length, 20);
  assert.equal(cueSecondsLeft(cue, at + 2500), 10);
  assert.equal(cueSecondsLeft(cue, at + 20_000), 0);
  assert.equal(onSessionClock(at + 125_400, at), '2:05');
  assert.equal(onSessionClock(at, null), '');
});

test('the emergency mute stops what the studio has queued, and reports what played, before the mute goes', () => {
  const went: string[] = [];
  const line = commandLine(
    (command: LiveCommand) => void went.push(command.type === 'cohost-mute' ? `mute ${command.on}` : command.type),
    () => void went.push('stop playing'),
  );
  line({ type: 'cohost-mute', on: true });
  // (The engine then has the studio's figure for what was heard before it hears of the mute.)
  assert.deepEqual(went, ['stop playing', 'mute true']);
  line({ type: 'cohost-mute', on: false });
  line({ type: 'mark', kind: 'mark', atEpochMs: 0 });
  assert.deepEqual(went.slice(2), ['mute false', 'mark'], 'unmuting, or anything else, touches nothing playing');
});

test('a plan is saved with only what the creator changed, never the cut-down view they were shown', () => {
  const shown = { promise: 'A draft where the goal stays hidden.', opening: '', ending: 'Least spent wins.' };
  const fields = ['promise', 'opening', 'ending'];
  assert.deepEqual(changedFields(shown, { ...shown }, fields), {}, 'nothing changed, nothing sent');
  assert.deepEqual(changedFields(shown, { ...shown, ending: 'Most spent wins.' }, fields), { ending: 'Most spent wins.' });
});

/** A browser's media devices, as a stand-in: what each kind opens to, or that it will not open. */
function media(given: { camera?: { label: string; settings?: Record<string, unknown> } | 'refused'; mic?: { label: string; settings?: Record<string, unknown> } | 'refused' }) {
  const stopped: string[] = [];
  const asked: unknown[] = [];
  const fake: MediaLike = {
    async getUserMedia(constraints) {
      asked.push(constraints);
      const kind = constraints.video ? 'camera' : 'mic';
      const device = given[kind];
      if (!device || device === 'refused') throw new Error('NotAllowedError');
      return { getTracks: () => [{ label: device.label, getSettings: () => device.settings ?? {}, stop: () => void stopped.push(kind) }] };
    },
  };
  return { fake, stopped, asked };
}

test('preflight is told what the chosen devices opened as, never a placeholder for one nobody looked at', async () => {
  const both = media({ camera: { label: 'Logitech BRIO', settings: { width: 1920, height: 1080, frameRate: 30, groupId: 'g1' } }, mic: { label: 'Shure MV7', settings: { sampleRate: 48000, groupId: 'g2' } } });
  const seen = await seeDevices(both.fake, { deviceId: { exact: 'cam' } }, { deviceId: { exact: 'mic' } });
  assert.deepEqual(seen, { camera: { label: 'Logitech BRIO', groupId: 'g1', width: 1920, height: 1080, frameRate: 30 }, mic: { label: 'Shure MV7', groupId: 'g2', sampleRate: 48000 } });
  assert.deepEqual(both.asked, [{ video: { deviceId: { exact: 'cam' } } }, { audio: { deviceId: { exact: 'mic' } } }], 'the chosen ones are opened');
  assert.deepEqual(both.stopped.sort(), ['camera', 'mic'], 'and closed again');
  // No camera (none there, or no permission): not open, so preflight fails it. The mic is still read.
  const noCamera = await seeDevices(media({ camera: 'refused', mic: { label: 'Shure MV7' } }).fake, {}, {});
  assert.equal(noCamera.camera, null);
  assert.equal(noCamera.mic?.label, 'Shure MV7');
  // Opened, but the browser has not named it: an empty name, so preflight warns rather than passes.
  const unnamed = await seeDevices(media({ camera: { label: '' }, mic: { label: '' } }).fake, {}, {});
  assert.deepEqual(unnamed, { camera: { label: '' }, mic: { label: '' } });
});
