import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

/**
 * The edit reads the mutes (see production/direction.ts): the stretches when direction was off and when
 * the cohost was silenced. They are noted, never cut out, and no title or stake line may credit the
 * producer, or a line of the cohost's, inside a stretch where it could not have happened. A session
 * recorded before mutes were kept is read exactly as before. Everything here is local files.
 */
process.env.YAPPED_PROJECTS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-evidence-mutes-'));
const { checkPackaging, leftOut, ledgerFromEvents, mutedIn, mutedStretches, readEditorial, subtract, unsupportedClaims } = await import('../src/editing/evidence.js');
type ObservedEntry = import('../src/editing/evidence.js').ObservedEntry;

const names = { creator: 'Joel', cohost: 'Gremlin' };
const tmp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `yapped-mutes-${name}-`));
const mute = (t: number, what: 'direction' | 'cohost', muted: boolean, extra: Record<string, unknown> = {}) => ({ t, type: 'mute', what, muted, atSessionSec: t, ...extra });

test('readEditorial carries the muted stretches from the file and the log, once each, and leaves none of them out', async () => {
  const dir = tmp('both');
  // The file's copy of the first two, and one the log lost; a repeated press of the same state.
  fs.writeFileSync(
    path.join(dir, 'editorial.json'),
    JSON.stringify({
      v: 1,
      markers: [],
      exclusions: [],
      ledger: [],
      mutes: [
        { what: 'direction', muted: true, at: 0, atSec: 4 },
        { what: 'direction', muted: false, at: 0, atSec: 9.5 },
        { what: 'cohost', muted: true, at: 0, atSec: 20 },
      ],
    }),
  );
  const events = [mute(4, 'direction', true), mute(5, 'direction', true), mute(9.5, 'direction', false), mute(30, 'cohost', false), mute(50, 'direction', true)];
  const editorial = await readEditorial(dir, events, 60);
  assert.equal(editorial.source, 'editorial.json');
  assert.deepEqual(editorial.muted, {
    direction: [
      { startSec: 4, endSec: 9.5 },
      // Never lifted: runs to the end.
      { startSec: 50, endSec: 60 },
    ],
    cohost: [{ startSec: 20, endSec: 30 }],
  });
  // Muting is not a leave-out: no stretch of it is cut out of anything.
  assert.deepEqual(leftOut(editorial), []);
  assert.deepEqual(subtract([{ startSec: 0, endSec: 60 }], leftOut(editorial)), [{ startSec: 0, endSec: 60 }]);
  // The edit's record keeps those the cut reaches into.
  assert.deepEqual(mutedIn(editorial.muted, [{ startSec: 25, endSec: 40 }]), { direction: [], cohost: [{ startSec: 20, endSec: 30 }] });
});

test('a recording cut short has its mutes from the log alone', async () => {
  const dir = tmp('log');
  const editorial = await readEditorial(dir, [mute(2, 'cohost', true), mute(7, 'cohost', false)], 30);
  assert.equal(editorial.source, 'log');
  assert.deepEqual(editorial.muted, { direction: [], cohost: [{ startSec: 2, endSec: 7 }] });
});

test('a session from before mutes were kept reads and checks exactly as before', async () => {
  const dir = tmp('old');
  const events = [
    { t: 10, seq: 1, type: 'game', format: 'blind-auction', phase: 'bidding', item: 'A lamp', lineups: { creator: [], cohost: [] } },
    { t: 14, seq: 2, type: 'cohost-said', text: 'I love the lamp' },
    { t: 20, seq: 3, type: 'cohost-said', text: "I don't want the lamp, it's garbage" },
  ];
  const editorial = await readEditorial(dir, events, 40);
  assert.equal(editorial.source, 'none');
  assert.deepEqual(editorial.muted, { direction: [], cohost: [] });
  const ctx = { ledger: editorial.ledger, production: null, names, events, within: [{ startSec: 0, endSec: 40 }] };
  for (const title of ['Gremlin changed its mind on the lamp', 'The producer set this one up', 'Gremlin roasts the lamp']) {
    assert.deepEqual(unsupportedClaims(title, ctx), unsupportedClaims(title, { ...ctx, muted: { direction: [], cohost: [] } }), title);
  }
  assert.deepEqual(unsupportedClaims('The producer set this one up', ctx), []);
  assert.deepEqual(unsupportedClaims('Gremlin roasts the lamp', ctx), []);
});

