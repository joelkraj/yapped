import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { randomBytes } from 'node:crypto';
import { listChannels, type SessionInfo } from '../channels.js';
import { projectsDir, repoRoot } from '../config.js';
import { renameRetrying } from '../live/lane.js';
import { canBeRuledOn, factsOf, nameOf, newestFirst, rowInOrder, rowOf, ruled, unruled, type CanonLine, type PairFacts, type PairNames, type PairRow, type PairRuling, type PairStake, type PairWinner, type RowInput } from './pair.js';

/**
 * Where the record between the creator and a cohost is kept: projects/_pair/<persona>.json.
 *
 * The rows are made from the recordings and can always be made again: each session folder's own info
 * (session.json: which cohost, and whether a test recorded it), the deck it played (deck/*.json) and the
 * last game line of its events (events/session.jsonl). What the creator adds himself is kept beside them
 * and survives every rebuild: his rulings on games the recording left open or disputed, one open stake,
 * and the lines he typed or approved from a show to be called back to.
 *
 * Reading the record (pairFacts) looks at the session folders first and reads again only the ones
 * written since the last look, so it stays cheap however many recordings there are. `rebuild` reads
 * every one. A session that cannot be told what it is (a session.json that is not one, or a finished
 * game with no session.json, which cannot be told from a test recording) is left out and named, never
 * guessed at. A session that could not be read that once (a file in use while the edit writes into its
 * folder, say) keeps the result it had, is named, and is read again at every look until it reads. When
 * the projects folder itself cannot be listed nothing is changed at all.
 *
 * What the creator is called is the name the newest game on the record was recorded under, then the
 * channel's. The placeholder a channel carries when no name was ever set ("Me") is not a name.
 *
 * The file is written whole through a file beside it, so a crash leaves the old record or the new one.
 * One write at a time per record in this process. Everyone who asked (subscribePair) is told after each
 * write that changed the record.
 */

/** A session that could not be counted, why, and what to do about it. */
export interface PairSkipped {
  sessionId: string;
  why: string;
  /** It could not be read that once, not for good: it is read again at every look until it reads. */
  again?: true;
}

/** The file as it is stored. Rows and canon are newest first; a ruled row has the ruling applied. */
export interface PairFile {
  v: 1;
  persona: string;
  /** When the record last changed. */
  updatedAt: string;
  /** When the session folders were last looked at: anything written since is read again. */
  scannedAt: string;
  rows: PairRow[];
  settled: Record<string, PairRuling>;
  stake: PairStake | null;
  canon: CanonLine[];
  skipped: PairSkipped[];
}

/** The record as the store hands it out: the facts, with the names they are said with. */
export interface PairRecord extends PairFacts {
  persona: string;
  names: PairNames;
  /** Null when nothing has been recorded or kept yet. */
  updatedAt: string | null;
  skipped: PairSkipped[];
}

export interface PairOptions {
  /** The projects folder. The engine's own by default. */
  projects?: string;
  /** The repository, for the persona's name. */
  repo?: string;
  /** What the two are called. By default the name the newest game was recorded under, then the channel's, and the persona's. */
  names?: PairNames;
  /** The time zone a game's day is said in. This computer's by default. */
  timeZone?: string;
  now?: () => number;
}

/** A refusal with a sentence fit to show, and the status a route answers it with. */
export class PairError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export const STAKE_CHARS = 120;
export const CANON_CHARS = 200;
export const CANON_KEPT = 60;
const SKIPPED_KEPT = 100;
/** How much of a session's events is read from its end before the whole file is. */
const TAIL_BYTES = 400_000;

