import type http from 'node:http';
import type { Guard } from '../guard.js';
import { readJson, sendJson, UserError } from '../http-util.js';
import { canBeRuledOn, NAME_NEEDED, pairBlock, recordLine, stakeLine, type CanonLine, type PairNames, type PairReceipt, type PairRow, type PairStake, type PairTally, type PairWinner } from './pair.js';
import { addCanon, dropCanon, PairError, pairFacts, pairStakes, rebuild, setStake, settle, type PairOptions, type PairRecord, type PairSkipped } from './pair-store.js';

/** A game on the record as the studio shows it: the row, and whether the creator can rule on it. */
export type PairViewRow = PairRow & { canSettle: boolean };

/** The record as the studio gets it. Everything in it is from the recordings or the creator's own hand. */
export interface PairView {
  persona: string;
  /** What the two are called. The creator's is '' while his name is not known (see nameNote). */
  names: PairNames;
  /** '' when the creator's name is known. Otherwise what to tell him: why no score line is made, and what to set. */
  nameNote: string;
  score: PairTally;
  /** The last 20 games, newest first. */
  rows: PairViewRow[];
  /** Every game still disputed, however old: the cohost called it its own and the creator has not ruled. */
  disputed: PairViewRow[];
  /**
   * Every other game the creator can still rule on, however old: it ended with no winner on the recording
   * and nobody claimed it. A mystery draft always lands here, because the game writes no call for one.
   */
  open: PairViewRow[];
  receipts: PairReceipt[];
  stake: PairStake | null;
  /** The stakes on offer (config/pair-stakes.json). */
  stakes: string[];
  canon: CanonLine[];
  /** The line for the program page, or '' when there is nothing true to show. */
  screenLine: string;
  /** The line for a game Short's opening card, or '' with fewer than two games that count. */
  stakeLine: string;
  /** The record in one sentence, or 'No recorded games yet.'. */
  recordLine: string;
  /** Sessions that could not be counted, each with why and what to do about it. */
  skipped: PairSkipped[];
  updatedAt: string | null;
}

export const ROWS_SHOWN = 20;

const PAIR_OP = /^\/api\/pair\/(rebuild|settle|stake|canon)$/;
const CANON_OP = /^\/api\/pair\/canon\/([a-z0-9-]{4,40})$/;

/** The store's refusal, said to the studio as it is. */
const pairFailed = (err: unknown) => (err instanceof PairError ? new UserError(err.message, err.status) : err);

async function viewOf(record: PairRecord, opts: PairOptions): Promise<PairView> {
  const shown = (row: PairRow): PairViewRow => ({ ...row, canSettle: canBeRuledOn(row) });
  return {
    persona: record.persona,
    names: record.names,
    nameNote: record.names.creator ? '' : NAME_NEEDED,
    score: record.score,
    rows: record.rows.slice(0, ROWS_SHOWN).map(shown),
    disputed: record.rows.filter((row) => row.winner === 'none' && row.claim === 'cohost').map(shown),
    open: record.rows.filter((row) => row.winner === 'none' && !row.claim && canBeRuledOn(row)).map(shown),
    receipts: record.receipts,
    stake: record.stake,
    stakes: await pairStakes(opts.repo),
    canon: record.canon,
    screenLine: pairBlock(record, { for: 'screen' }),
    stakeLine: stakeLine(record),
    recordLine: recordLine(record),
    skipped: record.skipped,
    updatedAt: record.updatedAt,
  };
}

/**
 * The record between the creator and the cohost, for the studio: read it, make it again from the
 * recordings, rule on a disputed game, set the stake, and keep or drop a line to call back to.
 *
 * Called by the engine's server after its guard has passed the request. Returns true when it answered.
 * Every route answers with the whole record as it now stands. `?persona=` (or `persona` in a body) picks
 * a cohost other than the main show's.
 *
 * One path needs care. The engine's server lets `/api/pair` itself through without the engine token,
 * because a phone pairs with the engine by POSTing its code there before it has one. So the read of the
 * record at that path checks the token here, and a POST to that path is not this handler's to answer.
 */
export async function handlePair(req: http.IncomingMessage, res: http.ServerResponse, url: URL, guard: Guard, opts: PairOptions = {}): Promise<boolean> {
  const asked = url.searchParams.get('persona') || undefined;

  if (url.pathname === '/api/pair') {
    if (req.method !== 'GET') return false;
    const refused = guard.refuse(req, { token: req.headers['x-yapped-token'] as string | undefined });
    if (refused) {
      sendJson(res, 403, { error: refused });
      return true;
    }
    const record = await pairFacts(asked, opts).catch((err: unknown) => Promise.reject(pairFailed(err)));
    res.setHeader('cache-control', 'no-store');
    sendJson(res, 200, await viewOf(record, opts));
    return true;
  }

  // Stop keeping a line.
  const canon = CANON_OP.exec(url.pathname);
  if (canon && req.method === 'DELETE') {
    const record = await dropCanon(canon[1]!, { ...opts, persona: asked }).catch((err: unknown) => Promise.reject(pairFailed(err)));
    sendJson(res, 200, await viewOf(record, opts));
    return true;
  }

  const op = PAIR_OP.exec(url.pathname)?.[1];
  if (!op || req.method !== 'POST') return false;
  const body = await readJson<{ persona?: unknown; sessionId?: unknown; winner?: unknown; text?: unknown; from?: unknown } | null>(req).catch(() => {
    throw new UserError('That request could not be read.');
  });
  // (JSON that is not an object, null included, says nothing these routes can use.)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new UserError('That request could not be read.');
  const persona = typeof body.persona === 'string' && body.persona ? body.persona : asked;
  const forPersona = { ...opts, persona };
  let work: Promise<PairRecord>;
  if (op === 'rebuild') {
    // Every recording read again. The creator's rulings, stake and kept lines stay as they are.
    work = rebuild(persona, opts);
  } else if (op === 'settle') {
    // The creator's ruling on a game the recording left open: creator, cohost or draw. 'none' (or null) takes it back.
    if (typeof body.sessionId !== 'string' || !body.sessionId) throw new UserError('Say which game: its session id.');
    if (body.winner !== null && typeof body.winner !== 'string') throw new UserError('Say who won it: creator, cohost or draw. Say none to leave it as the recording has it.');
    work = settle(body.sessionId, body.winner as PairWinner | null, forPersona);
  } else if (op === 'stake') {
    // The one open stake, or null for none.
    if (body.text !== null && typeof body.text !== 'string') throw new UserError('A stake is a few words, or null for none.');
    work = setStake(body.text, forPersona);
  } else {
    // A line to call back to: the creator's own, or one he approved from a show (`from`: 'show:<id>').
    if (typeof body.text !== 'string') throw new UserError('A callback needs a few words.');
    if (body.from !== undefined && body.from !== null && typeof body.from !== 'string') throw new UserError("Where a callback came from is written like 'show:' and the show's id.");
    work = addCanon(body.text, body.from ?? undefined, forPersona);
  }
  sendJson(res, 200, await viewOf(await work.catch((err: unknown) => Promise.reject(pairFailed(err))), opts));
  return true;
}
