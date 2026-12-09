import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
// Imported the way a careless test does it: before this file has said where to write. (A test file's
// imports are all loaded before its first line runs, so setting YAPPED_PROJECTS below them is too late.)
import { defaultPort, projectsDir, repoRoot, whereLines } from '../src/config.js';

/**
 * The test suite cannot write into the real projects folder. Some tests load the engine before they
 * name a folder of their own (show-routes.test.ts does, through the stand-in OBS), and used to leave
 * their shows in `projects/_shows` beside Joel's. Under the test runner, with no folder named, the
 * engine's projects folder is now a new empty one in the system's temporary files.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
/** Whether whoever ran the suite named a folder themselves (then that one is used, as asked). */
const named = process.env.YAPPED_PROJECTS?.trim();

test('loaded before any folder is named, the engine writes to a temporary folder and never the real one', () => {
  assert.notEqual(path.resolve(projectsDir), path.resolve(repoRoot, 'projects'));
  if (named) return assert.equal(projectsDir, named);
  assert.ok(projectsDir.startsWith(path.join(os.tmpdir(), 'yapped-test-')), `the projects folder is ${projectsDir}`);
  assert.ok(fs.statSync(projectsDir).isDirectory());
});

test('a show made through the engine, by a test that named no folder, lands in that temporary folder', async () => {
  const { engineShows } = await import('../src/show/show-link.js');
  const show = engineShows().create({ title: 'Isolation check', segments: [{ id: 'talk', kind: 'conversation', title: 'Talk', budgetSec: 60 }] });
  const id = show.rundown.showId;
  assert.ok(fs.existsSync(path.join(projectsDir, '_shows', id, 'show.json')), 'the show was not written where the engine says its projects are');
  assert.ok(!fs.existsSync(path.join(repoRoot, 'projects', '_shows', id)), 'the show was written into the real projects folder');
});

test('the engine says which copy it is in three plain lines, and never a value from .env', () => {
  const lines = whereLines();
  assert.equal(lines.length, 3);
  assert.equal(lines[0], `Running from: ${repoRoot}`);
  assert.equal(lines[1], `Projects folder: ${projectsDir}`);
  if (fs.existsSync(path.join(repoRoot, '.env'))) assert.match(lines[2]!, /^\.env: found here/);
  else assert.equal(lines[2], '.env: not found here');
  // The usual port unless the process named one: under the runner .env cannot move it.
  assert.equal(defaultPort, Number(process.env.YAPPED_PORT?.trim() || 4747));
});

test('config.ts reads .env before it reads any setting', () => {
  // The folder and the port are worked out when config.ts is loaded, so `.env` must already be in the
  // environment by then: dotenv.ts has to stay its first import, and must import nothing of the engine.
  const source = (name: string) => fs.readFileSync(path.join(here, '..', 'src', name), 'utf8');
  const imports = (text: string) => [...text.matchAll(/^import .*? from '([^']+)';$/gm)].map((match) => match[1]);
  assert.equal(imports(source('config.ts'))[0], './dotenv.js');
  assert.deepEqual(
    imports(source('dotenv.ts')).filter((from) => !from!.startsWith('node:')),
    [],
  );
  assert.match(source('env.ts'), /^import '\.\/dotenv\.js';$/m);
});
