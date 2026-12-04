import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * The publishing records on disk: one JSON file per record, under projects/_publishing/.
 *
 * A record is always written whole: to a temporary file first, flushed to the disk, then renamed over the
 * old one, so a crash leaves either the old record or the new one and never half of each. A change that
 * reads a record and writes it back holds the store's lock: one at a time inside this process (a queue
 * per folder), and one process at a time through a lockfile, so the engine and a script working on the
 * same folder cannot lose each other's change. The lock is only ever held for the few milliseconds of a
 * read and a write, never across a network request: sending is guarded by a claim inside the record.
 *
 * A record that cannot be read is an error, never an empty record. The old posts file turned a broken
 * file into "no posts" and then saved over it; publishing history must not vanish like that.
 */

export class CorruptRecord extends Error {
  constructor(
    public file: string,
    cause: unknown,
  ) {
    super(`The publishing record ${file} cannot be read: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

/** This process, as the owner of a lock or a claim. A restarted engine is a different owner even with the same pid. */
export const BOOT = randomUUID();
export const OWNER = `${process.pid}:${BOOT}`;

export interface StoreOptions {
  /** How long to wait for another process's lock before giving up. */
  lockWaitMs?: number;
  /** A lock older than this is taken to be left over from a crash, even if its process seems alive. */
  staleLockMs?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const codeOf = (err: unknown) => (err as NodeJS.ErrnoException | undefined)?.code;

/** Whether a process is still running. A process we may not signal is still running. */
export function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return codeOf(err) === 'EPERM';
  }
}

/** Windows refuses a rename for a moment while something (a virus scanner, another reader) has the file open. */
async function renameOver(from: string, to: string) {
  for (let i = 0; ; i++) {
    try {
      return await fsp.rename(from, to);
    } catch (err) {
      if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(codeOf(err) ?? '')) throw err;
      await sleep(10 * 2 ** i);
    }
  }
}

/** One queue per folder for the whole process, so two store objects on one folder still take turns. */
const queues = new Map<string, Promise<unknown>>();

export class JsonStore {
  readonly root: string;

  constructor(
    root: string,
    private opts: StoreOptions = {},
  ) {
    this.root = path.resolve(root);
  }

  /** The full path of a record. Nothing outside the store's folder can be named. */
  file(rel: string): string {
    const full = path.resolve(this.root, rel);
    if (!full.startsWith(this.root + path.sep)) throw new Error(`Not a publishing record: ${rel}`);
    return full;
  }

  /** A record, or undefined when there is none. A record that is there but broken throws. */
  async read<T>(rel: string): Promise<T | undefined> {
    let text: string;
    try {
      text = await fsp.readFile(this.file(rel), 'utf8');
    } catch (err) {
      if (codeOf(err) === 'ENOENT') return undefined;
      throw err;
    }
    try {
      return JSON.parse(text) as T;
    } catch (err) {
      throw new CorruptRecord(rel, err);
    }
  }

  /** Every record in a folder. Broken ones are named, not dropped silently and not fatal to the rest. */
  async list<T>(dir: string): Promise<{ records: T[]; corrupt: string[] }> {
    let names: string[];
    try {
      names = (await fsp.readdir(this.file(dir))).filter((name) => name.endsWith('.json')).sort();
    } catch (err) {
      if (codeOf(err) === 'ENOENT') return { records: [], corrupt: [] };
      throw err;
    }
    const records: T[] = [];
    const corrupt: string[] = [];
    for (const name of names) {
      try {
        const record = await this.read<T>(`${dir}/${name}`);
        if (record !== undefined) records.push(record);
      } catch (err) {
        if (err instanceof CorruptRecord) corrupt.push(`${dir}/${name}`);
        else throw err;
      }
    }
    return { records, corrupt };
  }

  /** Write a record whole. Call it inside `locked` when the new value depends on the old one. */
  async write(rel: string, value: unknown): Promise<void> {
    const full = this.file(rel);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    const temp = `${full}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    const handle = await fsp.open(temp, 'w');
    try {
      await handle.writeFile(JSON.stringify(value, null, 2));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameOver(temp, full);
  }

  /** Run work while holding the store's lock. Work must not call `locked` again: it would wait for itself. */
  locked<T>(work: () => Promise<T>): Promise<T> {
    const run = async () => {
      const release = await this.acquire();
      try {
        return await work();
      } finally {
        await release();
      }
    };
    const before = queues.get(this.root) ?? Promise.resolve();
    const next = before.then(run, run);
    queues.set(
      this.root,
      next.catch(() => undefined),
    );
    return next;
  }

  /** Read a record, change it, write it back, all under the lock. Returning undefined leaves it as it was. */
  update<T>(rel: string, change: (current: T | undefined) => T | undefined | Promise<T | undefined>): Promise<T | undefined> {
    return this.locked(async () => {
      const current = await this.read<T>(rel);
      const next = await change(current);
      if (next !== undefined) await this.write(rel, next);
      return next ?? current;
    });
  }

  private async acquire(): Promise<() => Promise<void>> {
    await fsp.mkdir(this.root, { recursive: true });
    const lock = path.join(this.root, '.lock');
    const token = randomUUID();
    const deadline = Date.now() + (this.opts.lockWaitMs ?? 15_000);
    for (let wait = 5; ; wait = Math.min(wait * 2, 100)) {
      try {
        const handle = await fsp.open(lock, 'wx');
        try {
          await handle.writeFile(JSON.stringify({ pid: process.pid, owner: OWNER, token, at: new Date().toISOString() }));
        } finally {
          await handle.close();
        }
        return async () => {
          // Only our own lock is taken away: if it was judged stale and taken over, it is not ours to remove.
          const held = await fsp.readFile(lock, 'utf8').catch(() => '');
          if (held.includes(token)) await fsp.unlink(lock).catch(() => undefined);
        };
      } catch (err) {
        // Windows answers EPERM while another process is removing the file.
        if (codeOf(err) !== 'EEXIST' && codeOf(err) !== 'EPERM') throw err;
      }
      if (await this.breakStale(lock)) continue;
      if (Date.now() > deadline) throw new Error(`The publishing records are locked by another process (${lock}).`);
      await sleep(wait);
    }
  }

  /** Remove a lock its owner can no longer release: its process has gone, or it is far older than any real change. */
  private async breakStale(lock: string): Promise<boolean> {
    let text: string;
    let age: number;
    try {
      const [stat, content] = await Promise.all([fsp.stat(lock), fsp.readFile(lock, 'utf8')]);
      text = content;
      age = Date.now() - stat.mtimeMs;
    } catch {
      // Gone already: try again straight away.
      return true;
    }
    let holder: { pid?: number } | undefined;
    try {
      holder = JSON.parse(text) as { pid?: number };
    } catch {
      // Half written: judge it by its age alone.
    }
    const gone = holder?.pid !== undefined && holder.pid !== process.pid && !alive(holder.pid);
    if (!gone && age < (this.opts.staleLockMs ?? 30_000)) return false;
    // Someone else may have broken it and taken it in the meantime; only remove the lock that was judged.
    const again = await fsp.readFile(lock, 'utf8').catch(() => null);
    if (again === text) await fsp.unlink(lock).catch(() => undefined);
    return true;
  }
}
