// (First, and before anything below reads a setting: `.env` is put into the environment here.)
import { dotEnv, repoRoot } from './dotenv.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export { repoRoot };

/**
 * Where recordings and everything made from them are kept: the folder the process was given as
 * YAPPED_PROJECTS, else the one `.env` names (`fromDotEnv`), else `projects` at the top of the
 * repository. A folder `.env` names without a drive or a leading slash is beside the `.env` file, not
 * in whichever folder the command was run from (pnpm runs the engine's scripts in engine/), so the
 * answer is always a whole path; one given to the process is used as it was given. Under the test
 * runner with no folder given it is a new empty folder in the system's temporary files, never the real
 * one: a test that loads the engine before it has said where to write must not leave its shows among
 * Joel's. (Most tests that get that folder never write to it, so when the process ends it is taken away
 * again if it is still empty; one with anything in it is left for a look.)
 */
export function projectsDirFor(env: NodeJS.ProcessEnv = process.env, fromDotEnv: string | null = dotEnv.projects, underTest: boolean = !!env.NODE_TEST_CONTEXT): string {
  const given = env.YAPPED_PROJECTS?.trim();
  if (given) return given;
  if (!underTest) return path.resolve(repoRoot, fromDotEnv?.trim() || 'projects');
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-test-'));
  process.once('exit', () => {
    try {
      // Only ever an empty folder: this call refuses one with anything in it.
      fs.rmdirSync(made);
    } catch {
      // Something was written there (or it is already gone): it stays as it is.
    }
  });
  return made;
}

/** The engine's port: YAPPED_PORT (given to the process, else from `.env`), else 4747. */
export function portFor(env: NodeJS.ProcessEnv = process.env): number {
  return Number(env.YAPPED_PORT?.trim() || 4747);
}

export const projectsDir = projectsDirFor();
// (A folder in `.env` that could not be understood is not used. Said here, where the folder used instead is known.)
if (dotEnv.projectsProblem) console.warn(`[engine] ${dotEnv.projectsProblem} For now the projects folder is ${projectsDir}.`);
export const studioDist = path.join(repoRoot, 'studio', 'dist');
export const defaultPort = portFor();

/**
 * Which copy of Yapped this is, in three plain lines: the folder it runs from, the projects folder, and
 * whether a `.env` file was found there. Never a key from the file. (There can be more than one
 * checkout on this computer, and only one of them has Joel's `.env` and his recordings.)
 */
export function whereLines(): string[] {
  return [`Running from: ${repoRoot}`, `Projects folder: ${projectsDir}`, dotEnv.problem ? `.env: found here, but it could not be read (${dotEnv.problem})` : dotEnv.found ? '.env: found here' : '.env: not found here'];
}