const SESSION_ID = /^(\d{4})-(\d\d)-(\d\d)-(\d\d)-(\d\d)-(\d\d)-[0-9a-f]{6}$/;
const PERSONA_ID = /^[a-z0-9-]{1,40}$/;
const CANON_ID = /^[a-z0-9-]{4,40}$/;
/** Where a kept line came from: one word, or a kind and an id ('show:friday-night'). */
const FROM = /^[a-z][a-z0-9-]{0,20}(?::[A-Za-z0-9_.-]{1,80})?$/;
const WINNERS: readonly PairWinner[] = ['creator', 'cohost', 'draw', 'none'];
const RULINGS: readonly PairRuling[] = ['creator', 'cohost', 'draw'];

const iso = (ms: number) => new Date(ms).toISOString();
const tidy = (text: string) => text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const sameWords = (a: string, b: string) => a.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() === b.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export const pairFile = (persona: string, projects = projectsDir) => path.join(projects, '_pair', `${persona}.json`);

/** The cohost of the main show, whose record is meant when none is named. */
export async function defaultPersona(): Promise<string> {
  return (await listChannels())[0]!.persona;
}

/** Whether there is such a cohost: a show has it, or it has a persona file. */
async function isCohost(persona: string, repo = repoRoot): Promise<boolean> {
  if ((await listChannels()).some((one) => one.persona === persona)) return true;
  return fsp.access(path.join(repo, 'personas', `${persona}.json`)).then(
    () => true,
    () => false,
  );
}

/**
 * What the two are called, before any recording is looked at: the creator's name from the show that has
 * this cohost ('' when that show was never given one), the cohost's from its persona.
 */
export async function pairNames(persona: string, repo = repoRoot): Promise<PairNames> {
  const channels = await listChannels();
  const channel = channels.find((one) => one.persona === persona) ?? channels[0]!;
  let cohost = persona.charAt(0).toUpperCase() + persona.slice(1);
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(repo, 'personas', `${persona}.json`), 'utf8')) as { name?: unknown };
    if (typeof raw.name === 'string' && raw.name.trim()) cohost = raw.name.trim();
  } catch {
    // (No persona file: its id, with a capital.)
  }
  return { creator: nameOf(channel.creator), cohost };
}

/** The same, with the creator called what the newest game on the record was recorded under, when that is a name. */
const namesFrom = (rows: readonly PairRow[], base: PairNames): PairNames => ({ ...base, creator: rows.find((row) => row.creatorName)?.creatorName ?? base.creator });

/** The stakes on offer (config/pair-stakes.json). A stake is only ever one of these or one the creator types. */
export async function pairStakes(repo = repoRoot): Promise<string[]> {
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(repo, 'config', 'pair-stakes.json'), 'utf8')) as { stakes?: unknown };
    if (!Array.isArray(raw.stakes)) return [];
    const stakes = raw.stakes.filter((one): one is string => typeof one === 'string').map(tidy).filter((one) => one && one.length <= STAKE_CHARS);
    return [...new Set(stakes)].slice(0, 30);
  } catch {
    return [];
  }
}

// ---------- The file ----------

const emptyFile = (persona: string): PairFile => ({ v: 1, persona, updatedAt: '', scannedAt: '', rows: [], settled: {}, stake: null, canon: [], skipped: [] });

