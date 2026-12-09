/**
 * Keeps the engine running, so a crash in the middle of a stream is a few seconds without it rather than
 * the rest of the night.
 *
 *   pnpm engine:forever                       # builds the studio, then this
 *   pnpm --filter @yapped/engine forever      # this alone
 *
 * It starts the engine exactly as `pnpm start` does (`tsx src/main.ts`) and waits for it to end:
 * - closed normally (0), or could not start as it is set up, for example its port is taken (3): it is
 *   never started again;
 * - stopped by a person (Ctrl+C, this window closed, a signal): it is not started again;
 * - ended any other way: it waits two seconds and starts it again. That is a crash the engine wrote
 *   down itself (1), and also the harder ends it cannot write down, of which running out of memory is
 *   the likeliest in a long stream (134 on this computer). Each time is a line in the crash log
 *   (projects/_logs/crash.log) that names the exit code, and for a hard end it is the only line there is.
 *
 * It is started again at most five times in any ten minutes and twenty times in any day. One more than
 * that means something is wrong that starting again will not cure, so it stops and says so. The day's
 * limit is there because every start picks up a cut that was not finished (resumeProductions in
 * src/produce.ts), so an engine that falls over every few minutes with nobody there would otherwise go
 * on beginning the same unfinished step, and whatever that step pays for, until the day's budget is spent.
 *
 * An engine ended by force by another program cannot be told from a crash (`taskkill /F` leaves exit
 * code 1), so it is started again as well. To stop it for good, press Ctrl+C here.
 *
 * The recording of a session lives in the studio's page and in files already on disk, not in this
 * process; what a crash costs a session is what scripts/recover-session.ts says it does.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EXIT, appendCrash, crashLogFile, type CrashEntry } from '../src/crash-log.js';

/**
 * How often an engine that ended badly is started again (`max` times in `withinMs`, and `dayMax` times
 * in `dayMs`), and how long it is left alone first.
 */
export const RESTARTS = { max: 5, withinMs: 10 * 60_000, waitMs: 2000, dayMax: 20, dayMs: 24 * 60 * 60_000 } as const;

/** How one run of the engine ended. */
export interface Ended {
  code: number | null;
  signal: string | null;
}

/** The exit code Windows leaves when a program is ended by Ctrl+C or by its window being closed (0xC000013A). */
const ENDED_BY_CTRL_C = 3221225786;

/**
 * The signals a program ends on through a fault of its own, where the system reports signals (Windows
 * reports an exit code instead: 134 for the first). Every other signal is somebody stopping it.
 */
const OWN_FAULT = ['SIGABRT', 'SIGSEGV', 'SIGBUS', 'SIGILL', 'SIGFPE', 'SIGTRAP'];

/** What an end that is not one of the engine's own exit codes says about what happened, in plain words, where that is known. */
const MEANS: Record<string, string> = {
  '134': 'it ran out of memory, or Node itself failed',
  SIGABRT: 'it ran out of memory, or Node itself failed',
  '4294967295': 'usually another program ended it by force',
};

/** Whether a run was ended by a person (or the system on their behalf) and not by anything the engine did. */
function stoppedFromOutside(ended: Ended): boolean {
  if (ended.code === ENDED_BY_CTRL_C) return true;
  return ended.signal ? !OWN_FAULT.includes(ended.signal) : ended.code === null;
}

/** How a run that was not closed normally ended, as the crash log and the terminal are told it. */
function howItEnded(ended: Ended): string {
  if (ended.code === EXIT.crashed) return 'crashed (exit code 1)';
  const what = ended.code === null ? String(ended.signal) : `exit code ${ended.code}`;
  const means = MEANS[ended.code === null ? String(ended.signal) : String(ended.code)];
  return `ended without closing normally (${what}${means ? `: ${means}` : ''})`;
}

export interface SuperviseDeps {
  /** Start the engine and wait for it to end. */
  run: () => Promise<Ended>;
  now: () => number;
  wait: (ms: number) => Promise<void>;
  /** Write a line in the crash log. */
  note: (entry: CrashEntry) => void;
  /** Say a line in the terminal. */
  say: (line: string) => void;
  /** Whether the person at the keyboard asked for it to stop. */
  stopping?: () => boolean;
}

