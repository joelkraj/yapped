import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock, test } from 'node:test';

/**
 * The record between the creator and the cohost as it is kept on disk (cohost/pair-store.ts): made from
 * hand-made session folders in a throwaway projects folder, made again without changing, keeping what
 * the creator added himself, and telling whoever asked each time it changes.
 */

// Channel files are looked for in a throwaway folder, not the real one.
process.env.YAPPED_CHANNELS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-channels-'));
const { addCanon, CANON_KEPT, dropCanon, PairError, pairFacts, pairFile, pairNames, pairStakes, rebuild, setStake, settle, subscribePair } = await import('../src/cohost/pair-store.js');
const { NAME_NEEDED, pairBlock, stakeLine } = await import('../src/cohost/pair.js');
const { main: printPair } = await import('../scripts/pair.js');
const { repoRoot } = await import('../src/config.js');
type PairRecord = import('../src/cohost/pair-store.js').PairRecord;
// Which cohost the main show has and what its creator is called are these tests' own, whatever this
// computer's settings say. (Set after the imports: a .env at the repo root is applied when they load.)
process.env.YAPPED_PERSONA = 'gremlin';
delete process.env.YAPPED_CREATOR;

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
/** A build-off with its category open, run by a reader: the one auction whose end the game calls (`verdict`). */
const auction = (verdict?: string) => ({
  t: 344.4,
  type: 'game',
  format: 'blind-auction',
  title: 'Build your doomsday bunker',
  style: 'draft',
  phase: 'finished',
  category: 'the bunker you would actually survive the end of the world in',
  secret: false,
  ...(verdict ? { verdict } : {}),
  lineups: { creator: [{ item: 'A ten-year food supply', price: 6 }], cohost: [{ item: 'A flamethrower', price: 14 }] },
});
/** The last line of a real mystery draft: the category a secret, its ending read back, and no call written. */
const mysteryDraft = {
  t: 512.9,
  type: 'game',
  format: 'blind-auction',
  title: 'Mystery $20 draft',
  style: 'draft',
  phase: 'finished',
  category: "things to bring to meet your partner's parents",
  secret: true,
  ending: 'reading',
  lineups: { creator: [{ item: 'A bottle of wine', price: 6 }], cohost: [{ item: 'A samurai sword', price: 14 }] },
};
const BUNKER = { id: 'draft-bunker', title: 'Build your doomsday bunker', format: 'blind-auction' };
const VILLAINS = { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' };

/** A projects folder with three recorded games: Joel wins Who Am I, Gremlin claims a build-off, Gremlin wins a duel. */
async function threeGames(): Promise<string> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-'));
  makeSession(root, WHO, { deck: { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' }, lines: [whoAmI(0, 0, 'asking'), whoAmI(3, 1)] });
  makeSession(root, AUCTION, { deck: BUNKER, lines: [{ ...auction(), phase: 'bidding' }, auction('claimed')] });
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
    [AUCTION, 'none', 'Build your doomsday bunker'],
    [WHO, 'creator', 'Movie villains'],
  ]);
  assert.equal(first.rows[1]!.claim, 'cohost');
  assert.equal(first.rows[1]!.deckId, 'draft-bunker');
  assert.equal(first.rows[2]!.at, '2026-12-01T19:00:00Z');
  assert.deepEqual([first.score.creator, first.score.cohost, first.score.disputed, first.score.games], [1, 1, 1, 2]);
  assert.deepEqual(first.skipped, []);
  assert.equal(first.persona, 'gremlin');
  assert.deepEqual(first.names, names);
  assert.ok(first.receipts.some((one) => one.text === 'The most Gremlin has paid for one thing: $14 for A flamethrower, in Build your doomsday bunker.'));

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
  assert.match(pairBlock(again, { for: 'cohost' }), /Joel has won 2 and you 1/);
  const back = await settle(AUCTION, 'none', { ...opts, persona: 'gremlin' });
  assert.equal(back.score.disputed, 1);
  assert.equal(back.rows.find((one) => one.sessionId === AUCTION)!.claim, 'cohost');
  assert.deepEqual(JSON.parse(fs.readFileSync(pairFile('gremlin', root), 'utf8')).settled, {});
});

