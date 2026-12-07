import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Cut, Opportunity } from '@yapped/shared';

// produce() reads where the projects are when it is loaded, so the temporary folder is set first.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-evidence-'));
process.env.YAPPED_PROJECTS = root;
const { produce } = await import('../src/produce.js');
const { buildEdit } = await import('../src/render/autoedit.js');
const { sessionUnits } = await import('../src/render/moments.js');
const { checkPackaging, ledgerFromEvents, plannedOutcomes, readEditorial, subtract, unsupportedClaims } = await import('../src/editing/evidence.js');
const { checkedPackaging, episodeSpan } = await import('../src/episode.js');
const { editorialReasons } = await import('../src/editing/review.js');
type Steps = NonNullable<Parameters<typeof produce>[1]>['steps'];
type Moment = Awaited<ReturnType<typeof import('../src/render/moments.js').pickMoments>>[number];

const names = { creator: 'Joel', cohost: 'Gremlin' };
const sword = 'A samurai sword';

/** A blind auction where the creator says he does not want the sword, and the COHOST buys it: no reversal happens. */
const noReversal = [
  { t: 10, seq: 1, type: 'game', format: 'blind-auction', phase: 'bidding', item: sword, lineups: { creator: [], cohost: [] } },
  { t: 14, seq: 2, type: 'you-text', text: "I don't want the samurai sword, it's useless" },
  { t: 30, seq: 3, type: 'game', format: 'blind-auction', phase: 'sold', item: sword, lineups: { creator: [], cohost: [{ item: sword, price: 6 }] } },
];
/** The same, but the creator buys it himself: the reversal the brief hoped for. */
const reversal = [noReversal[0]!, noReversal[1]!, { ...noReversal[2]!, lineups: { creator: [{ item: sword, price: 6 }], cohost: [] } }];

const callback: Opportunity = { id: 'callback', when: { kind: 'claim-contradicted' }, cue: 'Compare his earlier claim', why: 'A real claim followed by a choice that contradicts it is a callback the edit can use.' };
const produced = { preset: 'produced-challenge', performance: 'directed' as const, knowledge: { creator: 'outline' as const, cohost: 'blind' as const }, cues: true, planned: [callback] };
const whole: Cut[] = [{ startSec: 0, endSec: 60 }];

test('a planned reversal that never happened: no title, stake line or description may assert it', () => {
  const ledger = ledgerFromEvents(noReversal);
  assert.ok(ledger.some((e) => e.kind === 'claim'), 'the line against the sword is a claim');
  assert.ok(!ledger.some((e) => e.kind === 'reversal'), 'the cohost buying it is not a reversal of the creator');
  const ctx = { ledger, production: produced, names, events: noReversal, within: whole };
  // The plan said a callback might come. It did not, and the record says so.
  assert.deepEqual(plannedOutcomes({ production: produced, ledger }), [{ id: 'callback', occurred: false, why: callback.why }]);

  for (const title of ['Joel swore he would never buy the sword... then bought it anyway', 'Joel caves on the samurai sword', 'Did Joel just change his mind???', 'He flip-flopped on the sword']) {
    const faults = unsupportedClaims(title, ctx);
    assert.ok(faults.length, `"${title}" was let through`);
    assert.match(faults.join(' '), /planned in the brief and never happened/);
  }
  // The Short is still made, under a title it can back; the stake line making the same claim is dropped.
  const packaged = checkPackaging({ title: 'Joel caves and buys the sword he hated', stake: 'He took it back' }, 'Mystery $20 draft: Joel vs Gremlin', ctx);
  assert.equal(packaged.title, 'Mystery $20 draft: Joel vs Gremlin');
  assert.equal(packaged.stake, undefined);
  assert.deepEqual(packaged.checks.map((c) => c.field), ['title', 'stake']);
  // The episode's writer is held to the same evidence, field by field.
  const written = checkedPackaging({ title: 'Is a samurai sword a good gift?', description: 'Joel insists the sword is useless, then goes back on it and buys it anyway.', thumbnail: 'HE CAVED' }, 'Mystery $20 draft', ctx);
  assert.equal(written.title, 'Is a samurai sword a good gift?');
  assert.equal(written.description, 'Joel and Gremlin, the AI cohost, play "Mystery $20 draft" from start to finish.');
  assert.equal(written.thumbnail, 'Mystery $20 draft');
  // A title that asserts nothing it cannot back stands.
  assert.deepEqual(unsupportedClaims('Is a samurai sword the right gift for the parents???', ctx), []);
});

