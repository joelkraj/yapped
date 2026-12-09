import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AuctionState, GameState, LiveEvent, ShowState } from '@yapped/shared';
import { createShows, SPEECH_WAIT_MS, type ShowRecord } from '../src/show/shows.js';

/**
 * Shows: a rundown that only changes segment at a legal boundary, Joel's overrides that make any older
 * automation worthless, and a record on disk of what actually happened.
 */

const START = Date.parse('2026-11-27T19:46:20Z');

function setup(segments: unknown[], extra: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-shows-'));
  let now = START;
  const scenes: string[] = [];
  const shows = createShows(root, { now: () => now }, { onScene: (scene) => scenes.push(scene) });
  const show = shows.create({ title: 'Friday show', segments, ...extra });
  return { root, shows, show, id: show.rundown.showId, scenes, at: (sec: number) => (now = START + sec * 1000), now: () => now };
}

const RUNDOWN = [
  { id: 'draft', kind: 'challenge', title: 'Mystery $20 draft', deckId: 'mystery-b94d', budgetSec: 600 },
  { id: 'talk', kind: 'conversation', title: 'Talk it over', budgetSec: 300 },
  { id: 'chat', kind: 'chat', title: 'Chat questions' },
  { id: 'outro', kind: 'break', title: 'Back soon', scene: 'ending' },
];

const auction = (phase: AuctionState['phase'], itemNumber: number) => ({ format: 'blind-auction', title: 'Mystery $20 draft', phase, itemNumber, itemCount: 8 }) as unknown as GameState;
const readerAudio = (ms: number) => 'A'.repeat(ms * 64);

/**
 * The $20 mystery draft of 2026-11-27 (_live-logs/2026-11-27T19-46-20-514Z.jsonl, read and not written),
 * as its studio was sent it: the game's phases, the reader's lines with their lengths, when the cohost
 * started and finished each line, and when the creator started and stopped talking. Seconds from the start.
 */
const DRAFT: (number | string)[][] = [[12.5,"game","intro",0],[13.6,"r",1764],[13.6,"game","bidding",1],[16.1,"cs"],[18,"game","bidding",1],[18.9,"cd"],[23,"game","sold",1],[24.8,"ys"],[24.8,"ye"],[24.8,"cs"],[26.6,"cd"],[34.6,"r",1329],[34.6,"game","bidding",2],[34.9,"ys"],[35.6,"ye"],[36.3,"cs"],[36.7,"cd"],[37.3,"cs"],[37.4,"game","bidding",2],[38.2,"cd"],[39.3,"game","bidding",2],[40,"ys"],[40,"ye"],[40,"cs"],[40.1,"game","bidding",2],[41.1,"cd"],[42,"game","bidding",2],[42.8,"ys"],[42.8,"ye"],[42.8,"cs"],[42.9,"game","sold",2],[43.7,"cd"],[46.7,"ys"],[46.7,"ye"],[48.3,"cs"],[48.7,"cd"],[52,"cs"],[53.9,"cd"],[59.5,"ys"],[59.6,"ye"],[59.6,"cs"],[62.5,"cd"],[70.9,"ys"],[70.9,"ye"],[70.9,"cs"],[74.1,"cd"],[74.7,"r",1248],[74.7,"game","bidding",3],[76.1,"cs"],[76.2,"game","bidding",3],[76.3,"cd"],[78.6,"game","bidding",3],[79.4,"ys"],[79.4,"ye"],[79.4,"cs"],[79.5,"game","bidding",3],[80.2,"cd"],[81.5,"game","bidding",3],[82.5,"ys"],[82.5,"ye"],[82.5,"cs"],[82.6,"game","bidding",3],[83.5,"cd"],[85.3,"ys"],[85.3,"game","bidding",3],[85.5,"ye"],[85.5,"cs"],[85.7,"game","sold",3],[87.6,"cd"],[106.5,"ys"],[106.5,"ye"],[106.5,"cs"],[108.1,"cd"],[111.8,"ys"],[111.8,"ye"],[111.8,"cs"],[114.2,"cd"],[119.7,"ys"],[119.8,"ye"],[119.8,"cs"],[121.2,"cd"],[121.8,"cs"],[123.5,"cd"],[125.4,"ys"],[127.9,"ye"],[129.9,"ys"],[129.9,"ye"],[131.4,"cs"],[132.1,"cd"],[154.7,"r",1300],[154.7,"game","bidding",4],[161.2,"ys"],[161.2,"game","bidding",4],[161.8,"ye"],[161.8,"cs"],[161.9,"game","sold",4],[164,"cd"],[164.6,"cs"],[165.4,"cd"],[167.5,"cs"],[169.3,"cd"],[177.6,"ys"],[177.7,"ye"],[177.7,"cs"],[180,"cd"],[187.3,"cs"],[187.9,"cd"],[198.9,"ys"],[198.9,"ye"],[198.9,"cs"],[203.1,"cd"],[204.1,"r",1692],[204.1,"game","bidding",5],[206.3,"cs"],[206.3,"cd"],[206.4,"game","bidding",5],[209.6,"game","sold",5],[210.6,"ys"],[210.6,"ye"],[210.6,"cs"],[211.4,"cd"],[212.5,"r",1364],[212.5,"game","bidding",6],[219.2,"game","bidding",6],[219.5,"ys"],[219.5,"ye"],[219.5,"cs"],[220.3,"cd"],[221.2,"cs"],[221.7,"game","bidding",6],[222.3,"cd"],[224.4,"game","sold",6],[224.6,"ys"],[227.1,"ye"],[230.4,"r",1273],[230.4,"game","bidding",7],[232.5,"cs"],[232.5,"cd"],[233.8,"game","bidding",7],[234.5,"cs"],[234.6,"game","sold",7],[235.3,"cd"],[237.9,"ys"],[238.1,"ye"],[239.5,"cs"],[239.5,"cd"],[247.8,"cs"],[249.1,"cd"],[254.2,"ys"],[254.2,"ye"],[255.1,"cs"],[255.7,"cd"],[310.2,"ys"],[310.2,"ye"],[310.2,"cs"],[311.8,"r",1044],[311.8,"game","sold",8],[313,"cd"],[314.8,"ys"],[319.2,"ye"],[321.5,"ys"],[321.5,"ye"],[321.5,"cs"],[324.2,"cd"],[327.7,"r",1920],[327.7,"game","sold",8],[330.5,"cs"],[332.2,"cd"],[344.4,"r",3187],[344.4,"game","finished",8],[348,"cs"],[349.6,"cd"],[355.1,"ys"],[355.4,"ye"],[356.7,"cs"]];