/** A row read from the file: anything malformed in it is left out rather than trusted. */
function rowIn(raw: unknown): PairRow | null {
  const row = raw as Partial<PairRow> | null;
  if (!row || typeof row !== 'object' || typeof row.sessionId !== 'string' || !SESSION_ID.test(row.sessionId)) return null;
  if (typeof row.at !== 'string' || typeof row.why !== 'string' || !WINNERS.includes(row.winner as PairWinner)) return null;
  const score = row.score && typeof row.score.creator === 'number' && typeof row.score.cohost === 'number' ? { creator: row.score.creator, cohost: row.score.cohost } : null;
  const recorded = row.recorded && WINNERS.includes(row.recorded.winner) && typeof row.recorded.why === 'string' ? { winner: row.recorded.winner, ...(row.recorded.claim === 'cohost' ? { claim: 'cohost' as const } : {}), why: row.recorded.why } : null;
  const paid: NonNullable<PairRow['paid']> = {};
  for (const side of ['creator', 'cohost'] as const) {
    const one = row.paid?.[side];
    if (one && typeof one.item === 'string' && typeof one.price === 'number') paid[side] = { item: one.item, price: one.price };
  }
  const creatorName = nameOf(row.creatorName);
  // (rowInOrder: a row read back is field for field the row that was written.)
  return rowInOrder({
    sessionId: row.sessionId,
    at: row.at,
    deckId: typeof row.deckId === 'string' ? row.deckId : '',
    title: typeof row.title === 'string' ? row.title : '',
    format: typeof row.format === 'string' ? row.format : '',
    winner: row.winner as PairWinner,
    ...(row.claim === 'cohost' ? { claim: 'cohost' as const } : {}),
    ...(score ? { score } : {}),
    why: row.why,
    ...(row.settledBy === 'joel' && recorded ? { settledBy: 'joel' as const, recorded } : {}),
    ...(paid.creator || paid.cohost ? { paid } : {}),
    ...(creatorName ? { creatorName } : {}),
  });
}

function sanitise(raw: unknown, persona: string): PairFile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not a record');
  const given = raw as Partial<PairFile>;
  const out = emptyFile(persona);
  if (typeof given.updatedAt === 'string') out.updatedAt = given.updatedAt;
  if (typeof given.scannedAt === 'string') out.scannedAt = given.scannedAt;
  out.rows = newestFirst((Array.isArray(given.rows) ? given.rows : []).flatMap((row) => rowIn(row) ?? []));
  if (given.settled && typeof given.settled === 'object') {
    for (const [sessionId, ruling] of Object.entries(given.settled)) if (SESSION_ID.test(sessionId) && RULINGS.includes(ruling)) out.settled[sessionId] = ruling;
  }
  if (given.stake && typeof given.stake.text === 'string' && tidy(given.stake.text)) out.stake = { text: tidy(given.stake.text).slice(0, STAKE_CHARS), setAt: typeof given.stake.setAt === 'string' ? given.stake.setAt : '' };
  out.canon = (Array.isArray(given.canon) ? given.canon : [])
    .filter((one) => one && typeof one.id === 'string' && CANON_ID.test(one.id) && typeof one.text === 'string' && tidy(one.text))
    .map((one) => ({ id: one.id, text: tidy(one.text).slice(0, CANON_CHARS), at: typeof one.at === 'string' ? one.at : '', ...(typeof one.from === 'string' && FROM.test(one.from) ? { from: one.from } : {}) }))
    .slice(0, CANON_KEPT);
  out.skipped = (Array.isArray(given.skipped) ? given.skipped : [])
    .filter((one) => one && typeof one.sessionId === 'string' && typeof one.why === 'string')
    .map((one) => ({ sessionId: one.sessionId, why: one.why, ...(one.again === true ? { again: true as const } : {}) }))
    .slice(0, SKIPPED_KEPT);
  return out;
}

async function load(file: string, persona: string): Promise<{ record: PairFile; existed: boolean }> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { record: emptyFile(persona), existed: false };
    console.error(`[pair] ${file} could not be opened: ${err instanceof Error ? err.message : String(err)}`);
    throw new PairError(`The record of the two of you could not be opened just now (${file}). Nothing was changed. Close anything that has that file open and try again.`, 500);
  }
  try {
    return { record: sanitise(JSON.parse(text), persona), existed: true };
  } catch {
    // Not a record any more (cut short by hand, say). It is set aside, never deleted, and the rows are made again.
    const aside = `${file.slice(0, -'.json'.length)}.unreadable-${Date.now()}.json`;
    await fsp.rename(file, aside).catch(() => undefined);
    console.error(`[pair] ${file} could not be read as a record. It was set aside as ${path.basename(aside)} and the games are being read from the recordings again. The rulings, the stake and the kept lines that were in it are not carried over: copy them back by hand if you need them.`);
    return { record: emptyFile(persona), existed: false };
  }
}