test('a reversal that did happen may be named, but only by a cut that shows both halves of it', () => {
  const ledger = ledgerFromEvents(reversal);
  assert.ok(ledger.some((e) => e.kind === 'reversal'));
  const title = 'Joel swore he did not want the sword, then bought it anyway';
  assert.deepEqual(unsupportedClaims(title, { ledger, production: produced, names, events: reversal, within: [{ startSec: 12, endSec: 32 }] }), []);
  // The purchase is in the cut but the claim it reverses is not: the viewer would not see it.
  assert.ok(unsupportedClaims(title, { ledger, production: produced, names, events: reversal, within: [{ startSec: 28, endSec: 35 }] }).length);
});

test('wins, prices and the production mode in packaging are held to the board and the brief', () => {
  const scored = [
    { t: 5, type: 'game', format: 'who-am-i', score: { creator: 0, cohost: 0 } },
    { t: 40, type: 'game', format: 'who-am-i', score: { creator: 0, cohost: 1 } },
  ];
  const ctx = { ledger: [], production: produced, names, events: scored, within: whole };
  assert.deepEqual(unsupportedClaims('Gremlin wins again', ctx), []);
  assert.ok(unsupportedClaims('Joel beats the AI', ctx).length);
  assert.ok(unsupportedClaims('Gremlin loses it', ctx).length);
  // A price must be one the ledger saw paid inside the cut.
  const sold = ledgerFromEvents(reversal);
  assert.deepEqual(unsupportedClaims('Joel paid $6 for a sword', { ...ctx, ledger: sold, events: reversal }), []);
  assert.ok(unsupportedClaims('Joel paid $14 for a sword', { ...ctx, ledger: sold, events: reversal }).length);
  // A briefed, directed game is not "blind" or "unscripted"; an ordinary session is.
  assert.ok(unsupportedClaims('Bidding blind on mystery items', ctx).length);
  assert.ok(unsupportedClaims('Totally unscripted', ctx).length);
  assert.deepEqual(unsupportedClaims('Bidding blind on mystery items', { ...ctx, production: null }), []);
});

test('a win is claimed only from a cut that shows it: the final score counts when the cut holds the point that settled it', () => {
  // Gremlin wins round one at 20 s; Joel wins the next two, the last at 90 s, and the game 2-1.
  const scored = [
    { t: 5, type: 'game', format: 'who-am-i', score: { creator: 0, cohost: 0 } },
    { t: 20, type: 'game', format: 'who-am-i', score: { creator: 0, cohost: 1 } },
    { t: 55, type: 'game', format: 'who-am-i', score: { creator: 1, cohost: 1 } },
    { t: 90, type: 'game', format: 'who-am-i', score: { creator: 2, cohost: 1 } },
    { t: 95, type: 'game', format: 'who-am-i', score: { creator: 2, cohost: 1 } },
  ];
  const ctx = { ledger: [], production: null, names, events: scored };
  // A Short of round one shows Gremlin winning, not Joel: the game's final result is not in it.
  assert.ok(unsupportedClaims('Joel beats Gremlin', { ...ctx, within: [{ startSec: 8, endSec: 24 }] }).length);
  assert.deepEqual(unsupportedClaims('Gremlin wins it', { ...ctx, within: [{ startSec: 8, endSec: 24 }] }), []);
  // The whole game, or the last round, shows the point that settled it.
  assert.deepEqual(unsupportedClaims('Joel beats Gremlin', { ...ctx, within: [{ startSec: 0, endSec: 100 }] }), []);
  assert.deepEqual(unsupportedClaims('Joel beats Gremlin', { ...ctx, within: [{ startSec: 80, endSec: 96 }] }), []);
});

