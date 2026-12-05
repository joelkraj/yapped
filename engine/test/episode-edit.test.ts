import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  cameraOffInEdit,
  cameraOffSpans,
  housekeepingRuns,
  insideExpr,
  audioPiecesGraph,
  planEdit,
  restarts,
  roomLevel,
  soundsBetweenWords,
  soundThreshold,
  toEditClock,
  toSessionClock,
  type EditUnit,
  type Look,
} from '../src/episode-edit.js';
import { ffmpeg, probe } from '../src/ffmpeg.js';

const u = (speaker: EditUnit['speaker'], startSec: number, endSec: number, text: string): EditUnit => ({ speaker, startSec, endSec, text });
const base = { recordingSec: 100, startSec: 0, endSec: 100, outer: [], events: [], leftOut: [] };
const length = (spans: { startSec: number; endSec: number }[]) => spans.reduce((sum, s) => sum + s.endSec - s.startSec, 0);
const cutsThrough = (plan: ReturnType<typeof planEdit>, units: EditUnit[]) => units.filter((unit) => plan.pieces.some((p) => unit.startSec < p.endSec && unit.endSec > p.startSec) && !plan.pieces.some((p) => unit.startSec >= p.startSec - 1e-6 && unit.endSec <= p.endSec + 1e-6));

test('a long silence is tightened to a beat, a short pause is left alone, and no line is cut', () => {
  const units = [u('creator', 1, 3, 'I bid five.'), u('cohost', 6, 8, 'Six, then.'), u('creator', 8.9, 10, 'Seven.'), u('cohost', 10.5, 12, 'Fine.')];
  const plan = planEdit({ ...base, recordingSec: 13, startSec: 0.5, endSec: 12.5, units });
  // The 3 s wait for the reply keeps 0.45 s after "five." and 0.35 s before "Six"; the 0.9 s and 0.5 s pauses stay.
  const deadAir = plan.removed.filter((r) => r.reason === 'dead-air');
  assert.equal(deadAir.length, 1);
  assert.ok(Math.abs(deadAir[0]!.startSec - 3.467) < 0.04 && Math.abs(deadAir[0]!.endSec - 5.667) < 0.04, JSON.stringify(deadAir));
  assert.deepEqual(cutsThrough(plan, units), [], 'every line is played whole');
  // On the frame grid, so the picture and the sound cut at the same instants.
  for (const piece of plan.pieces) for (const t of [piece.startSec, piece.endSec]) assert.ok(Math.abs(t * 30 - Math.round(t * 30)) < 0.01, `${t} is on the frame grid`);
  // Every second of the recording is either played or taken out for a reason (here the outer trims were not given).
  assert.ok(Math.abs(plan.editedSec + Object.values(plan.removedSec).reduce((a, b) => a + b, 0) - 13) < 1.05);
});

test('a laugh or a bell in a silence, and the moment a result lands, are never taken', () => {
  const units = [u('creator', 1, 2, 'Sold to me.'), u('cohost', 12, 13, 'Unbelievable.')];
  const laugh = { startSec: 3, endSec: 4.5 };
  const plan = planEdit({ ...base, recordingSec: 14, startSec: 0.5, endSec: 13.5, units, events: [{ t: 8, type: 'game', phase: 'sold' }, { t: 10, type: 'you-text' }], sounds: [laugh] });
  const playing = (t: number) => plan.pieces.some((p) => t >= p.startSec && t < p.endSec);
  assert.ok(playing(3.2) && playing(4.4), 'the laugh is kept');
  assert.ok(playing(7.9) && playing(8.5), 'the sale is kept, with a second after it');
  assert.ok(!playing(6) && !playing(11), 'the rest of the silence goes');
  assert.ok(!playing(10), 'a typed message is not a result');
});

