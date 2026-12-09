import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { portFor, projectsDirFor } from '../src/config.js';
import { WHERE_KEYS, applyDotEnv, dotEnv, readDotEnv, repoRoot } from '../src/dotenv.js';
import { env } from '../src/env.js';

/**
 * The `.env` file (src/dotenv.ts): what it lists, whose word counts when the system has the same key,
 * and the three settings that say where an engine runs (its projects folder and its two ports), which
 * the process's own value wins and which a test never takes from the file. Every `.env` here is a
 * temporary file and every environment a plain object: the real `.env` is never opened by this test,
 * and nothing here is ever written to the repository.
 */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapped-dotenv-'));
let made = 0;
/** A temporary `.env` with this text. */
function file(text: string): string {
  const at = path.join(dir, `${++made}.env`);
  fs.writeFileSync(at, text);
  return at;
}

test('a .env text is read as names and trimmed values, and a blank value is kept as blank', () => {
  const listed = readDotEnv(['# keys', 'FAL_KEY=abc', 'OPENAI_API_KEY=', 'YAPPED_CREATOR = " Joel "', 'export YAPPED_PORT=4799 # the port', "QUOTED='a#b'", '', 'not a setting'].join('\n'));
  assert.deepEqual(listed, { FAL_KEY: 'abc', OPENAI_API_KEY: '', YAPPED_CREATOR: 'Joel', YAPPED_PORT: '4799', QUOTED: 'a#b' });
  assert.deepEqual(readDotEnv(''), {});
});

test('the file has the last word on a key it lists: filled in replaces the system value, blank switches it off', () => {
  const target: NodeJS.ProcessEnv = { FAL_KEY: 'from-the-system', OPENAI_API_KEY: 'stale-system-key', PATH: '/usr/bin' };
  const at = file('FAL_KEY=from-the-file\nOPENAI_API_KEY=\nGEMINI_API_KEY=new\n');
  assert.deepEqual(applyDotEnv(target, at, false), { file: at, found: true, problem: null, projects: null, projectsProblem: null });
  assert.equal(target.FAL_KEY, 'from-the-file');
  assert.ok(!('OPENAI_API_KEY' in target), 'a blank line did not switch the system key off');
  assert.equal(target.GEMINI_API_KEY, 'new');
  // What the file does not list is left as the system has it.
  assert.equal(target.PATH, '/usr/bin');
});

test('a port and a projects folder written in .env are used when the process was given none', () => {
  const target: NodeJS.ProcessEnv = {};
  const read = applyDotEnv(target, file('YAPPED_PORT=4799\nYAPPED_PROJECTS=D:/yapped-recordings\nYAPPED_PROGRAM_PORT=off\n'), false);
  assert.equal(portFor(target), 4799);
  assert.equal(target.YAPPED_PROGRAM_PORT, 'off');
  assert.equal(read.projects, 'D:/yapped-recordings');
  assert.equal(projectsDirFor(target, read.projects, false), path.resolve(repoRoot, 'D:/yapped-recordings'));
  // The folder is handed to config.ts and not put in the environment: there, YAPPED_PROJECTS goes on
  // meaning that this run was pointed at a folder by hand, which the scratch-folder scripts check.
  assert.ok(!('YAPPED_PROJECTS' in target));
  // With neither the file nor the process naming them, the usual ones.
  assert.equal(portFor({}), 4747);
  assert.equal(projectsDirFor({}, null, false), path.join(repoRoot, 'projects'));
  // A blank port is no port named, not port 0.
  assert.equal(portFor({ YAPPED_PORT: ' ' }), 4747);
});

