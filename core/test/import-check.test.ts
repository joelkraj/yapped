/**
 * The friends app's view of this package, checked by running it: core/harness/import-check.ts imports
 * the game API by its package name and plays, in a fresh process with no credentials in its environment,
 * and every module that process loads after it starts is listed. They must all be this package's own.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { coreDir } from './helpers.js';

test('the import harness plays with the portable API alone: every module its process loads is the package\'s own', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'game-core-import-'));
  const loaded = path.join(home, 'loaded.txt');
  // Only what Node and Windows need to start a process: no keys, no YAPPED_* settings, a home with no .env in it.
  const keep = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP'];
  const env: Record<string, string> = Object.fromEntries(keep.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]!]));
  Object.assign(env, { HOME: home, USERPROFILE: home, GAME_CORE_LOADED: loaded });
  const run = spawnSync(process.execPath, ['--import', 'tsx', '--import', pathToFileURL(path.join(coreDir, 'test', 'loaded-modules.mjs')).href, path.join('harness', 'import-check.ts')], { cwd: coreDir, env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr.trim(), '');
  assert.match(run.stdout, /import-check: Blind ranking: snacks, 4 items, \d+ events, 8 refusals, replayed from \d+ lines\./);
  assert.match(run.stdout, /a sealed lot of Mystery picnic with the goal and the bids kept from both phones/);

  const urls = [...new Set(fs.readFileSync(loaded, 'utf8').split('\n').filter(Boolean))];
  const files = urls.filter((url) => url.startsWith('file:')).map((url) => path.relative(coreDir, fileURLToPath(url)).split(path.sep).join('/'));
  // The harness, and the game API it reached by its package name: the package's own source.
  assert.ok(files.includes('harness/import-check.ts'), files.join('\n'));
  assert.ok(files.includes('src/index.ts'), 'the package name resolves to its own source');
  assert.ok(files.filter((file) => file.startsWith('src/')).length >= 9, files.join('\n'));
  for (const file of files) assert.ok(file === 'harness/import-check.ts' || file.startsWith('src/'), `the harness's process loaded ${file}`);
  // Nothing else at all: no Node module of any kind (no fs, http or child_process), no package from anywhere.
  assert.deepEqual(urls.filter((url) => !url.startsWith('file:')), []);
});

test('the package can be imported by its name, as the friends app would import it', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(coreDir, 'package.json'), 'utf8')) as { exports?: Record<string, string> };
  assert.deepEqual(pkg.exports, { '.': './src/index.ts' });
  // And the harness imports nothing but that name.
  const source = fs.readFileSync(path.join(coreDir, 'harness', 'import-check.ts'), 'utf8');
  assert.deepEqual([...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((match) => match[1]), ['@yapped/game-core']);
});
