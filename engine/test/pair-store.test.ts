import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

/**
 * The record between the creator and the cohost as it is kept on disk (cohost/pair-store.ts): made from
 * hand-made session folders in a throwaway projects folder, made again without changing, keeping what
 * the creator added himself, and telling whoever asked each time it changes.
 */

// Channel files are looked for in a throwaway folder, not the real one.
process.env.YAPPED_CHANNELS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-channels-'));
const { addCanon, CANON_KEPT, dropCanon, PairError, pairFacts, pairFile, pairNames, pairStakes, rebuild, setStake, settle, subscribePair } = await import('../src/cohost/pair-store.js');
const { listChannels } = await import('../src/channels.js');
const { repoRoot } = await import('../src/config.js');
type PairRecord = import('../src/cohost/pair-store.js').PairRecord;

const names = { creator: 'Joel', cohost: 'Gremlin' };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const WHO = '2026-12-01-19-00-00-aaaaaa';
const AUCTION = '2026-12-02-19-00-00-bbbbbb';
const DUEL = '2026-12-03-19-00-00-cccccc';

interface Made {
  /** session.json: null for none at all, a string to write it as it is. */
  info?: Record<string, unknown> | string | null;
  deck?: { id: string; title: string; format: string } | null;
  lines?: Record<string, unknown>[];
}

/** A session folder as the engine leaves one: its info, the deck it played, and its events. */
function makeSession(root: string, sessionId: string, made: Made): string {
  const dir = path.join(root, sessionId);
  fs.mkdirSync(path.join(dir, 'events'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'deck'), { recursive: true });
  const info = made.info === undefined ? { channel: 'main', persona: 'gremlin', creator: 'Joel' } : made.info;
  if (info !== null) fs.writeFileSync(path.join(dir, 'session.json'), typeof info === 'string' ? info : JSON.stringify(info, null, 2));
  if (made.deck) fs.writeFileSync(path.join(dir, 'deck', `${made.deck.id}.json`), JSON.stringify({ ...made.deck, items: [] }));
  writeEvents(dir, made.lines ?? []);
  return dir;
}

function writeEvents(dir: string, lines: Record<string, unknown>[]) {
  const all = [{ t: 0.1, type: 'trace', what: 'the session began' }, ...lines, { t: 400, type: 'cohost-reply', text: 'Good game.' }];
  fs.writeFileSync(path.join(dir, 'events', 'session.jsonl'), all.map((line) => JSON.stringify(line)).join('\n') + '\n');
}

const whoAmI = (creator: number, cohost: number, phase = 'finished') => ({ t: 300, type: 'game', format: 'who-am-i', style: 'together', title: 'Who Am I', phase, score: { creator, cohost } });
const auction = (verdict?: string) => ({
  t: 344.4,
  type: 'game',
  format: 'blind-auction',
  title: 'Mystery $20 draft',
  style: 'draft',
  phase: 'finished',
  ...(verdict ? { verdict } : {}),
  lineups: { creator: [{ item: 'A bottle of wine', price: 6 }], cohost: [{ item: 'A samurai sword', price: 14 }] },
});