async function save(file: string, record: PairFile): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const part = `${file}.${randomBytes(3).toString('hex')}.part`;
  await fsp.writeFile(part, `${JSON.stringify(record, null, 2)}\n`);
  await renameRetrying(part, file);
}

// ---------- Reading the recordings ----------

/** Why a session cannot be counted as it is, and what to do, said plainly. It stays so until its folder changes. */
class Skip extends Error {}

/** What a skipped session says when it could not be read that once. `kept`: it had a result, which stays. */
const notReadJustNow = (kept: boolean) =>
  `It could not be read just now (one of its files may be in use). ${kept ? 'The result it had is kept' : 'It is left out'} until it reads, and it is tried again every time the record is read. If it stays here, close whatever has its folder open.`;

/** A game line among these lines, the last of them first. Only lines that can be one are parsed. */
function gameLineIn(lines: Iterable<string>): Record<string, unknown> | null {
  for (const line of lines) {
    if (!line.startsWith('{') || !line.includes('"game"')) continue;
    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      if (entry.type === 'game') return entry;
    } catch {
      // (A line cut by the tail, or by a crash mid-write.)
    }
  }
  return null;
}

/** The last game line of a session's events, or null when it has none (or no events at all). */
async function lastGameLine(file: string): Promise<Record<string, unknown> | null> {
  let handle: FileHandle;
  try {
    handle = await fsp.open(file, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    const found = gameLineIn(buffer.toString('utf8').split('\n').reverse());
    if (found || size <= TAIL_BYTES) return found;
  } finally {
    await handle.close();
  }
  // A long recording (a stream) can have its game hours before its end: read all of it, a line at a time.
  let last: Record<string, unknown> | null = null;
  const lines = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of lines) last = gameLineIn([line]) ?? last;
  return last;
}

/** The deck a session played, from its deck folder: the one the game line names when there are several. */
async function deckOf(dir: string, entry: Record<string, unknown>): Promise<{ id: string; title: string; format: string }> {
  const files = (await fsp.readdir(path.join(dir, 'deck')).catch(() => [] as string[])).filter((name) => name.endsWith('.json')).sort();
  const decks: { id: string; title: string; format: string }[] = [];
  for (const name of files) {
    const deck = { id: name.slice(0, -'.json'.length), title: '', format: '' };
    try {
      const raw = JSON.parse(await fsp.readFile(path.join(dir, 'deck', name), 'utf8')) as { title?: unknown; format?: unknown };
      if (typeof raw.title === 'string') deck.title = raw.title;
      if (typeof raw.format === 'string') deck.format = raw.format;
    } catch {
      // (A deck file that does not read still names the deck.)
    }
    decks.push(deck);
  }
  return decks.find((deck) => deck.title && deck.title === entry.title) ?? decks.find((deck) => deck.format && deck.format === entry.format) ?? decks[0] ?? { id: '', title: '', format: '' };
}

/** What a session has to say for this cohost's record, or null when it has nothing. Throws a Skip for one that is left out. */
async function readSession(dir: string, sessionId: string, persona: string, mainPersona: () => Promise<string>): Promise<RowInput | null> {
  const id = SESSION_ID.exec(sessionId)!;
  let info: SessionInfo | null = null;
  // (A file that is there but cannot be opened is a read that failed this once, and is thrown as it is.)
  const written = await fsp.readFile(path.join(dir, 'session.json'), 'utf8').catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  });
  if (written !== null) {
    try {
      info = JSON.parse(written) as SessionInfo;
    } catch {
      info = null;
    }
    if (!info || typeof info !== 'object' || Array.isArray(info)) throw new Skip('Its session.json is not a session.json any more (it may have been cut short), so it cannot be told whose game this is. Put it right, or put back a copy, and the game is counted the next time the record is read.');
  }
  if (info?.test) return null;
  if (info && (typeof info.persona === 'string' && info.persona ? info.persona : await mainPersona()) !== persona) return null;
  const entry = await lastGameLine(path.join(dir, 'events', 'session.jsonl'));
  if (!entry) return null;
  if (!info) {
    // (A capture test has no session.json and no game. A recording from before sessions said what they were might.)
    if (entry.phase !== 'finished') return null;
    throw new Skip('It has a finished game but no session.json, so it cannot be told from a test recording. If you recorded it yourself, put a file called session.json holding {"channel":"main"} in its folder, and the game is counted the next time the record is read.');
  }
  const deck = await deckOf(dir, entry);
  return { sessionId, at: `${id[1]}-${id[2]}-${id[3]}T${id[4]}:${id[5]}:${id[6]}Z`, deckId: deck.id, title: deck.title, format: deck.format, test: false, ...(typeof info.creator === 'string' ? { creator: info.creator } : {}), entry };
}

