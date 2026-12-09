import fs from 'node:fs';
import path from 'node:path';
import { projectsDir } from './config.js';

/**
 * The crash log: `projects/_logs/crash.log`, one JSON line for each time the engine stopped on an error,
 * could not start, or was started again by its supervisor (scripts/run-engine.ts). It is the file to send
 * when something went wrong and nobody was looking at the terminal. Lines are added, never rewritten.
 *
 * It is written at the worst moment there is, so writing it is one plain append that waits for the disk
 * and cannot itself fail the engine: if the line cannot be written, that is all that is lost.
 */

export interface CrashEntry {
  /** When, as an ISO time. */
  at: string;
  /** What kind of stop it was: 'uncaughtException', 'start', 'restart', 'gave-up'. */
  kind: string;
  /** What went wrong, in the error's own words. */
  message: string;
  /** Where in the code, when the error says. */
  stack?: string;
}

/** Where the crash log is kept. */
export const crashLogFile = (root: string = projectsDir): string => path.join(root, '_logs', 'crash.log');

/** Add one line to the crash log. Never throws; answers whether the line was written. */
export function appendCrash(entry: CrashEntry, file: string = crashLogFile()): boolean {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ at: entry.at, kind: entry.kind, message: entry.message, ...(entry.stack ? { stack: entry.stack } : {}) })}\n`);
    return true;
  } catch {
    return false;
  }
}

/** An error as a crash line: what it says and where, whatever was thrown. */
export function crashEntry(kind: string, err: unknown, at: Date = new Date()): CrashEntry {
  const stack = err instanceof Error ? err.stack : undefined;
  let message: string;
  try {
    message = err instanceof Error ? err.message || err.name : typeof err === 'string' ? err : (JSON.stringify(err) ?? String(err));
  } catch {
    message = String(err);
  }
  return { at: at.toISOString(), kind, message, ...(stack ? { stack } : {}) };
}

/**
 * Write an error down and say, in one plain sentence, what happened and where it is written.
 * The sentence is for the terminal; the caller decides what happens next.
 */
export function noteCrash(kind: string, err: unknown, file: string = crashLogFile()): string {
  const entry = crashEntry(kind, err);
  const written = appendCrash(entry, file);
  return `The engine stopped on an error it could not carry on from: ${entry.message}. ${written ? `It is written down in ${file}.` : `It could not be written down in ${file}.`}`;
}

/** The exit codes the engine ends with, which its supervisor reads. */
export const EXIT = {
  /** It crashed: starting it again may well work. */
  crashed: 1,
  /** It cannot start as it is set up (its port is taken, or is not a port): starting it again would not help. */
  cannotStart: 3,
} as const;

/**
 * Why the engine could not start, as one plain sentence and the exit code to end with. A port that is
 * taken or is not a port is something Joel has to change, so it is not written down as a crash and the
 * supervisor does not try again; anything else is a crash.
 */
export function startFailure(err: unknown, port: number): { said: string; exit: number; crash: boolean } {
  const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
  if (code === 'EADDRINUSE') return { said: `The engine is already running on port ${port}, or another program has that port. Close the other window, or set YAPPED_PORT in .env.`, exit: EXIT.cannotStart, crash: false };
  if (code === 'EACCES') return { said: `This computer does not let the engine use port ${port}. Set another YAPPED_PORT in .env (4747 is the usual one).`, exit: EXIT.cannotStart, crash: false };
  if (code === 'ERR_SOCKET_BAD_PORT' || !Number.isInteger(port) || port < 0 || port > 65535) return { said: 'YAPPED_PORT is not a port number. Set it to a number such as 4747 in .env, or take the line out.', exit: EXIT.cannotStart, crash: false };
  return { said: `The engine could not start: ${crashEntry('start', err).message}.`, exit: EXIT.crashed, crash: true };
}
