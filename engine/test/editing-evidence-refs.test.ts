import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

// The edit's modules read where the projects are when they are loaded, so a temporary folder is set first.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-evidence-refs-'));
process.env.YAPPED_PROJECTS = root;
const { buildEdit } = await import('../src/render/autoedit.js');
const { ledgerFromEvents, readEditorial } = await import('../src/editing/evidence.js');

const names = { creator: 'Joel', cohost: 'Gremlin' };
const sword = 'A samurai sword';
const connection = '2026-12-04T11-00-00-000Z';

/** A blind auction where the creator says he does not want the sword, then buys it: a reversal. */
const reversal = [
  { t: 1, seq: 4, type: 'game', format: 'blind-auction', phase: 'bidding', item: sword, lineups: { creator: [], cohost: [] } },
  { t: 3, seq: 7, type: 'you-text', text: "I don't want the samurai sword, it's useless" },
  { t: 9, seq: 12, type: 'game', format: 'blind-auction', phase: 'sold', item: sword, lineups: { creator: [{ item: sword, price: 6 }], cohost: [] } },
];

test('a replayed ledger names the exact events behind each entry, as the live ledger would', () => {
  const ledger = ledgerFromEvents(reversal, () => connection);
  const claim = ledger.find((entry) => entry.kind === 'claim')!;
  const turn = ledger.find((entry) => entry.kind === 'reversal')!;
  assert.deepEqual(claim.refs, [`${connection}#7`]);
  // Both halves: the line against it and the sale that went against it, by their own seq, not their place in the log.
  assert.deepEqual(turn.refs, [`${connection}#7`, `${connection}#12`]);
});

test('a composed log of several connections names each event by its own connection', () => {
  const lanes = [{ ...reversal[0]!, lane: 'conn-a' }, { ...reversal[1]!, lane: 'conn-a' }, { ...reversal[2]!, seq: 3, lane: 'conn-b' }];
  const turn = ledgerFromEvents(lanes).find((entry) => entry.kind === 'reversal')!;
  assert.deepEqual(turn.refs, ['conn-a#7', 'conn-b#3']);
});

test('an older log with no seq, or no way to tell its connection, still gives the ledger, naming nothing', () => {
  const old = ledgerFromEvents(reversal.map(({ seq: _seq, ...rest }) => rest), () => connection);
  assert.ok(old.some((entry) => entry.kind === 'reversal'));
  for (const entry of old) assert.deepEqual(entry.refs, []);
  for (const entry of ledgerFromEvents(reversal)) assert.deepEqual(entry.refs, []);
});

test('readEditorial carries refs from editorial.json, and an older file without them still reads', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-refs-file-'));
  const ledger = [
    { id: 'L1', at: 0, atSec: 3, kind: 'claim', by: 'creator', observed: 'The creator said no.', item: sword, stance: 'against', refs: [`${connection}#7`] },
    { id: 'L2', at: 0, atSec: 9, kind: 'reversal', by: 'creator', observed: 'Then bought it.', resolves: 'L1', refs: [`${connection}#7`, `${connection}#12`] },
  ];
  await fsp.writeFile(path.join(dir, 'editorial.json'), JSON.stringify({ connectionId: connection, markers: [], exclusions: [], ledger }));
  const read = await readEditorial(dir, [], 60);
  assert.deepEqual(read.ledger.map((entry) => entry.refs), [[`${connection}#7`], [`${connection}#7`, `${connection}#12`]]);

  await fsp.writeFile(path.join(dir, 'editorial.json'), JSON.stringify({ markers: [], exclusions: [], ledger: ledger.map(({ refs: _refs, ...rest }) => rest) }));
  const older = await readEditorial(dir, [], 60);
  assert.equal(older.ledger.length, 2);
  for (const entry of older.ledger) assert.deepEqual(entry.refs, []);
});