/**
 * The latest time anything the record reads in a session folder was written (or the folder made). The
 * events folder is looked at too: the events of a finished recording are written beside the file and
 * moved into place (live/compose.ts), which keeps the time they were written at and only moves the
 * folder's.
 */
async function newestMark(dir: string): Promise<number> {
  const at = (file: string) => fsp.stat(file).then(
    (stat) => Math.max(stat.mtimeMs, stat.birthtimeMs || 0),
    () => 0,
  );
  return Math.max(...(await Promise.all([at(dir), at(path.join(dir, 'events')), at(path.join(dir, 'events', 'session.jsonl')), at(path.join(dir, 'session.json')), at(path.join(dir, 'deck'))])));
}

async function pooled<T>(items: readonly T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) await work(items[next++]!);
    }),
  );
}

/**
 * The record brought up to date with the session folders. A session written since the last look is read
 * again (every one, with `full`), and so is one that could not be read the last time; the rest keep the
 * row they had. A session that had a row and cannot be read this once keeps it. A session folder that is
 * gone takes its row with it. The creator's rulings, stake and kept lines are carried over untouched.
 */
async function scan(before: PairFile, opts: { projects: string; persona: string; full: boolean; startedAt: number }): Promise<PairFile> {
  const stamp = Date.parse(before.scannedAt);
  // (Only a projects folder that is not there means no sessions. Anything else is a look that failed:
  // taking it for an empty folder would write every game off the record.)
  const listed = await fsp.readdir(opts.projects).catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [] as string[];
    console.error(`[pair] ${opts.projects} could not be listed: ${err instanceof Error ? err.message : String(err)}`);
    throw new PairError(`The folder of recordings could not be opened just now (${opts.projects}), so the record was left as it was. Try again in a moment.`, 500);
  });
  const ids = listed.filter((name) => SESSION_ID.test(name)).sort();
  const had = new Map(before.rows.map((row) => [row.sessionId, row]));
  const hadSkipped = new Map(before.skipped.map((one) => [one.sessionId, one]));
  const rows: PairRow[] = [];
  const skipped: PairSkipped[] = [];
  let written = 0;
  let main: Promise<string> | null = null;
  const mainPersona = () => (main ??= defaultPersona());
  await pooled(ids, 8, async (sessionId) => {
    const dir = path.join(opts.projects, sessionId);
    const writtenSince = !Number.isFinite(stamp) || (await newestMark(dir)) >= stamp;
    if (writtenSince) written += 1;
    const row = had.get(sessionId);
    const left = hadSkipped.get(sessionId);
    if (!writtenSince && !opts.full && !left?.again) {
      if (row) rows.push(row);
      if (left) skipped.push(left);
      return;
    }
    try {
      const input = await readSession(dir, sessionId, opts.persona, mainPersona);
      const read = input && rowOf(input);
      if (!read) return;
      const ruling = before.settled[sessionId];
      rows.push(ruling && canBeRuledOn(read) ? ruled(read, ruling) : read);
    } catch (err) {
      if (err instanceof Skip) {
        skipped.push({ sessionId, why: err.message });
        return;
      }
      // A read that failed this once. What it said before stands, and it is read again at the next look.
      // (What the system said is for the console; the record says what to do.)
      if (!left?.again) console.error(`[pair] ${sessionId} could not be read: ${err instanceof Error ? err.message : String(err)}`);
      if (row) rows.push(row);
      skipped.push({ sessionId, why: notReadJustNow(!!row), again: true });
    }
  });
  return {
    ...before,
    // (The time the look began: a session written while it ran is read again next time.)
    scannedAt: written ? iso(opts.startedAt) : before.scannedAt,
    rows: newestFirst(rows),
    settled: { ...before.settled },
    canon: [...before.canon],
    skipped: skipped.sort((a, b) => b.sessionId.localeCompare(a.sessionId)).slice(0, SKIPPED_KEPT),
  };
}

