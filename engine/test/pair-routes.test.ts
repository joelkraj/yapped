import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';

/**
 * The studio's routes for the record between the creator and the cohost (cohost/pair-routes.ts), called
 * directly with a stand-in request and answer: no engine is started and no port is opened. The record is
 * made from hand-made session folders in a throwaway projects folder.
 */

// Channel files are looked for in a throwaway folder, not the real one.
process.env.YAPPED_CHANNELS = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-channels-'));
const { handlePair } = await import('../src/cohost/pair-routes.js');
const { pairFile } = await import('../src/cohost/pair-store.js');
const { NAME_NEEDED } = await import('../src/cohost/pair.js');
const { UserError } = await import('../src/http-util.js');
type Guard = import('../src/guard.js').Guard;
// Which cohost the main show has and what its creator is called are these tests' own, whatever this
// computer's settings say. (Set after the imports: a .env at the repo root is applied when they load.)
process.env.YAPPED_PERSONA = 'gremlin';
delete process.env.YAPPED_CREATOR;

const names = { creator: 'Joel', cohost: 'Gremlin' };
const TOKEN = 'the-engine-token';
/** A guard that only knows the token: what the server's own guard is asked here. */
const guard = { refuse: (_req: unknown, presented?: { token?: string | null }) => (presented && presented.token !== TOKEN ? 'Missing or wrong engine token. Reload the studio.' : null) } as unknown as Guard;

const WHO = '2026-12-01-19-00-00-aaaaaa';
const AUCTION = '2026-12-02-19-00-00-bbbbbb';
const DUEL = '2026-12-03-19-00-00-cccccc';

const MYSTERY = '2026-12-04-19-00-00-dddddd';

function makeSession(root: string, sessionId: string, deck: { id: string; title: string; format: string }, game: Record<string, unknown>, creator = 'Joel') {
  const dir = path.join(root, sessionId);
  fs.mkdirSync(path.join(dir, 'events'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'deck'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ channel: 'main', persona: 'gremlin', creator }));
  fs.writeFileSync(path.join(dir, 'deck', `${deck.id}.json`), JSON.stringify({ ...deck, items: [] }));
  fs.writeFileSync(path.join(dir, 'events', 'session.jsonl'), [{ t: 0.1, type: 'trace' }, { t: 300, type: 'game', format: deck.format, title: deck.title, phase: 'finished', ...game }].map((line) => JSON.stringify(line)).join('\n') + '\n');
}

/**
 * A projects folder with three recorded games, and a way to ask the routes about it. The disputed one is a
 * build-off with its category open, the only auction whose end the game calls. `creator` is the name the
 * sessions were recorded under; with `named` false the routes are left to work the names out themselves.
 */
async function studio(given: { creator?: string; named?: boolean } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-pair-routes-'));
  makeSession(root, WHO, { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' }, { score: { creator: 3, cohost: 1 } }, given.creator);
  makeSession(root, AUCTION, { id: 'draft-bunker', title: 'Build your doomsday bunker', format: 'blind-auction' }, { style: 'draft', secret: false, verdict: 'claimed', lineups: { creator: [{ item: 'A generator', price: 11 }], cohost: [{ item: 'A flamethrower', price: 14 }] } }, given.creator);
  makeSession(root, DUEL, { id: 'secret-foods', title: 'Secret foods', format: 'secret-duel' }, { score: { creator: 2, cohost: 1 } }, given.creator);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const opts = { projects: root, ...(given.named === false ? {} : { names }) };

  const call = async (method: string, target: string, body?: unknown, headers: Record<string, string> = { 'x-yapped-token': TOKEN }) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]), { method, url: target, headers }) as unknown as http.IncomingMessage;
    const answer = { status: 0, text: '', headers: {} as Record<string, unknown>, headersSent: false };
    const res = {
      setHeader: (name: string, value: unknown) => void (answer.headers[name.toLowerCase()] = value),
      writeHead: (status: number, given: Record<string, unknown> = {}) => {
        answer.status = status;
        Object.assign(answer.headers, given);
        answer.headersSent = true;
        return res;
      },
      end: (text = '') => void (answer.text = String(text)),
    } as unknown as http.ServerResponse;
    // What the engine's server does around a handler: 404 for a path nobody answers, the error's own status for a refusal.
    const answered = await handlePair(req, res, new URL(target, 'http://127.0.0.1'), guard, opts).catch((err: unknown) => {
      answer.status = err instanceof UserError ? err.status : 500;
      answer.text = JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
      return true;
    });
    if (!answered) return { status: 404, answered: false, headers: answer.headers, body: {} as Record<string, any> };
    return { status: answer.status, answered: true, headers: answer.headers, body: (answer.text ? JSON.parse(answer.text) : {}) as Record<string, any> };
  };
  return { root, call };
}