test('once a game has been ruled on, making the record again changes nothing and tells nobody', async () => {
  const root = await threeGames();
  const opts = { projects: root, names };
  const file = pairFile('gremlin', root);
  await rebuild('gremlin', opts);
  // (The disputed game is an auction: its row carries what each paid, and the ruling adds to that row.)
  const ruled = await settle(AUCTION, 'creator', { ...opts, persona: 'gremlin' });
  assert.ok(ruled.rows.find((row) => row.sessionId === AUCTION)!.paid);
  const afterRuling = fs.readFileSync(file, 'utf8');
  const told: PairRecord[] = [];
  const stop = subscribePair((record) => told.push(record));
  try {
    const first = await rebuild('gremlin', opts);
    assert.equal(fs.readFileSync(file, 'utf8'), afterRuling, 'the first rebuild leaves the file byte for byte');
    const second = await rebuild('gremlin', opts);
    assert.equal(fs.readFileSync(file, 'utf8'), afterRuling, 'and so does the second');
    await pairFacts('gremlin', opts);
    assert.equal(fs.readFileSync(file, 'utf8'), afterRuling);
    assert.equal(told.length, 0, 'nothing changed, so nobody is told');
    assert.deepEqual([first.updatedAt, second.updatedAt], [ruled.updatedAt, ruled.updatedAt]);
    assert.deepEqual(second.rows, ruled.rows);
  } finally {
    stop();
  }
});