function replayed(entry: (number | string)[]): LiveEvent {
  switch (entry[1]) {
    case 'game':
      return { type: 'game', state: auction(entry[2] as AuctionState['phase'], entry[3] as number) };
    case 'r':
      return { type: 'reader', text: 'An item.', audio: readerAudio(entry[2] as number) };
    case 'cs':
      return { type: 'cohost-start', reply: 0, latencyMs: null };
    case 'cd':
      return { type: 'cohost-done' };
    case 'ys':
      return { type: 'you-start' };
    default:
      return { type: 'you-stop' };
  }
}

test('a real draft: an advance asked for mid-round waits for the round to end, then for the reader and the cohost, and goes the moment they are done', () => {
  const { shows, id, at, scenes } = setup(RUNDOWN);
  shows.begin(id);
  const told: ShowState[] = [];
  const live = shows.attach(id, 'draft', (state) => told.push(state));
  assert.equal(told[0]!.segmentId, 'draft', 'a connection is told where the show stands as it joins');

  let asked = false;
  let movedAt: number | null = null;
  for (const entry of DRAFT) {
    const sec = entry[0] as number;
    // Joel asks to move on while the second item is being bid on.
    if (!asked && sec >= 50) {
      at(50);
      asked = true;
      const answer = shows.advance(id);
      assert.match(answer.said, /Waiting for the round to finish/);
    }
    at(sec);
    live.event(replayed(entry));
    if (movedAt === null && shows.get(id).state.segmentId !== 'draft') movedAt = sec;
  }
  assert.equal(movedAt, 349.6, 'not one moment of the round was cut: it moved when the cohost finished its last line after the result');
  const after = shows.get(id);
  assert.equal(after.state.segmentId, 'talk');
  assert.equal(after.state.scene, 'conversation');
  assert.equal(after.progress.draft!.status, 'done');
  assert.equal(told.at(-1)!.segmentId, 'talk', 'the connection was told, so the studio can close it and open the next');
  assert.deepEqual(scenes, ['challenge', 'conversation']);
});

test('outside a game, an advance waits for the line being said, but not for ever on a line whose end never came', () => {
  const { shows, id, at } = setup(RUNDOWN);
  shows.begin(id);
  shows.advance(id); // the draft
  assert.equal(shows.get(id).state.segmentId, 'talk', 'with nothing live on it, a segment changes at once');
  const live = shows.attach(id, 'talk', () => undefined);
  at(10);
  live.event({ type: 'cohost-start', reply: 3, latencyMs: 400 });
  at(11);
  assert.match(shows.advance(id).said, /Waiting for the cohost to finish its line/);
  at(12);
  live.event({ type: 'you-start' });
  shows.tick();
  assert.equal(shows.get(id).state.segmentId, 'talk');
  // The cohost's "done" was lost: the show does not wait past SPEECH_WAIT_MS for it.
  at(11 + SPEECH_WAIT_MS / 1000 - 1);
  shows.tick();
  assert.equal(shows.get(id).state.segmentId, 'talk');
  at(11 + SPEECH_WAIT_MS / 1000);
  shows.tick();
  assert.equal(shows.get(id).state.segmentId, 'chat');
});