test('the record is read as the studio needs it', async () => {
  const { root, call } = await studio();
  const got = await call('GET', '/api/pair');
  assert.equal(got.status, 200);
  assert.equal(got.headers['cache-control'], 'no-store');
  const view = got.body;
  assert.deepEqual(Object.keys(view).sort(), ['canon', 'disputed', 'nameNote', 'names', 'open', 'persona', 'receipts', 'recordLine', 'rows', 'score', 'screenLine', 'skipped', 'stake', 'stakeLine', 'stakes', 'updatedAt']);
  assert.equal(view.persona, 'gremlin');
  assert.deepEqual(view.names, names);
  assert.equal(view.nameNote, '');
  assert.deepEqual(view.open, []);
  assert.deepEqual([view.score.creator, view.score.cohost, view.score.disputed, view.score.games], [2, 0, 1, 2]);
  assert.deepEqual(view.rows.map((row: any) => [row.sessionId, row.winner, row.canSettle]), [
    [DUEL, 'creator', false],
    [AUCTION, 'none', true],
    [WHO, 'creator', false],
  ]);
  assert.deepEqual(view.disputed.map((row: any) => row.sessionId), [AUCTION]);
  assert.equal(view.screenLine, 'Joel leads 2-0');
  assert.equal(view.stakeLine, 'Joel leads 2-0');
  assert.equal(view.recordLine, 'Joel 2, Gremlin 0, 1 disputed (from 3 recorded games).');
  assert.equal(view.stake, null);
  assert.deepEqual(view.canon, []);
  assert.ok(view.stakes.includes('Winner picks the next game'), 'the stakes on offer come from config/pair-stakes.json');
  assert.ok(view.receipts.length > 0 && view.receipts.every((one: any) => one.text && one.sessionId && one.day));
  assert.ok(fs.existsSync(pairFile('gremlin', root)));

  // Another cohost has a record of its own, here an empty one; a name that is no cohost id is refused.
  const other = await call('GET', '/api/pair?persona=squawkbeard');
  assert.deepEqual([other.status, other.body.persona, other.body.rows, other.body.recordLine], [200, 'squawkbeard', [], 'No recorded games yet.']);
  assert.ok(!fs.existsSync(pairFile('squawkbeard', root)), 'a record with nothing in it writes no file');
  assert.equal((await call('GET', '/api/pair?persona=..%2F..%2Felsewhere')).status, 400);
  // And an id nobody has is not a cohost with no games: there is no such cohost, and nothing is written for it.
  for (const [method, target, body] of [['GET', '/api/pair?persona=gremlim', undefined], ['POST', '/api/pair/rebuild', { persona: 'gremlim' }], ['POST', '/api/pair/stake', { persona: 'gremlim', text: 'Winner picks the next game' }]] as const) {
    const wrong = await call(method, target, body);
    assert.deepEqual([wrong.status, wrong.body.error], [404, "There is no cohost called 'gremlim'."], `${method} ${target}`);
  }
  assert.ok(!fs.existsSync(pairFile('gremlim', root)));
});