test('f9340e: a mic check and its answer go; a line that also carries the game stays', () => {
  const units = [
    u('creator', 39.5, 40.0, 'Four.'),
    u('creator', 40.3, 42.0, 'Yo, can you hear me?'),
    u('cohost', 45.1, 46.8, 'Yeah, I hear you.'),
    u('creator', 48.5, 50.3, "All right, I'll go five"),
    u('creator', 280.6, 287.5, 'uh You lost this one buddy and note for the developer We got a we got to look into a bug.'),
    u('cohost', 287.7, 289.0, 'Go ahead, I\'m listening.'),
  ];
  assert.deepEqual(housekeepingRuns(units), [{ first: 1, last: 2 }]);
  const plan = planEdit({ ...base, recordingSec: 300, startSec: 39, endSec: 290, units });
  const house = plan.removed.filter((r) => r.reason === 'housekeeping');
  assert.equal(house.length, 1);
  assert.ok(house[0]!.startSec >= 40.0 && house[0]!.startSec < 40.3 && house[0]!.endSec > 46.8 && house[0]!.endSec <= 48.5, JSON.stringify(house));
  assert.match(house[0]!.why, /can you hear me/);
  assert.deepEqual(cutsThrough(plan, units), []);
  const playing = (t: number) => plan.pieces.some((p) => t >= p.startSec && t < p.endSec);
  assert.ok(playing(39.7) && playing(49) && playing(283), '"Four.", the next bid and the long line are played');
});

test('ecd0db and 6b90ef: twenty seconds on how the edit will pace it, and waiting on a stuck producer, are housekeeping', () => {
  const ecd = [
    u('cohost', 83.0, 83.6, 'Beef sticks.'),
    u('creator', 84.3, 85.1, 'you know, can you hold on?'),
    u('creator', 85.2, 87.1, 'Let me get a point across.'),
    u('creator', 87.2, 89.1, "We don't need to keep the pace live."),
    u('creator', 89.1, 92.8, 'We can always edit together to keep the pace and match the'),
    u('creator', 99.3, 104.9, 'We can slow down a little bit, but when we edit things together, we can pace it down shorter.'),
    u('creator', 106.8, 108.5, 'All right, you said 70 for chip.'),
  ];
  assert.deepEqual(housekeepingRuns(ecd), [{ first: 1, last: 4 }]);
  const six = [u('creator', 127.6, 128.7, 'The producer is stuck.'), u('cohost', 131.6, 133.6, "Yeah, let's just wait a second."), u('producer', 154.8, 156.3, 'Next up is a fog machine.')];
  assert.deepEqual(housekeepingRuns(six), [{ first: 0, last: 1 }]);
});

test('731f3d: banter about who reads the cards is not housekeeping, and a run the cohost answers stays', () => {
  const banter = [u('cohost', 91.2, 93.0, 'Stop stalling and read the next one.'), u('creator', 94.4, 96.8, "i don't read the next one the producer does you know this"), u('cohost', 98.0, 100.2, 'I know, just stop making excuses.')];
  assert.deepEqual(housekeepingRuns(banter), []);
  // A housekeeping line the cohost answers in words that are not housekeeping: taking it would leave the answer hanging.
  const answered = [u('creator', 10, 11, 'Hello?'), u('creator', 12, 13, 'Is the mic on?'), u('cohost', 15, 16, 'Yes, and you still lost.'), u('creator', 18, 19, 'Next.')];
  const plan = planEdit({ ...base, recordingSec: 20, startSec: 9.5, endSec: 19.5, units: answered });
  assert.equal(plan.removed.filter((r) => r.reason === 'housekeeping').length, 0);
});

test('what the creator left out is taken out of the middle, widened to whole lines', () => {
  const units = [u('creator', 1, 3, 'Opening.'), u('creator', 4, 6, 'A bad take here.'), u('cohost', 7, 9, 'And its answer.'), u('creator', 10, 12, 'Back to it.')];
  const plan = planEdit({ ...base, recordingSec: 13, startSec: 0.5, endSec: 12.5, units, leftOut: [{ startSec: 5, endSec: 8 }] });
  const out = plan.removed.filter((r) => r.reason === 'left-out');
  assert.equal(out.length, 1);
  assert.ok(out[0]!.startSec > 3 && out[0]!.startSec <= 4 && out[0]!.endSec >= 9 && out[0]!.endSec < 10, JSON.stringify(out));
  assert.deepEqual(cutsThrough(plan, units), []);
});