test('a mystery draft, which the game never calls, is on the record for nobody until it is ruled on', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-mystery-'));
  makeSession(root, WHO, { deck: VILLAINS, lines: [whoAmI(3, 1)] });
  makeSession(root, AUCTION, { deck: { id: 'mystery-b94d', title: 'Mystery $20 draft', format: 'blind-auction' }, lines: [{ ...mysteryDraft, phase: 'bidding' }, mysteryDraft] });
  await sleep(30);
  const opts = { projects: root, names, persona: 'gremlin' };
  const record = await pairFacts('gremlin', opts);
  const draft = record.rows.find((row) => row.sessionId === AUCTION)!;
  assert.deepEqual([draft.winner, draft.claim, draft.deckId], ['none', undefined, 'mystery-b94d']);
  assert.equal(draft.why, 'The recording does not say how this one was called at the end.');
  assert.deepEqual([record.score.creator, record.score.cohost, record.score.disputed, record.score.games], [1, 0, 0, 1]);
  const mine = await settle(AUCTION, 'cohost', opts);
  assert.deepEqual([mine.score.creator, mine.score.cohost, mine.score.games], [1, 1, 2]);
  assert.equal((await rebuild('gremlin', opts)).score.cohost, 1, 'and the ruling stays through a rebuild');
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
  // A mistyped id is not a cohost with no games: it is refused before anything is read or written, even
  // with a session in the folder that every cohost's record would name as left out.
  makeSession(root, '2026-12-04-20-00-00-eeeeee', { info: null, deck: VILLAINS, lines: [whoAmI(0, 5)] });
  await refused(pairFacts('gremlim', { projects: root, names }), 404, /^There is no cohost called 'gremlim'\.$/);
  await refused(pairFacts('gremlim', { projects: root }), 404, /no cohost called 'gremlim'/);
  await refused(rebuild('gremlim', { projects: root }), 404, /no cohost called 'gremlim'/);
  await refused(setStake('Winner picks the next game', { projects: root, persona: 'gremlim' }), 404, /no cohost called/);
  assert.ok(!fs.existsSync(pairFile('gremlim', root)), 'and no file is made for it');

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
  assert.deepEqual(record.skipped.map((one) => one.sessionId), ['2026-12-04-15-00-00-000006', '2026-12-04-14-00-00-000005']);
  // Each reason says what happened and what to do about it, in words, with nothing the system said in it.
  const [noInfo, badInfo] = record.skipped;
  assert.match(noInfo!.why, /^It has a finished game but no session\.json, so it cannot be told from a test recording\. If you recorded it yourself, put a file called session\.json holding \{"channel":"main"\} in its folder/);
  assert.match(badInfo!.why, /^Its session\.json is not a session\.json any more .* Put it right, or put back a copy, and the game is counted the next time the record is read\.$/);
  for (const one of record.skipped) {
    assert.doesNotMatch(one.why, /ENOENT|EPERM|SyntaxError|Unexpected|[A-Z]:\\|\/tmp\//, one.why);
    assert.equal(one.again, undefined, 'neither will read differently until its folder changes');
  }
  // Doing what the reason says counts the game at the next read, with no rebuild asked for.
  fs.writeFileSync(path.join(root, '2026-12-04-15-00-00-000006', 'session.json'), '{"channel":"main"}');
  fs.writeFileSync(path.join(root, '2026-12-04-14-00-00-000005', 'session.json'), JSON.stringify({ channel: 'main', persona: 'gremlin' }));
  const mended = await pairFacts('gremlin', { projects: root, names });
  assert.deepEqual(mended.skipped, []);
  assert.deepEqual(mended.rows.map((row) => row.sessionId), ['2026-12-04-15-00-00-000006', '2026-12-04-14-00-00-000005', DUEL, AUCTION, WHO]);
  assert.deepEqual([mended.score.creator, mended.score.cohost], [1, 3]);
  // The other cohost has a record of its own. (A session.json that names no cohost is the main show's.)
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
  process.env.YAPPED_CREATOR = 'Joel';
  try {
    assert.deepEqual(await pairNames('parrot', repo), { creator: 'Joel', cohost: 'Captain Squawk' });
    assert.deepEqual(await pairNames('nobody', repo), { creator: 'Joel', cohost: 'Nobody' });
    assert.equal((await pairNames('gremlin')).cohost, 'Gremlin', 'the real persona file names him');
  } finally {
    delete process.env.YAPPED_CREATOR;
  }
  // A show nobody gave a name to calls its creator "Me". That is not a name, and is never handed out as one.
  assert.deepEqual(await pairNames('gremlin'), { creator: '', cohost: 'Gremlin' });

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

/** Run something with console.error kept instead of printed, and hand back what was said. */
async function quietly<T>(work: () => Promise<T>): Promise<{ result: T; errors: string[] }> {
  const errors: string[] = [];
  const said = console.error;
  console.error = (...line: unknown[]) => void errors.push(line.map(String).join(' '));
  try {
    return { result: await work(), errors };
  } finally {
    console.error = said;
  }
}

/** The system refusing to open something, as Windows does while another program has it. */
const inUse = (what: string) => Object.assign(new Error(`EPERM: operation not permitted, open '${what}'`), { code: 'EPERM' });

test('a session that cannot be read this once keeps the result it had, and is read again by itself', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-busy-'));
  const opts = { projects: root, names };
  makeSession(root, WHO, { deck: VILLAINS, lines: [whoAmI(3, 1)] });
  makeSession(root, DUEL, { deck: VILLAINS, lines: [whoAmI(1, 2)] });
  await sleep(30);
  const before = await pairFacts('gremlin', opts);
  assert.deepEqual([before.score.creator, before.score.cohost], [1, 1]);

  // The edit writes into the session's folder (so it is read again) while its events cannot be opened.
  await sleep(30);
  fs.writeFileSync(path.join(root, WHO, 'produce.json'), '{}');
  const open = fsp.open.bind(fsp);
  let failing = true;
  const busy = mock.method(fsp, 'open', async (...args: Parameters<typeof fsp.open>) => {
    if (failing && String(args[0]).includes(WHO)) throw inUse(String(args[0]));
    return open(...args);
  });
  try {
    const { result: during, errors } = await quietly(() => pairFacts('gremlin', opts));
    assert.deepEqual([during.score.creator, during.score.cohost], [1, 1], 'the game is still counted');
    assert.deepEqual(during.rows.map((row) => row.sessionId), [DUEL, WHO]);
    assert.deepEqual(during.skipped.map((one) => [one.sessionId, one.again]), [[WHO, true]]);
    // What to do is in the record; what the system said is on the console only.
    assert.match(during.skipped[0]!.why, /^It could not be read just now .* The result it had is kept until it reads, and it is tried again every time the record is read\./);
    assert.doesNotMatch(during.skipped[0]!.why, /EPERM|operation not permitted|session\.jsonl/);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /EPERM/);

    // Still in use at the next look: still counted, still named, and the console is not told twice.
    const { result: still, errors: again } = await quietly(() => pairFacts('gremlin', opts));
    assert.deepEqual([still.score.creator, still.score.cohost, still.skipped.length], [1, 1, 1]);
    assert.deepEqual(again, []);

    // Nothing in its folder changes again, and the next look reads it all the same.
    failing = false;
    const after = await pairFacts('gremlin', opts);
    assert.deepEqual(after.skipped, []);
    assert.deepEqual([after.score.creator, after.score.cohost], [1, 1]);

    // A new recording that cannot be read yet is named as left out, and counted once it reads.
    makeSession(root, '2026-12-05-19-00-00-eeeeee', { deck: VILLAINS, lines: [whoAmI(2, 0)] });
    failing = true;
    const blocked = mock.method(fsp, 'open', async (...args: Parameters<typeof fsp.open>) => {
      if (failing && String(args[0]).includes('2026-12-05')) throw inUse(String(args[0]));
      return open(...args);
    });
    try {
      const { result: fresh } = await quietly(() => pairFacts('gremlin', opts));
      assert.equal(fresh.rows.length, 2);
      assert.match(fresh.skipped[0]!.why, /It is left out until it reads/);
      failing = false;
      const counted = await pairFacts('gremlin', opts);
      assert.deepEqual([counted.rows.length, counted.skipped.length, counted.score.creator], [3, 0, 2]);
    } finally {
      blocked.mock.restore();
    }
  } finally {
    busy.mock.restore();
  }
});