/** A projects folder with three recorded games: Joel wins Who Am I, Gremlin claims a draft, Gremlin wins a duel. */
async function threeGames(): Promise<string> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-'));
  makeSession(root, WHO, { deck: { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' }, lines: [whoAmI(0, 0, 'asking'), whoAmI(3, 1)] });
  makeSession(root, AUCTION, { deck: { id: 'mystery-b94d', title: 'Meet the in-laws', format: 'blind-auction' }, lines: [{ ...auction(), phase: 'bidding' }, auction('claimed')] });
  makeSession(root, DUEL, { deck: { id: 'secret-foods', title: 'Secret foods', format: 'secret-duel' }, lines: [{ t: 200, type: 'game', format: 'secret-duel', title: 'Secret foods', phase: 'finished', score: { creator: 1, cohost: 2 } }] });
  // (So that nothing was written in the same instant as the first look.)
  await sleep(30);
  return root;
}

test('the record is made from the session folders, and made again without changing', async () => {
  const root = await threeGames();
  const first = await rebuild('gremlin', { projects: root, names });
  assert.deepEqual(first.rows.map((row) => [row.sessionId, row.winner, row.title]), [
    [DUEL, 'cohost', 'Secret foods'],
    [AUCTION, 'none', 'Meet the in-laws'],
    [WHO, 'creator', 'Movie villains'],
  ]);
  assert.equal(first.rows[1]!.claim, 'cohost');
  assert.equal(first.rows[1]!.deckId, 'mystery-b94d');
  assert.equal(first.rows[2]!.at, '2026-12-01T19:00:00Z');
  assert.deepEqual([first.score.creator, first.score.cohost, first.score.disputed, first.score.games], [1, 1, 1, 2]);
  assert.deepEqual(first.skipped, []);
  assert.equal(first.persona, 'gremlin');
  assert.deepEqual(first.names, names);
  assert.ok(first.receipts.some((one) => one.text === 'The most Gremlin has paid for one thing: $14 for A samurai sword, in Meet the in-laws.'));

  const file = pairFile('gremlin', root);
  assert.equal(file, path.join(root, '_pair', 'gremlin.json'));
  const written = fs.readFileSync(file, 'utf8');
  const stored = JSON.parse(written);
  assert.deepEqual([stored.v, stored.persona, stored.rows.length, stored.settled, stored.stake, stored.canon], [1, 'gremlin', 3, {}, null, []]);
  assert.equal(typeof stored.updatedAt, 'string');

  await rebuild('gremlin', { projects: root, names });
  assert.equal(fs.readFileSync(file, 'utf8'), written, 'a second rebuild leaves the same file');
  const read = await pairFacts('gremlin', { projects: root, names });
  assert.equal(fs.readFileSync(file, 'utf8'), written, 'and so does reading it');
  assert.deepEqual(read.rows, first.rows);
  assert.deepEqual(fs.readdirSync(path.join(root, '_pair')), ['gremlin.json'], 'no half-written file is left beside it');
});

test('a ruling, the stake and a kept line survive a rebuild', async () => {
  const root = await threeGames();
  const opts = { projects: root, names };
  await rebuild('gremlin', opts);

  const ruled = await settle(AUCTION, 'creator', { ...opts, persona: 'gremlin' });
  assert.deepEqual([ruled.score.creator, ruled.score.cohost, ruled.score.disputed], [2, 1, 0]);
  const row = ruled.rows.find((one) => one.sessionId === AUCTION)!;
  assert.equal(row.settledBy, 'joel');
  assert.deepEqual(row.recorded?.claim, 'cohost');

  const staked = await setStake('  Loser admits it\non camera ', { ...opts, persona: 'gremlin' });
  assert.equal(staked.stake?.text, 'Loser admits it on camera');
  const kept = await addCanon('Gremlin still says the canoe was a good buy', 'show:friday-night', { ...opts, persona: 'gremlin' });
  await addCanon('Joel owes Gremlin an apology for the yacht', undefined, { ...opts, persona: 'gremlin' });

  const again = await rebuild('gremlin', opts);
  assert.equal(again.rows.find((one) => one.sessionId === AUCTION)!.winner, 'creator');
  assert.equal(again.rows.find((one) => one.sessionId === AUCTION)!.settledBy, 'joel');
  assert.deepEqual([again.score.creator, again.score.cohost, again.score.disputed], [2, 1, 0]);
  assert.equal(again.stake?.text, 'Loser admits it on camera');
  assert.equal(again.stake?.setAt, staked.stake?.setAt);
  assert.deepEqual(again.canon.map((one) => [one.text, one.from]), [
    ['Joel owes Gremlin an apology for the yacht', undefined],
    ['Gremlin still says the canoe was a good buy', 'show:friday-night'],
  ]);
  assert.equal(again.canon[1]!.id, kept.canon[0]!.id);
  const stored = JSON.parse(fs.readFileSync(pairFile('gremlin', root), 'utf8'));
  assert.deepEqual(stored.settled, { [AUCTION]: 'creator' });

  // The cohost is told all of it, and the ruling can be taken back.
  assert.match((await import('../src/cohost/pair.js')).pairBlock(again, { for: 'cohost' }), /you have won 1 and Joel 2|Joel has won 2 and you 1/);
  const back = await settle(AUCTION, 'none', { ...opts, persona: 'gremlin' });
  assert.equal(back.score.disputed, 1);
  assert.equal(back.rows.find((one) => one.sessionId === AUCTION)!.claim, 'cohost');
  assert.deepEqual(JSON.parse(fs.readFileSync(pairFile('gremlin', root), 'utf8')).settled, {});
});

test('only a game the recording left open can be ruled on', async () => {
  const root = await threeGames();
  const opts = { projects: root, names, persona: 'gremlin' };
  makeSession(root, '2026-12-04-19-00-00-dddddd', { deck: { id: 'snacks', title: 'Rank the snacks', format: 'blind-ranking' }, lines: [{ t: 90, type: 'game', format: 'blind-ranking', title: 'Rank the snacks', phase: 'finished', boards: { creator: ['a'], cohost: ['b'] } }] });
  const refused = async (work: Promise<unknown>, status: number, saying: RegExp) => {
    await assert.rejects(work, (err: unknown) => {
      assert.ok(err instanceof PairError, String(err));
      assert.equal(err.status, status);
      assert.match(err.message, saying);
      return true;
    });
  };
  await refused(settle(WHO, 'cohost', opts), 409, /decided in the recording/);
  await refused(settle('2026-12-04-19-00-00-dddddd', 'creator', opts), 409, /blind ranking has no winner/);
  await refused(settle('2026-01-01-00-00-00-ffffff', 'creator', opts), 404, /no recorded game with that id/);
  await refused(settle(AUCTION, 'everyone' as never, opts), 400, /Say who won it/);
  assert.equal((await settle(AUCTION, 'draw', opts)).score.draws, 1);
  assert.equal((await settle(AUCTION, null, opts)).score.draws, 0);

  await refused(setStake('x'.repeat(121), opts), 400, /under 120 characters/);
  await refused(addCanon('   ', undefined, opts), 400, /needs a few words/);
  await refused(addCanon('y'.repeat(201), undefined, opts), 400, /under 200 characters/);
  await refused(addCanon('The canoe', 'somewhere on the internet', opts), 400, /came from/);
  await refused(dropCanon('nope1234', opts), 404, /no kept line/);
  await refused(pairFacts('Not A Persona', { projects: root, names }), 400, /not a cohost id/);

  // The same words are kept once; a stake set to nothing is no stake; a dropped line is gone.
  const once = await addCanon('The canoe incident', 'show:x', opts);
  const twice = await addCanon('the canoe incident!', undefined, opts);
  assert.equal(twice.canon.length, 1);
  assert.equal((await dropCanon(once.canon[0]!.id, opts)).canon.length, 0);
  assert.notEqual((await setStake('Winner picks the next game', opts)).stake, null);
  assert.equal((await setStake(null, opts)).stake, null);
  assert.equal((await setStake('   ', opts)).stake, null);

  // Several asked for at once are all kept, in turn, and never more than the record holds.
  await Promise.all(Array.from({ length: 5 }, (_, i) => addCanon(`Kept line ${i}`, undefined, opts)));
  assert.equal((await pairFacts('gremlin', { projects: root, names })).canon.length, 5);
  for (let i = 5; i < CANON_KEPT; i++) await addCanon(`Kept line ${i}`, undefined, opts);
  await refused(addCanon('One too many', undefined, opts), 409, /60 callbacks at most/);
});

test('a test session, another cohost, an unfinished game and a session that cannot be read stay off the record', async () => {
  const root = await threeGames();
  makeSession(root, '2026-12-04-10-00-00-000001', { info: { channel: 'main', test: true, persona: 'gremlin' }, deck: { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' }, lines: [whoAmI(0, 5)] });
  makeSession(root, '2026-12-04-11-00-00-000002', { info: { channel: 'pirates', persona: 'squawkbeard' }, deck: { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' }, lines: [whoAmI(0, 5)] });
  makeSession(root, '2026-12-04-12-00-00-000003', { deck: { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' }, lines: [whoAmI(2, 1, 'asking')] });
  makeSession(root, '2026-12-04-13-00-00-000004', { deck: null, lines: [{ t: 3, type: 'you-text', text: 'no game in this one' }] });
  makeSession(root, '2026-12-04-14-00-00-000005', { info: '{ "channel": "main", "pers', deck: { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' }, lines: [whoAmI(0, 5)] });
  makeSession(root, '2026-12-04-15-00-00-000006', { info: null, deck: { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' }, lines: [whoAmI(0, 5)] });
  makeSession(root, '2026-12-04-16-00-00-000007', { info: null, deck: null, lines: [] });
  fs.mkdirSync(path.join(root, '_memory'));
  fs.mkdirSync(path.join(root, 'not-a-session'));
  await sleep(30);

  const record = await rebuild('gremlin', { projects: root, names });
  assert.deepEqual(record.rows.map((row) => row.sessionId), [DUEL, AUCTION, WHO]);
  assert.deepEqual([record.score.creator, record.score.cohost], [1, 1]);
  assert.deepEqual(record.skipped, [
    { sessionId: '2026-12-04-15-00-00-000006', why: 'It has a finished game but no session.json, so it cannot be told from a test recording.' },
    { sessionId: '2026-12-04-14-00-00-000005', why: 'Its session.json could not be read.' },
  ]);
  // The other cohost has a record of its own.
  const other = await rebuild('squawkbeard', { projects: root, names: { creator: 'Joel', cohost: 'Squawkbeard' } });
  assert.deepEqual(other.rows.map((row) => [row.sessionId, row.winner]), [['2026-12-04-11-00-00-000002', 'cohost']]);
  assert.ok(fs.existsSync(pairFile('squawkbeard', root)));
});

test('reading the record picks up what was recorded since, and reads nothing else again', async () => {
  const root = await threeGames();
  const opts = { projects: root, names };
  const before = await pairFacts('gremlin', opts);
  assert.equal(before.rows.length, 3, 'the first read makes the record');
  const stampBefore = JSON.parse(fs.readFileSync(pairFile('gremlin', root), 'utf8')).scannedAt as string;

  // A session's events changed behind the record's back, with the file's time put back: not read again.
  const eventsOfWho = path.join(root, WHO, 'events', 'session.jsonl');
  const { atime, mtime } = fs.statSync(eventsOfWho);
  await sleep(30);
  writeEvents(path.join(root, WHO), [whoAmI(0, 4)]);
  fs.utimesSync(eventsOfWho, atime, mtime);
  // (Where the disk cannot say when a file was made, it reads as made just now, and is read again: the safe side.)
  const putBack = fs.statSync(eventsOfWho).birthtimeMs < Date.parse(stampBefore);
  // And a new recording: read.
  makeSession(root, '2026-12-05-19-00-00-eeeeee', { deck: { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' }, lines: [whoAmI(2, 0)] });

  const after = await pairFacts('gremlin', opts);
  assert.deepEqual(after.rows.map((row) => [row.sessionId, row.winner]), [
    ['2026-12-05-19-00-00-eeeeee', 'creator'],
    [DUEL, 'cohost'],
    [AUCTION, 'none'],
    [WHO, putBack ? 'creator' : 'cohost'],
  ]);
  const stored = JSON.parse(fs.readFileSync(pairFile('gremlin', root), 'utf8'));
  assert.ok(Date.parse(stored.scannedAt) > Date.parse(stampBefore));

  // A rebuild reads every session, whenever it was written.
  const whole = await rebuild('gremlin', opts);
  assert.equal(whole.rows.find((row) => row.sessionId === WHO)!.winner, 'cohost');

  // A session folder that is gone takes its row with it.
  fs.rmSync(path.join(root, DUEL), { recursive: true });
  assert.deepEqual((await pairFacts('gremlin', opts)).rows.map((row) => row.sessionId), ['2026-12-05-19-00-00-eeeeee', AUCTION, WHO]);
});

test('a game hours before the end of a long recording is still found', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-long-'));
  const filler = Array.from({ length: 4000 }, (_, i) => ({ t: 400 + i, type: 'you-text', text: `They went on talking about the "game" for a long while, line ${i}. ${'x'.repeat(120)}` }));
  const dir = makeSession(root, WHO, { deck: { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' }, lines: [whoAmI(3, 1), ...filler] });
  assert.ok(fs.statSync(path.join(dir, 'events', 'session.jsonl')).size > 600_000);
  await sleep(30);
  assert.deepEqual((await pairFacts('gremlin', { projects: root, names })).rows.map((row) => row.winner), ['creator']);
});

test('everyone who asked is told once for each write that changed the record', async () => {
  const root = await threeGames();
  const opts = { projects: root, names, persona: 'gremlin' };
  const told: PairRecord[] = [];
  const stop = subscribePair((record) => told.push(record));
  const tripped = subscribePair(() => {
    throw new Error('a listener of its own with trouble of its own');
  });
  try {
    await rebuild('gremlin', opts);
    assert.equal(told.length, 1, 'the record was made');
    await rebuild('gremlin', opts);
    await pairFacts('gremlin', opts);
    assert.equal(told.length, 1, 'nothing changed, nothing written, nobody told');
    await settle(AUCTION, 'cohost', opts);
    assert.equal(told.length, 2);
    assert.equal(told[1]!.score.cohost, 2);
    await addCanon('The canoe incident', undefined, opts);
    assert.equal(told.length, 3);
    await addCanon('The canoe incident', undefined, opts);
    assert.equal(told.length, 3, 'the same words again change nothing');
    await setStake('Winner picks the next game', opts);
    await setStake('Winner picks the next game', opts);
    assert.equal(told.length, 4);
    await assert.rejects(dropCanon('nope1234', opts));
    assert.equal(told.length, 4, 'a refusal writes nothing');
    assert.equal(told[3]!.stake?.text, 'Winner picks the next game');
    assert.equal(told[3]!.names.cohost, 'Gremlin');
    stop();
    await setStake(null, opts);
    assert.equal(told.length, 4, 'not after it stopped listening');
  } finally {
    stop();
    tripped();
  }
});

test('nothing recorded writes no file, and a file that is no longer a record is set aside, not lost', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-empty-'));
  const nothing = await pairFacts('gremlin', { projects: empty, names });
  assert.deepEqual([nothing.rows, nothing.canon, nothing.stake, nothing.updatedAt, nothing.skipped], [[], [], null, null, []]);
  assert.deepEqual((await rebuild('gremlin', { projects: path.join(empty, 'no-such-folder'), names })).rows, []);
  assert.deepEqual(fs.readdirSync(empty), [], 'an empty projects folder stays empty');

  const root = await threeGames();
  const file = pairFile('gremlin', root);
  await addCanon('The canoe incident', undefined, { projects: root, names, persona: 'gremlin' });
  fs.writeFileSync(file, '{ "v": 1, "rows": [');
  const errors: string[] = [];
  const said = console.error;
  console.error = (line: string) => void errors.push(line);
  try {
    const remade = await pairFacts('gremlin', { projects: root, names });
    assert.equal(remade.rows.length, 3, 'the games are read from the recordings again');
    assert.deepEqual(remade.canon, []);
  } finally {
    console.error = said;
  }
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /set aside as gremlin\.unreadable-\d+\.json/);
  const aside = fs.readdirSync(path.dirname(file)).filter((name) => name.includes('unreadable'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(file), aside[0]!), 'utf8'), '{ "v": 1, "rows": [');

  // What is in the file but is not a row, a ruling or a kept line is left out rather than trusted.
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  stored.rows.push({ sessionId: '../../elsewhere', winner: 'creator', at: 'x', why: 'x' }, { sessionId: '2026-12-09-00-00-00-abcdef', winner: 'everyone', at: 'x', why: 'x' });
  stored.settled['not-a-session'] = 'creator';
  stored.canon.push({ id: 'ok12', text: 'A kept line', at: '2026-12-08T00:00:00Z', from: 'show:x' }, { id: '../x', text: 'A bad one' }, { id: 'ok34', text: '   ' });
  fs.writeFileSync(file, JSON.stringify(stored));
  const cleaned = await pairFacts('gremlin', { projects: root, names });
  assert.equal(cleaned.rows.length, 3);
  assert.deepEqual(cleaned.canon.map((one) => one.id), ['ok12']);
});

test('the two are named from the show and the persona, and the stakes on offer are short and few', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-repo-'));
  fs.mkdirSync(path.join(repo, 'personas'));
  fs.writeFileSync(path.join(repo, 'personas', 'parrot.json'), JSON.stringify({ id: 'parrot', name: 'Captain Squawk' }));
  const creator = (await listChannels())[0]!.creator;
  assert.deepEqual(await pairNames('parrot', repo), { creator, cohost: 'Captain Squawk' });
  assert.deepEqual(await pairNames('nobody', repo), { creator, cohost: 'Nobody' });
  assert.equal((await pairNames('gremlin')).cohost, 'Gremlin', 'the real persona file names him');

  assert.deepEqual(await pairStakes(repo), [], 'no list is no stakes, not an error');
  fs.mkdirSync(path.join(repo, 'config'));
  fs.writeFileSync(path.join(repo, 'config', 'pair-stakes.json'), JSON.stringify({ v: 1, stakes: ['  Winner picks\nthe next game ', 'Winner picks the next game', 7, '', 'z'.repeat(121)] }));
  assert.deepEqual(await pairStakes(repo), ['Winner picks the next game']);

  const shipped = await pairStakes(repoRoot);
  const onFile = JSON.parse(fs.readFileSync(path.join(repoRoot, 'config', 'pair-stakes.json'), 'utf8'));
  assert.equal(onFile.v, 1);
  assert.deepEqual(shipped, onFile.stakes);
  assert.ok(shipped.length >= 4 && shipped.length <= 12);
  for (const stake of shipped) assert.ok(stake.length <= 80, stake);
});
