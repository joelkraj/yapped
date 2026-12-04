import type { LiveCommand } from '@yapped/shared';

type ReaderPlayed = Extract<LiveCommand, { type: 'reader-played' }>;

/** How far from the line being sent a play can be and still be believed: a clock or a message gone wrong past this. */
const EARLIEST_MS = -1000;
const LATEST_MS = 60_000;

export interface ReaderAcks {
  /** Reader line `line`, `ms` long, went to the studio at `atEpochMs`. */
  sent(line: number, atEpochMs: number, ms: number): void;
  /**
   * The studio's word that a line began to play, as the live log keeps it, with how long after it was sent
   * that was; null for one that is not a line sent, is malformed, is out of all reason, or was told already.
   */
  played(command: Partial<ReaderPlayed> & { type: string }): Record<string, unknown> | null;
}

/**
 * When each reader line was actually heard. The recording used to put a reader line at the moment it was
 * sent plus a guessed 80 ms, and nothing measured how wrong that was: the studio now says when a line
 * began to play (output latency included), and that is logged beside when it was sent, so the reader's
 * delay is a number in the log (see scripts/latency-report.ts).
 */
export function readerAcks(): ReaderAcks {
  const lines = new Map<number, { at: number; ms: number; told: boolean }>();
  return {
    sent(line, atEpochMs, ms) {
      lines.set(line, { at: atEpochMs, ms, told: false });
      // A session reads a few hundred lines at most; the oldest are let go past that.
      if (lines.size > 500) lines.delete(lines.keys().next().value!);
    },
    played(command) {
      if (command.type !== 'reader-played' || !Number.isInteger(command.line) || !Number.isFinite(command.atEpochMs)) return null;
      const line = lines.get(command.line!);
      if (!line || line.told) return null;
      const delayMs = Math.round(command.atEpochMs! - line.at);
      if (delayMs < EARLIEST_MS || delayMs > LATEST_MS) return null;
      line.told = true;
      return { type: 'reader-played', line: command.line, atEpochMs: Math.round(command.atEpochMs!), sentAtEpochMs: line.at, delayMs, audioMs: Math.round(line.ms) };
    },
  };
}