test('nothing in a stretch the creator left out backs a claim, however close to the cut it is', () => {
  const ledger = ledgerFromEvents(reversal);
  const title = 'Joel swore he did not want the sword, then bought it anyway';
  const out = [{ startSec: 28, endSec: 31 }];
  // The beat ran 12 to 32 s; Joel left out 28 to 31, where the sword sold. The cut is what is left of it.
  const within = subtract([{ startSec: 12, endSec: 32 }], out);
  assert.ok(unsupportedClaims(title, { ledger, production: produced, names, events: reversal, within, out }).length, 'a reversal left out of the video was let through');
  assert.ok(unsupportedClaims('Joel paid $6 for a sword', { ledger, production: produced, names, events: reversal, within, out }).length, 'a price left out of the video was let through');
  // Without the leave-out the same cut backs both.
  assert.deepEqual(unsupportedClaims(title, { ledger, production: produced, names, events: reversal, within: [{ startSec: 12, endSec: 32 }] }), []);
});

test('the reviewer keeps each editorial reason by name', () => {
  assert.deepEqual(editorialReasons({ hook: 8, payoff: 8, clarity: 8, conflict: 8, premise: 8, coherent: 8, note: '' }, true), []);
  const reasons = editorialReasons({ hook: 4, payoff: 5, clarity: 7, conflict: 7, premise: 3, coherent: 5, note: '' }, false);
  for (const reason of [/premise not understandable/, /hook not supported/, /exchange not coherent/, /ending does not pay off/, /would not post/]) assert.ok(reasons.some((r) => reason.test(r)), String(reason));
});

// ---------- Left-out stretches, bad takes and marks ----------

