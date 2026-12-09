/**
 * Keeps the engine running, so a crash in the middle of a stream is a few seconds without it rather than
 * the rest of the night.
 *
 *   pnpm engine:forever                       # builds the studio, then this
 *   pnpm --filter @yapped/engine forever      # this alone
 *
 * It starts the engine exactly as `pnpm start` does (`tsx src/main.ts`) and waits for it to end:
 * - ended on a crash (exit code 1): it waits two seconds and starts it again, at most five times in any
 *   ten minutes. Each time is a line in the crash log (projects/_logs/crash.log). A sixth crash inside
 *   ten minutes means something is wrong that starting again will not cure, so it stops and says so;
 * - closed normally (0), or could not start as it is set up, for example its port is taken (3): it is
 *   never started again;
 * - stopped any other way (Ctrl+C, the window closed, the system ended it): it is not started again.
 *
 * The recording of a session lives in the studio's page and in files already on disk, not in this
 * process; what a crash costs a session is what scripts/recover-session.ts says it does.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EXIT, appendCrash, crashLogFile, type CrashEntry } from '../src/crash-log.js';

/** How often a crashed engine is started again, and how long it is left alone first. */
export const RESTARTS = { max: 5, withinMs: 10 * 60_000, waitMs: 2000 } as const;

/** How one run of the engine ended. */
export interface Ended {
  code: number | null;
  signal: string | null;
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
    if (ended.code !== EXIT.crashed) {
      deps.say(`The engine was stopped from outside (${ended.signal ?? `exit code ${ended.code}`}), so it was not started again.`);
      return ended.code ?? 1;
    }
    const now = deps.now();
    restarts = restarts.filter((at) => now - at < RESTARTS.withinMs);
    if (restarts.length >= RESTARTS.max) {
      const message = `The engine crashed ${RESTARTS.max + 1} times in ten minutes, so it was not started again.`;
      deps.note({ at: new Date(now).toISOString(), kind: 'gave-up', message });
      deps.say(`${message} Starting it again will not cure this: read the last lines of the crash log, then start it by hand.`);
      return EXIT.crashed;
    }
    restarts.push(now);
    const which = `restart ${restarts.length} of at most ${RESTARTS.max} in ten minutes`;
    deps.note({ at: new Date(now).toISOString(), kind: 'restart', message: `The engine crashed (exit code 1) and was started again: ${which}.` });
    deps.say(`The engine crashed. Starting it again in ${RESTARTS.waitMs / 1000} seconds (${which}).`);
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
