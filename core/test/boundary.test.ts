/**
 * The package boundary, checked rather than promised: the portable game code and its harness import
 * nothing outside this package (no engine, studio, shared studio contracts, providers, env.ts, node:http
 * or any npm package), touch no ambient clock, luck, environment or network, and run with no credentials.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { coreDir } from './helpers.js';

const SPECIFIER = /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|\bimport\s*\(\s*['"`]?([^'"`)]*)/g;

/** Every module a file reaches through its imports, and every specifier on the way. */
function walk(entry: string): { files: Set<string>; specifiers: { from: string; specifier: string }[] } {
  const files = new Set<string>();
  const specifiers: { from: string; specifier: string }[] = [];
  const visit = (file: string) => {
    if (files.has(file)) return;
    files.add(file);
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(SPECIFIER)) {
      const specifier = match[1] ?? match[2] ?? '';
      specifiers.push({ from: path.relative(coreDir, file), specifier });
      if (!specifier.startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), specifier.replace(/\.js$/, '.ts'));
      assert.ok(fs.existsSync(target), `${path.relative(coreDir, file)} imports ${specifier}, which is not a file here`);
      visit(target);
    }
  };
  visit(entry);
  return { files, specifiers };
}

const FORBIDDEN = ['engine', 'studio', '@yapped/', 'env', 'node:', 'http', 'ws', '@anthropic-ai', '@fal-ai', 'openai', 'obs', 'upload'];

test('the game API and the harness import nothing from outside the package: no engine, studio, provider, env.ts or node:http', () => {
  for (const entry of ['src/index.ts', 'harness/two-humans.ts']) {
    const { files, specifiers } = walk(path.join(coreDir, entry));
    assert.ok(files.size >= (entry.startsWith('src') ? 9 : 10), `${entry} reaches ${files.size} modules`);
    for (const { from, specifier } of specifiers) {
      assert.ok(specifier.startsWith('./') || specifier.startsWith('../'), `${from} imports "${specifier}": only the package's own modules may be imported (not ${FORBIDDEN.join(', ')})`);
      assert.ok(!/(^|\/)(engine|studio|shared)\//.test(specifier), `${from} reaches out of the package with "${specifier}"`);
    }
    // Everything reached lives in this package: src, and the harness itself.
    for (const file of files) {
      const rel = path.relative(coreDir, file).split(path.sep).join('/');
      assert.ok(rel.startsWith('src/') || rel === 'harness/two-humans.ts', `${entry} reaches ${rel}`);
    }
  }
});

test('the import scan sees the imports it is there to catch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'game-core-scan-'));
  const file = path.join(dir, 'leaky.ts');
  fs.writeFileSync(file, "import http from 'node:http';\nimport type { Set } from '../../engine/src/game/game.js';\nexport { env } from '../env.js';\nconst later = await import('ws');\n");
  const seen = walkSpecifiers(file);
  assert.deepEqual(seen, ['node:http', '../../engine/src/game/game.js', '../env.js', 'ws']);
});

function walkSpecifiers(file: string): string[] {
  return [...fs.readFileSync(file, 'utf8').matchAll(SPECIFIER)].map((match) => match[1] ?? match[2] ?? '');
}

test('the rules touch no ambient clock, luck, environment, timer or network: time and luck are handed in', () => {
  const sources = fs.readdirSync(path.join(coreDir, 'src'), { recursive: true }).map(String).filter((file) => file.endsWith('.ts'));
  assert.ok(sources.length >= 9);
  const ambient = [/\bMath\.random\b/, /\bDate\.now\b/, /\bnew Date\b/, /\bperformance\.now\b/, /\bprocess\b/, /\bfetch\s*\(/, /\bWebSocket\b/, /\bsetTimeout\b/, /\bsetInterval\b/, /\brequire\s*\(/, /\bglobalThis\b/, /\beval\s*\(/, /\bcrypto\b/];
  for (const file of sources) {
    // (Comments may talk about these; code may not use them.)
    const code = fs.readFileSync(path.join(coreDir, 'src', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const pattern of ambient) assert.ok(!pattern.test(code), `src/${file} uses ${pattern.source}`);
  }
});

test('the package depends on nothing, and its code is built with no Node or browser types at all', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(coreDir, 'package.json'), 'utf8')) as Record<string, unknown>;
  assert.equal(pkg.name, '@yapped/game-core');
  assert.equal(pkg.dependencies, undefined, 'no runtime dependencies');
  assert.equal(pkg.peerDependencies, undefined);
  const config = JSON.parse(fs.readFileSync(path.join(coreDir, 'tsconfig.json'), 'utf8')) as { compilerOptions: { types: string[]; lib: string[] }; include: string[] };
  assert.deepEqual(config.compilerOptions.types, [], 'src and the harness are typechecked without @types/node');
  assert.deepEqual(config.compilerOptions.lib, ['ES2022'], 'and without the DOM');
  assert.deepEqual(config.include.sort(), ['harness', 'src']);
});

test('the harness plays a whole game of each in a fresh process with no credentials in its environment', () => {
  // Only what Node and Windows need to start a process: no keys, no YAPPED_* settings, a home with no .env in it.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'game-core-home-'));
  const keep = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP'];
  const env: Record<string, string> = Object.fromEntries(keep.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]!]));
  Object.assign(env, { HOME: home, USERPROFILE: home });
  const run = spawnSync(process.execPath, ['--import', 'tsx', path.join('harness', 'two-humans.ts'), 'clean-room'], { cwd: coreDir, env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /-- Blind ranking: snacks \(seed clean-room\) --/);
  assert.match(run.stdout, /That is all of them\./);
  assert.match(run.stdout, /That's the auction\. The goal was: a weekend camping in the rain\./);
  assert.equal(run.stderr.trim(), '');
});

test('the rules know nobody: no creator, cohost, Gremlin or Joel in their code, only seats and participants they are handed', () => {
  const sources = fs.readdirSync(path.join(coreDir, 'src'), { recursive: true }).map(String).filter((file) => file.endsWith('.ts'));
  for (const file of sources) {
    // (Comments say where a rule came from in the studio; code may not assume who sits where.)
    const code = fs.readFileSync(path.join(coreDir, 'src', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const name of [/creator/i, /cohost/i, /gremlin/i, /\bjoel\b/i, /\bbot\b/i]) assert.ok(!name.test(code), `src/${file} names ${name.source}`);
  }
});