test("for the folder and the two ports, the process's own value wins over .env", () => {
  assert.deepEqual([...WHERE_KEYS], ['YAPPED_PROJECTS', 'YAPPED_PORT', 'YAPPED_PROGRAM_PORT']);
  // A second engine started by hand on a port and a folder of its own stays there.
  const target: NodeJS.ProcessEnv = { YAPPED_PORT: '4750', YAPPED_PROJECTS: '/tmp/scratch', YAPPED_PROGRAM_PORT: '4760', FAL_KEY: 'from-the-system' };
  const read = applyDotEnv(target, file('YAPPED_PORT=4799\nYAPPED_PROJECTS=D:/yapped-recordings\nYAPPED_PROGRAM_PORT=off\nFAL_KEY=from-the-file\n'), false);
  assert.equal(portFor(target), 4750);
  assert.equal(projectsDirFor(target, read.projects, false), '/tmp/scratch');
  assert.equal(target.YAPPED_PROJECTS, '/tmp/scratch');
  assert.equal(target.YAPPED_PROGRAM_PORT, '4760');
  // Every other key still takes the file's word.
  assert.equal(target.FAL_KEY, 'from-the-file');

  // A blank line for one of the three does not switch the process's own value off either.
  const kept: NodeJS.ProcessEnv = { YAPPED_PORT: '4750', YAPPED_PROGRAM_PORT: '4760', YAPPED_PROJECTS: '/tmp/scratch' };
  const blanks = applyDotEnv(kept, file('YAPPED_PORT=\nYAPPED_PROGRAM_PORT=\nYAPPED_PROJECTS=\n'), false);
  assert.deepEqual(kept, { YAPPED_PORT: '4750', YAPPED_PROGRAM_PORT: '4760', YAPPED_PROJECTS: '/tmp/scratch' });
  assert.equal(blanks.projects, null);

  // A value the process has only as a blank is no value: the file's is used.
  const blank: NodeJS.ProcessEnv = { YAPPED_PORT: '', YAPPED_PROJECTS: '  ' };
  const filled = applyDotEnv(blank, file('YAPPED_PORT=4799\nYAPPED_PROJECTS=D:/yapped-recordings\n'), false);
  assert.equal(portFor(blank), 4799);
  assert.equal(projectsDirFor(blank, filled.projects, false), path.resolve(repoRoot, 'D:/yapped-recordings'));
});

test('a projects folder written in .env is always a whole path: one without a drive is beside the .env file', () => {
  // pnpm runs the engine's scripts in engine/ and a script run by hand is anywhere, so a folder that
  // depended on where the command was typed would be a different folder from one command to the next.
  const from = (text: string) => projectsDirFor({}, applyDotEnv({}, file(text), false).projects, false);
  assert.equal(from('YAPPED_PROJECTS=recordings\n'), path.join(repoRoot, 'recordings'));
  assert.equal(from('YAPPED_PROJECTS=../yapped-recordings\n'), path.resolve(repoRoot, '..', 'yapped-recordings'));
  const ranFrom = process.cwd();
  process.chdir(os.tmpdir());
  try {
    assert.equal(from('YAPPED_PROJECTS=recordings\n'), path.join(repoRoot, 'recordings'), 'the folder moved with the place the command was run from');
  } finally {
    process.chdir(ranFrom);
  }
  // A whole path is used as it is, whatever it looks like: forward slashes, a space, quotes around it.
  const whole = path.join(os.tmpdir(), 'yapped recordings');
  assert.equal(from(`YAPPED_PROJECTS=${whole}\n`), whole);
  assert.equal(from(`YAPPED_PROJECTS='${whole}'\n`), whole);
  assert.equal(from(`YAPPED_PROJECTS=${whole.replaceAll('\\', '/')}\n`), whole);
  for (const folder of [from('YAPPED_PROJECTS=recordings\n'), from(`YAPPED_PROJECTS=${whole}\n`), from('')]) assert.ok(path.isAbsolute(folder), folder);
  if (process.platform === 'win32') assert.equal(from('YAPPED_PROJECTS=D:/yapped-recordings\n'), 'D:\\yapped-recordings');
  // A folder given to the process is left exactly as it was given, as it always was.
  assert.equal(projectsDirFor({ YAPPED_PROJECTS: 'scratch' }, 'recordings', false), 'scratch');
});