/** Run the engine until it ends in a way that should not be followed by another start. Resolves with the exit code to end with. */
export async function supervise(deps: SuperviseDeps): Promise<number> {
  let restarts: number[] = [];
  for (;;) {
    const ended = await deps.run();
    if (deps.stopping?.()) return ended.code ?? 0;
    if (ended.code === 0) return 0;
    if (ended.code === EXIT.cannotStart) {
      deps.say('The engine could not start as it is set up (the line above says why), so it was not started again.');
      return EXIT.cannotStart;
    }
    if (stoppedFromOutside(ended)) {
      const by = ended.signal ?? (ended.code === ENDED_BY_CTRL_C ? 'Ctrl+C, or its window was closed' : 'it left no exit code');
      deps.say(`The engine was stopped from outside (${by}), so it was not started again.`);
      return ended.code ?? 1;
    }
    // Anything else is the engine's own end, whatever the number: a crash it wrote down itself, or a
    // harder one it could not (out of memory never reaches its own handler), for which the line written
    // here is the only record.
    const how = howItEnded(ended);
    const now = deps.now();
    restarts = restarts.filter((at) => now - at < RESTARTS.dayMs);
    const lately = restarts.filter((at) => now - at < RESTARTS.withinMs).length;
    if (lately >= RESTARTS.max || restarts.length >= RESTARTS.dayMax) {
      const often = lately >= RESTARTS.max ? `${RESTARTS.max + 1} times in ten minutes` : `${RESTARTS.dayMax + 1} times in a day`;
      // (The last end is named when the engine could not have written it down itself.)
      const message = `The engine crashed ${often}, so it was not started again.${ended.code === EXIT.crashed ? '' : ` The last time it ${how}.`}`;
      deps.note({ at: new Date(now).toISOString(), kind: 'gave-up', message });
      deps.say(`${message} Starting it again will not cure this: read the last lines of the crash log, then start it by hand.`);
      return EXIT.crashed;
    }
    restarts.push(now);
    const which = `restart ${lately + 1} of at most ${RESTARTS.max} in ten minutes`;
    deps.note({ at: new Date(now).toISOString(), kind: 'restart', message: `The engine ${how} and was started again: ${which}.` });
    deps.say(`The engine ${ended.code === EXIT.crashed ? 'crashed' : how}. Starting it again in ${RESTARTS.waitMs / 1000} seconds (${which}).`);
    await deps.wait(RESTARTS.waitMs);
    if (deps.stopping?.()) return EXIT.crashed;
  }
}

const engineDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** What `pnpm start` runs: `tsx src/main.ts`, as arguments to this same Node. */
const ENGINE = ['--import', 'tsx', 'src/main.ts'];

/**
 * Start the engine once, in its own folder and on this terminal, and wait for it to end. `started` is
 * handed the running process (to pass a Ctrl+C on); a test gives other arguments to run something small.
 */
export function runOnce(args: string[] = ENGINE, started?: (child: ChildProcess) => void): Promise<Ended> {
  return new Promise<Ended>((resolve) => {
    const child = spawn(process.execPath, args, { cwd: engineDir, stdio: 'inherit' });
    started?.(child);
    // A program that could not be started at all will not start the next time either.
    child.once('error', () => resolve({ code: EXIT.cannotStart, signal: null }));
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let stopping = false;
  let child: ChildProcess | null = null;
  // Ctrl+C reaches the engine as well as this; either way the engine is told, and nothing is started after it.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      stopping = true;
      child?.kill(signal);
    });
  }
  const say = (line: string) => console.log(`[forever] ${line}`);
  say(`Keeping the engine running. A crash is written down in ${crashLogFile()}. Press Ctrl+C to stop.`);
  const code = await supervise({
    run: () => runOnce(ENGINE, (running) => (child = running)),
    now: () => Date.now(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    note: (entry) => void appendCrash(entry),
    say,
    stopping: () => stopping,
  });
  process.exit(code);
}