test('when the folder of recordings cannot be listed nothing is changed and nobody is told', async () => {
  const root = await threeGames();
  const opts = { projects: root, names };
  const before = await pairFacts('gremlin', opts);
  assert.equal(before.rows.length, 3);
  const file = pairFile('gremlin', root);
  const written = fs.readFileSync(file, 'utf8');
  const told: PairRecord[] = [];
  const stop = subscribePair((record) => told.push(record));
  const readdir = fsp.readdir.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
  let failing = true;
  const busy = mock.method(fsp, 'readdir', async (...args: unknown[]) => {
    if (failing && args[0] === root) throw inUse(root);
    return readdir(...args);
  });
  try {
    for (const look of [() => pairFacts('gremlin', opts), () => rebuild('gremlin', opts), () => setStake('Winner picks the next game', { ...opts, persona: 'gremlin' })]) {
      const { errors } = await quietly(() =>
        assert.rejects(look(), (err: unknown) => {
          assert.ok(err instanceof PairError, String(err));
          assert.equal(err.status, 500);
          assert.match(err.message, /^The folder of recordings could not be opened just now .* the record was left as it was\. Try again in a moment\.$/);
          assert.doesNotMatch(err.message, /EPERM|operation not permitted/);
          return true;
        }),
      );
      assert.match(errors.join('\n'), /EPERM/, 'what the system said goes to the console');
    }
    assert.equal(fs.readFileSync(file, 'utf8'), written, 'the stored record is untouched');
    assert.equal(told.length, 0);
    failing = false;
    const after = await pairFacts('gremlin', opts);
    assert.deepEqual(after.rows, before.rows);
    assert.equal(told.length, 0);
  } finally {
    busy.mock.restore();
    stop();
  }
});

test('events put in place by a rename after a look are read at the next one', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-rename-'));
  const opts = { projects: root, names };
  makeSession(root, WHO, { deck: VILLAINS, lines: [whoAmI(3, 1)] });
  // A second recording is being put together: its events so far end mid-game, and the finished ones are
  // written beside them, to be moved into place (live/compose.ts writeLines).
  const dir = makeSession(root, DUEL, { deck: VILLAINS, lines: [whoAmI(1, 1, 'asking')] });
  const events = path.join(dir, 'events', 'session.jsonl');
  fs.writeFileSync(`${events}.part`, [whoAmI(1, 1, 'asking'), whoAmI(1, 2)].map((line) => JSON.stringify(line)).join('\n') + '\n');
  await sleep(30);
  // A look falls between the write and the rename.
  assert.deepEqual((await pairFacts('gremlin', opts)).rows.map((row) => row.sessionId), [WHO]);
  await sleep(30);
  // (The file moved into place keeps the time it was written at, which is before that look.)
  fs.renameSync(`${events}.part`, events);
  const stamp = Date.parse(JSON.parse(fs.readFileSync(pairFile('gremlin', root), 'utf8')).scannedAt);
  assert.ok(fs.statSync(events).mtimeMs < stamp, 'the events themselves look older than the last look');
  const after = await pairFacts('gremlin', opts);
  assert.deepEqual(after.rows.map((row) => [row.sessionId, row.winner]), [[DUEL, 'cohost'], [WHO, 'creator']]);
});

