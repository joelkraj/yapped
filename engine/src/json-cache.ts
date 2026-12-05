import fsp from 'node:fs/promises';

/**
 * Small JSON records read again only when they change. Today, the Shorts list and the review queue look
 * at every session folder on each call: hundreds of little files, nearly all unchanged since last time.
 * A read is an open, a read and a close on the engine's four file threads; while a render keeps the disk
 * busy each of those waits its turn, and one Today took 44 seconds. A stat is one call, so a record whose
 * time and size have not moved is answered from memory.
 *
 * What is kept is what the caller picked from the record (a large edit file's title and cuts, not its
 * words), under the caller's name for that picking. Values are shared between calls: callers read them
 * and never change them.
 */

export type Cached<T> = { state: 'ok'; value: T } | { state: 'missing' } | { state: 'unreadable' } | { state: 'corrupt' };

interface Entry {
  mtimeMs: number;
  size: number;
  result: Cached<unknown>;
}

const entries = new Map<string, Entry>();
/** Past this many records the oldest go: a long-running engine meets every session ever recorded. */
const LIMIT = 20_000;

/**
 * The record at `file`, picked by `pick` and kept under `as`. Missing is not unreadable: a session that
 * has not been cut has no produce.json, and that is not a fault.
 */
export async function readJsonCached<T = Record<string, unknown>>(file: string, as = 'whole', pick: (value: unknown) => T = (v) => v as T): Promise<Cached<T>> {
  let s: { mtimeMs: number; size: number; isFile(): boolean };
  try {
    s = await fsp.stat(file);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR' ? { state: 'missing' } : { state: 'unreadable' };
  }
  if (!s.isFile()) return { state: 'unreadable' };
  const key = `${as}\0${file}`;
  const hit = entries.get(key);
  if (hit && hit.mtimeMs === s.mtimeMs && hit.size === s.size) return hit.result as Cached<T>;
  let result: Cached<T>;
  try {
    const text = await fsp.readFile(file, 'utf8');
    try {
      result = { state: 'ok', value: pick(JSON.parse(text)) };
    } catch {
      result = { state: 'corrupt' };
    }
  } catch (err) {
    // Gone between the stat and the read: as if it had never been there; nothing is kept.
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'missing' } : { state: 'unreadable' };
  }
  entries.delete(key);
  entries.set(key, { mtimeMs: s.mtimeMs, size: s.size, result });
  if (entries.size > LIMIT) entries.delete(entries.keys().next().value!);
  return result;
}

/** Forget everything kept (for a test that rewrites a record within the same millisecond and size). */
export function forgetJsonCache(): void {
  entries.clear();
}

/** `fn` over `items`, at most `width` at a time, results in the items' order. */
export async function mapLimit<T, R>(items: readonly T[], width: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
  return out;
}
