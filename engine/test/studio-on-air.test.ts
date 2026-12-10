import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HealthState } from '@yapped/shared';
import { chatLine, localDay, panelShown, showChat, windowWarning, type ShowOptions } from '../../studio/src/production/on-air.js';

/**
 * Being on air, from the studio's side (studio/src/production/on-air.ts): when the show desk is offered
 * without an address flag, where the cohost reads chat from for a show, what the desk says about chat,
 * and the warning about the camera window OBS captures.
 */

const NO_SHOW: ShowOptions = { rehearsal: null, chatOff: false };
const REAL: ShowOptions = { rehearsal: false, chatOff: false };
const RUN_THROUGH: ShowOptions = { rehearsal: true, chatOff: false };

test('the show desk is there with no address flag when a show made for today exists, or one is armed', () => {
  const base = { flagShow: false, flagObs: false, armed: false, today: '2026-12-09' };
  assert.equal(panelShown({ ...base, shows: [] }), false, 'no show, no flag: the screen is as it was');
  assert.equal(panelShown({ ...base, shows: [{ day: '2026-12-09' }] }), true, "today's show brings the desk");
  assert.equal(panelShown({ ...base, shows: [{ day: '2026-12-08' }, {}] }), false, "yesterday's, or one made for no day, does not");
  assert.equal(panelShown({ ...base, armed: true, shows: [] }), true);
  assert.equal(panelShown({ ...base, flagShow: true, shows: [] }), true, '?show=1 as before');
  assert.equal(panelShown({ ...base, flagObs: true, shows: [] }), true, '?obs=1 as before');
});

test("the local day is the PC's own calendar day", () => {
  assert.equal(localDay(new Date(2026, 11, 9, 23, 59)), '2026-12-09');
  assert.equal(localDay(new Date(2026, 0, 2, 0, 1)), '2026-01-02');
});

test('a real show reads Restream chat unless it is turned off; a run-through and an ordinary session keep the chosen source', () => {
  assert.equal(showChat(REAL, ''), 'restream', 'an armed show out of rehearsal, no source chosen');
  assert.equal(showChat({ ...REAL, chatOff: true }, ''), '', "'Chat off for this show' ticked");
  assert.equal(showChat({ ...REAL, chatOff: true }, 'restream'), '', 'ticked wins over a chosen source');
  assert.equal(showChat(REAL, 'restream'), 'restream');
  assert.equal(showChat(RUN_THROUGH, ''), '', 'a run-through never reads chat by surprise');
  assert.equal(showChat(RUN_THROUGH, 'restream'), 'restream', 'unless it was chosen');
  assert.equal(showChat(NO_SHOW, ''), '', 'no show armed: exactly as before');
  assert.equal(showChat(NO_SHOW, 'restream'), 'restream');
});

const at = Date.parse('2026-12-09T20:00:00Z');
const restream = (detail: string): HealthState => ({ component: 'restream', state: 'unknown', detail, at });
const chat = (state: HealthState['state'], detail = ''): HealthState => ({ component: 'chat', state, detail, at });
const SIGNED_IN = restream("Signed in. Whether Restream's ingest is receiving OBS's stream is not reported to Yapped: check Restream's dashboard.");

test('the desk says in one line whether chat is being read, and if not, why', () => {
  assert.equal(chatLine([SIGNED_IN, chat('ok', 'Reading')], REAL, ''), 'Chat: reading (Restream)');
  assert.equal(chatLine([SIGNED_IN, chat('stale', 'Reading; nothing written for 12 min.')], REAL, ''), 'Chat: reading (Restream)');
  assert.equal(chatLine([restream('Not signed in to Restream from Yapped.'), chat('unknown')], REAL, ''), 'Chat: not signed in to Restream');
  assert.equal(chatLine([restream('Restream is not set up in Yapped.')], REAL, ''), 'Chat: Restream is not set up in Yapped');
  assert.equal(chatLine([SIGNED_IN, chat('down', 'Not being read: the token expired.')], REAL, ''), 'Chat: not read. Not being read: the token expired.');
  assert.equal(chatLine([SIGNED_IN, chat('unknown', 'No live session is open, so no chat is being read.')], REAL, ''), 'Chat: will be read from Restream while Gremlin is on');
  assert.equal(chatLine([SIGNED_IN], { ...REAL, chatOff: true }, ''), 'Chat: off for this show');
  assert.equal(chatLine([SIGNED_IN], RUN_THROUGH, ''), 'Chat: not read in a run-through');
  assert.equal(chatLine([SIGNED_IN, chat('ok')], RUN_THROUGH, 'restream'), 'Chat: reading (Restream)');
  assert.equal(chatLine([], NO_SHOW, ''), null, 'nothing to say with no show');
});

test('the camera window warning is said only while a show is armed, and only when the window is closed or hidden', () => {
  assert.match(windowWarning('closed', true)!, /closed, so OBS shows no camera/);
  assert.match(windowWarning('hidden', true)!, /minimised or hidden/);
  assert.equal(windowWarning('visible', true), null);
  assert.equal(windowWarning('closed', false), null, 'no show armed: no nagging');
});