test("a cohost's change of mind it said while muted is never credited; a move on the board still is", () => {
  const events = [
    { t: 10, seq: 1, lane: 'c1', type: 'game', format: 'blind-auction', phase: 'bidding', item: 'A lamp', lineups: { creator: [], cohost: [] } },
    { t: 14, seq: 2, lane: 'c1', type: 'cohost-said', text: 'I love the lamp' },
    { t: 20, seq: 3, lane: 'c1', type: 'cohost-said', text: "I don't want the lamp, it's garbage" },
  ];
  const ledger = ledgerFromEvents(events);
  const reversal = ledger.find((entry) => entry.kind === 'reversal');
  assert.ok(reversal && reversal.by === 'cohost' && reversal.amount === undefined, 'a change of mind in words');
  const title = 'Gremlin changes its mind about the lamp';
  const base = { ledger, production: null, names, events, within: [{ startSec: 0, endSec: 40 }] };
  assert.deepEqual(unsupportedClaims(title, base), []);
  // Muted from 18 to 25: the line that reversed it could not have been heard.
  assert.equal(unsupportedClaims(title, { ...base, muted: { direction: [], cohost: [{ startSec: 18, endSec: 25 }] } }).length, 1);
  // The same, read from the events' own mute lines, as every caller that passes the events gets.
  assert.equal(unsupportedClaims(title, { ...base, events: [...events, mute(18, 'cohost', true, { lane: 'c1' }), mute(25, 'cohost', false, { lane: 'c1' })] }).length, 1);
  // A mute of another connection's cohost says nothing about this one.
  assert.deepEqual(unsupportedClaims(title, { ...base, muted: { direction: [], cohost: [{ startSec: 18, endSec: 25, lane: 'c2' }] } }), []);
  // The first half said while muted: the reversal has nothing heard to go back on.
  assert.equal(unsupportedClaims(title, { ...base, muted: { direction: [], cohost: [{ startSec: 12, endSec: 16 }] } }).length, 1);
  // Muted only after it said both: credited.
  assert.deepEqual(unsupportedClaims(title, { ...base, muted: { direction: [], cohost: [{ startSec: 21, endSec: 40 }] } }), []);

  // A purchase is a move on the board, made whether or not the cohost could speak.
  const bought: ObservedEntry = { id: 'L9', kind: 'choice', by: 'cohost', atSec: 22, observed: 'The cohost got A lamp for $6.', item: 'A lamp', amount: 6, refs: [] };
  assert.deepEqual(unsupportedClaims('Gremlin paid $6 for a lamp', { ...base, ledger: [bought], muted: { direction: [], cohost: [{ startSec: 0, endSec: 40 }] } }), []);
});

test('the producer is credited with a set-up only where direction was on and did something in the cut', () => {
  const shown = { t: 12, type: 'proposal', id: 'p1', action: 'cue', outcome: 'shown' };
  const title = 'The producer set this one up';
  const at = (events: Record<string, unknown>[], within: { startSec: number; endSec: number }[], direction: { startSec: number; endSec: number }[]) =>
    unsupportedClaims(title, { ledger: [], production: null, names, events: events as never, within, muted: { direction, cohost: [] } });
  // Direction muted for the whole cut: nothing could have been set up.
  assert.match(at([], [{ startSec: 0, endSec: 30 }], [{ startSec: 0, endSec: 60 }]).join(' '), /direction was muted/);
  // A cue shown in the cut while direction was on backs it.
  assert.deepEqual(at([shown], [{ startSec: 0, endSec: 30 }], [{ startSec: 20, endSec: 60 }]), []);
  // A cue logged inside the muted stretch backs nothing; nor does one outside the cut, or one dropped.
  assert.equal(at([{ ...shown, t: 25 }], [{ startSec: 0, endSec: 30 }], [{ startSec: 20, endSec: 60 }]).length, 1);
  assert.equal(at([{ ...shown, t: 50 }], [{ startSec: 0, endSec: 30 }], [{ startSec: 20, endSec: 40 }]).length, 1);
  assert.equal(at([{ ...shown, outcome: 'dropped' }], [{ startSec: 0, endSec: 30 }], [{ startSec: 20, endSec: 60 }]).length, 1);
  // A cut that never reaches a muted stretch is held to nothing new.
  assert.deepEqual(at([], [{ startSec: 0, endSec: 15 }], [{ startSec: 20, endSec: 60 }]), []);
  // Other ways of saying it.
  for (const said of ['Set up by the producer', "The AI producer's twist", 'The director planted the sword']) {
    assert.equal(unsupportedClaims(said, { ledger: [], production: null, names, events: [], within: [{ startSec: 0, endSec: 30 }], muted: { direction: [{ startSec: 0, endSec: 30 }], cohost: [] } }).length, 1, said);
  }
});

test('packaging that has the cohost saying something needs a stretch of the cut where it could be heard', () => {
  const ctx = { ledger: [], production: null, names, events: [mute(10, 'cohost', true), mute(40, 'cohost', false)], within: [{ startSec: 15, endSec: 35 }] };
  assert.match(unsupportedClaims('Gremlin roasts Joel', ctx).join(' '), /Gremlin was muted for all of this cut/);
  // Part of the cut has it on: it may have said something there.
  assert.deepEqual(unsupportedClaims('Gremlin roasts Joel', { ...ctx, within: [{ startSec: 30, endSec: 45 }] }), []);
  // What the creator says is not the cohost's.
  assert.deepEqual(unsupportedClaims('Joel roasts Gremlin', ctx), []);
  // The Short is still made, under the plain title.
  const packaged = checkPackaging({ title: 'Gremlin roasts Joel' }, 'Mystery draft: Joel vs Gremlin', ctx);
  assert.equal(packaged.title, 'Mystery draft: Joel vs Gremlin');
});