test('a game started over: the abandoned attempt is taken out', () => {
  const events = [
    { t: 5, type: 'game', phase: 'intro' },
    { t: 10, type: 'game', phase: 'bidding' },
    { t: 30, type: 'game', phase: 'intro' },
    { t: 35, type: 'game', phase: 'bidding' },
    { t: 60, type: 'game', phase: 'finished' },
  ];
  assert.deepEqual(restarts(events), [{ startSec: 5, endSec: 30 }]);
  assert.deepEqual(restarts([{ t: 5, type: 'game', phase: 'intro' }, { t: 9, type: 'game', phase: 'finished' }, { t: 12, type: 'game', phase: 'intro' }]), [], 'a second game after a finished one is not a restart');
  const units = [u('creator', 2, 4, 'Hi.'), u('creator', 6, 8, 'First go.'), u('cohost', 12, 14, 'Bid.'), u('creator', 31, 33, 'Again.'), u('cohost', 36, 38, 'Bid.')];
  const plan = planEdit({ ...base, recordingSec: 40, startSec: 1.5, endSec: 39, units, events });
  const restart = plan.removed.find((r) => r.reason === 'restart');
  assert.ok(restart && restart.startSec > 4 && restart.startSec <= 6 && restart.endSec > 14 && restart.endSec <= 31, JSON.stringify(restart));
});

test('the reasons add up to the recording', () => {
  const units = [u('creator', 5, 6, 'One.'), u('cohost', 9, 10, 'Two.'), u('creator', 15, 16, 'Three.')];
  const outer = [
    { startSec: 0, endSec: 4, reason: 'before-start' as const, why: 'before the first word' },
    { startSec: 17.5, endSec: 30, reason: 'after-end' as const, why: 'after the last word' },
  ];
  const plan = planEdit({ ...base, recordingSec: 30, startSec: 4, endSec: 17.5, outer, units });
  const total = plan.editedSec + Object.values(plan.removedSec).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(total - 30) < 0.05, `${total}`);
  assert.equal(plan.removedSec['before-start'], 4);
  assert.equal(plan.removedSec['after-end'], 12.5);
  assert.ok(Math.abs(plan.editedSec - length(plan.pieces)) < 0.001);
});

test('a sound is what rises over the room between words; the room itself is not', () => {
  // 0.05 s windows: a room at 0.01, speech at 0.3 from 1 to 2 s, a laugh at 0.1 from 4 to 4.5 s.
  const levels = Array.from({ length: 120 }, (_, i) => (i >= 20 && i < 40 ? 0.3 : i >= 80 && i < 90 ? 0.1 : 0.01));
  const speech = [{ startSec: 1, endSec: 2 }];
  const room = roomLevel(levels, 0.05, 0, speech, { startSec: 0, endSec: 6 });
  assert.equal(room, 0.01);
  const sounds = soundsBetweenWords(levels, 0.05, 0, soundThreshold(room), speech);
  assert.equal(sounds.length, 1);
  assert.ok(sounds[0]!.startSec <= 4 && sounds[0]!.endSec >= 4.5);
});

test('7506d8: the off card is a still stretch; a dark, still room is not; black is black', () => {
  const card: Look[] = Array.from({ length: 12 }, (_, i) => ({ t: i, low: 40, high: 55, dif: i === 1 ? 2 : 0.05, avg: 50.8 }));
  assert.deepEqual(cameraOffSpans(card).map((s) => s.kind), ['still']);
  assert.ok(cameraOffSpans(card)[0]!.startSec <= 1.5 && cameraOffSpans(card)[0]!.endSec >= 11);
  // 6b90ef: dark and still, but its sensor noise moves every look by 0.4 to 1.6.
  const dark: Look[] = Array.from({ length: 30 }, (_, i) => ({ t: i, low: 10, high: 50, dif: 0.4 + (i % 5) * 0.3, avg: 30 + (i % 3) }));
  assert.deepEqual(cameraOffSpans(dark), []);
  const black: Look[] = [...Array.from({ length: 6 }, (_, i) => ({ t: i, low: 16, high: 18, dif: 0, avg: 16 })), ...dark.map((l) => ({ ...l, t: l.t + 6 }))];
  const spans = cameraOffSpans(black);
  assert.equal(spans.length, 1);
  assert.equal(spans[0]!.kind, 'black');
  // A still stretch shorter than five looks does not count.
  assert.deepEqual(cameraOffSpans(card.slice(0, 4)), []);
});