test('a mystery draft, which the game never calls, is offered for a ruling however old it is', async () => {
  const { root, call } = await studio();
  // The last line of a real mystery draft: the category a secret, and no call written.
  makeSession(root, MYSTERY, { id: 'mystery-b94d', title: 'Mystery $20 draft', format: 'blind-auction' }, { style: 'draft', secret: true, ending: 'reading', lineups: { creator: [{ item: 'A bottle of wine', price: 6 }], cohost: [{ item: 'A samurai sword', price: 14 }] } });
  for (let n = 0; n < 24; n++) makeSession(root, `2026-12-05-${String(n).padStart(2, '0')}-00-00-${n.toString(16).padStart(6, '0')}`, { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' }, { score: { creator: n % 3, cohost: 1 } });
  const view = (await call('GET', '/api/pair')).body;
  assert.ok(!view.rows.some((row: any) => row.sessionId === MYSTERY), 'older than the twenty games listed');
  assert.deepEqual(view.open.map((row: any) => [row.sessionId, row.winner, row.canSettle, row.why]), [[MYSTERY, 'none', true, 'The recording does not say how this one was called at the end.']]);
  // It is not a dispute: nobody claimed it. The disputed list holds only the game the cohost called its own.
  assert.deepEqual(view.disputed.map((row: any) => row.sessionId), [AUCTION]);
  assert.equal(view.score.disputed, 1);

  const before = view.score.cohost;
  const ruled = await call('POST', '/api/pair/settle', { sessionId: MYSTERY, winner: 'cohost' });
  assert.deepEqual([ruled.status, ruled.body.score.cohost, ruled.body.open], [200, before + 1, []]);
  const back = await call('POST', '/api/pair/settle', { sessionId: MYSTERY, winner: 'none' });
  assert.deepEqual([back.body.score.cohost, back.body.open.length], [before, 1]);
});

test('with no name known for the creator the studio is told what to set, and no line is made for viewers', async () => {
  // Recorded with no name typed and YAPPED_CREATOR not set: every session carries the channel's "Me".
  const nameless = await studio({ creator: 'Me', named: false });
  const view = (await nameless.call('GET', '/api/pair')).body;
  assert.deepEqual(view.names, { creator: '', cohost: 'Gremlin' });
  assert.equal(view.nameNote, NAME_NEEDED);
  assert.match(view.nameNote, /Set YAPPED_CREATOR to your name/);
  assert.deepEqual([view.screenLine, view.stakeLine], ['', '']);
  assert.equal(view.recordLine, 'You 2, Gremlin 0, 1 disputed (from 3 recorded games).');
  assert.doesNotMatch(JSON.stringify([view.receipts, view.recordLine]), /\bMe\b/);
  // Recorded under a name: that name, with nothing passed in.
  const named = await studio({ named: false });
  const known = (await named.call('GET', '/api/pair')).body;
  assert.deepEqual([known.names, known.nameNote, known.screenLine], [names, '', 'Joel leads 2-0']);
});

test('only the last twenty games are listed, and a dispute older than that is still there to settle', async () => {
  const { root, call } = await studio();
  for (let n = 0; n < 24; n++) makeSession(root, `2026-12-05-${String(n).padStart(2, '0')}-00-00-${n.toString(16).padStart(6, '0')}`, { id: 'movie-villains', title: 'Movie villains', format: 'who-am-i' }, { score: { creator: n % 3, cohost: 1 } });
  const view = (await call('GET', '/api/pair')).body;
  assert.equal(view.rows.length, 20);
  assert.equal(view.rows[0].sessionId, '2026-12-05-23-00-00-000017');
  assert.equal(view.score.games, 26);
  assert.ok(!view.rows.some((row: any) => row.sessionId === AUCTION));
  assert.deepEqual(view.disputed.map((row: any) => row.sessionId), [AUCTION]);
});

test('a callback kept from a show is listed with where it came from, and can be removed', async () => {
  const { call } = await studio();
  const kept = await call('POST', '/api/pair/canon', { text: 'Gremlin still says the canoe was a good buy', from: 'show:x' });
  assert.equal(kept.status, 200);
  const listed = (await call('GET', '/api/pair')).body.canon;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].text, 'Gremlin still says the canoe was a good buy');
  assert.equal(listed[0].from, 'show:x');
  assert.match(listed[0].id, /^[0-9a-f]{8}$/);
  assert.ok(Date.parse(listed[0].at) > 0);

  // One the creator typed himself has no source; the newest is first.
  const typed = await call('POST', '/api/pair/canon', { text: 'Joel owes Gremlin an apology for the yacht' });
  assert.deepEqual(typed.body.canon.map((one: any) => one.from), [undefined, 'show:x']);

  assert.equal((await call('POST', '/api/pair/canon', { text: '   ' })).status, 400);
  assert.equal((await call('POST', '/api/pair/canon', {})).status, 400);
  assert.equal((await call('POST', '/api/pair/canon', { text: 'The canoe', from: 7 })).status, 400);
  assert.equal((await call('POST', '/api/pair/canon', '{ "text": ')).status, 400);
  // A body that is JSON but not an object, null included, is refused in words, never answered with a program error.
  for (const op of ['canon', 'stake', 'settle', 'rebuild']) {
    for (const body of ['null', '7', '"text"', '[]', 'true']) {
      const refused = await call('POST', `/api/pair/${op}`, body);
      assert.deepEqual([refused.status, refused.body.error], [400, 'That request could not be read.'], `${op} ${body}`);
    }
  }

  const removed = await call('DELETE', `/api/pair/canon/${listed[0].id}`);
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.canon.map((one: any) => one.text), ['Joel owes Gremlin an apology for the yacht']);
  const again = await call('DELETE', `/api/pair/canon/${listed[0].id}`);
  assert.equal(again.status, 404);
  assert.match(again.body.error, /no kept line/);
});