test('the creator is called what the newest game was recorded under, then what the show calls him, and never "Me"', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-names-'));
  const read = () => pairFacts('gremlin', { projects: root });
  const lines = (record: PairRecord) => [pairBlock(record, { for: 'screen' }), stakeLine(record), pairBlock(record, { for: 'caption' })];
  // No name was ever typed and YAPPED_CREATOR is not set: the session carries the channel's placeholder.
  makeSession(root, WHO, { info: { channel: 'main', persona: 'gremlin', creator: 'Me' }, deck: VILLAINS, lines: [whoAmI(3, 1)] });
  makeSession(root, DUEL, { info: { channel: 'main', persona: 'gremlin', creator: 'Me' }, deck: VILLAINS, lines: [whoAmI(2, 1)] });
  await sleep(30);
  const nameless = await read();
  assert.deepEqual(nameless.names, { creator: '', cohost: 'Gremlin' });
  assert.deepEqual([nameless.score.creator, nameless.score.cohost], [2, 0]);
  // Nothing goes in front of viewers, so whoever asked keeps the words it had; the cohost is told about "them".
  assert.deepEqual(lines(nameless), ['', '', '']);
  const told = pairBlock(nameless, { for: 'cohost' });
  assert.match(told, /^Your record against them, from the recordings only: they have won 2 and you none\. They have won the last 2\./);
  assert.doesNotMatch([told, ...nameless.receipts.map((one) => one.text)].join(' '), /\bMe\b/);

  // The show has a name for him: that one.
  process.env.YAPPED_CREATOR = 'Sam';
  try {
    assert.equal((await read()).names.creator, 'Sam');
    assert.deepEqual(lines(await read()).slice(0, 2), ['Sam leads 2-0', 'Sam leads 2-0']);
    // A name typed in the studio for a recording comes before the show's, the newest game's first.
    makeSession(root, '2026-12-04-19-00-00-dddddd', { info: { channel: 'main', persona: 'gremlin', creator: 'Joel' }, deck: VILLAINS, lines: [whoAmI(1, 3)] });
    const named = await read();
    assert.equal(named.names.creator, 'Joel');
    assert.equal(pairBlock(named, { for: 'screen' }), 'Joel leads 2-1');
    assert.match(pairBlock(named, { for: 'cohost' }), /^Your record against Joel, from the recordings only: Joel has won 2 and you 1\./);
    makeSession(root, '2026-12-05-19-00-00-eeeeee', { info: { channel: 'main', persona: 'gremlin', creator: 'JJ' }, deck: VILLAINS, lines: [whoAmI(3, 3)] });
    assert.equal((await read()).names.creator, 'JJ');
    // A newer game recorded under no name does not take his name away again.
    makeSession(root, '2026-12-06-19-00-00-ffffff', { info: { channel: 'main', persona: 'gremlin', creator: 'me' }, deck: VILLAINS, lines: [whoAmI(3, 0)] });
    assert.equal((await read()).names.creator, 'JJ');
    assert.equal((await rebuild('gremlin', { projects: root })).names.creator, 'JJ', 'the same after every recording is read again');
  } finally {
    delete process.env.YAPPED_CREATOR;
  }
  // Names given by whoever asks are used as given.
  assert.deepEqual((await pairFacts('gremlin', { projects: root, names })).names, names);
});

test('a game is dated by the creator\'s own day, not the UTC date in its session id', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-day-'));
  // Seven in the evening in New York is past midnight in UTC: the id is dated the next day.
  makeSession(root, '2026-12-05-00-10-00-abcdef', { deck: VILLAINS, lines: [whoAmI(3, 1)] });
  await sleep(30);
  const inNewYork = await pairFacts('gremlin', { projects: root, names, timeZone: 'America/New_York' });
  assert.ok(inNewYork.receipts.length > 0);
  assert.deepEqual([...new Set(inNewYork.receipts.map((one) => one.day))], ['2026-12-04']);
  const lines: string[] = [];
  assert.equal(await printPair([], { log: (line) => lines.push(line), error: (line) => lines.push(line), opts: { projects: root, names, timeZone: 'America/New_York' } }), 0);
  assert.ok(lines.includes('  2026-12-04  Movie villains (who-am-i): Joel won 3-1.'), lines.join('\n'));
});