test('mutedStretches pairs each connection apart and keeps nothing of no length', () => {
  const out = mutedStretches(
    [
      { what: 'cohost', muted: true, atSec: 1, lane: 'a' },
      { what: 'cohost', muted: true, atSec: 2, lane: 'b' },
      { what: 'cohost', muted: false, atSec: 3, lane: 'a' },
      { what: 'direction', muted: true, atSec: 5 },
      { what: 'direction', muted: false, atSec: 5 },
      { what: 'direction', muted: false, atSec: 6 },
    ],
    10,
  );
  assert.deepEqual(out, { direction: [], cohost: [{ startSec: 1, endSec: 3, lane: 'a' }, { startSec: 2, endSec: 10, lane: 'b' }] });
});

/** A 16-bit mono WAV, loud (someone talking) inside the given stretches and silent elsewhere. */
function wav(durationSec: number, loud: { startSec: number; endSec: number }[]): Buffer {
  const rate = 8000;
  const n = Math.round(durationSec * rate);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    if (loud.some((span) => t >= span.startSec && t < span.endSec)) data.writeInt16LE(Math.round(Math.sin(t * 2 * Math.PI * 220) * 9000), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVE', 8);
  head.write('fmt ', 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

/** A session the real cutter can work on: speech on both tracks where the words say, and the given log. */
function recorded(name: string, log: object[]) {
  const dir = tmp(name);
  for (const sub of ['tracks', 'events', 'edits']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tracks', 'creator-mic.wav'), wav(40, [{ startSec: 2, endSec: 6 }, { startSec: 20, endSec: 24 }]));
  fs.writeFileSync(path.join(dir, 'tracks', 'cohost-voice.wav'), wav(40, [{ startSec: 8, endSec: 12 }, { startSec: 26, endSec: 30 }]));
  const timeline = { durationSec: 60, tracks: [{ id: 'creator-mic', kind: 'audio', file: 'tracks/creator-mic.wav', offsetSec: 0 }, { id: 'cohost-voice', kind: 'audio', file: 'tracks/cohost-voice.wav', offsetSec: 0 }], events: 'events/session.jsonl' };
  fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify(timeline));
  const word = (speaker: string, text: string, startSec: number, endSec: number) => ({ speaker, text, startSec, endSec });
  fs.writeFileSync(
    path.join(dir, 'events', 'words.json'),
    JSON.stringify([
      word('creator', 'Is', 2.1, 2.5), word('creator', 'the', 2.6, 3), word('creator', 'sword', 3.1, 4), word('creator', 'useless?', 4.1, 5.8),
      word('cohost', 'No', 8.1, 9), word('cohost', 'it', 9.1, 9.8), word('cohost', 'rules.', 9.9, 11.8),
      word('creator', 'Fair', 20.1, 21), word('creator', 'enough', 21.1, 23.8),
      word('cohost', 'Fine', 26.1, 27), word('cohost', 'then.', 27.1, 29.8),
    ]),
  );
  fs.writeFileSync(path.join(dir, 'events', 'session.jsonl'), log.map((line) => JSON.stringify(line)).join('\n') + '\n');
  return { dir, timeline: timeline as never };
}

test('the edit autoedit builds lists the muted stretches its cut reaches, keeps them in the video, and an old session gets no such field', async () => {
  const { buildEdit } = await import('../src/render/autoedit.js');
  // Direction off 14-22 s, inside the cut; the cohost muted 45-50 s, after anything the beats reach.
  const { dir, timeline } = recorded('built', [mute(14, 'direction', true), mute(22, 'direction', false), mute(45, 'cohost', true), mute(50, 'cohost', false)]);
  const edit = await buildEdit({ projectDir: dir, timeline, id: 'muted', title: 'Is the sword useless?', beats: [{ startSec: 0, endSec: 32 }], names, avatarDir: path.join(dir, 'no-art') });
  assert.deepEqual(edit.evidence!.muted, { direction: [{ startSec: 14, endSec: 22 }], cohost: [] });
  assert.deepEqual(edit.evidence!.leftOut, []);
  // Muting is not a leave-out: what was said while direction was off is still in the video.
  assert.ok(edit.cuts.some((cut) => cut.startSec <= 21 && cut.endSec >= 23), 'the line said while direction was muted is cut in');
  assert.match(edit.captions.map((caption) => caption.text).join(' '), /Fair enough/);

  // The same session recorded before mutes were kept: the record has no muted field at all.
  const old = recorded('old', []);
  const before = await buildEdit({ projectDir: old.dir, timeline: old.timeline, id: 'old', title: 'Is the sword useless?', beats: [{ startSec: 0, endSec: 32 }], names, avatarDir: path.join(old.dir, 'no-art') });
  assert.equal('muted' in before.evidence!, false);
  assert.deepEqual(before.cuts, edit.cuts);
});