/** A 16-bit mono WAV that is loud (someone talking) inside the given stretches and silent elsewhere. */
function wav(durationSec: number, loud: Cut[]): Buffer {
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

const word = (speaker: string, text: string, startSec: number, endSec: number) => ({ speaker, text, startSec, endSec });

let made = 0;
/** A session the real cutter can work on: two tracks with speech where the words say, and a log. */
async function recorded(opts: { log?: object[]; editorial?: object } = {}) {
  const id = `2026-12-04-11-00-0${made}-evid0${made++}`;
  const dir = path.join(root, id);
  for (const sub of ['tracks', 'events', 'edits']) await fsp.mkdir(path.join(dir, sub), { recursive: true });
  // Joel 2-6 s and 20-24 s; Gremlin 8-12 s and 26-30 s. (A minute long: shorter is a test the producer refuses to cut.)
  await fsp.writeFile(path.join(dir, 'tracks', 'creator-mic.wav'), wav(40, [{ startSec: 2, endSec: 6 }, { startSec: 20, endSec: 24 }]));
  await fsp.writeFile(path.join(dir, 'tracks', 'cohost-voice.wav'), wav(40, [{ startSec: 8, endSec: 12 }, { startSec: 26, endSec: 30 }]));
  const timeline = { durationSec: 60, tracks: [{ id: 'creator-mic', kind: 'audio', file: 'tracks/creator-mic.wav', offsetSec: 0 }, { id: 'cohost-voice', kind: 'audio', file: 'tracks/cohost-voice.wav', offsetSec: 0 }], events: 'events/session.jsonl' };
  await fsp.writeFile(path.join(dir, 'timeline.json'), JSON.stringify(timeline));
  const words = [
    word('creator', 'Is', 2.1, 2.5), word('creator', 'the', 2.6, 3), word('creator', 'sword', 3.1, 4), word('creator', 'useless?', 4.1, 5.8),
    word('cohost', 'No', 8.1, 9), word('cohost', 'it', 9.1, 9.8), word('cohost', 'rules.', 9.9, 11.8),
    // Said in the stretch the creator then left out.
    word('creator', 'Forget', 20.1, 21), word('creator', 'that', 21.1, 22), word('creator', 'bit.', 22.1, 23.8),
    word('cohost', 'Fine', 26.1, 27), word('cohost', 'then.', 27.1, 29.8),
  ];
  await fsp.writeFile(path.join(dir, 'events', 'words.json'), JSON.stringify(words));
  await fsp.writeFile(path.join(dir, 'events', 'session.jsonl'), (opts.log ?? []).map((line) => JSON.stringify(line)).join('\n') + '\n');
  if (opts.editorial) await fsp.writeFile(path.join(dir, 'editorial.json'), JSON.stringify(opts.editorial));
  return { id, dir, timeline: timeline as never };
}

const leaveOut = [
  { t: 18, type: 'marker', marker: { id: 'k1', kind: 'exclude-start', at: 0, by: 'creator' }, atSessionSec: 18 },
  { t: 25, type: 'marker', marker: { id: 'k2', kind: 'exclude-end', at: 0, by: 'creator' }, atSessionSec: 25 },
];

test('a stretch the creator left out is never cut in, even when the chosen beats cover it', async () => {
  // No editorial.json: the engine stopped before writing it, so the markers come from the log.
  const { dir, timeline } = await recorded({ log: leaveOut });
  const edit = await buildEdit({ projectDir: dir, timeline, id: 'all', title: 'Is the sword useless?', beats: [{ startSec: 0, endSec: 32 }], names, avatarDir: path.join(dir, 'no-art') });
  for (const cut of edit.cuts) assert.ok(cut.endSec <= 18 || cut.startSec >= 25, `cut ${cut.startSec}-${cut.endSec} reaches into 18-25`);
  // What was said around it is kept, and nothing said in it is captioned.
  assert.ok(edit.cuts.some((cut) => cut.startSec <= 3 && cut.endSec >= 5));
  assert.ok(edit.cuts.some((cut) => cut.startSec <= 27 && cut.endSec >= 29));
  const said = edit.captions.map((caption) => caption.text).join(' ');
  assert.doesNotMatch(said, /Forget|that bit/);
  assert.match(said, /sword/);
  assert.deepEqual(edit.evidence!.leftOut, [{ startSec: 18, endSec: 25 }]);
  assert.equal(edit.evidence!.source, 'log');
  // A beat inside nothing but the left-out stretch is not an edit at all.
  await assert.rejects(buildEdit({ projectDir: dir, timeline, id: 'none', title: 'x', beats: [{ startSec: 19, endSec: 24.5 }], names, avatarDir: path.join(dir, 'no-art') }), /left out/);
});

test('left out and bad takes are not offered to the picker; a mark is noted on the lines it covers', async () => {
  const editorial = {
    markers: [
      { id: 'k1', kind: 'exclude-start', atSec: 18 },
      { id: 'k2', kind: 'exclude-end', atSec: 25 },
      // Pressed just after Gremlin's first line: that take is bad.
      { id: 'k3', kind: 'bad-take', atSec: 12.5 },
      { id: 'k4', kind: 'mark', atSec: 30 },
    ],
    exclusions: [{ fromSec: 18, toSec: 25, startId: 'k1', endId: 'k2' }],
    ledger: [],
  };
  const { dir, timeline } = await recorded({ editorial });
  const { units, editorial: read } = await sessionUnits(dir, timeline);
  const text = units.map((unit) => unit.text).join(' | ');
  assert.doesNotMatch(text, /Forget/);
  assert.doesNotMatch(text, /rules/);
  assert.match(text, /Fine then/);
  assert.equal(read.source, 'editorial.json');
  assert.equal(read.marks.length, 1);
  // The bad take reaches back over what was just said, not the whole session.
  assert.ok(read.badTakes[0]!.startSec > 2);
  // The cut itself is made around both.
  const edit = await buildEdit({ projectDir: dir, timeline, id: 'all', title: 'x', beats: [{ startSec: 0, endSec: 32 }], names, avatarDir: path.join(dir, 'no-art') });
  assert.doesNotMatch(edit.captions.map((c) => c.text).join(' '), /rules|Forget/);
  assert.ok(edit.evidence!.marked >= 1);
});

test('a leave-out that is never ended runs to the end of the session, and an episode is trimmed or refused', async () => {
  const read = await readEditorial(fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-none-')), [leaveOut[0]!], 40);
  assert.deepEqual(read.exclusions.map(({ startSec, endSec }) => [startSec, endSec]), [[18, 40]]);
  assert.deepEqual(subtract([{ startSec: 0, endSec: 30 }], [{ startSec: 10, endSec: 12 }]), [{ startSec: 0, endSec: 10 }, { startSec: 12, endSec: 30 }]);
  // The episode is one piece: an end left out is trimmed off it, a middle one stops it.
  assert.deepEqual(episodeSpan({ startSec: 1, endSec: 39 }, [{ startSec: 30, endSec: 40 }]), { span: { startSec: 1, endSec: 30 }, inside: [] });
  assert.deepEqual(episodeSpan({ startSec: 1, endSec: 39 }, [{ startSec: 18, endSec: 25 }]).inside, [{ startSec: 18, endSec: 25 }]);
});

test('every caption is a word somebody can be heard saying', async () => {
  const { dir, timeline } = await recorded();
  // A word of Joel's timed into a stretch where his mic is silent (Gremlin is talking): nobody hears it.
  const words = JSON.parse(await fsp.readFile(path.join(dir, 'events', 'words.json'), 'utf8')) as object[];
  words.push(word('creator', 'phantom', 10, 10.5));
  await fsp.writeFile(path.join(dir, 'events', 'words.json'), JSON.stringify(words));
  const edit = await buildEdit({ projectDir: dir, timeline, id: 'heard', title: 'x', beats: [{ startSec: 0, endSec: 13 }], names, avatarDir: path.join(dir, 'no-art') });
  assert.doesNotMatch(edit.captions.map((c) => c.text).join(' '), /phantom/);
  assert.deepEqual(edit.evidence!.unheard.map((w) => w.text), ['phantom']);
  assert.match(edit.evidence!.technical.join(' '), /no source audio/);
  // One stray word is repaired, not a reason to reject the cut.
  assert.equal(edit.evidence!.rejects, false);
});

test('the producer replaces a title the evidence does not back, and keeps technical and editorial reasons apart', async () => {
  const log = [...noReversal.map((e) => ({ ...e, t: e.t / 2 })), ...leaveOut];
  const { id, dir } = await recorded({ log });
  // production.json: a produced challenge that planned the callback.
  await fsp.writeFile(path.join(dir, 'production.json'), JSON.stringify({ v: 1, preset: 'produced-challenge', policy: { v: 1, preset: 'produced-challenge', knowledge: { creator: 'outline', cohost: 'blind' }, reveal: 'seeded', performance: 'directed', cues: { on: true }, participation: 'active' }, brief: { opportunities: [callback] } }));
  const built: { id: string; title: string }[] = [];
  const moment: Moment = { id: 'caves', title: 'Joel caves and buys the sword anyway', stake: 'Human vs AI', why: '', units: [0, 1], beats: [{ startSec: 0, endSec: 32 }], review: { hook: 4, payoff: 7, clarity: 7, conflict: 7, premise: 7, coherent: 7, note: '' }, post: true, belowBar: true };
  let picked = moment;
  const steps: Steps = {
    hasModel: () => true,
    pick: async () => [picked],
    whole: async () => {
      throw new Error('no whole game here');
    },
    turns: async () => [],
    build: async (o) => {
      built.push({ id: o.id, title: o.title });
      return buildEdit(o);
    },
    render: async (o) => ({ file: path.join(o.projectDir, 'timeline.json'), layout: 'speaker' as const }),
    episode: async () => {
      throw new Error('not in this test');
    },
    references: async () => new Set<string>(),
  };
  // Below the bar (hook 4): held, in the record with the reviewer's reasons, never built or rendered, and
  // not listed (2026-12-07, Joel: "Don't offer below-bar picks").
  const held = await produce(id, { steps });
  assert.equal(held.status, 'done', held.error);
  const doubted = held.shorts[0]!;
  assert.ok(doubted.belowBar && doubted.held);
  assert.equal(doubted.rendered, false);
  assert.deepEqual(built, []);
  assert.ok(!fs.existsSync(path.join(dir, 'edits', 'caves.json')));
  assert.deepEqual(doubted.rejected?.technical, []);
  assert.match(doubted.rejected!.editorial.join(' '), /hook not supported/);
  const { listShorts } = await import('../src/shorts.js');
  assert.ok(!(await listShorts('k')).some((v) => v.sessionId === id && v.id === 'caves'));
  // The same pick marked great is made, and its title checked against the evidence.
  picked = { ...moment, review: { hook: 9, payoff: 9, clarity: 8, conflict: 8, premise: 8, coherent: 8, note: '' }, belowBar: undefined };
  const result = await produce(id, { steps, fresh: true });
  assert.equal(result.status, 'done', result.error);
  const short = result.shorts[0]!;
  assert.deepEqual(built, [{ id: 'caves', title: short.title }]);
  assert.equal(short.titleWas, 'Joel caves and buys the sword anyway');
  assert.doesNotMatch(short.title, /cave|anyway/i);
  assert.ok(!short.belowBar);
  const edit = JSON.parse(await fsp.readFile(path.join(dir, 'edits', 'caves.json'), 'utf8')) as { title: string; packaging?: { field: string }[]; evidence?: { leftOut: Cut[]; production: { preset: string } } };
  assert.equal(edit.title, short.title);
  assert.equal(edit.packaging?.[0]?.field, 'title');
  // The pick is rebuilt from its lines (withContext), and a stretch the creator left out has none, so the
  // edit's beats never reach it: nothing to report as left out, and nothing of it in the cut.
  assert.deepEqual(edit.evidence?.leftOut, []);
  const cuts = (edit as unknown as { cuts: Cut[] }).cuts;
  assert.ok(!cuts.some((cut) => cut.startSec < 24 && cut.endSec > 20), JSON.stringify(cuts));
  assert.equal(edit.evidence?.production.preset, 'produced-challenge');
  // What withContext built it from is on record beside the stored pick (2026-12-07 review).
  const record = JSON.parse(await fsp.readFile(path.join(dir, 'production', 'moments-in-context.json'), 'utf8')) as { moment: { id: string; context?: { playedSec: number } } }[];
  assert.equal(record[0]!.moment.id, 'caves');
  assert.ok(record[0]!.moment.context && record[0]!.moment.context.playedSec > 0);
});

test('the moment style lets a pause before a result keep its time; the tight style does not', async () => {
  const { planCuts } = await import('../src/render/autoedit.js');
  const spoke = { creator: [{ startSec: 10, endSec: 12 }], cohost: [{ startSec: 13.2, endSec: 15 }] };
  // A 1.2 s silence between the question and the answer, just before a result at 13.5 s.
  const tight = planCuts([{ startSec: 9.5, endSec: 15.5 }], spoke, [], 60);
  const moment = planCuts([{ startSec: 9.5, endSec: 15.5 }], spoke, [], 60, { style: 'moment', earned: [{ startSec: 11, endSec: 15 }] });
  assert.equal(tight.length, 2, 'the tight style cuts the pause out');
  assert.equal(moment.length, 1, 'the moment style keeps it');
});

test('the producer checks a title against the cut as it will be, with what was left out of the middle taken out', async () => {
  // The sword sells to Joel at 30 s, and Joel left out 28 to 31.5 s. The beat runs 0 to 32 s, as a whole
  // game's single beat does; the video will not show the sale.
  const cutOut = [
    { t: 28, type: 'marker', marker: { id: 'k1', kind: 'exclude-start', at: 0, by: 'creator' }, atSessionSec: 28 },
    { t: 31.5, type: 'marker', marker: { id: 'k2', kind: 'exclude-end', at: 0, by: 'creator' }, atSessionSec: 31.5 },
  ];
  const { id } = await recorded({ log: [...reversal, ...cutOut] });
  // (Marked great: below the bar a pick is held and never built, so its title would not be checked.)
  const moment: Moment = { id: 'paid', title: 'Joel paid $6 for a sword', stake: '', why: '', units: [0, 1], beats: [{ startSec: 0, endSec: 32 }], review: { hook: 9, payoff: 9, clarity: 8, conflict: 8, note: '' }, post: true };
  const steps: Steps = {
    hasModel: () => true,
    pick: async () => [moment],
    whole: async () => null,
    turns: async () => [],
    build: async (o) => buildEdit(o),
    render: async (o) => ({ file: path.join(o.projectDir, 'timeline.json'), layout: 'speaker' as const }),
    episode: async () => {
      throw new Error('not in this test');
    },
    references: async () => new Set<string>(),
  };
  const result = await produce(id, { steps });
  const short = result.shorts[0]!;
  assert.equal(short.titleWas, 'Joel paid $6 for a sword');
  assert.doesNotMatch(short.title, /\$6/);
});
