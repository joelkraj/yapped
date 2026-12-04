import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LIVE_SAMPLE_RATE } from '@yapped/shared';
import { voice } from './fixtures/lane-voice.js';

/**
 * A show recorded as one capture with a live connection per segment (what scripts/endurance.ts found
 * broken): a segment opened after the tenth minute was refused its recording, a segment that ended while
 * the capture went on held its live session place for 45 s waiting for a timeline, and the capture's
 * finish did not put the voice of segments that had stopped waiting on the timeline.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-show-recording-'));
const { LiveRecording, captureStartBelievable } = await import('../src/live/recording.js');
const { compose, composeIfBehind } = await import('../src/live/compose.js');

async function project(): Promise<string> {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'yapped-show-'));
}
const timeline = (dir: string) => fsp.writeFile(path.join(dir, 'timeline.json'), JSON.stringify({ version: 1, sessionId: 's', createdAt: new Date().toISOString(), durationSec: 600, tracks: [] }, null, 2));
const onTimeline = async (dir: string) => (JSON.parse(await fsp.readFile(path.join(dir, 'timeline.json'), 'utf8')) as { tracks: { id: string }[] }).tracks.some((track) => track.id === 'cohost-voice');

/** One segment: a reply played two seconds after the capture began, then the connection ends. */
async function segment(dir: string, start: number, id: string, options: ConstructorParameters<typeof LiveRecording>[0] = {}) {
  const recording = new LiveRecording(options);
  recording.attach(dir, start, id);
  recording.replyText(1, 'Bold of you to open with that.', true);
  recording.replyAudio(1, voice(1, LIVE_SAMPLE_RATE));
  recording.played(1, start + 2000);
  return recording;
}

test('a capture start hours old is believed when it is when the capture began, and not otherwise', () => {
  const created = '2026-12-04T13:00:00.000Z';
  const began = Date.parse(created) + 4_000; // the camera starts a few seconds after the capture is made
  const now = began + 3 * 60 * 60_000; // three hours into the show
  assert.equal(captureStartBelievable(began, created, now), true);
  assert.equal(captureStartBelievable(began + 2 * 60 * 60_000, created, now), false, 'not when the capture began');
  assert.equal(captureStartBelievable(now + 60 * 60_000, created, now), false, 'in the future');
  assert.equal(captureStartBelievable(Number.NaN, created, now), false);
  // A game opened with its own capture, as before: a moment ago.
  assert.equal(captureStartBelievable(Date.now() - 2000, new Date().toISOString()), true);
});

test('a show segment that ends while the capture goes on does not wait for a timeline that comes only at the end', async () => {
  const dir = await project();
  const start = Date.now() - 5000;
  const recording = await segment(dir, start, 'segment-1', { captureGoesOn: () => true });
  // (Sealing syncs its files to disk, which can take seconds on a busy machine; the timeline wait was 45.)
  const before = Date.now();
  const saved = await recording.save();
  assert.ok(Date.now() - before < 40_000, `it waited ${Date.now() - before} ms`);
  assert.equal(saved?.onTimeline, false);
  // The capture finishes: its timeline is written, and its finish puts every sealed segment on it.
  await timeline(dir);
  const second = await segment(dir, start, 'segment-2', { captureGoesOn: () => true });
  await second.save();
  await timeline(dir); // (finishSession writes it fresh, without the cohost)
  const composed = await composeIfBehind(dir);
  assert.ok(composed);
  assert.equal(composed.lanes.length, 2);
  assert.equal(await onTimeline(dir), true);
});

test('an ordinary connection still waits for the timeline, and the capture finish leaves the voice to it', async () => {
  const dir = await project();
  const start = Date.now() - 5000;
  const recording = await segment(dir, start, 'game');
  const saving = recording.save();
  await new Promise((resolve) => setTimeout(resolve, 600));
  await timeline(dir);
  // The connection is waiting for exactly this timeline, so the finish does not compose a second time.
  assert.equal(await composeIfBehind(dir), null);
  assert.equal((await saving)?.onTimeline, true);
  assert.equal(await onTimeline(dir), true);
  // Nothing sealed: nothing to do.
  assert.equal(await composeIfBehind(await project()), null);
  // (And composing again changes nothing.)
  await compose(dir, { preview: false });
  assert.equal(await onTimeline(dir), true);
});