test('a ledger replayed from the log takes its connection from the project: its lane, or editorial.json', async () => {
  const laned = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-refs-lane-'));
  await fsp.mkdir(path.join(laned, 'lanes', connection), { recursive: true });
  await fsp.writeFile(path.join(laned, 'lanes', connection, 'manifest.json'), JSON.stringify({ lane: connection }));
  const fromLane = await readEditorial(laned, reversal, 60);
  assert.deepEqual(fromLane.ledger.find((entry) => entry.kind === 'reversal')!.refs, [`${connection}#7`, `${connection}#12`]);

  // editorial.json written with no ledger (an ordinary session the creator marked): the replay uses its connection.
  const filed = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-refs-filed-'));
  await fsp.writeFile(path.join(filed, 'editorial.json'), JSON.stringify({ connectionId: 'conn-z', markers: [], exclusions: [], ledger: [] }));
  assert.deepEqual((await readEditorial(filed, reversal, 60)).ledger.find((entry) => entry.kind === 'claim')!.refs, ['conn-z#7']);

  // Nothing says whose it was: no names are made up.
  const bare = await readEditorial(fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-refs-bare-')), reversal, 60);
  for (const entry of bare.ledger) assert.deepEqual(entry.refs, []);
});

/** A 16-bit mono WAV that is loud inside the given stretches and silent elsewhere. */
function wav(durationSec: number, loud: { startSec: number; endSec: number }[]): Buffer {
  const rate = 8000;
  const n = Math.round(durationSec * rate);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const on = loud.some((span) => t >= span.startSec && t < span.endSec);
    data.writeInt16LE(on ? Math.round(Math.sin(t * 2 * Math.PI * 220) * 9000) : 0, i * 2);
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

test('a built edit lists, for every observed entry it relies on, the events behind it', async () => {
  const dir = path.join(root, '2026-12-04-11-00-00-refs');
  for (const sub of ['tracks', 'events', 'edits']) await fsp.mkdir(path.join(dir, sub), { recursive: true });
  await fsp.writeFile(path.join(dir, 'tracks', 'creator-mic.wav'), wav(20, [{ startSec: 2, endSec: 6 }]));
  await fsp.writeFile(path.join(dir, 'tracks', 'cohost-voice.wav'), wav(20, [{ startSec: 7, endSec: 11 }]));
  const timeline = { durationSec: 20, tracks: [{ id: 'creator-mic', kind: 'audio', file: 'tracks/creator-mic.wav', offsetSec: 0 }, { id: 'cohost-voice', kind: 'audio', file: 'tracks/cohost-voice.wav', offsetSec: 0 }], events: 'events/session.jsonl' };
  await fsp.writeFile(path.join(dir, 'timeline.json'), JSON.stringify(timeline));
  const words = [
    { speaker: 'creator', text: 'I', startSec: 2.1, endSec: 2.5 }, { speaker: 'creator', text: "don't", startSec: 2.6, endSec: 3.5 }, { speaker: 'creator', text: 'want', startSec: 3.6, endSec: 4.5 }, { speaker: 'creator', text: 'it.', startSec: 4.6, endSec: 5.8 },
    { speaker: 'cohost', text: 'Sold', startSec: 7.1, endSec: 8 }, { speaker: 'cohost', text: 'to', startSec: 8.1, endSec: 9 }, { speaker: 'cohost', text: 'you.', startSec: 9.1, endSec: 10.8 },
  ];
  await fsp.writeFile(path.join(dir, 'events', 'words.json'), JSON.stringify(words));
  await fsp.writeFile(path.join(dir, 'events', 'session.jsonl'), reversal.map((line) => JSON.stringify(line)).join('\n') + '\n');
  await fsp.mkdir(path.join(dir, 'lanes', connection), { recursive: true });
  await fsp.writeFile(path.join(dir, 'lanes', connection, 'manifest.json'), JSON.stringify({ lane: connection }));

  const edit = await buildEdit({ projectDir: dir, timeline: timeline as never, id: 'refs', title: 'x', beats: [{ startSec: 0, endSec: 12 }], names, avatarDir: path.join(dir, 'no-art') });
  const observed = edit.evidence!.observed;
  assert.ok(observed.some((entry) => entry.kind === 'reversal'), 'the reversal is inside the cut');
  for (const entry of observed) {
    assert.ok(entry.refs.length > 0, `${entry.kind} at ${entry.atSec}s names no event`);
    for (const ref of entry.refs) assert.match(ref, new RegExp(`^${connection}#\\d+$`));
  }
  // And they survive being written as the edit's JSON.
  const written = JSON.parse(JSON.stringify(edit.evidence)) as { observed: { refs: string[] }[] };
  assert.deepEqual(written.observed.map((entry) => entry.refs), observed.map((entry) => entry.refs));
});
