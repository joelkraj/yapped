/**
 * A live session's log, read back as what was said and what the board did: for the scripts that
 * compare a game with the Shorts it is measured against (ref-scorecard.ts, as-transcript.ts).
 *
 * The creator's lines come from the producer's ears in a real session and from typed text in a
 * scripted one. A cohost line is timed from when its voice started, not from when it was written down.
 */
import fs from 'node:fs';

export type Who = 'creator' | 'cohost' | 'reader';
export interface Line {
  t: number;
  who: Who;
  text: string;
}
export interface Board {
  t: number;
  format: string;
  phase: string;
  itemNumber?: number;
  item?: string;
  highBid?: { by: 'creator' | 'cohost'; amount: number } | null;
  lastResult?: { item?: { name?: string }; winner: 'creator' | 'cohost'; price: number } | null;
  [key: string]: unknown;
}
export interface GameLog {
  file: string;
  model: string;
  format: string;
  seconds: number;
  real: boolean;
  lines: Line[];
  boards: Board[];
  traces: { t: number; what: string }[];
  usage?: { sessionSec: number; spokeSec: number; cost: { usd: number } };
}

export function readGame(file: string): GameLog {
  const events: Record<string, any>[] = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return []; // a line cut off by a crash
      }
    });
  const lines: Line[] = [];
  let startedAt: number | null = null;
  const heard = events.some((event) => event.type === 'ears-heard');
  for (const event of events) {
    if (event.type === 'cohost-start') startedAt = event.t;
    else if (event.type === 'cohost-said' && String(event.text ?? '').trim()) {
      lines.push({ t: startedAt ?? event.t, who: 'cohost', text: String(event.text).trim() });
      startedAt = null;
    } else if (event.type === 'ears-heard' && String(event.text ?? '').trim()) lines.push({ t: event.t, who: 'creator', text: String(event.text).trim() });
    else if (!heard && event.type === 'text' && event.from === 'creator' && String(event.text ?? '').trim()) lines.push({ t: event.t, who: 'creator', text: String(event.text).trim() });
    else if (event.type === 'reader' && String(event.text ?? '').trim()) lines.push({ t: event.t, who: 'reader', text: String(event.text).trim() });
  }
  lines.sort((a, b) => a.t - b.t);
  const boards = events.filter((event) => event.type === 'game') as Board[];
  return {
    file,
    model: events.find((event) => event.type === 'model')?.model ?? '?',
    format: boards[0]?.format ?? '?',
    seconds: events.at(-1)?.t ?? 0,
    real: events.filter((event) => event.type === 'ears-heard').length > 5,
    lines,
    boards,
    traces: events.filter((event) => event.type === 'trace').map((event) => ({ t: event.t, what: String(event.what ?? '') })),
    usage: events.filter((event) => event.type === 'usage').pop() as GameLog['usage'],
  };
}

export const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean).length;
export const median = (list: number[]) => [...list].sort((a, b) => a - b)[list.length >> 1] ?? 0;
export const share = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