test('Joel overrides: automation decided before a manual change is dropped, never carried out late', () => {
  const { shows, id, at } = setup(RUNDOWN, { autoAdvance: true });
  shows.begin(id);
  const live = shows.attach(id, 'draft', () => undefined);
  live.event({ type: 'game', state: auction('bidding', 3) });
  const revision = shows.get(id).state.revision;

  // A scene by hand bumps the revision: a producer's scene change made before it is refused.
  shows.scene(id, 'chat');
  assert.equal(shows.automate(id, revision, { kind: 'scene', scene: 'challenge' }).ok, false);
  assert.equal(shows.get(id).state.scene, 'chat');

  // The budget runs out mid-round: an automatic advance waits for the round.
  at(601);
  shows.tick();
  const waiting = shows.get(id).pending;
  assert.equal(waiting?.by, 'automation');
  // Joel extends the segment: the automatic advance is gone, and the round ending does not bring it back.
  shows.extend(id, 'draft', 120);
  assert.equal(shows.get(id).pending, null);
  live.event({ type: 'game', state: auction('finished', 8) });
  assert.equal(shows.get(id).state.segmentId, 'draft');

  // Past the extended budget it asks again, and this time the round is over: it goes.
  at(721);
  shows.tick();
  assert.equal(shows.get(id).state.segmentId, 'talk');

  // On the next segment, Joel takes control: an automatic advance is refused, his own still works.
  const live2 = shows.attach(id, 'talk', () => undefined);
  shows.takeControl(id);
  at(1100);
  shows.tick();
  assert.equal(shows.get(id).pending, null, 'no budget advance while Joel has control');
  assert.equal(shows.automate(id, shows.get(id).state.revision, { kind: 'advance' }).ok, false);
  assert.equal(shows.advance(id).ok, true);
  assert.equal(shows.get(id).state.segmentId, 'chat');
  live2.detach();
});

test('a reconnect is a new revision: an automatic advance waiting from before the drop is not carried out after it', () => {
  const { shows, id, at } = setup(RUNDOWN, { autoAdvance: true });
  shows.begin(id);
  const first = shows.attach(id, 'draft', () => undefined);
  first.event({ type: 'game', state: auction('bidding', 2) });
  at(700);
  shows.tick();
  assert.equal(shows.get(id).pending?.by, 'automation');
  const before = shows.get(id).state.revision;
  // The connection drops mid-round. A drop is not a boundary: the automatic advance goes with it.
  first.detach();
  assert.equal(shows.get(id).state.segmentId, 'draft');
  assert.equal(shows.get(id).pending, null);
  const again = shows.attach(id, 'draft', () => undefined);
  assert.equal(shows.get(id).state.revision, before + 1);
  again.event({ type: 'game', state: auction('bidding', 2) });
  shows.tick();
  assert.equal(shows.get(id).state.segmentId, 'draft');
  // An old tab joining for a segment that is not on is told where the show is, and changes nothing.
  const told: ShowState[] = [];
  const stray = shows.attach(id, 'chat', (state) => told.push(state));
  assert.equal(told[0]!.segmentId, 'draft');
  assert.equal(shows.get(id).state.revision, before + 1);
  stray.detach();
});

test('skip, extend and reorder: the segment on now is left at once when skipped, played ones stay put, nonsense is refused', () => {
  const { shows, id } = setup(RUNDOWN);
  assert.throws(() => shows.advance(id), /not begun/);
  shows.begin(id);
  const live = shows.attach(id, 'draft', () => undefined);
  live.event({ type: 'game', state: auction('bidding', 4) });
  // Skipping the segment on now is Joel's call: it does not wait for the round.
  shows.skip(id, 'draft');
  assert.equal(shows.get(id).state.segmentId, 'talk');
  assert.equal(shows.get(id).progress.draft!.status, 'skipped');
  // One to come is left out.
  shows.skip(id, 'chat');
  assert.throws(() => shows.skip(id, 'draft'), /already been played/);
  // Only what is still to come can be reordered, each once.
  assert.throws(() => shows.reorder(id, ['outro', 'draft']), /still to come/);
  assert.throws(() => shows.reorder(id, ['outro', 'outro']), /still to come/);
  shows.reorder(id, ['outro']);
  assert.throws(() => shows.extend(id, 'draft', 60), /over/);
  assert.throws(() => shows.extend(id, 'talk', 5), /between 10 seconds/);
  shows.advance(id);
  assert.equal(shows.get(id).state.segmentId, 'outro', 'the skipped chat was passed over');
  assert.equal(shows.get(id).state.scene, 'ending');
  shows.advance(id);
  assert.equal(shows.get(id).endedAt !== null, true);
  assert.equal(shows.get(id).state.segmentId, null);
  assert.throws(() => shows.advance(id), /over/);
});