test('a Windows folder inside double quotes that the format breaks in two is not used, and what to write is said', () => {
  // Inside double quotes a backslash and an n are a line break: "D:\new\recordings" is read as two lines.
  const broken = file('YAPPED_PROJECTS="D:\\new\\recordings"\nYAPPED_PORT=4799\n');
  const target: NodeJS.ProcessEnv = {};
  const read = applyDotEnv(target, broken, false);
  assert.equal(read.projects, null);
  assert.equal(
    read.projectsProblem,
    'YAPPED_PROJECTS in .env could not be understood: the folder came out with a line break in it (inside double quotes, a backslash followed by an n is read as one). Write the folder without quotes, or with forward slashes.',
  );
  // Never the value, and the rest of the file is read as usual.
  assert.ok(!/recordings|D:/.test(read.projectsProblem!));
  assert.equal(portFor(target), 4799);
  // The usual folder is used instead, not half of the one that was meant.
  assert.equal(projectsDirFor(target, read.projects, false), path.join(repoRoot, 'projects'));

  // The same folder written any other way is understood.
  for (const written of ['D:\\new\\recordings', "'D:\\new\\recordings'", 'D:/new/recordings', '"D:/new/recordings"', '"D:\\recordings\\tapes"']) {
    const fine = applyDotEnv({}, file(`YAPPED_PROJECTS=${written}\n`), false);
    assert.equal(fine.projectsProblem, null, written);
    assert.equal(fine.projects, written.replace(/^["']|["']$/g, ''), written);
  }
  // A quote that is never closed swallows the lines after it: that is not a folder either.
  assert.ok(applyDotEnv({}, file('YAPPED_PROJECTS="D:/recordings\nYAPPED_CREATOR="Joel"\n'), false).projectsProblem);
  // Under the test runner the file's folder is not looked at, so there is nothing to say.
  assert.equal(applyDotEnv({ NODE_TEST_CONTEXT: 'child-v8' }, broken).projectsProblem, null);
});

test('under the test runner .env never sets the folder or the ports, and still sets every other key', () => {
  const text = 'YAPPED_PORT=4799\nYAPPED_PROJECTS=D:/yapped-recordings\nYAPPED_PROGRAM_PORT=4800\nYAPPED_CREATOR=Joel\n';
  // The runner marks its processes with NODE_TEST_CONTEXT; that alone is what decides.
  const target: NodeJS.ProcessEnv = { NODE_TEST_CONTEXT: 'child-v8' };
  const read = applyDotEnv(target, file(text));
  assert.deepEqual(target, { NODE_TEST_CONTEXT: 'child-v8', YAPPED_CREATOR: 'Joel' });
  assert.equal(read.projects, null);
  assert.equal(portFor(target), 4747);
  // So a test that named no folder gets a new empty one in the temporary files, never the real one
  // (not even if the file's folder were handed over all the same).
  for (const folder of [projectsDirFor(target, read.projects), projectsDirFor(target, 'D:/yapped-recordings')]) {
    assert.ok(folder.startsWith(path.join(os.tmpdir(), 'yapped-test-')), folder);
    assert.deepEqual(fs.readdirSync(folder), []);
  }

  // The same file outside the runner gives all four.
  const real: NodeJS.ProcessEnv = {};
  assert.equal(applyDotEnv(real, file(text)).projects, 'D:/yapped-recordings');
  assert.deepEqual(real, { YAPPED_PORT: '4799', YAPPED_PROGRAM_PORT: '4800', YAPPED_CREATOR: 'Joel' });

  // A folder the test itself named is used as it is, runner or not.
  assert.equal(projectsDirFor({ NODE_TEST_CONTEXT: 'child-v8', YAPPED_PROJECTS: '/tmp/mine' }, null), '/tmp/mine');
});

test('no .env is fine, and one that cannot be read changes nothing and is reported, not thrown', () => {
  const target: NodeJS.ProcessEnv = { FAL_KEY: 'from-the-system' };
  assert.deepEqual(applyDotEnv(target, path.join(dir, 'absent.env'), false), { file: path.join(dir, 'absent.env'), found: false, problem: null, projects: null, projectsProblem: null });
  assert.deepEqual(target, { FAL_KEY: 'from-the-system' });

  // A folder where the file should be cannot be read as a file.
  const folder = path.join(dir, 'a-folder.env');
  fs.mkdirSync(folder);
  const read = applyDotEnv(target, folder, false);
  assert.equal(read.found, true);
  assert.ok(read.problem, 'the unreadable file was not reported');
  assert.equal(read.projects, null);
  assert.deepEqual(target, { FAL_KEY: 'from-the-system' });
});

test("the repository's own .env is looked for once, at its top, and a key is still asked for with env()", () => {
  assert.equal(dotEnv.file, path.join(repoRoot, '.env'));
  assert.ok(fs.existsSync(path.join(repoRoot, 'engine', 'src', 'dotenv.ts')), 'repoRoot is not the top of the repository');
  assert.equal(dotEnv.found, fs.existsSync(dotEnv.file));
  // This is a test: whatever the real file says, its folder is not handed on.
  assert.equal(dotEnv.projects, null);
  process.env.YAPPED_DOTENV_TEST_KEY = '  padded  ';
  assert.equal(env('YAPPED_DOTENV_TEST_KEY'), 'padded');
  process.env.YAPPED_DOTENV_TEST_KEY = '   ';
  assert.equal(env('YAPPED_DOTENV_TEST_KEY'), undefined);
  delete process.env.YAPPED_DOTENV_TEST_KEY;
});