test('a camera-off stretch is placed on the edit clock, only where the edit plays it', () => {
  const pieces = [{ startSec: 10, endSec: 20 }, { startSec: 30, endSec: 40 }];
  const off = cameraOffInEdit([{ startSec: 15, endSec: 35, kind: 'still' }], pieces);
  assert.deepEqual(off.map((o) => [o.atSec, o.untilSec]), [[5, 15]]);
  assert.equal(toEditClock(25, pieces), 10, 'a moment taken out lands where the edit goes on');
  assert.equal(toEditClock(45, pieces), null);
  assert.equal(toSessionClock(12, pieces), 32);
});

test('the edit is cut from one render: picture and sound keep the same pieces and the same length (measured)', { timeout: 120_000 }, async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'episode-edit-'));
  const pieces = [{ startSec: 0.5, endSec: 1.5 }, { startSec: 2.0, endSec: 2.9 }, { startSec: 3.6, endSec: 4.0 }];
  const graph = [
    `[0:v]select='${insideExpr(pieces, 0)}',setpts=N/FRAME_RATE/TB[v]`,
    ...audioPiecesGraph('1:a', pieces, 0, 'a'),
  ].join(';');
  const out = path.join(dir, 'cut.mkv');
  await ffmpeg(['-f', 'lavfi', '-i', 'testsrc=d=5:s=160x90:r=30', '-f', 'lavfi', '-i', 'sine=f=440:d=5:sample_rate=48000', '-filter_complex', graph, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-c:a', 'pcm_s16le', out]);
  const info = await probe(out);
  const want = length(pieces);
  const { stdout } = await ffmpeg(['-i', out, '-map', '0:v:0', '-f', 'framemd5', '-']);
  const frames = stdout.toString().split('\n').filter((line) => /^\s*0,/.test(line)).length;
  assert.equal(frames, Math.round(want * 30), 'one frame per thirtieth of a second kept');
  const { stdout: pcm } = await ffmpeg(['-i', out, '-map', '0:a:0', '-f', 's16le', '-ac', '1', '-']);
  const samples = pcm.length / 2;
  assert.ok(Math.abs(samples / 48000 - want) < 0.004, `sound ${samples / 48000} s for ${want} s`);
  assert.ok(Math.abs(info.durationSec - want) < 0.05);
  // At each join the sound is faded to (near) nothing: no step from one piece's tone to the next.
  for (const at of [1.0, 1.9]) {
    const i = Math.round(at * 48000);
    const around = Array.from({ length: 40 }, (_, k) => Math.abs(pcm.readInt16LE((i - 20 + k) * 2)));
    assert.ok(Math.min(...around) < 2000, `quiet at the join at ${at} s`);
  }
});

test("publishing holds an episode whose edit found the camera off for a stretch, and only that episode, not the session's Shorts", async () => {
  const { cameraOffReason, longCameraOff } = await import('../src/publish/camera.js');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'episode-camoff-'));
  await fsp.mkdir(path.join(dir, 'episode'), { recursive: true });
  const write = (body: object) => fsp.writeFile(path.join(dir, 'episode', 'episode.json'), JSON.stringify(body));
  await write({ kind: 'episode', title: 't', warnings: [] });
  assert.equal(await longCameraOff(dir, 'episode'), undefined);
  await new Promise((r) => setTimeout(r, 20));
  await write({ kind: 'episode', title: 't', warnings: ['The camera shows no picture (black, the "camera off" card or a frozen frame) for 12 s of the episode: 1:02-1:14.'], cameraOff: [{ atSec: 62, untilSec: 74, kind: 'still' }] });
  assert.match((await longCameraOff(dir, 'episode')) ?? '', /no picture .* 12 s .*1:02-1:14/);
  // The partial stretch is the episode's, not the session's: the Shorts' session-wide reason stays unset.
  assert.equal(await cameraOffReason(dir), undefined);
  assert.equal(await longCameraOff(dir, 'some-short'), undefined);
});