test('a disputed game is settled, left disputed again, and the stake is set and cleared', async () => {
  const { call } = await studio();
  const mine = await call('POST', '/api/pair/settle', { sessionId: AUCTION, winner: 'cohost' });
  assert.equal(mine.status, 200);
  assert.deepEqual([mine.body.score.creator, mine.body.score.cohost, mine.body.score.disputed], [2, 1, 0]);
  assert.deepEqual(mine.body.disputed, []);
  const row = mine.body.rows.find((one: any) => one.sessionId === AUCTION);
  assert.deepEqual([row.winner, row.settledBy, row.canSettle], ['cohost', 'joel', true]);
  assert.equal(mine.body.screenLine, 'Joel leads 2-1');

  const left = await call('POST', '/api/pair/settle', { sessionId: AUCTION, winner: 'none' });
  assert.deepEqual([left.status, left.body.score.disputed, left.body.disputed.length], [200, 1, 1]);
  assert.equal((await call('POST', '/api/pair/settle', { sessionId: AUCTION, winner: null })).status, 200);

  const decided = await call('POST', '/api/pair/settle', { sessionId: WHO, winner: 'cohost' });
  assert.equal(decided.status, 409);
  assert.match(decided.body.error, /decided in the recording/);
  assert.equal((await call('POST', '/api/pair/settle', { sessionId: '2026-01-01-00-00-00-ffffff', winner: 'creator' })).status, 404);
  assert.equal((await call('POST', '/api/pair/settle', { sessionId: AUCTION, winner: 'everyone' })).status, 400);
  assert.equal((await call('POST', '/api/pair/settle', { winner: 'creator' })).status, 400);
  assert.equal((await call('POST', '/api/pair/settle', { sessionId: AUCTION })).status, 400);

  const staked = await call('POST', '/api/pair/stake', { text: 'Winner picks the next game' });
  assert.equal(staked.body.stake.text, 'Winner picks the next game');
  assert.ok(Date.parse(staked.body.stake.setAt) > 0);
  assert.equal((await call('POST', '/api/pair/stake', { text: null })).body.stake, null);
  assert.equal((await call('POST', '/api/pair/stake', {})).status, 400);
  assert.equal((await call('POST', '/api/pair/stake', { text: 'x'.repeat(121) })).status, 400);

  // Made again from the recordings, with what the creator added kept.
  await call('POST', '/api/pair/settle', { sessionId: AUCTION, winner: 'draw' });
  await call('POST', '/api/pair/canon', { text: 'The canoe incident', from: 'show:x' });
  const rebuilt = await call('POST', '/api/pair/rebuild', {});
  assert.equal(rebuilt.status, 200);
  assert.deepEqual([rebuilt.body.score.draws, rebuilt.body.canon.length, rebuilt.body.rows.length], [1, 1, 3]);
  assert.equal((await call('POST', '/api/pair/rebuild')).status, 200, 'with no body at all');
});

test('the record needs the engine token, and the phone pairing path is left alone', async () => {
  const { call } = await studio();
  // (The engine's server lets /api/pair itself through without the token, for a phone that is pairing.)
  const bare = await call('GET', '/api/pair', undefined, {});
  assert.equal(bare.status, 403);
  assert.match(bare.body.error, /engine token/);
  assert.equal(bare.body.rows, undefined);
  assert.equal((await call('GET', '/api/pair', undefined, { 'x-yapped-token': 'wrong' })).status, 403);

  // A phone's pairing code goes to POST /api/pair: not this handler's to answer.
  assert.equal((await call('POST', '/api/pair', { code: 'ABCD-1234' })).answered, false);
  // Nor is anything else it does not know.
  for (const [method, target] of [['GET', '/api/pair/rebuild'], ['GET', '/api/pair/canon'], ['POST', '/api/pair/canon/abcd1234'], ['DELETE', '/api/pair/canon'], ['POST', '/api/pair/other'], ['GET', '/api/pairs'], ['GET', '/api/hq']] as const) {
    assert.equal((await call(method, target)).answered, false, `${method} ${target}`);
  }
});