// ---------- The record, read and changed ----------

const listeners = new Set<(record: PairRecord) => void>();

/** Be told after every write that changed a record. Returns how to stop. */
export function subscribePair(listener: (record: PairRecord) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const turns = new Map<string, Promise<unknown>>();
/** One piece of work at a time per record, in the order asked. */
function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (turns.get(key) ?? Promise.resolve()).then(work, work);
  const done = run.catch(() => undefined);
  turns.set(key, done);
  void done.then(() => {
    if (turns.get(key) === done) turns.delete(key);
  });
  return run;
}

const contentOf = (file: PairFile) => JSON.stringify([file.rows, file.settled, file.stake, file.canon, file.skipped]);

const recordOf = (file: PairFile, names: PairNames, timeZone?: string): PairRecord => ({
  ...factsOf(file.rows, { stake: file.stake, canon: file.canon, names, ...(timeZone ? { timeZone } : {}) }),
  names,
  persona: file.persona,
  updatedAt: file.updatedAt || null,
  skipped: file.skipped,
});

type Change = (file: PairFile, at: string) => void;

/** Bring the record up to date, make one change to it if one is asked for, and write it if anything is different. */
async function work(persona: string | undefined, opts: PairOptions, how: { full?: boolean; change?: Change } = {}): Promise<PairRecord> {
  const who = persona ?? (await defaultPersona());
  if (!PERSONA_ID.test(who)) throw new PairError('That is not a cohost id.');
  // (Before anything is read or written: a mistyped id is not a cohost with no games.)
  if (!(await isCohost(who, opts.repo))) throw new PairError(`There is no cohost called '${who}'.`, 404);
  const projects = opts.projects ?? projectsDir;
  const file = pairFile(who, projects);
  const base = opts.names ?? (await pairNames(who, opts.repo));
  return inTurn(file, async () => {
    const startedAt = (opts.now ?? Date.now)();
    const { record: before, existed } = await load(file, who);
    const next = await scan(before, { projects, persona: who, full: !!how.full || !existed, startedAt });
    how.change?.(next, iso(startedAt));
    const changed = contentOf(next) !== contentOf(before);
    if (changed) next.updatedAt = iso(startedAt);
    // A look that read sessions again is noted even when they said the same, so they are not read a third
    // time. A record with nothing in it writes no file for that: nothing recorded and nothing kept leaves
    // the projects folder as it was.
    const holdsNothing = !next.rows.length && !next.skipped.length && !next.stake && !next.canon.length && !Object.keys(next.settled).length;
    if (changed || (next.scannedAt !== before.scannedAt && !holdsNothing)) await save(file, next);
    const record = recordOf(next, opts.names ?? namesFrom(next.rows, base), opts.timeZone);
    if (changed) {
      for (const listener of listeners) {
        try {
          listener(record);
        } catch {
          // (A listener's own trouble is not the record's.)
        }
      }
    }
    return record;
  });
}