test('a segment video writes where its camera showed the off card, on its own clock (rendered)', { timeout: 180_000 }, async () => {
  const { renderSegment, SEGMENT_EDIT_FILE } = await import('../src/editing/long-segments.js');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'segment-camoff-'));
  await fsp.mkdir(path.join(dir, 'tracks'));
  // 20 s of moving picture, then 15 s of a still grey card; one voice track the whole time.
  await ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=160x120:r=10:d=20', '-f', 'lavfi', '-i', 'color=c=0x505050:s=160x120:r=10:d=15', '-filter_complex', '[0][1]concat=n=2:v=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(dir, 'tracks', 'cam.mp4')]);
  await ffmpeg(['-f', 'lavfi', '-i', 'sine=f=300:d=35:sample_rate=48000', '-c:a', 'pcm_s16le', path.join(dir, 'tracks', 'mic.wav')]);
  const timeline = { version: 1, sessionId: 's', createdAt: '', durationSec: 35, tracks: [{ id: 'creator-cam', kind: 'video', file: 'tracks/cam.mp4', offsetSec: 0, durationSec: 35 }, { id: 'creator-mic', kind: 'audio', file: 'tracks/mic.wav', offsetSec: 0, durationSec: 35 }] } as never;
  const candidate = { id: 'segment-a', segmentId: 'a', title: 'A', segmentKind: 'challenge', startSec: 0, endSec: 35, pieces: [{ startSec: 2, endSec: 12 }, { startSec: 15, endSec: 33 }], durationSec: 28, selected: true, reasons: [], chapters: [], youtubeChapters: false, moments: [] };
  const out = path.join(dir, 'seg');
  const made = await renderSegment({ projectDir: dir, timeline, candidate, outDir: out });
  const record = JSON.parse(await fsp.readFile(path.join(out, SEGMENT_EDIT_FILE), 'utf8')) as { cameraOff: { video: { atSec: number; untilSec: number }[] } };
  assert.equal(record.cameraOff.video.length, 1);
  // The card starts at 20 s on the session clock: 10 s of the first piece plus 5 s into the second, 15 s in.
  const [off] = record.cameraOff.video;
  assert.ok(Math.abs(off!.atSec - 15) <= 1.1 && Math.abs(off!.untilSec - 28) <= 0.6, JSON.stringify(off));
  assert.deepEqual(made.cameraOff, record.cameraOff.video);
});

test('13dad1: the edit starts with what is said, not on a moment of silence before a mic check that was taken out', () => {
  const units = [u('creator', 2.4, 3.9, "All right, my mic wasn't working."), u('creator', 3.9, 5.2, 'Am I can you hear me now?'), u('cohost', 7.6, 10.6, "You'll completely ruin your dead last pick, Joel."), u('creator', 10.5, 11.8, 'All right, whatever you say')];
  const plan = planEdit({ ...base, recordingSec: 14, startSec: 1.4, endSec: 13, units });
  assert.ok(plan.pieces[0]!.startSec > 7 && plan.pieces[0]!.startSec < 7.6, JSON.stringify(plan.pieces));
  const total = plan.editedSec + Object.values(plan.removedSec).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(total - 14) < 1.5);
});