test('reordering with a segment on keeps it on and puts the rest in the new order', () => {
  const { shows, id } = setup(RUNDOWN);
  shows.begin(id);
  shows.reorder(id, ['outro', 'chat', 'talk']);
  const record = shows.get(id);
  assert.deepEqual(record.rundown.segments.map((s) => s.id), ['draft', 'outro', 'chat', 'talk']);
  assert.equal(record.state.segmentIndex, 0);
  shows.advance(id);
  assert.equal(shows.get(id).state.segmentId, 'outro');
});

test('the show is kept on disk: a restarted engine finds it where it was, and the log only ever grows', async () => {
  const { root, shows, id, at } = setup(RUNDOWN);
  shows.begin(id);
  at(5);
  shows.mute(id, 'direction', true);
  shows.participation(id, 'listening');
  shows.rehearsal(id, false);
  const before = JSON.parse(JSON.stringify(shows.get(id))) as ShowRecord;
  const logBefore = fs.readFileSync(path.join(root, id, 'log.jsonl'), 'utf8');
  shows.forget();
  const back = shows.get(id);
  assert.deepEqual(back, before);
  assert.equal(back.state.directionMuted, true);
  assert.equal(back.state.participation, 'listening');
  shows.advance(id);
  const logAfter = fs.readFileSync(path.join(root, id, 'log.jsonl'), 'utf8');
  assert.ok(logAfter.startsWith(logBefore), 'appended to, never rewritten');
  const types = (await shows.history(id)).map((entry) => entry.type);
  assert.deepEqual(types, ['created', 'begin', 'segment-start', 'mute', 'participation', 'rehearsal', 'advance-asked', 'segment-end', 'segment-start']);
  assert.ok(!fs.existsSync(path.join(root, id, 'show.json.next')));
  assert.deepEqual((await shows.list()).map((s) => s.showId), [id]);
});

test('a rundown is checked: unknown kinds, scenes and participation are refused rather than guessed at', () => {
  const { shows } = setup(RUNDOWN);
  assert.throws(() => shows.create({ segments: [] }), /at least one/);
  assert.throws(() => shows.create({ segments: [{ kind: 'podcast' }] }), /kind/);
  assert.throws(() => shows.create({ segments: [{ kind: 'chat', scene: 'backstage' }] }), /program scenes/);
  assert.throws(() => shows.create({ segments: [{ kind: 'chat', participation: 'loud' }] }), /participation/);
  assert.throws(() => shows.create({ segments: [{ kind: 'chat', deckId: '../../etc' }] }), /deck id/);
  assert.throws(() => shows.create({ segments: [{ kind: 'chat', budgetSec: 1 }] }), /budget/);
  assert.throws(() => shows.create({ segments: [{ id: 'talk', kind: 'conversation' }], presets: { talk: 'produced-challenge' } }), /only for a challenge/);
  assert.throws(() => shows.get('../_secrets'), /not a show id/);
  const made = shows.create({ segments: [{ kind: 'break' }, { kind: 'challenge', deckId: 'mystery-b94d' }], presets: { 'challenge-2': 'produced-challenge' } });
  assert.equal(made.rundown.segments[0]!.participation, 'offstage', 'a break is quiet unless it says otherwise');
  assert.equal(made.rundown.segments[1]!.scene, 'challenge');
  assert.equal(made.presets['challenge-2'], 'produced-challenge');
  assert.equal(made.rehearsal, true, 'a new show is a rehearsal until Joel says otherwise');
  // The react scene is one of the program scenes: a segment may ask for it and Joel may pick it by hand.
  const react = shows.create({ segments: [{ kind: 'conversation', scene: 'react' }] });
  assert.equal(react.rundown.segments[0]!.scene, 'react');
  assert.equal(shows.scene(react.rundown.showId, 'react').show.state.scene, 'react');
  // What a segment reacts to is checked with the rest (show-items.test.ts has every case), and a show
  // with none carries nothing about items, a day or a purpose.
  assert.throws(() => shows.create({ segments: [{ kind: 'conversation', title: 'Talk', plan: { type: 'karaoke' } }] }), /Segment "Talk": the plan's type/);
  assert.deepEqual(Object.keys(made).sort(), ['autoAdvance', 'begunAt', 'controlled', 'createdAt', 'endedAt', 'pending', 'presets', 'progress', 'rehearsal', 'rundown', 'state', 'v']);
  assert.equal('itemId' in made.state, false);
});
