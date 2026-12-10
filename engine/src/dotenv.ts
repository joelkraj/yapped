import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

/**
 * The `.env` file at the top of the repository, read once, before anything else of the engine looks at
 * its settings. config.ts imports this first, so a folder or a port written in `.env` is known when
 * config.ts works out where the engine runs. Nothing of the engine is imported here.
 *
 * Keys can live in the system environment or in `.env`. The file has the last word on every key it
 * lists: a filled-in value replaces the system one, and a blank value switches the system one off. That
 * way a stale system-wide key cannot shadow or outrank the project's keys.
 *
 * Three settings are the exception, because they say WHERE an engine runs rather than what it may use:
 * YAPPED_PROJECTS, YAPPED_PORT and YAPPED_PROGRAM_PORT. For those, a value already given to the process
 * wins over `.env`, so a second engine started by hand on a port and a folder of its own stays there
 * (and a blank line for one of them changes nothing). And under the test runner `.env` never sets them
 * at all: a test must not be pointed at the real recordings or at the port of the engine Joel is running.
 *
 * The folder is handled one step more carefully than the ports. `.env`'s YAPPED_PROJECTS is handed to
 * config.ts (as `projects` below) and is never written into the process's environment, so that
 * `process.env.YAPPED_PROJECTS` goes on meaning "this run was pointed at a folder by hand". Scripts that
 * must only ever write to a scratch folder check exactly that (scripts/memory-write-probe.ts,
 * memory-recording-probe.ts, long-edit.ts --make-show), and the real folder named in `.env` must not
 * pass for one. A folder's name has no line break in it, and the usual way to get one is a Windows
 * folder written inside double quotes (`"D:\new\recordings"`: the format reads a backslash and an n
 * there as a line break). Such a folder is not used: the reason is kept as `projectsProblem`, config.ts
 * says it once with the folder used instead, and the engine carries on, as it does without a `.env`.
 *
 * No `.env` is fine. One that cannot be read is one warning line, and the engine starts on the system
 * environment alone. No value from the file is ever printed.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

/** The top of the repository: the folder that holds engine/, studio/ and `.env`. */
export const repoRoot = path.resolve(here, '..', '..');

/** The settings that say where an engine runs: the process's own value wins, and a test never takes them from `.env`. */
export const WHERE_KEYS = ['YAPPED_PROJECTS', 'YAPPED_PORT', 'YAPPED_PROGRAM_PORT'] as const;

const isWhereKey = (name: string) => (WHERE_KEYS as readonly string[]).includes(name);

/**
 * The names and values a `.env` text lists, values trimmed. A name with nothing after its `=` is kept,
 * with an empty value: that is how the file switches a system-wide key off. (Node's own reading of the
 * format: comments, quotes and `export` are understood as Node understands them.)
 */
export function readDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(parseEnv(text))) out[name] = (value ?? '').trim();
  return out;
}

/** What became of reading a `.env` file. Never a key from it. */
export interface DotEnvRead {
  /** The file that was looked for. */
  file: string;
  /** Whether it is there. */
  found: boolean;
  /** Why it could not be read, in plain words, when it is there and could not be. */
  problem: string | null;
  /**
   * The projects folder the file names, when it may be used: not under the test runner. It is for
   * config.ts, which still lets a folder given to the process win; it is not put in the environment.
   */
  projects: string | null;
  /** Why the folder the file names could not be understood, and what to write, when it could not be. Never the value. */
  projectsProblem: string | null;
}

/** What is said when the file's projects folder has a line break in it (a quote that was never closed gives one too). */
const BROKEN_FOLDER =
  'YAPPED_PROJECTS in .env could not be understood: the folder came out with a line break in it (inside double quotes, a backslash followed by an n is read as one). Write the folder without quotes, or with forward slashes.';

/**
 * Put a `.env` file's settings into an environment (the process's own, unless a test hands in another).
 * `underTest` is whether the test runner is running this process.
 */
export function applyDotEnv(target: NodeJS.ProcessEnv = process.env, file: string = path.join(repoRoot, '.env'), underTest: boolean = !!target.NODE_TEST_CONTEXT): DotEnvRead {
  if (!fs.existsSync(file)) return { file, found: false, problem: null, projects: null, projectsProblem: null };
  let listed: Record<string, string>;
  try {
    listed = readDotEnv(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return { file, found: true, problem: err instanceof Error ? err.message : String(err), projects: null, projectsProblem: null };
  }
  let projects: string | null = null;
  let projectsProblem: string | null = null;
  for (const [name, value] of Object.entries(listed)) {
    if (name === 'YAPPED_PROJECTS') {
      if (underTest || !value) continue;
      if (/[\r\n]/.test(value)) projectsProblem = BROKEN_FOLDER;
      else projects = value;
    } else if (isWhereKey(name)) {
      if (!underTest && value && !target[name]?.trim()) target[name] = value;
    } else if (value) target[name] = value;
    else delete target[name];
  }
  return { file, found: true, problem: null, projects, projectsProblem };
}

/**
 * The repository's own `.env`, applied once when the engine (or one of its scripts) is loaded. Never
 * under the test runner: a test in the checkout Joel runs from must not see his real keys (it could make
 * a paid call) or his switches (tests are written for a computer with none), so it runs as it would on
 * a computer without a `.env`.
 */
export const dotEnv: DotEnvRead = process.env.NODE_TEST_CONTEXT
  ? { file: path.join(repoRoot, '.env'), found: fs.existsSync(path.join(repoRoot, '.env')), problem: null, projects: null, projectsProblem: null }
  : applyDotEnv();
if (dotEnv.problem) console.warn(`[engine] The .env file at ${dotEnv.file} could not be read (${dotEnv.problem}). Carrying on with the system's settings only.`);