test('game talk that shares a word with housekeeping is not housekeeping: "Hold on, let me think.", "Is it a bug?", "I\'m stuck"', () => {
  const think = [u('cohost', 2, 4, 'Is your celebrity alive, yes or no?'), u('creator', 6, 7.5, 'Hold on, let me think.'), u('cohost', 9, 10.5, 'Take your time, genius.'), u('creator', 12, 13.5, 'Okay, is it Taylor Swift?')];
  assert.deepEqual(housekeepingRuns(think), []);
  const plan = planEdit({ ...base, recordingSec: 15, startSec: 1.5, endSec: 14, units: think });
  assert.equal(plan.removed.filter((r) => r.reason === 'housekeeping').length, 0);
  const whoAmI = [u('cohost', 2, 4, 'Ask me something.'), u('creator', 5, 6, 'Is it a bug?'), u('cohost', 8, 9.5, 'Wrong, think bigger.'), u('creator', 12, 14, "I'm stuck, give me another clue."), u('cohost', 16, 17, 'Ha. It flies.'), u('creator', 18, 19, 'I hear you, but no.'), u('creator', 21, 22, 'Wait a second, is it a plane?'), u('creator', 24, 25, 'Just waiting for your answer.')];
  assert.deepEqual(housekeepingRuns(whoAmI), []);
  // The real ones still are.
  for (const line of ['Yo, can you hear me?', "All right, my mic wasn't working.", 'The producer is stuck.', 'What are we waiting on?', 'Alright, this this game mode is broken.', 'We need to fix this.', "We don't need to keep the pace live."]) assert.deepEqual(housekeepingRuns([u('creator', 1, 2, line)]), [{ first: 0, last: 0 }], line);
});

test('6b90ef: a housekeeping line said in one breath with the line before it is not cut out of the breath ("What d-")', () => {
  // The lines as the transcriber split them, and the words heard (each at least a quarter second, as makeEpisode pads them).
  const units = [u('cohost', 247.98, 248.92, "You're out of money."), u('creator', 249.77, 250.59, "All right, let's see."), u('creator', 250.65, 251.39, "What's the last item?"), u('creator', 251.53, 252.13, 'What do we wait?'), u('creator', 252.13, 253.09, 'What are we waiting on?'), u('cohost', 255.35, 256.56, "Let's just wait a second."), u('creator', 306.34, 308.0, "All right, so I guess we're never gonna")];
  const heard = [[250.83, 250.95], [251.15, 251.39], [251.53, 251.71], [251.71, 251.85], [251.85, 252.03], [252.03, 252.13]].map(([a, b]) => {
    const mid = (a! + b!) / 2;
    return b! - a! >= 0.25 ? { startSec: a!, endSec: b! } : { startSec: mid - 0.125, endSec: mid + 0.125 };
  });
  const plan = planEdit({ ...base, recordingSec: 310, startSec: 247.5, endSec: 309, units, heard });
  // No piece starts or ends inside a word or a line.
  for (const piece of plan.pieces) for (const t of [piece.startSec, piece.endSec]) {
    assert.ok(!units.some((one) => t > one.startSec + 0.01 && t < one.endSec - 0.01), `${t} is inside a line`);
    assert.ok(!heard.some((one) => t > one.startSec + 0.01 && t < one.endSec - 0.01), `${t} is inside a word`);
  }
  assert.deepEqual(cutsThrough(plan, units), []);
});

test('ecd0db: a run of housekeeping the cohost comes back to a few lines later stays, so its answer is not about nothing', () => {
  const ecd = [
    u('cohost', 83.0, 83.6, 'Beef sticks.'),
    u('creator', 84.3, 85.1, 'you know, can you hold on?'),
    u('creator', 85.2, 87.1, 'Let me get a point across.'),
    u('creator', 87.2, 89.1, "We don't need to keep the pace live."),
    u('creator', 89.1, 92.8, 'We can always edit together to keep the pace and match the'),
    u('creator', 93.9, 96.0, 'the reference short videos pace afterwards.'),
    u('creator', 97.0, 99.0, "We don't need to keep the pace live live."),
    u('creator', 99.3, 104.9, 'We can slow down a little bit, but when we edit things together, we can pace it down shorter.'),
    u('creator', 106.8, 108.5, 'All right, you said 70 for chip.'),
    u('cohost', 113.07, 116.83, "Editing doesn't fix a bad score. 60. Corn chips."),
    u('creator', 118, 119, 'Fine.'),
  ];
  const plan = planEdit({ ...base, recordingSec: 120, startSec: 82.5, endSec: 119.5, units: ecd });
  assert.equal(plan.removed.filter((r) => r.reason === 'housekeeping').length, 0, JSON.stringify(plan.removed));
  // Without the callback it goes, as before.
  const plain = planEdit({ ...base, recordingSec: 120, startSec: 82.5, endSec: 119.5, units: ecd.map((one) => (one.startSec === 113.07 ? { ...one, text: '60. Corn chips.' } : one)) });
  assert.equal(plain.removed.filter((r) => r.reason === 'housekeeping').length, 1);
});

