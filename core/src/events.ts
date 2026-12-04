/**
 * Domain events: what happened in a game, in order. A game's state is never stored, only its events,
 * and the state is what they add up to. So a game can be rebuilt from its log after a crash, replayed
 * for an edit years later, or checked move by move.
 *
 * Every event carries the version of the event format it was written in. A reader refuses a version it
 * does not know instead of guessing at it: an old log is either read exactly or not at all.
 */

export const EVENT_VERSION = 1;

/** What the session adds to every event: the format version, its place in the log (from 0), and when (epoch ms, from the game's clock). */
export interface Envelope {
  v: typeof EVENT_VERSION;
  seq: number;
  at: number;
}

export type Stamped<E extends { type: string }> = E & Envelope;

export class EventLogError extends Error {
  constructor(
    readonly code: 'unsupported-version' | 'bad-line' | 'out-of-order' | 'not-a-game' | 'wrong-game' | 'incomplete',
    message: string,
  ) {
    super(message);
    this.name = 'EventLogError';
  }
}

/** One event per line. */
export function toJsonl(events: readonly { type: string }[]): string {
  return events.map((event) => JSON.stringify(event)).join('\n') + (events.length ? '\n' : '');
}

/**
 * Read a log back, checking that it is one this code can read: every line an event of version 1, in
 * order from 0. Blank lines are skipped.
 */
export function fromJsonl(text: string): Stamped<{ type: string }>[] {
  const out: Stamped<{ type: string }>[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, at) => {
    if (!line.trim()) return;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      throw new EventLogError('bad-line', `Line ${at + 1} of the log is not JSON.`);
    }
    out.push(checkEvent(event, out.length, `Line ${at + 1}`));
  });
  return out;
}

/** An event as it should be at this place in a log. Throws an EventLogError naming what is wrong. */
export function checkEvent(event: unknown, seq: number, where = `Event ${seq}`): Stamped<{ type: string }> {
  if (!event || typeof event !== 'object' || Array.isArray(event)) throw new EventLogError('bad-line', `${where} is not an event.`);
  const e = event as Partial<Stamped<{ type: string }>>;
  if (e.v !== EVENT_VERSION) throw new EventLogError('unsupported-version', `${where} is version ${String(e.v)}; this reader knows version ${EVENT_VERSION} only.`);
  if (typeof e.type !== 'string' || typeof e.at !== 'number') throw new EventLogError('bad-line', `${where} has no type or time.`);
  if (e.seq !== seq) throw new EventLogError('out-of-order', `${where} is numbered ${String(e.seq)} where ${seq} was due.`);
  return e as Stamped<{ type: string }>;
}