test('the record is printed from the command line: nothing recorded, a full record, and what it will not do', async () => {
  const print = async (args: string[], opts: import('../src/cohost/pair-store.js').PairOptions) => {
    const out: string[] = [];
    const errors: string[] = [];
    const code = await printPair(args, { log: (line) => out.push(line), error: (line) => errors.push(line), opts });
    return { code, out, errors, text: out.join('\n') };
  };
  // Nothing recorded: one line, and the folder is left as it was.
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-print-'));
  for (const args of [[], ['--rebuild'], ['gremlin'], ['--rebuild', 'squawkbeard']]) {
    const nothing = await print(args, { projects: empty });
    assert.deepEqual([nothing.code, nothing.out, nothing.errors], [0, ['No recorded games yet.'], []], args.join(' '));
  }
  assert.deepEqual(fs.readdirSync(empty), []);

  // A mistyped cohost is not "no games": it is refused, and nothing is written for it.
  const root = await threeGames();
  makeSession(root, '2026-12-04-15-00-00-000006', { info: null, deck: VILLAINS, lines: [whoAmI(0, 5)] });
  makeSession(root, '2026-12-04-19-00-00-dddddd', { deck: { id: 'mystery-b94d', title: 'Mystery $20 draft', format: 'blind-auction' }, lines: [mysteryDraft] });
  for (const args of [['gremlim'], ['--rebuild', 'gremlim']]) {
    const wrong = await print(args, { projects: root });
    assert.deepEqual([wrong.code, wrong.out, wrong.errors], [1, [], ["There is no cohost called 'gremlim'."]], args.join(' '));
  }
  assert.ok(!fs.existsSync(path.join(root, '_pair')), 'nothing was read into a record or written');
  const flag = await print(['--rebiuld'], { projects: root });
  assert.equal(flag.code, 1);
  assert.match(flag.errors[0]!, /^'--rebiuld' is not something this command knows\.\nusage: pair \[--rebuild\] \[persona\]$/);

  // The record itself, with every game Joel can still rule on marked, and what could not be counted.
  const full = await print(['--rebuild'], { projects: root, names, timeZone: 'UTC' });
  assert.equal(full.code, 0);
  assert.equal(full.out[0], 'Joel and Gremlin: Joel 1, Gremlin 1, 1 disputed (from 4 recorded games).');
  assert.ok(full.out.includes('  2026-12-04  Mystery $20 draft (blind-auction): no winner. The recording does not say how this one was called at the end.  (to rule on it: 2026-12-04-19-00-00-dddddd)'), full.text);
  assert.ok(full.out.includes(`  2026-12-02  Build your doomsday bunker (blind-auction): Gremlin called it a win and it has not been settled.  (to rule on it: ${AUCTION})`), full.text);
  assert.ok(full.out.includes('  2026-12-01  Movie villains (who-am-i): Joel won 3-1.'), full.text);
  assert.match(full.text, /\nNot counted as they are:\n  2026-12-04-15-00-00-000006: It has a finished game but no session\.json/);
  assert.match(full.text, /\nStake: none set\.\n/);
  assert.doesNotMatch(full.text, /Your name is not set/);
  assert.ok(full.out.at(-1)!.endsWith(path.join('_pair', 'gremlin.json')));

  // With no name known for the creator the sheet is still his to read, and says what to set.
  const nameless = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-print-'));
  makeSession(nameless, WHO, { info: { channel: 'main', persona: 'gremlin', creator: 'Me' }, deck: VILLAINS, lines: [whoAmI(3, 1)] });
  const sheet = await print([], { projects: nameless, timeZone: 'UTC' });
  assert.deepEqual(sheet.out.slice(0, 2), ['You and Gremlin: You 1, Gremlin 0 (from 1 recorded game).', NAME_NEEDED]);
  assert.match(NAME_NEEDED, /Set YAPPED_CREATOR to your name/);
  assert.ok(sheet.out.includes('  2026-12-01  Movie villains (who-am-i): You won 3-1.'), sheet.text);
  assert.doesNotMatch(sheet.text, /\bMe\b/);
});