test('a different game opened after one left unfinished, or one with a result in it, is not a restart', () => {
  const other = [
    { t: 5, type: 'game', phase: 'intro', format: 'who-am-i', title: 'Guess your Marvel character' },
    { t: 10, type: 'game', phase: 'question' },
    { t: 30, type: 'game', phase: 'intro', format: 'blind-auction', title: 'Build your doomsday bunker' },
  ];
  assert.deepEqual(restarts(other), []);
  const sold = [
    { t: 5, type: 'game', phase: 'intro', format: 'blind-auction', title: 'Bunker' },
    { t: 10, type: 'game', phase: 'sold' },
    { t: 30, type: 'game', phase: 'intro', format: 'blind-auction', title: 'Bunker' },
  ];
  assert.deepEqual(restarts(sold), []);
  const again = [
    { t: 5, type: 'game', phase: 'intro', format: 'blind-auction', title: 'Bunker' },
    { t: 10, type: 'game', phase: 'bidding' },
    { t: 30, type: 'game', phase: 'intro', format: 'blind-auction', title: 'Bunker' },
  ];
  assert.deepEqual(restarts(again), [{ startSec: 5, endSec: 30 }]);
});

test('a camera-off stretch the edit plays in slivers still counts', () => {
  // A 30 s card, tightened to 0.4 s slivers between lines said over it.
  const pieces = Array.from({ length: 6 }, (_, i) => ({ startSec: 10 + i * 5, endSec: 10.4 + i * 5 }));
  const off = cameraOffInEdit([{ startSec: 9, endSec: 39, kind: 'still' }], pieces);
  assert.equal(off.length, 1);
  assert.ok(Math.abs(off[0]!.untilSec - off[0]!.atSec - 2.4) < 0.01, JSON.stringify(off));
  // One sliver alone, under half a second, does not.
  assert.deepEqual(cameraOffInEdit([{ startSec: 9, endSec: 10.3, kind: 'still' }], pieces), []);
});

test('the edit never ends past what it may play, and a render started on the frame grid keeps every piece whole', () => {
  const units = [u('creator', 1, 3, 'One.'), u('cohost', 3.5, 5.99, 'Two.')];
  const endSec = 6.0251; // between frames: rounding to the nearest frame would end past it
  const plan = planEdit({ ...base, recordingSec: 7, startSec: 0.5, endSec, units });
  assert.ok(plan.pieces.at(-1)!.endSec <= endSec, JSON.stringify(plan.pieces));
  // The frames `select` keeps (the expression evaluated at t = k/30) are exactly the frames of the pieces, for a
  // render whose start is on the grid; at a start 0.5 to 1 ms after a frame boundary they were one short per piece.
  const pieces = [{ startSec: 100, endSec: 101 }, { startSec: 102, endSec: 103.5 }];
  const kept = (origin: number) => {
    const ranges = [...insideExpr(pieces, origin).matchAll(/between\(t,([-\d.]+),([-\d.]+)\)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    let n = 0;
    for (let k = 0; k < 30 * 10; k++) if (ranges.some(([a, b]) => k / 30 >= a! && k / 30 <= b!)) n++;
    return n;
  };
  for (const origin of [96, 96 + 1 / 30, 3000 / 30]) assert.equal(kept(origin), 75, `origin ${origin}`);
  assert.notEqual(kept(96 + 0.9775 / 30), 75, 'off the grid, inside the window where it breaks');
});