/** The record made again from every session folder. The creator's rulings, stake and kept lines stay. Safe to ask twice. */
export const rebuild = (persona?: string, opts: PairOptions = {}): Promise<PairRecord> => work(persona, opts, { full: true });

/** The record as it stands: read from its file, after reading again any session written since the last look. */
export const pairFacts = (persona?: string, opts: PairOptions = {}): Promise<PairRecord> => work(persona, opts);

type ForPersona = PairOptions & { persona?: string };

/**
 * The creator's ruling on a game the recording left open or disputed: who won it, or a draw. `none` (or
 * null) takes a ruling back. A game decided in the recording itself, and a blind ranking, are refused.
 */
export function settle(sessionId: string, winner: PairWinner | null, opts: ForPersona = {}): Promise<PairRecord> {
  if (winner !== null && !WINNERS.includes(winner)) return Promise.reject(new PairError('Say who won it: creator, cohost or draw. Say none to leave it as the recording has it.'));
  return work(opts.persona, opts, {
    change: (file) => {
      const index = file.rows.findIndex((row) => row.sessionId === sessionId);
      const row = file.rows[index];
      if (!row) throw new PairError('There is no recorded game with that id on the record.', 404);
      if (row.format === 'blind-ranking') throw new PairError('A blind ranking has no winner, so there is nothing to rule on.', 409);
      if (!canBeRuledOn(row)) throw new PairError('That game was decided in the recording itself, so it cannot be ruled on.', 409);
      if (winner === null || winner === 'none') {
        delete file.settled[sessionId];
        file.rows[index] = unruled(row);
      } else {
        file.settled[sessionId] = winner;
        file.rows[index] = ruled(row, winner);
      }
    },
  });
}

/** The one open stake between them, or null for none. The creator's own words, or one of the list he keeps. */
export function setStake(text: string | null, opts: ForPersona = {}): Promise<PairRecord> {
  if (text !== null && typeof text !== 'string') return Promise.reject(new PairError('A stake is a few words, or null for none.'));
  const clean = text === null ? '' : tidy(text);
  if (clean.length > STAKE_CHARS) return Promise.reject(new PairError(`Keep the stake under ${STAKE_CHARS} characters.`));
  return work(opts.persona, opts, {
    change: (file, at) => {
      if (!clean) file.stake = null;
      else if (file.stake?.text !== clean) file.stake = { text: clean, setAt: at };
    },
  });
}

/**
 * Keep a line to be called back to: one the creator typed, or one he approved from a show (`from` says
 * which: 'show:<id>'). The same words are kept once.
 */
export function addCanon(text: string, from?: string, opts: ForPersona = {}): Promise<PairRecord> {
  const clean = typeof text === 'string' ? tidy(text) : '';
  if (!clean) return Promise.reject(new PairError('A callback needs a few words.'));
  if (clean.length > CANON_CHARS) return Promise.reject(new PairError(`Keep a callback under ${CANON_CHARS} characters.`));
  const source = typeof from === 'string' ? tidy(from) : '';
  if (source && !FROM.test(source)) return Promise.reject(new PairError("Where a callback came from is written like 'show:' and the show's id."));
  return work(opts.persona, opts, {
    change: (file, at) => {
      if (file.canon.some((one) => sameWords(one.text, clean))) return;
      if (file.canon.length >= CANON_KEPT) throw new PairError(`The record keeps ${CANON_KEPT} callbacks at most. Remove one first.`, 409);
      file.canon.unshift({ id: randomBytes(4).toString('hex'), text: clean, at, ...(source ? { from: source } : {}) });
    },
  });
}

/** Stop keeping a line. */
export function dropCanon(id: string, opts: ForPersona = {}): Promise<PairRecord> {
  return work(opts.persona, opts, {
    change: (file) => {
      const index = file.canon.findIndex((one) => one.id === id);
      if (index < 0) throw new PairError('There is no kept line with that id.', 404);
      file.canon.splice(index, 1);
    },
  });
}
